import * as fs from 'fs';
import * as path from 'path';
import { EventEmitter } from 'events';
import { CyberproofHostHub } from './hub';
import { performRemoteJoin, RemoteRoomClient } from './remoteClient';
import { decodeInviteToken, encodeInviteToken } from './security';
import { WorkspaceGcStore } from './store';
import {
  buildProjectManifest,
  collectLocalPayloadsForPush,
  computePathsToPull,
  ensureDefaultProjectFolder,
  readJailedFileForSync,
  writeJailedSyncPayloads,
} from './syncEngine';
import type {
  AiModelDescriptor,
  ChatAttachment,
  ChatMessage,
  JoinedRemoteRoomRecord,
  ProjectSyncManifest,
  RoomApproval,
  RoomBundle,
  RoomSummary,
  RoomTask,
  SyncFilePayload,
  TunnelStatus,
  UserIdentity,
} from './types';

/**
 * Multi-GC Federation Coordinator
 * -------------------------------
 * Lets a developer simultaneously:
 * - Host multiple local Group Chats (each isolated to its own project folder & secret)
 * - Stay connected to multiple friends' remote Group Chats on different PCs/networks
 * without any Group Chat blocking, leaking into, or disconnecting another.
 */
export class FederationManager extends EventEmitter {
  private readonly remoteClients = new Map<string, RemoteRoomClient>();
  private readonly lastSyncedPathsByRoom = new Map<string, Set<string>>();

  constructor(
    public readonly store: WorkspaceGcStore,
    public readonly hub: CyberproofHostHub,
  ) {
    super();

    this.hub.on('room_event', (roomId: string, payload: Record<string, unknown>) => {
      this.emit('changed', `local:${roomId}`, payload);
    });
    this.hub.on('tunnel_changed', (st: TunnelStatus) => {
      this.emit('tunnel_changed', st);
    });
  }

  async initialize(defaultUserName = 'Developer'): Promise<void> {
    this.store.getOrCreateLocalProfile(defaultUserName);
    await this.hub.start();

    // Reconnect all previously joined remote Group Chats concurrently
    for (const rec of this.store.listJoinedRemoteRooms()) {
      this.mountRemoteClient(rec);
    }
  }

  async shutdown(): Promise<void> {
    for (const client of this.remoteClients.values()) {
      client.dispose();
    }
    this.remoteClients.clear();
    await this.hub.stop();
  }

  getLocalUser(): UserIdentity {
    return this.store.getOrCreateLocalProfile();
  }

  getMyUserIdForRoom(roomKey: string): string {
    if (roomKey.startsWith('local:')) {
      return this.getLocalUser().id;
    }
    const rec = this.store.getJoinedRemoteRoom(roomKey);
    return rec ? rec.myRemoteUserId : this.getLocalUser().id;
  }

  listAllRooms(): RoomSummary[] {
    const hosted = this.store
      .listHostedRooms()
      .map((r) => this.hub.getHostedRoomSummary(r.id))
      .filter((r): r is RoomSummary => Boolean(r));

    const remote = Array.from(this.remoteClients.values()).map((c) => c.getCachedSummary());

    return [...hosted, ...remote].sort((a, b) =>
      b.lastActivityAt.localeCompare(a.lastActivityAt),
    );
  }

  async getRoomBundle(roomKey: string, forceRefresh = false): Promise<RoomBundle | null> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      return this.hub.getHostedRoomBundle(roomId);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) return null;
    const cached = client.getHydratedBundle();
    // ZERO-LAG FIX: serve instantly from live WS-hydrated memory unless forceRefresh is explicitly requested!
    if (!forceRefresh && cached.room.hostUserId) {
      return cached;
    }
    try {
      return await client.fetchBundle();
    } catch {
      return cached;
    }
  }

  createHostedRoom(params: {
    name: string;
    folderPath?: string;
    projectTag?: string;
  }): RoomSummary {
    const me = this.getLocalUser();
    const created = this.store.createHostedRoom({
      name: params.name,
      hostUserId: me.id,
      folderPath: params.folderPath,
      projectTag: params.projectTag,
    });
    const summary = this.hub.getHostedRoomSummary(created.id)!;
    this.emit('changed', summary.key, { type: 'room_created', room: summary });
    return summary;
  }

  async joinRemoteRoomByToken(rawInviteToken: string, displayName?: string): Promise<RoomSummary> {
    const decoded = decodeInviteToken(rawInviteToken);
    const roomKey = `remote:${Buffer.from(`${decoded.h}|${decoded.r}`).toString('base64url')}`;
    const existing =
      this.store.getJoinedRemoteRoom(roomKey) ||
      this.store.findJoinedRemoteRoomByRemoteId(decoded.r);
    const me = this.getLocalUser();
    const chosenName = String(displayName || '').trim();
    const effectiveUser: UserIdentity = chosenName ? { ...me, name: chosenName.slice(0, 60) } : me;

    const joined = await performRemoteJoin({
      hostUrl: decoded.h,
      remoteRoomId: decoded.r,
      roomSecret: decoded.s,
      localUser: effectiveUser,
      existingRemoteUserId: existing?.myRemoteUserId,
    });

    // If host URL rotated (tunnel restarted), clean up old client record to prevent duplicates
    if (existing && existing.key !== roomKey) {
      const oldClient = this.remoteClients.get(existing.key);
      if (oldClient) {
        oldClient.dispose();
        this.remoteClients.delete(existing.key);
      }
      this.store.removeJoinedRemoteRoom(existing.key);
    }

    const rec: JoinedRemoteRoomRecord = {
      key: roomKey,
      remoteRoomId: decoded.r,
      hostUrl: decoded.h,
      roomSecret: decoded.s,
      memberToken: joined.memberToken,
      myRemoteUserId: joined.user.id,
      cachedName: joined.bundle.room.name || decoded.n || 'Group Chat',
      projectTag: joined.bundle.room.projectTag || 'Remote',
      localFolderPath:
        existing?.localFolderPath ||
        ensureDefaultProjectFolder(
          joined.bundle.room.name || decoded.n || 'project',
          decoded.r.slice(-5),
        ),
      sharedFolderPath: existing?.sharedFolderPath,
      allowTeamPeerFs: existing?.allowTeamPeerFs !== false,
      joinedAt: new Date().toISOString(),
    };
    this.store.saveJoinedRemoteRoom(rec);
    this.store.saveRemoteRoomSnapshot(roomKey, joined.bundle);

    const prevClient = this.remoteClients.get(roomKey);
    if (prevClient) prevClient.dispose();

    const client = this.mountRemoteClient(rec, joined.bundle);
    const summary = client.getCachedSummary();
    this.emit('changed', roomKey, { type: 'room_joined', room: summary });
    return summary;
  }

  private mountRemoteClient(rec: JoinedRemoteRoomRecord, initialBundle?: RoomBundle): RemoteRoomClient {
    const client = new RemoteRoomClient(rec);
    client.setPeerFsHandler(async (req) => {
      const latest = this.store.getJoinedRemoteRoom(rec.key) || rec;
      const root = latest.sharedFolderPath || latest.localFolderPath || '';
      if (!root || !fs.existsSync(root)) {
        throw new Error('This teammate has not shared a folder yet.');
      }
      const writable = latest.allowTeamPeerFs !== false;
      if (req.op === 'list') {
        return buildProjectManifest(root, latest.remoteRoomId, 1);
      }
      if (req.op === 'read') {
        return readJailedFileForSync(root, String(req.path || ''));
      }
      if (!writable) {
        throw new Error('This teammate shared their folder as Read-Only.');
      }
      if (req.op === 'write') {
        return writeJailedSyncPayloads(root, [
          {
            path: String(req.path || ''),
            content: String(req.content || ''),
            encoding: req.encoding === 'base64' ? 'base64' : 'utf8',
          },
        ]);
      }
      if (req.op === 'delete') {
        return writeJailedSyncPayloads(root, [
          { path: String(req.path || ''), content: '', encoding: 'utf8', deleted: true },
        ]);
      }
      throw new Error(`Unsupported peer FS op: ${req.op}`);
    });
    const shareRoot = rec.sharedFolderPath || rec.localFolderPath || '';
    if (shareRoot) {
      client.registerPeerShare(path.basename(shareRoot), rec.allowTeamPeerFs !== false);
    }
    client.on('event', (ev: Record<string, unknown>) => {
      if (ev.type === 'host_url_updated' && typeof ev.hostUrl === 'string') {
        const curRec = this.store.getJoinedRemoteRoom(rec.key);
        if (curRec) {
          this.store.saveJoinedRemoteRoom({ ...curRec, hostUrl: ev.hostUrl.replace(/\/+$/, '') });
        }
      }
      this.emit('changed', rec.key, ev);
    });
    client.on('snapshot', (bundle: RoomBundle) => {
      this.store.saveRemoteRoomSnapshot(rec.key, bundle);
    });
    this.remoteClients.set(rec.key, client);
    const hydratedInit = initialBundle || this.store.getRemoteRoomSnapshot(rec.key) || undefined;
    client.connect(hydratedInit).catch(() => {});
    return client;
  }

  buildInviteToken(roomKey: string): string {
    if (roomKey.startsWith('local:')) {
      return this.hub.buildRoomInviteToken(roomKey.slice('local:'.length));
    }
    const rec = this.store.getJoinedRemoteRoom(roomKey);
    if (!rec) throw new Error('Room not found.');
    return encodeInviteToken({
      h: rec.hostUrl,
      r: rec.remoteRoomId,
      s: rec.roomSecret,
      n: rec.cachedName,
    });
  }

  async sendMessage(
    roomKey: string,
    content: string,
    replyToId: string | null = null,
    channelId = 'general',
    attachments: ChatAttachment[] = [],
    preferredModelId?: string,
  ): Promise<ChatMessage> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const res = await this.hub.postMessageAsUser(
        roomId,
        this.getLocalUser().id,
        content,
        replyToId,
        channelId,
        undefined,
        attachments,
        preferredModelId,
      );
      return res.message;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    return client.sendMessage(
      content,
      replyToId,
      channelId,
      this.getLocalUser().name,
      attachments,
      preferredModelId,
    );
  }

  async createSubgroupChannel(
    roomKey: string,
    name: string,
    memberIds: string[],
    description?: string,
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      this.hub.createSubgroupChannel(roomId, this.getLocalUser().id, name, memberIds, description);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    await client.createSubgroupChannel(name, memberIds, description);
  }

  async deleteSubgroupChannel(roomKey: string, channelId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.deleteSubgroupChannelAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, channelId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    await client.deleteSubgroupChannel(channelId);
  }

  async updateSubgroupChannel(
    roomKey: string,
    channelId: string,
    patch: { name?: string; description?: string; memberIds?: string[] },
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.updateSubgroupChannelAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, channelId, patch);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    await client.updateSubgroupChannel(channelId, patch);
  }

  async leaveSubgroupChannel(roomKey: string, channelId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.leaveSubgroupChannelAsUser(roomKey.slice('local:'.length), this.getLocalUser().id, channelId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    await client.leaveSubgroupChannel(channelId);
  }

  async postRemoteAiReply(
    roomKey: string,
    payload: {
      channelId: string;
      modelId: string;
      modelLabel: string;
      content: string;
      replyToId?: string | null;
      isError?: boolean;
      thoughts?: string;
      toolEvents?: ChatMessage['toolEvents'];
      tokenUsage?: ChatMessage['tokenUsage'];
    },
  ): Promise<ChatMessage> {
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    return client.postAiReply(payload);
  }

  sendRemoteAiStream(
    roomKey: string,
    payload: { channelId: string; streamId: string; senderName: string; text: string; done: boolean },
  ): void {
    this.remoteClients.get(roomKey)?.sendAiStream(payload);
  }

  async requestRemoteApprovals(
    roomKey: string,
    payload: {
      channelId: string;
      modelLabel: string;
      toolName: string;
      toolArgs: Record<string, unknown>;
      targetUsers?: string[];
    },
  ): Promise<RoomApproval[]> {
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    return client.requestCrossMachineApprovals(payload);
  }

  async completeRemotePeerApproval(
    roomKey: string,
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
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Not connected to remote Group Chat.');
    return client.completePeerApproval(approvalId, decision, result);
  }

  async toggleReaction(roomKey: string, messageId: string, emoji: string): Promise<ChatMessage> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      return this.hub.toggleReactionAsUser(roomId, this.getLocalUser().id, messageId, emoji);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.toggleReaction(messageId, emoji);
  }

  async togglePin(roomKey: string, messageId: string): Promise<ChatMessage> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      return this.hub.togglePinAsUser(roomId, messageId);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.togglePin(messageId);
  }

  async editMessage(roomKey: string, messageId: string, content: string): Promise<ChatMessage> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      return this.hub.editMessageAsUser(roomId, this.getLocalUser().id, messageId, content);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.editMessage(messageId, content);
  }

  async deleteMessage(roomKey: string, messageId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      this.hub.deleteMessageAsUser(roomId, this.getLocalUser().id, messageId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.deleteMessage(messageId);
  }

  async cancelStream(roomKey: string, streamId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.cancelStream(roomKey.slice('local:'.length), streamId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (client) await client.cancelStream(streamId);
  }

  async forceStopRoom(roomKey: string): Promise<{ stoppedStreams: number; cancelledApprovals: number }> {
    if (roomKey.startsWith('local:')) {
      return this.hub.forceStopRoomProcesses(roomKey.slice('local:'.length), this.getLocalUser().name);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) return { stoppedStreams: 0, cancelledApprovals: 0 };
    return client.forceStopRoom();
  }

  async cancelApproval(roomKey: string, approvalId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.cancelApprovalAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, approvalId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.cancelApproval(approvalId);
  }

  sendTyping(roomKey: string, isTyping: boolean, channelId = 'general'): void {
    if (!roomKey.startsWith('local:')) {
      this.remoteClients.get(roomKey)?.sendTyping(isTyping, channelId);
    }
  }

  sendActivity(roomKey: string, filePath: string, line = 1): void {
    const clean = String(filePath || '').trim();
    const safeLine = Math.max(1, Math.floor(line || 1));
    if (!clean) return;
    if (roomKey.startsWith('local:')) {
      const me = this.getLocalUser();
      this.hub.setPeerActivity(roomKey.slice('local:'.length), me.id, me.name, clean, safeLine);
      return;
    }
    this.remoteClients.get(roomKey)?.sendActivity(clean, safeLine);
  }

  async createTask(
    roomKey: string,
    title: string,
    assignee = '',
    _channelId = 'general',
  ): Promise<RoomTask> {
    if (roomKey.startsWith('local:')) {
      return this.hub.createTaskAsUser(
        roomKey.slice('local:'.length),
        this.getLocalUser().id,
        title,
        assignee,
      );
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.createTask(title, assignee);
  }

  async updateTask(
    roomKey: string,
    taskId: string,
    patch: { status?: RoomTask['status']; title?: string; assignee?: string },
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.updateTaskAsUser(
        roomKey.slice('local:'.length),
        taskId,
        patch,
      );
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.updateTask(taskId, patch);
  }

  async deleteTask(roomKey: string, taskId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.deleteTaskAsUser(roomKey.slice('local:'.length), taskId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.deleteTask(taskId);
  }

  async createPoll(
    roomKey: string,
    channelId: string,
    question: string,
    options: string[],
    allowMultiple: boolean,
  ): Promise<ChatMessage> {
    if (roomKey.startsWith('local:')) {
      return this.hub.createPollAsUser(
        roomKey.slice('local:'.length),
        this.getLocalUser().id,
        channelId,
        question,
        options,
        allowMultiple,
      );
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.createPoll(channelId, question, options, allowMultiple);
  }

  async votePoll(roomKey: string, messageId: string, optionId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.votePollAsUser(roomKey.slice('local:'.length), this.getLocalUser().id, messageId, optionId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.votePoll(messageId, optionId);
  }

  async createSchedule(
    roomKey: string,
    channelId: string,
    prompt: string,
    delayMinutes: number,
    intervalMinutes: number,
    modelMention?: string,
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.createScheduleAsUser(
        roomKey.slice('local:'.length),
        this.getLocalUser().id,
        channelId,
        prompt,
        delayMinutes,
        intervalMinutes,
        modelMention,
      );
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.createSchedule(channelId, prompt, delayMinutes, intervalMinutes, modelMention);
  }

  async deleteSchedule(roomKey: string, scheduleId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.deleteScheduleAsUser(roomKey.slice('local:'.length), this.getLocalUser().id, scheduleId);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.deleteSchedule(scheduleId);
  }

  async setRoomAdmin(roomKey: string, targetUserId: string, makeAdmin: boolean): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.setRoomAdminAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, targetUserId, makeAdmin);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.setAdmin(targetUserId, makeAdmin);
  }

  async kickMember(roomKey: string, targetUserId: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.kickMember(roomKey.slice('local:'.length), targetUserId, this.getLocalUser().id);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.kickMember(targetUserId);
  }

  async deleteRoomAsAdmin(roomKey: string): Promise<boolean> {
    if (roomKey.startsWith('local:')) {
      const ok = this.hub.deleteHostedRoomAsActor(roomKey.slice('local:'.length), this.getLocalUser().id);
      this.emit('changed', roomKey, { type: 'room_removed' });
      return ok;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.deleteRoom();
    client.dispose();
    this.remoteClients.delete(roomKey);
    const ok = this.store.removeJoinedRemoteRoom(roomKey);
    this.emit('changed', roomKey, { type: 'room_removed' });
    return ok;
  }

  async syncMyAvatarToAllRooms(patch: { avatarUrl?: string; avatarDataUrl?: string }): Promise<void> {
    const me = this.getLocalUser();
    this.store.updateLocalProfile({
      avatarUrl: patch.avatarUrl || '',
      avatarDataUrl: patch.avatarDataUrl || '',
    });
    for (const room of this.store.listHostedRooms()) {
      this.hub.notifyRoomSummaryUpdated(room.id);
      this.emit('changed', `local:${room.id}`, { type: 'avatar_updated', userId: me.id });
    }
    for (const [roomKey, client] of this.remoteClients.entries()) {
      client.updateAvatar(patch).catch(() => {});
      this.emit('changed', roomKey, { type: 'avatar_updated', userId: me.id });
    }
  }

  async requestNameChange(roomKey: string, requestedName: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.requestNameChangeAsUser(roomKey.slice('local:'.length), this.getLocalUser().id, requestedName);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.requestNameChange(requestedName);
  }

  async decideNameChange(roomKey: string, requestId: string, decision: 'approved' | 'denied'): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.decideNameChangeAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, requestId, decision);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.decideNameChange(requestId, decision);
  }

  async directRenameMember(roomKey: string, targetUserId: string, newName: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.directRenameMemberAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, targetUserId, newName);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.directRenameMember(targetUserId, newName);
  }

  async setAutoApproveLocalAi(roomKey: string, enabled: boolean): Promise<void> {
    await this.updateRoomSettings(roomKey, { autoApproveLocalAi: enabled });
  }

  async updateRoomSettings(
    roomKey: string,
    patch: { autoApproveLocalAi?: boolean; baseModelId?: string; baseModelAutoReply?: boolean; notes?: string },
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      this.hub.updateRoomSettingsAsActor(roomKey.slice('local:'.length), this.getLocalUser().id, patch);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.updateRoomSettings(patch);
  }

  // --- Bidirectional Peer Shared PC Folders ---

  setPeerShareFolder(
    roomKey: string,
    patch: { sharedFolderPath?: string; allowTeamPeerFs?: boolean },
  ): void {
    if (roomKey.startsWith('local:')) return;
    const updated = this.store.updateRemoteRoomShareSettings(roomKey, patch);
    const client = this.remoteClients.get(roomKey);
    if (updated && client) {
      client.updateRecord(updated);
      const shareRoot = updated.sharedFolderPath || updated.localFolderPath || '';
      client.registerPeerShare(shareRoot ? path.basename(shareRoot) : '', updated.allowTeamPeerFs !== false);
    }
  }

  async fetchPeerFiles(roomKey: string, peerUserId: string): Promise<ProjectSyncManifest> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const room = this.store.getHostedRoom(roomId);
      if (!room) throw new Error('Room not found.');
      if (peerUserId === room.hostUserId) return this.hub.getHostedRoomFilesManifest(roomId);
      return this.hub.requestPeerFs<ProjectSyncManifest>(roomId, peerUserId, 'list', {});
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.fetchPeerFiles(peerUserId);
  }

  async readPeerFile(roomKey: string, peerUserId: string, relPath: string): Promise<SyncFilePayload> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const room = this.store.getHostedRoom(roomId);
      if (!room) throw new Error('Room not found.');
      if (peerUserId === room.hostUserId) {
        return readJailedFileForSync(room.folderPath, relPath);
      }
      return this.hub.requestPeerFs<SyncFilePayload>(roomId, peerUserId, 'read', { path: relPath });
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.readPeerFile(peerUserId, relPath);
  }

  async writePeerFile(
    roomKey: string,
    peerUserId: string,
    relPath: string,
    content: string,
    encoding: 'utf8' | 'base64' = 'utf8',
  ): Promise<void> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const room = this.store.getHostedRoom(roomId);
      if (!room) throw new Error('Room not found.');
      if (peerUserId === room.hostUserId) {
        writeJailedSyncPayloads(room.folderPath, [{ path: relPath, content, encoding }]);
        this.hub.notifyHostedFilesChanged(roomId, [relPath]);
        return;
      }
      await this.hub.requestPeerFs(roomId, peerUserId, 'write', { path: relPath, content, encoding });
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.writePeerFile(peerUserId, relPath, content, encoding);
  }

  async deletePeerFile(roomKey: string, peerUserId: string, relPath: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const room = this.store.getHostedRoom(roomId);
      if (!room) throw new Error('Room not found.');
      if (peerUserId === room.hostUserId) {
        writeJailedSyncPayloads(room.folderPath, [{ path: relPath, content: '', encoding: 'utf8', deleted: true }]);
        this.hub.notifyHostedFilesChanged(roomId, [relPath]);
        return;
      }
      await this.hub.requestPeerFs(roomId, peerUserId, 'delete', { path: relPath });
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.deletePeerFile(peerUserId, relPath);
  }

  // --- Shared File Explorer, Offline Auto Pull/Push Mirror & Host Shared Local AI ---

  async fetchProjectManifest(roomKey: string): Promise<ProjectSyncManifest> {
    if (roomKey.startsWith('local:')) {
      return this.hub.getHostedRoomFilesManifest(roomKey.slice('local:'.length));
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.fetchFilesManifest();
  }

  async readProjectFile(roomKey: string, relPath: string): Promise<SyncFilePayload> {
    if (roomKey.startsWith('local:')) {
      const room = this.store.getHostedRoom(roomKey.slice('local:'.length));
      if (!room || !room.folderPath) throw new Error('No folder bound to this Group Chat.');
      return readJailedFileForSync(room.folderPath, relPath);
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.readFileContent(relPath);
  }

  async writeProjectFile(roomKey: string, relPath: string, content: string): Promise<void> {
    if (roomKey.startsWith('local:')) {
      const roomId = roomKey.slice('local:'.length);
      const room = this.store.getHostedRoom(roomId);
      if (!room || !room.folderPath) throw new Error('No folder bound to this Group Chat.');
      writeJailedSyncPayloads(room.folderPath, [{ path: relPath, content, encoding: 'utf8' }]);
      this.hub.notifyHostedFilesChanged(roomId, [relPath]);
      return;
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    await client.writeFileContent(relPath, content, 'utf8');
    const rec = this.store.getJoinedRemoteRoom(roomKey);
    if (rec?.localFolderPath) {
      writeJailedSyncPayloads(rec.localFolderPath, [{ path: relPath, content, encoding: 'utf8' }]);
    }
  }

  async syncPullRemoteRoom(
    roomKey: string,
    overrideLocalFolder?: string,
    preloadedManifest?: ProjectSyncManifest,
  ): Promise<{ localMirrorPath: string; pulledCount: number; deletedCount: number; totalFiles: number; revision: number }> {
    if (roomKey.startsWith('local:')) {
      const manifest = preloadedManifest || (await this.fetchProjectManifest(roomKey));
      const room = this.store.getHostedRoom(roomKey.slice('local:'.length));
      return {
        localMirrorPath: room?.folderPath || '',
        pulledCount: 0,
        deletedCount: 0,
        totalFiles: manifest.files.filter((f) => f.type === 'file').length,
        revision: manifest.revision,
      };
    }
    const client = this.remoteClients.get(roomKey);
    const rec = this.store.getJoinedRemoteRoom(roomKey);
    if (!client || !rec) throw new Error('Remote Group Chat unavailable.');

    let localDir = overrideLocalFolder || rec.localFolderPath || '';
    if (!localDir) {
      localDir = ensureDefaultProjectFolder(rec.cachedName || 'project', rec.remoteRoomId.slice(-5));
      this.store.setRemoteRoomLocalFolder(roomKey, localDir);
    }
    fs.mkdirSync(localDir, { recursive: true });

    const manifest = preloadedManifest || (await client.fetchFilesManifest());
    const prevKnown = this.lastSyncedPathsByRoom.get(roomKey);
    const { pathsToPull, dirsToEnsure, pathsToDelete } = computePathsToPull(manifest, localDir, prevKnown);
    for (const d of dirsToEnsure) {
      try {
        fs.mkdirSync(path.join(localDir, d), { recursive: true });
      } catch {
        // ignore invalid dir
      }
    }

    // Batch by BOTH file count (<=15) AND size (<=1.5 MB) so tunnel requests stay fast and never exceed body limits!
    const sizeByPath = new Map<string, number>();
    for (const f of manifest.files) {
      if (f.type === 'file') sizeByPath.set(f.path, f.size || 0);
    }
    const batches: string[][] = [];
    let curBatch: string[] = [];
    let curBytes = 0;
    for (const rel of pathsToPull) {
      const sz = sizeByPath.get(rel) || 0;
      if (curBatch.length >= 15 || (curBatch.length > 0 && curBytes + sz > 1_500_000)) {
        batches.push(curBatch);
        curBatch = [];
        curBytes = 0;
      }
      curBatch.push(rel);
      curBytes += sz;
    }
    if (curBatch.length > 0) batches.push(curBatch);

    let pulledCount = 0;
    for (const chunk of batches) {
      const batch = await client.pullSyncBatch(chunk);
      const res = writeJailedSyncPayloads(localDir, batch.files || []);
      pulledCount += res.written.length;
    }

    let deletedCount = 0;
    if (pathsToDelete.length > 0) {
      const delRes = writeJailedSyncPayloads(
        localDir,
        pathsToDelete.map((p) => ({ path: p, content: '', encoding: 'utf8', deleted: true })),
      );
      deletedCount = delRes.deleted.length;
    }

    this.lastSyncedPathsByRoom.set(
      roomKey,
      new Set(manifest.files.filter((f) => f.type === 'file').map((f) => f.path)),
    );

    return {
      localMirrorPath: localDir,
      pulledCount,
      deletedCount,
      totalFiles: manifest.files.filter((f) => f.type === 'file').length,
      revision: manifest.revision,
    };
  }

  async syncPushRemoteRoom(
    roomKey: string,
    specificRelPaths?: string[],
    overrideLocalFolder?: string,
    deletedRelPaths?: string[],
  ): Promise<{ pushedCount: number; deletedCount: number; revision: number }> {
    if (roomKey.startsWith('local:')) {
      const rev = this.hub.notifyHostedFilesChanged(
        roomKey.slice('local:'.length),
        specificRelPaths || [],
        deletedRelPaths || [],
      );
      return {
        pushedCount: specificRelPaths?.length || 0,
        deletedCount: deletedRelPaths?.length || 0,
        revision: rev,
      };
    }
    const client = this.remoteClients.get(roomKey);
    const rec = this.store.getJoinedRemoteRoom(roomKey);
    if (!client || !rec) throw new Error('Remote Group Chat unavailable.');
    const localDir = overrideLocalFolder || rec.localFolderPath || '';
    if (!localDir || !fs.existsSync(localDir)) {
      return { pushedCount: 0, deletedCount: 0, revision: 0 };
    }
    const manifest = await client.fetchFilesManifest().catch(() => null);
    const payloads = collectLocalPayloadsForPush(localDir, manifest, specificRelPaths, deletedRelPaths);
    if (payloads.length === 0) {
      return { pushedCount: 0, deletedCount: 0, revision: manifest?.revision || 0 };
    }

    // Chunk push batches by count & byte size so large multi-file AI edits never hit 5MB limit
    const chunks: SyncFilePayload[][] = [];
    let cur: SyncFilePayload[] = [];
    let curBytes = 0;
    for (const p of payloads) {
      const sz = Buffer.byteLength(p.content || '', 'utf8');
      if (cur.length >= 35 || (cur.length > 0 && curBytes + sz > 1_800_000)) {
        chunks.push(cur);
        cur = [];
        curBytes = 0;
      }
      cur.push(p);
      curBytes += sz;
    }
    if (cur.length > 0) chunks.push(cur);

    let pushedCount = 0;
    let deletedCount = 0;
    let revision = manifest?.revision || 0;
    for (const chunk of chunks) {
      const res = await client.pushSyncBatch(chunk);
      pushedCount += res.written.length;
      deletedCount += res.deleted.length;
      revision = res.revision;
    }
    return { pushedCount, deletedCount, revision };
  }

  async fetchHostSharedLocalModels(roomKey: string): Promise<AiModelDescriptor[]> {
    if (roomKey.startsWith('local:')) {
      return this.hub.getHostSharedLocalModels();
    }
    const client = this.remoteClients.get(roomKey);
    if (!client) return [];
    return client.fetchSharedLocalModels();
  }

  async proxyHostLocalAiChat(
    roomKey: string,
    payload: {
      modelId?: string;
      messages: Array<Record<string, unknown>>;
      tools?: Array<Record<string, unknown>>;
      temperature?: number;
    },
  ): Promise<Record<string, unknown>> {
    const client = this.remoteClients.get(roomKey);
    if (!client) throw new Error('Remote Group Chat unavailable.');
    return client.proxyLocalAiChat(payload);
  }

  decideApproval(roomKey: string, approvalId: string, decision: 'approved' | 'denied'): RoomApproval | null {
    if (!roomKey.startsWith('local:')) {
      throw new Error('Only the Host of this Group Chat can approve or deny actions.');
    }
    return this.hub.decideHostApproval(roomKey.slice('local:'.length), approvalId, decision);
  }

  leaveOrDeleteRoom(roomKey: string): boolean {
    if (roomKey.startsWith('local:')) {
      const ok = this.store.deleteHostedRoom(roomKey.slice('local:'.length));
      this.emit('changed', roomKey, { type: 'room_removed' });
      return ok;
    }
    const client = this.remoteClients.get(roomKey);
    if (client) {
      client.dispose();
      this.remoteClients.delete(roomKey);
    }
    const ok = this.store.removeJoinedRemoteRoom(roomKey);
    this.emit('changed', roomKey, { type: 'room_removed' });
    return ok;
  }
}
