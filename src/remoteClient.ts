import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import type {
  AiModelDescriptor,
  BackupHostEndpoint,
  ChatAttachment,
  ChatMessage,
  JoinedRemoteRoomRecord,
  NameChangeRequest,
  PeerActivity,
  ProjectSyncManifest,
  RoomApproval,
  RoomArtifact,
  RoomBundle,
  RoomCheckpointSummary,
  RoomStatus,
  RoomSummary,
  RoomTask,
  ScheduledPrompt,
  SyncConflictRecord,
  SyncFilePayload,
  TerminalRunCard,
  UserIdentity,
} from './types';

function buildHeaders(memberToken?: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'bypass-tunnel-reminder': 'true',
    'User-Agent': 'workspace-gc-vscode/0.9.10',
  };
  if (memberToken) h.Authorization = `Bearer ${memberToken}`;
  return h;
}

export async function fetchWithTunnelRetry(
  url: string,
  init: RequestInit,
  attempts = 3,
  timeoutMs = 15_000,
): Promise<Response> {
  const delays = [600, 1400, 2200];
  let lastErr: unknown = null;
  for (let i = 0; i < attempts; i += 1) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const resp = await fetch(url, { ...init, signal: init.signal || ctrl.signal });
      clearTimeout(timer);
      if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && i < attempts - 1) {
        await new Promise((r) => setTimeout(r, delays[i] || 1200));
        continue;
      }
      if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
        throw new Error(
          `Host tunnel returned HTTP ${resp.status} (relay busy or expired). Ask the Host to click Invite -> Go Live (Auto / Cloudflared) and send a fresh Secure Invite Token.`,
        );
      }
      return resp;
    } catch (err) {
      clearTimeout(timer);
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP 50[234]/.test(msg)) throw err;
      if (i < attempts - 1 && /(fetch failed|ECONNRESET|UND_ERR_SOCKET|timeout|abort)/i.test(msg)) {
        await new Promise((r) => setTimeout(r, delays[i] || 1200));
        continue;
      }
      throw err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Network request to Host failed.');
}

export async function performRemoteJoin(params: {
  hostUrl: string;
  remoteRoomId: string;
  roomSecret: string;
  localUser: UserIdentity;
  existingRemoteUserId?: string;
}): Promise<{ memberToken: string; user: UserIdentity; bundle: RoomBundle }> {
  const cleanHost = params.hostUrl.replace(/\/+$/, '');
  const resp = await fetchWithTunnelRetry(
    `${cleanHost}/api/rooms/${encodeURIComponent(params.remoteRoomId)}/join`,
    {
      method: 'POST',
      headers: buildHeaders(),
      body: JSON.stringify({
        roomSecret: params.roomSecret,
        deviceId: params.localUser.id,
        name: params.localUser.name,
        email: params.localUser.email,
        avatarUrl: params.localUser.avatarUrl,
        avatarDataUrl: params.localUser.avatarDataUrl,
        authProvider: params.localUser.authProvider || 'local',
        existingUserId: params.existingRemoteUserId,
      }),
    },
    3,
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
  private snapshotTimer: NodeJS.Timeout | null = null;
  private primaryProbeTimer: NodeJS.Timeout | null = null;
  private myCoHostUrl = '';
  private localUserIdentity: UserIdentity | null = null;
  private activeCoHostUrl = '';
  private activeCoHostToken = '';
  private activeCoHostName = '';
  private failoverPromise: Promise<boolean> | null = null;
  private readonly pendingWsSends = new Map<
    string,
    {
      content: string;
      replyToId: string | null;
      channelId: string;
      localSenderName: string;
      attachments: ChatAttachment[];
      preferredModelId?: string;
      clientMsgId: string;
    }
  >();
  private peerShareMeta: { folderName: string; writable: boolean } | null = null;
  private peerFsHandler:
    | ((req: { reqId: string; op: 'list' | 'read' | 'write' | 'delete'; path?: string; content?: string; encoding?: 'utf8' | 'base64' }) => Promise<unknown>)
    | null = null;

  constructor(private record: JoinedRemoteRoomRecord) {
    super();
  }

  updateRecord(next: JoinedRemoteRoomRecord): void {
    this.record = next;
  }

  setPeerFsHandler(
    handler: (req: { reqId: string; op: 'list' | 'read' | 'write' | 'delete'; path?: string; content?: string; encoding?: 'utf8' | 'base64' }) => Promise<unknown>,
  ): void {
    this.peerFsHandler = handler;
  }

  registerPeerShare(folderName: string, writable: boolean): void {
    this.peerShareMeta = folderName ? { folderName, writable } : null;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'peer_share_register', folderName, writable }));
    }
  }

  setLocalUserIdentity(user: UserIdentity): void {
    this.localUserIdentity = user;
  }

  registerCoHostEndpoint(url: string): void {
    this.myCoHostUrl = String(url || '').trim().replace(/\/+$/, '');
    if (this.myCoHostUrl && !this.activeCoHostUrl && this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'cohost_register', url: this.myCoHostUrl }));
    }
  }

  private getPrimaryBaseUrl(): string {
    return this.record.hostUrl.replace(/\/+$/, '');
  }

  private getActiveBaseUrl(): string {
    return (this.activeCoHostUrl || this.record.hostUrl).replace(/\/+$/, '');
  }

  private getActiveMemberToken(): string {
    return this.activeCoHostToken || this.record.memberToken;
  }

  isUsingCoHost(): boolean {
    return Boolean(this.activeCoHostUrl);
  }

  isPrimaryConnected(): boolean {
    return this.connected && !this.activeCoHostUrl;
  }

  sendAiStream(payload: {
    channelId: string;
    streamId: string;
    senderName: string;
    text: string;
    done: boolean;
  }): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'ai_stream', ...payload }));
    }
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
    const outboxCount = Array.isArray(this.record.pendingOutbox) ? this.record.pendingOutbox.length : 0;
    if (this.cachedBundle) {
      return {
        ...this.cachedBundle.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
        activeCoHostUrl: this.activeCoHostUrl || undefined,
        activeCoHostName: this.activeCoHostName || undefined,
        pendingOutboxCount: outboxCount,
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
      adminUserIds: [],
      nameLockedUserIds: [],
      members: [this.record.myRemoteUserId],
      memberProfiles: [],
      onlineUserIds: [],
      aiModels: [],
      channels: [],
      folderPath: this.record.localFolderPath || '',
      branchName: '',
      allowPeerDirectEdit: false,
      autoApproveLocalAi: true,
      filesRevision: 1,
      backupHosts: this.record.backupHosts || [],
      activeCoHostUrl: this.activeCoHostUrl || undefined,
      activeCoHostName: this.activeCoHostName || undefined,
      pendingOutboxCount: outboxCount,
      notes: '',
      messageCount: 0,
      lastMessagePreview: this.connected
        ? this.activeCoHostName
          ? `Connected via Co-Host (${this.activeCoHostName})`
          : 'Connected'
        : 'Host offline - local chat & AI active',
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
    this.ensureFallbackPoller();
  }

  dispose(): void {
    this.disposed = true;
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.primaryProbeTimer) clearInterval(this.primaryProbeTimer);
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.snapshotTimer) {
      clearTimeout(this.snapshotTimer);
      this.snapshotTimer = null;
    }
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
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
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
        nameRequests: [],
        schedules: [],
        status: { state: 'idle', detail: '' },
      };
    }
    return {
      ...this.cachedBundle,
      nameRequests: this.cachedBundle.nameRequests || [],
      schedules: this.cachedBundle.schedules || [],
      room: this.getCachedSummary(),
    };
  }

  async sendMessage(
    content: string,
    replyToId: string | null = null,
    channelId = 'general',
    localSenderName = 'You',
    attachments: ChatAttachment[] = [],
    preferredModelId?: string,
    existingClientMsgId?: string,
  ): Promise<ChatMessage> {
    const clientMsgId = existingClientMsgId || `cli_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const optimistic: ChatMessage = {
      id: clientMsgId,
      roomId: this.record.remoteRoomId,
      channelId,
      senderType: 'human',
      senderId: this.record.myRemoteUserId,
      senderName: localSenderName,
      content,
      attachments: attachments.length > 0 ? attachments : undefined,
      replyToId,
      reactions: {},
      pinned: false,
      clientMsgId,
      createdAt: new Date().toISOString(),
    };

    // Instant optimistic UI echo (<5ms!)
    this.mergeMessage(optimistic);
    this.emit('event', { type: 'message_created', message: optimistic });

    // Fast path: send directly over already-open WebSocket (zero HTTP handshake lag!)
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.pendingWsSends.set(clientMsgId, {
        content,
        replyToId,
        channelId,
        localSenderName,
        attachments,
        preferredModelId,
        clientMsgId,
      });
      this.ws.send(
        JSON.stringify({
          type: 'send_message',
          channelId,
          content,
          attachments,
          replyToId,
          clientMsgId,
          preferredModelId,
        }),
      );
      return optimistic;
    }

    // Fallback path: HTTP POST if WebSocket is reconnecting
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ content, attachments, replyToId, channelId, clientMsgId, preferredModelId }),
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

  async createSubgroupChannel(name: string, memberIds: string[], description?: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ name, description, memberIds }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to create sub-group (${resp.status})`);
    }
    const data = (await resp.json()) as { room?: RoomSummary };
    if (data.room && this.cachedBundle) {
      this.cachedBundle.room = {
        ...data.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      };
      this.emit('event', { type: 'room_updated', room: this.cachedBundle.room });
    }
  }

  async deleteSubgroupChannel(channelId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}`,
      { method: 'DELETE', headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to remove sub-group (${resp.status})`);
    }
    const data = (await resp.json()) as { room?: RoomSummary };
    if (data.room && this.cachedBundle) {
      this.cachedBundle.room = {
        ...data.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      };
      this.cachedBundle.messages = this.cachedBundle.messages.filter((m) => m.channelId !== channelId);
      this.emit('event', { type: 'room_updated', room: this.cachedBundle.room });
    }
  }

  async updateSubgroupChannel(
    channelId: string,
    patch: { name?: string; description?: string; memberIds?: string[] },
  ): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(patch),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to update sub-group (${resp.status})`);
    }
    const data = (await resp.json()) as { room?: RoomSummary };
    if (data.room && this.cachedBundle) {
      this.cachedBundle.room = {
        ...data.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      };
      this.emit('event', { type: 'room_updated', room: this.cachedBundle.room });
    }
  }

  async leaveSubgroupChannel(channelId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}/leave`,
      { method: 'POST', headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to leave sub-group (${resp.status})`);
    }
    const data = (await resp.json()) as { room?: RoomSummary };
    if (data.room && this.cachedBundle) {
      this.cachedBundle.room = {
        ...data.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        connected: this.connected,
      };
      this.emit('event', { type: 'room_updated', room: this.cachedBundle.room });
    }
  }

  appendLocalOfflineMessage(msg: ChatMessage): void {
    this.mergeMessage(msg);
    this.emit('event', { type: 'message_created', message: msg });
    if (this.cachedBundle) {
      this.emit('snapshot', this.cachedBundle);
    }
  }

  markMessagePending(clientMsgId: string): void {
    if (!this.cachedBundle) return;
    const target = this.cachedBundle.messages.find(
      (m) => m.clientMsgId === clientMsgId || m.id === clientMsgId,
    );
    if (target) {
      target.pendingSync = true;
      this.emit('event', { type: 'message_updated', message: target });
      this.emit('snapshot', this.cachedBundle);
    }
  }

  async postAiReply(payload: {
    channelId: string;
    modelId: string;
    modelLabel: string;
    content: string;
    replyToId?: string | null;
    isError?: boolean;
    thoughts?: string;
    toolEvents?: ChatMessage['toolEvents'];
    tokenUsage?: ChatMessage['tokenUsage'];
    checkpoint?: RoomCheckpointSummary | null;
    clientMsgId?: string;
  }): Promise<ChatMessage> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/ai-reply`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(payload),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to post AI reply (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    this.emit('event', { type: 'message_created', message: data.message });
    return data.message;
  }

  async requestCrossMachineApprovals(payload: {
    channelId: string;
    modelLabel: string;
    toolName: string;
    toolArgs: Record<string, unknown>;
    targetUsers?: string[];
  }): Promise<RoomApproval[]> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/request`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(payload),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to request approval (${resp.status})`);
    }
    const data = (await resp.json()) as { approvals: RoomApproval[] };
    return data.approvals || [];
  }

  async completePeerApproval(
    approvalId: string,
    decision: 'approved' | 'denied',
    result?: {
      ok?: boolean;
      output?: string;
      diff?: string;
      filePath?: string;
      oldContent?: string;
      newContent?: string;
    },
  ): Promise<RoomApproval> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/${encodeURIComponent(approvalId)}/complete`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ decision, result }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to complete approval (${resp.status})`);
    }
    const data = (await resp.json()) as { approval: RoomApproval };
    if (this.cachedBundle) {
      this.cachedBundle.approvals = this.cachedBundle.approvals.map((a) =>
        a.id === data.approval.id ? data.approval : a,
      );
      this.emit('event', { type: 'approval_updated', approval: data.approval });
    }
    return data.approval;
  }

  async toggleReaction(messageId: string, emoji: string): Promise<ChatMessage> {
    const base = this.getActiveBaseUrl();
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}/react`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ emoji }),
      },
    );
    if (!resp.ok) throw new Error(`Reaction failed (${resp.status})`);
    const updated = (await resp.json()) as ChatMessage;
    this.updateMessage(updated);
    return updated;
  }

  async togglePin(messageId: string): Promise<ChatMessage> {
    const base = this.getActiveBaseUrl();
    const resp = await fetch(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}/pin`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
      },
    );
    if (!resp.ok) throw new Error(`Pin failed (${resp.status})`);
    const updated = (await resp.json()) as ChatMessage;
    this.updateMessage(updated);
    return updated;
  }

  async editMessage(messageId: string, content: string): Promise<ChatMessage> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ content }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Edit failed (${resp.status})`);
    }
    const updated = (await resp.json()) as ChatMessage;
    this.updateMessage(updated);
    return updated;
  }

  async deleteMessage(messageId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'DELETE',
        headers: buildHeaders(this.getActiveMemberToken()),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Delete failed (${resp.status})`);
    }
    if (this.cachedBundle) {
      this.cachedBundle.messages = this.cachedBundle.messages.filter((m) => m.id !== messageId);
    }
  }

  async cancelStream(streamId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/streams/${encodeURIComponent(streamId)}/cancel`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
      },
      1,
      5000,
    ).catch(() => {});
  }

  async forceStopRoom(): Promise<{ stoppedStreams: number; cancelledApprovals: number }> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/force-stop`,
      { method: 'POST', headers: buildHeaders(this.getActiveMemberToken()) },
      1,
      8000,
    );
    if (!resp.ok) return { stoppedStreams: 0, cancelledApprovals: 0 };
    return (await resp.json()) as { stoppedStreams: number; cancelledApprovals: number };
  }

  async cancelApproval(approvalId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/${encodeURIComponent(approvalId)}/cancel`,
      { method: 'POST', headers: buildHeaders(this.getActiveMemberToken()) },
      1,
      8000,
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Cancel approval failed (${resp.status})`);
    }
  }

  sendTyping(isTyping: boolean, channelId = 'general'): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'typing', isTyping, channelId }));
    }
  }

  async postTerminalRun(
    channelId: string,
    terminalRun: TerminalRunCard,
    clientMsgId?: string,
    targetPrimary = false,
  ): Promise<ChatMessage> {
    const base = targetPrimary ? this.getPrimaryBaseUrl() : this.getActiveBaseUrl();
    const token = targetPrimary ? this.record.memberToken : this.getActiveMemberToken();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/terminal-run`,
      {
        method: 'POST',
        headers: buildHeaders(token),
        body: JSON.stringify({ channelId, terminalRun, clientMsgId }),
      },
      targetPrimary ? 1 : 3,
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to post terminal run (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    this.emit('event', { type: 'message_created', message: data.message });
    return data.message;
  }

  sendActivity(filePath: string, line: number, endLine?: number, column?: number): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'activity', filePath, line, endLine, column }));
    }
  }

  async createTask(title: string, assignee?: string): Promise<RoomTask> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ title, assignee }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Create task failed (${resp.status})`);
    }
    const data = (await resp.json()) as { task: RoomTask };
    return data.task;
  }

  async updateTask(
    taskId: string,
    patch: { status?: RoomTask['status']; title?: string; assignee?: string },
  ): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(patch),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Update task failed (${resp.status})`);
    }
  }

  async deleteTask(taskId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks/${encodeURIComponent(taskId)}`,
      { method: 'DELETE', headers: buildHeaders(this.getActiveMemberToken()) },
    );
  }

  async createPoll(channelId: string, question: string, options: string[], allowMultiple: boolean): Promise<ChatMessage> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/polls`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ channelId, question, options, allowMultiple }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to create poll (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    this.emit('event', { type: 'message_created', message: data.message });
    return data.message;
  }

  async votePoll(messageId: string, optionId: string): Promise<ChatMessage | null> {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'vote_poll', messageId, optionId }));
      return null;
    }
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/polls/${encodeURIComponent(messageId)}/vote`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ optionId }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Vote failed (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.updateMessage(data.message);
    this.emit('event', { type: 'message_updated', message: data.message });
    return data.message;
  }

  async createSchedule(
    channelId: string,
    prompt: string,
    delayMinutes: number,
    intervalMinutes: number,
    modelMention?: string,
  ): Promise<ScheduledPrompt> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/schedules`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ channelId, prompt, delayMinutes, intervalMinutes, modelMention }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to create schedule (${resp.status})`);
    }
    const data = (await resp.json()) as { schedule: ScheduledPrompt };
    return data.schedule;
  }

  async deleteSchedule(scheduleId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'DELETE', headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to remove schedule (${resp.status})`);
    }
  }

  async setAdmin(targetUserId: string, makeAdmin: boolean): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/admins`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ targetUserId, makeAdmin }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Admin update failed (${resp.status})`);
    }
  }

  async kickMember(targetUserId: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/kick`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ targetUserId }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Kick failed (${resp.status})`);
    }
  }

  async deleteRoom(): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}`,
      { method: 'DELETE', headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Delete GC failed (${resp.status})`);
    }
  }

  async updateAvatar(patch: { avatarUrl?: string; avatarDataUrl?: string }): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/avatar`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({
          avatarUrl: patch.avatarUrl || '',
          avatarDataUrl: patch.avatarDataUrl || '',
        }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Avatar sync failed (${resp.status})`);
    }
  }

  async requestNameChange(requestedName: string): Promise<NameChangeRequest> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/name-requests`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ requestedName }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Name request failed (${resp.status})`);
    }
    const data = (await resp.json()) as { request: NameChangeRequest };
    return data.request;
  }

  async decideNameChange(requestId: string, decision: 'approved' | 'denied'): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/name-requests/${encodeURIComponent(requestId)}/decide`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ decision }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Decision failed (${resp.status})`);
    }
  }

  async directRenameMember(targetUserId: string, newName: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/rename`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ targetUserId, newName }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Rename failed (${resp.status})`);
    }
  }

  async fetchFilesManifest(): Promise<ProjectSyncManifest> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to list files (${resp.status})`);
    }
    return (await resp.json()) as ProjectSyncManifest;
  }

  async readFileContent(relPath: string): Promise<SyncFilePayload> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files/content?path=${encodeURIComponent(relPath)}`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to read file (${resp.status})`);
    }
    return (await resp.json()) as SyncFilePayload;
  }

  async writeFileContent(relPath: string, content: string, encoding: 'utf8' | 'base64' = 'utf8'): Promise<{ revision: number }> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files/write`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ path: relPath, content, encoding }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to write file (${resp.status})`);
    }
    return (await resp.json()) as { revision: number };
  }

  async pullSyncBatch(paths: string[]): Promise<{ revision: number; files: SyncFilePayload[] }> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/sync/pull`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ paths }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Pull sync failed (${resp.status})`);
    }
    return (await resp.json()) as { revision: number; files: SyncFilePayload[] };
  }

  async pushSyncBatch(
    files: SyncFilePayload[],
  ): Promise<{ revision: number; written: string[]; deleted: string[]; merged?: string[]; conflicts?: SyncConflictRecord[] }> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/sync/push`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ files }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Push sync failed (${resp.status})`);
    }
    return (await resp.json()) as {
      revision: number;
      written: string[];
      deleted: string[];
      merged?: string[];
      conflicts?: SyncConflictRecord[];
    };
  }

  async updateRoomSettings(patch: {
    autoApproveLocalAi?: boolean;
    baseModelId?: string;
    baseModelAutoReply?: boolean;
    notes?: string;
  }): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/settings`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(patch),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Settings update failed (${resp.status})`);
    }
  }

  async setAutoApproveLocalAi(enabled: boolean): Promise<void> {
    await this.updateRoomSettings({ autoApproveLocalAi: enabled });
  }

  async fetchPeerFiles(peerUserId: string): Promise<ProjectSyncManifest> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file list failed (${resp.status})`);
    }
    return (await resp.json()) as ProjectSyncManifest;
  }

  async readPeerFile(peerUserId: string, relPath: string): Promise<SyncFilePayload> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/content?path=${encodeURIComponent(relPath)}`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file read failed (${resp.status})`);
    }
    return (await resp.json()) as SyncFilePayload;
  }

  async writePeerFile(
    peerUserId: string,
    relPath: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/write`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ path: relPath, content, encoding }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file write failed (${resp.status})`);
    }
  }

  async deletePeerFile(peerUserId: string, relPath: string): Promise<void> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/delete`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify({ path: relPath }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file delete failed (${resp.status})`);
    }
  }

  async fetchSharedLocalModels(): Promise<AiModelDescriptor[]> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/local-ai/models`,
      { headers: buildHeaders(this.getActiveMemberToken()) },
    );
    if (!resp.ok) return [];
    const data = (await resp.json()) as { models?: AiModelDescriptor[] };
    return data.models || [];
  }

  async proxyLocalAiChat(payload: {
    modelId?: string;
    messages: Array<Record<string, unknown>>;
    tools?: Array<Record<string, unknown>>;
    temperature?: number;
  }): Promise<Record<string, unknown>> {
    const base = this.getActiveBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/local-ai/chat`,
      {
        method: 'POST',
        headers: buildHeaders(this.getActiveMemberToken()),
        body: JSON.stringify(payload),
      },
      2,
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Host Local AI proxy error (${resp.status})`);
    }
    return (await resp.json()) as Record<string, unknown>;
  }

  async sendMessageToPrimary(payload: {
    content: string;
    replyToId: string | null;
    channelId: string;
    attachments?: ChatAttachment[];
    clientMsgId: string;
    preferredModelId?: string;
  }): Promise<ChatMessage> {
    const base = this.getPrimaryBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify(payload),
      },
      1,
      8000,
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Primary Host rejected message (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    return data.message;
  }

  async postAiReplyToPrimary(payload: {
    channelId: string;
    modelId: string;
    modelLabel: string;
    content: string;
    replyToId?: string | null;
    isError?: boolean;
    thoughts?: string;
    toolEvents?: ChatMessage['toolEvents'];
    tokenUsage?: ChatMessage['tokenUsage'];
    checkpoint?: RoomCheckpointSummary | null;
    clientMsgId?: string;
  }): Promise<ChatMessage> {
    const base = this.getPrimaryBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/ai-reply`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify(payload),
      },
      1,
      8000,
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Primary Host rejected AI reply (${resp.status})`);
    }
    const data = (await resp.json()) as { message: ChatMessage };
    this.mergeMessage(data.message);
    return data.message;
  }

  async pushCatchupToPrimary(messages: ChatMessage[]): Promise<void> {
    if (!Array.isArray(messages) || messages.length === 0) return;
    const base = this.getPrimaryBaseUrl();
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/cohost-catchup`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ messages }),
      },
      1,
      8000,
    );
    if (!resp.ok) {
      throw new Error(`Catch-up sync failed (${resp.status})`);
    }
  }

  async tryFailoverToCoHost(): Promise<boolean> {
    if (this.disposed || this.revoked || this.isPrimaryConnected()) {
      return this.connected;
    }
    if (this.activeCoHostUrl) {
      return true;
    }
    if (this.failoverPromise) {
      return this.failoverPromise;
    }
    this.failoverPromise = this.runFailoverToCoHost().finally(() => {
      this.failoverPromise = null;
    });
    return this.failoverPromise;
  }

  private async runFailoverToCoHost(): Promise<boolean> {
    const me = this.localUserIdentity;
    if (!me) return false;

    const rawCandidates: BackupHostEndpoint[] = [
      ...(this.cachedBundle?.room?.backupHosts || []),
      ...(this.record.backupHosts || []),
    ];
    if (this.myCoHostUrl) {
      rawCandidates.push({
        userId: this.record.myRemoteUserId,
        userName: me.name,
        url: this.myCoHostUrl,
        updatedAt: new Date().toISOString(),
      });
    }
    const primaryBase = this.getPrimaryBaseUrl().toLowerCase();
    const byUrl = new Map<string, BackupHostEndpoint>();
    for (const c of rawCandidates) {
      if (!c?.url) continue;
      const clean = c.url.trim().replace(/\/+$/, '');
      if (!clean || clean.toLowerCase() === primaryBase) continue;
      if (!byUrl.has(clean.toLowerCase())) {
        byUrl.set(clean.toLowerCase(), { ...c, url: clean });
      }
    }
    // Deterministic leader order: prefer public HTTPS tunnels first, then userId ascending so all online peers elect the exact same Co-Host!
    const candidates = Array.from(byUrl.values()).sort((a, b) => {
      const aHttps = /^https:\/\//i.test(a.url) ? 1 : 0;
      const bHttps = /^https:\/\//i.test(b.url) ? 1 : 0;
      if (aHttps !== bHttps) return bHttps - aHttps;
      return a.userId.localeCompare(b.userId);
    });
    if (candidates.length === 0) return false;

    for (const cand of candidates) {
      try {
        const resp = await fetchWithTunnelRetry(
          `${cand.url}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/join`,
          {
            method: 'POST',
            headers: buildHeaders(),
            body: JSON.stringify({
              roomSecret: this.record.roomSecret,
              deviceId: me.id,
              name: me.name,
              email: me.email,
              avatarUrl: me.avatarUrl,
              avatarDataUrl: me.avatarDataUrl,
              authProvider: me.authProvider || 'local',
              existingUserId: this.record.myRemoteUserId,
            }),
          },
          1,
          2500,
        );
        if (!resp.ok) continue;
        const joined = (await resp.json()) as { memberToken: string; user: UserIdentity; bundle: RoomBundle };
        if (!joined?.memberToken || !joined?.bundle) continue;

        this.activeCoHostUrl = cand.url;
        this.activeCoHostToken = joined.memberToken;
        this.activeCoHostName = cand.userName || 'Co-Host';
        this.applyBundle(joined.bundle);

        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.ws) {
          const oldWs = this.ws;
          this.ws = null;
          try {
            oldWs.removeAllListeners();
            oldWs.close();
          } catch {
            // ignore
          }
        }
        this.openWebSocket();
        this.ensurePrimaryRecoveryPoller();
        this.emit('event', {
          type: 'cohost_failover',
          coHostUrl: this.activeCoHostUrl,
          coHostName: this.activeCoHostName,
        });
        return true;
      } catch {
        // Try next candidate
      }
    }
    return false;
  }

  private ensurePrimaryRecoveryPoller(): void {
    if (this.primaryProbeTimer || this.disposed || this.revoked) return;
    this.primaryProbeTimer = setInterval(async () => {
      if (this.disposed || this.revoked || this.isPrimaryConnected()) {
        if (this.primaryProbeTimer && this.isPrimaryConnected()) {
          clearInterval(this.primaryProbeTimer);
          this.primaryProbeTimer = null;
        }
        return;
      }
      try {
        const primaryBase = this.getPrimaryBaseUrl();
        const resp = await fetchWithTunnelRetry(
          `${primaryBase}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}`,
          { headers: buildHeaders(this.record.memberToken) },
          1,
          2200,
        );
        if (!resp.ok) return;
        const primaryBundle = (await resp.json()) as RoomBundle;
        const collectedMessages = [...(this.cachedBundle?.messages || [])];
        const wasOnCoHost = Boolean(this.activeCoHostUrl);

        this.activeCoHostUrl = '';
        this.activeCoHostToken = '';
        this.activeCoHostName = '';

        if (this.primaryProbeTimer) {
          clearInterval(this.primaryProbeTimer);
          this.primaryProbeTimer = null;
        }
        if (this.reconnectTimer) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
        }
        if (this.ws) {
          const oldWs = this.ws;
          this.ws = null;
          try {
            oldWs.removeAllListeners();
            oldWs.close();
          } catch {
            // ignore
          }
        }
        this.applyBundle(primaryBundle);
        this.openWebSocket();
        this.emit('primary_recovered', { collectedMessages, wasOnCoHost });
      } catch {
        // Primary Host still offline; if not currently connected to a Co-Host either, keep probing Co-Hosts too
        if (!this.connected) {
          this.tryFailoverToCoHost().catch(() => {});
        }
      }
    }, 2200);
  }

  private scheduleSnapshotEmit(): void {
    if (this.disposed || !this.cachedBundle) return;
    if (this.snapshotTimer) clearTimeout(this.snapshotTimer);
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      if (!this.disposed && this.cachedBundle) {
        this.emit('snapshot', this.getHydratedBundle());
      }
    }, 800);
  }

  private applyBundle(bundle: RoomBundle): void {
    const prevMessages = this.cachedBundle?.messages || [];
    const incomingMessages = Array.isArray(bundle.messages) ? [...bundle.messages] : [];
    const incomingIds = new Set(
      incomingMessages.flatMap((m) => [m.id, m.clientMsgId].filter(Boolean) as string[]),
    );
    // Preserve any locally queued/failover messages not yet reflected on the server so they never flicker
    const unsyncedTail = prevMessages.filter(
      (m) =>
        m.pendingSync &&
        !incomingIds.has(m.id) &&
        !(m.clientMsgId && incomingIds.has(m.clientMsgId)),
    );
    const mergedBackupHosts =
      Array.isArray(bundle.room?.backupHosts) && bundle.room.backupHosts.length > 0
        ? bundle.room.backupHosts
        : this.cachedBundle?.room?.backupHosts || this.record.backupHosts || [];

    this.cachedBundle = {
      ...bundle,
      messages: unsyncedTail.length > 0 ? [...incomingMessages, ...unsyncedTail] : incomingMessages,
      room: {
        ...bundle.room,
        key: this.record.key,
        kind: 'remote',
        hostUrl: this.record.hostUrl,
        backupHosts: mergedBackupHosts,
        activeCoHostUrl: this.activeCoHostUrl || undefined,
        activeCoHostName: this.activeCoHostName || undefined,
        connected: this.connected,
      },
    };
    this.scheduleSnapshotEmit();
  }

  private mergeMessage(msg: ChatMessage): void {
    if (msg.clientMsgId && msg.id !== msg.clientMsgId) {
      this.pendingWsSends.delete(msg.clientMsgId);
    }
    if (!this.cachedBundle) return;
    // Reconcile optimistic message with server-confirmed message via clientMsgId
    if (msg.clientMsgId) {
      const optIdx = this.cachedBundle.messages.findIndex(
        (m) => m.id === msg.clientMsgId || m.clientMsgId === msg.clientMsgId,
      );
      if (optIdx >= 0) {
        const copy = [...this.cachedBundle.messages];
        copy[optIdx] = msg;
        this.cachedBundle.messages = copy;
        this.scheduleSnapshotEmit();
        return;
      }
    }
    if (!this.cachedBundle.messages.some((m) => m.id === msg.id)) {
      this.cachedBundle.messages = [...this.cachedBundle.messages, msg];
      this.scheduleSnapshotEmit();
    }
  }

  private updateMessage(msg: ChatMessage): void {
    if (!this.cachedBundle) return;
    this.cachedBundle.messages = this.cachedBundle.messages.map((m) =>
      m.id === msg.id ? msg : m,
    );
    this.scheduleSnapshotEmit();
  }

  private openWebSocket(): void {
    if (this.disposed) return;
    const activeToken = this.getActiveMemberToken();
    const wsBase = this.getActiveBaseUrl()
      .replace(/^https:/i, 'wss:')
      .replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?token=${encodeURIComponent(activeToken)}`;

    const ws = new WebSocket(wsUrl, {
      handshakeTimeout: 6000,
      maxPayload: 5 * 1024 * 1024,
      headers: {
        Authorization: `Bearer ${activeToken}`,
        'bypass-tunnel-reminder': 'true',
        'User-Agent': 'workspace-gc-vscode/0.9.10',
      },
    });
    this.ws = ws;

    ws.on('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.reconnectAttempts = 0;
      if (this.pollTimer) {
        clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
      if (this.peerShareMeta) {
        ws.send(JSON.stringify({ type: 'peer_share_register', ...this.peerShareMeta }));
      }
      if (this.myCoHostUrl && !this.activeCoHostUrl) {
        ws.send(JSON.stringify({ type: 'cohost_register', url: this.myCoHostUrl }));
      }
      this.emit('event', { type: 'connection', connected: true, usingCoHost: Boolean(this.activeCoHostUrl) });
      if (!this.activeCoHostUrl) {
        this.emit('reconnected');
      }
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
        } else if (ev.type === 'message_deleted' && ev.messageId && this.cachedBundle) {
          this.cachedBundle.messages = this.cachedBundle.messages.filter(
            (m) => m.id !== ev.messageId,
          );
        } else if (ev.type === 'room_updated' && ev.room && this.cachedBundle) {
          this.cachedBundle.room = {
            ...(ev.room as RoomSummary),
            key: this.record.key,
            kind: 'remote',
            hostUrl: this.record.hostUrl,
            activeCoHostUrl: this.activeCoHostUrl || undefined,
            activeCoHostName: this.activeCoHostName || undefined,
            connected: this.connected,
          };
          this.scheduleSnapshotEmit();
        } else if (ev.type === 'host_url_updated' && typeof ev.hostUrl === 'string' && /^https?:\/\//i.test(ev.hostUrl)) {
          this.record.hostUrl = ev.hostUrl.replace(/\/+$/, '');
          if (this.cachedBundle) {
            this.cachedBundle.room.hostUrl = this.record.hostUrl;
          }
        } else if (ev.type === 'activity' && this.cachedBundle) {
          this.cachedBundle.room.peerActivities = Array.isArray(ev.activities)
            ? (ev.activities as PeerActivity[])
            : [];
        } else if (ev.type === 'tasks_updated' && this.cachedBundle) {
          this.cachedBundle.tasks = Array.isArray(ev.tasks) ? (ev.tasks as RoomTask[]) : [];
        } else if (ev.type === 'presence' && this.cachedBundle) {
          this.cachedBundle.room.onlineUserIds = ev.onlineUserIds || [];
        } else if (ev.type === 'status' && this.cachedBundle) {
          this.cachedBundle.status = {
            state: ev.state,
            detail: ev.detail || '',
            activeRuns: typeof ev.activeRuns === 'number' ? ev.activeRuns : undefined,
          } as RoomStatus;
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
        } else if (ev.type === 'name_requests_updated' && Array.isArray(ev.nameRequests) && this.cachedBundle) {
          this.cachedBundle.nameRequests = ev.nameRequests as NameChangeRequest[];
        } else if (ev.type === 'schedules_updated' && Array.isArray(ev.schedules) && this.cachedBundle) {
          this.cachedBundle.schedules = ev.schedules as ScheduledPrompt[];
        } else if (ev.type === 'peer_fs_req' && ev.reqId) {
          if (!this.peerFsHandler) {
            ws.send(JSON.stringify({ type: 'peer_fs_res', reqId: ev.reqId, ok: false, error: 'Peer has no shared folder handler.' }));
            return;
          }
          this.peerFsHandler(ev)
            .then((data) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'peer_fs_res', reqId: ev.reqId, ok: true, data }));
              }
            })
            .catch((err) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify({ type: 'peer_fs_res', reqId: ev.reqId, ok: false, error: err instanceof Error ? err.message : String(err) }));
              }
            });
          return;
        } else if (ev.type === 'room_deleted') {
          this.revoked = true;
        }
        this.emit('event', ev);
      } catch {
        // ignore
      }
    });

    ws.on('close', (code) => {
      if (this.ws !== ws) return;
      this.connected = false;
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (code === 4003 || code === 4004) {
        this.revoked = true;
      }
      // Recover any WebSocket frames sent into a dying socket before server ACK arrived!
      const unacked = Array.from(this.pendingWsSends.values());
      this.pendingWsSends.clear();
      for (const u of unacked) {
        this.markMessagePending(u.clientMsgId);
        this.emit('ws_send_unacked', u);
      }

      this.emit('event', { type: 'connection', connected: false, code });
      // Do not retry if explicitly revoked/kicked (4003)
      if (!this.disposed && !this.revoked) {
        // Attempt rapid failover to an online Co-Host while continuing Primary Host recovery polling!
        this.activeCoHostUrl = '';
        this.activeCoHostToken = '';
        this.activeCoHostName = '';
        this.ensurePrimaryRecoveryPoller();
        this.tryFailoverToCoHost()
          .then(async (switched) => {
            if (switched) {
              // Replay any unacknowledged messages straight to the newly elected Co-Host so teammates get them live!
              for (const u of unacked) {
                try {
                  await this.sendMessage(
                    u.content,
                    u.replyToId,
                    u.channelId,
                    u.localSenderName,
                    u.attachments,
                    u.preferredModelId,
                    u.clientMsgId,
                  );
                } catch {
                  // Stays safely in Primary outbox
                }
              }
            } else if (!this.disposed && !this.revoked && !this.connected) {
              const delay = Math.min(12_000, 900 * Math.pow(1.5, this.reconnectAttempts));
              this.reconnectAttempts += 1;
              this.reconnectTimer = setTimeout(() => this.openWebSocket(), delay);
              this.ensureFallbackPoller();
            }
          })
          .catch(() => {});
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
      const prevIds = new Set((this.cachedBundle?.messages || []).map((m) => m.id));
      this.fetchBundle()
        .then((bundle) => {
          let added = false;
          for (const m of bundle.messages) {
            if (!prevIds.has(m.id)) {
              added = true;
              this.emit('event', { type: 'message_created', message: m });
            }
          }
          if (added) {
            this.emit('event', { type: 'room_updated', room: bundle.room });
          }
        })
        .catch(() => {
          // ignore transient poll errors while reconnecting
        });
    }, 1800);
  }
}
