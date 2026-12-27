import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { WebSocket, WebSocketServer } from 'ws';
import {
  discoverModels,
  runRoomAi,
  type AiRuntimeConfig,
  type VsCodeLmBridge,
} from './ai';
import { buildToolPreview, executeRoomTool, READ_ONLY_TOOLS } from './executor';
import { capturePreState, finalizeCheckpoint } from './checkpoints';
import {
  constantTimeEqual,
  encodeInviteToken,
  makeId,
  signMemberToken,
  SlidingWindowRateLimiter,
  verifyMemberToken,
  type MemberTokenClaims,
} from './security';
import {
  buildProjectManifest,
  diffProjectManifests,
  readJailedFileForSync,
  writeJailedSyncPayloads,
} from './syncEngine';
import { WorkspaceGcStore } from './store';
import { TunnelController } from './tunnel';
import type {
  AiModelDescriptor,
  BackupHostEndpoint,
  ChatAttachment,
  ChatMessage,
  ChatPoll,
  NameChangeRequest,
  PeerActivity,
  PeerSharedFolderInfo,
  ProjectSyncManifest,
  ProviderSecrets,
  RoomApproval,
  RoomBundle,
  RoomCheckpointSummary,
  RoomStatus,
  RoomSummary,
  RoomTask,
  ScheduledPrompt,
  SyncFilePayload,
  TerminalRunCard,
  TunnelProviderName,
  TunnelStatus,
} from './types';

function sanitizeAttachments(raw: unknown): ChatAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatAttachment[] = [];
  for (const item of raw.slice(0, 4)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const dataBase64 = String(obj.dataBase64 || '').replace(/^data:[^;]+;base64,/, '');
    if (!dataBase64 || dataBase64.length > 1_200_000) continue;
    const mimeType = String(obj.mimeType || 'image/png').slice(0, 64);
    if (!/^(image\/(png|jpeg|jpg|webp|gif)|text\/plain)$/i.test(mimeType)) continue;
    const kind = obj.kind === 'file' ? 'file' : 'image';
    out.push({
      id: String(obj.id || `att_${Date.now()}_${out.length}`).slice(0, 48),
      kind,
      name: String(obj.name || 'attachment').slice(0, 80),
      mimeType,
      dataBase64,
      width: typeof obj.width === 'number' ? obj.width : undefined,
      height: typeof obj.height === 'number' ? obj.height : undefined,
    });
  }
  return out;
}

function getLanIp(): string {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        return net.address;
      }
    }
  }
  return '127.0.0.1';
}

function sendJson(res: http.ServerResponse, code: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, bypass-tunnel-reminder',
  });
  res.end(body);
}

function readBodyLimited(req: http.IncomingMessage, maxBytes = 5_242_880): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload exceeds 5 MB security limit.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed && typeof parsed === 'object' ? parsed : {});
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

interface AuthedSocket {
  ws: WebSocket;
  roomId: string;
  userId: string;
}

export interface HostHubOptions {
  store: WorkspaceGcStore;
  preferredPort?: number;
  getSecrets: () => Promise<ProviderSecrets>;
  getAiConfig: () => AiRuntimeConfig;
  getRequireSelfApproval: () => boolean;
  /** When true, Host's local GPU models (local-openai / ollama) get full read/write/shell perms inside the room jail */
  getLocalAiFullPerms?: () => boolean;
  /** Fallback workspace folder when a room has no bound folderPath yet (parity with Solo AI) */
  getDefaultFolderPath?: () => string;
  /** Optional permanent HTTPS URL (Cloudflare Named Tunnel / Tailscale Funnel / custom domain) */
  getPermanentTunnelUrl?: () => string;
  isWorkspaceTrusted: () => boolean;
  vsCodeLm?: VsCodeLmBridge;
  onApprovalRequested?: (approval: RoomApproval, roomName: string) => void;
}

export class CyberproofHostHub extends EventEmitter {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private boundPort = 0;
  private readonly tunnel: TunnelController;
  private readonly sockets = new Set<AuthedSocket>();
  private readonly roomStatuses = new Map<string, RoomStatus>();
  /** True multi-user concurrency: tracks all simultaneously running AI tasks per room (NO sequential room bottleneck!) */
  private readonly activeAiRuns = new Map<string, Map<string, string>>();
  /** Fine-grained per-file write mutex so concurrent edits to DIFFERENT files run in parallel without race conditions */
  private readonly fileLocks = new Map<string, Promise<void>>();
  /** AbortControllers for active AI streams so users can press Stop mid-generation */
  private readonly activeStreamControllers = new Map<
    string,
    { roomId: string; channelId: string; senderName: string; controller: AbortController }
  >();
  private readonly pendingApprovals = new Map<
    string,
    { roomId: string; resolve: (result: { decision: 'approved' | 'denied'; output?: string }) => void }
  >();
  /** Online peer-shared PC folders: roomId -> userId -> { folderName, writable } */
  private readonly peerShares = new Map<string, Map<string, { folderName: string; writable: boolean }>>();
  /** Live coding radar: roomId -> userId -> PeerActivity (current file & line) */
  private readonly peerActivities = new Map<string, Map<string, PeerActivity>>();
  /** Registered failover Co-Host endpoints per room: roomId -> userId -> BackupHostEndpoint */
  private readonly backupHosts = new Map<string, Map<string, BackupHostEndpoint>>();
  /** In-flight bidirectional WebSocket RPC requests for peer directory read/write */
  private readonly pendingPeerFs = new Map<
    string,
    {
      resolve: (data: unknown) => void;
      reject: (err: Error) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly joinLimiter = new SlidingWindowRateLimiter(80, 60_000);
  private readonly apiLimiter = new SlidingWindowRateLimiter(2400, 60_000);
  private scheduleTimer: NodeJS.Timeout | null = null;
  /** In-memory unguessable token exclusively held by the local Host process */
  private readonly hostAdminToken = crypto.randomBytes(32).toString('hex');

  constructor(private readonly opts: HostHubOptions) {
    super();
    this.tunnel = new TunnelController(opts.store.getTunnelSubdomain());
  }

  private async withFileLock<T>(lockKey: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.fileLocks.get(lockKey) || Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const chained = prev.then(() => next);
    this.fileLocks.set(lockKey, chained);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.fileLocks.get(lockKey) === chained) {
        this.fileLocks.delete(lockKey);
      }
    }
  }

  getPort(): number {
    return this.boundPort;
  }

  getHostAdminToken(): string {
    return this.hostAdminToken;
  }

  getShareBaseUrl(): string {
    const t = this.tunnel.getState();
    if (t.status === 'running' && t.publicUrl) return t.publicUrl;
    return `http://${getLanIp()}:${this.boundPort}`;
  }

  getLocalLoopbackUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  getTunnelState(): TunnelStatus {
    return this.tunnel.getState();
  }

  async startTunnel(
    provider: TunnelProviderName = 'auto',
  ): Promise<TunnelStatus> {
    const permUrl = this.opts.getPermanentTunnelUrl?.() || '';
    const st = await this.tunnel.start(
      this.boundPort,
      (s) => {
        this.emit('tunnel_changed', s);
        // Broadcast rotated public URL to all connected peers so their clients update automatically!
        if (s.status === 'running' && s.publicUrl) {
          for (const c of this.sockets) {
            if (c.ws.readyState === WebSocket.OPEN) {
              try {
                c.ws.send(JSON.stringify({ type: 'host_url_updated', hostUrl: s.publicUrl }));
              } catch {
                // ignore
              }
            }
          }
        }
      },
      provider,
      false,
      permUrl,
    );
    if (st.status === 'running') {
      this.opts.store.setTunnelAutoResume(true);
    }
    return st;
  }

  stopTunnel(): TunnelStatus {
    this.opts.store.setTunnelAutoResume(false);
    const st = this.tunnel.stop();
    this.emit('tunnel_changed', st);
    return st;
  }

  async start(): Promise<number> {
    if (this.server && this.boundPort > 0) return this.boundPort;

    const pref = this.opts.preferredPort ?? 4858;
    const candidates = pref === 0 ? [0] : [pref, 0];
    for (const port of candidates) {
      try {
        const bound = await this.tryListen(port);
        this.boundPort = bound;
        this.startScheduleLoop();
        return bound;
      } catch (err) {
        if (port === 0) throw err;
      }
    }
    throw new Error('Could not bind Embedded Group Chat Hub.');
  }

  private startScheduleLoop(): void {
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    this.scheduleTimer = setInterval(() => {
      this.runDueSchedules().catch(() => {});
    }, 10_000);
    if (typeof this.scheduleTimer.unref === 'function') {
      this.scheduleTimer.unref();
    }
  }

  async runDueSchedules(): Promise<number> {
    const now = Date.now();
    let fired = 0;
    for (const roomId of this.opts.store.listAllScheduledRoomIds()) {
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room) continue;
      const list = this.opts.store.listSchedules(roomId);
      for (const sched of list) {
        if (!sched.enabled) continue;
        const dueMs = Date.parse(sched.nextRunAt);
        if (!Number.isFinite(dueMs) || dueMs > now) continue;
        this.opts.store.markScheduleRan(roomId, sched.id);
        fired += 1;
        const hasMention = sched.modelMention && sched.prompt.toLowerCase().includes(sched.modelMention.toLowerCase());
        const fullPrompt = sched.modelMention && !hasMention
          ? `${sched.modelMention} ${sched.prompt}`
          : sched.prompt;
        const actorId = room.members.includes(sched.createdByUserId) ? sched.createdByUserId : room.hostUserId;
        await this.postMessageAsUser(
          roomId,
          actorId,
          `[Scheduled] ${fullPrompt}`,
          null,
          sched.channelId || 'general',
        ).catch(() => {});
        this.broadcastToRoom(roomId, {
          type: 'schedules_updated',
          schedules: this.opts.store.listSchedules(roomId),
        });
      }
    }
    return fired;
  }

  async stop(): Promise<void> {
    if (this.scheduleTimer) {
      clearInterval(this.scheduleTimer);
      this.scheduleTimer = null;
    }
    this.tunnel.stop();
    for (const s of this.sockets) {
      try {
        s.ws.close();
      } catch {
        // ignore
      }
    }
    this.sockets.clear();
    if (this.wss) {
      this.wss.close();
      this.wss = null;
    }
    if (this.server) {
      const srv = this.server;
      this.server = null;
      (srv as http.Server & { closeAllConnections?: () => void }).closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    this.boundPort = 0;
  }

  private tryListen(port: number): Promise<number> {
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        this.handleHttp(req, res).catch((err) => {
          sendJson(res, 500, { detail: err instanceof Error ? err.message : 'Internal server error' });
        });
      });

      const wss = new WebSocketServer({ noServer: true, maxPayload: 5 * 1024 * 1024 });
      srv.on('upgrade', (req, socket, head) => {
        try {
          const u = new URL(req.url || '/', 'http://127.0.0.1');
          if (u.pathname !== '/ws') {
            socket.destroy();
            return;
          }
          const headerAuth = String(req.headers.authorization || '');
          const bearer = headerAuth.startsWith('Bearer ') ? headerAuth.slice(7).trim() : '';
          const token = bearer || u.searchParams.get('token') || '';
          const claims = this.authenticateMemberToken(token);
          if (!claims) {
            socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
            socket.destroy();
            return;
          }

          wss.handleUpgrade(req, socket, head, (ws) => {
            const client: AuthedSocket = { ws, roomId: claims.roomId, userId: claims.userId };
            this.sockets.add(client);
            this.broadcastToRoom(claims.roomId, {
              type: 'presence',
              roomId: claims.roomId,
              onlineUserIds: this.getOnlineUserIdsForRoom(claims.roomId),
            });
            this.emit('room_event', claims.roomId, { type: 'presence' });

            ws.on('message', (raw) => {
              try {
                const msg = JSON.parse(String(raw));
                if (msg.type === 'typing') {
                  const user = this.opts.store.getUser(claims.userId);
                  const chId = typeof msg.channelId === 'string' ? msg.channelId : 'general';
                  this.broadcastToChannel(claims.roomId, chId, {
                    type: 'typing',
                    roomId: claims.roomId,
                    channelId: chId,
                    userId: claims.userId,
                    userName: user?.name || 'Peer',
                    isTyping: Boolean(msg.isTyping),
                  });
                } else if (msg.type === 'send_message') {
                  const chId = typeof msg.channelId === 'string' ? msg.channelId : 'general';
                  const content = String(msg.content || '').trim();
                  const attachments = sanitizeAttachments(msg.attachments);
                  if (content || attachments.length > 0) {
                    this.postMessageAsUser(
                      claims.roomId,
                      claims.userId,
                      content,
                      typeof msg.replyToId === 'string' ? msg.replyToId : null,
                      chId,
                      typeof msg.clientMsgId === 'string' ? msg.clientMsgId : undefined,
                      attachments,
                      typeof msg.preferredModelId === 'string' ? msg.preferredModelId : undefined,
                    ).catch((err) => {
                      ws.send(
                        JSON.stringify({
                          type: 'error',
                          detail: err instanceof Error ? err.message : String(err),
                        }),
                      );
                    });
                  }
                } else if (msg.type === 'vote_poll') {
                  const msgId = String(msg.messageId || '');
                  const optId = String(msg.optionId || '');
                  if (msgId && optId) {
                    try {
                      this.votePollAsUser(claims.roomId, claims.userId, msgId, optId);
                    } catch {
                      // ignore invalid vote
                    }
                  }
                } else if (msg.type === 'create_poll') {
                  try {
                    this.createPollAsUser(
                      claims.roomId,
                      claims.userId,
                      typeof msg.channelId === 'string' ? msg.channelId : 'general',
                      String(msg.question || ''),
                      Array.isArray(msg.options) ? msg.options.map(String) : [],
                      Boolean(msg.allowMultiple),
                    );
                  } catch {
                    // ignore invalid poll
                  }
                } else if (msg.type === 'ai_stream') {
                  const chId = typeof msg.channelId === 'string' ? msg.channelId : 'general';
                  if (this.opts.store.canUserAccessChannel(claims.roomId, chId, claims.userId)) {
                    this.broadcastToChannel(claims.roomId, chId, {
                      type: 'message_stream',
                      roomId: claims.roomId,
                      channelId: chId,
                      streamId: String(msg.streamId || `peer_stream_${claims.userId}`),
                      senderName: String(msg.senderName || 'AI Assistant'),
                      text: String(msg.text || ''),
                      done: Boolean(msg.done),
                    });
                  }
                } else if (msg.type === 'peer_share_register') {
                  const folderName = String(msg.folderName || '').trim().slice(0, 80);
                  const writable = msg.writable !== false;
                  if (!this.peerShares.has(claims.roomId)) {
                    this.peerShares.set(claims.roomId, new Map());
                  }
                  const map = this.peerShares.get(claims.roomId)!;
                  if (folderName) {
                    map.set(claims.userId, { folderName, writable });
                  } else {
                    map.delete(claims.userId);
                  }
                  this.broadcastScopedRoomSummaries(claims.roomId);
                } else if (msg.type === 'peer_fs_res') {
                  const reqId = String(msg.reqId || '');
                  const waiter = this.pendingPeerFs.get(reqId);
                  if (waiter) {
                    clearTimeout(waiter.timer);
                    this.pendingPeerFs.delete(reqId);
                    if (msg.ok) waiter.resolve(msg.data);
                    else waiter.reject(new Error(String(msg.error || 'Peer file operation failed.')));
                  }
                } else if (msg.type === 'activity') {
                  const user = this.opts.store.getUser(claims.userId);
                  this.setPeerActivity(
                    claims.roomId,
                    claims.userId,
                    user?.name || 'Teammate',
                    typeof msg.filePath === 'string' ? msg.filePath : '',
                    typeof msg.line === 'number' ? msg.line : 1,
                    typeof msg.endLine === 'number' ? msg.endLine : undefined,
                    typeof msg.column === 'number' ? msg.column : undefined,
                  );
                } else if (msg.type === 'cohost_register') {
                  const rawUrl = String(msg.url || '').trim().replace(/\/+$/, '');
                  if (/^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(rawUrl) && rawUrl.length <= 260) {
                    const user = this.opts.store.getUser(claims.userId);
                    let map = this.backupHosts.get(claims.roomId);
                    if (!map) {
                      map = new Map();
                      this.backupHosts.set(claims.roomId, map);
                    }
                    map.set(claims.userId, {
                      userId: claims.userId,
                      userName: user?.name || 'Teammate',
                      url: rawUrl,
                      updatedAt: new Date().toISOString(),
                    });
                    this.broadcastScopedRoomSummaries(claims.roomId);
                  }
                } else if (msg.type === 'ping') {
                  ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
                }
              } catch {
                // ignore malformed frames
              }
            });

            ws.on('close', () => {
              this.sockets.delete(client);
              const stillOnline = Array.from(this.sockets).some(
                (s) => s.roomId === claims.roomId && s.userId === claims.userId && s.ws.readyState === WebSocket.OPEN,
              );
              if (!stillOnline) {
                const map = this.peerShares.get(claims.roomId);
                if (map && map.delete(claims.userId)) {
                  this.broadcastScopedRoomSummaries(claims.roomId);
                }
                if (this.peerActivities.get(claims.roomId)?.delete(claims.userId)) {
                  this.broadcastToRoom(claims.roomId, {
                    type: 'activity',
                    roomId: claims.roomId,
                    activities: this.getRoomPeerActivities(claims.roomId),
                  });
                }
              }
              this.broadcastToRoom(claims.roomId, {
                type: 'presence',
                roomId: claims.roomId,
                onlineUserIds: this.getOnlineUserIdsForRoom(claims.roomId),
              });
              this.emit('room_event', claims.roomId, { type: 'presence' });
            });
          });
        } catch {
          socket.destroy();
        }
      });

      srv.once('error', reject);
      srv.listen(port, '0.0.0.0', () => {
        srv.removeListener('error', reject);
        this.server = srv;
        this.wss = wss;
        const addr = srv.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      });
    });
  }

  getOnlineUserIdsForRoom(roomId: string): string[] {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return [];
    const ids = new Set<string>([room.hostUserId]);
    for (const s of this.sockets) {
      if (s.roomId === roomId && s.ws.readyState === WebSocket.OPEN) {
        ids.add(s.userId);
      }
    }
    return Array.from(ids);
  }

  private broadcastToRoom(roomId: string, payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload);
    for (const s of this.sockets) {
      if (s.roomId === roomId && s.ws.readyState === WebSocket.OPEN) {
        s.ws.send(encoded);
      }
    }
    this.emit('room_event', roomId, payload);
  }

  private broadcastToChannel(roomId: string, channelId: string, payload: Record<string, unknown>): void {
    const encoded = JSON.stringify(payload);
    for (const s of this.sockets) {
      if (
        s.roomId === roomId &&
        s.ws.readyState === WebSocket.OPEN &&
        this.opts.store.canUserAccessChannel(roomId, channelId, s.userId)
      ) {
        s.ws.send(encoded);
      }
    }
    this.emit('room_event', roomId, payload);
  }

  private authenticateMemberToken(token: string): MemberTokenClaims | null {
    const claims = verifyMemberToken(this.opts.store.getMasterSecret(), token);
    if (!claims) return null;
    const room = this.opts.store.getHostedRoom(claims.roomId);
    if (!room) return null;
    if (room.secretVersion !== claims.secretVersion) return null;
    if (room.revokedUserIds.includes(claims.userId)) return null;
    if (!room.members.includes(claims.userId)) return null;
    return claims;
  }

  private verifyRequestForRoom(req: http.IncomingMessage, roomId: string): MemberTokenClaims | null {
    const auth = String(req.headers.authorization || '');
    if (!auth.startsWith('Bearer ')) return null;
    const token = auth.slice(7).trim();
    const claims = this.authenticateMemberToken(token);
    if (!claims || claims.roomId !== roomId) return null;
    return claims;
  }

  // --- Direct In-Process Host Operations (Zero network spoofing possible!) ---

  buildRoomInviteToken(roomId: string): string {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Hosted Group Chat not found.');
    return encodeInviteToken({
      h: this.getShareBaseUrl(),
      r: room.id,
      s: room.roomSecret,
      n: room.name,
    });
  }

  getRoomPeerShares(roomId: string): PeerSharedFolderInfo[] {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return [];
    const onlineSet = new Set(this.getOnlineUserIdsForRoom(roomId));
    const shares: PeerSharedFolderInfo[] = [];
    const hostUser = this.opts.store.getUser(room.hostUserId);
    shares.push({
      userId: room.hostUserId,
      userName: hostUser?.name || 'Host',
      folderName: room.folderPath ? path.basename(room.folderPath) : 'Unbound',
      writable: Boolean(room.folderPath),
      online: true,
      isHost: true,
    });
    const map = this.peerShares.get(roomId);
    if (map) {
      for (const [uid, info] of map.entries()) {
        if (uid === room.hostUserId || !room.members.includes(uid)) continue;
        if (!onlineSet.has(uid)) continue;
        const u = this.opts.store.getUser(uid);
        shares.push({
          userId: uid,
          userName: u?.name || 'Peer',
          folderName: info.folderName,
          writable: info.writable,
          online: true,
          isHost: false,
        });
      }
    }
    return shares;
  }

  async requestPeerFs<T = unknown>(
    roomId: string,
    targetUserId: string,
    op: 'list' | 'read' | 'write' | 'delete',
    payload: Record<string, unknown> = {},
  ): Promise<T> {
    const sock = Array.from(this.sockets).find(
      (s) => s.roomId === roomId && s.userId === targetUserId && s.ws.readyState === WebSocket.OPEN,
    );
    if (!sock) {
      throw new Error('Teammate is offline or has not connected their shared folder.');
    }
    const reqId = `pfs_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingPeerFs.delete(reqId);
        reject(new Error('Timed out waiting for teammate’s computer to respond (12s).'));
      }, 12_000);
      this.pendingPeerFs.set(reqId, {
        resolve: (data) => resolve(data as T),
        reject,
        timer,
      });
      try {
        sock.ws.send(JSON.stringify({ type: 'peer_fs_req', reqId, op, ...payload }));
      } catch (err) {
        clearTimeout(timer);
        this.pendingPeerFs.delete(reqId);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  getHostedRoomSummary(roomId: string, viewerUserId?: string): RoomSummary | null {
    const summary = this.opts.store.hydrateHostedRoom(
      roomId,
      this.getShareBaseUrl(),
      this.getOnlineUserIdsForRoom(roomId),
      viewerUserId,
    );
    if (summary) {
      summary.peerShares = this.getRoomPeerShares(roomId);
      summary.peerActivities = this.getRoomPeerActivities(roomId);
      summary.backupHosts = this.getRoomBackupHosts(roomId);
    }
    return summary;
  }

  getRoomBackupHosts(roomId: string): BackupHostEndpoint[] {
    const map = this.backupHosts.get(roomId);
    if (!map) return [];
    const onlineSet = new Set(this.getOnlineUserIdsForRoom(roomId));
    return Array.from(map.values())
      .sort((a, b) => {
        const aOn = onlineSet.has(a.userId) ? 1 : 0;
        const bOn = onlineSet.has(b.userId) ? 1 : 0;
        if (aOn !== bOn) return bOn - aOn;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, 8);
  }

  getRoomPeerActivities(roomId: string): PeerActivity[] {
    const map = this.peerActivities.get(roomId);
    if (!map) return [];
    const cutoff = Date.now() - 120_000;
    const out: PeerActivity[] = [];
    for (const [uid, act] of map.entries()) {
      if (Date.parse(act.updatedAt) < cutoff) {
        map.delete(uid);
        continue;
      }
      out.push({ ...act });
    }
    return out;
  }

  setPeerActivity(
    roomId: string,
    userId: string,
    userName: string,
    filePath: string,
    line: number,
    endLine?: number,
    column?: number,
  ): void {
    let map = this.peerActivities.get(roomId);
    if (!map) {
      map = new Map();
      this.peerActivities.set(roomId, map);
    }
    const cleanFile = String(filePath || '').trim().slice(0, 180);
    if (!cleanFile) {
      map.delete(userId);
    } else {
      const startLine = Math.max(1, Math.floor(line || 1));
      map.set(userId, {
        userId,
        userName,
        filePath: cleanFile,
        line: startLine,
        endLine: typeof endLine === 'number' ? Math.max(startLine, Math.floor(endLine)) : undefined,
        column: typeof column === 'number' ? Math.max(1, Math.floor(column)) : undefined,
        updatedAt: new Date().toISOString(),
      });
    }
    const activities = this.getRoomPeerActivities(roomId);
    this.broadcastToRoom(roomId, { type: 'activity', roomId, activities });
    this.emit('room_event', roomId, { type: 'activity', activities });
  }

  postTerminalRunAsUser(
    roomId: string,
    verifiedUserId: string,
    channelId: string,
    card: TerminalRunCard,
    clientMsgId?: string,
  ): ChatMessage {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    if (!room.members.includes(verifiedUserId) || room.revokedUserIds.includes(verifiedUserId)) {
      throw new Error('Unauthorized sender for this Group Chat.');
    }
    if (!this.opts.store.canUserAccessChannel(roomId, channelId, verifiedUserId)) {
      throw new Error('Forbidden: You are not a member of this sub-group channel.');
    }
    const sender = this.opts.store.getUser(verifiedUserId);
    const safeCard: TerminalRunCard = {
      id: String(card.id || makeId('term')).slice(0, 64),
      command: String(card.command || '').slice(0, 600),
      cwdLabel: String(card.cwdLabel || '').slice(0, 120),
      output: String(card.output || '').slice(0, 24000),
      exitCode: typeof card.exitCode === 'number' ? card.exitCode : null,
      durationMs: Math.max(0, Number(card.durationMs || 0)),
      ranByName: sender?.name || String(card.ranByName || 'Member'),
      running: Boolean(card.running),
    };
    const msg = this.opts.store.addMessage(roomId, {
      channelId,
      senderType: 'human',
      senderId: verifiedUserId,
      senderName: sender?.name || 'Member',
      content: `Ran \`${safeCard.command}\` (exit ${safeCard.exitCode ?? 'null'})`,
      terminalRun: safeCard,
      clientMsgId,
    });
    this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: msg });
    this.emit('room_event', roomId, { type: 'message_created', message: msg });
    return msg;
  }

  createTaskAsUser(roomId: string, userId: string, title: string, assignee?: string): RoomTask {
    const u = this.opts.store.getUser(userId);
    const task = this.opts.store.createTask(roomId, {
      title,
      assignee,
      createdByUserId: userId,
      createdByName: u?.name || 'Member',
    });
    const tasks = this.opts.store.listTasks(roomId);
    this.broadcastToRoom(roomId, { type: 'tasks_updated', roomId, tasks });
    this.emit('room_event', roomId, { type: 'tasks_updated', tasks });
    return task;
  }

  updateTaskAsUser(
    roomId: string,
    taskId: string,
    patch: { status?: RoomTask['status']; title?: string; assignee?: string },
  ): RoomTask | null {
    const updated = this.opts.store.updateTask(roomId, taskId, patch);
    if (!updated) return null;
    const tasks = this.opts.store.listTasks(roomId);
    this.broadcastToRoom(roomId, { type: 'tasks_updated', roomId, tasks });
    this.emit('room_event', roomId, { type: 'tasks_updated', tasks });
    return updated;
  }

  deleteTaskAsUser(roomId: string, taskId: string): boolean {
    const ok = this.opts.store.deleteTask(roomId, taskId);
    if (!ok) return false;
    const tasks = this.opts.store.listTasks(roomId);
    this.broadcastToRoom(roomId, { type: 'tasks_updated', roomId, tasks });
    this.emit('room_event', roomId, { type: 'tasks_updated', tasks });
    return true;
  }

  notifyRoomSummaryUpdated(roomId: string): void {
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) {
      this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    }
  }

  getHostedRoomBundle(roomId: string, viewerUserId?: string): RoomBundle | null {
    const summary = this.getHostedRoomSummary(roomId, viewerUserId);
    if (!summary) return null;
    const visibleChIds = new Set(summary.channels.map((c) => c.id));
    return {
      room: summary,
      messages: this.opts.store.listMessages(roomId, viewerUserId),
      approvals: this.opts.store
        .listApprovals(roomId)
        .filter((a) => visibleChIds.has(a.channelId || 'general')),
      artifacts: this.opts.store
        .listArtifacts(roomId)
        .filter((a) => !a.channelId || visibleChIds.has(a.channelId)),
      nameRequests: this.opts.store.listNameChangeRequests(roomId),
      schedules: this.opts.store
        .listSchedules(roomId)
        .filter((s) => visibleChIds.has(s.channelId || 'general')),
      tasks: this.opts.store.listTasks(roomId),
      status: this.roomStatuses.get(roomId) || { state: 'idle', detail: '' },
    };
  }

  createSubgroupChannel(
    roomId: string,
    createdByUserId: string,
    name: string,
    memberIds: string[],
    description?: string,
  ) {
    const ch = this.opts.store.createSubgroupChannel(roomId, {
      name,
      description,
      memberIds,
      createdByUserId,
    });
    const creatorName = this.opts.store.getUser(createdByUserId)?.name || 'Member';
    const sysMsg = this.opts.store.addMessage(roomId, {
      channelId: 'general',
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${creatorName}** created sub-group **#${ch.name}**${ch.description ? ` — ${ch.description}` : ''}.`,
    });
    this.broadcastScopedRoomSummaries(roomId);
    this.broadcastToChannel(roomId, 'general', { type: 'message_created', message: sysMsg });
    this.emit('room_event', roomId, { type: 'channel_created', channel: ch });
    return ch;
  }

  private broadcastScopedRoomSummaries(roomId: string): void {
    for (const s of this.sockets) {
      if (s.roomId === roomId && s.ws.readyState === WebSocket.OPEN) {
        const scoped = this.getHostedRoomSummary(roomId, s.userId);
        if (scoped) s.ws.send(JSON.stringify({ type: 'room_updated', room: scoped }));
      }
    }
    const hostSummary = this.getHostedRoomSummary(roomId);
    if (hostSummary) this.emit('room_event', roomId, { type: 'room_updated', room: hostSummary });
  }

  deleteSubgroupChannelAsActor(roomId: string, actorUserId: string, channelId: string): boolean {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    if (channelId === 'general') {
      throw new Error('Forbidden: The main #general community channel cannot be removed.');
    }
    const ch = room.channels.find((c) => c.id === channelId && c.kind === 'subgroup');
    if (!ch) throw new Error('Sub-group not found.');
    const isAdmin = this.opts.store.isRoomAdmin(roomId, actorUserId);
    const isCreator = ch.createdByUserId === actorUserId;
    if (!isAdmin && !isCreator) {
      throw new Error('Forbidden: Only Community Admins or the sub-group creator can remove this sub-group.');
    }
    const removed = this.opts.store.deleteSubgroupChannel(roomId, channelId);
    if (!removed) return false;
    const actorName = this.opts.store.getUser(actorUserId)?.name || 'Admin';
    const sysMsg = this.opts.store.addMessage(roomId, {
      channelId: 'general',
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${actorName}** removed sub-group **#${removed.name}**.`,
    });
    this.broadcastToRoom(roomId, { type: 'channel_deleted', roomId, channelId });
    this.broadcastScopedRoomSummaries(roomId);
    this.broadcastToChannel(roomId, 'general', { type: 'message_created', message: sysMsg });
    return true;
  }

  updateSubgroupChannelAsActor(
    roomId: string,
    actorUserId: string,
    channelId: string,
    patch: { name?: string; description?: string; memberIds?: string[] },
  ) {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    const ch = room.channels.find((c) => c.id === channelId && c.kind === 'subgroup');
    if (!ch) throw new Error('Sub-group not found.');
    const isAdmin = this.opts.store.isRoomAdmin(roomId, actorUserId);
    const isCreator = ch.createdByUserId === actorUserId;
    if (!isAdmin && !isCreator) {
      throw new Error('Forbidden: Only Community Admins or the sub-group creator can edit this sub-group.');
    }
    const updated = this.opts.store.updateSubgroupChannel(roomId, channelId, patch);
    if (!updated) throw new Error('Failed to update sub-group.');
    this.broadcastScopedRoomSummaries(roomId);
    return updated;
  }

  leaveSubgroupChannelAsUser(roomId: string, userId: string, channelId: string): boolean {
    if (channelId === 'general') {
      throw new Error('You cannot leave the main #general channel without leaving the Group Chat.');
    }
    const room = this.opts.store.getHostedRoom(roomId);
    const ch = room?.channels.find((c) => c.id === channelId && c.kind === 'subgroup');
    if (!ch) return false;
    const userName = this.opts.store.getUser(userId)?.name || 'Member';
    const res = this.opts.store.leaveSubgroupChannel(roomId, channelId, userId);
    if (!res) return false;
    const stillExists = this.opts.store.getHostedRoom(roomId)?.channels.some((c) => c.id === channelId);
    if (stillExists) {
      const sysMsg = this.opts.store.addMessage(roomId, {
        channelId,
        senderType: 'system',
        senderId: null,
        senderName: 'System',
        content: `**${userName}** left **#${ch.name}**.`,
      });
      this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: sysMsg });
    } else {
      this.broadcastToRoom(roomId, { type: 'channel_deleted', roomId, channelId });
    }
    this.broadcastScopedRoomSummaries(roomId);
    return true;
  }

  rotateRoomInvite(roomId: string): RoomSummary | null {
    const updated = this.opts.store.rotateRoomSecret(roomId);
    if (!updated) return null;
    // Disconnect all existing guest sockets for this room so revoked tokens drop immediately
    for (const s of [...this.sockets]) {
      if (s.roomId === roomId && s.userId !== updated.hostUserId) {
        try {
          s.ws.close(4003, 'Room invite rotated');
        } catch {
          // ignore
        }
        this.sockets.delete(s);
      }
    }
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) this.emit('room_event', roomId, { type: 'room_updated', room: summary });
    return summary;
  }

  kickMember(roomId: string, targetUserId: string, actorUserId?: string): RoomSummary | null {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return null;
    const effectiveActor = actorUserId || room.hostUserId;
    if (!this.opts.store.isRoomAdmin(roomId, effectiveActor)) {
      throw new Error('Forbidden: Only Group Chat admins can remove members.');
    }
    if (targetUserId === room.hostUserId) {
      throw new Error('Forbidden: Cannot remove the Group Chat owner.');
    }
    const targetName = this.opts.store.getUser(targetUserId)?.name || 'Member';
    const actorName = this.opts.store.getUser(effectiveActor)?.name || 'Admin';
    const updated = this.opts.store.kickMemberFromHostedRoom(roomId, targetUserId);
    if (!updated) return null;
    for (const s of [...this.sockets]) {
      if (s.roomId === roomId && s.userId === targetUserId) {
        try {
          s.ws.close(4003, 'Removed by admin');
        } catch {
          // ignore
        }
        this.sockets.delete(s);
      }
    }
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${actorName}** removed **${targetName}** from the Group Chat.`,
    });
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    return summary;
  }

  setRoomAdminAsActor(
    roomId: string,
    actorUserId: string,
    targetUserId: string,
    makeAdmin: boolean,
  ): RoomSummary {
    if (!this.opts.store.isRoomAdmin(roomId, actorUserId)) {
      throw new Error('Forbidden: Only Group Chat admins can manage admin roles.');
    }
    const updated = this.opts.store.setRoomAdmin(roomId, targetUserId, makeAdmin);
    if (!updated) throw new Error('Member not found in this Group Chat.');
    const actorName = this.opts.store.getUser(actorUserId)?.name || 'Admin';
    const targetName = this.opts.store.getUser(targetUserId)?.name || 'Member';
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: makeAdmin
        ? `**${actorName}** made **${targetName}** a Group Admin.`
        : `**${actorName}** dismissed **${targetName}** as Group Admin.`,
    });
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    return summary;
  }

  deleteHostedRoomAsActor(roomId: string, actorUserId: string): boolean {
    if (!this.opts.store.isRoomAdmin(roomId, actorUserId)) {
      throw new Error('Forbidden: Only Group Chat admins can delete this Group Chat.');
    }
    this.broadcastToRoom(roomId, { type: 'room_deleted', roomId });
    for (const s of [...this.sockets]) {
      if (s.roomId === roomId) {
        try {
          s.ws.close(4004, 'Group Chat deleted by admin');
        } catch {
          // ignore
        }
        this.sockets.delete(s);
      }
    }
    return this.opts.store.deleteHostedRoom(roomId);
  }

  directRenameMemberAsActor(
    roomId: string,
    actorUserId: string,
    targetUserId: string,
    newName: string,
  ): RoomSummary {
    if (!this.opts.store.isRoomAdmin(roomId, actorUserId)) {
      throw new Error('Forbidden: Only Group Chat admins can change member names.');
    }
    const oldName = this.opts.store.getUser(targetUserId)?.name || 'Member';
    const renamed = this.opts.store.renameUser(targetUserId, newName);
    if (!renamed) throw new Error('Member not found.');
    const actorName = this.opts.store.getUser(actorUserId)?.name || 'Admin';
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${actorName}** renamed **${oldName}** → **${renamed.name}**.`,
    });
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    return summary;
  }

  requestNameChangeAsUser(roomId: string, userId: string, requestedName: string): NameChangeRequest {
    const req = this.opts.store.createNameChangeRequest(roomId, userId, requestedName);
    this.broadcastToRoom(roomId, {
      type: 'name_requests_updated',
      nameRequests: this.opts.store.listNameChangeRequests(roomId),
    });
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${req.currentName}** requested to change their display name to **${req.requestedName}** (awaiting Admin approval).`,
    });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    return req;
  }

  decideNameChangeAsActor(
    roomId: string,
    actorUserId: string,
    requestId: string,
    decision: 'approved' | 'denied',
  ): NameChangeRequest {
    if (!this.opts.store.isRoomAdmin(roomId, actorUserId)) {
      throw new Error('Forbidden: Only Group Chat admins can approve or deny name change requests.');
    }
    const actorName = this.opts.store.getUser(actorUserId)?.name || 'Admin';
    const decided = this.opts.store.decideNameChangeRequest(roomId, requestId, decision, actorName);
    if (!decided) throw new Error('Name change request not found or already decided.');
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content:
        decision === 'approved'
          ? `**${actorName}** approved name change: **${decided.currentName}** → **${decided.requestedName}**.`
          : `**${actorName}** denied **${decided.currentName}**'s name change request.`,
    });
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    this.broadcastToRoom(roomId, {
      type: 'name_requests_updated',
      nameRequests: this.opts.store.listNameChangeRequests(roomId),
    });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    return decided;
  }

  createPollAsUser(
    roomId: string,
    userId: string,
    channelId: string,
    question: string,
    options: string[],
    allowMultiple = false,
  ): ChatMessage {
    if (!this.opts.store.canUserAccessChannel(roomId, channelId, userId)) {
      throw new Error('Forbidden: You are not a member of this channel.');
    }
    const cleanQ = String(question || '').trim().slice(0, 240);
    if (!cleanQ) throw new Error('Poll question is required.');
    const cleanOpts = options
      .map((o) => String(o || '').trim().slice(0, 120))
      .filter(Boolean)
      .slice(0, 8);
    if (cleanOpts.length < 2) throw new Error('A poll needs at least 2 options.');
    const sender = this.opts.store.getUser(userId);
    const senderName = sender?.name || 'Member';
    const poll: ChatPoll = {
      id: makeId('poll'),
      question: cleanQ,
      options: cleanOpts.map((text, idx) => ({ id: `opt_${idx}_${makeId('o').slice(-4)}`, text, voterIds: [] })),
      allowMultiple: Boolean(allowMultiple),
      createdByUserId: userId,
      createdByName: senderName,
      createdAt: new Date().toISOString(),
    };
    const msg = this.opts.store.addMessage(roomId, {
      channelId,
      senderType: 'human',
      senderId: userId,
      senderName,
      content: `Poll: ${cleanQ}`,
      poll,
    });
    this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: msg });
    return msg;
  }

  votePollAsUser(roomId: string, userId: string, messageId: string, optionId: string): ChatMessage {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room || !room.members.includes(userId)) throw new Error('Unauthorized.');
    const updated = this.opts.store.votePoll(roomId, messageId, optionId, userId);
    if (!updated) throw new Error('Poll or option not found.');
    this.broadcastToChannel(roomId, updated.channelId || 'general', {
      type: 'message_updated',
      message: updated,
    });
    return updated;
  }

  createScheduleAsUser(
    roomId: string,
    userId: string,
    channelId: string,
    prompt: string,
    delayMinutes: number,
    intervalMinutes: number,
    modelMention?: string,
  ): ScheduledPrompt {
    if (!this.opts.store.canUserAccessChannel(roomId, channelId, userId)) {
      throw new Error('Forbidden: You are not a member of this channel.');
    }
    const sender = this.opts.store.getUser(userId);
    const sched = this.opts.store.createSchedule(roomId, {
      channelId,
      prompt,
      modelMention,
      createdByUserId: userId,
      createdByName: sender?.name || 'Member',
      delayMinutes,
      intervalMinutes,
    });
    this.broadcastToRoom(roomId, {
      type: 'schedules_updated',
      schedules: this.opts.store.listSchedules(roomId),
    });
    const sysMsg = this.opts.store.addMessage(roomId, {
      channelId,
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `**${sched.createdByName}** scheduled prompt ${sched.modelMention ? `(${sched.modelMention}) ` : ''}"${sched.prompt.slice(0, 90)}"${sched.intervalMinutes > 0 ? ` every ${sched.intervalMinutes}m` : ''}.`,
    });
    this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: sysMsg });
    return sched;
  }

  deleteScheduleAsUser(roomId: string, userId: string, scheduleId: string): boolean {
    const list = this.opts.store.listSchedules(roomId);
    const target = list.find((s) => s.id === scheduleId);
    if (!target) return false;
    if (target.createdByUserId !== userId && !this.opts.store.isRoomAdmin(roomId, userId)) {
      throw new Error('Forbidden: Only the creator or a Group Admin can remove this schedule.');
    }
    const ok = this.opts.store.deleteSchedule(roomId, scheduleId);
    if (ok) {
      this.broadcastToRoom(roomId, {
        type: 'schedules_updated',
        schedules: this.opts.store.listSchedules(roomId),
      });
    }
    return ok;
  }

  notifyHostedFilesChanged(roomId: string, changedPaths: string[] = [], deletedPaths: string[] = []): number {
    const rev = this.opts.store.bumpFilesRevision(roomId);
    this.broadcastToRoom(roomId, {
      type: 'files_changed',
      roomId,
      revision: rev,
      changedPaths,
      deletedPaths,
    });
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    return rev;
  }

  getHostedRoomFilesManifest(roomId: string): ProjectSyncManifest {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    return buildProjectManifest(room.folderPath, roomId, room.filesRevision || 1);
  }

  async getHostSharedLocalModels(): Promise<AiModelDescriptor[]> {
    const secrets = await this.opts.getSecrets();
    const models = await discoverModels(secrets, this.opts.getAiConfig(), undefined, false);
    return models.filter((m) => m.ready && (m.provider === 'local-openai' || m.provider === 'ollama'));
  }

  updateRoomSettingsAsActor(
    roomId: string,
    actorUserId: string,
    patch: { autoApproveLocalAi?: boolean; baseModelId?: string; baseModelAutoReply?: boolean; notes?: string },
  ): RoomSummary {
    if (!this.opts.store.isRoomAdmin(roomId, actorUserId)) {
      throw new Error('Forbidden: Only Group Chat admins can change room AI settings.');
    }
    this.opts.store.updateHostedRoom(roomId, patch);
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    return summary;
  }

  setAutoApproveLocalAiAsActor(roomId: string, actorUserId: string, enabled: boolean): RoomSummary {
    return this.updateRoomSettingsAsActor(roomId, actorUserId, { autoApproveLocalAi: enabled });
  }

  async addAiToHostedRoom(
    roomId: string,
    modelId: string,
    readHistoryAndAct = false,
  ): Promise<RoomSummary> {
    const secrets = await this.opts.getSecrets();
    const models = await discoverModels(secrets, this.opts.getAiConfig(), this.opts.vsCodeLm);
    const picked = models.find((m) => m.id === modelId);
    if (!picked) throw new Error('Model not found.');
    if (!picked.ready) throw new Error(picked.note || 'Configure credentials for this model first.');

    const existingRoom = this.opts.store.getHostedRoom(roomId);
    const alreadyAdded = Boolean(existingRoom?.aiModels.some((m) => m.id === picked.id));

    this.opts.store.addAiModelToRoom(roomId, picked);
    const hostUser = this.opts.store.getOrCreateLocalProfile();
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });

    if (!alreadyAdded) {
      const sysMsg = this.opts.store.addMessage(roomId, {
        senderType: 'system',
        senderId: null,
        senderName: 'System',
        content: `${hostUser.name} added **${picked.label}** (${picked.mention}) to this Group Chat.`,
      });
      this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });
    }

    if (readHistoryAndAct) {
      this.enqueueRoomAi(roomId, picked, hostUser.id, hostUser.name, true);
    }
    return summary;
  }

  removeAiFromHostedRoom(roomId: string, modelId: string): RoomSummary | null {
    this.opts.store.removeAiModelFromRoom(roomId, modelId);
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    return summary;
  }

  /**
   * Host-only approval decision for approvals targeting the Host's machine.
   */
  decideHostApproval(roomId: string, approvalId: string, decision: 'approved' | 'denied'): RoomApproval | null {
    const list = this.opts.store.listApprovals(roomId);
    const target = list.find((a) => a.id === approvalId);
    if (!target || target.status !== 'pending') return null;
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return null;

    // If this approval targets the Host's machine and was requested by a remote peer's AI, execute it locally now!
    let execOutput: string | undefined;
    const hasWaiter = this.pendingApprovals.has(approvalId);
    if (decision === 'approved' && !hasWaiter && target.targetUserId === room.hostUserId && room.folderPath) {
      const res = executeRoomTool(room.folderPath, target.toolName, target.toolArgs);
      execOutput = res.output;
      if (res.diff || target.toolName === 'run_command') {
        const art = this.opts.store.addArtifact(roomId, {
          channelId: target.channelId || 'general',
          kind: res.diff ? 'diff' : 'terminal',
          title: `${target.toolName}${res.filePath ? `: ${res.filePath}` : ''} (${target.targetName})`,
          filePath: res.filePath,
          oldContent: res.oldContent,
          newContent: res.newContent,
          content: res.diff || res.output,
          createdBy: target.modelLabel,
        });
        this.broadcastToChannel(roomId, target.channelId || 'general', {
          type: 'artifact_created',
          artifact: art,
        });
      }
      const sysMsg = this.opts.store.addMessage(roomId, {
        channelId: target.channelId || 'general',
        senderType: 'system',
        senderId: null,
        senderName: 'System',
        content: `**${target.targetName}** approved & executed \`${target.toolName}\`: ${res.output.slice(0, 320)}`,
      });
      this.broadcastToChannel(roomId, target.channelId || 'general', {
        type: 'message_created',
        message: sysMsg,
      });
    }

    const updated = this.opts.store.decideApproval(roomId, approvalId, decision, execOutput);
    if (!updated) return null;
    this.broadcastToChannel(roomId, updated.channelId || 'general', {
      type: 'approval_updated',
      approval: updated,
    });
    const waiter = this.pendingApprovals.get(approvalId);
    if (waiter && waiter.roomId === roomId) {
      this.pendingApprovals.delete(approvalId);
      waiter.resolve({ decision, output: execOutput });
    }
    return updated;
  }

  /**
   * Called when a target remote peer approves/denies and locally executes an approval targeting THEIR machine.
   * Strictly enforced: `verifiedUserId` MUST equal `approval.targetUserId`.
   */
  completePeerApproval(
    roomId: string,
    approvalId: string,
    verifiedUserId: string,
    decision: 'approved' | 'denied',
    result?: {
      ok?: boolean;
      output?: string;
      diff?: string;
      filePath?: string;
      oldContent?: string;
      newContent?: string;
    },
  ): RoomApproval {
    const list = this.opts.store.listApprovals(roomId);
    const existing = list.find((a) => a.id === approvalId);
    if (!existing) throw new Error('Approval not found.');
    if (existing.targetUserId !== verifiedUserId) {
      throw new Error('Forbidden: Only the target user can approve or execute on their own system.');
    }
    if (existing.status !== 'pending') {
      throw new Error('Approval has already been decided.');
    }

    const execOut =
      decision === 'approved'
        ? String(result?.output || 'Executed on peer system.')
        : `${existing.targetName} denied ${existing.toolName}.`;
    const updated = this.opts.store.decideApproval(roomId, approvalId, decision, execOut)!;
    const chId = updated.channelId || 'general';

    if (decision === 'approved' && (result?.diff || updated.toolName === 'run_command')) {
      const art = this.opts.store.addArtifact(roomId, {
        channelId: chId,
        kind: result?.diff ? 'diff' : 'terminal',
        title: `${updated.toolName}${result?.filePath ? `: ${result.filePath}` : ''} (${updated.targetName})`,
        filePath: result?.filePath,
        oldContent: result?.oldContent,
        newContent: result?.newContent,
        content: result?.diff || execOut,
        createdBy: `${updated.modelLabel} on ${updated.targetName}`,
      });
      this.broadcastToChannel(roomId, chId, { type: 'artifact_created', artifact: art });
    }

    const sysMsg = this.opts.store.addMessage(roomId, {
      channelId: chId,
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content:
        decision === 'approved'
          ? `**${updated.targetName}** approved & ran \`${updated.toolName}\` on their machine: ${execOut.slice(0, 320)}`
          : `**${updated.targetName}** denied \`${updated.toolName}\` on their machine.`,
    });
    this.broadcastToChannel(roomId, chId, { type: 'approval_updated', approval: updated });
    this.broadcastToChannel(roomId, chId, { type: 'message_created', message: sysMsg });

    const waiter = this.pendingApprovals.get(approvalId);
    if (waiter && waiter.roomId === roomId) {
      this.pendingApprovals.delete(approvalId);
      waiter.resolve({ decision, output: execOut });
    }
    return updated;
  }

  async postMessageAsUser(
    roomId: string,
    verifiedUserId: string,
    content: string,
    replyToId: string | null = null,
    channelId = 'general',
    clientMsgId?: string,
    attachments: ChatAttachment[] = [],
    preferredModelId?: string,
  ) {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    if (!room.members.includes(verifiedUserId) || room.revokedUserIds.includes(verifiedUserId)) {
      throw new Error('Unauthorized sender for this Group Chat.');
    }
    if (!this.opts.store.canUserAccessChannel(roomId, channelId, verifiedUserId)) {
      throw new Error('Forbidden: You are not a member of this sub-group channel.');
    }
    const cleanText = String(content || '').trim();
    if (!cleanText && attachments.length === 0) {
      throw new Error('Message content cannot be empty.');
    }

    const sender = this.opts.store.getUser(verifiedUserId);
    const senderName = sender?.name || 'Member';

    const msg = this.opts.store.addMessage(roomId, {
      channelId,
      senderType: 'human',
      senderId: verifiedUserId,
      senderName,
      content: cleanText,
      attachments,
      replyToId,
      clientMsgId,
    });

    this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: msg });

    // Support 1-to-many concurrent human mentions (e.g. "@neon @local-coder compare approaches")!
    let matchedModels = this.matchAllMentionedModels(room.aiModels, cleanText);
    if (matchedModels.length === 0 && preferredModelId) {
      let pref = room.aiModels.find((m) => m.id === preferredModelId) || null;
      if (!pref) {
        const hostLocals = await this.getHostSharedLocalModels().catch(() => []);
        const localPick = hostLocals.find((m) => m.id === preferredModelId) || null;
        if (localPick) {
          pref = localPick;
          this.opts.store.addAiModelToRoom(roomId, localPick);
        }
      }
      if (pref) matchedModels = [pref];
    }
    const wantsBaseAiAlias = /(?:^|[\s.,;:!?()[\]{}'"`]|(?<=\.[a-z0-9]{1,5}))@(ai|local-coder|local|coder)(?![a-z0-9_.-]*\.[a-z]{2,})(?![a-z0-9_-])/i.test(cleanText);
    const wantsBaseAutoReply =
      matchedModels.length === 0 &&
      channelId === 'general' &&
      Boolean(room.baseModelAutoReply) &&
      !/(?:^|[\s.,;:!?()[\]{}'"`]|(?<=\.[a-z0-9]{1,5}))@[a-zA-Z0-9._-]+(?![a-z0-9_.-]*\.[a-z]{2,})/.test(cleanText);

    // Match room's Base Model (`#general` base model or `@ai` / `@local-coder` alias)
    if (matchedModels.length === 0 && (wantsBaseAiAlias || wantsBaseAutoReply)) {
      let baseAi: AiModelDescriptor | null = null;
      if (room.baseModelId) {
        baseAi = room.aiModels.find((m) => m.id === room.baseModelId) || null;
      }
      if (!baseAi) {
        const hostLocals = await this.getHostSharedLocalModels().catch(() => []);
        if (hostLocals.length > 0) {
          baseAi = hostLocals[0];
          this.opts.store.addAiModelToRoom(roomId, baseAi);
          if (!room.baseModelId) {
            this.opts.store.updateHostedRoom(roomId, { baseModelId: baseAi.id });
          }
          const summary = this.getHostedRoomSummary(roomId);
          if (summary) this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
        }
      }
      if (baseAi) matchedModels = [baseAi];
    }
    // Per-user billing & shared Host Local AI:
    // - Host's own messages can invoke any Host-configured AI model(s) concurrently.
    // - Remote teammates' messages invoke Host's shared zero-cost Local GPU models concurrently.
    const isHostSender = verifiedUserId === room.hostUserId;
    let triggeredCount = 0;
    for (const mAi of matchedModels.slice(0, 4)) {
      const isSharedLocalGpu = mAi.provider === 'ollama' || mAi.provider === 'local-openai';
      if (isHostSender || isSharedLocalGpu) {
        this.enqueueRoomAi(roomId, mAi, verifiedUserId, senderName, false, channelId, msg.id, 0);
        triggeredCount += 1;
      }
    }
    return { message: msg, aiTriggered: triggeredCount > 0 };
  }

  toggleReactionAsUser(roomId: string, verifiedUserId: string, messageId: string, emoji: string) {
    const updated = this.opts.store.toggleReaction(roomId, messageId, emoji, verifiedUserId);
    if (!updated) throw new Error('Message not found.');
    this.broadcastToRoom(roomId, { type: 'message_updated', message: updated });
    return updated;
  }

  togglePinAsUser(roomId: string, messageId: string) {
    const updated = this.opts.store.togglePin(roomId, messageId);
    if (!updated) throw new Error('Message not found.');
    this.broadcastToRoom(roomId, { type: 'message_updated', message: updated });
    return updated;
  }

  editMessageAsUser(roomId: string, actorUserId: string, messageId: string, content: string) {
    const existing = this.opts.store.listMessages(roomId).find((m) => m.id === messageId);
    if (!existing) throw new Error('Message not found.');
    if (existing.senderType !== 'human' || existing.senderId !== actorUserId) {
      throw new Error('Forbidden: You can only edit your own messages.');
    }
    const clean = String(content || '').trim();
    if (!clean) throw new Error('Edited message cannot be empty.');
    const updated = this.opts.store.editMessage(roomId, messageId, clean);
    if (!updated) throw new Error('Message not found.');
    this.broadcastToChannel(roomId, updated.channelId || 'general', { type: 'message_updated', message: updated });
    return updated;
  }

  deleteMessageAsUser(roomId: string, actorUserId: string, messageId: string) {
    const existing = this.opts.store.listMessages(roomId).find((m) => m.id === messageId);
    if (!existing) throw new Error('Message not found.');
    const isSender = existing.senderType === 'human' && existing.senderId === actorUserId;
    const isAdmin = this.opts.store.isRoomAdmin(roomId, actorUserId);
    if (!isSender && !isAdmin) {
      throw new Error('Forbidden: Only the sender or a Group Admin can delete this message.');
    }
    const removed = this.opts.store.deleteMessage(roomId, messageId);
    if (!removed) throw new Error('Message not found.');
    this.broadcastToChannel(roomId, removed.channelId || 'general', {
      type: 'message_deleted',
      roomId,
      channelId: removed.channelId || 'general',
      messageId,
    });
    return removed;
  }

  cancelStream(roomId: string, streamId: string): boolean {
    const entry = this.activeStreamControllers.get(streamId);
    if (!entry || entry.roomId !== roomId) return false;
    entry.controller.abort();
    this.activeStreamControllers.delete(streamId);
    this.broadcastToChannel(roomId, entry.channelId, {
      type: 'message_stream',
      roomId,
      channelId: entry.channelId,
      streamId,
      senderName: entry.senderName,
      text: '',
      done: true,
    });
    return true;
  }

  cancelApprovalAsActor(roomId: string, actorUserId: string, approvalId: string): RoomApproval | null {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return null;
    const list = this.opts.store.listApprovals(roomId);
    const target = list.find((a) => a.id === approvalId);
    if (!target || target.status !== 'pending') return null;
    const isAdminOrHost =
      actorUserId === room.hostUserId || (room.adminUserIds || []).includes(actorUserId);
    const isInvolved =
      actorUserId === target.targetUserId || actorUserId === target.triggeredByUserId;
    if (!isAdminOrHost && !isInvolved) {
      throw new Error('Only the Host, an Admin, or the requester can cancel this approval.');
    }
    const updated = this.opts.store.decideApproval(roomId, approvalId, 'denied', 'Cancelled / Force-stopped.');
    if (!updated) return null;
    this.broadcastToChannel(roomId, updated.channelId || 'general', {
      type: 'approval_updated',
      approval: updated,
    });
    const waiter = this.pendingApprovals.get(approvalId);
    if (waiter && waiter.roomId === roomId) {
      this.pendingApprovals.delete(approvalId);
      waiter.resolve({ decision: 'denied', output: 'Cancelled / Force-stopped by user.' });
    }
    return updated;
  }

  forceStopRoomProcesses(
    roomId: string,
    actorName = 'User',
  ): { stoppedStreams: number; cancelledApprovals: number } {
    let stoppedStreams = 0;
    for (const [sid, entry] of [...this.activeStreamControllers.entries()]) {
      if (entry.roomId !== roomId) continue;
      try {
        entry.controller.abort();
      } catch {
        // ignore
      }
      this.activeStreamControllers.delete(sid);
      stoppedStreams += 1;
      this.broadcastToChannel(roomId, entry.channelId, {
        type: 'message_stream',
        roomId,
        channelId: entry.channelId,
        streamId: sid,
        senderName: entry.senderName,
        text: '',
        done: true,
      });
    }

    let cancelledApprovals = 0;
    const pendingList = this.opts.store.listApprovals(roomId).filter((a) => a.status === 'pending');
    for (const a of pendingList) {
      const updated = this.opts.store.decideApproval(roomId, a.id, 'denied', `Force-stopped by ${actorName}.`);
      if (updated) {
        cancelledApprovals += 1;
        this.broadcastToChannel(roomId, updated.channelId || 'general', {
          type: 'approval_updated',
          approval: updated,
        });
      }
      const waiter = this.pendingApprovals.get(a.id);
      if (waiter && waiter.roomId === roomId) {
        this.pendingApprovals.delete(a.id);
        waiter.resolve({ decision: 'denied', output: `Force-stopped by ${actorName}.` });
      }
    }

    const activeMap = this.activeAiRuns.get(roomId);
    if (activeMap) {
      stoppedStreams = Math.max(stoppedStreams, activeMap.size);
      activeMap.clear();
    }
    this.setRoomStatus(roomId, 'idle', '');
    this.emit('changed', roomId, { type: 'force_stopped', stoppedStreams, cancelledApprovals });
    return { stoppedStreams, cancelledApprovals };
  }

  /**
   * Matches ALL distinct AI models @mentioned in text (longest mention first, deduplicated).
   * Used for both human 1-to-many requests and single-hop model-to-model delegation!
   */
  public matchAllMentionedModels(
    models: AiModelDescriptor[],
    text: string,
    excludeModelId?: string,
  ): AiModelDescriptor[] {
    if (!models.length || !text) return [];
    const lower = text.toLowerCase();
    const sorted = [...models].sort((a, b) => b.mention.length - a.mention.length);
    const makeMentionRe = (escaped: string) =>
      new RegExp(`(?:^|[\\s.,;:!?()\\[\\]{}'"\`]|(?<=\\.[a-z0-9]{1,5}))${escaped}(?![a-z0-9_.-]*\\.[a-z]{2,})(?![a-z0-9_-])`);
    const found: AiModelDescriptor[] = [];
    const seenIds = new Set<string>();
    const seenMentions = new Set<string>();
    for (const m of sorted) {
      if (excludeModelId && m.id === excludeModelId) continue;
      if (seenIds.has(m.id)) continue;
      const mLow = m.mention.toLowerCase();
      if (seenMentions.has(mLow)) continue;
      const escaped = mLow.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const hit =
        makeMentionRe(escaped).test(lower) ||
        (m.provider === 'orchestrator' && makeMentionRe('@flash').test(lower)) ||
        ((m.provider === 'antigravity' || m.provider === 'agy-cli') && makeMentionRe('@agy').test(lower)) ||
        ((m.provider === 'local-openai' || m.provider === 'ollama') && makeMentionRe('@(?:local|local-coder|coder)').test(lower));
      if (hit) {
        seenIds.add(m.id);
        seenMentions.add(mLow);
        found.push(m);
      }
    }
    return found;
  }

  private matchMentionedModel(models: AiModelDescriptor[], text: string): AiModelDescriptor | null {
    return this.matchAllMentionedModels(models, text)[0] || null;
  }

  private setRoomStatus(roomId: string, state: RoomStatus['state'], detail: string): void {
    const activeMap = this.activeAiRuns.get(roomId);
    const activeRuns = activeMap ? activeMap.size : 0;
    const effectiveDetail =
      activeRuns > 1 && state !== 'idle'
        ? `${activeRuns} AI tasks running concurrently · ${detail}`
        : detail;
    const st: RoomStatus = { state, detail: effectiveDetail, activeRuns };
    this.roomStatuses.set(roomId, st);
    this.broadcastToRoom(roomId, {
      type: 'status',
      roomId,
      state,
      detail: effectiveDetail,
      activeRuns,
    });
  }

  /**
   * TRUE CONCURRENT AI DISPATCH:
   * Every user's AI turn launches immediately in parallel (zero sequential room lock!).
   * Backed by llama-server `--parallel 4` + per-file write mutexes so multiple teammates
   * can collaborate and run AI agents at the exact same time!
   */
  private enqueueRoomAi(
    roomId: string,
    model: AiModelDescriptor,
    triggeredByUserId: string,
    triggeredByName: string,
    catchUpMode: boolean,
    channelId = 'general',
    triggerMessageId?: string,
    delegationDepth = 0,
    delegatedByLabel?: string,
  ): void {
    const runId = `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    if (!this.activeAiRuns.has(roomId)) {
      this.activeAiRuns.set(roomId, new Map());
    }
    this.activeAiRuns.get(roomId)!.set(runId, `${model.label} (${delegatedByLabel ? `via ${delegatedByLabel}` : triggeredByName})`);

    void this.executeAiInRoom(
      roomId,
      model,
      triggeredByUserId,
      triggeredByName,
      catchUpMode,
      channelId,
      runId,
      triggerMessageId,
      delegationDepth,
      delegatedByLabel,
    )
      .catch((err) => {
        const errObj = err as { cause?: { code?: string; message?: string } };
        const errCause = errObj?.cause?.code || errObj?.cause?.message || '';
        const errDetail = (err instanceof Error ? err.message : String(err)) + (errCause && !(err instanceof Error && err.message.includes(errCause)) ? ` (${errCause})` : '');
        const errMsg = this.opts.store.addMessage(roomId, {
          channelId,
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: `**${model.label}** error: ${errDetail}`,
        });
        this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: errMsg });
      })
      .finally(() => {
        const active = this.activeAiRuns.get(roomId);
        if (active) {
          active.delete(runId);
          if (active.size === 0) {
            this.activeAiRuns.delete(roomId);
            this.setRoomStatus(roomId, 'idle', '');
          } else {
            const firstDetail = active.values().next().value || 'AI working...';
            this.setRoomStatus(roomId, 'thinking', firstDetail);
          }
        }
      });
  }

  private resolveTargetUsers(roomId: string, rawTargets: unknown, fallbackUserId: string): string[] {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return [fallbackUserId];
    if (!Array.isArray(rawTargets) || rawTargets.length === 0) return [fallbackUserId];
    const resolved = new Set<string>();
    for (const raw of rawTargets) {
      const token = String(raw || '').trim().toLowerCase().replace(/^@/, '');
      if (!token) continue;
      if (token === 'all' || token === '*') {
        // Never block on disconnected/offline peers — only target Host + currently online teammates
        const onlineSet = new Set(this.getOnlineUserIdsForRoom(roomId));
        resolved.add(room.hostUserId);
        for (const m of room.members) {
          if (onlineSet.has(m)) resolved.add(m);
        }
      } else if (token === 'host') {
        resolved.add(room.hostUserId);
      } else if (token === 'self') {
        resolved.add(fallbackUserId);
      } else {
        for (const uid of room.members) {
          const u = this.opts.store.getUser(uid);
          if (uid.toLowerCase() === token || (u && u.name.toLowerCase() === token)) {
            resolved.add(uid);
          }
        }
      }
    }
    return resolved.size > 0 ? Array.from(resolved) : [fallbackUserId];
  }

  private async executeAiInRoom(
    roomId: string,
    model: AiModelDescriptor,
    triggeredByUserId: string,
    triggeredByName: string,
    catchUpMode: boolean,
    channelId = 'general',
    runId = `run_${Date.now()}`,
    triggerMessageId?: string,
    delegationDepth = 0,
    delegatedByLabel?: string,
  ): Promise<void> {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return;

    const effectiveFolder =
      room.folderPath && fs.existsSync(room.folderPath)
        ? room.folderPath
        : this.opts.getDefaultFolderPath?.() || room.folderPath || '';

    const secrets = await this.opts.getSecrets();
    const allMessages = this.opts.store
      .listMessages(roomId)
      .filter((m) => (m.channelId || 'general') === channelId);
    const hostUser = this.opts.store.getUser(room.hostUserId) || this.opts.store.getOrCreateLocalProfile();
    const toolEvents: Array<{
      tool: string;
      ok: boolean;
      artifactId?: string | null;
      preview?: string;
      targetName?: string;
    }> = [];

    const invokeTool = async (toolName: string, toolArgs: Record<string, unknown>) => {
      if (!this.opts.isWorkspaceTrusted() && !READ_ONLY_TOOLS.has(toolName)) {
        return {
          ok: false,
          output: 'Blocked: VS Code Workspace is currently in Restricted (Untrusted) Mode.',
        };
      }

      this.setRoomStatus(roomId, 'tool_call', `${model.label} → ${toolName}`);

      // Peer Shared PC Folder Tools (bidirectional Host <-> Friend read/write!)
      if (toolName === 'peer_list_files' || toolName === 'peer_read_file' || toolName === 'peer_write_file') {
        const rawPeer = String(toolArgs.peer_name || '').trim().toLowerCase().replace(/^@/, '');
        const shares = this.getRoomPeerShares(roomId);
        const matchedShare = shares.find(
          (s) =>
            !s.isHost &&
            (s.userId.toLowerCase() === rawPeer || s.userName.toLowerCase() === rawPeer || s.userName.toLowerCase().includes(rawPeer)),
        );
        if (!matchedShare) {
          const available = shares.filter((s) => !s.isHost).map((s) => `${s.userName} (${s.folderName})`).join(', ') || 'none online';
          const out = `No online peer shared folder matching "${rawPeer}". Available: ${available}`;
          toolEvents.push({ tool: toolName, ok: false, preview: out });
          return { ok: false, output: out };
        }
        try {
          if (toolName === 'peer_list_files') {
            const mf = await this.requestPeerFs<ProjectSyncManifest>(roomId, matchedShare.userId, 'list', {});
            const files = (mf?.files || []).filter((f) => f.type === 'file').map((f) => f.path);
            const out = files.join('\n') || '(empty peer folder)';
            toolEvents.push({ tool: toolName, ok: true, preview: `${matchedShare.userName}: ${files.length} files`, targetName: matchedShare.userName });
            return { ok: true, output: out };
          }
          if (toolName === 'peer_read_file') {
            const f = await this.requestPeerFs<SyncFilePayload>(roomId, matchedShare.userId, 'read', {
              path: String(toolArgs.path || ''),
            });
            const out = f.encoding === 'base64' ? '(binary file)' : f.content;
            toolEvents.push({ tool: toolName, ok: true, preview: `${matchedShare.userName}/${f.path}`, targetName: matchedShare.userName });
            return { ok: true, output: out };
          }
          const rel = String(toolArgs.path || '');
          await this.requestPeerFs(roomId, matchedShare.userId, 'write', {
            path: rel,
            content: String(toolArgs.content || ''),
            encoding: 'utf8',
          });
          const out = `Wrote ${rel} directly to ${matchedShare.userName}'s shared folder (${matchedShare.folderName}).`;
          toolEvents.push({ tool: toolName, ok: true, preview: out, targetName: matchedShare.userName });
          return { ok: true, output: out };
        } catch (err) {
          const out = err instanceof Error ? err.message : String(err);
          toolEvents.push({ tool: toolName, ok: false, preview: out.slice(0, 140), targetName: matchedShare.userName });
          return { ok: false, output: out };
        }
      }

      // Cross-machine & One-to-Many target resolution for mutating tools!
      const targetIds = READ_ONLY_TOOLS.has(toolName)
        ? [hostUser.id]
        : this.resolveTargetUsers(roomId, toolArgs.target_users, hostUser.id);

      const resultsSummary: string[] = [];
      let anyOk = false;

      for (const targetUid of targetIds) {
        const targetUser = this.opts.store.getUser(targetUid) || hostUser;
        const isHostTarget = targetUid === hostUser.id;
        const isRemoteTrigger = triggeredByUserId !== targetUid;
        const isLocalGpuModel = model.provider === 'local-openai' || model.provider === 'ollama';
        const grantLocalFullPerms =
          isLocalGpuModel &&
          isHostTarget &&
          room.autoApproveLocalAi !== false &&
          Boolean(this.opts.getLocalAiFullPerms?.());
        const mustApprove =
          !READ_ONLY_TOOLS.has(toolName) &&
          !grantLocalFullPerms &&
          (!isHostTarget || isRemoteTrigger || this.opts.getRequireSelfApproval());

        if (mustApprove) {
          const previewDiff =
            isHostTarget && effectiveFolder
              ? buildToolPreview(effectiveFolder, toolName, toolArgs)
              : `${toolName} on ${targetUser.name}'s machine:\n${JSON.stringify(toolArgs, null, 2)}`;
          const approval = this.opts.store.createApproval(roomId, {
            channelId,
            targetUserId: targetUid,
            targetName: targetUser.name,
            triggeredByUserId,
            triggeredByName,
            modelLabel: model.label,
            toolName,
            toolArgs,
            previewDiff,
          });
          this.setRoomStatus(
            roomId,
            'waiting_approval',
            `Waiting for ${targetUser.name} to approve ${toolName}`,
          );
          this.broadcastToChannel(roomId, channelId, { type: 'approval_created', approval });
          if (isHostTarget) {
            this.opts.onApprovalRequested?.(approval, room.name);
          }

          const outcome = await new Promise<{ decision: 'approved' | 'denied'; output?: string }>((resolve) => {
            const timer = setTimeout(() => {
              this.pendingApprovals.delete(approval.id);
              resolve({ decision: 'denied' });
            }, 5 * 60_000);
            this.pendingApprovals.set(approval.id, {
              roomId,
              resolve: (val) => {
                clearTimeout(timer);
                resolve(val);
              },
            });
          });

          if (outcome.decision !== 'approved') {
            const deniedMsg = `${targetUser.name} denied ${toolName}.`;
            toolEvents.push({ tool: toolName, ok: false, preview: deniedMsg, targetName: targetUser.name });
            resultsSummary.push(deniedMsg);
            continue;
          }

          // If target was a remote peer, they already executed locally on their own machine!
          if (!isHostTarget) {
            anyOk = true;
            const peerOut = outcome.output || `Executed on ${targetUser.name}'s machine.`;
            toolEvents.push({ tool: toolName, ok: true, preview: peerOut.slice(0, 180), targetName: targetUser.name });
            resultsSummary.push(`[${targetUser.name}] ${peerOut}`);
            continue;
          }
        }

        // Execute locally on Host's bound folder (serialized per-file via fine-grained mutex!)
        const lockKey = `${roomId}:${String(toolArgs.path || toolArgs.to || toolName)}`;
        const res = await this.withFileLock(lockKey, () =>
          executeRoomTool(effectiveFolder, toolName, toolArgs),
        );
        if (res.ok) anyOk = true;
        if (res.ok && !READ_ONLY_TOOLS.has(toolName)) {
          const isDel = toolName === 'delete_file';
          this.notifyHostedFilesChanged(
            roomId,
            !isDel && res.filePath ? [res.filePath] : [],
            isDel && res.filePath ? [res.filePath] : [],
          );
          if (res.filePath) {
            this.opts.store.recordFileFact(`${roomId}:${channelId}`, {
              path: res.filePath,
              action: isDel ? 'deleted' : toolName === 'write_file' ? 'created' : 'edited',
              by: model.label,
            });
          }
        }
        let artifactId: string | null = null;
        if (res.diff || toolName === 'run_command') {
          const art = this.opts.store.addArtifact(roomId, {
            channelId,
            kind: res.diff ? 'diff' : 'terminal',
            title: `${toolName}${res.filePath ? `: ${res.filePath}` : ''}`,
            filePath: res.filePath,
            oldContent: res.oldContent,
            newContent: res.newContent,
            content: res.diff || res.output,
            createdBy: model.label,
          });
          artifactId = art.id;
          this.broadcastToChannel(roomId, channelId, { type: 'artifact_created', artifact: art });
        }
        toolEvents.push({
          tool: toolName,
          ok: res.ok,
          artifactId,
          preview: res.output.slice(0, 180),
          targetName: hostUser.name,
        });
        resultsSummary.push(targetIds.length > 1 ? `[${hostUser.name}] ${res.output}` : res.output);
      }

      return { ok: anyOk, output: resultsSummary.join('\n') || 'Done.' };
    };

    const streamId = `stream_${runId}`;
    const controller = new AbortController();
    this.activeStreamControllers.set(streamId, {
      roomId,
      channelId,
      senderName: model.label,
      controller,
    });
    let lastStreamEmit = 0;
    const isLocalGpuModel = model.provider === 'local-openai' || model.provider === 'ollama';
    const allowAutoTools =
      (isLocalGpuModel && room.autoApproveLocalAi !== false && Boolean(this.opts.getLocalAiFullPerms?.())) ||
      !this.opts.getRequireSelfApproval();
    const scopeKey = `${roomId}:${channelId}`;
    const channelMemory = this.opts.store.refreshChannelMemoryFromMessages(scopeKey, allMessages);
    const resumeConversationId = this.opts.store.getAgyConversationId(scopeKey, model.id);
    const isCliDiskAgent = model.provider === 'agy-cli' || model.provider === 'antigravity';
    const beforeManifest =
      isCliDiskAgent && effectiveFolder
        ? buildProjectManifest(effectiveFolder, roomId, room.filesRevision || 1)
        : null;
    const preCheckpointState =
      effectiveFolder && fs.existsSync(effectiveFolder) ? capturePreState(effectiveFolder) : null;

    const otherMentions = room.aiModels
      .filter((m) => m.id !== model.id)
      .map((m) => `${m.mention} (${m.label})`);
    const delegationDirective =
      delegationDepth === 0 && otherMentions.length > 0
        ? `Multi-Agent Delegation: You may delegate parallel sub-tasks to other AI models in this room (${otherMentions.join(', ')}) by @mentioning them in your reply (1-to-many, single hop — only delegate when explicitly helpful or requested).`
        : delegationDepth >= 1
          ? `Delegated Task: You were assigned this sub-task by **${delegatedByLabel || 'another AI model'}**. Complete it directly — do NOT @mention or delegate to other AI models.`
          : '';
    const effectiveNotes = [room.notes, delegationDirective].filter(Boolean).join('\n\n');

    let aiRes;
    try {
      aiRes = await runRoomAi({
        model,
        roomName: room.name,
        folderPath: effectiveFolder,
        branchName: room.branchName,
        notes: effectiveNotes,
        messages: allMessages,
        secrets,
        cfg: this.opts.getAiConfig(),
        catchUpMode,
        triggerMessageId,
        sessionScope: scopeKey,
        channelMemory,
        resumeConversationId,
        allowAutoTools,
        signal: controller.signal,
        invokeTool,
        onStatus: (st, detail) => this.setRoomStatus(roomId, st, detail),
        onStreamDelta: (_delta, fullText) => {
          const now = Date.now();
          if (now - lastStreamEmit >= 75) {
            lastStreamEmit = now;
            this.broadcastToChannel(roomId, channelId, {
              type: 'message_stream',
              roomId,
              channelId,
              streamId,
              senderName: model.label,
              text: fullText,
              done: false,
            });
          }
        },
        vsCodeLm: this.opts.vsCodeLm,
      });
    } catch (err) {
      this.broadcastToChannel(roomId, channelId, {
        type: 'message_stream',
        roomId,
        channelId,
        streamId,
        senderName: model.label,
        text: '',
        done: true,
      });
      if (controller.signal.aborted || (err instanceof Error && /abort/i.test(err.name))) {
        const stopMsg = this.opts.store.addMessage(roomId, {
          channelId,
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: `Stopped **${model.label}** response.`,
        });
        this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: stopMsg });
        return;
      }
      throw err;
    } finally {
      this.activeStreamControllers.delete(streamId);
    }
    this.broadcastToChannel(roomId, channelId, {
      type: 'message_stream',
      roomId,
      channelId,
      streamId,
      senderName: model.label,
      text: aiRes.content,
      done: true,
    });
    if (aiRes.conversationId) {
      this.opts.store.setAgyConversationId(scopeKey, model.id, aiRes.conversationId);
    }
    if (Array.isArray(aiRes.toolEvents) && aiRes.toolEvents.length > 0) {
      for (const ev of aiRes.toolEvents) {
        toolEvents.push(ev);
      }
    }
    // Diff disk changes made directly by agy-cli / antigravity and sync ALL creates/edits/deletes to every teammate!
    if (isCliDiskAgent && room.folderPath) {
      const afterManifest = buildProjectManifest(room.folderPath, roomId, room.filesRevision || 1);
      const diff = diffProjectManifests(beforeManifest, afterManifest);
      const changed = [...diff.added, ...diff.modified];
      for (const p of diff.added) {
        this.opts.store.recordFileFact(scopeKey, { path: p, action: 'created', by: model.label });
        toolEvents.push({ tool: 'write_file', ok: true, preview: `Created ${p} (synced to team)`, targetName: hostUser.name });
      }
      for (const p of diff.modified) {
        this.opts.store.recordFileFact(scopeKey, { path: p, action: 'edited', by: model.label });
        toolEvents.push({ tool: 'patch_file', ok: true, preview: `Edited ${p} (synced to team)`, targetName: hostUser.name });
      }
      for (const p of diff.deleted) {
        this.opts.store.recordFileFact(scopeKey, { path: p, action: 'deleted', by: model.label });
        toolEvents.push({ tool: 'delete_file', ok: true, preview: `Deleted ${p} (synced to team)`, targetName: hostUser.name });
      }
      if (changed.length > 0 || diff.deleted.length > 0) {
        this.notifyHostedFilesChanged(roomId, changed, diff.deleted);
      }
    }

    if (aiRes.usage && aiRes.usage.totalTokens > 0) {
      this.opts.store.recordTokenUsage({
        ...aiRes.usage,
        billedToUserId: hostUser.id,
        billedToUserName: hostUser.name,
        roomKey: `local:${roomId}`,
      });
    }

    const checkpoint =
      preCheckpointState && effectiveFolder && fs.existsSync(effectiveFolder)
        ? finalizeCheckpoint({
            folderPath: effectiveFolder,
            roomKey: `local:${roomId}`,
            label: `${model.label} edit`,
            createdBy: model.label,
            beforeMap: preCheckpointState,
          })
        : null;

    const aiMsg = this.opts.store.addMessage(roomId, {
      channelId,
      senderType: 'ai',
      senderId: model.id,
      senderName: model.label,
      modelId: model.id,
      delegatedByModel: delegatedByLabel || null,
      billedToUserId: hostUser.id,
      billedToUserName: hostUser.name,
      tokenUsage: aiRes.usage || null,
      content: aiRes.content,
      replyToId: triggerMessageId || null,
      thoughts: aiRes.thoughts,
      toolEvents,
      checkpoint,
    });
    this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: aiMsg });

    // Controlled 1-to-Many Model-to-Model @mention Delegation (STRICT depth cap = 1 — NEVER chains twice!)
    if (delegationDepth === 0 && aiRes.content && /@[a-zA-Z0-9._-]+/.test(aiRes.content)) {
      const freshRoom = this.opts.store.getHostedRoom(roomId) || room;
      const candidatePool: AiModelDescriptor[] = [...freshRoom.aiModels];
      let delegates = this.matchAllMentionedModels(candidatePool, aiRes.content, model.id);
      // Only probe discoverModels if the reply mentions an @handle not already matched in the room
      const rawMentions = aiRes.content.match(/(?:^|[\s.,;:!?()[\]{}'"`])@[a-zA-Z0-9._-]+/g) || [];
      if (rawMentions.length > delegates.length) {
        const discovered = await discoverModels(secrets, this.opts.getAiConfig(), this.opts.vsCodeLm, false).catch(() => []);
        const seenPool = new Set(candidatePool.map((m) => m.id));
        for (const dm of discovered) {
          if (dm.ready && !seenPool.has(dm.id)) {
            seenPool.add(dm.id);
            candidatePool.push(dm);
          }
        }
        delegates = this.matchAllMentionedModels(candidatePool, aiRes.content, model.id);
      }
      delegates = delegates.slice(0, 4);
      const isHostOrig = triggeredByUserId === freshRoom.hostUserId;
      for (const delModel of delegates) {
        const isLocalShared = delModel.provider === 'ollama' || delModel.provider === 'local-openai';
        if (!isHostOrig && !isLocalShared) continue;
        if (!freshRoom.aiModels.some((m) => m.id === delModel.id)) {
          this.opts.store.addAiModelToRoom(roomId, delModel);
        }
        this.enqueueRoomAi(
          roomId,
          delModel,
          triggeredByUserId,
          triggeredByName,
          false,
          channelId,
          aiMsg.id,
          1, // Hard depth=1 cap: delegated models can NEVER delegate further!
          model.label,
        );
      }
    }
  }

  // --- Hardened HTTP Router (For Remote Teammates Joining This Host) ---

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method || 'GET';
    const ip = String(req.socket.remoteAddress || 'unknown');

    if (method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    const u = new URL(req.url || '/', 'http://127.0.0.1');
    const pathname = u.pathname;

    if (method === 'GET' && pathname === '/api/health') {
      sendJson(res, 200, { ok: true, service: 'workspace-gc-vscode' });
      return;
    }

    // Room-scoped API: /api/rooms/:roomId/...
    const match = pathname.match(/^\/api\/rooms\/([^/]+)(?:\/(.*))?$/);
    if (!match) {
      sendJson(res, 404, { detail: 'Not found.' });
      return;
    }

    const roomId = decodeURIComponent(match[1]);
    const sub = match[2] || '';

    // 1. Join Endpoint (Validates 256-bit roomSecret in constant time, issues HMAC memberToken)
    if (method === 'POST' && sub === 'join') {
      if (!this.joinLimiter.allow(ip)) {
        sendJson(res, 429, { detail: 'Too many join attempts. Wait 1 minute.' });
        return;
      }
      let room = this.opts.store.getHostedRoom(roomId);
      if (!room) {
        // Automatic Co-Host Failover: if this member previously joined `roomId`, materialize a Co-Host replica room hydrated from their persisted snapshot & secret!
        room = this.opts.store.ensureCoHostReplicaRoom(roomId);
      }
      const body = await readBodyLimited(req);
      const providedSecret = String(body.roomSecret || '');

      if (!room || !constantTimeEqual(room.roomSecret, providedSecret)) {
        sendJson(res, 403, { detail: 'Invalid or revoked Group Chat invite token.' });
        return;
      }

      const existingIdInput = typeof body.existingUserId === 'string' ? body.existingUserId : undefined;
      const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : undefined;
      const email = typeof body.email === 'string' ? body.email.trim() : undefined;
      const rawName = String(body.name || 'Teammate').trim() || 'Teammate';

      if (existingIdInput && room.revokedUserIds.includes(existingIdInput)) {
        sendJson(res, 403, { detail: 'Access to this Group Chat has been revoked by the host.' });
        return;
      }

      // Deduplicate returning/reconnecting users by userId, deviceId, email, or offline display name!
      const matched = this.opts.store.findMatchingRoomMember(roomId, {
        existingUserId: existingIdInput,
        deviceId,
        email,
        name: rawName,
        onlineUserIds: this.getOnlineUserIdsForRoom(roomId),
      });

      if (matched && room.revokedUserIds.includes(matched.id)) {
        sendJson(res, 403, { detail: 'Access to this Group Chat has been revoked by the host.' });
        return;
      }

      const resolvedId = matched ? matched.id : existingIdInput;
      const existingUser = resolvedId ? this.opts.store.getUser(resolvedId) : null;
      const nameLocked = resolvedId ? this.opts.store.isMemberNameLocked(roomId, resolvedId) : false;
      const effectiveName = nameLocked && existingUser ? existingUser.name : rawName;

      const peer = this.opts.store.upsertPeerUser({
        id: resolvedId,
        deviceId,
        name: effectiveName,
        email,
        avatarUrl: typeof body.avatarUrl === 'string' ? body.avatarUrl : undefined,
        avatarDataUrl: typeof body.avatarDataUrl === 'string' ? body.avatarDataUrl : undefined,
        authProvider: body.authProvider === 'google' || body.authProvider === 'github' ? body.authProvider : 'local',
      });

      this.opts.store.addMemberToHostedRoom(roomId, peer.id);
      // Lock display name upon first join (WhatsApp-style: only Admins can approve name changes afterward!)
      this.opts.store.lockMemberName(roomId, peer.id);
      const memberToken = signMemberToken(this.opts.store.getMasterSecret(), {
        roomId: room.id,
        userId: peer.id,
        secretVersion: room.secretVersion,
        issuedAt: Date.now(),
      });

      const summary = this.getHostedRoomSummary(roomId)!;
      this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });

      sendJson(res, 200, {
        memberToken,
        user: peer,
        bundle: this.getHostedRoomBundle(roomId, peer.id),
      });
      return;
    }

    // 2. Every other endpoint strictly requires valid room-scoped HMAC memberToken!
    const claims = this.verifyRequestForRoom(req, roomId);
    if (!claims) {
      sendJson(res, 403, { detail: 'Forbidden: missing, expired, or cross-room token.' });
      return;
    }
    // Rate-limit per authenticated userId (NOT proxy IP) so multiple teammates behind a tunnel NEVER block each other!
    if (!this.apiLimiter.allow(`${claims.roomId}:${claims.userId}`)) {
      sendJson(res, 429, { detail: 'Rate limit exceeded. Try again shortly.' });
      return;
    }

    if (method === 'GET' && sub === '') {
      const bundle = this.getHostedRoomBundle(roomId, claims.userId);
      if (!bundle) {
        sendJson(res, 404, { detail: 'Room not found.' });
        return;
      }
      sendJson(res, 200, bundle);
      return;
    }

    if (method === 'POST' && sub === 'channels') {
      const body = await readBodyLimited(req);
      const name = String(body.name || '').trim();
      const description = typeof body.description === 'string' ? body.description : undefined;
      const memberIds = Array.isArray(body.memberIds) ? body.memberIds.map(String) : [];
      const channel = this.createSubgroupChannel(roomId, claims.userId, name, memberIds, description);
      sendJson(res, 200, { channel, room: this.getHostedRoomSummary(roomId, claims.userId) });
      return;
    }

    const chLeaveMatch = sub.match(/^channels\/([^/]+)\/leave$/);
    if (method === 'POST' && chLeaveMatch) {
      const chId = decodeURIComponent(chLeaveMatch[1]);
      try {
        this.leaveSubgroupChannelAsUser(roomId, claims.userId, chId);
        sendJson(res, 200, { left: true, room: this.getHostedRoomSummary(roomId, claims.userId) });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Failed to leave sub-group.' });
      }
      return;
    }

    const chSingleMatch = sub.match(/^channels\/([^/]+)$/);
    if (method === 'DELETE' && chSingleMatch) {
      const chId = decodeURIComponent(chSingleMatch[1]);
      try {
        this.deleteSubgroupChannelAsActor(roomId, claims.userId, chId);
        sendJson(res, 200, { deleted: true, room: this.getHostedRoomSummary(roomId, claims.userId) });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'PATCH' && chSingleMatch) {
      const chId = decodeURIComponent(chSingleMatch[1]);
      const body = await readBodyLimited(req);
      try {
        const channel = this.updateSubgroupChannelAsActor(roomId, claims.userId, chId, {
          name: typeof body.name === 'string' ? body.name : undefined,
          description: typeof body.description === 'string' ? body.description : undefined,
          memberIds: Array.isArray(body.memberIds) ? body.memberIds.map(String) : undefined,
        });
        sendJson(res, 200, { channel, room: this.getHostedRoomSummary(roomId, claims.userId) });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'messages') {
      const body = await readBodyLimited(req);
      const channelId = typeof body.channelId === 'string' ? body.channelId : 'general';
      if (!this.opts.store.canUserAccessChannel(roomId, channelId, claims.userId)) {
        sendJson(res, 403, { detail: 'Forbidden: not a member of this sub-group.' });
        return;
      }
      // Sender ID is STRICTLY taken from verified HMAC claims.userId — never from body!
      const out = await this.postMessageAsUser(
        roomId,
        claims.userId,
        String(body.content || ''),
        typeof body.replyToId === 'string' ? body.replyToId : null,
        channelId,
        typeof body.clientMsgId === 'string' ? body.clientMsgId : undefined,
        sanitizeAttachments(body.attachments),
        typeof body.preferredModelId === 'string' ? body.preferredModelId : undefined,
      );
      sendJson(res, 200, out);
      return;
    }

    // Per-user AI reply posted by the prompting user's own local VS Code (using THEIR own tokens!)
    if (method === 'POST' && sub === 'ai-reply') {
      const body = await readBodyLimited(req);
      const channelId = typeof body.channelId === 'string' ? body.channelId : 'general';
      if (!this.opts.store.canUserAccessChannel(roomId, channelId, claims.userId)) {
        sendJson(res, 403, { detail: 'Forbidden: not a member of this sub-group.' });
        return;
      }
      const user = this.opts.store.getUser(claims.userId);
      const isError = Boolean(body.isError);
      const rawReply = typeof body.replyToId === 'string' ? body.replyToId : null;
      const resolvedReplyId = rawReply
        ? (this.opts.store
            .listMessages(roomId)
            .find((m) => m.id === rawReply || (m.clientMsgId && m.clientMsgId === rawReply))?.id ?? rawReply)
        : null;
      const aiMsg = this.opts.store.addMessage(roomId, {
        channelId,
        senderType: isError ? 'system' : 'ai',
        senderId: isError ? null : String(body.modelId || 'peer-ai'),
        senderName: isError ? 'System' : String(body.modelLabel || 'AI Assistant'),
        modelId: isError ? null : String(body.modelId || 'peer-ai'),
        billedToUserId: claims.userId,
        billedToUserName: user?.name || 'Member',
        replyToId: resolvedReplyId,
        tokenUsage:
          body.tokenUsage && typeof body.tokenUsage === 'object'
            ? (body.tokenUsage as { promptTokens: number; completionTokens: number; totalTokens: number; model: string })
            : null,
        content: String(body.content || ''),
        thoughts: String(body.thoughts || ''),
        toolEvents: Array.isArray(body.toolEvents) ? (body.toolEvents as []) : [],
        checkpoint:
          body.checkpoint && typeof body.checkpoint === 'object'
            ? (body.checkpoint as RoomCheckpointSummary)
            : null,
        clientMsgId: typeof body.clientMsgId === 'string' ? body.clientMsgId : undefined,
      });
      this.broadcastToChannel(roomId, channelId, { type: 'message_created', message: aiMsg });
      sendJson(res, 200, { message: aiMsg });
      return;
    }

    if (method === 'POST' && sub === 'terminal-run') {
      const body = await readBodyLimited(req);
      const channelId = typeof body.channelId === 'string' ? body.channelId : 'general';
      if (!this.opts.store.canUserAccessChannel(roomId, channelId, claims.userId)) {
        sendJson(res, 403, { detail: 'Forbidden: not a member of this sub-group.' });
        return;
      }
      const rawCard =
        body.terminalRun && typeof body.terminalRun === 'object'
          ? (body.terminalRun as TerminalRunCard)
          : null;
      if (!rawCard || !rawCard.command) {
        sendJson(res, 400, { detail: 'terminalRun payload with command is required.' });
        return;
      }
      const termMsg = this.postTerminalRunAsUser(
        roomId,
        claims.userId,
        channelId,
        rawCard,
        typeof body.clientMsgId === 'string' ? body.clientMsgId : undefined,
      );
      sendJson(res, 200, { message: termMsg });
      return;
    }

    // Co-Host failover catch-up sync: merges non-Host member & AI messages collected while Primary Host was offline
    if (method === 'POST' && sub === 'cohost-catchup') {
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room) {
        sendJson(res, 404, { detail: 'Room not found.' });
        return;
      }
      const body = await readBodyLimited(req);
      const incoming = Array.isArray(body.messages) ? (body.messages as ChatMessage[]).slice(-150) : [];
      const merged: ChatMessage[] = [];
      const existingCountBefore = this.opts.store.listMessages(roomId).length;
      for (const raw of incoming) {
        if (!raw || typeof raw !== 'object') continue;
        const chId = typeof raw.channelId === 'string' ? raw.channelId : 'general';
        const dedupId = String(raw.clientMsgId || raw.id || '').trim();
        if (!dedupId) continue;
        const senderType: ChatMessage['senderType'] =
          raw.senderType === 'ai' ? 'ai' : raw.senderType === 'system' ? 'system' : 'human';
        // Strict anti-spoofing: NEVER allow catchup to forge messages as the Primary Host!
        if (senderType === 'human') {
          const sid = String(raw.senderId || '').trim();
          if (!sid || sid === room.hostUserId) continue;
          if (!room.members.includes(sid) || room.revokedUserIds.includes(sid)) continue;
          if (!this.opts.store.canUserAccessChannel(roomId, chId, sid)) continue;
          const memberUser = this.opts.store.getUser(sid);
          const beforeLen = this.opts.store.listMessages(roomId).length;
          const msg = this.opts.store.addMessage(roomId, {
            channelId: chId,
            senderType: 'human',
            senderId: sid,
            senderName: memberUser?.name || String(raw.senderName || 'Member'),
            content: String(raw.content || ''),
            attachments: sanitizeAttachments(raw.attachments),
            terminalRun: raw.terminalRun || null,
            replyToId: typeof raw.replyToId === 'string' ? raw.replyToId : null,
            clientMsgId: dedupId,
            createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
          });
          if (this.opts.store.listMessages(roomId).length > beforeLen) {
            merged.push(msg);
            this.broadcastToChannel(roomId, chId, { type: 'message_created', message: msg });
          }
        } else if (senderType === 'ai') {
          if (!this.opts.store.canUserAccessChannel(roomId, chId, claims.userId)) continue;
          const beforeLen = this.opts.store.listMessages(roomId).length;
          const msg = this.opts.store.addMessage(roomId, {
            channelId: chId,
            senderType: 'ai',
            senderId: String(raw.senderId || raw.modelId || 'peer-ai'),
            senderName: String(raw.senderName || 'AI Assistant'),
            modelId: raw.modelId ? String(raw.modelId) : 'peer-ai',
            billedToUserId: raw.billedToUserId ? String(raw.billedToUserId) : claims.userId,
            billedToUserName: raw.billedToUserName ? String(raw.billedToUserName) : undefined,
            tokenUsage: raw.tokenUsage || null,
            content: String(raw.content || ''),
            thoughts: typeof raw.thoughts === 'string' ? raw.thoughts : '',
            toolEvents: Array.isArray(raw.toolEvents) ? raw.toolEvents : [],
            checkpoint: raw.checkpoint || null,
            replyToId: typeof raw.replyToId === 'string' ? raw.replyToId : null,
            clientMsgId: dedupId,
            createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : undefined,
          });
          if (this.opts.store.listMessages(roomId).length > beforeLen) {
            merged.push(msg);
            this.broadcastToChannel(roomId, chId, { type: 'message_created', message: msg });
          }
        }
      }
      sendJson(res, 200, {
        ok: true,
        mergedCount: merged.length,
        totalCount: this.opts.store.listMessages(roomId).length,
        hadUpdates: this.opts.store.listMessages(roomId).length > existingCountBefore,
      });
      return;
    }

    // Request cross-machine execution approval (one-to-one or one-to-many)
    if (method === 'POST' && sub === 'approvals/request') {
      const body = await readBodyLimited(req);
      const channelId = typeof body.channelId === 'string' ? body.channelId : 'general';
      if (!this.opts.store.canUserAccessChannel(roomId, channelId, claims.userId)) {
        sendJson(res, 403, { detail: 'Forbidden: not a member of this sub-group.' });
        return;
      }
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room) {
        sendJson(res, 404, { detail: 'Room not found.' });
        return;
      }
      const requester = this.opts.store.getUser(claims.userId);
      const targetIds = this.resolveTargetUsers(roomId, body.targetUsers, room.hostUserId);
      const toolName = String(body.toolName || '');
      const toolArgs = (body.toolArgs && typeof body.toolArgs === 'object' ? body.toolArgs : {}) as Record<string, unknown>;
      const modelLabel = String(body.modelLabel || 'AI Assistant');
      const created: RoomApproval[] = [];
      for (const tid of targetIds) {
        const targetUser = this.opts.store.getUser(tid);
        if (!targetUser) continue;
        const previewDiff =
          tid === room.hostUserId && room.folderPath
            ? buildToolPreview(room.folderPath, toolName, toolArgs)
            : `${toolName} on ${targetUser.name}'s machine:\n${JSON.stringify(toolArgs, null, 2)}`;
        const appr = this.opts.store.createApproval(roomId, {
          channelId,
          targetUserId: tid,
          targetName: targetUser.name,
          triggeredByUserId: claims.userId,
          triggeredByName: requester?.name || 'Member',
          modelLabel,
          toolName,
          toolArgs,
          previewDiff,
        });
        created.push(appr);
        this.broadcastToChannel(roomId, channelId, { type: 'approval_created', approval: appr });
        if (tid === room.hostUserId) {
          this.opts.onApprovalRequested?.(appr, room.name);
        }
      }
      sendJson(res, 200, { approvals: created });
      return;
    }

    // Target peer completes (approves + locally executes OR denies) an approval targeting THEIR OWN machine
    const completeMatch = sub.match(/^approvals\/([^/]+)\/complete$/);
    if (method === 'POST' && completeMatch) {
      const approvalId = decodeURIComponent(completeMatch[1]);
      const body = await readBodyLimited(req);
      const decision = body.decision === 'approved' ? 'approved' : 'denied';
      try {
        const updated = this.completePeerApproval(
          roomId,
          approvalId,
          claims.userId,
          decision,
          body.result && typeof body.result === 'object'
            ? (body.result as {
                ok?: boolean;
                output?: string;
                diff?: string;
                filePath?: string;
                oldContent?: string;
                newContent?: string;
              })
            : undefined,
        );
        sendJson(res, 200, { approval: updated });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub.startsWith('messages/') && sub.endsWith('/react')) {
      const msgId = decodeURIComponent(sub.slice('messages/'.length, -'/react'.length));
      const body = await readBodyLimited(req);
      const updated = this.toggleReactionAsUser(
        roomId,
        claims.userId,
        msgId,
        String(body.emoji || ''),
      );
      sendJson(res, 200, updated);
      return;
    }

    if (method === 'POST' && sub.startsWith('messages/') && sub.endsWith('/pin')) {
      const msgId = decodeURIComponent(sub.slice('messages/'.length, -'/pin'.length));
      const updated = this.togglePinAsUser(roomId, msgId);
      sendJson(res, 200, updated);
      return;
    }

    if (method === 'PATCH' && sub.startsWith('messages/') && !sub.slice('messages/'.length).includes('/')) {
      const msgId = decodeURIComponent(sub.slice('messages/'.length));
      const body = await readBodyLimited(req);
      try {
        const updated = this.editMessageAsUser(roomId, claims.userId, msgId, String(body.content || ''));
        sendJson(res, 200, updated);
      } catch (err) {
        const m = err instanceof Error ? err.message : 'Forbidden.';
        sendJson(res, /not found/i.test(m) ? 404 : /empty/i.test(m) ? 400 : 403, { detail: m });
      }
      return;
    }

    if (method === 'DELETE' && sub.startsWith('messages/') && !sub.slice('messages/'.length).includes('/')) {
      const msgId = decodeURIComponent(sub.slice('messages/'.length));
      try {
        const removed = this.deleteMessageAsUser(roomId, claims.userId, msgId);
        sendJson(res, 200, { deleted: true, messageId: removed.id });
      } catch (err) {
        const m = err instanceof Error ? err.message : 'Forbidden.';
        sendJson(res, /not found/i.test(m) ? 404 : 403, { detail: m });
      }
      return;
    }

    if (method === 'POST' && sub.startsWith('streams/') && sub.endsWith('/cancel')) {
      const streamId = decodeURIComponent(sub.slice('streams/'.length, -'/cancel'.length));
      const cancelled = this.cancelStream(roomId, streamId);
      sendJson(res, 200, { cancelled });
      return;
    }

    if (method === 'POST' && sub === 'force-stop') {
      const actor = this.opts.store.getUser(claims.userId);
      const resStop = this.forceStopRoomProcesses(roomId, actor?.name || 'Member');
      sendJson(res, 200, resStop);
      return;
    }

    const cancelApprMatch = sub.match(/^approvals\/([^/]+)\/cancel$/);
    if (method === 'POST' && cancelApprMatch) {
      const apprId = decodeURIComponent(cancelApprMatch[1]);
      try {
        const approval = this.cancelApprovalAsActor(roomId, claims.userId, apprId);
        sendJson(res, 200, { approval });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    // --- WhatsApp-Style Admin, Locked Names, Polls & Scheduled Prompts ---

    if (method === 'DELETE' && sub === '') {
      try {
        this.deleteHostedRoomAsActor(roomId, claims.userId);
        sendJson(res, 200, { deleted: true });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'admins') {
      const body = await readBodyLimited(req);
      try {
        const room = this.setRoomAdminAsActor(
          roomId,
          claims.userId,
          String(body.targetUserId || ''),
          Boolean(body.makeAdmin),
        );
        sendJson(res, 200, { room });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'kick') {
      const body = await readBodyLimited(req);
      try {
        const room = this.kickMember(roomId, String(body.targetUserId || ''), claims.userId);
        sendJson(res, 200, { room });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'rename') {
      const body = await readBodyLimited(req);
      try {
        const room = this.directRenameMemberAsActor(
          roomId,
          claims.userId,
          String(body.targetUserId || ''),
          String(body.newName || ''),
        );
        sendJson(res, 200, { room });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'avatar') {
      const body = await readBodyLimited(req);
      const updated = this.opts.store.updateUserAvatar(claims.userId, {
        avatarUrl: typeof body.avatarUrl === 'string' ? body.avatarUrl : '',
        avatarDataUrl: typeof body.avatarDataUrl === 'string' ? body.avatarDataUrl : '',
      });
      if (!updated) {
        sendJson(res, 404, { detail: 'Member not found.' });
        return;
      }
      const summary = this.getHostedRoomSummary(roomId);
      if (summary) {
        this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
      }
      this.emit('changed', roomId, { type: 'avatar_updated', userId: claims.userId });
      sendJson(res, 200, { user: updated });
      return;
    }

    if (method === 'POST' && sub === 'name-requests') {
      const body = await readBodyLimited(req);
      try {
        const request = this.requestNameChangeAsUser(roomId, claims.userId, String(body.requestedName || ''));
        sendJson(res, 200, { request });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Bad request.' });
      }
      return;
    }

    const nameDecideMatch = sub.match(/^name-requests\/([^/]+)\/decide$/);
    if (method === 'POST' && nameDecideMatch) {
      const reqId = decodeURIComponent(nameDecideMatch[1]);
      const body = await readBodyLimited(req);
      const decision = body.decision === 'approved' ? 'approved' : 'denied';
      try {
        const request = this.decideNameChangeAsActor(roomId, claims.userId, reqId, decision);
        sendJson(res, 200, { request });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'tasks') {
      const body = await readBodyLimited(req);
      try {
        const task = this.createTaskAsUser(
          roomId,
          claims.userId,
          String(body.title || ''),
          typeof body.assignee === 'string' ? body.assignee : undefined,
        );
        sendJson(res, 200, { task });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Bad request.' });
      }
      return;
    }

    const taskMatch = sub.match(/^tasks\/([^/]+)$/);
    if (taskMatch && (method === 'PATCH' || method === 'DELETE')) {
      const taskId = decodeURIComponent(taskMatch[1]);
      if (method === 'DELETE') {
        const deleted = this.deleteTaskAsUser(roomId, taskId);
        sendJson(res, deleted ? 200 : 404, { deleted });
      } else {
        const body = await readBodyLimited(req);
        const task = this.updateTaskAsUser(roomId, taskId, {
          status:
            body.status === 'todo' || body.status === 'doing' || body.status === 'done'
              ? body.status
              : undefined,
          title: typeof body.title === 'string' ? body.title : undefined,
          assignee: typeof body.assignee === 'string' ? body.assignee : undefined,
        });
        sendJson(res, task ? 200 : 404, { task });
      }
      return;
    }

    if (method === 'POST' && sub === 'polls') {
      const body = await readBodyLimited(req);
      try {
        const message = this.createPollAsUser(
          roomId,
          claims.userId,
          typeof body.channelId === 'string' ? body.channelId : 'general',
          String(body.question || ''),
          Array.isArray(body.options) ? body.options.map(String) : [],
          Boolean(body.allowMultiple),
        );
        sendJson(res, 200, { message });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Invalid poll.' });
      }
      return;
    }

    const pollVoteMatch = sub.match(/^polls\/([^/]+)\/vote$/);
    if (method === 'POST' && pollVoteMatch) {
      const msgId = decodeURIComponent(pollVoteMatch[1]);
      const body = await readBodyLimited(req);
      try {
        const message = this.votePollAsUser(roomId, claims.userId, msgId, String(body.optionId || ''));
        sendJson(res, 200, { message });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Vote failed.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'schedules') {
      const body = await readBodyLimited(req);
      try {
        const schedule = this.createScheduleAsUser(
          roomId,
          claims.userId,
          typeof body.channelId === 'string' ? body.channelId : 'general',
          String(body.prompt || ''),
          Number(body.delayMinutes || 5),
          Number(body.intervalMinutes || 0),
          typeof body.modelMention === 'string' ? body.modelMention : undefined,
        );
        sendJson(res, 200, { schedule });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Invalid schedule.' });
      }
      return;
    }

    const schedDelMatch = sub.match(/^schedules\/([^/]+)$/);
    if (method === 'DELETE' && schedDelMatch) {
      const schedId = decodeURIComponent(schedDelMatch[1]);
      try {
        const deleted = this.deleteScheduleAsUser(roomId, claims.userId, schedId);
        sendJson(res, 200, { deleted });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    // --- Shared Project File Explorer, Offline Auto Push/Pull Sync & Shared Host Local GPU AI ---

    if (method === 'GET' && sub === 'files') {
      try {
        const manifest = this.getHostedRoomFilesManifest(roomId);
        sendJson(res, 200, manifest);
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Failed to list files.' });
      }
      return;
    }

    if (method === 'GET' && sub === 'files/content') {
      const relPath = u.searchParams.get('path') || '';
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room || !room.folderPath) {
        sendJson(res, 400, { detail: 'No project folder bound on Host.' });
        return;
      }
      try {
        const file = readJailedFileForSync(room.folderPath, relPath);
        sendJson(res, 200, file);
      } catch (err) {
        sendJson(res, 404, { detail: err instanceof Error ? err.message : 'File not found.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'files/write') {
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room || !room.folderPath) {
        sendJson(res, 400, { detail: 'No project folder bound on Host.' });
        return;
      }
      const body = await readBodyLimited(req);
      const relPath = String(body.path || '');
      const content = String(body.content || '');
      const encoding = body.encoding === 'base64' ? 'base64' : 'utf8';
      try {
        const result = await this.withFileLock(`${roomId}:${relPath}`, () =>
          writeJailedSyncPayloads(room.folderPath, [{ path: relPath, content, encoding }]),
        );
        const rev = this.notifyHostedFilesChanged(roomId, result.written);
        sendJson(res, 200, { ok: true, revision: rev, written: result.written });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Failed to write file.' });
      }
      return;
    }

    if (method === 'POST' && sub === 'sync/pull') {
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room || !room.folderPath) {
        sendJson(res, 200, { revision: room?.filesRevision || 1, files: [] });
        return;
      }
      const body = await readBodyLimited(req);
      const paths = Array.isArray(body.paths) ? body.paths.map(String).slice(0, 120) : [];
      const files: SyncFilePayload[] = [];
      for (const rel of paths) {
        try {
          files.push(readJailedFileForSync(room.folderPath, rel));
        } catch {
          // skip missing or oversized file
        }
      }
      sendJson(res, 200, { revision: room.filesRevision || 1, files });
      return;
    }

    if (method === 'POST' && sub === 'sync/push') {
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room || !room.folderPath) {
        sendJson(res, 400, { detail: 'No project folder bound on Host.' });
        return;
      }
      const body = await readBodyLimited(req);
      const rawFiles = Array.isArray(body.files) ? (body.files as SyncFilePayload[]) : [];
      try {
        const senderUser = this.opts.store.getUser(claims.userId);
        const result = await this.withFileLock(`${roomId}:__sync_batch__`, () =>
          writeJailedSyncPayloads(room.folderPath, rawFiles, {
            enableThreeWayMerge: true,
            oursLabel: 'host',
            theirsLabel: senderUser?.name || 'teammate',
          }),
        );
        const changed = [...result.written, ...result.deleted];
        if (room.isCoHostReplica && (result.written.length > 0 || result.deleted.length > 0)) {
          const joinedRec = this.opts.store.findJoinedRemoteRoomByRemoteId(roomId);
          if (joinedRec) {
            this.opts.store.recordPendingFileChanges(joinedRec.key, result.written, result.deleted);
          }
        }
        const rev = changed.length > 0 ? this.notifyHostedFilesChanged(roomId, changed, result.deleted) : (room.filesRevision || 1);
        sendJson(res, 200, { ok: true, revision: rev, ...result });
      } catch (err) {
        sendJson(res, 400, { detail: err instanceof Error ? err.message : 'Sync push failed.' });
      }
      return;
    }

    // --- Bidirectional Peer Shared PC Folders (Host <-> Friends read/write!) ---

    if (method === 'GET' && sub === 'peers/shares') {
      sendJson(res, 200, { shares: this.getRoomPeerShares(roomId) });
      return;
    }

    const peerFsMatch = sub.match(/^peers\/([^/]+)\/files(?:\/(content|write|delete))?$/);
    if (peerFsMatch) {
      const targetUserId = decodeURIComponent(peerFsMatch[1]);
      const action = peerFsMatch[2] || '';
      const room = this.opts.store.getHostedRoom(roomId);
      if (!room) {
        sendJson(res, 404, { detail: 'Room not found.' });
        return;
      }
      try {
        if (targetUserId === room.hostUserId) {
          if (!room.folderPath) {
            sendJson(res, 400, { detail: 'Host has no folder bound.' });
            return;
          }
          if (method === 'GET' && !action) {
            sendJson(res, 200, buildProjectManifest(room.folderPath, roomId, room.filesRevision || 1));
            return;
          }
          if (method === 'GET' && action === 'content') {
            sendJson(res, 200, readJailedFileForSync(room.folderPath, u.searchParams.get('path') || ''));
            return;
          }
          if (method === 'POST' && action === 'write') {
            const body = await readBodyLimited(req);
            const rel = String(body.path || '');
            const r = await this.withFileLock(`${roomId}:${rel}`, () =>
              writeJailedSyncPayloads(room.folderPath, [{
                path: rel,
                content: String(body.content || ''),
                encoding: body.encoding === 'base64' ? 'base64' : 'utf8',
              }]),
            );
            const rev = this.notifyHostedFilesChanged(roomId, r.written);
            sendJson(res, 200, { ok: true, revision: rev, ...r });
            return;
          }
          if (method === 'POST' && action === 'delete') {
            const body = await readBodyLimited(req);
            const rel = String(body.path || '');
            const r = await this.withFileLock(`${roomId}:${rel}`, () =>
              writeJailedSyncPayloads(room.folderPath, [{ path: rel, content: '', encoding: 'utf8', deleted: true }]),
            );
            const rev = this.notifyHostedFilesChanged(roomId, r.deleted);
            sendJson(res, 200, { ok: true, revision: rev, ...r });
            return;
          }
        } else {
          if (method === 'GET' && !action) {
            const mf = await this.requestPeerFs(roomId, targetUserId, 'list', {});
            sendJson(res, 200, mf);
            return;
          }
          if (method === 'GET' && action === 'content') {
            const f = await this.requestPeerFs(roomId, targetUserId, 'read', {
              path: u.searchParams.get('path') || '',
            });
            sendJson(res, 200, f);
            return;
          }
          if (method === 'POST' && action === 'write') {
            const body = await readBodyLimited(req);
            const r = await this.requestPeerFs(roomId, targetUserId, 'write', {
              path: String(body.path || ''),
              content: String(body.content || ''),
              encoding: body.encoding === 'base64' ? 'base64' : 'utf8',
            });
            sendJson(res, 200, r);
            return;
          }
          if (method === 'POST' && action === 'delete') {
            const body = await readBodyLimited(req);
            const r = await this.requestPeerFs(roomId, targetUserId, 'delete', {
              path: String(body.path || ''),
            });
            sendJson(res, 200, r);
            return;
          }
        }
      } catch (err) {
        sendJson(res, 502, { detail: err instanceof Error ? err.message : 'Peer directory request failed.' });
        return;
      }
    }

    if (method === 'POST' && sub === 'settings') {
      const body = await readBodyLimited(req);
      try {
        const patch: { autoApproveLocalAi?: boolean; baseModelId?: string; baseModelAutoReply?: boolean; notes?: string } = {};
        if (typeof body.autoApproveLocalAi === 'boolean') patch.autoApproveLocalAi = body.autoApproveLocalAi;
        if (typeof body.baseModelId === 'string') patch.baseModelId = body.baseModelId;
        if (typeof body.baseModelAutoReply === 'boolean') patch.baseModelAutoReply = body.baseModelAutoReply;
        if (typeof body.notes === 'string') patch.notes = body.notes;
        const updatedRoom = this.updateRoomSettingsAsActor(roomId, claims.userId, patch);
        sendJson(res, 200, { room: updatedRoom });
      } catch (err) {
        sendJson(res, 403, { detail: err instanceof Error ? err.message : 'Forbidden.' });
      }
      return;
    }

    // List Host's ready Local GPU AI models so teammates can use them in Main GC AND private Solo AI chats!
    if (method === 'GET' && sub === 'local-ai/models') {
      const locals = await this.getHostSharedLocalModels();
      sendJson(res, 200, { models: locals });
      return;
    }

    // Concurrent Private Solo AI Proxy -> forwards directly to Host's Local GPU llama-server / Ollama (ZERO logging on Host!)
    if (method === 'POST' && sub === 'local-ai/chat') {
      const locals = await this.getHostSharedLocalModels();
      if (locals.length === 0) {
        sendJson(res, 503, {
          detail: 'Host Local GPU AI server is not running right now. Ask the Host to click "Start Local GPU AI".',
        });
        return;
      }
      const body = await readBodyLimited(req);
      const requestedId = String(body.modelId || '');
      const target = locals.find((m) => m.id === requestedId || m.model === requestedId) || locals[0];

      try {
        if (target.provider === 'local-openai') {
          const [baseUrl, actualModel] = target.model.split('|');
          const upstream = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: actualModel,
              messages: Array.isArray(body.messages) ? body.messages : [],
              temperature: typeof body.temperature === 'number' ? body.temperature : 0.2,
              stream: false,
              ...(Array.isArray(body.tools) && body.tools.length > 0 ? { tools: body.tools, tool_choice: 'auto' } : {}),
            }),
          });
          const rawText = await upstream.text();
          res.writeHead(upstream.status, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(rawText);
          return;
        }
        // Ollama provider fallback
        const ollamaBase = (this.opts.getAiConfig().ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
        const upstream = await fetch(`${ollamaBase}/v1/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: target.model,
            messages: Array.isArray(body.messages) ? body.messages : [],
            temperature: typeof body.temperature === 'number' ? body.temperature : 0.2,
            stream: false,
            ...(Array.isArray(body.tools) && body.tools.length > 0 ? { tools: body.tools } : {}),
          }),
        });
        const rawText = await upstream.text();
        res.writeHead(upstream.status, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(rawText);
      } catch (err) {
        const errObj = err as { cause?: { code?: string; message?: string } };
        const errCause = errObj?.cause?.code || errObj?.cause?.message || '';
        const errDetail = (err instanceof Error ? err.message : String(err)) + (errCause && !(err instanceof Error && err.message.includes(errCause)) ? ` (${errCause})` : '');
        sendJson(res, 502, {
          detail: `Host Local GPU AI proxy error: ${errDetail}`,
        });
      }
      return;
    }

    // Explicitly block unauthorized approval attempts (defense-in-depth)
    if (sub.startsWith('approvals')) {
      sendJson(res, 403, {
        detail: 'Forbidden: Only the target machine owner can approve or execute filesystem/shell actions.',
      });
      return;
    }

    sendJson(res, 404, { detail: 'Endpoint not found.' });
  }
}
