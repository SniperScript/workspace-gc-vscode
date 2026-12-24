import * as crypto from 'crypto';
import { EventEmitter } from 'events';
import * as http from 'http';
import * as os from 'os';
import { WebSocket, WebSocketServer } from 'ws';
import {
  discoverModels,
  runRoomAi,
  type AiRuntimeConfig,
  type VsCodeLmBridge,
} from './ai';
import { buildToolPreview, executeRoomTool, READ_ONLY_TOOLS } from './executor';
import {
  constantTimeEqual,
  encodeInviteToken,
  signMemberToken,
  SlidingWindowRateLimiter,
  verifyMemberToken,
  type MemberTokenClaims,
} from './security';
import { WorkspaceGcStore } from './store';
import { TunnelController } from './tunnel';
import type {
  AiModelDescriptor,
  ProviderSecrets,
  RoomApproval,
  RoomBundle,
  RoomStatus,
  RoomSummary,
  TunnelStatus,
} from './types';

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

function readBodyLimited(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload exceeds 1 MB security limit.'));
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
  isWorkspaceTrusted: () => boolean;
  vsCodeLm?: VsCodeLmBridge;
  onApprovalRequested?: (approval: RoomApproval, roomName: string) => void;
}

export class CyberproofHostHub extends EventEmitter {
  private server: http.Server | null = null;
  private wss: WebSocketServer | null = null;
  private boundPort = 0;
  private readonly tunnel = new TunnelController();
  private readonly sockets = new Set<AuthedSocket>();
  private readonly roomStatuses = new Map<string, RoomStatus>();
  private readonly roomQueues = new Map<string, Promise<void>>();
  private readonly pendingApprovals = new Map<
    string,
    { roomId: string; resolve: (decision: 'approved' | 'denied') => void }
  >();
  private readonly joinLimiter = new SlidingWindowRateLimiter(12, 60_000);
  private readonly apiLimiter = new SlidingWindowRateLimiter(180, 60_000);
  /** In-memory unguessable token exclusively held by the local Host process */
  private readonly hostAdminToken = crypto.randomBytes(32).toString('hex');

  constructor(private readonly opts: HostHubOptions) {
    super();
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
    provider: 'auto' | 'localtunnel' | 'cloudflared' | 'localhost.run' = 'auto',
  ): Promise<TunnelStatus> {
    return this.tunnel.start(
      this.boundPort,
      (st) => this.emit('tunnel_changed', st),
      provider,
    );
  }

  stopTunnel(): TunnelStatus {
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
        return bound;
      } catch (err) {
        if (port === 0) throw err;
      }
    }
    throw new Error('Could not bind Embedded Group Chat Hub.');
  }

  async stop(): Promise<void> {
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
      await new Promise<void>((resolve) => this.server!.close(() => resolve()));
      this.server = null;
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

      const wss = new WebSocketServer({ noServer: true });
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
                  this.broadcastToRoom(claims.roomId, {
                    type: 'typing',
                    roomId: claims.roomId,
                    userId: claims.userId,
                    userName: user?.name || 'Peer',
                    isTyping: Boolean(msg.isTyping),
                  });
                } else if (msg.type === 'ping') {
                  ws.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
                }
              } catch {
                // ignore malformed frames
              }
            });

            ws.on('close', () => {
              this.sockets.delete(client);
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

  getHostedRoomSummary(roomId: string): RoomSummary | null {
    return this.opts.store.hydrateHostedRoom(
      roomId,
      this.getShareBaseUrl(),
      this.getOnlineUserIdsForRoom(roomId),
    );
  }

  getHostedRoomBundle(roomId: string): RoomBundle | null {
    const summary = this.getHostedRoomSummary(roomId);
    if (!summary) return null;
    return {
      room: summary,
      messages: this.opts.store.listMessages(roomId),
      approvals: this.opts.store.listApprovals(roomId),
      artifacts: this.opts.store.listArtifacts(roomId),
      status: this.roomStatuses.get(roomId) || { state: 'idle', detail: '' },
    };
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

  kickMember(roomId: string, targetUserId: string): RoomSummary | null {
    const updated = this.opts.store.kickMemberFromHostedRoom(roomId, targetUserId);
    if (!updated) return null;
    for (const s of [...this.sockets]) {
      if (s.roomId === roomId && s.userId === targetUserId) {
        try {
          s.ws.close(4003, 'Removed by host');
        } catch {
          // ignore
        }
        this.sockets.delete(s);
      }
    }
    const summary = this.getHostedRoomSummary(roomId);
    if (summary) this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    return summary;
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

    this.opts.store.addAiModelToRoom(roomId, picked);
    const hostUser = this.opts.store.getOrCreateLocalProfile();
    const sysMsg = this.opts.store.addMessage(roomId, {
      senderType: 'system',
      senderId: null,
      senderName: 'System',
      content: `${hostUser.name} added **${picked.label}** (${picked.mention}) to this Group Chat.`,
    });

    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
    this.broadcastToRoom(roomId, { type: 'message_created', message: sysMsg });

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
   * Host-only approval decision — CANNOT be invoked by remote guests!
   */
  decideHostApproval(roomId: string, approvalId: string, decision: 'approved' | 'denied'): RoomApproval | null {
    const updated = this.opts.store.decideApproval(roomId, approvalId, decision);
    if (!updated) return null;
    this.broadcastToRoom(roomId, { type: 'approval_updated', approval: updated });
    const waiter = this.pendingApprovals.get(approvalId);
    if (waiter && waiter.roomId === roomId) {
      this.pendingApprovals.delete(approvalId);
      waiter.resolve(decision);
    }
    return updated;
  }

  async postMessageAsUser(
    roomId: string,
    verifiedUserId: string,
    content: string,
    replyToId: string | null = null,
  ) {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) throw new Error('Group Chat not found.');
    if (!room.members.includes(verifiedUserId) || room.revokedUserIds.includes(verifiedUserId)) {
      throw new Error('Unauthorized sender for this Group Chat.');
    }
    const cleanText = String(content || '').trim();
    if (!cleanText) throw new Error('Message content cannot be empty.');

    const sender = this.opts.store.getUser(verifiedUserId);
    const senderName = sender?.name || 'Member';

    const msg = this.opts.store.addMessage(roomId, {
      senderType: 'human',
      senderId: verifiedUserId,
      senderName,
      content: cleanText,
      replyToId,
    });

    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'message_created', message: msg });
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });

    const matchedAi = this.matchMentionedModel(room.aiModels, cleanText);
    if (matchedAi) {
      this.enqueueRoomAi(roomId, matchedAi, verifiedUserId, senderName, false);
    }
    return { message: msg, aiTriggered: Boolean(matchedAi) };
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

  private matchMentionedModel(models: AiModelDescriptor[], text: string): AiModelDescriptor | null {
    if (!models.length) return null;
    const lower = text.toLowerCase();
    const sorted = [...models].sort((a, b) => b.mention.length - a.mention.length);
    for (const m of sorted) {
      const escaped = m.mention.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|\\s)${escaped}(?:\\b|$)`).test(lower)) {
        return m;
      }
      if (m.provider === 'antigravity' && /(?:^|\s)@agy(?:\b|$)/.test(lower)) return m;
    }
    return null;
  }

  private setRoomStatus(roomId: string, state: RoomStatus['state'], detail: string): void {
    const st: RoomStatus = { state, detail };
    this.roomStatuses.set(roomId, st);
    this.broadcastToRoom(roomId, { type: 'status', roomId, state, detail });
  }

  private enqueueRoomAi(
    roomId: string,
    model: AiModelDescriptor,
    triggeredByUserId: string,
    triggeredByName: string,
    catchUpMode: boolean,
  ): void {
    const prev = this.roomQueues.get(roomId) || Promise.resolve();
    const next = prev
      .then(() =>
        this.executeAiInRoom(roomId, model, triggeredByUserId, triggeredByName, catchUpMode),
      )
      .catch((err) => {
        const errMsg = this.opts.store.addMessage(roomId, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: `**${model.label}** error: ${err instanceof Error ? err.message : String(err)}`,
        });
        this.broadcastToRoom(roomId, { type: 'message_created', message: errMsg });
      })
      .finally(() => {
        if (this.roomQueues.get(roomId) === next) {
          this.roomQueues.delete(roomId);
          this.setRoomStatus(roomId, 'idle', '');
        }
      });
    this.roomQueues.set(roomId, next);
  }

  private async executeAiInRoom(
    roomId: string,
    model: AiModelDescriptor,
    triggeredByUserId: string,
    triggeredByName: string,
    catchUpMode: boolean,
  ): Promise<void> {
    const room = this.opts.store.getHostedRoom(roomId);
    if (!room) return;

    const secrets = await this.opts.getSecrets();
    const allMessages = this.opts.store.listMessages(roomId);
    const hostUser = this.opts.store.getUser(room.hostUserId) || this.opts.store.getOrCreateLocalProfile();
    const toolEvents: Array<{ tool: string; ok: boolean; artifactId?: string | null; preview?: string }> = [];

    const invokeTool = async (toolName: string, toolArgs: Record<string, unknown>) => {
      if (!this.opts.isWorkspaceTrusted() && !READ_ONLY_TOOLS.has(toolName)) {
        return {
          ok: false,
          output: 'Blocked: VS Code Workspace is currently in Restricted (Untrusted) Mode.',
        };
      }

      this.setRoomStatus(roomId, 'tool_call', `${model.label} → ${toolName}`);

      const isRemoteTrigger = triggeredByUserId !== room.hostUserId;
      const mustApprove =
        !READ_ONLY_TOOLS.has(toolName) &&
        (isRemoteTrigger || this.opts.getRequireSelfApproval());

      if (mustApprove && room.folderPath) {
        const previewDiff = buildToolPreview(room.folderPath, toolName, toolArgs);
        const approval = this.opts.store.createApproval(roomId, {
          targetUserId: hostUser.id,
          targetName: hostUser.name,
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
          `Waiting for ${hostUser.name} (Host) to approve ${toolName}`,
        );
        this.broadcastToRoom(roomId, { type: 'approval_created', approval });
        this.opts.onApprovalRequested?.(approval, room.name);

        const decision = await new Promise<'approved' | 'denied'>((resolve) => {
          const timer = setTimeout(() => {
            this.pendingApprovals.delete(approval.id);
            resolve('denied');
          }, 5 * 60_000);
          this.pendingApprovals.set(approval.id, {
            roomId,
            resolve: (val) => {
              clearTimeout(timer);
              resolve(val);
            },
          });
        });

        if (decision !== 'approved') {
          const deniedMsg = `Host (${hostUser.name}) denied ${toolName}.`;
          toolEvents.push({ tool: toolName, ok: false, preview: deniedMsg });
          return { ok: false, output: deniedMsg };
        }
      }

      const res = executeRoomTool(room.folderPath, toolName, toolArgs);
      let artifactId: string | null = null;
      if (res.diff || toolName === 'run_command') {
        const art = this.opts.store.addArtifact(roomId, {
          kind: res.diff ? 'diff' : 'terminal',
          title: `${toolName}${res.filePath ? `: ${res.filePath}` : ''}`,
          filePath: res.filePath,
          oldContent: res.oldContent,
          newContent: res.newContent,
          content: res.diff || res.output,
          createdBy: model.label,
        });
        artifactId = art.id;
        this.broadcastToRoom(roomId, { type: 'artifact_created', artifact: art });
      }
      toolEvents.push({
        tool: toolName,
        ok: res.ok,
        artifactId,
        preview: res.output.slice(0, 180),
      });
      return { ok: res.ok, output: res.output };
    };

    const aiRes = await runRoomAi({
      model,
      roomName: room.name,
      folderPath: room.folderPath,
      branchName: room.branchName,
      notes: room.notes,
      messages: allMessages,
      secrets,
      cfg: this.opts.getAiConfig(),
      catchUpMode,
      invokeTool,
      onStatus: (st, detail) => this.setRoomStatus(roomId, st, detail),
      vsCodeLm: this.opts.vsCodeLm,
    });

    const aiMsg = this.opts.store.addMessage(roomId, {
      senderType: 'ai',
      senderId: model.id,
      senderName: model.label,
      modelId: model.id,
      content: aiRes.content,
      thoughts: aiRes.thoughts,
      toolEvents,
    });
    const summary = this.getHostedRoomSummary(roomId)!;
    this.broadcastToRoom(roomId, { type: 'message_created', message: aiMsg });
    this.broadcastToRoom(roomId, { type: 'room_updated', room: summary });
  }

  // --- Hardened HTTP Router (For Remote Teammates Joining This Host) ---

  private async handleHttp(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = req.method || 'GET';
    const ip = String(req.socket.remoteAddress || 'unknown');

    if (method === 'OPTIONS') {
      sendJson(res, 204, {});
      return;
    }

    if (!this.apiLimiter.allow(ip)) {
      sendJson(res, 429, { detail: 'Rate limit exceeded. Try again shortly.' });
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
      const room = this.opts.store.getHostedRoom(roomId);
      const body = await readBodyLimited(req);
      const providedSecret = String(body.roomSecret || '');

      if (!room || !constantTimeEqual(room.roomSecret, providedSecret)) {
        sendJson(res, 403, { detail: 'Invalid or revoked Group Chat invite token.' });
        return;
      }

      if (
        typeof body.existingUserId === 'string' &&
        room.revokedUserIds.includes(body.existingUserId)
      ) {
        sendJson(res, 403, { detail: 'Access to this Group Chat has been revoked by the host.' });
        return;
      }

      const peer = this.opts.store.upsertPeerUser({
        id: typeof body.existingUserId === 'string' ? body.existingUserId : undefined,
        name: String(body.name || 'Teammate'),
        email: typeof body.email === 'string' ? body.email : undefined,
        authProvider: body.authProvider === 'google' || body.authProvider === 'github' ? body.authProvider : 'local',
      });

      this.opts.store.addMemberToHostedRoom(roomId, peer.id);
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
        bundle: this.getHostedRoomBundle(roomId),
      });
      return;
    }

    // 2. Every other endpoint strictly requires valid room-scoped HMAC memberToken!
    const claims = this.verifyRequestForRoom(req, roomId);
    if (!claims) {
      sendJson(res, 403, { detail: 'Forbidden: missing, expired, or cross-room token.' });
      return;
    }

    if (method === 'GET' && sub === '') {
      const bundle = this.getHostedRoomBundle(roomId);
      if (!bundle) {
        sendJson(res, 404, { detail: 'Room not found.' });
        return;
      }
      sendJson(res, 200, bundle);
      return;
    }

    if (method === 'POST' && sub === 'messages') {
      const body = await readBodyLimited(req);
      // Sender ID is STRICTLY taken from verified HMAC claims.userId — never from body!
      const out = await this.postMessageAsUser(
        roomId,
        claims.userId,
        String(body.content || ''),
        typeof body.replyToId === 'string' ? body.replyToId : null,
      );
      sendJson(res, 200, out);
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

    // Explicitly block remote approval attempts (defense-in-depth)
    if (sub.startsWith('approvals')) {
      sendJson(res, 403, {
        detail: 'Forbidden: Only the local Host inside VS Code can approve filesystem or shell actions.',
      });
      return;
    }

    sendJson(res, 404, { detail: 'Endpoint not found.' });
  }
}
