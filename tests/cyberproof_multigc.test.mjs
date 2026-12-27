import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  resolveJailedPath,
  encodeInviteToken,
  decodeInviteToken,
} = require('../out/security.js');
const { executeRoomTool } = require('../out/executor.js');
const { WorkspaceGcStore } = require('../out/store.js');
const { CyberproofHostHub } = require('../out/hub.js');
const { FederationManager } = require('../out/federation.js');
const { buildResolvedTheme, parseJsonc } = require('../out/themeResolver.js');

function mkTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `wsgc-${prefix}-`));
}

function emptySecrets() {
  return {
    geminiApiKey: '',
    googleAccessToken: '',
    googleRefreshToken: '',
    googleUserEmail: '',
    chatgptApiKey: '',
    claudeApiKey: '',
    deepseekApiKey: '',
  };
}

function rewriteInviteToLoopback(inviteToken, port) {
  const decoded = decodeInviteToken(inviteToken);
  return encodeInviteToken({
    ...decoded,
    h: `http://127.0.0.1:${port}`,
  });
}

async function waitFor(predicate, timeoutMs = 4000, stepMs = 40) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error('Timed out waiting for condition.');
}

test('1. Cyberproof Workspace Jail blocks path traversal, symlink escapes, and sensitive dotfiles', () => {
  const projectDir = mkTempDir('jail-proj');
  const outsideDir = mkTempDir('jail-outside');
  try {
    fs.writeFileSync(path.join(projectDir, 'safe.ts'), 'export const x = 42;\n');
    fs.writeFileSync(path.join(projectDir, '.env'), 'SECRET_KEY=topsecret\n');
    fs.writeFileSync(path.join(outsideDir, 'outside.txt'), 'sensitive host file\n');
    fs.symlinkSync(path.join(outsideDir, 'outside.txt'), path.join(projectDir, 'escape_link.txt'));

    // Normal jailed read succeeds
    const okRead = executeRoomTool(projectDir, 'read_file', { path: 'safe.ts' });
    assert.equal(okRead.ok, true);
    assert.match(okRead.output, /export const x = 42/);

    // Traversal `../../` is rejected
    assert.throws(() => resolveJailedPath(projectDir, '../../etc/passwd'), /escapes project root/);
    const travRead = executeRoomTool(projectDir, 'read_file', { path: '../outside.txt' });
    assert.equal(travRead.ok, false);

    // Symlink inside project pointing outside is rejected via fs.realpathSync
    assert.throws(() => resolveJailedPath(projectDir, 'escape_link.txt'), /Symlink escape blocked/);
    const symRead = executeRoomTool(projectDir, 'read_file', { path: 'escape_link.txt' });
    assert.equal(symRead.ok, false);

    // Sensitive dotfiles (.env, keys) are blocked
    const envRead = executeRoomTool(projectDir, 'read_file', { path: '.env' });
    assert.equal(envRead.ok, false);
    assert.match(envRead.output, /sensitive credential file/);
  } finally {
    fs.rmSync(projectDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  }
});

test('2. Strict Cross-Room Isolation, Anti-Spoofing, Instant Kick & Invite Rotation', async () => {
  const hostStorage = mkTempDir('host-store');
  const friendStorage = mkTempDir('friend-store');
  const dirA = mkTempDir('proj-a');
  const dirB = mkTempDir('proj-b');

  const hostStore = new WorkspaceGcStore(hostStorage);
  const hostHub = new CyberproofHostHub({
    store: hostStore,
    preferredPort: 0,
    getSecrets: async () => emptySecrets(),
    getAiConfig: () => ({
      ollamaUrl: 'http://127.0.0.1:65530',
      lmStudioUrl: 'http://127.0.0.1:65530/v1',
      customOpenAiUrl: '',
      customOpenAiModel: '',
      googleCloudProject: '',
    }),
    getRequireSelfApproval: () => true,
    isWorkspaceTrusted: () => true,
  });
  const hostFed = new FederationManager(hostStore, hostHub);

  const friendStore = new WorkspaceGcStore(friendStorage);
  const friendHub = new CyberproofHostHub({
    store: friendStore,
    preferredPort: 0,
    getSecrets: async () => emptySecrets(),
    getAiConfig: () => ({
      ollamaUrl: 'http://127.0.0.1:65530',
      lmStudioUrl: 'http://127.0.0.1:65530/v1',
      customOpenAiUrl: '',
      customOpenAiModel: '',
      googleCloudProject: '',
    }),
    getRequireSelfApproval: () => true,
    isWorkspaceTrusted: () => true,
  });
  const friendFed = new FederationManager(friendStore, friendHub);

  try {
    await hostFed.initialize('HostLeader');
    await friendFed.initialize('FriendOne');

    const roomA = hostFed.createHostedRoom({ name: 'GC-ProjectA', folderPath: dirA, projectTag: 'ProjA' });
    const roomB = hostFed.createHostedRoom({ name: 'GC-ProjectB', folderPath: dirB, projectTag: 'ProjB' });

    const inviteA = rewriteInviteToLoopback(hostFed.buildInviteToken(roomA.key), hostHub.getPort());
    const joinedA = await friendFed.joinRemoteRoomByToken(inviteA);
    assert.equal(joinedA.name, 'GC-ProjectA');

    // Grab FriendOne's memberToken for Room A
    const recA = friendStore.getJoinedRemoteRoom(joinedA.key);
    assert.ok(recA?.memberToken);

    // Zero Cross-Room Access: Room A token MUST receive 403 on Room B!
    const crossGet = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomB.id}`, {
      headers: { Authorization: `Bearer ${recA.memberToken}` },
    });
    assert.equal(crossGet.status, 403);

    const crossPost = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomB.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${recA.memberToken}`,
      },
      body: JSON.stringify({ content: 'Trying to sneak into Project B!' }),
    });
    assert.equal(crossPost.status, 403);

    // Anti-Spoofing: Attempting to forge senderId as HostLeader MUST still record FriendOne's verified userId
    const spoofPost = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${recA.memberToken}`,
      },
      body: JSON.stringify({
        senderId: hostFed.getLocalUser().id,
        senderName: 'HostLeader',
        content: 'Hello from FriendOne!',
      }),
    });
    assert.equal(spoofPost.status, 200);
    const spoofData = await spoofPost.json();
    assert.equal(spoofData.message.senderId, recA.myRemoteUserId);
    assert.notEqual(spoofData.message.senderId, hostFed.getLocalUser().id);
    assert.equal(spoofData.message.senderName, 'FriendOne');

    // Room B remains completely untouched
    const bundleB = await hostFed.getRoomBundle(roomB.key);
    assert.equal(bundleB.messages.some((m) => m.content.includes('FriendOne')), false);

    // Instant Member Kick revokes memberToken immediately AND blocks kicked user from re-joining
    hostHub.kickMember(roomA.id, recA.myRemoteUserId);
    const afterKick = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}`, {
      headers: { Authorization: `Bearer ${recA.memberToken}` },
    });
    assert.equal(afterKick.status, 403);
    await assert.rejects(() => friendFed.joinRemoteRoomByToken(inviteA), /revoked by the host/);

    // A second legitimate peer joins, then Rotate Invite -> immediately invalidates their token & old invite, while new rotated invite works
    const joinPeer2 = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomSecret: decodeInviteToken(inviteA).s, name: 'FriendTwo' }),
    });
    assert.equal(joinPeer2.status, 200);
    const peer2Data = await joinPeer2.json();

    hostHub.rotateRoomInvite(roomA.id);

    const afterRotate = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}`, {
      headers: { Authorization: `Bearer ${peer2Data.memberToken}` },
    });
    assert.equal(afterRotate.status, 403);

    const oldInviteJoin = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomSecret: decodeInviteToken(inviteA).s, name: 'FriendThree' }),
    });
    assert.equal(oldInviteJoin.status, 403);

    const newInviteA = rewriteInviteToLoopback(hostFed.buildInviteToken(roomA.key), hostHub.getPort());
    const newInviteJoin = await fetch(`http://127.0.0.1:${hostHub.getPort()}/api/rooms/${roomA.id}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomSecret: decodeInviteToken(newInviteA).s, name: 'FriendThree' }),
    });
    assert.equal(newInviteJoin.status, 200);
  } finally {
    await friendFed.shutdown();
    await hostFed.shutdown();
    fs.rmSync(hostStorage, { recursive: true, force: true });
    fs.rmSync(friendStorage, { recursive: true, force: true });
    fs.rmSync(dirA, { recursive: true, force: true });
    fs.rmSync(dirB, { recursive: true, force: true });
  }
});

test('3. Multi-Host Federation & Non-Blocking Per-Room AI Tool Approval Gate', async () => {
  // Spin up a local OpenAI-compatible mock model server to exercise real @local tool calls + Host approval gate
  let modelCallCount = 0;
  const mockLlmServer = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const msgs = body.messages || [];
      const hasToolResult = msgs.some((m) => m.role === 'tool');
      modelCallCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!hasToolResult) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_write_1',
                      type: 'function',
                      function: {
                        name: 'write_file',
                        arguments: JSON.stringify({
                          path: 'hello_from_gc.ts',
                          content: 'export const status = "approved-by-host";\n',
                        }),
                      },
                    },
                  ],
                },
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Created `hello_from_gc.ts` cleanly after Host approval!',
                },
              },
            ],
          }),
        );
      }
    });
  });

  await new Promise((resolve) => mockLlmServer.listen(0, '127.0.0.1', resolve));
  const llmPort = mockLlmServer.address().port;
  const mockLlmUrl = `http://127.0.0.1:${llmPort}/v1`;

  const dirUserA = mkTempDir('fed-a');
  const dirUserB = mkTempDir('fed-b');
  const projA1 = mkTempDir('proj-a1');
  const projA2 = mkTempDir('proj-a2');
  const projB1 = mkTempDir('proj-b1');

  const storeA = new WorkspaceGcStore(dirUserA);
  const hubA = new CyberproofHostHub({
    store: storeA,
    preferredPort: 0,
    getSecrets: async () => emptySecrets(),
    getAiConfig: () => ({
      ollamaUrl: 'http://127.0.0.1:65530',
      lmStudioUrl: 'http://127.0.0.1:65530/v1',
      customOpenAiUrl: mockLlmUrl,
      customOpenAiModel: 'qwen-coder-local',
      googleCloudProject: '',
    }),
    getRequireSelfApproval: () => true,
    isWorkspaceTrusted: () => true,
  });
  const fedA = new FederationManager(storeA, hubA);

  const storeB = new WorkspaceGcStore(dirUserB);
  const hubB = new CyberproofHostHub({
    store: storeB,
    preferredPort: 0,
    getSecrets: async () => emptySecrets(),
    getAiConfig: () => ({
      ollamaUrl: 'http://127.0.0.1:65530',
      lmStudioUrl: 'http://127.0.0.1:65530/v1',
      customOpenAiUrl: '',
      customOpenAiModel: '',
      googleCloudProject: '',
    }),
    getRequireSelfApproval: () => true,
    isWorkspaceTrusted: () => true,
  });
  const fedB = new FederationManager(storeB, hubB);

  try {
    await fedA.initialize('Alice');
    await fedB.initialize('Bob');

    // Alice hosts 2 separate local GCs; Bob hosts 1 separate GC
    const aliceGc1 = fedA.createHostedRoom({ name: 'Alice-Engine', folderPath: projA1, projectTag: 'Engine' });
    const aliceGc2 = fedA.createHostedRoom({ name: 'Alice-UI', folderPath: projA2, projectTag: 'UI' });
    const bobGc1 = fedB.createHostedRoom({ name: 'Bob-Backend', folderPath: projB1, projectTag: 'Backend' });

    // Mutual federation: Bob joins Alice-Engine AND Alice simultaneously joins Bob-Backend!
    const bobJoinedAlice = await fedB.joinRemoteRoomByToken(
      rewriteInviteToLoopback(fedA.buildInviteToken(aliceGc1.key), hubA.getPort()),
    );
    const aliceJoinedBob = await fedA.joinRemoteRoomByToken(
      rewriteInviteToLoopback(fedB.buildInviteToken(bobGc1.key), hubB.getPort()),
    );

    assert.equal(fedA.listAllRooms().length, 3); // 2 hosted + 1 remote
    assert.equal(fedB.listAllRooms().length, 2); // 1 hosted + 1 remote

    // Alice adds @local AI model to Alice-Engine
    await hubA.addAiToHostedRoom(aliceGc1.id, `local-openai:${mockLlmUrl}|qwen-coder-local`, false);

    // Normal message WITHOUT @mention must NOT invoke AI
    await fedB.sendMessage(bobJoinedAlice.key, 'Hey Alice, regular chat message without mention!');
    assert.equal(modelCallCount, 0);

    // Bob triggers @local in Alice-Engine to write a file -> MUST pause for Alice's Host approval!
    await fedB.sendMessage(bobJoinedAlice.key, '@local please create hello_from_gc.ts');

    const pendingApproval = await waitFor(async () => {
      const bundle = await fedA.getRoomBundle(aliceGc1.key);
      return bundle.approvals.find((a) => a.status === 'pending');
    });
    assert.equal(pendingApproval.toolName, 'write_file');
    // File MUST NOT exist on disk before Alice approves
    assert.equal(fs.existsSync(path.join(projA1, 'hello_from_gc.ts')), false);

    // Bob (remote guest) attempting to approve over HTTP MUST receive 403 Forbidden
    const bobRec = storeB.getJoinedRemoteRoom(bobJoinedAlice.key);
    const illegalApprove = await fetch(
      `http://127.0.0.1:${hubA.getPort()}/api/rooms/${aliceGc1.id}/approvals/${pendingApproval.id}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${bobRec.memberToken}`,
        },
        body: JSON.stringify({ decision: 'approved' }),
      },
    );
    assert.equal(illegalApprove.status, 403);
    assert.equal(fs.existsSync(path.join(projA1, 'hello_from_gc.ts')), false);

    // Meanwhile, Alice-UI AND Bob-Backend remain 100% responsive with zero cross-room blocking!
    await fedA.sendMessage(aliceGc2.key, 'Working in Alice-UI while Alice-Engine waits for approval');
    await fedA.sendMessage(aliceJoinedBob.key, 'Simultaneously chatting in Bob-Backend!');
    const bobBundle = await waitFor(async () => {
      const b = await fedB.getRoomBundle(bobGc1.key);
      return b.messages.some((m) => m.content.includes('Simultaneously chatting')) ? b : null;
    });
    assert.ok(bobBundle);

    // Now Alice approves in-process inside VS Code -> file is written & AI posts completion to Alice & Bob!
    fedA.decideApproval(aliceGc1.key, pendingApproval.id, 'approved');

    await waitFor(async () => {
      const b = await fedB.getRoomBundle(bobJoinedAlice.key);
      return b.messages.some((m) => m.senderType === 'ai' && m.content.includes('hello_from_gc.ts'));
    });

    assert.equal(
      fs.readFileSync(path.join(projA1, 'hello_from_gc.ts'), 'utf8'),
      'export const status = "approved-by-host";\n',
    );
    // Verify unified diff artifact was recorded for VS Code native diff viewer
    const finalBundleA1 = await fedA.getRoomBundle(aliceGc1.key);
    assert.equal(finalBundleA1.artifacts.length, 1);
    assert.equal(finalBundleA1.artifacts[0].filePath, 'hello_from_gc.ts');
  } finally {
    await fedB.shutdown();
    await fedA.shutdown();
    await new Promise((resolve) => mockLlmServer.close(resolve));
    fs.rmSync(dirUserA, { recursive: true, force: true });
    fs.rmSync(dirUserB, { recursive: true, force: true });
    fs.rmSync(projA1, { recursive: true, force: true });
    fs.rmSync(projA2, { recursive: true, force: true });
    fs.rmSync(projB1, { recursive: true, force: true });
  }
});

test('4. Direct VS Code .json Theme & settings.json Token Blending (Real Material Code + Portable Fixture)', () => {
  const realThemePath = path.join(
    os.homedir(),
    '.vscode/extensions/rakib13332.material-code-3.1.1/build/dark.json',
  );
  const realSettingsPath = path.join(os.homedir(), '.config/Code/User/settings.json');

  if (fs.existsSync(realThemePath) && fs.existsSync(realSettingsPath)) {
    const userSettings = parseJsonc(fs.readFileSync(realSettingsPath, 'utf8'));
    const resolved = buildResolvedTheme({
      activeThemeName: String(userSettings['workbench.colorTheme'] || 'Material Code'),
      isLight: false,
      fontFamily: String(userSettings['editor.fontFamily'] || 'monospace'),
      fontSize: Number(userSettings['editor.fontSize'] || 14),
      themeJsonPath: realThemePath,
      colorCustomizations: userSettings['workbench.colorCustomizations'],
      tokenColorCustomizations: userSettings['editor.tokenColorCustomizations'],
      materialPrimaryColor: userSettings['material-code.primaryColor'],
    });

    assert.match(resolved.colors['editor.background'] || '', /^#[0-9a-fA-F]{6}/);
    assert.match(resolved.syntax.keyword, /^#[0-9a-fA-F]{6}/);
    assert.match(resolved.syntax.string, /^#[0-9a-fA-F]{6}/);
    assert.match(resolved.syntax.number, /^#[0-9a-fA-F]{6}/);
  }

  // Also test portable JSONC theme inheritance (`include`) + `[Theme Name]` overrides
  const fixtureDir = mkTempDir('theme-json');
  try {
    fs.writeFileSync(
      path.join(fixtureDir, 'base.json'),
      `{
        // Base JSONC with comments & trailing commas
        "colors": { "editor.background": "#181719", "sideBar.background": "#181719", },
        "tokenColors": [
          { "scope": ["comment"], "settings": { "foreground": "#5c6370" } },
        ],
      }`,
    );
    fs.writeFileSync(
      path.join(fixtureDir, 'child.json'),
      `{
        "include": "./base.json",
        "tokenColors": [
          { "scope": "keyword", "settings": { "foreground": "#ff00aa" } }
        ]
      }`,
    );
    const resolved = buildResolvedTheme({
      activeThemeName: 'Custom Studio',
      isLight: false,
      fontFamily: 'Fira Code',
      fontSize: 14,
      themeJsonPath: path.join(fixtureDir, 'child.json'),
      tokenColorCustomizations: {
        '[Custom Studio]': {
          textMateRules: [{ scope: ['string'], settings: { foreground: '#00ff88' } }],
        },
      },
    });
    assert.equal(resolved.colors['editor.background'], '#181719');
    assert.equal(resolved.syntax.comment, '#5c6370');
    assert.equal(resolved.syntax.keyword, '#ff00aa');
    assert.equal(resolved.syntax.string, '#00ff88');
  } finally {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  }
});

test('5. Sub-Group Channel Isolation, Full File/Dir Tools, Cross-Machine Peer Approval & Token Usage', async () => {
  const projDir = mkTempDir('v2-tools');
  const hostDir = mkTempDir('v2-host');
  const f1Dir = mkTempDir('v2-f1');
  const f2Dir = mkTempDir('v2-f2');
  const peerWorkDir = mkTempDir('v2-peer-work');

  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkFed = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkFed(hostDir);
  const f1 = mkFed(f1Dir);
  const f2 = mkFed(f2Dir);

  try {
    // Full file/dir operations inside jail: mkdir -> write -> move -> delete
    assert.equal(executeRoomTool(projDir, 'create_directory', { path: 'src/sub' }).ok, true);
    assert.equal(executeRoomTool(projDir, 'write_file', { path: 'src/sub/a.ts', content: 'export const a = 1;\n' }).ok, true);
    assert.equal(executeRoomTool(projDir, 'move_file', { from: 'src/sub/a.ts', to: 'src/sub/b.ts' }).ok, true);
    assert.equal(fs.existsSync(path.join(projDir, 'src/sub/b.ts')), true);
    assert.equal(executeRoomTool(projDir, 'delete_file', { path: 'src/sub/b.ts' }).ok, true);
    assert.equal(fs.existsSync(path.join(projDir, 'src/sub/b.ts')), false);

    await host.fed.initialize('Host');
    await f1.fed.initialize('FriendOne');
    await f2.fed.initialize('FriendTwo');

    const room = host.fed.createHostedRoom({ name: 'MainProject', folderPath: projDir });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await f1.fed.joinRemoteRoomByToken(invite);
    const j2 = await f2.fed.joinRemoteRoomByToken(invite);

    const rec1 = f1.store.getJoinedRemoteRoom(j1.key);
    const rec2 = f2.store.getJoinedRemoteRoom(j2.key);

    // Host creates a private sub-group ONLY for Host + FriendOne (excluding FriendTwo!)
    const secretCh = host.hub.createSubgroupChannel(room.id, host.fed.getLocalUser().id, 'secret-core', [
      rec1.myRemoteUserId,
    ]);
    await host.fed.sendMessage(room.key, 'Top secret architecture note', null, secretCh.id);

    // FriendTwo MUST get 403 trying to post to secret-core and MUST NOT see its messages in bundle!
    const f2IllegalPost = await fetch(`http://127.0.0.1:${host.hub.getPort()}/api/rooms/${room.id}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${rec2.memberToken}` },
      body: JSON.stringify({ channelId: secretCh.id, content: 'Snooping!' }),
    });
    assert.equal(f2IllegalPost.status, 403);
    const f2Bundle = await f2.fed.getRoomBundle(j2.key, true);
    assert.equal(f2Bundle.messages.some((m) => m.content.includes('Top secret')), false);

    // Cross-machine approval: FriendTwo requests write_file on FriendOne's machine!
    const apprList = await f2.fed.requestRemoteApprovals(j2.key, {
      channelId: 'general',
      modelLabel: 'Gemini Flash',
      toolName: 'write_file',
      toolArgs: { path: 'peer_note.txt', content: 'hello on FriendOne PC\n' },
      targetUsers: ['FriendOne'],
    });
    assert.equal(apprList.length, 1);
    assert.equal(apprList[0].targetUserId, rec1.myRemoteUserId);

    // FriendTwo CANNOT approve FriendOne's approval (403!)
    await assert.rejects(() => f2.fed.completeRemotePeerApproval(j2.key, apprList[0].id, 'approved'));

    // FriendOne approves & executes locally on FriendOne's own folder!
    const localExec = executeRoomTool(peerWorkDir, apprList[0].toolName, apprList[0].toolArgs);
    assert.equal(localExec.ok, true);
    const completed = await f1.fed.completeRemotePeerApproval(j1.key, apprList[0].id, 'approved', localExec);
    assert.equal(completed.status, 'approved');
    assert.equal(fs.readFileSync(path.join(peerWorkDir, 'peer_note.txt'), 'utf8'), 'hello on FriendOne PC\n');

    // Token usage ledger tracks per-model totals cleanly
    f1.store.recordTokenUsage({
      promptTokens: 120,
      completionTokens: 80,
      totalTokens: 200,
      model: 'gemini-3.8-flash',
      billedToUserId: rec1.myRemoteUserId,
      billedToUserName: 'FriendOne',
      roomKey: j1.key,
    });
    const summary = f1.store.getTokenUsageSummary();
    assert.equal(summary.totalTokens, 200);
    assert.equal(summary.byModel['gemini-3.8-flash'].total, 200);
  } finally {
    await f2.fed.shutdown();
    await f1.fed.shutdown();
    await host.fed.shutdown();
    fs.rmSync(projDir, { recursive: true, force: true });
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(f1Dir, { recursive: true, force: true });
    fs.rmSync(f2Dir, { recursive: true, force: true });
    fs.rmSync(peerWorkDir, { recursive: true, force: true });
  }
});

test('6. v0.3.0: Image Attachment WS Round-Trip, SSE 429 Auto-Fallback, Token Budget % & 503 Join Retry', async () => {
  const { runGeminiLoop } = require('../out/ai.js');
  const { performRemoteJoin } = require('../out/remoteClient.js');

  const hostDir = mkTempDir('v3-host');
  const f1Dir = mkTempDir('v3-f1');
  const f2Dir = mkTempDir('v3-f2');

  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkFed = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkFed(hostDir);
  const f1 = mkFed(f1Dir);
  const f2 = mkFed(f2Dir);

  // Mock Gemini server: returns HTTP 429 on gemini-3.1-pro-preview, SSE stream on fallback flash model
  const seenModels = [];
  let sawInlineImage = false;
  const mockGemini = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (bodyStr.includes('inlineData')) sawInlineImage = true;
      seenModels.push(req.url || '');
      if ((req.url || '').includes('gemini-3.1-pro-preview')) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 429, message: 'Quota exceeded' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        'data: ' +
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Hello ' }] } }],
          }) +
          '\n\n',
      );
      res.write(
        'data: ' +
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'from SSE fallback!' }] } }],
            usageMetadata: {
              promptTokenCount: 100,
              candidatesTokenCount: 25,
              thoughtsTokenCount: 10,
              totalTokenCount: 135,
            },
          }) +
          '\n\n',
      );
      res.end();
    });
  });

  // Mock 503-then-200 flaky tunnel join server
  let joinAttempts = 0;
  const mock503 = http.createServer((_req, res) => {
    joinAttempts += 1;
    if (joinAttempts === 1) {
      res.writeHead(503, { 'Content-Type': 'text/plain' });
      res.end('503 Tunnel Unavailable');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        memberToken: 'tok_retry_ok',
        user: { id: 'u1', name: 'RetryUser', createdAt: new Date().toISOString() },
        bundle: {
          room: {
            key: 'remote:test',
            id: 'r1',
            kind: 'remote',
            name: 'Recovered GC',
            projectTag: 'Test',
            hostUrl: '',
            hostUserId: 'h1',
            hostName: 'Host',
            adminUserIds: ['h1'],
            members: ['h1', 'u1'],
            memberProfiles: [],
            onlineUserIds: [],
            aiModels: [],
            channels: [],
            folderPath: '',
            branchName: 'main',
            allowPeerDirectEdit: false,
            notes: '',
            messageCount: 0,
            lastMessagePreview: '',
            lastActivityAt: new Date().toISOString(),
            connected: true,
            createdAt: new Date().toISOString(),
          },
          messages: [],
          approvals: [],
          artifacts: [],
          nameRequests: [],
          schedules: [],
          status: { state: 'idle', detail: '' },
        },
      }),
    );
  });

  await new Promise((r) => mockGemini.listen(0, '127.0.0.1', r));
  await new Promise((r) => mock503.listen(0, '127.0.0.1', r));
  const geminiPort = mockGemini.address().port;
  const flakyPort = mock503.address().port;

  try {
    // 1. 503 retry resilience in performRemoteJoin
    const joinRes = await performRemoteJoin({
      hostUrl: `http://127.0.0.1:${flakyPort}`,
      remoteRoomId: 'r1',
      roomSecret: 'sec',
      localUser: { id: 'u1', name: 'RetryUser', createdAt: new Date().toISOString() },
    });
    assert.equal(joinAttempts, 2);
    assert.equal(joinRes.memberToken, 'tok_retry_ok');

    // 2. SSE streaming + HTTP 429 auto-fallback + multimodal image inlineData
    const deltas = [];
    const thoughts = [];
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const aiRes = await runGeminiLoop({
      modelId: 'gemini-3.1-pro-preview',
      secrets: { ...emptySecrets(), geminiApiKey: 'test-key' },
      googleCloudProject: '',
      systemPrompt: 'sys',
      history: [
        {
          role: 'user',
          text: 'Describe this screenshot',
          attachments: [
            { id: 'att1', kind: 'image', name: 'dot.png', mimeType: 'image/png', dataBase64: tinyPngB64 },
          ],
        },
      ],
      hasFolder: false,
      invokeTool: async () => ({ ok: true, output: '' }),
      thoughts,
      onStatus: () => {},
      onStreamDelta: (d) => deltas.push(d),
      baseUrlOverride: `http://127.0.0.1:${geminiPort}`,
    });
    assert.equal(aiRes.content, 'Hello from SSE fallback!');
    assert.equal(deltas.length, 2);
    assert.equal(sawInlineImage, true);
    assert.equal(aiRes.usage.thinkingTokens, 10);
    assert.equal(aiRes.usage.totalTokens, 135);
    assert.ok(thoughts.some((t) => t.includes('HTTP 429')));
    assert.equal(seenModels.length, 2);

    // 3. Token budget % & resetTokenUsage
    host.store.recordTokenUsage({
      promptTokens: 1000,
      completionTokens: 500,
      thinkingTokens: 500,
      totalTokens: 2000,
      model: 'gemini-3.8-flash',
      billedToUserId: 'u_host',
      billedToUserName: 'Host',
    });
    const sum = host.store.getTokenUsageSummary(10000);
    assert.equal(sum.percentUsed, 20);
    assert.equal(sum.totalThinkingTokens, 500);
    host.store.resetTokenUsage();
    assert.equal(host.store.getTokenUsageSummary(10000).totalTokens, 0);

    // 4. Image attachment round-trip over WebSocket between FriendOne -> Host & FriendTwo
    await host.fed.initialize('Host');
    await f1.fed.initialize('FriendOne');
    await f2.fed.initialize('FriendTwo');
    const room = host.fed.createHostedRoom({ name: 'VisionGC' });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await f1.fed.joinRemoteRoomByToken(invite);
    const j2 = await f2.fed.joinRemoteRoomByToken(invite);
    await waitFor(async () => host.hub.getOnlineUserIdsForRoom(room.id).length >= 3);

    await f1.fed.sendMessage(j1.key, 'Look at this image', null, 'general', [
      { id: 'img1', kind: 'image', name: 'dot.png', mimeType: 'image/png', dataBase64: tinyPngB64 },
    ]);

    const f2GotImg = await waitFor(async () => {
      const b = await f2.fed.getRoomBundle(j2.key, false);
      return b.messages.find((m) => Array.isArray(m.attachments) && m.attachments.length === 1);
    });
    assert.equal(f2GotImg.attachments[0].mimeType, 'image/png');
    assert.equal(f2GotImg.attachments[0].dataBase64, tinyPngB64);
  } finally {
    await f2.fed.shutdown();
    await f1.fed.shutdown();
    await host.fed.shutdown();
    await new Promise((r) => mockGemini.close(r));
    await new Promise((r) => mock503.close(r));
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(f1Dir, { recursive: true, force: true });
    fs.rmSync(f2Dir, { recursive: true, force: true });
  }
});

test('7. v0.4.0: Real Agy Quota Parser, WhatsApp Admin 403s, Locked Names, Polls, Schedules & Idempotent AI Add', async () => {
  const { parseAgyUsageJson } = require('../out/agyBridge.js');
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');

  // 1. Verify Webview CSP allows data: and blob: images!
  const html = buildChatWebviewHtml();
  assert.match(html, /img-src data: blob: https:/);

  // 2. Real `agy usage --json` schema parsing (zero hallucinated "usage" / "command" bars!)
  const realFixture = {
    status: 'SUCCESS',
    response:
      'Gemini Models\tWeekly Limit Remaining\t86%\t2026-12-29T17:00:50Z\nGemini Models\tFive Hour Limit Remaining\t42%\t2026-12-25T11:13:37Z\nClaude and GPT models\tWeekly Limit Remaining\t0%\t2026-12-25T17:46:25Z\nClaude and GPT models\tFive Hour Limit Remaining\tdisabled\t\n',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini Neon, Gemini Carbon',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                description: 'Resets in 4 days, 7 hours.',
                window: 'weekly',
                remaining_fraction: 0.85517,
                reset_time: '2026-12-29T17:00:50Z',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                description: 'Resets in 1 hour, 41 minutes.',
                window: '5h',
                remaining_fraction: 0.42068,
                reset_time: '2026-12-25T11:13:37Z',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5, Claude Sonnet 5.5',
            buckets: [
              {
                id: '3p-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0,
                reset_time: '2026-12-25T17:46:25Z',
              },
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                disabled: true,
                remaining_fraction: 1,
              },
            ],
          },
        ],
      },
    },
  };
  const parsed = parseAgyUsageJson(realFixture);
  assert.equal(parsed.groups.length, 2);
  assert.equal(parsed.groups[0].name, 'Gemini Models');
  assert.equal(parsed.groups[0].buckets[0].label, 'Weekly limit');
  assert.equal(parsed.groups[0].buckets[0].remainingPercent, 86);
  assert.equal(parsed.groups[0].buckets[1].label, '5h limit');
  assert.equal(parsed.groups[0].buckets[1].remainingPercent, 42);
  assert.equal(parsed.groups[1].name, 'Claude and GPT models');
  assert.equal(parsed.groups[1].buckets[0].remainingPercent, 0);
  assert.equal(parsed.groups[1].buckets[1].disabled, true);
  assert.equal(parsed.quotas.some((q) => q.label.toLowerCase() === 'usage'), false);

  // 3. WhatsApp Admin Logic, Locked Names, Polls & Scheduled Prompts
  const hostDir = mkTempDir('v4-host');
  const f1Dir = mkTempDir('v4-f1');
  const f2Dir = mkTempDir('v4-f2');
  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiModel: 'local-coder',
    googleCloudProject: '',
  });
  const mkFed = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };
  const host = mkFed(hostDir);
  const f1 = mkFed(f1Dir);
  const f2 = mkFed(f2Dir);

  try {
    await host.fed.initialize('OwnerHost');
    await f1.fed.initialize('DefaultF1');
    await f2.fed.initialize('DefaultF2');

    const room = host.fed.createHostedRoom({ name: 'WhatsAppXC' });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());

    // Idempotent AI add: calling twice only produces ONE "added ..." system message!
    const localModelId = 'local-openai:http://127.0.0.1:65530/v1|local-coder';
    await host.hub.addAiToHostedRoom(room.id, localModelId, false);
    await host.hub.addAiToHostedRoom(room.id, localModelId, false);
    const addMsgs = host.store.listMessages(room.id).filter((m) => m.content.includes('added **'));
    assert.equal(addMsgs.length, 1);

    // FriendOne joins with chosen display name "Pradyumna" -> immediately locked!
    const j1 = await f1.fed.joinRemoteRoomByToken(invite, 'Pradyumna');
    const j2 = await f2.fed.joinRemoteRoomByToken(invite, 'Aarav');
    const rec1 = f1.store.getJoinedRemoteRoom(j1.key);
    const rec2 = f2.store.getJoinedRemoteRoom(j2.key);
    assert.equal(host.store.getUser(rec1.myRemoteUserId).name, 'Pradyumna');

    // Re-joining with a different name CANNOT bypass the name lock!
    await f1.fed.joinRemoteRoomByToken(invite, 'SneakyHacker');
    assert.equal(host.store.getUser(rec1.myRemoteUserId).name, 'Pradyumna');

    // Non-admin FriendOne gets 403 trying to delete GC, promote admin, or kick FriendTwo
    await assert.rejects(() => f1.fed.deleteRoomAsAdmin(j1.key), /Forbidden/);
    await assert.rejects(() => f1.fed.setRoomAdmin(j1.key, rec2.myRemoteUserId, true), /Forbidden/);
    await assert.rejects(() => f1.fed.kickMember(j1.key, rec2.myRemoteUserId), /Forbidden/);

    // FriendOne submits a Name Change Request -> non-admin cannot self-approve -> Owner approves -> name updates!
    await f1.fed.requestNameChange(j1.key, 'PradyumnaV');
    const pendingReq = host.store.listNameChangeRequests(room.id).find((r) => r.status === 'pending');
    assert.ok(pendingReq);
    await assert.rejects(() => f1.fed.decideNameChange(j1.key, pendingReq.id, 'approved'), /Forbidden/);
    await host.fed.decideNameChange(room.key, pendingReq.id, 'approved');
    assert.equal(host.store.getUser(rec1.myRemoteUserId).name, 'PradyumnaV');

    // Owner promotes FriendOne to Admin -> FriendOne CAN now kick FriendTwo, but CANNOT demote Owner!
    await host.fed.setRoomAdmin(room.key, rec1.myRemoteUserId, true);
    await assert.rejects(() => f1.fed.setRoomAdmin(j1.key, host.fed.getLocalUser().id, false), /owner/i);
    await f1.fed.kickMember(j1.key, rec2.myRemoteUserId);
    assert.equal(host.store.getHostedRoom(room.id).members.includes(rec2.myRemoteUserId), false);

    // Interactive Polls: single-choice & multi-choice voting
    const pollMsg = await host.fed.createPoll(room.key, 'general', 'Which DB?', ['Postgres', 'SQLite'], false);
    assert.ok(pollMsg.poll);
    const opt0 = pollMsg.poll.options[0].id;
    const opt1 = pollMsg.poll.options[1].id;
    await host.fed.votePoll(room.key, pollMsg.id, opt0);
    await host.fed.votePoll(room.key, pollMsg.id, opt1);
    const afterSingle = host.store.listMessages(room.id).find((m) => m.id === pollMsg.id);
    assert.equal(afterSingle.poll.options[0].voterIds.length, 0);
    assert.equal(afterSingle.poll.options[1].voterIds.length, 1);

    const multiPoll = await f1.fed.createPoll(j1.key, 'general', 'Features?', ['Polls', 'Schedules'], true);
    await host.fed.votePoll(room.key, multiPoll.id, multiPoll.poll.options[0].id);
    await host.fed.votePoll(room.key, multiPoll.id, multiPoll.poll.options[1].id);
    const afterMulti = host.store.listMessages(room.id).find((m) => m.id === multiPoll.id);
    assert.equal(afterMulti.poll.options[0].voterIds.length, 1);
    assert.equal(afterMulti.poll.options[1].voterIds.length, 1);

    // Scheduled AI Prompts: create schedule, force due timestamp, runDueSchedules fires it!
    const sched = host.hub.createScheduleAsUser(room.id, host.fed.getLocalUser().id, 'general', 'Daily standup summary', 5, 60);
    sched.nextRunAt = new Date(Date.now() - 1000).toISOString();
    const firedCount = await host.hub.runDueSchedules();
    assert.equal(firedCount, 1);
    assert.ok(host.store.listMessages(room.id).some((m) => m.content.includes('Daily standup summary')));

    // Promoted Admin FriendOne CAN delete the Group Chat!
    await f1.fed.deleteRoomAsAdmin(j1.key);
    assert.equal(host.store.getHostedRoom(room.id), null);
  } finally {
    await f2.fed.shutdown();
    await f1.fed.shutdown();
    await host.fed.shutdown();
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(f1Dir, { recursive: true, force: true });
    fs.rmSync(f2Dir, { recursive: true, force: true });
  }
});

test('8. v0.5.0: Shared File Explorer, Offline Auto Pull/Push Mirror, True Multi-User AI Concurrency, Full Perms Local AI & Private Solo Proxy', async () => {
  const { discoverModels } = require('../out/ai.js');

  // Concurrent local OpenAI-compatible mock GPU server (records max in-flight concurrency + supports SSE + tool calls!)
  let currentInFlight = 0;
  let maxInFlight = 0;
  const mockGpuServer = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'Qwen2.5-Coder-7B-Instruct-OBLITERATED' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      currentInFlight += 1;
      if (currentInFlight > maxInFlight) maxInFlight = currentInFlight;
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      const msgs = body.messages || [];
      const lastUser = [...msgs].reverse().find((m) => m.role === 'user')?.content || '';
      const hasTool = msgs.some((m) => m.role === 'tool');

      setTimeout(() => {
        currentInFlight -= 1;
        if (!hasTool && String(lastUser).includes('CREATE_AUTO_FILE')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: '',
                    tool_calls: [
                      {
                        id: 'tc_auto_1',
                        type: 'function',
                        function: {
                          name: 'write_file',
                          arguments: JSON.stringify({
                            path: 'auto_created.ts',
                            content: 'export const power = "local-gpu-full-perms";\n',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
          );
          return;
        }

        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(
            'data: ' +
              JSON.stringify({ choices: [{ delta: { content: 'Parallel GPU reply: ' } }] }) +
              '\n\n',
          );
          res.write(
            'data: ' +
              JSON.stringify({
                choices: [{ delta: { content: String(lastUser).slice(0, 140) } }],
                usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
              }) +
              '\n\n',
          );
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: `Private Solo GPU reply for: ${String(lastUser).slice(0, 40)}`,
                  },
                },
              ],
            }),
          );
        }
      }, 280);
    });
  });

  await new Promise((r) => mockGpuServer.listen(0, '127.0.0.1', r));
  const gpuPort = mockGpuServer.address().port;
  const gpuBaseUrl = `http://127.0.0.1:${gpuPort}/v1`;

  const hostProj = mkTempDir('v5-host-proj');
  const f1Mirror = mkTempDir('v5-f1-mirror');
  const f2Mirror = mkTempDir('v5-f2-mirror');
  const hostStoreDir = mkTempDir('v5-host-store');
  const f1StoreDir = mkTempDir('v5-f1-store');
  const f2StoreDir = mkTempDir('v5-f2-store');

  const mkNode = (storeDir, withLocalGpu) => {
    const s = new WorkspaceGcStore(storeDir);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: () => ({
        ollamaUrl: 'http://127.0.0.1:65530',
        lmStudioUrl: 'http://127.0.0.1:65530/v1',
        localAiUrl: withLocalGpu ? gpuBaseUrl : 'http://127.0.0.1:65530/v1',
        customOpenAiUrl: '',
        customOpenAiModel: '',
        googleCloudProject: '',
        googleOAuthClientId: '',
      }),
      getRequireSelfApproval: () => true,
      getLocalAiFullPerms: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkNode(hostStoreDir, true);
  const f1 = mkNode(f1StoreDir, false);
  const f2 = mkNode(f2StoreDir, false);

  try {
    // 1. Local GPU model is prioritized #1 ahead of cloud Gemini!
    const discovered = await discoverModels(
      { ...emptySecrets(), geminiApiKey: 'dummy' },
      {
        ollamaUrl: 'http://127.0.0.1:65530',
        lmStudioUrl: 'http://127.0.0.1:65530/v1',
        localAiUrl: gpuBaseUrl,
        customOpenAiUrl: '',
        customOpenAiModel: '',
        googleCloudProject: '',
        googleOAuthClientId: '',
      },
    );
    assert.equal(discovered[0].provider, 'local-openai');
    assert.equal(discovered[0].mention, '@local-coder');

    // 2. Persistent tunnel subdomain survives reload (same WorkspaceGcStore path!)
    const sub1 = host.store.getTunnelSubdomain();
    const reopenedStore = new WorkspaceGcStore(hostStoreDir);
    assert.equal(reopenedStore.getTunnelSubdomain(), sub1);

    // 3. Seed Host project folder + join FriendOne & FriendTwo simultaneously
    fs.writeFileSync(path.join(hostProj, 'README.md'), '# Shared Project\n');
    fs.mkdirSync(path.join(hostProj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(hostProj, 'src/app.ts'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(hostProj, '.env'), 'SECRET=never-synced\n');

    await host.fed.initialize('HostOwner');
    await f1.fed.initialize('PeerOne');
    await f2.fed.initialize('PeerTwo');

    const room = host.fed.createHostedRoom({ name: 'TeamCode', folderPath: hostProj });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await f1.fed.joinRemoteRoomByToken(invite, 'PeerOne');
    const j2 = await f2.fed.joinRemoteRoomByToken(invite, 'PeerTwo');
    f1.store.setRemoteRoomLocalFolder(j1.key, f1Mirror);
    f2.store.setRemoteRoomLocalFolder(j2.key, f2Mirror);
    await waitFor(async () => host.hub.getOnlineUserIdsForRoom(room.id).length >= 3);

    // 4. Shared File Explorer + Offline Auto Pull & Push Mirror (sensitive .env excluded!)
    const manifest = await f1.fed.fetchProjectManifest(j1.key);
    assert.ok(manifest.files.some((f) => f.path === 'src/app.ts'));
    assert.equal(manifest.files.some((f) => f.path === '.env'), false);

    const pull1 = await f1.fed.syncPullRemoteRoom(j1.key, f1Mirror);
    assert.equal(pull1.pulledCount, 2);
    assert.equal(fs.readFileSync(path.join(f1Mirror, 'src/app.ts'), 'utf8'), 'export const v = 1;\n');

    // FriendOne edits offline mirror and pushes -> Host & FriendTwo receive update!
    fs.writeFileSync(path.join(f1Mirror, 'src/app.ts'), 'export const v = 2;\n');
    const push1 = await f1.fed.syncPushRemoteRoom(j1.key, ['src/app.ts'], f1Mirror);
    assert.equal(push1.pushedCount, 1);
    assert.equal(fs.readFileSync(path.join(hostProj, 'src/app.ts'), 'utf8'), 'export const v = 2;\n');

    const pull2 = await f2.fed.syncPullRemoteRoom(j2.key, f2Mirror);
    assert.equal(fs.readFileSync(path.join(f2Mirror, 'src/app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.ok(pull2.pulledCount >= 2);

    // 5. Local AI Full Permissions: @local-coder writes file directly with zero approval stall!
    await f1.fed.sendMessage(j1.key, '@local-coder please CREATE_AUTO_FILE now');
    await waitFor(async () => fs.existsSync(path.join(hostProj, 'auto_created.ts')));
    assert.equal(
      fs.readFileSync(path.join(hostProj, 'auto_created.ts'), 'utf8'),
      'export const power = "local-gpu-full-perms";\n',
    );

    // 6. TRUE MULTI-USER CONCURRENCY: Host, FriendOne, FriendTwo trigger @local-coder simultaneously!
    maxInFlight = 0;
    await Promise.all([
      host.fed.sendMessage(room.key, '@local-coder task-alpha'),
      f1.fed.sendMessage(j1.key, '@local-coder task-beta'),
      f2.fed.sendMessage(j2.key, '@local-coder task-gamma'),
    ]);
    await waitFor(async () => {
      const msgs = host.store.listMessages(room.id).filter((m) => m.senderType === 'ai');
      return (
        msgs.some((m) => m.content.includes('task-alpha')) &&
        msgs.some((m) => m.content.includes('task-beta')) &&
        msgs.some((m) => m.content.includes('task-gamma'))
      );
    }, 6000);
    assert.ok(maxInFlight >= 2, `Expected concurrent AI calls (maxInFlight >= 2), got ${maxInFlight}`);

    // 7. Shared Host Local AI accessible privately in FriendOne's Solo AI (ZERO leak to Host's room!)
    const sharedModels = await f1.fed.fetchHostSharedLocalModels(j1.key);
    assert.ok(sharedModels.length >= 1);
    const mockShared = sharedModels.find((m) => m.model.includes(gpuBaseUrl)) || sharedModels[0];
    const soloResp = await f1.fed.proxyHostLocalAiChat(j1.key, {
      modelId: mockShared.id,
      messages: [{ role: 'user', content: 'TOP_SECRET_SOLO_QUESTION' }],
    });
    assert.match(JSON.stringify(soloResp), /Private Solo GPU reply/);
    assert.equal(
      host.store.listMessages(room.id).some((m) => m.content.includes('TOP_SECRET_SOLO_QUESTION')),
      false,
    );

    // 8. WhatsApp Communities Sub-Group management (create with description, edit, non-admin 403, leave, remove)
    const subCh = host.hub.createSubgroupChannel(
      room.id,
      host.fed.getLocalUser().id,
      'backend-squad',
      [f1.store.getJoinedRemoteRoom(j1.key).myRemoteUserId, f2.store.getJoinedRemoteRoom(j2.key).myRemoteUserId],
      'API & DB work',
    );
    assert.equal(subCh.description, 'API & DB work');
    // Non-admin/non-creator FriendTwo gets 403 trying to delete sub-group!
    await assert.rejects(() => f2.fed.deleteSubgroupChannel(j2.key, subCh.id), /Forbidden/);
    // FriendTwo CAN leave the sub-group cleanly
    await f2.fed.leaveSubgroupChannel(j2.key, subCh.id);
    assert.equal(
      host.store.getHostedRoom(room.id).channels.find((c) => c.id === subCh.id).memberIds.includes(
        f2.store.getJoinedRemoteRoom(j2.key).myRemoteUserId,
      ),
      false,
    );
    // Host (Admin/Creator) renames & then deletes sub-group cleanly
    await host.fed.updateSubgroupChannel(room.key, subCh.id, { name: 'core-api' });
    assert.equal(host.store.getHostedRoom(room.id).channels.find((c) => c.id === subCh.id).name, 'core-api');
    await host.fed.deleteSubgroupChannel(room.key, subCh.id);
    assert.equal(host.store.getHostedRoom(room.id).channels.some((c) => c.id === subCh.id), false);
    // Main #general channel CANNOT be deleted
    await assert.rejects(() => host.fed.deleteSubgroupChannel(room.key, 'general'), /cannot be removed/i);
  } finally {
    await f2.fed.shutdown();
    await f1.fed.shutdown();
    await host.fed.shutdown();
    await new Promise((r) => mockGpuServer.close(r));
    fs.rmSync(hostProj, { recursive: true, force: true });
    fs.rmSync(f1Mirror, { recursive: true, force: true });
    fs.rmSync(f2Mirror, { recursive: true, force: true });
    fs.rmSync(hostStoreDir, { recursive: true, force: true });
    fs.rmSync(f1StoreDir, { recursive: true, force: true });
    fs.rmSync(f2StoreDir, { recursive: true, force: true });
  }
});

test('9. v0.6.0: Avatar/Tooltip UI fixes, Gemini thought_signature, Local AI Vision-Safe, Duplicate IDs, Peer Shared R/W, Remote AI Stream/Error Sync & Base AI Auto-Reply', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const { runGeminiLoop, runOpenAiCompatLoop } = require('../out/ai.js');

  // 1. Verify UNDEFINEDA avatar regex bug is fixed & zero native title= tooltips remain
  const html = buildChatWebviewHtml();
  assert.doesNotMatch(html, /title="/);
  assert.match(html, /gc-tooltip/);
  assert.match(html, /drawer-open-anim/);
  const initMatch = html.match(/function initials\(name\)\s*\{[\s\S]*?\n\s{4}\}/);
  assert.ok(initMatch, 'initials() function must exist in webviewHtml');
  const evalInitials = new Function(`${initMatch[0]}; return initials;`)();
  assert.equal(evalInitials('sahaa'), 'SA');
  assert.equal(evalInitials('Aditya Saha'), 'AS');
  assert.equal(evalInitials('   '), '?');

  // 2. Verify Gemini 3.x thoughtSignature preservation on functionCall parts across multi-step tool loop
  let gemStep = 0;
  let step2SawThoughtSig = false;
  const mockGemSig = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      gemStep += 1;
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
      if (gemStep === 1) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [
                    {
                      functionCall: { name: 'list_files', args: {} },
                      thoughtSignature: 'sig_gemini3_abc123',
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }
      const contentsStr = JSON.stringify(body.contents || []);
      if (contentsStr.includes('sig_gemini3_abc123')) {
        step2SawThoughtSig = true;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Tool step 2 succeeded with thoughtSignature!' }] } }],
          }),
        );
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 400, message: 'Function call is missing a thought_signature' } }));
      }
    });
  });

  // 3. Mock local llama-server that strictly REJECTS image_url with HTTP 500 mmproj error + handles base AI auto-reply
  let localSawImageUrl = false;
  const mockLocalTextOnly = http.createServer((req, res) => {
    if (req.url === '/v1/models') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'Qwen2.5-Coder-7B-Instruct-OBLITERATED' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      if (bodyStr.includes('image_url')) {
        localSawImageUrl = true;
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'image input is not supported - hint: provide the mmproj' } }));
        return;
      }
      const body = JSON.parse(bodyStr);
      const lastUser = [...(body.messages || [])].reverse().find((m) => m.role === 'user')?.content || '';
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: `Text-only OK: ${String(lastUser).slice(0, 80)}` } }],
        }),
      );
    });
  });

  await new Promise((r) => mockGemSig.listen(0, '127.0.0.1', r));
  await new Promise((r) => mockLocalTextOnly.listen(0, '127.0.0.1', r));
  const gemPort = mockGemSig.address().port;
  const localPort = mockLocalTextOnly.address().port;
  const localUrl = `http://127.0.0.1:${localPort}/v1`;

  const hostDir = mkTempDir('v6-host');
  const f1Dir = mkTempDir('v6-f1');
  const hostProj = mkTempDir('v6-host-proj');
  const f1Share = mkTempDir('v6-f1-share');
  fs.writeFileSync(path.join(f1Share, 'notes.txt'), 'hello from FriendOne PC\n');
  fs.writeFileSync(path.join(f1Share, '.env'), 'SECRET=never-expose\n');

  const mkNode = (storeDir, withLocal) => {
    const s = new WorkspaceGcStore(storeDir);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: () => ({
        ollamaUrl: 'http://127.0.0.1:65530',
        lmStudioUrl: 'http://127.0.0.1:65530/v1',
        localAiUrl: withLocal ? localUrl : 'http://127.0.0.1:65530/v1',
        customOpenAiUrl: '',
        customOpenAiModel: '',
        googleCloudProject: '',
        googleOAuthClientId: '',
      }),
      getRequireSelfApproval: () => true,
      getLocalAiFullPerms: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkNode(hostDir, true);
  const f1 = mkNode(f1Dir, false);

  try {
    // 2. Run Gemini tool loop with thoughtSignature
    const gemRes = await runGeminiLoop({
      modelId: 'gemini-3.5-flash',
      secrets: { ...emptySecrets(), geminiApiKey: 'test-key' },
      googleCloudProject: '',
      systemPrompt: 'sys',
      history: [{ role: 'user', text: 'list files' }],
      hasFolder: true,
      invokeTool: async () => ({ ok: true, output: '["README.md"]' }),
      thoughts: [],
      onStatus: () => {},
      baseUrlOverride: `http://127.0.0.1:${gemPort}`,
    });
    assert.equal(step2SawThoughtSig, true);
    assert.match(gemRes.content, /thoughtSignature/);

    // 3. Run Local OpenAI server with PNG attachment -> strips image_url automatically, zero HTTP 500!
    const tinyPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const localRes = await runOpenAiCompatLoop({
      baseUrl: localUrl,
      apiKey: 'local',
      modelId: 'Qwen2.5-Coder-7B-Instruct-OBLITERATED',
      systemPrompt: 'sys',
      history: [
        {
          role: 'user',
          text: 'Check this screenshot please',
          attachments: [{ id: 'a1', kind: 'image', name: 'shot.png', mimeType: 'image/png', dataBase64: tinyPngB64 }],
        },
      ],
      hasFolder: false,
      invokeTool: async () => ({ ok: true, output: '' }),
      thoughts: [],
      onStatus: () => {},
    });
    assert.equal(localSawImageUrl, false);
    assert.match(localRes.content, /Image attached: shot\.png/);

    // 4. Duplicate Participant ID Prevention on rejoin using deviceId (even without existingUserId!)
    await host.fed.initialize('HostOwner');
    await f1.fed.initialize('FriendOne');
    const room = host.fed.createHostedRoom({ name: 'SyncV6', folderPath: hostProj });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await f1.fed.joinRemoteRoomByToken(invite, 'FriendOne');
    const roomSecret = decodeInviteToken(invite).s;
    const f1DeviceId = f1.fed.getLocalUser().deviceId || f1.fed.getLocalUser().id;
    assert.ok(f1DeviceId);
    const rejoinRes = await fetch(`http://127.0.0.1:${host.hub.getPort()}/api/rooms/${room.id}/join`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomSecret, name: 'FriendOne', deviceId: f1DeviceId }),
    });
    assert.equal(rejoinRes.status, 200);
    assert.equal(host.store.getHostedRoom(room.id).members.length, 2, 'Duplicate member created on deviceId rejoin!');

    // 5. Bidirectional Peer Shared Folder RPC over WS (Host lists/reads/writes FriendOne's folder; jail blocks .env & ../)
    await waitFor(async () => host.hub.getOnlineUserIdsForRoom(room.id).length >= 2);
    f1.fed.setPeerShareFolder(j1.key, { sharedFolderPath: f1Share, allowTeamPeerFs: true });
    const f1RemoteUid = f1.store.getJoinedRemoteRoom(j1.key).myRemoteUserId;
    await waitFor(async () => host.hub.getRoomPeerShares(room.id).some((s) => s.userId === f1RemoteUid));

    const peerManifest = await host.fed.fetchPeerFiles(room.key, f1RemoteUid);
    assert.ok(peerManifest.files.some((f) => f.path === 'notes.txt'));
    assert.equal(peerManifest.files.some((f) => f.path === '.env'), false);

    const peerRead = await host.fed.readPeerFile(room.key, f1RemoteUid, 'notes.txt');
    assert.equal(peerRead.content, 'hello from FriendOne PC\n');

    await host.fed.writePeerFile(room.key, f1RemoteUid, 'from_host.ts', 'export const ok = true;\n', 'utf8');
    assert.equal(fs.readFileSync(path.join(f1Share, 'from_host.ts'), 'utf8'), 'export const ok = true;\n');

    await assert.rejects(() => host.fed.readPeerFile(room.key, f1RemoteUid, '.env'));
    await assert.rejects(() => host.fed.readPeerFile(room.key, f1RemoteUid, '../secret.txt'));

    // 6. Remote AI live ai_stream WS relay + error reply visibility on Host
    const receivedStreams = [];
    host.fed.on('changed', (_roomKey, ev) => {
      if (ev && ev.type === 'message_stream') receivedStreams.push(ev);
    });
    f1.fed.sendRemoteAiStream(j1.key, {
      channelId: 'general',
      streamId: 'remote_neon_1',
      senderName: 'Gemini Neon (FriendOne)',
      text: 'Streaming live from friend PC...',
      done: false,
    });
    await waitFor(async () => receivedStreams.some((s) => s.streamId === 'remote_neon_1'));

    await f1.fed.postRemoteAiReply(j1.key, {
      channelId: 'general',
      modelId: 'agy-cli:neon',
      modelLabel: 'Gemini Neon',
      content: 'Remote Neon error: test visibility on Host',
      isError: true,
    });
    const hostMsgs = host.store.listMessages(room.id);
    assert.ok(hostMsgs.some((m) => m.content.includes('Remote Neon error: test visibility on Host')));

    // 7. #general baseModelAutoReply auto-triggers Host's @local-coder without @mention
    const localModelId = `local-openai:${localUrl}|Qwen2.5-Coder-7B-Instruct-OBLITERATED`;
    await host.hub.addAiToHostedRoom(room.id, localModelId, false);
    await host.fed.updateRoomSettings(room.key, { baseModelId: localModelId, baseModelAutoReply: true });
    await f1.fed.sendMessage(j1.key, 'Plain message in general with auto base AI');
    await waitFor(async () =>
      host.store.listMessages(room.id).some((m) => m.senderType === 'ai' && m.content.includes('Text-only OK:')),
    );
  } finally {
    await f1.fed.shutdown();
    await host.fed.shutdown();
    await new Promise((r) => mockGemSig.close(r));
    await new Promise((r) => mockLocalTextOnly.close(r));
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(f1Dir, { recursive: true, force: true });
    fs.rmSync(hostProj, { recursive: true, force: true });
    fs.rmSync(f1Share, { recursive: true, force: true });
  }
});

test('10. v0.7.0: Zero TOK0 highlighter, Rich Markdown Links, Embedded Tool Recovery, Anti-Hallucination Nudge, patch_file, Gemini 503 Retry/Fallback, Tight Mentions & Edit/Delete/Notes', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const {
    extractEmbeddedToolCalls,
    formatApiError,
    runGeminiLoop,
    runOpenAiCompatLoop,
  } = require('../out/ai.js');

  // 1. Verify full webview <script> syntax is valid + highlightCode has ZERO TOK0 / \x00 artifacts
  const html = buildChatWebviewHtml();
  const scriptMatch = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/);
  assert.ok(scriptMatch, 'Webview script tag must exist');
  assert.doesNotThrow(() => new Function(scriptMatch[1]));

  const escFn = html.match(/function esc\(str\)\s*\{[\s\S]*?\n\s{4}\}/)[0];
  const hlFn = html.match(/function highlightCode\(raw\)\s*\{[\s\S]*?\n\s{4}\}/)[0];
  const fmtInlineFn = html.match(/function formatInlineMd\(text\)\s*\{[\s\S]*?\n\s{4}\}/)[0];
  const mdFn = html.match(/function renderMarkdown\(rawText\)\s*\{[\s\S]*?\n\s{4}\}/)[0];
  const icoStub = 'function ico(name, size) { return "<svg data-ico=\'" + name + "\'></svg>"; }';
  const { highlightCode, renderMarkdown } = new Function(
    `${escFn}\n${icoStub}\n${hlFn}\n${fmtInlineFn}\n${mdFn}\nreturn { highlightCode, renderMarkdown };`,
  )();

  const pyHl = highlightCode('# comment line\nprint("Hello, World!")\n');
  assert.doesNotMatch(pyHl, /TOK\d/);
  assert.doesNotMatch(pyHl, /\x00/);
  assert.match(pyHl, /tok-com/);
  assert.match(pyHl, /tok-str/);
  assert.match(pyHl, /tok-fn/);

  // 2. Rich Markdown: file:/// links, https:// links, headings, lists, blockquotes & Save button
  const mdOut = renderMarkdown(
    '### Created\n[elloh.py](file:///tmp/elloh.py)\n- item one\n> quote line\n[Docs](https://example.com)\n```python\nprint("hi")\n```',
  );
  assert.match(mdOut, /data-open-uri="file:\/\/\/tmp\/elloh\.py"/);
  assert.match(mdOut, /data-open-ext="https:\/\/example\.com"/);
  assert.match(mdOut, /md-h3/);
  assert.match(mdOut, /<ul class="md-list">/);
  assert.match(mdOut, /md-quote/);
  assert.match(mdOut, /data-save-code=/);

  // 3. extractEmbeddedToolCalls parses <tool_call> and ```json blocks, rejects unknown tools
  const tc1 = extractEmbeddedToolCalls(
    '<tool_call>\n{"name":"write_file","arguments":{"path":"a.py","content":"print(1)"}}\n</tool_call>',
  );
  assert.equal(tc1.calls.length, 1);
  assert.equal(tc1.calls[0].name, 'write_file');
  assert.equal(tc1.calls[0].arguments.path, 'a.py');

  const tc2 = extractEmbeddedToolCalls(
    '```json\n{"name":"write_file","arguments":{"path":"elloh.py","content":"print(2)"}}\n```',
  );
  assert.equal(tc2.calls.length, 1);
  assert.equal(tc2.calls[0].arguments.path, 'elloh.py');

  const tcBad = extractEmbeddedToolCalls('```json\n{"name":"evil_hack","arguments":{"x":1}}\n```');
  assert.equal(tcBad.calls.length, 0);

  const tcCli = extractEmbeddedToolCalls(
    'Here is the command:\n```bash\nwrite_file path="example.txt" content="This is an example text file."\n```',
  );
  assert.equal(tcCli.calls.length, 1);
  assert.equal(tcCli.calls[0].name, 'write_file');
  assert.equal(tcCli.calls[0].arguments.path, 'example.txt');
  assert.equal(tcCli.calls[0].arguments.content, 'This is an example text file.');

  // 4. formatApiError produces concise 1-line human-readable errors (no raw JSON braces!)
  const cleanErr = formatApiError(
    'Gemini',
    503,
    JSON.stringify({ error: { code: 503, message: 'High demand.', status: 'UNAVAILABLE' } }),
  );
  assert.equal(cleanErr, 'Gemini error (503 UNAVAILABLE): High demand.');
  assert.doesNotMatch(cleanErr, /[{}\n]/);

  // 5. patch_file tool edits existing file and rejects non-matching old_text
  const tmpProj = mkTempDir('v7-proj');
  try {
    fs.writeFileSync(path.join(tmpProj, 'app.py'), 'def greet():\n    return "old"\n');
    const pOk = executeRoomTool(tmpProj, 'patch_file', {
      path: 'app.py',
      old_text: 'return "old"',
      new_text: 'return "new"',
    });
    assert.equal(pOk.ok, true);
    assert.match(fs.readFileSync(path.join(tmpProj, 'app.py'), 'utf8'), /return "new"/);
    const pBad = executeRoomTool(tmpProj, 'patch_file', {
      path: 'app.py',
      old_text: 'nonexistent text',
      new_text: 'nope',
    });
    assert.equal(pBad.ok, false);

    // 6. runOpenAiCompatLoop recovers ```json write_file tool call emitted in delta.content AND writes elloh.py!
    let mock1Calls = 0;
    const mockEmbedded = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        mock1Calls += 1;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const hasTool = (body.messages || []).some((m) => m.role === 'tool');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const payload = !hasTool
          ? '```json\n{"name":"write_file","arguments":{"path":"elloh.py","content":"print(\'hello\')\\n"}}\n```'
          : 'Done! Created elloh.py via write_file.';
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: payload } }] }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });

    // 7. Anti-hallucination guardrail: step 1 falsely claims "I have created elloh.py" with no tool -> nudged -> step 2 writes real file!
    let mock2Calls = 0;
    let sawVerifyNudge = false;
    const mockHalluc = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        mock2Calls += 1;
        const bodyStr = Buffer.concat(chunks).toString('utf8');
        if (bodyStr.includes('ZERO tools were executed')) sawVerifyNudge = true;
        const body = JSON.parse(bodyStr);
        const hasTool = (body.messages || []).some((m) => m.role === 'tool');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (mock2Calls === 1) {
          res.end(
            JSON.stringify({
              choices: [{ message: { role: 'assistant', content: 'I have created a new Python file named elloh.py!' } }],
            }),
          );
        } else if (!hasTool) {
          res.end(
            JSON.stringify({
              choices: [
                {
                  message: {
                    role: 'assistant',
                    content: '<tool_call>{"name":"write_file","arguments":{"path":"real_nudge.py","content":"print(42)\\n"}}</tool_call>',
                  },
                },
              ],
            }),
          );
        } else {
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Verified and saved real_nudge.py!' } }] }));
        }
      });
    });

    // 8. Gemini 503 retry + fallback across >2 models with recomputed body (no stale thinkingConfig!)
    const seenGemUrls = [];
    let sawStaleThinkingOn20 = false;
    const mockGem503 = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const u = req.url || '';
        const bStr = Buffer.concat(chunks).toString('utf8');
        seenGemUrls.push(u);
        if (u.includes('gemini-2.0-flash') && bStr.includes('thinkingConfig')) {
          sawStaleThinkingOn20 = true;
        }
        if (u.includes('gemini-2.0-flash')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'Fallback 2.0 OK!' }] } }] }));
          return;
        }
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 503, message: 'High demand spike', status: 'UNAVAILABLE' } }));
      });
    });

    // Always-503 mock for verifying clean formatted error
    const mockGemAllDown = http.createServer((_req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 503, message: 'Overloaded right now', status: 'UNAVAILABLE' } }));
    });

    await new Promise((r) => mockEmbedded.listen(0, '127.0.0.1', r));
    await new Promise((r) => mockHalluc.listen(0, '127.0.0.1', r));
    await new Promise((r) => mockGem503.listen(0, '127.0.0.1', r));
    await new Promise((r) => mockGemAllDown.listen(0, '127.0.0.1', r));

    const hostDir = mkTempDir('v7-host');
    const f1Dir = mkTempDir('v7-f1');
    const mkNode = (storeDir) => {
      const s = new WorkspaceGcStore(storeDir);
      const h = new CyberproofHostHub({
        store: s,
        preferredPort: 0,
        getSecrets: async () => emptySecrets(),
        getAiConfig: () => ({
          ollamaUrl: 'http://127.0.0.1:65530',
          lmStudioUrl: 'http://127.0.0.1:65530/v1',
          localAiUrl: 'http://127.0.0.1:65530/v1',
          customOpenAiUrl: '',
          customOpenAiModel: '',
          googleCloudProject: '',
          googleOAuthClientId: '',
        }),
        getRequireSelfApproval: () => false,
        getLocalAiFullPerms: () => true,
        isWorkspaceTrusted: () => true,
      });
      return { store: s, hub: h, fed: new FederationManager(s, h) };
    };
    const host = mkNode(hostDir);
    const f1 = mkNode(f1Dir);

    try {
      const embUrl = `http://127.0.0.1:${mockEmbedded.address().port}/v1`;
      const streamSeen = [];
      await runOpenAiCompatLoop({
        baseUrl: embUrl,
        apiKey: 'local',
        modelId: 'local-coder',
        systemPrompt: 'sys',
        history: [{ role: 'user', text: 'make elloh.py' }],
        hasFolder: true,
        invokeTool: async (n, a) => executeRoomTool(tmpProj, n, a),
        thoughts: [],
        onStatus: () => {},
        onStreamDelta: (_d, f) => streamSeen.push(f),
      });
      assert.ok(mock1Calls >= 2);
      assert.equal(fs.readFileSync(path.join(tmpProj, 'elloh.py'), 'utf8'), "print('hello')\n");
      assert.ok(streamSeen.some((s) => s.includes('Preparing tool call')));

      const halUrl = `http://127.0.0.1:${mockHalluc.address().port}/v1`;
      await runOpenAiCompatLoop({
        baseUrl: halUrl,
        apiKey: 'local',
        modelId: 'local-coder',
        systemPrompt: 'sys',
        history: [{ role: 'user', text: 'create real_nudge.py in the directory' }],
        hasFolder: true,
        invokeTool: async (n, a) => executeRoomTool(tmpProj, n, a),
        thoughts: [],
        onStatus: () => {},
      });
      assert.equal(sawVerifyNudge, true);
      assert.equal(fs.readFileSync(path.join(tmpProj, 'real_nudge.py'), 'utf8'), 'print(42)\n');

      const gemRes = await runGeminiLoop({
        modelId: 'gemini-3.5-flash',
        secrets: { ...emptySecrets(), geminiApiKey: 'k' },
        googleCloudProject: '',
        systemPrompt: 'sys',
        history: [{ role: 'user', text: 'hello' }],
        hasFolder: false,
        invokeTool: async () => ({ ok: true, output: '' }),
        thoughts: [],
        onStatus: () => {},
        baseUrlOverride: `http://127.0.0.1:${mockGem503.address().port}`,
        retryDelayMs: 10,
      });
      assert.equal(gemRes.content, 'Fallback 2.0 OK!');
      assert.equal(sawStaleThinkingOn20, false, 'gemini-2.0-flash must NOT receive stale thinkingConfig');
      assert.ok(seenGemUrls.length >= 4);

      await assert.rejects(
        () =>
          runGeminiLoop({
            modelId: 'gemini-3.5-flash',
            secrets: { ...emptySecrets(), geminiApiKey: 'k' },
            googleCloudProject: '',
            systemPrompt: 'sys',
            history: [{ role: 'user', text: 'hello' }],
            hasFolder: false,
            invokeTool: async () => ({ ok: true, output: '' }),
            thoughts: [],
            onStatus: () => {},
            baseUrlOverride: `http://127.0.0.1:${mockGemAllDown.address().port}`,
            retryDelayMs: 10,
          }),
        /^Error: Gemini error \(503 UNAVAILABLE\): Overloaded right now$/,
      );

      // 9. Tight mention detection, Edit (sender-only), Delete (sender/admin) & Shared Notes
      await host.fed.initialize('OwnerV7');
      await f1.fed.initialize('PeerV7');
      const room = host.fed.createHostedRoom({ name: 'PolishV7', folderPath: tmpProj });
      const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
      const j1 = await f1.fed.joinRemoteRoomByToken(invite, 'PeerV7');

      host.store.addAiModelToRoom(room.id, {
        id: `local-openai:${embUrl}|local-coder`,
        provider: 'local-openai',
        model: `${embUrl}|local-coder`,
        label: 'Local Coder',
        mention: '@local-coder',
        ready: true,
        note: 'test',
      });
      const tight = await host.hub.postMessageAsUser(
        room.id,
        host.fed.getLocalUser().id,
        'called elloh.py@local make a new file',
      );
      assert.equal(tight.aiTriggered, true, 'Tight mention elloh.py@local must trigger @local-coder');

      const emailMsg = await host.hub.postMessageAsUser(
        room.id,
        host.fed.getLocalUser().id,
        'email me at test@local.com please',
      );
      assert.equal(emailMsg.aiTriggered, false, 'Email address test@local.com must NOT trigger @local-coder');

      const hostMsg = await host.fed.sendMessage(room.key, 'Original host text');
      const edited = await host.fed.editMessage(room.key, hostMsg.id, 'Edited host text');
      assert.equal(edited.content, 'Edited host text');
      assert.ok(edited.editedAt);

      // Non-admin PeerV7 gets 403 trying to edit OR delete Owner's message
      await assert.rejects(() => f1.fed.editMessage(j1.key, hostMsg.id, 'Hijacked'), /Forbidden/);
      await assert.rejects(() => f1.fed.deleteMessage(j1.key, hostMsg.id), /Forbidden/);

      // PeerV7 CAN edit & delete their own message
      const peerMsg = await f1.fed.sendMessage(j1.key, 'Peer msg');
      await waitFor(async () => host.store.listMessages(room.id).some((m) => m.content === 'Peer msg'));
      const savedPeerMsg = host.store.listMessages(room.id).find((m) => m.content === 'Peer msg');
      const peerEdited = await f1.fed.editMessage(j1.key, savedPeerMsg.id, 'Peer msg v2');
      assert.equal(peerEdited.content, 'Peer msg v2');
      await f1.fed.deleteMessage(j1.key, savedPeerMsg.id);
      assert.equal(host.store.listMessages(room.id).some((m) => m.id === savedPeerMsg.id), false);

      // Shared AI Project Notes saved via updateRoomSettings
      await host.fed.updateRoomSettings(room.key, { notes: 'Always use TypeScript strict mode.' });
      assert.equal(host.store.getHostedRoom(room.id).notes, 'Always use TypeScript strict mode.');
      assert.ok(peerMsg);
    } finally {
      await f1.fed.shutdown();
      await host.fed.shutdown();
      await new Promise((r) => mockEmbedded.close(r));
      await new Promise((r) => mockHalluc.close(r));
      await new Promise((r) => mockGem503.close(r));
      await new Promise((r) => mockGemAllDown.close(r));
      fs.rmSync(hostDir, { recursive: true, force: true });
      fs.rmSync(f1Dir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpProj, { recursive: true, force: true });
  }
});

test('11. v0.8.0: Enter Autocomplete Selection, Antigravity Model+Usage Dropdown, Ambient Snow & Zero Emojis', () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const html = buildChatWebviewHtml();

  // 1. Webview <script> parses cleanly with zero syntax errors
  const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scriptMatches.length >= 1, 'Expected inline <script> in webview HTML');
  const scriptSrc = scriptMatches.map((m) => m[1]).join('\n');
  assert.doesNotThrow(() => new Function(scriptSrc), 'Webview inline JS must parse with zero syntax errors');

  // 2. applyAutocomplete exists & works when selecting @local -> @local-coder
  assert.match(scriptSrc, /function applyAutocomplete\s*\(/, 'applyAutocomplete must be defined in webview script');
  const fnMatch = scriptSrc.match(/function applyAutocomplete\s*\([\s\S]*?\n\s{4}\}/);
  assert.ok(fnMatch, 'Expected applyAutocomplete function body');
  let capturedDraft = '';
  const fakeBox = { innerHTML: '<div>popup</div>' };
  const fakeTa = {
    value: '@local',
    selectionStart: 6,
    selectionEnd: 6,
    scrollHeight: 40,
    style: { height: '' },
    focus() {},
    setSelectionRange(a, b) {
      this.selectionStart = a;
      this.selectionEnd = b;
    },
  };
  const applyFn = new Function(
    'initItems',
    'fakeDoc',
    'setDraft',
    `let acItems = initItems; let acIdx = 0; let acTriggerStart = 0; let draftText = '@local';
     const document = fakeDoc;
     function runSlashCommand() {}
     ${fnMatch[0]}
     return (ta, idx) => { applyAutocomplete(ta, idx); setDraft(draftText); return { value: ta.value, sel: ta.selectionStart, remaining: acItems.length, boxHtml: fakeDoc.getElementById('acContainer').innerHTML }; };`,
  );
  const runner = applyFn(
    [{ kind: 'model', mention: '@local-coder', label: 'Local GPU · local-coder' }],
    { getElementById: (id) => (id === 'acContainer' ? fakeBox : null) },
    (v) => { capturedDraft = v; },
  );
  const res = runner(fakeTa, 0);
  assert.equal(res.value, '@local-coder ');
  assert.equal(capturedDraft, '@local-coder ');
  assert.equal(res.sel, '@local-coder '.length);
  assert.equal(res.remaining, 0);
  assert.equal(res.boxHtml, '');

  // 3. Antigravity Model+Usage dropdown, Ambient Snow & collapsible tool trace markup/classes
  for (const token of [
    'id="gc-snow"',
    'model-picker-btn',
    'agy-model-pop',
    'agy-usage-pop',
    'tool-trace',
    'btnToggleSnow',
    'btnModelPicker',
    'setupAntigravitySnow',
    'getReadyModelsForDropdown',
  ]) {
    assert.ok(html.includes(token), `Expected "${token}" in v0.8.0 webview HTML`);
  }

  // 4. Zero raw emoji glyphs anywhere in src/*.ts AND in generated webview HTML
  const emojiRe = /[\p{Extended_Pictographic}\u2600-\u27BF]/gu;
  const srcDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const srcHits = [];
  for (const f of fs.readdirSync(srcDir).filter((x) => x.endsWith('.ts'))) {
    const content = fs.readFileSync(path.join(srcDir, f), 'utf8');
    const found = content.match(emojiRe);
    if (found) srcHits.push(`${f}: ${found.join('')}`);
  }
  assert.deepEqual(srcHits, [], `Found raw emojis in src/: ${srcHits.join(', ')}`);
  const htmlEmojiHits = html.match(emojiRe) || [];
  assert.deepEqual(htmlEmojiHits, [], `Found raw emojis in generated webview HTML: ${htmlEmojiHits.join('')}`);

  // 5. Double-escaped regex in data-pick-model-id handler (no broken \s* in template literal)
  assert.match(scriptSrc, /cur\.replace\(\/\^@\[a-zA-Z0-9\._-\]\+\\s\*\/,\s*''\)/);
});

test('12. v0.9.0: No Popover Blink (Zero backdrop-filter), Composer Snow Drift, Smart Code Picker & Avatar Sync', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const { sanitizeAvatarDataUrl, sanitizeAvatarUrl } = require('../out/store.js');

  const html = buildChatWebviewHtml();

  // 1. Popover blink fix: NO backdrop-filter anywhere in webview CSS + one-shot .pop-open-anim
  assert.equal(html.includes('backdrop-filter'), false, 'backdrop-filter must be removed to prevent compositor blinking over snow canvas');
  assert.ok(html.includes('pop-open-anim'), 'Expected one-shot pop-open-anim class');
  assert.ok(html.includes('lastAgySig'), 'Expected agyStatus dedupe signature');

  // 2. Accumulating snow drift on composer box (Antigravity continuous bumpy texture)
  for (const tok of ['id="gc-snow-pile"', 'addSnowAt', 'relaxDrift', 'drawSnowPile', 'seedInitialDrift', 'edgeCornerTaper', 'agy-tier-pop', 'groupReadyModelsByFamily', 'btnClearModelInline']) {
    assert.ok(html.includes(tok), `Expected "${tok}" for composer snow & effort tier picker`);
  }

  // 3. Profile picture UI + avatar sanitizer security
  for (const tok of ['btnSyncGoogleAvatar', 'btnUploadAvatar', 'renderUserAvatar', 'avatar-img']) {
    assert.ok(html.includes(tok), `Expected "${tok}" for Google/custom PFP sync`);
  }
  assert.equal(sanitizeAvatarUrl('javascript:alert(1)'), undefined);
  assert.equal(sanitizeAvatarUrl('http://insecure.example.com/a.png'), undefined);
  assert.equal(sanitizeAvatarUrl('https://lh3.googleusercontent.com/a/foo=s96-c'), 'https://lh3.googleusercontent.com/a/foo=s96-c');
  assert.equal(sanitizeAvatarDataUrl('data:image/svg+xml;base64,AAAA'), undefined);
  const validPng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  assert.equal(sanitizeAvatarDataUrl(validPng), validPng);

  // 4. Live avatar sync over HTTP + WebSocket between peer & host
  const hostDir = mkTempDir('v9-host');
  const f1Dir = mkTempDir('v9-f1');
  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkFed = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };
  const host = mkFed(hostDir);
  const f1 = mkFed(f1Dir);
  try {
    await host.fed.initialize('OwnerV9');
    await f1.fed.initialize('PeerV9');
    const room = host.fed.createHostedRoom({ name: 'AvatarGC' });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await f1.fed.joinRemoteRoomByToken(invite, 'PeerV9');
    const rec1 = f1.store.getJoinedRemoteRoom(j1.key);

    await f1.fed.syncMyAvatarToAllRooms({ avatarDataUrl: validPng });
    await waitFor(async () => {
      const u = host.store.getUser(rec1.myRemoteUserId);
      return u && u.avatarDataUrl === validPng;
    });
    const hostSummary = host.hub.getHostedRoomSummary(room.id);
    const peerProf = hostSummary.memberProfiles.find((p) => p.id === rec1.myRemoteUserId);
    assert.equal(peerProf.avatarDataUrl, validPng);
  } finally {
    await f1.fed.shutdown();
    await host.fed.shutdown();
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(f1Dir, { recursive: true, force: true });
  }
});

test('13. v0.9.2: Persistent Chat Memory, Multi-User File Edit & Delete Sync, Preferred Model Routing & Inline Effort Picker', async () => {
  const { buildAgyGroundedPrompt } = require('../out/ai.js');
  const { buildProjectManifest, diffProjectManifests } = require('../out/syncEngine.js');
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');

  // 1. Persistent channel memory survives store reload & grounds Antigravity prompts
  const memDir = mkTempDir('v92-mem');
  try {
    const s1 = new WorkspaceGcStore(memDir);
    const msgs = [];
    for (let i = 1; i <= 30; i += 1) {
      msgs.push({
        id: `m_${i}`,
        roomId: 'r1',
        channelId: 'general',
        senderType: i % 2 === 0 ? 'ai' : 'human',
        senderId: i % 2 === 0 ? 'agy' : 'u1',
        senderName: i % 2 === 0 ? 'Gemini Neon' : 'Alice',
        content: `Turn ${i}: decided to use port 8088 for backend service.`,
        createdAt: new Date().toISOString(),
      });
    }
    const mem = s1.refreshChannelMemoryFromMessages('r1:general', msgs, 24);
    assert.ok(mem.summary.includes('port 8088'), 'Older messages must be rolled into persistent summary');
    s1.recordFileFact('r1:general', { path: 'src/server.ts', action: 'edited', by: 'Gemini Neon' });
    s1.setAgyConversationId('r1:general', 'agy-cli:gemini-4-neon-high', 'conv_abc_123');

    // Reload store from disk and verify memory persisted
    const s2 = new WorkspaceGcStore(memDir);
    const reloaded = s2.getChannelMemory('r1:general');
    assert.ok(reloaded.summary.includes('port 8088'));
    assert.equal(reloaded.fileFacts.some((f) => f.path === 'src/server.ts' && f.action === 'edited'), true);
    assert.equal(s2.getAgyConversationId('r1:general', 'agy-cli:gemini-4-neon-high'), 'conv_abc_123');

    const grounded = buildAgyGroundedPrompt({
      roomName: 'CoreApp',
      folderPath: memDir,
      branchName: 'main',
      notes: 'Use strict TypeScript.',
      modelLabel: 'Gemini Neon (High)',
      messages: msgs,
      catchUpMode: false,
      channelMemory: reloaded,
    });
    assert.ok(grounded.includes('Earlier Conversation Memory'));
    assert.ok(grounded.includes('src/server.ts'));
    assert.ok(grounded.includes('Use strict TypeScript.'));
  } finally {
    fs.rmSync(memDir, { recursive: true, force: true });
  }

  // 2. Multi-user file diffing & full create/edit/delete sync across Host <-> Peer 1 <-> Peer 2
  const hostStoreDir = mkTempDir('v92-hstore');
  const p1StoreDir = mkTempDir('v92-p1store');
  const p2StoreDir = mkTempDir('v92-p2store');
  const hostProj = mkTempDir('v92-hproj');
  const p1Mirror = mkTempDir('v92-p1mir');
  const p2Mirror = mkTempDir('v92-p2mir');

  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkNode = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => false,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };
  const host = mkNode(hostStoreDir);
  const p1 = mkNode(p1StoreDir);
  const p2 = mkNode(p2StoreDir);

  try {
    fs.writeFileSync(path.join(hostProj, 'app.ts'), 'export const v = 1;\n');
    fs.writeFileSync(path.join(hostProj, 'obsolete.ts'), 'export const old = true;\n');

    await host.fed.initialize('HostV92');
    await p1.fed.initialize('PeerOne');
    await p2.fed.initialize('PeerTwo');
    const room = host.fed.createHostedRoom({ name: 'SyncAllV92', folderPath: hostProj });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const j1 = await p1.fed.joinRemoteRoomByToken(invite, 'PeerOne');
    const j2 = await p2.fed.joinRemoteRoomByToken(invite, 'PeerTwo');
    p1.store.setRemoteRoomLocalFolder(j1.key, p1Mirror);
    p2.store.setRemoteRoomLocalFolder(j2.key, p2Mirror);

    // Initial pull for both peers
    await p1.fed.syncPullRemoteRoom(j1.key);
    await p2.fed.syncPullRemoteRoom(j2.key);
    assert.equal(fs.readFileSync(path.join(p1Mirror, 'app.ts'), 'utf8'), 'export const v = 1;\n');
    assert.equal(fs.existsSync(path.join(p2Mirror, 'obsolete.ts')), true);

    // PeerOne edits app.ts, creates new.ts, and deletes obsolete.ts -> diff + push -> Host & PeerTwo both get ALL changes!
    const before = buildProjectManifest(p1Mirror, j1.key, 1);
    fs.writeFileSync(path.join(p1Mirror, 'app.ts'), 'export const v = 2;\n');
    fs.writeFileSync(path.join(p1Mirror, 'new.ts'), 'export const added = true;\n');
    fs.unlinkSync(path.join(p1Mirror, 'obsolete.ts'));
    const after = buildProjectManifest(p1Mirror, j1.key, 1);
    const diff = diffProjectManifests(before, after);
    assert.deepEqual(diff.added, ['new.ts']);
    assert.deepEqual(diff.modified, ['app.ts']);
    assert.deepEqual(diff.deleted, ['obsolete.ts']);

    const pushRes = await p1.fed.syncPushRemoteRoom(j1.key, [...diff.added, ...diff.modified], undefined, diff.deleted);
    assert.equal(pushRes.pushedCount, 2);
    assert.equal(pushRes.deletedCount, 1);
    assert.equal(fs.readFileSync(path.join(hostProj, 'app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.equal(fs.existsSync(path.join(hostProj, 'new.ts')), true);
    assert.equal(fs.existsSync(path.join(hostProj, 'obsolete.ts')), false);

    // PeerTwo pulls and gets updated app.ts, new.ts, AND deletion of obsolete.ts!
    const p2Pull = await p2.fed.syncPullRemoteRoom(j2.key);
    assert.equal(p2Pull.pulledCount, 2);
    assert.equal(p2Pull.deletedCount, 1);
    assert.equal(fs.readFileSync(path.join(p2Mirror, 'app.ts'), 'utf8'), 'export const v = 2;\n');
    assert.equal(fs.existsSync(path.join(p2Mirror, 'new.ts')), true);
    assert.equal(fs.existsSync(path.join(p2Mirror, 'obsolete.ts')), false);

    // 3. Webview HTML includes inline effort picker, grouped messages, zero backdrop-filter, valid JS
    const html = buildChatWebviewHtml();
    assert.ok(html.includes('btnEffortPicker'));
    assert.ok(html.includes('effort-picker-btn'));
    assert.ok(html.includes('msg-row.grouped'));
    assert.ok(html.includes('btnNotifications'));
    assert.ok(html.includes('btnMarkAllRead'));
    assert.equal(html.includes('backdrop-filter'), false);
    const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.doesNotThrow(() => new Function(scriptMatches.map((m) => m[1]).join('\n')));
  } finally {
    await p2.fed.shutdown();
    await p1.fed.shutdown();
    await host.fed.shutdown();
    fs.rmSync(hostStoreDir, { recursive: true, force: true });
    fs.rmSync(p1StoreDir, { recursive: true, force: true });
    fs.rmSync(p2StoreDir, { recursive: true, force: true });
    fs.rmSync(hostProj, { recursive: true, force: true });
    fs.rmSync(p1Mirror, { recursive: true, force: true });
    fs.rmSync(p2Mirror, { recursive: true, force: true });
  }
});

test('14. v0.9.3: Mini Snowplow Truck, Reworked Geometric XC Logo & Full Cross-GC Solo AI Context', () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const { buildCrossGroupSoloContext } = require('../out/ai.js');

  // 1. Cross-GC Solo AI Context includes active room (#general + sub-groups + pins + notes) AND all other GCs
  const ctx = buildCrossGroupSoloContext({
    activeRoomKey: 'local:r_alpha',
    rooms: [
      {
        key: 'remote:r_beta',
        name: 'BetaOps',
        kind: 'remote',
        projectTag: 'Infra',
        folderPath: '/tmp/beta',
        branchName: 'prod',
        notes: 'Deploy only on Fridays.',
        members: ['Pradyumna', 'Aditya'],
        channels: ['general', 'deployments'],
        messages: [
          {
            id: 'm_b1',
            roomId: 'r_beta',
            channelId: 'deployments',
            senderType: 'human',
            senderId: 'u2',
            senderName: 'Aditya',
            content: 'Switched Redis port to 6380 in staging.',
            createdAt: new Date().toISOString(),
          },
        ],
      },
      {
        key: 'local:r_alpha',
        name: 'AlphaApp',
        kind: 'hosted',
        projectTag: 'Frontend',
        folderPath: '/tmp/alpha',
        branchName: 'main',
        notes: 'Use strict TypeScript.',
        members: ['Pradyumna', 'Riya'],
        channels: ['general', 'backend'],
        messages: [
          {
            id: 'm_a1',
            roomId: 'r_alpha',
            channelId: 'general',
            senderType: 'human',
            senderId: 'u1',
            senderName: 'Pradyumna',
            content: 'Auth middleware needs rate limiting.',
            pinned: true,
            createdAt: new Date().toISOString(),
          },
          {
            id: 'm_a2',
            roomId: 'r_alpha',
            channelId: 'backend',
            senderType: 'ai',
            senderId: 'ai1',
            senderName: 'Gemini Neon',
            content: 'Added token bucket in src/rateLimit.ts',
            toolEvents: [{ tool: 'write_file', ok: true }],
            createdAt: new Date().toISOString(),
          },
        ],
      },
    ],
  });

  // Active room appears before other rooms
  assert.ok(ctx.indexOf('[ACTIVE GC] #AlphaApp') >= 0);
  assert.ok(ctx.indexOf('#BetaOps') > ctx.indexOf('[ACTIVE GC] #AlphaApp'));
  assert.ok(ctx.includes('Auth middleware needs rate limiting.'));
  assert.ok(ctx.includes('[#backend | Gemini Neon [tools: write_file]]'));
  assert.ok(ctx.includes('Switched Redis port to 6380 in staging.'));
  assert.ok(ctx.includes('Deploy only on Fridays.'));
  assert.ok(ctx.includes('Use strict TypeScript.'));

  // 2. Red slow snowplow truck + auto-@mention fix + @teammate + jump-to-quote + /diff & /git + valid JS
  const html = buildChatWebviewHtml();
  for (const tok of [
    'isSnowFull',
    'drawSnowplowTruck',
    'updateAndDrawSpray',
    'FULL_THRESHOLD',
    'Full context synced across',
    'baseSpeed: 0.58',
    '#dc2626',
    'data-jump-msg',
    'msg-jump-highlight',
    'insertGitSnippet',
    'isTeammate',
  ]) {
    assert.ok(html.includes(tok), `Expected "${tok}" in v0.9.4 webview HTML`);
  }
  const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.doesNotThrow(() => new Function(scriptMatches.map((m) => m[1]).join('\n')));

  // 3. Impactful geometric Activity Bar logo (no chunky rect, clean monochrome currentColor paths)
  const logoPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'xc-logo.svg');
  const logoSvg = fs.readFileSync(logoPath, 'utf8');
  assert.equal(logoSvg.includes('<rect'), false, 'Logo should not use the old chunky chat-bubble box');
  assert.ok(logoSvg.includes('<path'), 'Logo should include crisp geometric vector paths');
  assert.ok(logoSvg.includes('currentColor'), 'Logo must inherit VS Code Activity Bar icon color');
});

test('15. v0.9.5: Force Stop Processes, Stuck Peer Approval Cancel & Future-Tense Save-Log Guardrail', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const { runOpenAiCompatLoop } = require('../out/ai.js');

  // 1. Webview includes Force Stop button, stuck-approval cancel button, and /stop slash command
  const html = buildChatWebviewHtml();
  for (const tok of ['btnForceStopAll', 'data-cancel-appr', "mention: '/stop'", 'forceStopAll']) {
    assert.ok(html.includes(tok), `Expected "${tok}" in v0.9.5 webview HTML`);
  }

  // 2. Future-tense "Sure, I'll write general.log..." with code block triggers nudge & executes write_file!
  let stepCount = 0;
  const mockLocal = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      stepCount += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (stepCount === 1) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: 'Sure, I\'ll write the general.log file with the latest messages. Here\'s the content:\n```code\nhello log\n```',
                },
              },
            ],
          }),
        );
      } else if (stepCount === 2) {
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '<tool_call>\n{"name": "write_file", "arguments": {"path": "general.log", "content": "saved real log"}}\n</tool_call>',
                },
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Saved general.log.' } }],
          }),
        );
      }
    });
  });
  await new Promise((r) => mockLocal.listen(0, '127.0.0.1', r));
  const written = [];
  try {
    const port = mockLocal.address().port;
    const out = await runOpenAiCompatLoop({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: '',
      modelId: 'local-coder',
      systemPrompt: 'sys',
      history: [{ role: 'user', text: '@local-coder write the general.log for me first' }],
      hasFolder: true,
      invokeTool: async (name, args) => {
        written.push({ name, args });
        return { ok: true, output: 'Wrote general.log' };
      },
      thoughts: [],
      onStatus: () => {},
    });
    assert.equal(written.length, 1);
    assert.equal(written[0].name, 'write_file');
    assert.equal(written[0].args.path, 'general.log');
    assert.equal(out.content, 'Saved general.log.');
  } finally {
    await new Promise((r) => mockLocal.close(r));
  }

  // 3. forceStopRoomProcesses cancels stuck pending peer approvals immediately
  const hostDir = mkTempDir('v95-host');
  const s = new WorkspaceGcStore(hostDir);
  const h = new CyberproofHostHub({
    store: s,
    preferredPort: 0,
    getSecrets: async () => emptySecrets(),
    getAiConfig: () => ({
      ollamaUrl: 'http://127.0.0.1:65530',
      lmStudioUrl: 'http://127.0.0.1:65530/v1',
      customOpenAiUrl: '',
      customOpenAiModel: '',
      googleCloudProject: '',
    }),
    getRequireSelfApproval: () => true,
    isWorkspaceTrusted: () => true,
  });
  const fed = new FederationManager(s, h);
  try {
    await fed.initialize('OwnerV95');
    const room = fed.createHostedRoom({ name: 'ForceStopGC' });
    const fakeAppr = s.createApproval(room.id, {
      channelId: 'general',
      modelLabel: 'Local Coder',
      triggeredByUserId: fed.getLocalUser().id,
      triggeredByName: 'OwnerV95',
      targetUserId: 'peer_offline',
      targetName: 'sahaa',
      toolName: 'write_file',
      toolArgs: { path: 'general.log', content: '' },
      previewDiff: 'write general.log',
    });
    assert.equal(s.listApprovals(room.id).filter((a) => a.status === 'pending').length, 1);
    const stopRes = await fed.forceStopRoom(room.key);
    assert.equal(stopRes.cancelledApprovals, 1);
    assert.equal(s.listApprovals(room.id).find((a) => a.id === fakeAppr.id).status, 'denied');
  } finally {
    await fed.shutdown();
    fs.rmSync(hostDir, { recursive: true, force: true });
  }
});

test('16. v0.9.6: Permanent Joined Groups (Offline Snapshot + .bak Crash Recovery) & GitHub Auto-Updater', async () => {
  const {
    compareSemver,
    parseLatestReleasePayload,
    checkLatestGithubRelease,
  } = require('../out/autoUpdater.js');

  // 1. Joined remote group survives full shutdown + restart EVEN WHEN HOST IS OFFLINE!
  const hostDir = mkTempDir('v96-host');
  const peerDir = mkTempDir('v96-peer');
  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkNode = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkNode(hostDir);
  const peer1 = mkNode(peerDir);
  let peer2 = null;

  try {
    await host.fed.initialize('HostV96');
    await peer1.fed.initialize('PeerV96');
    const room = host.fed.createHostedRoom({ name: 'PermanentSquad' });
    await host.fed.sendMessage(room.key, 'Welcome to PermanentSquad!');

    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const joined = await peer1.fed.joinRemoteRoomByToken(invite, 'PeerV96');
    assert.equal(joined.name, 'PermanentSquad');

    // Shut down BOTH Host AND Peer (simulating closing VS Code while Host goes offline)
    await peer1.fed.shutdown();
    await host.fed.shutdown();

    // Corrupt primary state JSON to verify automatic .bak recovery!
    const primaryPath = path.join(peerDir, 'workspace-gc-state.json');
    const bakPath = `${primaryPath}.bak`;
    assert.equal(fs.existsSync(bakPath), true, 'Expected .bak backup file to exist');
    fs.writeFileSync(primaryPath, '{corrupted json!!!', 'utf8');

    // Restart Peer fresh while Host is STILL OFFLINE
    peer2 = mkNode(peerDir);
    await peer2.fed.initialize('PeerV96');
    const roomsAfterRestart = peer2.fed.listAllRooms();
    const persisted = roomsAfterRestart.find((r) => r.name === 'PermanentSquad');
    assert.ok(persisted, 'Joined group must stay permanent after VS Code restart & recovery');

    const offlineBundle = await peer2.fed.getRoomBundle(persisted.key, false);
    assert.ok(offlineBundle, 'Offline cached bundle must be available immediately');
    assert.ok(
      offlineBundle.messages.some((m) => m.content.includes('Welcome to PermanentSquad!')),
      'Cached messages must remain visible even while Host is offline',
    );
  } finally {
    if (peer2) await peer2.fed.shutdown();
    await peer1.fed.shutdown().catch(() => {});
    await host.fed.shutdown().catch(() => {});
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(peerDir, { recursive: true, force: true });
  }

  // 2. GitHub Auto-Updater semver comparison & latest release check
  assert.equal(compareSemver('0.9.6', '0.9.5'), 1);
  assert.equal(compareSemver('v1.0.0', '0.9.9'), 1);
  assert.equal(compareSemver('0.9.6', '0.9.6'), 0);
  assert.equal(compareSemver('0.9.4', '0.9.6'), -1);

  const parsed = parseLatestReleasePayload(
    {
      tag_name: 'v0.9.7',
      name: 'Workspace (XC) v0.9.7',
      html_url: 'https://github.com/SniperScript/workspace-gc-vscode/releases/tag/v0.9.7',
      published_at: '2026-12-26T10:00:00Z',
      assets: [
        {
          name: 'workspace-gc-0.9.7.vsix',
          browser_download_url: 'https://github.com/SniperScript/workspace-gc-vscode/releases/download/v0.9.7/workspace-gc-0.9.7.vsix',
          size: 560000,
        },
      ],
    },
    '0.9.6',
  );
  assert.ok(parsed);
  assert.equal(parsed.hasUpdate, true);
  assert.equal(parsed.latestVersion, '0.9.7');
  assert.equal(parsed.vsixName, 'workspace-gc-0.9.7.vsix');

  const mockGh = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        tag_name: 'v0.9.8',
        name: 'Workspace (XC) v0.9.8',
        html_url: 'https://github.com/SniperScript/workspace-gc-vscode/releases/tag/v0.9.8',
        assets: [
          {
            name: 'workspace-gc-0.9.8.vsix',
            browser_download_url: 'https://github.com/SniperScript/workspace-gc-vscode/releases/download/v0.9.8/workspace-gc-0.9.8.vsix',
            size: 570000,
          },
        ],
      }),
    );
  });
  await new Promise((r) => mockGh.listen(0, '127.0.0.1', r));
  try {
    const info = await checkLatestGithubRelease({
      repo: 'SniperScript/workspace-gc-vscode',
      currentVersion: '0.9.6',
      apiBaseUrl: `http://127.0.0.1:${mockGh.address().port}`,
    });
    assert.ok(info);
    assert.equal(info.hasUpdate, true);
    assert.equal(info.latestVersion, '0.9.8');
  } finally {
    await new Promise((r) => mockGh.close(r));
  }
});

test('17. v0.9.7: Impactful Icon, Go Live HTTP/2 Auto-Reconnect, Local AI #general Forced Tool Calling & Unified +/Join Drawers', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');
  const { runOpenAiCompatLoop } = require('../out/ai.js');

  // 1. Deduplicated topbar (+ New and Join removed from inner topbar, while empty-state & openDrawer remain!)
  const html = buildChatWebviewHtml();
  assert.equal(html.includes('data-drawer="create">+ New</button>'), false, 'Duplicate inner + New button must be removed');
  assert.equal(html.includes('data-drawer="join">Join</button>'), false, 'Duplicate inner Join button must be removed');
  assert.ok(html.includes("msg.type === 'openDrawer'"), 'Title-bar + and Join icons must open comfortable in-chat drawers');
  assert.ok(html.includes('prefillJoinToken'), 'Join drawer must support auto-prefilling clipboard invite token');
  const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.doesNotThrow(() => new Function(scriptMatches.map((m) => m[1]).join('\n')));

  // 2. Local AI #general read hallucination triggers guardrail nudge & executes read_file (with safe tool_choice=auto)!
  let reqNum = 0;
  const mockLocal = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      reqNum += 1;
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      assert.equal(body.tool_choice, 'auto', 'Must stay on tool_choice=auto to avoid llama-server GBNF infinite loops');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (reqNum === 1) {
        // First try: model hallucinates file contents without calling read_file
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'I checked general.log and it looks empty.' } }],
          }),
        );
      } else if (reqNum === 2) {
        // After guardrail nudge: model emits real read_file tool call!
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '<tool_call>\n{"name": "read_file", "arguments": {"path": "general.log"}}\n</tool_call>',
                },
              },
            ],
          }),
        );
      } else {
        res.end(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'general.log contains: hello world' } }],
          }),
        );
      }
    });
  });
  await new Promise((r) => mockLocal.listen(0, '127.0.0.1', r));
  const invoked = [];
  try {
    const port = mockLocal.address().port;
    const out = await runOpenAiCompatLoop({
      baseUrl: `http://127.0.0.1:${port}/v1`,
      apiKey: '',
      modelId: 'local-coder',
      systemPrompt: 'sys',
      history: [
        { role: 'user', text: 'sahaa: random banter' },
        { role: 'user', text: '@local-coder read general.log and tell me what is inside' },
      ],
      hasFolder: true,
      invokeTool: async (name, args) => {
        invoked.push({ name, args });
        return { ok: true, output: 'hello world' };
      },
      thoughts: [],
      onStatus: () => {},
    });
    assert.equal(invoked.length, 1);
    assert.equal(invoked[0].name, 'read_file');
    assert.equal(invoked[0].args.path, 'general.log');
    assert.ok(out.content.includes('hello world'));
  } finally {
    await new Promise((r) => mockLocal.close(r));
  }

  // 3. Tunnel source includes --protocol http2, scheduleAutoReconnect, and 3-failure fault tolerance
  const tunnelSrc = fs.readFileSync(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'tunnel.ts'),
    'utf8',
  );
  assert.ok(tunnelSrc.includes("'--protocol', 'http2'"));
  assert.ok(tunnelSrc.includes('scheduleAutoReconnect'));
  assert.ok(tunnelSrc.includes('consecutiveHealthFails >= 3'));
});

test('18. v0.9.8: Universal System Local AI Auto-Detection (GGUF Magic Check, Unusable Filtering & UI)', () => {
  const { discoverLocalGgufModels, isUsableChatModelName } = require('../out/localAiRuntime.js');
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');

  const tmpModels = mkTempDir('v98-models');
  try {
    // 1. Create a real-header coder GGUF, a real-header generic chat GGUF, an unusable mmproj, an embedding GGUF, and a corrupt/fake GGUF
    fs.writeFileSync(path.join(tmpModels, 'qwen2.5-coder-7b-Q4_K_M.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]));
    fs.writeFileSync(path.join(tmpModels, 'llama-3.1-8b-instruct-Q5_K_M.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]));
    fs.writeFileSync(path.join(tmpModels, 'mmproj-model-f16.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]));
    fs.writeFileSync(path.join(tmpModels, 'nomic-embed-text-v1.5.gguf'), Buffer.concat([Buffer.from('GGUF'), Buffer.alloc(64)]));
    fs.writeFileSync(path.join(tmpModels, 'corrupt-fake.gguf'), Buffer.from('NOT_A_GGUF_FILE_0000000000'));

    const detected = discoverLocalGgufModels({
      extraDirs: [tmpModels],
      onlyExtraDirs: true,
      minBytes: 16,
      hasRuntime: true,
    });

    assert.equal(detected.length, 2, 'Only valid non-adapter chat/coding GGUFs should be detected');
    assert.equal(detected[0].name, 'qwen2.5-coder-7b-Q4_K_M', 'Coding specialist model must rank #1');
    assert.equal(detected[0].quantization, 'Q4_K_M');
    assert.equal(detected[0].usable, true);
    assert.equal(detected[1].name, 'llama-3.1-8b-instruct-Q5_K_M');

    assert.equal(isUsableChatModelName('bge-large-en-v1.5'), false);
    assert.equal(isUsableChatModelName('whisper-large-v3'), false);
    assert.equal(isUsableChatModelName('deepseek-coder-v2:16b'), true);

    // 2. Webview AI drawer includes Auto-Detected Local Models UI & Load trigger
    const html = buildChatWebviewHtml();
    assert.ok(html.includes('Auto-Detected Local Models on This PC'));
    assert.ok(html.includes('data-load-gguf'));
    const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.doesNotThrow(() => new Function(scriptMatches.map((m) => m[1]).join('\n')));
  } finally {
    fs.rmSync(tmpModels, { recursive: true, force: true });
  }
});

test('19. v0.9.9: 1-to-Many Model-to-Model @mention Delegation (Strict Depth=1 Cap), Live Coding Radar, Shared Mission Board & 0ms Optimistic UI', async () => {
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');

  // 1. Webview checks: 0ms optimistic messages, delegated badge, Live Coding Radar, Mission Board Tasks, valid JS, zero backdrop-filter
  const html = buildChatWebviewHtml();
  assert.ok(html.includes('optimisticMessages'), 'Webview must implement 0ms optimistic message rendering');
  assert.ok(html.includes('delegated-badge'), 'Webview must render Delegated by badge on delegated AI replies');
  assert.ok(html.includes('radar-bar'), 'Webview must render Live Coding Radar bar');
  assert.ok(html.includes('id="btnTasks"'), 'Webview must include Shared Mission Board Tasks button');
  assert.ok(html.includes("'/task'"), 'Webview must register /task slash command');
  assert.equal(html.includes('backdrop-filter'), false, 'Webview must never use backdrop-filter');
  const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.doesNotThrow(() => new Function(scriptMatches.map((m) => m[1]).join('\n')));

  // 2. Live 1-to-Many Model-to-Model Delegation with strict depth=1 anti-loop cap + Mission Board + Radar across Host & Peer
  const callCounts = { alpha: 0, beta: 0, gamma: 0 };
  const mockLlm = http.createServer((req, res) => {
    if (req.method === 'GET' && String(req.url || '').includes('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'alpha' }, { id: 'beta' }, { id: 'gamma' }] }));
      return;
    }
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      } catch {
        body = {};
      }
      const model = String(body.model || '');
      let reply = 'ok';
      if (model === 'alpha') {
        callCounts.alpha += 1;
        reply = 'Coordinating sprint! @beta implement the API and @gamma write the tests.';
      } else if (model === 'beta') {
        callCounts.beta += 1;
        // Attempt to chain back to @alpha and @gamma — MUST BE BLOCKED by depth=1 cap!
        reply = 'API implemented! @alpha please review and @gamma verify again.';
      } else if (model === 'gamma') {
        callCounts.gamma += 1;
        reply = 'Tests written! @beta looks solid.';
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: reply } }] }));
    });
  });
  await new Promise((r) => mockLlm.listen(0, '127.0.0.1', r));
  const llmPort = mockLlm.address().port;

  const hostDir = mkTempDir('v99-host');
  const peerDir = mkTempDir('v99-peer');
  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    localAiUrl: `http://127.0.0.1:${llmPort}/v1`,
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkFed = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => false,
      getLocalAiFullPerms: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };
  const host = mkFed(hostDir);
  const peer = mkFed(peerDir);

  try {
    await host.fed.initialize('HostLead');
    await peer.fed.initialize('PeerDev');

    const room = host.fed.createHostedRoom({ name: 'SoulSquad' });
    const baseUrl = `http://127.0.0.1:${llmPort}/v1`;
    host.store.addAiModelToRoom(room.id, {
      id: `local-openai:${baseUrl}|alpha`,
      provider: 'local-openai',
      model: `${baseUrl}|alpha`,
      label: 'Alpha Architect',
      mention: '@alpha',
      ready: true,
    });
    host.store.addAiModelToRoom(room.id, {
      id: `local-openai:${baseUrl}|beta`,
      provider: 'local-openai',
      model: `${baseUrl}|beta`,
      label: 'Beta Builder',
      mention: '@beta',
      ready: true,
    });
    host.store.addAiModelToRoom(room.id, {
      id: `local-openai:${baseUrl}|gamma`,
      provider: 'local-openai',
      model: `${baseUrl}|gamma`,
      label: 'Gamma Tester',
      mention: '@gamma',
      ready: true,
    });

    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const joined = await peer.fed.joinRemoteRoomByToken(invite, 'PeerDev');
    await waitFor(async () => host.hub.getOnlineUserIdsForRoom(room.id).length >= 2);

    // A) Trigger 1-to-Many delegation: Human -> @alpha -> (@beta + @gamma), NO depth-2 chaining!
    await host.fed.sendMessage(room.key, '@alpha coordinate the sprint', null, 'general', []);
    await waitFor(async () => {
      const msgs = host.store.listMessages(room.id).filter((m) => m.senderType === 'ai');
      return msgs.length >= 3;
    }, 8000);
    // Give 300ms grace to guarantee NO depth-2 cascade fires!
    await new Promise((r) => setTimeout(r, 300));
    const aiMsgs = host.store.listMessages(room.id).filter((m) => m.senderType === 'ai');
    assert.equal(aiMsgs.length, 3, 'Must fire exactly 1 primary + 2 delegated replies (strict depth=1 cap)');
    assert.equal(callCounts.alpha, 1, '@alpha must NOT be re-triggered by @beta');
    assert.equal(callCounts.beta, 1, '@beta must run exactly once');
    assert.equal(callCounts.gamma, 1, '@gamma must run exactly once');
    const alphaMsg = aiMsgs.find((m) => m.senderName === 'Alpha Architect');
    const betaMsg = aiMsgs.find((m) => m.senderName === 'Beta Builder');
    const gammaMsg = aiMsgs.find((m) => m.senderName === 'Gamma Tester');
    assert.ok(alphaMsg && !alphaMsg.delegatedByModel, 'Primary model message must not have delegatedByModel');
    assert.equal(betaMsg?.delegatedByModel, 'Alpha Architect');
    assert.equal(gammaMsg?.delegatedByModel, 'Alpha Architect');

    // B) Shared Mission Board CRUD synced between Host & Remote Peer
    const t1 = await host.fed.createTask(room.key, 'Ship auth middleware', '@beta', 'general');
    assert.equal(t1.status, 'todo');
    const peerTasks1 = await waitFor(async () => {
      const b = await peer.fed.getRoomBundle(joined.key, true);
      return (b.tasks || []).find((t) => t.id === t1.id);
    });
    assert.equal(peerTasks1.title, 'Ship auth middleware');
    await peer.fed.updateTask(joined.key, t1.id, { status: 'done' });
    assert.equal(host.store.listTasks(room.id).find((t) => t.id === t1.id)?.status, 'done');
    await peer.fed.deleteTask(joined.key, t1.id);
    assert.equal(host.store.listTasks(room.id).length, 0);

    // C) Live Multiplayer Coding Radar sync from Peer -> Host
    peer.fed.sendActivity(joined.key, 'src/hub.ts', 142);
    const seenRadar = await waitFor(async () => {
      const acts = host.hub.getRoomPeerActivities(room.id);
      return acts.find((a) => a.filePath === 'src/hub.ts' && a.line === 142);
    });
    assert.equal(seenRadar.userName, 'PeerDev');
    assert.equal(seenRadar.line, 142);
  } finally {
    await peer.fed.shutdown();
    await host.fed.shutdown();
    await new Promise((r) => mockLlm.close(r));
    fs.rmSync(hostDir, { recursive: true, force: true });
    fs.rmSync(peerDir, { recursive: true, force: true });
  }
});

test('20. v0.9.10: Host-Offline Continuity (Live Co-Host Failover, Multi-Peer Chat & AI, Total Offline Outbox & Auto File+Chat Sync)', async () => {
  const hostStorage = mkTempDir('v910-host-store');
  const peerBStorage = mkTempDir('v910-peerb-store');
  const peerCStorage = mkTempDir('v910-peerc-store');
  const hostProj = mkTempDir('v910-host-proj');
  const peerBProj = mkTempDir('v910-peerb-proj');
  const peerCProj = mkTempDir('v910-peerc-proj');

  fs.writeFileSync(path.join(hostProj, 'app.ts'), 'export const version = 1;\n', 'utf8');

  const cfg = () => ({
    ollamaUrl: 'http://127.0.0.1:65530',
    lmStudioUrl: 'http://127.0.0.1:65530/v1',
    customOpenAiUrl: '',
    customOpenAiModel: '',
    googleCloudProject: '',
  });
  const mkNode = (storageDir, preferredPort = 0) => {
    const store = new WorkspaceGcStore(storageDir);
    const hub = new CyberproofHostHub({
      store,
      preferredPort,
      getSecrets: async () => emptySecrets(),
      getAiConfig: cfg,
      getRequireSelfApproval: () => false,
      getLocalAiFullPerms: () => true,
      isWorkspaceTrusted: () => true,
    });
    const fed = new FederationManager(store, hub);
    return { store, hub, fed };
  };

  let host = mkNode(hostStorage, 0);
  const peerB = mkNode(peerBStorage, 0);
  const peerC = mkNode(peerCStorage, 0);

  try {
    await host.fed.initialize('HostAlice');
    await peerB.fed.initialize('PeerBob');
    await peerC.fed.initialize('PeerCharlie');

    const hostPort = host.hub.getPort();
    const room = host.fed.createHostedRoom({
      name: 'Offline-Resilient-GC',
      folderPath: hostProj,
      projectTag: 'Resilience',
    });
    host.store.updateHostedRoom(room.id, { allowPeerDirectEdit: true });

    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), hostPort);
    const joinedB = await peerB.fed.joinRemoteRoomByToken(invite, 'PeerBob');
    const joinedC = await peerC.fed.joinRemoteRoomByToken(invite, 'PeerCharlie');

    peerB.store.setRemoteRoomLocalFolder(joinedB.key, peerBProj);
    peerC.store.setRemoteRoomLocalFolder(joinedC.key, peerCProj);
    await peerB.fed.syncPullRemoteRoom(joinedB.key);
    await peerC.fed.syncPullRemoteRoom(joinedC.key);

    // Wait until Host registers both PeerBob & PeerCharlie as Backup Co-Host endpoints and broadcasts them
    await waitFor(async () => {
      const bBundle = await peerB.fed.getRoomBundle(joinedB.key, true);
      const cBundle = await peerC.fed.getRoomBundle(joinedC.key, true);
      return (bBundle.room.backupHosts || []).length >= 2 && (cBundle.room.backupHosts || []).length >= 2;
    }, 6000);

    // 1. Shut down Primary Host completely!
    await host.hub.stop();

    // 2. PeerBob & PeerCharlie continue chatting LIVE with each other + posting AI replies + syncing files via automatic Co-Host failover!
    const bobMsg = await peerB.fed.sendMessage(joinedB.key, 'Host is offline, can you hear me Charlie?', null, 'general', []);
    assert.ok(bobMsg.content.includes('can you hear me Charlie'));

    // Charlie receives Bob's message LIVE via the elected Co-Host while Primary Host is still offline!
    await waitFor(async () => {
      const cBundle = await peerC.fed.getRoomBundle(joinedC.key, false);
      return cBundle.messages.some((m) => m.content.includes('can you hear me Charlie'));
    }, 8000);

    const charlieMsg = await peerC.fed.sendMessage(joinedC.key, 'Loud and clear Bob! Running AI & editing app.ts now.', null, 'general', []);
    assert.ok(charlieMsg.content.includes('Loud and clear Bob'));

    const aiReply = await peerC.fed.postRemoteAiReply(joinedC.key, {
      channelId: 'general',
      modelId: 'agy-neon',
      modelLabel: 'Gemini Neon',
      content: 'Updated app.ts to version 2 while Host was offline.',
      replyToId: charlieMsg.id,
    });
    assert.equal(aiReply.senderType, 'ai');

    // Bob sees both Charlie's live message AND Charlie's AI reply while Primary Host is still offline!
    await waitFor(async () => {
      const bBundle = await peerB.fed.getRoomBundle(joinedB.key, false);
      return (
        bBundle.messages.some((m) => m.content.includes('Loud and clear Bob')) &&
        bBundle.messages.some((m) => m.content.includes('Updated app.ts to version 2'))
      );
    }, 8000);

    // Charlie edits app.ts + creates offline_feature.ts and pushes to Co-Host; Bob pulls it live while Host is still offline!
    fs.writeFileSync(path.join(peerCProj, 'app.ts'), 'export const version = 2;\n', 'utf8');
    fs.writeFileSync(path.join(peerCProj, 'offline_feature.ts'), 'export const offlineReady = true;\n', 'utf8');
    const pushToCoHost = await peerC.fed.syncPushRemoteRoom(joinedC.key, ['app.ts', 'offline_feature.ts']);
    assert.ok(pushToCoHost.pushedCount >= 2);
    await peerB.fed.syncPullRemoteRoom(joinedB.key);
    assert.equal(fs.readFileSync(path.join(peerBProj, 'offline_feature.ts'), 'utf8'), 'export const offlineReady = true;\n');

    // 3. Also test Total Offline Outbox mode (both Primary Host AND Co-Host PeerB offline, only PeerC typing & running AI locally!)
    await peerB.hub.stop();
    await new Promise((r) => setTimeout(r, 250));
    // Clear Charlie's self Co-Host port too to force 100% pure offline outbox mode
    await peerC.hub.stop();
    await new Promise((r) => setTimeout(r, 250));

    const soloOfflineMsg = await peerC.fed.sendMessage(joinedC.key, 'Everyone else went to sleep, still coding solo with AI!', null, 'general', []);
    assert.equal(soloOfflineMsg.pendingSync, true);
    const soloOfflineAi = await peerC.fed.postRemoteAiReply(joinedC.key, {
      channelId: 'general',
      modelId: 'local-coder',
      modelLabel: 'Local Coder',
      content: 'Drafted solo_notes.ts in local outbox mode.',
      replyToId: soloOfflineMsg.id,
    });
    assert.equal(soloOfflineAi.pendingSync, true);
    fs.writeFileSync(path.join(peerCProj, 'solo_notes.ts'), 'export const soloQueued = 42;\n', 'utf8');
    await peerC.fed.syncPushRemoteRoom(joinedC.key, ['solo_notes.ts']);
    assert.ok(peerC.store.getRemoteOutbox(joinedC.key).length >= 2, 'Offline messages & AI replies must persist in store outbox');
    assert.ok(peerC.store.getPendingFileChanges(joinedC.key).dirty.includes('solo_notes.ts'));

    // 4. Bring Primary Host back online on the exact same port -> verify automatic reconciliation of ALL messages, AI replies & files with ZERO duplicates!
    host = mkNode(hostStorage, hostPort);
    await host.fed.initialize('HostAlice');
    assert.equal(host.hub.getPort(), hostPort);

    await waitFor(async () => {
      const hostMsgs = host.store.listMessages(room.id);
      const hasBob = hostMsgs.some((m) => m.content.includes('can you hear me Charlie'));
      const hasCharlie = hostMsgs.some((m) => m.content.includes('Loud and clear Bob'));
      const hasCoHostAi = hostMsgs.some((m) => m.content.includes('Updated app.ts to version 2'));
      const hasSoloMsg = hostMsgs.some((m) => m.content.includes('Everyone else went to sleep'));
      const hasSoloAi = hostMsgs.some((m) => m.content.includes('Drafted solo_notes.ts'));
      const hasFiles =
        fs.existsSync(path.join(hostProj, 'offline_feature.ts')) &&
        fs.existsSync(path.join(hostProj, 'solo_notes.ts'));
      return hasBob && hasCharlie && hasCoHostAi && hasSoloMsg && hasSoloAi && hasFiles;
    }, 12000);

    // Re-running reconcile explicitly must be 100% idempotent (zero duplicate messages!)
    const countBeforeReplay = host.store.listMessages(room.id).length;
    await peerB.fed.reconcileWithPrimaryHost(joinedB.key);
    await peerC.fed.reconcileWithPrimaryHost(joinedC.key);
    assert.equal(host.store.listMessages(room.id).length, countBeforeReplay, 'clientMsgId deduplication must prevent any duplicate messages');
    assert.equal(peerC.store.getRemoteOutbox(joinedC.key).length, 0, 'Outbox must be empty after Primary Host sync');
    assert.equal(fs.readFileSync(path.join(hostProj, 'app.ts'), 'utf8'), 'export const version = 2;\n');
    assert.equal(fs.readFileSync(path.join(hostProj, 'solo_notes.ts'), 'utf8'), 'export const soloQueued = 42;\n');
  } finally {
    await peerC.fed.shutdown().catch(() => {});
    await peerB.fed.shutdown().catch(() => {});
    await host.fed.shutdown().catch(() => {});
    fs.rmSync(hostStorage, { recursive: true, force: true });
    fs.rmSync(peerBStorage, { recursive: true, force: true });
    fs.rmSync(peerCStorage, { recursive: true, force: true });
    fs.rmSync(hostProj, { recursive: true, force: true });
    fs.rmSync(peerBProj, { recursive: true, force: true });
    fs.rmSync(peerCProj, { recursive: true, force: true });
  }
});

test('21. v1.0.0: 3-Way File Merge & Conflict Guard, Checkpoints & Rollback, Live Terminal Cards, Follow Mode & Webview Contract', async () => {
  const { threeWayMergeText, writeMergeBase } = require('../out/mergeEngine.js');
  const {
    capturePreState,
    finalizeCheckpoint,
    listCheckpoints,
    getCheckpointDiffPreview,
    rollbackCheckpoint,
  } = require('../out/checkpoints.js');
  const { writeJailedSyncPayloads } = require('../out/syncEngine.js');
  const { buildChatWebviewHtml } = require('../out/webviewHtml.js');

  // 1. Smart 3-Way Line Merge: non-overlapping edits merge cleanly!
  const base = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10'].join('\n');
  const ours = ['L1', 'L2_OURS', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10'].join('\n');
  const theirs = ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9_THEIRS', 'L10'].join('\n');
  const cleanRes = threeWayMergeText(base, ours, theirs, { ours: 'Alice', theirs: 'Bob' });
  assert.equal(cleanRes.clean, true);
  assert.equal(cleanRes.conflictCount, 0);
  assert.ok(cleanRes.mergedText.includes('L2_OURS') && cleanRes.mergedText.includes('L9_THEIRS'));

  // Overlapping divergent edits flag a conflict with markers
  const oursClash = ['L1', 'L2', 'L3', 'L4', 'L5_ALICE', 'L6', 'L7', 'L8', 'L9', 'L10'].join('\n');
  const theirsClash = ['L1', 'L2', 'L3', 'L4', 'L5_BOB', 'L6', 'L7', 'L8', 'L9', 'L10'].join('\n');
  const clashRes = threeWayMergeText(base, oursClash, theirsClash, { ours: 'Alice', theirs: 'Bob' });
  assert.equal(clashRes.clean, false);
  assert.equal(clashRes.conflictCount, 1);
  assert.ok(clashRes.mergedText.includes('<<<<<<< Alice'));
  assert.ok(clashRes.mergedText.includes('>>>>>>> Bob'));

  // writeJailedSyncPayloads integrates 3-way merge & preserves local file on conflict!
  const syncProj = mkTempDir('v100-merge');
  const ckptProj = mkTempDir('v100-ckpt');
  const hostStoreDir = mkTempDir('v100-host');
  const peerStoreDir = mkTempDir('v100-peer');

  const mkNode = (d) => {
    const s = new WorkspaceGcStore(d);
    const h = new CyberproofHostHub({
      store: s,
      preferredPort: 0,
      getSecrets: async () => emptySecrets(),
      getAiConfig: () => ({
        ollamaUrl: 'http://127.0.0.1:65530',
        lmStudioUrl: 'http://127.0.0.1:65530/v1',
        customOpenAiUrl: '',
        customOpenAiModel: '',
        googleCloudProject: '',
      }),
      getRequireSelfApproval: () => false,
      getLocalAiFullPerms: () => true,
      isWorkspaceTrusted: () => true,
    });
    return { store: s, hub: h, fed: new FederationManager(s, h) };
  };

  const host = mkNode(hostStoreDir);
  const peer = mkNode(peerStoreDir);

  try {
    const sharedFile = path.join(syncProj, 'shared.ts');
    fs.writeFileSync(sharedFile, ours, 'utf8');
    writeMergeBase(syncProj, 'shared.ts', base);

    const mergedOut = writeJailedSyncPayloads(
      syncProj,
      [{ path: 'shared.ts', content: theirs, encoding: 'utf8' }],
      { enableThreeWayMerge: true, oursLabel: 'host', theirsLabel: 'peer' },
    );
    assert.deepEqual(mergedOut.merged, ['shared.ts']);
    assert.equal(mergedOut.conflicts.length, 0);
    const onDiskMerged = fs.readFileSync(sharedFile, 'utf8');
    assert.ok(onDiskMerged.includes('L2_OURS') && onDiskMerged.includes('L9_THEIRS'));

    // Now test conflict guard (must NOT overwrite local disk file!)
    fs.writeFileSync(sharedFile, oursClash, 'utf8');
    writeMergeBase(syncProj, 'shared.ts', base);
    const conflictOut = writeJailedSyncPayloads(
      syncProj,
      [{ path: 'shared.ts', content: theirsClash, encoding: 'utf8' }],
      { enableThreeWayMerge: true, oursLabel: 'host', theirsLabel: 'peer' },
    );
    assert.equal(conflictOut.conflicts.length, 1);
    assert.equal(fs.readFileSync(sharedFile, 'utf8'), oursClash, 'Local file must stay untouched on conflict');

    // 2. Checkpoints & 1-Click Rollback
    fs.writeFileSync(path.join(ckptProj, 'app.ts'), 'export const v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(ckptProj, 'legacy.ts'), 'export const old = true;\n', 'utf8');
    const pre = capturePreState(ckptProj);

    fs.writeFileSync(path.join(ckptProj, 'app.ts'), 'export const v = 999;\n', 'utf8');
    fs.writeFileSync(path.join(ckptProj, 'extra.ts'), 'export const added = true;\n', 'utf8');
    fs.rmSync(path.join(ckptProj, 'legacy.ts'));

    const cp = finalizeCheckpoint({
      folderPath: ckptProj,
      roomKey: 'local:test',
      label: 'Test AI Edit',
      createdBy: 'Gemini Helium',
      beforeMap: pre,
    });
    assert.ok(cp);
    assert.equal(cp.filePaths.length, 3);
    assert.equal(listCheckpoints(ckptProj).length, 1);
    const preview = getCheckpointDiffPreview(ckptProj, cp.id);
    assert.ok(preview.includes('modified: app.ts'));
    assert.ok(preview.includes('created: extra.ts'));
    assert.ok(preview.includes('deleted: legacy.ts'));

    const rb = rollbackCheckpoint(ckptProj, cp.id);
    assert.ok(rb.restored.includes('app.ts') && rb.restored.includes('legacy.ts'));
    assert.ok(rb.removed.includes('extra.ts'));
    assert.equal(fs.readFileSync(path.join(ckptProj, 'app.ts'), 'utf8'), 'export const v = 1;\n');
    assert.equal(fs.readFileSync(path.join(ckptProj, 'legacy.ts'), 'utf8'), 'export const old = true;\n');
    assert.equal(fs.existsSync(path.join(ckptProj, 'extra.ts')), false);

    // 3. Terminal Run Card round-trip across Host <-> Remote Peer
    await host.fed.initialize('HostOne');
    await peer.fed.initialize('PeerTwo');
    const room = host.fed.createHostedRoom({ name: 'V100-Room', folderPath: syncProj });
    const invite = rewriteInviteToLoopback(host.fed.buildInviteToken(room.key), host.hub.getPort());
    const joined = await peer.fed.joinRemoteRoomByToken(invite, 'PeerTwo');

    const postedTerm = await peer.fed.postTerminalRun(joined.key, 'general', {
      id: 'term_test_1',
      command: 'npm test',
      cwdLabel: 'v100-merge',
      output: 'FAIL: assertion error on line 42',
      exitCode: 1,
      durationMs: 312,
      ranByName: 'PeerTwo',
    });
    assert.equal(postedTerm.terminalRun?.exitCode, 1);
    const hostTermMsg = host.store.listMessages(room.id).find((m) => m.terminalRun?.id === 'term_test_1');
    assert.ok(hostTermMsg);
    assert.equal(hostTermMsg.terminalRun?.command, 'npm test');

    // 4. Webview UI contract + valid JS syntax + zero raw emojis
    const html = buildChatWebviewHtml();
    for (const token of [
      'data-view-ckpt',
      'data-rollback-ckpt',
      'data-ask-ai-fix',
      'data-follow-peer',
      'data-jump-code',
      'data-diff-code',
      'data-apply-code',
      'data-conflict-diff',
      'btnRecap',
      'btnRunCmd',
      '/recap',
      '/run',
      '/checkpoint',
      'term-card',
    ]) {
      assert.ok(html.includes(token), `Expected "${token}" in v1.0.0 webview HTML`);
    }
    const scriptMatches = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptMatches.length >= 1, 'Expected inline webview script');
    // Ensure generated script compiles cleanly with zero syntax errors
    new Function(scriptMatches.map((m) => m[1]).join('\n'));
    assert.equal(/[\p{Extended_Pictographic}\u2600-\u27BF]/u.test(html), false, 'Webview HTML must contain zero raw emojis');
  } finally {
    await peer.fed.shutdown().catch(() => {});
    await host.fed.shutdown().catch(() => {});
    fs.rmSync(syncProj, { recursive: true, force: true });
    fs.rmSync(ckptProj, { recursive: true, force: true });
    fs.rmSync(hostStoreDir, { recursive: true, force: true });
    fs.rmSync(peerStoreDir, { recursive: true, force: true });
  }
});

test('22. v1.0.1: Ollama NDJSON Streaming (thinking + content), Host-Shared Ollama for Remote Friends & Diagnostic Fetch Errors', async () => {
  const { runRoomAi } = require('../out/ai.js');

  const streamPayloads = [];
  const ollamaMock = http.createServer((req, res) => {
    if (req.url === '/api/tags') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ models: [{ name: 'qwen3.5:9b' }] }));
      return;
    }
    if (req.url === '/api/chat' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        streamPayloads.push(body);
        assert.equal(body.stream, true, 'Ollama loop must use stream: true to avoid cold-load fetch failed drops');
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
        res.write(JSON.stringify({ message: { role: 'assistant', thinking: 'Checking user prompt...' } }) + '\n');
        res.write(JSON.stringify({ message: { role: 'assistant', content: 'Hello ' } }) + '\n');
        res.write(JSON.stringify({ message: { role: 'assistant', content: 'from streamed qwen3.5!' }, done: true, prompt_eval_count: 14, eval_count: 7 }) + '\n');
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((r) => ollamaMock.listen(0, '127.0.0.1', r));
  const oPort = ollamaMock.address().port;

  try {
    const deltas = [];
    const res = await runRoomAi({
      model: {
        id: 'ollama:qwen3.5:9b',
        provider: 'ollama',
        model: 'qwen3.5:9b',
        label: 'Local Ollama · qwen3.5:9b',
        mention: '@qwen3.5:9b',
        ready: true,
      },
      roomName: 'OllamaTest',
      folderPath: '',
      branchName: 'main',
      notes: '',
      messages: [
        {
          id: 'm1',
          roomId: 'r1',
          channelId: 'general',
          senderType: 'human',
          senderId: 'u1',
          senderName: 'Friend',
          content: '@qwen3.5:9b say hi',
          createdAt: new Date().toISOString(),
        },
      ],
      secrets: emptySecrets(),
      cfg: {
        ollamaUrl: `http://127.0.0.1:${oPort}`,
        lmStudioUrl: 'http://127.0.0.1:65530/v1',
        customOpenAiUrl: '',
        customOpenAiModel: '',
        googleCloudProject: '',
      },
      catchUpMode: false,
      allowAutoTools: false,
      invokeTool: async () => ({ ok: false, output: '' }),
      onStatus: () => {},
      onStreamDelta: (d) => deltas.push(d),
    });

    assert.equal(res.content, 'Hello from streamed qwen3.5!');
    assert.ok(deltas.length >= 2, 'Expected live streaming deltas');
    assert.ok(res.thoughts.includes('Checking user prompt'), 'Expected thinking chunks to be preserved');
    assert.equal(res.usage?.totalTokens, 21);

    // Verify diagnostic network error when server is unreachable (never opaque bare "fetch failed")
    await assert.rejects(
      () =>
        runRoomAi({
          model: {
            id: 'ollama:qwen3.5:9b',
            provider: 'ollama',
            model: 'qwen3.5:9b',
            label: 'Local Ollama · qwen3.5:9b',
            mention: '@qwen3.5:9b',
            ready: true,
          },
          roomName: 'OllamaDown',
          folderPath: '',
          branchName: 'main',
          notes: '',
          messages: [
            {
              id: 'm2',
              roomId: 'r1',
              channelId: 'general',
              senderType: 'human',
              senderId: 'u1',
              senderName: 'Friend',
              content: '@qwen3.5:9b ping',
              createdAt: new Date().toISOString(),
            },
          ],
          secrets: emptySecrets(),
          cfg: {
            ollamaUrl: 'http://127.0.0.1:65531',
            lmStudioUrl: 'http://127.0.0.1:65530/v1',
            customOpenAiUrl: '',
            customOpenAiModel: '',
            googleCloudProject: '',
          },
          catchUpMode: false,
          allowAutoTools: false,
          invokeTool: async () => ({ ok: false, output: '' }),
          onStatus: () => {},
        }),
      /127\.0\.0\.1:65531/,
    );
  } finally {
    await new Promise((r) => ollamaMock.close(r));
  }
});
