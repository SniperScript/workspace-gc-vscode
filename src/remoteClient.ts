import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import type {
  ChatMessage,
  JoinedRemoteRoomRecord,
  RoomApproval,
  RoomArtifact,
  RoomBundle,
  RoomStatus,
  RoomSummary,
  UserIdentity,
} from './types';

function buildHeaders(memberToken?: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'bypass-tunnel-reminder': 'true',
    'User-Agent': 'workspace-gc-vscode/0.1.0',
  };
  if (memberToken) h.Authorization = `Bearer ${memberToken}`;
  return h;
}

export async function performRemoteJoin(params: {
  hostUrl: string;
  remoteRoomId: string;
  roomSecret: string;
  localUser: UserIdentity;
  existingRemoteUserId?: string;
}): Promise<{ memberToken: string; user: UserIdentity; bundle: RoomBundle }> {
  const cleanHost = params.hostUrl.replace(/\/+$/, '');
  const resp = await fetch(
    `${cleanHost}/api/rooms/${encodeURIComponent(params.remoteRoomId)}/join`,
    {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({
        roomSecret: params.roomSecret,
        name: params.localUser.name,
        email: params.localUser.email,
        authProvider: params.localUser.authProvider || 'local',
        existingUserId: params.existingRemoteUserId,
      }),
    },
  );
  if (!resp.ok) {
    let msg = `HTTP ${resp.status}`;
    try {
      const errJson = (await resp.json()) as { detail?: string };
      if (errJson.detail) msg = errJson.detail;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return (await resp.json()) as { memberToken: string; user: UserIdentity; bundle: RoomBundle };
}

/**
 * Independent WebSocket + HTTPS connection to ONE specific remote Group Chat.
 * Multiple RemoteRoomClients run concurrently so you can participate in N different
 * friends' Group Chats at the same time without any room affecting another.
 */
export class RemoteRoomClient extends EventEmitter {
  private ws: WebSocket | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private disposed = false;
  private revoked = false;
  private connected = false;
  private reconnectAttempts = 0;

  private cachedBundle: RoomBundle | null = null;

  constructor(private record: JoinedRemoteRoomRecord) {
    super();
  }

  getKey(): string {
    return this.record.key;
  }

  getRecord(): JoinedRemoteRoomRecord {
    return { ...this.record };
  }

  isConnected(): boolean {
    return this.connected;
  }

  getCachedSummary(): RoomSummary {
    if (this.cachedBundle) {
      return {
        ...this.cachedBundle.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      };
    }
    return {
      key: this.record.key,
      id: this.record.remoteRoomId,
      kind: 'remote',
      name: this.record.cachedName || 'Remote Group Chat',
      projectTag: this.record.projectTag || 'Remote',
      hostUrl: this.record.hostUrl,
      hostUserId: '',
      hostName: 'Remote Host',
      members: [this.record.myRemoteUserId],
      memberProfiles: [],
      onlineUserIds: [],
      aiModels: [],
      folderPath: '',
      branchName: '',
      allowPeerDirectEdit: false,
      notes: '',
      messageCount: 0,
      lastMessagePreview: this.connected ? 'Connected' : 'Reconnecting to host...',
      lastActivityAt: this.record.joinedAt,
      connected: this.connected,
      createdAt: this.record.joinedAt,
    };
  }

  async connect(initialBundle?: RoomBundle): Promise<void> {
    if (this.disposed) return;
    if (initialBundle) {
      this.applyBundle(initialBundle);
    } else {
      try {
        await this.fetchBundle();
      } catch {
        // Host may be temporarily offline; socket reconnect loop will retry
      }
    }
    this.openWebSocket();
  }

  dispose(): void {
    this.disposed = true;
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
  }

  async fetchBundle(): Promise<RoomBundle> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}`,
      { headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      throw new Error(`Remote host returned HTTP ${resp.status}`);
    }
    const bundle = (await resp.json()) as RoomBundle;
    this.applyBundle(bundle);
    return this.getHydratedBundle();
  }

  getHydratedBundle(): RoomBundle {
    if (!this.cachedBundle) {
      return {
        room: this.getCachedSummary(),
        messages: [],
        approvals: [],
        artifacts: [],
        status: { state: 'idle', detail: '' },
      };
    }
    return {
      ...this.cachedBundle,
      room: this.getCachedSummary(),
    };
  }

  async sendMessage(content: string, replyToId: string | null = null): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ content, replyToId }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to send message (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    return data.message;
  }

  async toggleReaction(messageId: string, emoji: string): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}/react`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ emoji }),
      },
    );
    if (!resp.ok) throw new Error(`Reaction failed (${resp.status})`);
    const updated = (await resp.json()) as ChatMessage;
    this.updateMessage(updated);
    return updated;
  }

  async togglePin(messageId: string): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}/pin`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
      },
    );
    if (!resp.ok) throw new Error(`Pin failed (${resp.status})`);
    const updated = (await resp.json()) as ChatMessage;
    this.updateMessage(updated);
    return updated;
  }

  sendTyping(isTyping: boolean): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'typing', isTyping }));
    }
  }

  private applyBundle(bundle: RoomBundle): void {
    this.cachedBundle = {
      ...bundle,
      room: {
        ...bundle.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      },
    };
  }

  private mergeMessage(msg: ChatMessage): void {
    if (!this.cachedBundle) return;
    if (!this.cachedBundle.messages.some((m) => m.id === msg.id)) {
      this.cachedBundle.messages = [...this.cachedBundle.messages, msg];
    }
  }

  private updateMessage(msg: ChatMessage): void {
    if (!this.cachedBundle) return;
    this.cachedBundle.messages = this.cachedBundle.messages.map((m) =>
      m.id === msg.id ? msg : m,
    );
  }

  private openWebSocket(): void {
    if (this.disposed) return;
    const wsBase = this.record.hostUrl
      .replace(/\/+$/, '')
      .replace(/^https:/i, 'wss:')
      .replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?token=${encodeURIComponent(this.record.memberToken)}`;

    const ws = new WebSocket(wsUrl, {
      headers: {
        Authorization: `Bearer ${this.record.memberToken}`,
        'bypass-tunnel-reminder': 'true',
        'User-Agent': 'workspace-gc-vscode/0.1.0',
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      this.connected = true;
      this.reconnectAttempts = 0;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      this.emit('event', { type: 'connection', connected: true });
      this.fetchBundle().catch(() => {});

      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'ping' }));
        }
      }, 20_000);
    });

    ws.on('message', (raw) => {
      try {
        const ev = JSON.parse(String(raw));
        if (ev.type === 'message_created' && ev.message) {
          this.mergeMessage(ev.message as ChatMessage);
        } else if (ev.type === 'message_updated' && ev.message) {
          this.updateMessage(ev.message as ChatMessage);
        } else if (ev.type === 'room_updated' && ev.room && this.cachedBundle) {
          this.cachedBundle.room = {
            ...(ev.room as RoomSummary),
            key: this.record.key,
            kind: 'remote',
            hostUrl: this.record.hostUrl,
            connected: this.connected,
          };
        } else if (ev.type === 'presence' && this.cachedBundle) {
          this.cachedBundle.room.onlineUserIds = ev.onlineUserIds || [];
        } else if (ev.type === 'status' && this.cachedBundle) {
          this.cachedBundle.status = { state: ev.state, detail: ev.detail || '' } as RoomStatus;
        } else if (ev.type === 'approval_created' && ev.approval && this.cachedBundle) {
          const appr = ev.approval as RoomApproval;
          if (!this.cachedBundle.approvals.some((a) => a.id === appr.id)) {
            this.cachedBundle.approvals = [appr, ...this.cachedBundle.approvals];
          }
        } else if (ev.type === 'approval_updated' && ev.approval && this.cachedBundle) {
          const appr = ev.approval as RoomApproval;
          this.cachedBundle.approvals = this.cachedBundle.approvals.map((a) =>
            a.id === appr.id ? appr : a,
          );
        } else if (ev.type === 'artifact_created' && ev.artifact && this.cachedBundle) {
          const art = ev.artifact as RoomArtifact;
          if (!this.cachedBundle.artifacts.some((a) => a.id === art.id)) {
            this.cachedBundle.artifacts = [art, ...this.cachedBundle.artifacts];
          }
        }
        this.emit('event', ev);
      } catch {
        // ignore
      }
    });

    ws.on('close', (code) => {
      this.connected = false;
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (code === 4003) {
        this.revoked = true;
      }
      this.emit('event', { type: 'connection', connected: false, code });
      // Do not retry if explicitly revoked/kicked (4003)
      if (!this.disposed && !this.revoked) {
        const delay = Math.min(20_000, 1500 * Math.pow(1.6, this.reconnectAttempts));
        this.reconnectAttempts += 1;
        this.reconnectTimer = setTimeout(() => this.openWebSocket(), delay);
        this.ensureFallbackPoller();
      }
    });

    ws.on('error', () => {
      // Handled by 'close'
    });
  }

  private ensureFallbackPoller(): void {
    if (this.pollTimer || this.disposed || this.revoked || this.connected) return;
    this.pollTimer = setInterval(() => {
      if (this.disposed || this.revoked || this.connected) {
        if (this.pollTimer) {
          clearInterval(this.pollTimer);
          this.pollTimer = null;
        }
        return;
      }
      const prevCount = this.cachedBundle?.messages.length ?? 0;
      this.fetchBundle()
        .then((bundle) => {
          if (bundle.messages.length !== prevCount) {
            this.emit('event', { type: 'room_updated', room: bundle.room });
          }
        })
        .catch(() => {
          // ignore transient poll errors while reconnecting
        });
    }, 3000);
  }
}
