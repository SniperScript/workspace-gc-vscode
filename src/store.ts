import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  generateRoomSecret,
  generateServerMasterSecret,
  makeId,
} from './security';
import type {
  AiModelDescriptor,
  ChannelFileFact,
  ChatMessage,
  ChatPoll,
  JoinedRemoteRoomRecord,
  NameChangeRequest,
  RoomApproval,
  RoomArtifact,
  RoomChannel,
  RoomChannelMemory,
  RoomSummary,
  RoomTask,
  ScheduledPrompt,
  TokenUsageRecord,
  TokenUsageSummary,
  UserIdentity,
} from './types';

export function sanitizeAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (!/^https:\/\/[a-zA-Z0-9.-]+\//i.test(s) || s.length > 512) return undefined;
  return s;
}

export function sanitizeAvatarDataUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (!/^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(s)) return undefined;
  // Cap avatars at ~140 KB encoded so WS/JSON payloads stay ultra-fast
  if (s.length > 140_000) return undefined;
  return s;
}

export interface HostedRoomInternal {
  id: string;
  name: string;
  projectTag: string;
  roomSecret: string;
  secretVersion: number;
  revokedUserIds: string[];
  hostUserId: string;
  adminUserIds: string[];
  nameLockedUserIds: string[];
  members: string[];
  aiModels: AiModelDescriptor[];
  channels: RoomChannel[];
  folderPath: string;
  branchName: string;
  allowPeerDirectEdit: boolean;
  autoApproveLocalAi: boolean;
  baseModelId: string;
  baseModelAutoReply: boolean;
  filesRevision: number;
  notes: string;
  /** True when materialized automatically by a joined member acting as failover Co-Host */
  isCoHostReplica?: boolean;
  createdAt: string;
}

interface PersistedState {
  masterSecret: string;
  tunnelSubdomain: string;
  tunnelAutoResume: boolean;
  localProfile: UserIdentity | null;
  users: Record<string, UserIdentity>;
  hostedRooms: Record<string, HostedRoomInternal>;
  joinedRemoteRooms: Record<string, JoinedRemoteRoomRecord>;
  messages: Record<string, ChatMessage[]>;
  /** 100% local private Solo AI chat messages keyed by federated roomKey (`local:...` or `remote:...`) */
  soloMessages: Record<string, ChatMessage[]>;
  approvals: Record<string, RoomApproval[]>;
  artifacts: Record<string, RoomArtifact[]>;
  nameRequests: Record<string, NameChangeRequest[]>;
  schedules: Record<string, ScheduledPrompt[]>;
  tasks: Record<string, RoomTask[]>;
  channelMemories: Record<string, RoomChannelMemory>;
  tokenUsage: TokenUsageRecord[];
}

function slugify(input: string): string {
  return (
    String(input || 'gc')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'gc'
  );
}

export class WorkspaceGcStore {
  private readonly filePath: string;
  private readonly backupFilePath: string;
  private data: PersistedState;

  constructor(private readonly storageDir: string) {
    fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(this.storageDir, 'workspace-gc-state.json');
    this.backupFilePath = `${this.filePath}.bak`;
    this.data = this.load();
  }

  private emptyState(): PersistedState {
    return {
      masterSecret: generateServerMasterSecret(),
      tunnelSubdomain: `wsgc-${crypto.randomBytes(5).toString('hex')}`,
      tunnelAutoResume: false,
      localProfile: null,
      users: {},
      hostedRooms: {},
      joinedRemoteRooms: {},
      messages: {},
      soloMessages: {},
      approvals: {},
      artifacts: {},
      nameRequests: {},
      schedules: {},
      tasks: {},
      channelMemories: {},
      tokenUsage: [],
    };
  }

  private load(): PersistedState {
    if (!fs.existsSync(this.filePath) && !fs.existsSync(this.backupFilePath)) {
      const init = this.emptyState();
      this.saveRaw(init);
      return init;
    }

    const tryParseFile = (fp: string): Record<string, unknown> | null => {
      if (!fs.existsSync(fp)) return null;
      try {
        const raw = fs.readFileSync(fp, 'utf8');
        if (!raw.trim()) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    };

    let parsed = tryParseFile(this.filePath);
    let recoveredFromBackup = false;
    if (!parsed) {
      parsed = tryParseFile(this.backupFilePath);
      if (parsed) recoveredFromBackup = true;
    }
    if (!parsed) {
      return this.emptyState();
    }

    const base = this.emptyState();
    const merged: PersistedState = {
      ...base,
      ...(parsed as Partial<PersistedState>),
      masterSecret: (parsed.masterSecret as string) || base.masterSecret,
      tunnelSubdomain: (parsed.tunnelSubdomain as string) || base.tunnelSubdomain,
      tunnelAutoResume: Boolean(parsed.tunnelAutoResume),
      users: (parsed.users as Record<string, UserIdentity>) || {},
      hostedRooms: (parsed.hostedRooms as Record<string, HostedRoomInternal>) || {},
      joinedRemoteRooms: (parsed.joinedRemoteRooms as Record<string, JoinedRemoteRoomRecord>) || {},
      messages: (parsed.messages as Record<string, ChatMessage[]>) || {},
      soloMessages: (parsed.soloMessages as Record<string, ChatMessage[]>) || {},
      approvals: (parsed.approvals as Record<string, RoomApproval[]>) || {},
      artifacts: (parsed.artifacts as Record<string, RoomArtifact[]>) || {},
      nameRequests: (parsed.nameRequests as Record<string, NameChangeRequest[]>) || {},
      schedules: (parsed.schedules as Record<string, ScheduledPrompt[]>) || {},
      tasks: (parsed.tasks as Record<string, RoomTask[]>) || {},
      channelMemories: (parsed.channelMemories as Record<string, RoomChannelMemory>) || {},
      tokenUsage: Array.isArray(parsed.tokenUsage) ? (parsed.tokenUsage as TokenUsageRecord[]) : [],
    };
    // Backfill channels, adminUserIds, nameLockedUserIds & channelId on migrated rooms/messages
    for (const room of Object.values(merged.hostedRooms)) {
      if (!Array.isArray(room.adminUserIds) || room.adminUserIds.length === 0) {
        room.adminUserIds = [room.hostUserId];
      } else if (!room.adminUserIds.includes(room.hostUserId)) {
        room.adminUserIds.unshift(room.hostUserId);
      }
      if (!Array.isArray(room.nameLockedUserIds)) {
        room.nameLockedUserIds = [];
      }
      if (!Array.isArray(room.members)) {
        room.members = [room.hostUserId];
      } else {
        room.members = Array.from(new Set(room.members));
        if (!room.members.includes(room.hostUserId)) room.members.unshift(room.hostUserId);
      }
      if (room.autoApproveLocalAi === undefined) {
        room.autoApproveLocalAi = true;
      }
      if (room.baseModelId === undefined) {
        room.baseModelId = '';
      }
      if (room.baseModelAutoReply === undefined) {
        room.baseModelAutoReply = false;
      }
      if (!room.filesRevision || room.filesRevision < 1) {
        room.filesRevision = 1;
      }
      if (!Array.isArray(room.channels) || room.channels.length === 0) {
        room.channels = [
          {
            id: 'general',
            name: 'general',
            kind: 'general',
            memberIds: [],
            createdByUserId: room.hostUserId,
            createdAt: room.createdAt,
          },
        ];
      }
    }
    for (const list of Object.values(merged.messages)) {
      for (const m of list) {
        if (!m.channelId) m.channelId = 'general';
      }
    }
    for (const list of Object.values(merged.approvals)) {
      for (const a of list) {
        if (!a.channelId) a.channelId = 'general';
      }
    }
    if (recoveredFromBackup) {
      try {
        this.saveRaw(merged);
      } catch {
        // ignore
      }
    }
    return merged;
  }

  private saveRaw(state: PersistedState): void {
    const serialized = JSON.stringify(state, null, 2);
    const tmp = `${this.filePath}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
    let renamed = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        fs.renameSync(tmp, this.filePath);
        renamed = true;
        break;
      } catch {
        // Windows antivirus / multi-window brief lock retry
      }
    }
    if (!renamed) {
      fs.writeFileSync(this.filePath, serialized, { encoding: 'utf8', mode: 0o600 });
      try {
        fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
    }
    try {
      fs.copyFileSync(this.filePath, this.backupFilePath);
    } catch {
      // best-effort backup mirror of latest committed state
    }
  }

  save(): void {
    this.saveRaw(this.data);
  }

  getMasterSecret(): string {
    return this.data.masterSecret;
  }

  getTunnelSubdomain(): string {
    if (!this.data.tunnelSubdomain) {
      this.data.tunnelSubdomain = `wsgc-${crypto.randomBytes(5).toString('hex')}`;
      this.save();
    }
    return this.data.tunnelSubdomain;
  }

  getTunnelAutoResume(): boolean {
    return Boolean(this.data.tunnelAutoResume);
  }

  setTunnelAutoResume(enabled: boolean): void {
    this.data.tunnelAutoResume = Boolean(enabled);
    this.save();
  }

  getOrCreateLocalProfile(defaultName = 'Developer'): UserIdentity {
    if (this.data.localProfile) {
      this.data.users[this.data.localProfile.id] = this.data.localProfile;
      return this.data.localProfile;
    }
    const created: UserIdentity = {
      id: makeId('usr'),
      name: defaultName.trim() || 'Developer',
      authProvider: 'local',
      createdAt: new Date().toISOString(),
    };
    this.data.localProfile = created;
    this.data.users[created.id] = created;
    this.save();
    return created;
  }

  updateLocalProfile(patch: {
    name?: string;
    email?: string;
    avatarUrl?: string;
    avatarDataUrl?: string;
    authProvider?: UserIdentity['authProvider'];
  }): UserIdentity {
    const cur = this.getOrCreateLocalProfile();
    if (patch.name && patch.name.trim()) cur.name = patch.name.trim().slice(0, 60);
    if (patch.email !== undefined) cur.email = patch.email;
    if (patch.avatarUrl !== undefined) {
      cur.avatarUrl = sanitizeAvatarUrl(patch.avatarUrl);
    }
    if (patch.avatarDataUrl !== undefined) {
      cur.avatarDataUrl = sanitizeAvatarDataUrl(patch.avatarDataUrl);
    }
    if (patch.authProvider) cur.authProvider = patch.authProvider;
    this.data.localProfile = cur;
    this.data.users[cur.id] = cur;
    this.save();
    return { ...cur };
  }

  upsertPeerUser(input: {
    id?: string;
    deviceId?: string;
    name: string;
    email?: string;
    avatarUrl?: string;
    avatarDataUrl?: string;
    authProvider?: UserIdentity['authProvider'];
  }): UserIdentity {
    const cleanName = String(input.name || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('Display name is required.');
    const safeUrl = input.avatarUrl !== undefined ? sanitizeAvatarUrl(input.avatarUrl) : undefined;
    const safeData = input.avatarDataUrl !== undefined ? sanitizeAvatarDataUrl(input.avatarDataUrl) : undefined;
    if (input.id && this.data.users[input.id]) {
      this.data.users[input.id].name = cleanName;
      if (input.email) this.data.users[input.id].email = input.email;
      if (safeUrl !== undefined) this.data.users[input.id].avatarUrl = safeUrl;
      if (safeData !== undefined) this.data.users[input.id].avatarDataUrl = safeData;
      if (input.deviceId) this.data.users[input.id].deviceId = input.deviceId;
      if (input.authProvider) this.data.users[input.id].authProvider = input.authProvider;
      this.save();
      return { ...this.data.users[input.id] };
    }
    const user: UserIdentity = {
      id: makeId('peer'),
      name: cleanName,
      email: input.email,
      avatarUrl: safeUrl,
      avatarDataUrl: safeData,
      deviceId: input.deviceId,
      authProvider: input.authProvider || 'local',
      createdAt: new Date().toISOString(),
    };
    this.data.users[user.id] = user;
    this.save();
    return { ...user };
  }

  updateUserAvatar(userId: string, patch: { avatarUrl?: string; avatarDataUrl?: string }): UserIdentity | null {
    const u = this.data.users[userId];
    if (!u) return null;
    if (patch.avatarUrl !== undefined) u.avatarUrl = sanitizeAvatarUrl(patch.avatarUrl);
    if (patch.avatarDataUrl !== undefined) u.avatarDataUrl = sanitizeAvatarDataUrl(patch.avatarDataUrl);
    if (this.data.localProfile && this.data.localProfile.id === userId) {
      this.data.localProfile.avatarUrl = u.avatarUrl;
      this.data.localProfile.avatarDataUrl = u.avatarDataUrl;
    }
    this.save();
    return { ...u };
  }

  /**
   * Prevents duplicate participant IDs when a user disconnects, restarts VS Code,
   * or reconnects after Host's tunnel URL changes!
   */
  findMatchingRoomMember(
    roomId: string,
    opts: {
      existingUserId?: string;
      deviceId?: string;
      email?: string;
      name?: string;
      onlineUserIds?: string[];
    },
  ): UserIdentity | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    if (opts.existingUserId && room.members.includes(opts.existingUserId) && this.data.users[opts.existingUserId]) {
      return this.data.users[opts.existingUserId];
    }
    const onlineSet = new Set(opts.onlineUserIds || []);
    const cleanDev = (opts.deviceId || '').trim();
    const cleanEmail = (opts.email || '').trim().toLowerCase();
    const cleanName = (opts.name || '').trim().toLowerCase();

    for (const uid of room.members) {
      if (uid === room.hostUserId) continue;
      const u = this.data.users[uid];
      if (!u) continue;
      if (cleanDev && u.deviceId && u.deviceId === cleanDev) return u;
      if (cleanEmail && u.email && u.email.toLowerCase() === cleanEmail) return u;
    }
    // Fallback: if a user with the exact same name is currently offline in this room, reuse their ID!
    if (cleanName) {
      for (const uid of room.members) {
        if (uid === room.hostUserId || onlineSet.has(uid)) continue;
        const u = this.data.users[uid];
        if (u && u.name.trim().toLowerCase() === cleanName) return u;
      }
    }
    return null;
  }

  getUser(userId: string): UserIdentity | null {
    return this.data.users[userId] || null;
  }

  // --- Hosted Rooms (Isolated per project!) ---

  createHostedRoom(input: {
    name: string;
    hostUserId: string;
    folderPath?: string;
    projectTag?: string;
  }): HostedRoomInternal {
    const cleanName = String(input.name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Group Chat name is required.');
    const id = makeId('room');
    const now = new Date().toISOString();
    const room: HostedRoomInternal = {
      id,
      name: cleanName,
      projectTag: String(input.projectTag || 'Project').trim().slice(0, 40),
      roomSecret: generateRoomSecret(),
      secretVersion: 1,
      revokedUserIds: [],
      hostUserId: input.hostUserId,
      adminUserIds: [input.hostUserId],
      nameLockedUserIds: [],
      members: [input.hostUserId],
      aiModels: [],
      channels: [
        {
          id: 'general',
          name: 'general',
          kind: 'general',
          memberIds: [],
          createdByUserId: input.hostUserId,
          createdAt: now,
        },
      ],
      folderPath: input.folderPath ? path.resolve(input.folderPath) : '',
      branchName: `gc/${slugify(cleanName)}`,
      allowPeerDirectEdit: false,
      autoApproveLocalAi: true,
      baseModelId: '',
      baseModelAutoReply: false,
      filesRevision: 1,
      notes: '',
      createdAt: now,
    };
    this.data.hostedRooms[id] = room;
    this.data.messages[id] = [];
    this.data.approvals[id] = [];
    this.data.artifacts[id] = [];
    this.data.nameRequests[id] = [];
    this.data.schedules[id] = [];
    this.data.tasks[id] = [];
    this.save();
    return room;
  }

  getHostedRoom(roomId: string): HostedRoomInternal | null {
    return this.data.hostedRooms[roomId] || null;
  }

  listHostedRooms(): HostedRoomInternal[] {
    return Object.values(this.data.hostedRooms).filter((r) => !r.isCoHostReplica);
  }

  ensureCoHostReplicaRoom(remoteRoomId: string): HostedRoomInternal | null {
    const existing = this.data.hostedRooms[remoteRoomId];
    if (existing && !existing.isCoHostReplica) {
      return existing;
    }
    const rec = this.findJoinedRemoteRoomByRemoteId(remoteRoomId);
    if (!rec) return null;

    const snap = rec.lastCachedBundle;
    const now = new Date().toISOString();

    if (snap?.room?.memberProfiles) {
      for (const prof of snap.room.memberProfiles) {
        if (prof?.id && !this.data.users[prof.id]) {
          this.data.users[prof.id] = { ...prof };
        }
      }
    }

    const hostUserId = snap?.room?.hostUserId || rec.myRemoteUserId;
    const baseMembers = Array.isArray(snap?.room?.members)
      ? Array.from(new Set([...snap!.room.members, rec.myRemoteUserId]))
      : [rec.myRemoteUserId];

    const room: HostedRoomInternal = existing || {
      id: remoteRoomId,
      name: snap?.room?.name || rec.cachedName || 'Group Chat',
      projectTag: snap?.room?.projectTag || rec.projectTag || 'Remote',
      roomSecret: rec.roomSecret,
      secretVersion: 1,
      revokedUserIds: [],
      hostUserId,
      adminUserIds: Array.isArray(snap?.room?.adminUserIds) && snap!.room.adminUserIds.length > 0
        ? Array.from(new Set([...snap!.room.adminUserIds, rec.myRemoteUserId]))
        : [hostUserId, rec.myRemoteUserId],
      nameLockedUserIds: Array.isArray(snap?.room?.nameLockedUserIds) ? [...snap!.room.nameLockedUserIds!] : [],
      members: baseMembers,
      aiModels: Array.isArray(snap?.room?.aiModels) ? [...snap!.room.aiModels] : [],
      channels:
        Array.isArray(snap?.room?.channels) && snap!.room.channels.length > 0
          ? snap!.room.channels.map((c) => ({ ...c }))
          : [
              {
                id: 'general',
                name: 'general',
                kind: 'general',
                memberIds: [],
                createdByUserId: hostUserId,
                createdAt: now,
              },
            ],
      folderPath: rec.localFolderPath && fs.existsSync(rec.localFolderPath) ? path.resolve(rec.localFolderPath) : '',
      branchName: snap?.room?.branchName || `gc/${slugify(rec.cachedName || 'project')}`,
      allowPeerDirectEdit: snap?.room?.allowPeerDirectEdit ?? true,
      autoApproveLocalAi: snap?.room?.autoApproveLocalAi ?? true,
      baseModelId: snap?.room?.baseModelId || '',
      baseModelAutoReply: Boolean(snap?.room?.baseModelAutoReply),
      filesRevision: snap?.room?.filesRevision || 1,
      notes: snap?.room?.notes || '',
      isCoHostReplica: true,
      createdAt: snap?.room?.createdAt || rec.joinedAt || now,
    };

    // Keep secret & folderPath synchronized with latest joined record
    room.roomSecret = rec.roomSecret;
    if (rec.localFolderPath && fs.existsSync(rec.localFolderPath)) {
      room.folderPath = path.resolve(rec.localFolderPath);
    }
    for (const uid of baseMembers) {
      if (!room.members.includes(uid)) room.members.push(uid);
    }

    this.data.hostedRooms[remoteRoomId] = room;
    if (!this.data.messages[remoteRoomId]) {
      this.data.messages[remoteRoomId] = Array.isArray(snap?.messages)
        ? snap!.messages.map((m) => ({ ...m, pendingSync: undefined }))
        : [];
    } else if (Array.isArray(snap?.messages)) {
      // Merge any newer cached messages not yet in replica memory
      const haveIds = new Set(
        this.data.messages[remoteRoomId].flatMap((m) => [m.id, m.clientMsgId].filter(Boolean) as string[]),
      );
      for (const m of snap.messages) {
        if (!haveIds.has(m.id) && !(m.clientMsgId && haveIds.has(m.clientMsgId))) {
          this.data.messages[remoteRoomId].push({ ...m, pendingSync: undefined });
        }
      }
    }
    if (!this.data.approvals[remoteRoomId]) this.data.approvals[remoteRoomId] = [];
    if (!this.data.artifacts[remoteRoomId]) this.data.artifacts[remoteRoomId] = [];
    if (!this.data.nameRequests[remoteRoomId]) this.data.nameRequests[remoteRoomId] = [];
    if (!this.data.schedules[remoteRoomId]) this.data.schedules[remoteRoomId] = [];
    if (!this.data.tasks[remoteRoomId]) {
      this.data.tasks[remoteRoomId] = Array.isArray(snap?.tasks) ? snap!.tasks.map((t) => ({ ...t })) : [];
    }
    this.save();
    return room;
  }

  deleteHostedRoom(roomId: string): boolean {
    if (!this.data.hostedRooms[roomId]) return false;
    delete this.data.hostedRooms[roomId];
    delete this.data.messages[roomId];
    delete this.data.approvals[roomId];
    delete this.data.artifacts[roomId];
    delete this.data.nameRequests[roomId];
    delete this.data.schedules[roomId];
    delete this.data.tasks[roomId];
    for (const key of Object.keys(this.data.channelMemories)) {
      if (key.startsWith(`${roomId}:`) || key.startsWith(`local:${roomId}:`)) {
        delete this.data.channelMemories[key];
      }
    }
    this.save();
    return true;
  }

  updateHostedRoom(
    roomId: string,
    patch: {
      name?: string;
      projectTag?: string;
      folderPath?: string;
      allowPeerDirectEdit?: boolean;
      autoApproveLocalAi?: boolean;
      baseModelId?: string;
      baseModelAutoReply?: boolean;
      notes?: string;
    },
  ): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    if (patch.name !== undefined && patch.name.trim()) room.name = patch.name.trim().slice(0, 80);
    if (patch.projectTag !== undefined && patch.projectTag.trim()) {
      room.projectTag = patch.projectTag.trim().slice(0, 40);
    }
    if (patch.folderPath !== undefined) {
      room.folderPath = patch.folderPath ? path.resolve(patch.folderPath) : '';
      room.filesRevision = (room.filesRevision || 1) + 1;
    }
    if (patch.allowPeerDirectEdit !== undefined) {
      room.allowPeerDirectEdit = Boolean(patch.allowPeerDirectEdit);
    }
    if (patch.autoApproveLocalAi !== undefined) {
      room.autoApproveLocalAi = Boolean(patch.autoApproveLocalAi);
    }
    if (patch.baseModelId !== undefined) {
      room.baseModelId = String(patch.baseModelId || '');
    }
    if (patch.baseModelAutoReply !== undefined) {
      room.baseModelAutoReply = Boolean(patch.baseModelAutoReply);
    }
    if (patch.notes !== undefined) room.notes = String(patch.notes).slice(0, 8000);
    this.save();
    return room;
  }

  bumpFilesRevision(roomId: string): number {
    const room = this.data.hostedRooms[roomId];
    if (!room) return 0;
    room.filesRevision = (room.filesRevision || 1) + 1;
    this.save();
    return room.filesRevision;
  }

  rotateRoomSecret(roomId: string): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    room.roomSecret = generateRoomSecret();
    room.secretVersion += 1;
    this.save();
    return room;
  }

  addMemberToHostedRoom(roomId: string, userId: string): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    if (room.revokedUserIds.includes(userId)) {
      throw new Error('Access to this Group Chat has been revoked by the host.');
    }
    if (!room.members.includes(userId)) {
      room.members.push(userId);
      this.save();
    }
    return room;
  }

  kickMemberFromHostedRoom(roomId: string, targetUserId: string): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room || targetUserId === room.hostUserId) return null;
    room.members = room.members.filter((id) => id !== targetUserId);
    room.adminUserIds = room.adminUserIds.filter((id) => id !== targetUserId);
    if (!room.revokedUserIds.includes(targetUserId)) {
      room.revokedUserIds.push(targetUserId);
    }
    this.save();
    return room;
  }

  isRoomAdmin(roomId: string, userId: string): boolean {
    const room = this.data.hostedRooms[roomId];
    if (!room || !userId) return false;
    return room.hostUserId === userId || room.adminUserIds.includes(userId);
  }

  setRoomAdmin(roomId: string, targetUserId: string, makeAdmin: boolean): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room || !room.members.includes(targetUserId)) return null;
    if (!makeAdmin && targetUserId === room.hostUserId) {
      throw new Error('The Group Chat owner cannot be dismissed from Admin.');
    }
    if (makeAdmin) {
      if (!room.adminUserIds.includes(targetUserId)) room.adminUserIds.push(targetUserId);
    } else {
      room.adminUserIds = room.adminUserIds.filter((id) => id !== targetUserId);
    }
    this.save();
    return room;
  }

  lockMemberName(roomId: string, userId: string): void {
    const room = this.data.hostedRooms[roomId];
    if (!room) return;
    if (!room.nameLockedUserIds.includes(userId)) {
      room.nameLockedUserIds.push(userId);
      this.save();
    }
  }

  isMemberNameLocked(roomId: string, userId: string): boolean {
    const room = this.data.hostedRooms[roomId];
    if (!room) return false;
    return room.nameLockedUserIds.includes(userId);
  }

  renameUser(userId: string, newName: string): UserIdentity | null {
    const clean = String(newName || '').trim().slice(0, 60);
    if (!clean) throw new Error('New display name cannot be empty.');
    const user = this.data.users[userId];
    if (!user) return null;
    user.name = clean;
    if (this.data.localProfile && this.data.localProfile.id === userId) {
      this.data.localProfile.name = clean;
    }
    this.save();
    return { ...user };
  }

  listNameChangeRequests(roomId: string): NameChangeRequest[] {
    return this.data.nameRequests[roomId] || [];
  }

  createNameChangeRequest(roomId: string, userId: string, requestedName: string): NameChangeRequest {
    const room = this.data.hostedRooms[roomId];
    if (!room || !room.members.includes(userId)) throw new Error('Not a member of this Group Chat.');
    const clean = String(requestedName || '').trim().slice(0, 60);
    if (!clean) throw new Error('Requested name cannot be empty.');
    const user = this.data.users[userId];
    if (!this.data.nameRequests[roomId]) this.data.nameRequests[roomId] = [];
    // Replace any existing pending request by this user
    this.data.nameRequests[roomId] = this.data.nameRequests[roomId].filter(
      (r) => !(r.userId === userId && r.status === 'pending'),
    );
    const req: NameChangeRequest = {
      id: makeId('nreq'),
      roomId,
      userId,
      currentName: user?.name || 'Member',
      requestedName: clean,
      status: 'pending',
      createdAt: new Date().toISOString(),
      decidedAt: null,
    };
    this.data.nameRequests[roomId].unshift(req);
    this.save();
    return req;
  }

  decideNameChangeRequest(
    roomId: string,
    requestId: string,
    decision: 'approved' | 'denied',
    decidedByName: string,
  ): NameChangeRequest | null {
    const list = this.data.nameRequests[roomId] || [];
    const req = list.find((r) => r.id === requestId);
    if (!req || req.status !== 'pending') return null;
    req.status = decision;
    req.decidedByName = decidedByName;
    req.decidedAt = new Date().toISOString();
    if (decision === 'approved') {
      this.renameUser(req.userId, req.requestedName);
    } else {
      this.save();
    }
    return req;
  }

  // --- Scheduled AI Prompts ---

  listSchedules(roomId: string): ScheduledPrompt[] {
    return this.data.schedules[roomId] || [];
  }

  // --- Shared Mission / Task Board ---

  listTasks(roomId: string): RoomTask[] {
    return (this.data.tasks[roomId] || []).map((t) => ({ ...t }));
  }

  createTask(
    roomId: string,
    input: { title: string; assignee?: string; createdByUserId: string; createdByName: string },
  ): RoomTask {
    const cleanTitle = String(input.title || '').trim().slice(0, 180);
    if (!cleanTitle) throw new Error('Task title is required.');
    const list = this.data.tasks[roomId] || [];
    const now = new Date().toISOString();
    const task: RoomTask = {
      id: makeId('task'),
      roomId,
      title: cleanTitle,
      status: 'todo',
      assignee: String(input.assignee || '').trim().slice(0, 50) || undefined,
      createdByUserId: input.createdByUserId,
      createdByName: input.createdByName,
      createdAt: now,
      updatedAt: now,
    };
    list.unshift(task);
    this.data.tasks[roomId] = list.slice(0, 80);
    this.save();
    return { ...task };
  }

  updateTask(
    roomId: string,
    taskId: string,
    patch: { status?: RoomTask['status']; title?: string; assignee?: string },
  ): RoomTask | null {
    const list = this.data.tasks[roomId] || [];
    const target = list.find((t) => t.id === taskId);
    if (!target) return null;
    if (patch.status === 'todo' || patch.status === 'doing' || patch.status === 'done') {
      target.status = patch.status;
    }
    if (typeof patch.title === 'string' && patch.title.trim()) {
      target.title = patch.title.trim().slice(0, 180);
    }
    if (patch.assignee !== undefined) {
      target.assignee = String(patch.assignee || '').trim().slice(0, 50) || undefined;
    }
    target.updatedAt = new Date().toISOString();
    this.save();
    return { ...target };
  }

  deleteTask(roomId: string, taskId: string): boolean {
    const list = this.data.tasks[roomId] || [];
    const idx = list.findIndex((t) => t.id === taskId);
    if (idx < 0) return false;
    list.splice(idx, 1);
    this.data.tasks[roomId] = list;
    this.save();
    return true;
  }

  createSchedule(
    roomId: string,
    input: {
      channelId: string;
      prompt: string;
      modelMention?: string;
      createdByUserId: string;
      createdByName: string;
      delayMinutes: number;
      intervalMinutes: number;
    },
  ): ScheduledPrompt {
    const cleanPrompt = String(input.prompt || '').trim().slice(0, 2000);
    if (!cleanPrompt) throw new Error('Scheduled prompt cannot be empty.');
    const safeDelay = Math.max(0.05, Number(input.delayMinutes) || 1);
    const safeInterval = Math.max(0, Number(input.intervalMinutes) || 0);
    const now = Date.now();
    const sched: ScheduledPrompt = {
      id: makeId('sched'),
      roomId,
      channelId: input.channelId || 'general',
      prompt: cleanPrompt,
      modelMention: input.modelMention ? String(input.modelMention).trim().slice(0, 48) : undefined,
      createdByUserId: input.createdByUserId,
      createdByName: input.createdByName,
      nextRunAt: new Date(now + Math.round(safeDelay * 60_000)).toISOString(),
      intervalMinutes: safeInterval,
      lastRunAt: null,
      runCount: 0,
      enabled: true,
      createdAt: new Date(now).toISOString(),
    };
    if (!this.data.schedules[roomId]) this.data.schedules[roomId] = [];
    this.data.schedules[roomId].unshift(sched);
    this.save();
    return sched;
  }

  deleteSchedule(roomId: string, scheduleId: string): boolean {
    const list = this.data.schedules[roomId] || [];
    const next = list.filter((s) => s.id !== scheduleId);
    if (next.length === list.length) return false;
    this.data.schedules[roomId] = next;
    this.save();
    return true;
  }

  markScheduleRan(roomId: string, scheduleId: string): ScheduledPrompt | null {
    const list = this.data.schedules[roomId] || [];
    const sched = list.find((s) => s.id === scheduleId);
    if (!sched) return null;
    const now = Date.now();
    sched.lastRunAt = new Date(now).toISOString();
    sched.runCount += 1;
    if (sched.intervalMinutes > 0) {
      sched.nextRunAt = new Date(now + Math.round(sched.intervalMinutes * 60_000)).toISOString();
    } else {
      sched.enabled = false;
    }
    this.save();
    return sched;
  }

  listAllScheduledRoomIds(): string[] {
    return Object.keys(this.data.schedules).filter((rid) =>
      (this.data.schedules[rid] || []).some((s) => s.enabled),
    );
  }

  addAiModelToRoom(roomId: string, model: AiModelDescriptor): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    const existingIdx = room.aiModels.findIndex((m) => m.id === model.id);
    if (existingIdx >= 0) room.aiModels[existingIdx] = model;
    else room.aiModels.push(model);
    this.save();
    return room;
  }

  removeAiModelFromRoom(roomId: string, modelId: string): HostedRoomInternal | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    room.aiModels = room.aiModels.filter((m) => m.id !== modelId);
    this.save();
    return room;
  }

  createSubgroupChannel(
    roomId: string,
    input: { name: string; description?: string; memberIds: string[]; createdByUserId: string },
  ): RoomChannel {
    const room = this.data.hostedRooms[roomId];
    if (!room) throw new Error('Project Space not found.');
    const cleanName = String(input.name || '').trim().slice(0, 48);
    if (!cleanName) throw new Error('Sub-group name is required.');
    const validMembers = Array.from(
      new Set([
        input.createdByUserId,
        ...input.memberIds.filter((uid) => room.members.includes(uid)),
      ]),
    );
    const ch: RoomChannel = {
      id: makeId('ch'),
      name: cleanName,
      description: input.description ? String(input.description).trim().slice(0, 140) : undefined,
      kind: 'subgroup',
      memberIds: validMembers,
      createdByUserId: input.createdByUserId,
      createdAt: new Date().toISOString(),
    };
    room.channels.push(ch);
    this.save();
    return ch;
  }

  deleteSubgroupChannel(roomId: string, channelId: string): RoomChannel | null {
    const room = this.data.hostedRooms[roomId];
    if (!room || !channelId || channelId === 'general') return null;
    const idx = room.channels.findIndex((c) => c.id === channelId && c.kind === 'subgroup');
    if (idx < 0) return null;
    const [removed] = room.channels.splice(idx, 1);
    if (this.data.messages[roomId]) {
      this.data.messages[roomId] = this.data.messages[roomId].filter((m) => m.channelId !== channelId);
    }
    if (this.data.schedules[roomId]) {
      this.data.schedules[roomId] = this.data.schedules[roomId].filter((s) => s.channelId !== channelId);
    }
    this.save();
    return removed;
  }

  updateSubgroupChannel(
    roomId: string,
    channelId: string,
    patch: { name?: string; description?: string; memberIds?: string[] },
  ): RoomChannel | null {
    const room = this.data.hostedRooms[roomId];
    if (!room || !channelId || channelId === 'general') return null;
    const ch = room.channels.find((c) => c.id === channelId && c.kind === 'subgroup');
    if (!ch) return null;
    if (patch.name !== undefined && patch.name.trim()) {
      ch.name = patch.name.trim().slice(0, 48);
    }
    if (patch.description !== undefined) {
      ch.description = String(patch.description).trim().slice(0, 140) || undefined;
    }
    if (Array.isArray(patch.memberIds)) {
      const valid = Array.from(new Set(patch.memberIds.filter((uid) => room.members.includes(uid))));
      if (valid.length > 0) ch.memberIds = valid;
    }
    this.save();
    return ch;
  }

  leaveSubgroupChannel(roomId: string, channelId: string, userId: string): RoomChannel | null {
    const room = this.data.hostedRooms[roomId];
    if (!room || !channelId || channelId === 'general') return null;
    const ch = room.channels.find((c) => c.id === channelId && c.kind === 'subgroup');
    if (!ch) return null;
    ch.memberIds = ch.memberIds.filter((id) => id !== userId);
    if (ch.memberIds.length === 0) {
      return this.deleteSubgroupChannel(roomId, channelId);
    }
    this.save();
    return ch;
  }

  canUserAccessChannel(roomId: string, channelId: string, userId: string): boolean {
    const room = this.data.hostedRooms[roomId];
    if (!room || !room.members.includes(userId)) return false;
    if (!channelId || channelId === 'general') return true;
    const ch = room.channels.find((c) => c.id === channelId);
    if (!ch) return false;
    if (ch.kind === 'general') return true;
    return ch.memberIds.includes(userId);
  }

  getVisibleChannelsForUser(roomId: string, userId: string): RoomChannel[] {
    const room = this.data.hostedRooms[roomId];
    if (!room) return [];
    return room.channels.filter((c) => c.kind === 'general' || c.memberIds.includes(userId));
  }

  hydrateHostedRoom(
    roomId: string,
    hostUrl: string,
    onlineUserIds: string[] = [],
    viewerUserId?: string,
  ): RoomSummary | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    const effectiveViewer = viewerUserId || room.hostUserId;
    const visibleChannels = this.getVisibleChannelsForUser(roomId, effectiveViewer);
    const visibleChIds = new Set(visibleChannels.map((c) => c.id));
    const msgs = (this.data.messages[roomId] || []).filter((m) =>
      visibleChIds.has(m.channelId || 'general'),
    );
    const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null;
    const memberProfiles = room.members
      .map((uid) => this.data.users[uid])
      .filter((u): u is UserIdentity => Boolean(u));
    const hostUser = this.data.users[room.hostUserId] || memberProfiles[0];

    return {
      key: `local:${room.id}`,
      id: room.id,
      kind: 'hosted',
      name: room.name,
      projectTag: room.projectTag,
      hostUrl,
      hostUserId: room.hostUserId,
      hostName: hostUser ? hostUser.name : 'Host',
      adminUserIds: [...room.adminUserIds],
      nameLockedUserIds: [...room.nameLockedUserIds],
      members: [...room.members],
      memberProfiles,
      onlineUserIds: onlineUserIds.filter((id) => room.members.includes(id)),
      aiModels: [...room.aiModels],
      channels: visibleChannels,
      folderPath: room.folderPath,
      branchName: room.branchName,
      allowPeerDirectEdit: room.allowPeerDirectEdit,
      autoApproveLocalAi: room.autoApproveLocalAi !== false,
      baseModelId: room.baseModelId || '',
      baseModelAutoReply: Boolean(room.baseModelAutoReply),
      filesRevision: room.filesRevision || 1,
      notes: room.notes,
      messageCount: msgs.length,
      lastMessagePreview: lastMsg
        ? `${lastMsg.senderName}: ${lastMsg.content.slice(0, 75)}`
        : 'No messages yet',
      lastActivityAt: lastMsg ? lastMsg.createdAt : room.createdAt,
      connected: true,
      createdAt: room.createdAt,
    };
  }

  // --- Joined Remote Rooms (Federated across N different friends' PCs!) ---

  saveJoinedRemoteRoom(rec: JoinedRemoteRoomRecord): void {
    this.data.joinedRemoteRooms[rec.key] = rec;
    this.save();
  }

  listJoinedRemoteRooms(): JoinedRemoteRoomRecord[] {
    return Object.values(this.data.joinedRemoteRooms);
  }

  findJoinedRemoteRoomByRemoteId(remoteRoomId: string): JoinedRemoteRoomRecord | null {
    for (const rec of Object.values(this.data.joinedRemoteRooms)) {
      if (rec.remoteRoomId === remoteRoomId) return rec;
    }
    return null;
  }

  getJoinedRemoteRoom(key: string): JoinedRemoteRoomRecord | null {
    return this.data.joinedRemoteRooms[key] || null;
  }

  removeJoinedRemoteRoom(key: string): boolean {
    if (!this.data.joinedRemoteRooms[key]) return false;
    delete this.data.joinedRemoteRooms[key];
    this.save();
    return true;
  }

  saveRemoteRoomSnapshot(key: string, bundle: import('./types').RoomBundle): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec || !bundle?.room) return;
    const cappedMessages = Array.isArray(bundle.messages)
      ? bundle.messages.slice(-120).map((m) => ({
          ...m,
          // Keep offline snapshot compact by stripping oversized base64 images
          attachments: undefined,
        }))
      : [];
    rec.cachedName = bundle.room.name || rec.cachedName;
    rec.projectTag = bundle.room.projectTag || rec.projectTag;
    if (Array.isArray(bundle.room.backupHosts) && bundle.room.backupHosts.length > 0) {
      rec.backupHosts = bundle.room.backupHosts.slice(0, 8);
    }
    rec.lastSeenAt = new Date().toISOString();
    rec.lastCachedBundle = {
      room: {
        ...bundle.room,
        key: rec.key,
        kind: 'remote',
        hostUrl: rec.hostUrl,
        connected: false,
      },
      messages: cappedMessages,
      approvals: Array.isArray(bundle.approvals) ? bundle.approvals.slice(0, 30) : [],
      artifacts: Array.isArray(bundle.artifacts) ? bundle.artifacts.slice(0, 20) : [],
      nameRequests: Array.isArray(bundle.nameRequests) ? bundle.nameRequests.slice(0, 20) : [],
      schedules: Array.isArray(bundle.schedules) ? bundle.schedules.slice(0, 20) : [],
      status: { state: 'idle', detail: '' },
    };
    this.save();
  }

  getRemoteRoomSnapshot(key: string): import('./types').RoomBundle | null {
    return this.data.joinedRemoteRooms[key]?.lastCachedBundle || null;
  }

  getRemoteOutbox(key: string): import('./types').PendingOutboxItem[] {
    const list = this.data.joinedRemoteRooms[key]?.pendingOutbox;
    return Array.isArray(list) ? list : [];
  }

  enqueueRemoteOutbox(key: string, item: import('./types').PendingOutboxItem): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return;
    if (!Array.isArray(rec.pendingOutbox)) rec.pendingOutbox = [];
    if (rec.pendingOutbox.some((x) => x.id === item.id)) return;
    rec.pendingOutbox.push(item);
    // Cap offline outbox to 200 items to keep store compact
    if (rec.pendingOutbox.length > 200) {
      rec.pendingOutbox = rec.pendingOutbox.slice(-200);
    }
    this.save();
  }

  removeRemoteOutboxItem(key: string, itemId: string): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec || !Array.isArray(rec.pendingOutbox)) return;
    const before = rec.pendingOutbox.length;
    rec.pendingOutbox = rec.pendingOutbox.filter((x) => x.id !== itemId);
    if (rec.pendingOutbox.length !== before) {
      this.save();
    }
  }

  clearRemoteOutbox(key: string): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec || !Array.isArray(rec.pendingOutbox) || rec.pendingOutbox.length === 0) return;
    rec.pendingOutbox = [];
    this.save();
  }

  saveBackupHosts(key: string, backupHosts: import('./types').BackupHostEndpoint[]): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return;
    rec.backupHosts = backupHosts.slice(0, 8);
    this.save();
  }

  recordPendingFileChanges(key: string, dirtyPaths: string[] = [], deletedPaths: string[] = []): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return;
    const dirtySet = new Set(Array.isArray(rec.pendingDirtyFiles) ? rec.pendingDirtyFiles : []);
    const delSet = new Set(Array.isArray(rec.pendingDeletedFiles) ? rec.pendingDeletedFiles : []);
    let changed = false;
    for (const p of dirtyPaths) {
      const clean = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!clean) continue;
      if (!dirtySet.has(clean)) {
        dirtySet.add(clean);
        changed = true;
      }
      if (delSet.delete(clean)) changed = true;
    }
    for (const p of deletedPaths) {
      const clean = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!clean) continue;
      if (!delSet.has(clean)) {
        delSet.add(clean);
        changed = true;
      }
      if (dirtySet.delete(clean)) changed = true;
    }
    if (changed) {
      rec.pendingDirtyFiles = Array.from(dirtySet).slice(-400);
      rec.pendingDeletedFiles = Array.from(delSet).slice(-400);
      this.save();
    }
  }

  getPendingFileChanges(key: string): { dirty: string[]; deleted: string[] } {
    const rec = this.data.joinedRemoteRooms[key];
    return {
      dirty: Array.isArray(rec?.pendingDirtyFiles) ? [...rec!.pendingDirtyFiles!] : [],
      deleted: Array.isArray(rec?.pendingDeletedFiles) ? [...rec!.pendingDeletedFiles!] : [],
    };
  }

  clearPendingFileChanges(key: string): void {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return;
    if ((rec.pendingDirtyFiles?.length || 0) === 0 && (rec.pendingDeletedFiles?.length || 0) === 0) return;
    rec.pendingDirtyFiles = [];
    rec.pendingDeletedFiles = [];
    this.save();
  }

  setRemoteRoomLocalFolder(key: string, folderPath: string): JoinedRemoteRoomRecord | null {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return null;
    rec.localFolderPath = folderPath ? path.resolve(folderPath) : '';
    this.save();
    return rec;
  }

  updateRemoteRoomShareSettings(
    key: string,
    patch: { sharedFolderPath?: string; allowTeamPeerFs?: boolean },
  ): JoinedRemoteRoomRecord | null {
    const rec = this.data.joinedRemoteRooms[key];
    if (!rec) return null;
    if (patch.sharedFolderPath !== undefined) {
      rec.sharedFolderPath = patch.sharedFolderPath ? path.resolve(patch.sharedFolderPath) : '';
    }
    if (patch.allowTeamPeerFs !== undefined) {
      rec.allowTeamPeerFs = Boolean(patch.allowTeamPeerFs);
    }
    this.save();
    return rec;
  }

  // --- Private Local Solo AI Chat (100% private per user per project!) ---

  listSoloMessages(roomKey: string): ChatMessage[] {
    return this.data.soloMessages[roomKey] || [];
  }

  addSoloMessage(
    roomKey: string,
    input: {
      senderType: ChatMessage['senderType'];
      senderId: string | null;
      senderName: string;
      modelId?: string | null;
      delegatedByModel?: string | null;
      billedToUserId?: string | null;
      billedToUserName?: string | null;
      tokenUsage?: ChatMessage['tokenUsage'];
      content: string;
      attachments?: ChatMessage['attachments'];
      thoughts?: string;
      toolEvents?: ChatMessage['toolEvents'];
      checkpoint?: ChatMessage['checkpoint'];
      terminalRun?: ChatMessage['terminalRun'];
    },
  ): ChatMessage {
    if (!this.data.soloMessages[roomKey]) this.data.soloMessages[roomKey] = [];
    const entry: ChatMessage = {
      id: makeId('solo'),
      roomId: roomKey,
      channelId: 'solo',
      senderType: input.senderType,
      senderId: input.senderId,
      senderName: input.senderName,
      modelId: input.modelId || null,
      delegatedByModel: input.delegatedByModel || null,
      billedToUserId: input.billedToUserId || null,
      billedToUserName: input.billedToUserName || null,
      tokenUsage: input.tokenUsage || null,
      content: String(input.content || '').slice(0, 32000),
      attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
      thoughts: input.thoughts || '',
      toolEvents: input.toolEvents || [],
      checkpoint: input.checkpoint || null,
      terminalRun: input.terminalRun || null,
      reactions: {},
      pinned: false,
      createdAt: new Date().toISOString(),
    };
    this.data.soloMessages[roomKey].push(entry);
    this.save();
    return entry;
  }

  // --- Per-User Token Usage Ledger ---

  recordTokenUsage(rec: Omit<TokenUsageRecord, 'timestamp'>): TokenUsageRecord {
    const entry: TokenUsageRecord = {
      ...rec,
      timestamp: new Date().toISOString(),
    };
    this.data.tokenUsage.unshift(entry);
    if (this.data.tokenUsage.length > 300) {
      this.data.tokenUsage = this.data.tokenUsage.slice(0, 300);
    }
    this.save();
    return entry;
  }

  resetTokenUsage(): void {
    this.data.tokenUsage = [];
    this.save();
  }

  getTokenUsageSummary(budgetTokens = 250_000): TokenUsageSummary {
    const byModel: TokenUsageSummary['byModel'] = {};
    let totalPromptTokens = 0;
    let totalCompletionTokens = 0;
    let totalThinkingTokens = 0;
    let totalTokens = 0;
    for (const r of this.data.tokenUsage) {
      totalPromptTokens += r.promptTokens;
      totalCompletionTokens += r.completionTokens;
      totalThinkingTokens += Number(r.thinkingTokens || 0);
      totalTokens += r.totalTokens;
      const cur = byModel[r.model] || { prompt: 0, completion: 0, thinking: 0, total: 0, calls: 0 };
      cur.prompt += r.promptTokens;
      cur.completion += r.completionTokens;
      cur.thinking += Number(r.thinkingTokens || 0);
      cur.total += r.totalTokens;
      cur.calls += 1;
      byModel[r.model] = cur;
    }
    const safeBudget = Math.max(1, Number(budgetTokens) || 250_000);
    const percentUsed = Math.min(100, Math.round((totalTokens / safeBudget) * 1000) / 10);
    return {
      totalPromptTokens,
      totalCompletionTokens,
      totalThinkingTokens,
      totalTokens,
      budgetTokens: safeBudget,
      percentUsed,
      requestCount: this.data.tokenUsage.length,
      byModel,
      recent: this.data.tokenUsage.slice(0, 25),
    };
  }

  // --- Messages, Reactions, Pins ---

  listMessages(roomId: string, viewerUserId?: string): ChatMessage[] {
    const all = this.data.messages[roomId] || [];
    if (!viewerUserId) return all;
    const visibleIds = new Set(this.getVisibleChannelsForUser(roomId, viewerUserId).map((c) => c.id));
    return all.filter((m) => visibleIds.has(m.channelId || 'general'));
  }

  addMessage(
    roomId: string,
    input: {
      channelId?: string;
      senderType: ChatMessage['senderType'];
      senderId: string | null;
      senderName: string;
      modelId?: string | null;
      delegatedByModel?: string | null;
      billedToUserId?: string | null;
      billedToUserName?: string | null;
      tokenUsage?: ChatMessage['tokenUsage'];
      content: string;
      attachments?: ChatMessage['attachments'];
      poll?: ChatPoll | null;
      thoughts?: string;
      toolEvents?: ChatMessage['toolEvents'];
      checkpoint?: ChatMessage['checkpoint'];
      terminalRun?: ChatMessage['terminalRun'];
      replyToId?: string | null;
      clientMsgId?: string;
      createdAt?: string;
    },
  ): ChatMessage {
    if (!this.data.messages[roomId]) this.data.messages[roomId] = [];
    if (input.clientMsgId) {
      const existing = this.data.messages[roomId].find(
        (m) => m.clientMsgId === input.clientMsgId || m.id === input.clientMsgId,
      );
      if (existing) return existing;
    }
    const entry: ChatMessage = {
      id: makeId('msg'),
      roomId,
      channelId: input.channelId || 'general',
      senderType: input.senderType,
      senderId: input.senderId,
      senderName: input.senderName,
      modelId: input.modelId || null,
      delegatedByModel: input.delegatedByModel || null,
      billedToUserId: input.billedToUserId || null,
      billedToUserName: input.billedToUserName || null,
      tokenUsage: input.tokenUsage || null,
      content: String(input.content || '').slice(0, 32000),
      attachments: input.attachments && input.attachments.length > 0 ? input.attachments : undefined,
      poll: input.poll || null,
      thoughts: input.thoughts || '',
      toolEvents: input.toolEvents || [],
      checkpoint: input.checkpoint || null,
      terminalRun: input.terminalRun || null,
      replyToId: input.replyToId || null,
      reactions: {},
      pinned: false,
      clientMsgId: input.clientMsgId,
      createdAt: input.createdAt || new Date().toISOString(),
    };
    this.data.messages[roomId].push(entry);
    this.save();
    return entry;
  }

  toggleReaction(roomId: string, messageId: string, emoji: string, userId: string): ChatMessage | null {
    const list = this.data.messages[roomId] || [];
    const msg = list.find((m) => m.id === messageId);
    if (!msg || !emoji || !userId) return null;
    const safeEmoji = String(emoji).slice(0, 8);
    if (!msg.reactions) msg.reactions = {};
    const cur = Array.isArray(msg.reactions[safeEmoji]) ? msg.reactions[safeEmoji] : [];
    if (cur.includes(userId)) {
      const next = cur.filter((id) => id !== userId);
      if (next.length === 0) delete msg.reactions[safeEmoji];
      else msg.reactions[safeEmoji] = next;
    } else {
      msg.reactions[safeEmoji] = [...cur, userId];
    }
    this.save();
    return msg;
  }

  togglePin(roomId: string, messageId: string): ChatMessage | null {
    const list = this.data.messages[roomId] || [];
    const msg = list.find((m) => m.id === messageId);
    if (!msg) return null;
    msg.pinned = !msg.pinned;
    this.save();
    return msg;
  }

  editMessage(roomId: string, messageId: string, newContent: string): ChatMessage | null {
    const list = this.data.messages[roomId] || [];
    const msg = list.find((m) => m.id === messageId);
    if (!msg) return null;
    msg.content = String(newContent || '').trim();
    msg.editedAt = new Date().toISOString();
    this.save();
    return msg;
  }

  deleteMessage(roomId: string, messageId: string): ChatMessage | null {
    const list = this.data.messages[roomId] || [];
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx < 0) return null;
    const [removed] = list.splice(idx, 1);
    this.data.messages[roomId] = list;
    this.save();
    return removed;
  }

  clearSoloMessages(roomKey: string): void {
    this.data.soloMessages[roomKey] = [];
    delete this.data.channelMemories[`solo:${roomKey}`];
    this.save();
  }

  // --- Persistent Channel Chat Memory (Anti-Hallucination & Session Resumption) ---

  getChannelMemory(scopeKey: string): RoomChannelMemory {
    const existing = this.data.channelMemories[scopeKey];
    if (existing) {
      return {
        summary: existing.summary || '',
        fileFacts: Array.isArray(existing.fileFacts) ? [...existing.fileFacts] : [],
        agyConversationIdByModel: existing.agyConversationIdByModel ? { ...existing.agyConversationIdByModel } : {},
        lastSummarizedCount: Number(existing.lastSummarizedCount || 0),
        updatedAt: existing.updatedAt || '',
      };
    }
    return {
      summary: '',
      fileFacts: [],
      agyConversationIdByModel: {},
      lastSummarizedCount: 0,
      updatedAt: '',
    };
  }

  recordFileFact(scopeKey: string, fact: Omit<ChannelFileFact, 'at'> & { at?: string }): void {
    const cur = this.getChannelMemory(scopeKey);
    const cleanPath = String(fact.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanPath) return;
    const nextFact: ChannelFileFact = {
      path: cleanPath,
      action: fact.action,
      by: String(fact.by || 'AI').slice(0, 60),
      at: fact.at || new Date().toISOString(),
    };
    const filtered = cur.fileFacts.filter((f) => f.path !== cleanPath);
    filtered.push(nextFact);
    cur.fileFacts = filtered.slice(-40);
    cur.updatedAt = new Date().toISOString();
    this.data.channelMemories[scopeKey] = cur;
    this.save();
  }

  setAgyConversationId(scopeKey: string, modelKey: string, conversationId: string): void {
    if (!scopeKey || !modelKey || !conversationId) return;
    const cur = this.getChannelMemory(scopeKey);
    if (cur.agyConversationIdByModel[modelKey] === conversationId) return;
    cur.agyConversationIdByModel[modelKey] = conversationId;
    cur.updatedAt = new Date().toISOString();
    this.data.channelMemories[scopeKey] = cur;
    this.save();
  }

  getAgyConversationId(scopeKey: string, modelKey: string): string {
    const cur = this.data.channelMemories[scopeKey];
    return cur?.agyConversationIdByModel?.[modelKey] || '';
  }

  /**
   * Maintains a deterministic rolling factual memory digest for messages older than the
   * active 24-message window so models remember earlier decisions & never hallucinate.
   */
  refreshChannelMemoryFromMessages(scopeKey: string, messages: ChatMessage[], keepRecent = 24): RoomChannelMemory {
    const nonSys = messages.filter((m) => m.senderType !== 'system');
    const cur = this.getChannelMemory(scopeKey);
    const olderCount = Math.max(0, nonSys.length - keepRecent);
    if (olderCount <= 0 || olderCount <= cur.lastSummarizedCount) {
      return cur;
    }
    const older = nonSys.slice(0, olderCount);
    const lines: string[] = [];
    for (const m of older.slice(-40)) {
      const text = String(m.content || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      const snippet = text.length > 160 ? `${text.slice(0, 160)}...` : text;
      const tools = Array.isArray(m.toolEvents) && m.toolEvents.length > 0
        ? ` [tools: ${m.toolEvents.filter((t) => t.ok).map((t) => t.tool).slice(0, 4).join(', ')}]`
        : '';
      lines.push(`- ${m.senderName}: ${snippet}${tools}`);
    }
    cur.summary = lines.slice(-24).join('\n').slice(0, 4000);
    cur.lastSummarizedCount = olderCount;
    cur.updatedAt = new Date().toISOString();
    this.data.channelMemories[scopeKey] = cur;
    this.save();
    return cur;
  }

  votePoll(roomId: string, messageId: string, optionId: string, userId: string): ChatMessage | null {
    const list = this.data.messages[roomId] || [];
    const msg = list.find((m) => m.id === messageId);
    if (!msg || !msg.poll || msg.poll.closed) return null;
    const targetOpt = msg.poll.options.find((o) => o.id === optionId);
    if (!targetOpt) return null;

    const alreadyVoted = targetOpt.voterIds.includes(userId);
    if (!msg.poll.allowMultiple) {
      for (const opt of msg.poll.options) {
        opt.voterIds = opt.voterIds.filter((uid) => uid !== userId);
      }
      if (!alreadyVoted) targetOpt.voterIds.push(userId);
    } else {
      if (alreadyVoted) {
        targetOpt.voterIds = targetOpt.voterIds.filter((uid) => uid !== userId);
      } else {
        targetOpt.voterIds.push(userId);
      }
    }
    this.save();
    return msg;
  }

  // --- Approvals & Artifacts ---

  listApprovals(roomId: string): RoomApproval[] {
    return this.data.approvals[roomId] || [];
  }

  createApproval(
    roomId: string,
    input: Omit<RoomApproval, 'id' | 'roomId' | 'status' | 'createdAt' | 'decidedAt'>,
  ): RoomApproval {
    if (!this.data.approvals[roomId]) this.data.approvals[roomId] = [];
    const entry: RoomApproval = {
      id: makeId('appr'),
      roomId,
      ...input,
      status: 'pending',
      createdAt: new Date().toISOString(),
      decidedAt: null,
    };
    this.data.approvals[roomId].unshift(entry);
    this.save();
    return entry;
  }

  decideApproval(
    roomId: string,
    approvalId: string,
    decision: 'approved' | 'denied',
    executionOutput?: string,
  ): RoomApproval | null {
    const list = this.data.approvals[roomId] || [];
    const entry = list.find((a) => a.id === approvalId);
    if (!entry || entry.status !== 'pending') return null;
    entry.status = decision;
    if (executionOutput !== undefined) entry.executionOutput = executionOutput;
    entry.decidedAt = new Date().toISOString();
    this.save();
    return entry;
  }

  listArtifacts(roomId: string): RoomArtifact[] {
    return this.data.artifacts[roomId] || [];
  }

  addArtifact(
    roomId: string,
    input: Omit<RoomArtifact, 'id' | 'roomId' | 'createdAt'>,
  ): RoomArtifact {
    if (!this.data.artifacts[roomId]) this.data.artifacts[roomId] = [];
    const entry: RoomArtifact = {
      id: makeId('art'),
      roomId,
      ...input,
      createdAt: new Date().toISOString(),
    };
    this.data.artifacts[roomId].unshift(entry);
    if (this.data.artifacts[roomId].length > 60) {
      this.data.artifacts[roomId] = this.data.artifacts[roomId].slice(0, 60);
    }
    this.save();
    return entry;
  }
}
