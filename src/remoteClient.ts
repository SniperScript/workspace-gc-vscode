import { EventEmitter } from 'events';
import { WebSocket } from 'ws';
import type {
  AiModelDescriptor,
  ChatAttachment,
  ChatMessage,
  JoinedRemoteRoomRecord,
  NameChangeRequest,
  PeerActivity,
  ProjectSyncManifest,
  RoomApproval,
  RoomArtifact,
  RoomBundle,
  RoomStatus,
  RoomSummary,
  RoomTask,
  ScheduledPrompt,
  SyncFilePayload,
  UserIdentity,
} from './types';

function buildHeaders(memberToken?: string): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    'bypass-tunnel-reminder': 'true',
    'User-Agent': 'workspace-gc-vscode/0.9.9',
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
    this.ensureFallbackPoller();
  }

  dispose(): void {
    this.disposed = true;
    this.connected = false;
    if (this.pingTimer) clearInterval(this.pingTimer);
    if (this.pollTimer) clearInterval(this.pollTimer);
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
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
  ): Promise<ChatMessage> {
    const clientMsgId = `cli_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}`,
      { method: 'DELETE', headers: buildHeaders(this.record.memberToken) },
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/channels/${encodeURIComponent(channelId)}/leave`,
      { method: 'POST', headers: buildHeaders(this.record.memberToken) },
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
  }): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/ai-reply`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/request`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/${encodeURIComponent(approvalId)}/complete`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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

  async editMessage(messageId: string, content: string): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/messages/${encodeURIComponent(messageId)}`,
      {
        method: 'DELETE',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/streams/${encodeURIComponent(streamId)}/cancel`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
      },
      1,
      5000,
    ).catch(() => {});
  }

  async forceStopRoom(): Promise<{ stoppedStreams: number; cancelledApprovals: number }> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/force-stop`,
      { method: 'POST', headers: buildHeaders(this.record.memberToken) },
      1,
      8000,
    );
    if (!resp.ok) return { stoppedStreams: 0, cancelledApprovals: 0 };
    return (await resp.json()) as { stoppedStreams: number; cancelledApprovals: number };
  }

  async cancelApproval(approvalId: string): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/approvals/${encodeURIComponent(approvalId)}/cancel`,
      { method: 'POST', headers: buildHeaders(this.record.memberToken) },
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

  sendActivity(filePath: string, line: number): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'activity', filePath, line }));
    }
  }

  async createTask(title: string, assignee?: string): Promise<RoomTask> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'PATCH',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify(patch),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Update task failed (${resp.status})`);
    }
  }

  async deleteTask(taskId: string): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/tasks/${encodeURIComponent(taskId)}`,
      { method: 'DELETE', headers: buildHeaders(this.record.memberToken) },
    );
  }

  async createPoll(channelId: string, question: string, options: string[], allowMultiple: boolean): Promise<ChatMessage> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/polls`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/polls/${encodeURIComponent(messageId)}/vote`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/schedules`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/schedules/${encodeURIComponent(scheduleId)}`,
      { method: 'DELETE', headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to remove schedule (${resp.status})`);
    }
  }

  async setAdmin(targetUserId: string, makeAdmin: boolean): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/admins`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ targetUserId, makeAdmin }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Admin update failed (${resp.status})`);
    }
  }

  async kickMember(targetUserId: string): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/kick`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ targetUserId }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Kick failed (${resp.status})`);
    }
  }

  async deleteRoom(): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}`,
      { method: 'DELETE', headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Delete GC failed (${resp.status})`);
    }
  }

  async updateAvatar(patch: { avatarUrl?: string; avatarDataUrl?: string }): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/avatar`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/name-requests`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/name-requests/${encodeURIComponent(requestId)}/decide`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ decision }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Decision failed (${resp.status})`);
    }
  }

  async directRenameMember(targetUserId: string, newName: string): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/rename`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ targetUserId, newName }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Rename failed (${resp.status})`);
    }
  }

  async fetchFilesManifest(): Promise<ProjectSyncManifest> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files`,
      { headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to list files (${resp.status})`);
    }
    return (await resp.json()) as ProjectSyncManifest;
  }

  async readFileContent(relPath: string): Promise<SyncFilePayload> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files/content?path=${encodeURIComponent(relPath)}`,
      { headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Failed to read file (${resp.status})`);
    }
    return (await resp.json()) as SyncFilePayload;
  }

  async writeFileContent(relPath: string, content: string, encoding: 'utf8' | 'base64' = 'utf8'): Promise<{ revision: number }> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/files/write`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/sync/pull`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ paths }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Pull sync failed (${resp.status})`);
    }
    return (await resp.json()) as { revision: number; files: SyncFilePayload[] };
  }

  async pushSyncBatch(files: SyncFilePayload[]): Promise<{ revision: number; written: string[]; deleted: string[] }> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/sync/push`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ files }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Push sync failed (${resp.status})`);
    }
    return (await resp.json()) as { revision: number; written: string[]; deleted: string[] };
  }

  async updateRoomSettings(patch: {
    autoApproveLocalAi?: boolean;
    baseModelId?: string;
    baseModelAutoReply?: boolean;
    notes?: string;
  }): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/settings`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files`,
      { headers: buildHeaders(this.record.memberToken) },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file list failed (${resp.status})`);
    }
    return (await resp.json()) as ProjectSyncManifest;
  }

  async readPeerFile(peerUserId: string, relPath: string): Promise<SyncFilePayload> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/content?path=${encodeURIComponent(relPath)}`,
      { headers: buildHeaders(this.record.memberToken) },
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/write`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ path: relPath, content, encoding }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file write failed (${resp.status})`);
    }
  }

  async deletePeerFile(peerUserId: string, relPath: string): Promise<void> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/peers/${encodeURIComponent(peerUserId)}/files/delete`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
        body: JSON.stringify({ path: relPath }),
      },
    );
    if (!resp.ok) {
      const err = (await resp.json().catch(() => ({}))) as { detail?: string };
      throw new Error(err.detail || `Peer file delete failed (${resp.status})`);
    }
  }

  async fetchSharedLocalModels(): Promise<AiModelDescriptor[]> {
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/local-ai/models`,
      { headers: buildHeaders(this.record.memberToken) },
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
    const base = this.record.hostUrl.replace(/\/+$/, '');
    const resp = await fetchWithTunnelRetry(
      `${base}/api/rooms/${encodeURIComponent(this.record.remoteRoomId)}/local-ai/chat`,
      {
        method: 'POST',
        headers: buildHeaders(this.record.memberToken),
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
    this.scheduleSnapshotEmit();
  }

  private mergeMessage(msg: ChatMessage): void {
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
    const wsBase = this.record.hostUrl
      .replace(/\/+$/, '')
      .replace(/^https:/i, 'wss:')
      .replace(/^http:/i, 'ws:');
    const wsUrl = `${wsBase}/ws?token=${encodeURIComponent(this.record.memberToken)}`;

    const ws = new WebSocket(wsUrl, {
      handshakeTimeout: 6000,
      maxPayload: 5 * 1024 * 1024,
      headers: {
        Authorization: `Bearer ${this.record.memberToken}`,
        'bypass-tunnel-reminder': 'true',
        'User-Agent': 'workspace-gc-vscode/0.9.9',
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
      if (this.peerShareMeta) {
        ws.send(JSON.stringify({ type: 'peer_share_register', ...this.peerShareMeta }));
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
            connected: this.connected,
          };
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
      this.connected = false;
      if (this.pingTimer) {
        clearInterval(this.pingTimer);
        this.pingTimer = null;
      }
      if (code === 4003 || code === 4004) {
        this.revoked = true;
      }
      this.emit('event', { type: 'connection', connected: false, code });
      // Do not retry if explicitly revoked/kicked (4003)
      if (!this.disposed && !this.revoked) {
        const delay = Math.min(12_000, 900 * Math.pow(1.5, this.reconnectAttempts));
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
