import * as fs from 'fs';
import * as path from 'path';
import {
  generateRoomSecret,
  generateServerMasterSecret,
  makeId,
} from './security';
import type {
  AiModelDescriptor,
  ChatMessage,
  JoinedRemoteRoomRecord,
  RoomApproval,
  RoomArtifact,
  RoomSummary,
  UserIdentity,
} from './types';

export interface HostedRoomInternal {
  id: string;
  name: string;
  projectTag: string;
  roomSecret: string;
  secretVersion: number;
  revokedUserIds: string[];
  hostUserId: string;
  members: string[];
  aiModels: AiModelDescriptor[];
  folderPath: string;
  branchName: string;
  allowPeerDirectEdit: boolean;
  notes: string;
  createdAt: string;
}

interface PersistedState {
  masterSecret: string;
  localProfile: UserIdentity | null;
  users: Record<string, UserIdentity>;
  hostedRooms: Record<string, HostedRoomInternal>;
  joinedRemoteRooms: Record<string, JoinedRemoteRoomRecord>;
  messages: Record<string, ChatMessage[]>;
  approvals: Record<string, RoomApproval[]>;
  artifacts: Record<string, RoomArtifact[]>;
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
  private data: PersistedState;

  constructor(private readonly storageDir: string) {
    fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    this.filePath = path.join(this.storageDir, 'workspace-gc-state.json');
    this.data = this.load();
  }

  private emptyState(): PersistedState {
    return {
      masterSecret: generateServerMasterSecret(),
      localProfile: null,
      users: {},
      hostedRooms: {},
      joinedRemoteRooms: {},
      messages: {},
      approvals: {},
      artifacts: {},
    };
  }

  private load(): PersistedState {
    if (!fs.existsSync(this.filePath)) {
      const init = this.emptyState();
      this.saveRaw(init);
      return init;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
      const base = this.emptyState();
      return {
        ...base,
        ...parsed,
        masterSecret: parsed.masterSecret || base.masterSecret,
      };
    } catch {
      return this.emptyState();
    }
  }

  private saveRaw(state: PersistedState): void {
    const tmp = `${this.filePath}.tmp.${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
  }

  save(): void {
    this.saveRaw(this.data);
  }

  getMasterSecret(): string {
    return this.data.masterSecret;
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
    authProvider?: UserIdentity['authProvider'];
  }): UserIdentity {
    const cur = this.getOrCreateLocalProfile();
    if (patch.name && patch.name.trim()) cur.name = patch.name.trim().slice(0, 60);
    if (patch.email !== undefined) cur.email = patch.email;
    if (patch.authProvider) cur.authProvider = patch.authProvider;
    this.data.localProfile = cur;
    this.data.users[cur.id] = cur;
    this.save();
    return { ...cur };
  }

  upsertPeerUser(input: {
    id?: string;
    name: string;
    email?: string;
    authProvider?: UserIdentity['authProvider'];
  }): UserIdentity {
    const cleanName = String(input.name || '').trim().slice(0, 60);
    if (!cleanName) throw new Error('Display name is required.');
    if (input.id && this.data.users[input.id]) {
      this.data.users[input.id].name = cleanName;
      if (input.email) this.data.users[input.id].email = input.email;
      if (input.authProvider) this.data.users[input.id].authProvider = input.authProvider;
      this.save();
      return { ...this.data.users[input.id] };
    }
    const user: UserIdentity = {
      id: makeId('peer'),
      name: cleanName,
      email: input.email,
      authProvider: input.authProvider || 'local',
      createdAt: new Date().toISOString(),
    };
    this.data.users[user.id] = user;
    this.save();
    return { ...user };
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
    const room: HostedRoomInternal = {
      id,
      name: cleanName,
      projectTag: String(input.projectTag || 'Project').trim().slice(0, 40),
      roomSecret: generateRoomSecret(),
      secretVersion: 1,
      revokedUserIds: [],
      hostUserId: input.hostUserId,
      members: [input.hostUserId],
      aiModels: [],
      folderPath: input.folderPath ? path.resolve(input.folderPath) : '',
      branchName: `gc/${slugify(cleanName)}`,
      allowPeerDirectEdit: false,
      notes: '',
      createdAt: new Date().toISOString(),
    };
    this.data.hostedRooms[id] = room;
    this.data.messages[id] = [];
    this.data.approvals[id] = [];
    this.data.artifacts[id] = [];
    this.save();
    return room;
  }

  getHostedRoom(roomId: string): HostedRoomInternal | null {
    return this.data.hostedRooms[roomId] || null;
  }

  listHostedRooms(): HostedRoomInternal[] {
    return Object.values(this.data.hostedRooms);
  }

  deleteHostedRoom(roomId: string): boolean {
    if (!this.data.hostedRooms[roomId]) return false;
    delete this.data.hostedRooms[roomId];
    delete this.data.messages[roomId];
    delete this.data.approvals[roomId];
    delete this.data.artifacts[roomId];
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
    }
    if (patch.allowPeerDirectEdit !== undefined) {
      room.allowPeerDirectEdit = Boolean(patch.allowPeerDirectEdit);
    }
    if (patch.notes !== undefined) room.notes = String(patch.notes).slice(0, 8000);
    this.save();
    return room;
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
    if (!room.revokedUserIds.includes(targetUserId)) {
      room.revokedUserIds.push(targetUserId);
    }
    this.save();
    return room;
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

  hydrateHostedRoom(
    roomId: string,
    hostUrl: string,
    onlineUserIds: string[] = [],
  ): RoomSummary | null {
    const room = this.data.hostedRooms[roomId];
    if (!room) return null;
    const msgs = this.data.messages[roomId] || [];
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
      members: [...room.members],
      memberProfiles,
      onlineUserIds: onlineUserIds.filter((id) => room.members.includes(id)),
      aiModels: [...room.aiModels],
      folderPath: room.folderPath,
      branchName: room.branchName,
      allowPeerDirectEdit: room.allowPeerDirectEdit,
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

  getJoinedRemoteRoom(key: string): JoinedRemoteRoomRecord | null {
    return this.data.joinedRemoteRooms[key] || null;
  }

  removeJoinedRemoteRoom(key: string): boolean {
    if (!this.data.joinedRemoteRooms[key]) return false;
    delete this.data.joinedRemoteRooms[key];
    this.save();
    return true;
  }

  // --- Messages, Reactions, Pins ---

  listMessages(roomId: string): ChatMessage[] {
    return this.data.messages[roomId] || [];
  }

  addMessage(
    roomId: string,
    input: {
      senderType: ChatMessage['senderType'];
      senderId: string | null;
      senderName: string;
      modelId?: string | null;
      content: string;
      thoughts?: string;
      toolEvents?: ChatMessage['toolEvents'];
      replyToId?: string | null;
    },
  ): ChatMessage {
    if (!this.data.messages[roomId]) this.data.messages[roomId] = [];
    const entry: ChatMessage = {
      id: makeId('msg'),
      roomId,
      senderType: input.senderType,
      senderId: input.senderId,
      senderName: input.senderName,
      modelId: input.modelId || null,
      content: String(input.content || '').slice(0, 32000),
      thoughts: input.thoughts || '',
      toolEvents: input.toolEvents || [],
      replyToId: input.replyToId || null,
      reactions: {},
      pinned: false,
      createdAt: new Date().toISOString(),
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
  ): RoomApproval | null {
    const list = this.data.approvals[roomId] || [];
    const entry = list.find((a) => a.id === approvalId);
    if (!entry || entry.status !== 'pending') return null;
    entry.status = decision;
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
