import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';
import {
  clearAgyCaches,
  disposeAgySessions,
  getAgyInstallCommand,
  getCachedAgyStatus,
  probeAgyStatus,
} from './agyBridge';
import {
  discoverModels,
  runGooglePkceSignIn,
  runRoomAi,
  type AiRuntimeConfig,
  type VsCodeLmBridge,
} from './ai';
import { executeRoomTool, READ_ONLY_TOOLS } from './executor';
import { FederationManager } from './federation';
import { CyberproofHostHub } from './hub';
import { WorkspaceGcStore } from './store';
import { buildResolvedTheme } from './themeResolver';
import { RoomsTreeProvider } from './treeView';
import type {
  AiModelDescriptor,
  ChatAttachment,
  ProviderSecrets,
  ResolvedVsCodeTheme,
  RoomApproval,
  TunnelProviderName,
} from './types';
import { buildChatWebviewHtml } from './webviewHtml';

const SECRET_KEYS = {
  gemini: 'workspaceGc.geminiApiKey',
  googleAccess: 'workspaceGc.googleAccessToken',
  googleRefresh: 'workspaceGc.googleRefreshToken',
  googleEmail: 'workspaceGc.googleUserEmail',
  chatgpt: 'workspaceGc.chatgptApiKey',
  claude: 'workspaceGc.claudeApiKey',
  deepseek: 'workspaceGc.deepseekApiKey',
  customOpenAi: 'workspaceGc.customOpenAiKey',
} as const;

class VirtualDiffProvider implements vscode.TextDocumentContentProvider {
  private readonly docs = new Map<string, string>();
  private readonly emitter = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this.emitter.event;

  setDocument(uri: vscode.Uri, content: string): void {
    this.docs.set(uri.toString(), content);
    this.emitter.fire(uri);
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.docs.get(uri.toString()) || '';
  }
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  const diffScheme = 'workspace-gc-diff';
  const diffProvider = new VirtualDiffProvider();
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(diffScheme, diffProvider),
  );

  let cachedSecrets: ProviderSecrets | null = null;
  const invalidateSecretsCache = () => {
    cachedSecrets = null;
  };
  const readSecrets = async (): Promise<ProviderSecrets> => {
    if (cachedSecrets) return cachedSecrets;
    cachedSecrets = {
      geminiApiKey: (await context.secrets.get(SECRET_KEYS.gemini)) || process.env.GEMINI_API_KEY || '',
      googleAccessToken: (await context.secrets.get(SECRET_KEYS.googleAccess)) || '',
      googleRefreshToken: (await context.secrets.get(SECRET_KEYS.googleRefresh)) || '',
      googleUserEmail: (await context.secrets.get(SECRET_KEYS.googleEmail)) || '',
      chatgptApiKey: (await context.secrets.get(SECRET_KEYS.chatgpt)) || process.env.OPENAI_API_KEY || '',
      claudeApiKey: (await context.secrets.get(SECRET_KEYS.claude)) || process.env.ANTHROPIC_API_KEY || '',
      deepseekApiKey: (await context.secrets.get(SECRET_KEYS.deepseek)) || process.env.DEEPSEEK_API_KEY || '',
      customOpenAiKey: (await context.secrets.get(SECRET_KEYS.customOpenAi)) || '',
    };
    return cachedSecrets;
  };

  const readAiConfig = (): AiRuntimeConfig => {
    const cfg = vscode.workspace.getConfiguration('workspaceGc');
    return {
      ollamaUrl: cfg.get<string>('ollamaUrl', 'http://127.0.0.1:11434'),
      lmStudioUrl: cfg.get<string>('lmStudioUrl', 'http://127.0.0.1:1234/v1'),
      customOpenAiUrl: cfg.get<string>('customOpenAiUrl', ''),
      customOpenAiModel: cfg.get<string>('customOpenAiModel', ''),
      googleCloudProject: cfg.get<string>('googleCloudProject', ''),
      googleOAuthClientId: cfg.get<string>('googleOAuthClientId', ''),
    };
  };

  // Bridge to VS Code's native `vscode.lm` models
  const vsCodeLmBridge: VsCodeLmBridge = {
    listModels: async (): Promise<AiModelDescriptor[]> => {
      if (!vscode.lm || typeof vscode.lm.selectChatModels !== 'function') return [];
      const chatModels = await vscode.lm.selectChatModels();
      return chatModels.map((m) => ({
        id: `vscode-lm:${m.id}`,
        provider: 'vscode-lm',
        model: m.id,
        label: `VS Code · ${m.name || m.family}`,
        mention: `@vsc-${(m.family || m.id).replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()}`,
        ready: true,
        note: `VS Code Signed-In Model (${m.vendor})`,
      }));
    },
    runModel: async (modelId: string, prompt: string): Promise<string> => {
      const models = await vscode.lm.selectChatModels({ id: modelId });
      const target = models[0] || (await vscode.lm.selectChatModels())[0];
      if (!target) throw new Error('No VS Code language model available.');
      const cts = new vscode.CancellationTokenSource();
      const resp = await target.sendRequest(
        [vscode.LanguageModelChatMessage.User(prompt)],
        {},
        cts.token,
      );
      let out = '';
      for await (const fragment of resp.text) {
        out += fragment;
      }
      return out;
    },
  };

  const store = new WorkspaceGcStore(context.globalStorageUri.fsPath);
  const cfg = vscode.workspace.getConfiguration('workspaceGc');

  const hub = new CyberproofHostHub({
    store,
    preferredPort: cfg.get<number>('hubPort', 4858),
    getSecrets: readSecrets,
    getAiConfig: readAiConfig,
    getRequireSelfApproval: () =>
      vscode.workspace.getConfiguration('workspaceGc').get<boolean>('requireHostApprovalForSelf', true),
    isWorkspaceTrusted: () => vscode.workspace.isTrusted,
    vsCodeLm: vsCodeLmBridge,
    onApprovalRequested: async (approval: RoomApproval, roomName: string) => {
      const choice = await vscode.window.showWarningMessage(
        `[Group Chat #${roomName}] ${approval.modelLabel} wants to run ${approval.toolName} (triggered by ${approval.triggeredByName}).`,
        'Approve',
        'View Diff',
        'Deny',
      );
      if (choice === 'Approve') {
        hub.decideHostApproval(approval.roomId, approval.id, 'approved');
      } else if (choice === 'Deny') {
        hub.decideHostApproval(approval.roomId, approval.id, 'denied');
      } else if (choice === 'View Diff') {
        const uri = vscode.Uri.parse(`${diffScheme}:/approval/${approval.id}.diff`);
        diffProvider.setDocument(uri, approval.previewDiff || JSON.stringify(approval.toolArgs, null, 2));
        await vscode.window.showTextDocument(uri, { preview: true });
      }
    },
  });

  const federation = new FederationManager(store, hub);
  const defaultOsName = os.userInfo().username || 'Developer';
  await federation.initialize(defaultOsName);

  context.subscriptions.push({
    dispose: () => {
      federation.shutdown().catch(() => {});
    },
  });

  const treeProvider = new RoomsTreeProvider(federation);
  context.subscriptions.push(
    vscode.window.registerTreeDataProvider('workspaceGc.roomsTree', treeProvider),
  );

  // Resolve active VS Code theme directly from the theme's `.json` on disk + settings.json overrides!
  const resolveCurrentVsCodeTheme = (): ResolvedVsCodeTheme => {
    const wbCfg = vscode.workspace.getConfiguration('workbench');
    const edCfg = vscode.workspace.getConfiguration('editor');
    const matCfg = vscode.workspace.getConfiguration('material-code');
    const themeLabel = wbCfg.get<string>('colorTheme', 'Default Dark Modern');
    const isLight =
      vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.Light ||
      vscode.window.activeColorTheme.kind === vscode.ColorThemeKind.HighContrastLight;

    let themeJsonPath: string | undefined;
    for (const ext of vscode.extensions.all) {
      const themes = ext.packageJSON?.contributes?.themes;
      if (!Array.isArray(themes)) continue;
      const found = themes.find(
        (t: { label?: string; id?: string; path?: string }) =>
          t.label === themeLabel || t.id === themeLabel,
      );
      if (found?.path) {
        themeJsonPath = path.resolve(ext.extensionPath, found.path);
        break;
      }
    }

    return buildResolvedTheme({
      activeThemeName: themeLabel,
      isLight,
      fontFamily: edCfg.get<string>('fontFamily', 'monospace'),
      fontSize: edCfg.get<number>('fontSize', 13),
      themeJsonPath,
      colorCustomizations: wbCfg.get<Record<string, unknown>>('colorCustomizations', {}),
      tokenColorCustomizations: edCfg.get<Record<string, unknown>>('tokenColorCustomizations', {}),
      materialPrimaryColor: matCfg.get<string>('primaryColor', ''),
    });
  };

  // Track primary Secondary Side Bar webview + any popped-out Editor Tab webviews
  interface BoundWebviewSurface {
    webview: vscode.Webview;
    pinnedRoomKey?: string;
  }
  const surfaces = new Set<BoundWebviewSurface>();

  let activeRoomKey = federation.listAllRooms()[0]?.key || '';
  const activeChannelByRoom = new Map<string, string>();
  const getActiveChannel = (roomKey: string) => activeChannelByRoom.get(roomKey) || 'general';
  treeProvider.setActiveRoomKey(activeRoomKey);

  const getLocalFolderForRoom = (roomKey: string): string => {
    if (roomKey.startsWith('local:')) {
      const r = store.getHostedRoom(roomKey.slice('local:'.length));
      if (r?.folderPath) return r.folderPath;
    } else {
      const rec = store.getJoinedRemoteRoom(roomKey);
      if (rec?.localFolderPath) return rec.localFolderPath;
    }
    return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
  };

  const matchMentionedLocalModel = (models: AiModelDescriptor[], text: string): AiModelDescriptor | null => {
    const lower = text.toLowerCase();
    const ready = models.filter((m) => m.ready);
    const sorted = [...ready].sort((a, b) => b.mention.length - a.mention.length);
    for (const m of sorted) {
      const escaped = m.mention.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:^|\\s)${escaped}(?:\\b|$)`).test(lower)) return m;
      if (m.provider === 'orchestrator' && /(?:^|\s)@flash(?:\b|$)/.test(lower)) return m;
      if ((m.provider === 'antigravity' || m.provider === 'agy-cli') && /(?:^|\s)@agy(?:\b|$)/.test(lower)) return m;
    }
    return null;
  };

  const runLocalUserAi = async (
    roomKey: string,
    channelId: string,
    userText: string,
    surface: BoundWebviewSurface,
  ) => {
    const secrets = await readSecrets();
    const aiCfg = readAiConfig();
    const myModels = await discoverModels(secrets, aiCfg, vsCodeLmBridge);
    const readyModels = myModels.filter((m) => m.ready);

    // In Solo AI chat, default to Flash Orchestrator or first ready model even without @mention!
    const picked =
      matchMentionedLocalModel(myModels, userText) ||
      (channelId === 'solo'
        ? readyModels.find((m) => m.provider === 'orchestrator') || readyModels[0] || null
        : null);

    if (!picked) {
      if (channelId === 'solo') {
        store.addSoloMessage(roomKey, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content:
            'No AI model is connected to **your** account yet. Click **AI Models** in the header to connect your own Google Account, Gemini API Key, or Local LLM (only your tokens are used).',
        });
        await broadcastAllSurfaces(false);
      }
      return;
    }

    // In hosted shared channels, Host's hub already runs models added to the room;
    // only execute here for: (a) Solo AI chat, OR (b) Remote peer's own AI in a remote GC!
    if (channelId !== 'solo' && roomKey.startsWith('local:')) return;

    // For remote shared channels, skip if it's a zero-cost local model already hosted on Host
    const bundle = await federation.getRoomBundle(roomKey, false);
    const me = federation.getLocalUser();
    const localFolder = getLocalFolderForRoom(roomKey);
    const roomName = bundle?.room.name || 'Project';
    const history =
      channelId === 'solo'
        ? store.listSoloMessages(roomKey)
        : (bundle?.messages || []).filter((m) => (m.channelId || 'general') === channelId);

    const toolEvents: Array<{ tool: string; ok: boolean; preview?: string; targetName?: string }> = [];

    try {
      const streamId = `local_stream_${Date.now()}`;
      let lastEmit = 0;
      const aiRes = await runRoomAi({
        model: picked,
        roomName: channelId === 'solo' ? `${roomName} (Private Solo)` : roomName,
        folderPath: localFolder,
        branchName: bundle?.room.branchName || 'main',
        notes: bundle?.room.notes || '',
        messages: history,
        secrets,
        cfg: aiCfg,
        catchUpMode: false,
        vsCodeLm: vsCodeLmBridge,
        onStatus: (_st, detail) => {
          surface.webview.postMessage({ type: 'toast', message: detail });
        },
        onStreamDelta: (_delta, fullText) => {
          const now = Date.now();
          if (now - lastEmit >= 65) {
            lastEmit = now;
            surface.webview.postMessage({
              type: 'streamDelta',
              payload: { roomKey, channelId, streamId, senderName: picked.label, text: fullText, done: false },
            });
          }
        },
        invokeTool: async (toolName, toolArgs) => {
          if (READ_ONLY_TOOLS.has(toolName)) {
            const res = executeRoomTool(localFolder, toolName, toolArgs);
            toolEvents.push({ tool: toolName, ok: res.ok, preview: res.output.slice(0, 140), targetName: me.name });
            return { ok: res.ok, output: res.output };
          }

          // Cross-machine target request in a remote shared channel!
          const rawTargets = Array.isArray(toolArgs.target_users) ? toolArgs.target_users.map(String) : [];
          if (channelId !== 'solo' && !roomKey.startsWith('local:') && rawTargets.length > 0 && !rawTargets.every((t) => t.toLowerCase() === 'self')) {
            const created = await federation.requestRemoteApprovals(roomKey, {
              channelId,
              modelLabel: picked.label,
              toolName,
              toolArgs,
              targetUsers: rawTargets,
            });
            const names = created.map((a) => a.targetName).join(', ') || 'target peer';
            const msgOut = `Approval requested on ${names}'s machine for ${toolName}. They will execute it locally upon approval.`;
            toolEvents.push({ tool: toolName, ok: true, preview: msgOut, targetName: names });
            return { ok: true, output: msgOut };
          }

          // Local execution on THIS user's own machine (gated by VS Code confirmation)
          const confirm = await vscode.window.showWarningMessage(
            `[${picked.label}] Allow ${toolName} on your local folder?`,
            'Approve',
            'Deny',
          );
          if (confirm !== 'Approve') {
            toolEvents.push({ tool: toolName, ok: false, preview: 'Denied by user', targetName: me.name });
            return { ok: false, output: 'User denied local execution.' };
          }
          const res = executeRoomTool(localFolder, toolName, toolArgs);
          toolEvents.push({ tool: toolName, ok: res.ok, preview: res.output.slice(0, 160), targetName: me.name });
          return { ok: res.ok, output: res.output };
        },
      });

      if (aiRes.usage && aiRes.usage.totalTokens > 0) {
        store.recordTokenUsage({
          ...aiRes.usage,
          billedToUserId: me.id,
          billedToUserName: me.name,
          roomKey,
        });
      }

      if (channelId === 'solo') {
        store.addSoloMessage(roomKey, {
          senderType: 'ai',
          senderId: picked.id,
          senderName: picked.label,
          modelId: picked.id,
          billedToUserId: me.id,
          billedToUserName: me.name,
          tokenUsage: aiRes.usage,
          content: aiRes.content,
          thoughts: aiRes.thoughts,
          toolEvents,
        });
      } else {
        await federation.postRemoteAiReply(roomKey, {
          channelId,
          modelId: picked.id,
          modelLabel: picked.label,
          content: aiRes.content,
          thoughts: aiRes.thoughts,
          toolEvents,
          tokenUsage: aiRes.usage,
        });
      }
      await broadcastAllSurfaces(false);
    } catch (err) {
      const errText = `**${picked.label}** error: ${err instanceof Error ? err.message : String(err)}`;
      if (channelId === 'solo') {
        store.addSoloMessage(roomKey, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: errText,
        });
        await broadcastAllSurfaces(false);
      } else {
        surface.webview.postMessage({ type: 'toast', message: errText });
      }
    }
  };

  const pushStateToSurface = async (surface: BoundWebviewSurface, includeModels = false, forceRefresh = false) => {
    const rooms = federation.listAllRooms();
    if (!activeRoomKey && rooms.length > 0) {
      activeRoomKey = rooms[0].key;
      treeProvider.setActiveRoomKey(activeRoomKey);
    }
    const targetKey = surface.pinnedRoomKey || activeRoomKey;
    const bundle = targetKey ? await federation.getRoomBundle(targetKey, forceRefresh) : null;
    const secrets = await readSecrets();
    const tokenBudget = vscode.workspace
      .getConfiguration('workspaceGc')
      .get<number>('tokenBudget', 250_000);
    // ZERO-LAG: always use 0ms synchronous cache here; background poller refreshes real `agy usage --json` asynchronously!
    const agyStatus = getCachedAgyStatus();
    const models = includeModels
      ? await discoverModels(secrets, readAiConfig(), vsCodeLmBridge, forceRefresh)
      : undefined;

    surface.webview.postMessage({
      type: 'state',
      payload: {
        rooms,
        activeRoomKey: targetKey,
        activeChannelId: targetKey ? getActiveChannel(targetKey) : 'general',
        soloMessages: targetKey ? store.listSoloMessages(targetKey) : [],
        tokenUsage: store.getTokenUsageSummary(tokenBudget),
        agyStatus,
        myUserId: targetKey ? federation.getMyUserIdForRoom(targetKey) : federation.getLocalUser().id,
        localUser: federation.getLocalUser(),
        bundle,
        ...(models ? { models } : {}),
        tunnel: hub.getTunnelState(),
        sendWithEnter: vscode.workspace
          .getConfiguration('workspaceGc')
          .get<boolean>('sendWithEnter', true),
        hasGeminiKey: Boolean(secrets.geminiApiKey),
        googleEmail: secrets.googleUserEmail,
      },
    });
  };

  const broadcastAllSurfaces = async (includeModels = false) => {
    treeProvider.setActiveRoomKey(activeRoomKey);
    await Promise.all([...surfaces].map((s) => pushStateToSurface(s, includeModels)));
  };

  const broadcastTheme = () => {
    const resolved = resolveCurrentVsCodeTheme();
    for (const s of surfaces) {
      s.webview.postMessage({ type: 'theme', theme: resolved });
    }
  };

  // Non-blocking background Antigravity quota sync (syncs real cross-platform App/Web/CLI/VS Code usage every 90s!)
  const refreshAgyQuotaBackground = (force = false) => {
    probeAgyStatus(force)
      .then((agyStatus) => {
        for (const s of surfaces) {
          s.webview.postMessage({ type: 'agyStatus', agyStatus });
        }
      })
      .catch(() => {});
  };
  refreshAgyQuotaBackground(true);
  const agyBgInterval = setInterval(() => refreshAgyQuotaBackground(true), 90_000);
  context.subscriptions.push({
    dispose: () => {
      clearInterval(agyBgInterval);
      disposeAgySessions();
    },
  });

  let agyPollTimer: NodeJS.Timeout | null = null;
  const runSetupAntigravityCli = async () => {
    const term = vscode.window.createTerminal({ name: 'Antigravity CLI Setup' });
    term.show(true);
    term.sendText(getAgyInstallCommand());
    vscode.window.showInformationMessage(
      'Follow the sign-in prompt in the Antigravity CLI Setup terminal — Neon, Carbon & live quota % will appear automatically once signed in.',
    );
    if (agyPollTimer) clearInterval(agyPollTimer);
    let tries = 0;
    agyPollTimer = setInterval(async () => {
      tries += 1;
      clearAgyCaches();
      const st = await probeAgyStatus(true);
      if (st.installed && st.authenticated) {
        if (agyPollTimer) {
          clearInterval(agyPollTimer);
          agyPollTimer = null;
        }
        await broadcastAllSurfaces(true);
        vscode.window.showInformationMessage(
          'Connected to Google Antigravity CLI! Gemini Neon, Carbon & live quota % are now active.',
        );
      } else if (tries >= 45 && agyPollTimer) {
        clearInterval(agyPollTimer);
        agyPollTimer = null;
      }
    }, 4000);
  };

  federation.on('changed', (roomKey: string, ev?: Record<string, unknown>) => {
    // Fast-path: stream token deltas & typing indicators straight to Webview without full state rebuild!
    if (ev && ev.type === 'message_stream') {
      for (const s of surfaces) {
        const targetKey = s.pinnedRoomKey || activeRoomKey;
        if (targetKey === roomKey) {
          s.webview.postMessage({
            type: 'streamDelta',
            payload: { ...ev, roomKey },
          });
        }
      }
      return;
    }
    if (ev && ev.type === 'typing') {
      for (const s of surfaces) {
        const targetKey = s.pinnedRoomKey || activeRoomKey;
        if (targetKey === roomKey) {
          s.webview.postMessage({ type: 'typing', payload: ev });
        }
      }
      return;
    }
    broadcastAllSurfaces(false).catch(() => {});
  });
  federation.on('tunnel_changed', () => {
    broadcastAllSurfaces(false).catch(() => {});
  });

  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(() => broadcastTheme()),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration('workbench') ||
        e.affectsConfiguration('editor') ||
        e.affectsConfiguration('material-code') ||
        e.affectsConfiguration('workspaceGc')
      ) {
        broadcastTheme();
        broadcastAllSurfaces(false).catch(() => {});
      }
    }),
  );

  const attachWebviewHandlers = (surface: BoundWebviewSurface) => {
    surface.webview.options = { enableScripts: true };
    surface.webview.html = buildChatWebviewHtml();
    surfaces.add(surface);

    const getTargetKey = () => surface.pinnedRoomKey || activeRoomKey;

    surface.webview.onDidReceiveMessage(async (msg) => {
      try {
        const roomKey = getTargetKey();

        if (msg.type === 'ready') {
          surface.webview.postMessage({ type: 'theme', theme: resolveCurrentVsCodeTheme() });
          await pushStateToSurface(surface, true);
          refreshAgyQuotaBackground(false);
        } else if (msg.type === 'refreshModels') {
          await pushStateToSurface(surface, true, false);
        } else if (msg.type === 'refreshQuota') {
          clearAgyCaches();
          refreshAgyQuotaBackground(true);
          surface.webview.postMessage({ type: 'toast', message: 'Syncing live Antigravity quota...' });
          await pushStateToSurface(surface, true, false);
        } else if (msg.type === 'pickImageFiles') {
          const uris = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: true,
            openLabel: 'Attach Image(s)',
            filters: { Images: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
          });
          if (uris && uris.length > 0) {
            const images: Array<{ name: string; mimeType: string; dataBase64: string }> = [];
            for (const u of uris.slice(0, 4)) {
              try {
                const buf = fs.readFileSync(u.fsPath);
                if (buf.length > 8 * 1024 * 1024) continue;
                const ext = path.extname(u.fsPath).toLowerCase();
                const mimeType =
                  ext === '.jpg' || ext === '.jpeg'
                    ? 'image/jpeg'
                    : ext === '.webp'
                      ? 'image/webp'
                      : ext === '.gif'
                        ? 'image/gif'
                        : 'image/png';
                images.push({
                  name: path.basename(u.fsPath),
                  mimeType,
                  dataBase64: buf.toString('base64'),
                });
              } catch {
                // ignore unreadable file
              }
            }
            if (images.length > 0) {
              surface.webview.postMessage({ type: 'pickedImages', images });
            }
          }
        } else if (msg.type === 'typing' && roomKey) {
          federation.sendTyping(roomKey, Boolean(msg.isTyping), String(msg.channelId || getActiveChannel(roomKey)));
        } else if (msg.type === 'installOrLoginAgy') {
          await runSetupAntigravityCli();
        } else if (msg.type === 'resetTokenUsage') {
          store.resetTokenUsage();
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'selectRoom') {
          if (surface.pinnedRoomKey) surface.pinnedRoomKey = msg.roomKey;
          else activeRoomKey = msg.roomKey;
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'selectChannel' && roomKey) {
          activeChannelByRoom.set(roomKey, String(msg.channelId || 'general'));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createChannel' && roomKey) {
          await federation.createSubgroupChannel(
            roomKey,
            String(msg.name || '').trim(),
            Array.isArray(msg.memberIds) ? msg.memberIds.map(String) : [],
          );
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createRoom') {
          const defaultFolder =
            msg.bindCurrent && vscode.workspace.workspaceFolders?.[0]
              ? vscode.workspace.workspaceFolders[0].uri.fsPath
              : '';
          const created = federation.createHostedRoom({
            name: msg.name,
            folderPath: defaultFolder,
          });
          activeRoomKey = created.key;
          await broadcastAllSurfaces(true);
        } else if (msg.type === 'joinRoom') {
          const joined = await federation.joinRemoteRoomByToken(msg.token, msg.displayName);
          activeRoomKey = joined.key;
          await broadcastAllSurfaces(false);
          vscode.window.showInformationMessage(`Joined Group Chat #${joined.name}`);
        } else if (msg.type === 'sendMessage' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          const attachments = Array.isArray(msg.attachments) ? (msg.attachments as ChatAttachment[]) : [];
          if (chId === 'solo') {
            const me = federation.getLocalUser();
            store.addSoloMessage(roomKey, {
              senderType: 'human',
              senderId: me.id,
              senderName: me.name,
              content: String(msg.content || '').trim(),
              attachments,
            });
            await broadcastAllSurfaces(false);
            runLocalUserAi(roomKey, 'solo', String(msg.content || ''), surface).catch(() => {});
          } else {
            await federation.sendMessage(roomKey, msg.content, msg.replyToId || null, chId, attachments);
            await broadcastAllSurfaces(false);
            // If this is a remote GC and the user mentioned one of THEIR own AI models, run it locally using THEIR tokens!
            if (!roomKey.startsWith('local:') && /@[a-zA-Z0-9_-]+/.test(String(msg.content || ''))) {
              runLocalUserAi(roomKey, chId, String(msg.content || ''), surface).catch(() => {});
            }
          }
        } else if (msg.type === 'toggleReaction' && roomKey) {
          await federation.toggleReaction(roomKey, msg.messageId, msg.emoji);
        } else if (msg.type === 'togglePin' && roomKey) {
          await federation.togglePin(roomKey, msg.messageId);
        } else if (msg.type === 'copyInvite' && roomKey) {
          const token = federation.buildInviteToken(roomKey);
          await vscode.env.clipboard.writeText(token);
          surface.webview.postMessage({
            type: 'toast',
            message: 'Copied secure invite token (wsvs1:...) to clipboard!',
          });
        } else if (msg.type === 'rotateInvite' && roomKey.startsWith('local:')) {
          hub.rotateRoomInvite(roomKey.slice('local:'.length));
          const fresh = federation.buildInviteToken(roomKey);
          await vscode.env.clipboard.writeText(fresh);
          surface.webview.postMessage({
            type: 'toast',
            message: 'Rotated secret & copied fresh invite token (old links revoked).',
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'toggleTunnel') {
          const st = hub.getTunnelState();
          const chosenProvider = (msg.provider || 'auto') as TunnelProviderName;
          if (st.status === 'running') {
            hub.stopTunnel();
          } else {
            await vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title: `Opening & verifying public Group Chat tunnel (${chosenProvider})...`,
              },
              async () => {
                await hub.startTunnel(chosenProvider);
              },
            );
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'setTunnelProvider') {
          const chosenProvider = (msg.provider || 'auto') as TunnelProviderName;
          await vscode.window.withProgress(
            {
              location: vscode.ProgressLocation.Notification,
              title: `Switching tunnel to ${chosenProvider}...`,
            },
            async () => {
              hub.stopTunnel();
              await hub.startTunnel(chosenProvider);
            },
          );
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'bindFolder' && roomKey.startsWith('local:')) {
          await vscode.commands.executeCommand('workspaceGc.bindFolder');
        } else if (msg.type === 'kickMember' && roomKey) {
          await federation.kickMember(roomKey, String(msg.userId || ''));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'setAdmin' && roomKey) {
          await federation.setRoomAdmin(roomKey, String(msg.userId || ''), Boolean(msg.makeAdmin));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'deleteRoom' && roomKey) {
          const rooms = federation.listAllRooms();
          const target = rooms.find((r) => r.key === roomKey);
          const confirm = await vscode.window.showWarningMessage(
            `Permanently delete Group Chat "#${target?.name || 'this room'}" for all members? Only Group Admins can do this.`,
            { modal: true },
            'Delete Group Chat',
          );
          if (confirm !== 'Delete Group Chat') return;
          await federation.deleteRoomAsAdmin(roomKey);
          if (activeRoomKey === roomKey) {
            activeRoomKey = federation.listAllRooms()[0]?.key || '';
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'leaveRoom' && roomKey && !roomKey.startsWith('local:')) {
          const rooms = federation.listAllRooms();
          const target = rooms.find((r) => r.key === roomKey);
          const confirm = await vscode.window.showWarningMessage(
            `Leave Group Chat "#${target?.name || 'this room'}"?`,
            { modal: true },
            'Leave',
          );
          if (confirm !== 'Leave') return;
          federation.leaveOrDeleteRoom(roomKey);
          if (activeRoomKey === roomKey) {
            activeRoomKey = federation.listAllRooms()[0]?.key || '';
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'requestNameChange' && roomKey) {
          await federation.requestNameChange(roomKey, String(msg.requestedName || ''));
          surface.webview.postMessage({ type: 'toast', message: 'Name change request sent to Group Admins!' });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'decideNameChange' && roomKey) {
          await federation.decideNameChange(roomKey, String(msg.requestId || ''), msg.decision === 'approved' ? 'approved' : 'denied');
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'directRenameMember' && roomKey) {
          const nextName = await vscode.window.showInputBox({
            title: 'Admin: Rename Member',
            prompt: `Enter new display name for ${String(msg.currentName || 'member')}`,
            value: String(msg.currentName || ''),
          });
          if (!nextName?.trim()) return;
          await federation.directRenameMember(roomKey, String(msg.userId || ''), nextName.trim());
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createPoll' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          await federation.createPoll(
            roomKey,
            chId,
            String(msg.question || ''),
            Array.isArray(msg.options) ? msg.options.map(String) : [],
            Boolean(msg.allowMultiple),
          );
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'votePoll' && roomKey) {
          await federation.votePoll(roomKey, String(msg.messageId || ''), String(msg.optionId || ''));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createSchedule' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          await federation.createSchedule(
            roomKey,
            chId,
            String(msg.prompt || ''),
            Number(msg.delayMinutes || 5),
            Number(msg.intervalMinutes || 0),
            typeof msg.modelMention === 'string' && msg.modelMention.trim() ? msg.modelMention.trim() : undefined,
          );
          surface.webview.postMessage({ type: 'toast', message: 'Scheduled AI prompt created!' });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'deleteSchedule' && roomKey) {
          await federation.deleteSchedule(roomKey, String(msg.scheduleId || ''));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'updateProfileName') {
          if (roomKey && !roomKey.startsWith('local:')) {
            surface.webview.postMessage({
              type: 'toast',
              message: 'Your name is locked in joined Group Chats — ask a Group Admin to approve a rename in Group Info.',
            });
            return;
          }
          store.updateLocalProfile({ name: msg.name });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'googleSignIn') {
          await handleGoogleSignIn(context, store, readAiConfig);
          invalidateSecretsCache();
          await broadcastAllSurfaces(true);
        } else if (msg.type === 'githubSignIn') {
          const session = await vscode.authentication.getSession('github', ['read:user'], {
            createIfNone: true,
          });
          if (session) {
            store.updateLocalProfile({
              name: session.account.label,
              authProvider: 'github',
            });
            vscode.window.showInformationMessage(`Signed in as ${session.account.label} (GitHub)`);
            await broadcastAllSurfaces(false);
          }
        } else if (msg.type === 'promptApiKey') {
          await promptAndStoreApiKey(context, msg.provider || 'gemini');
          invalidateSecretsCache();
          await broadcastAllSurfaces(true);
        } else if (msg.type === 'addAi' && roomKey.startsWith('local:')) {
          await hub.addAiToHostedRoom(roomKey.slice('local:'.length), msg.modelId, Boolean(msg.catchUp));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'removeAi' && roomKey.startsWith('local:')) {
          hub.removeAiFromHostedRoom(roomKey.slice('local:'.length), msg.modelId);
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'decideApproval' && roomKey) {
          if (roomKey.startsWith('local:')) {
            federation.decideApproval(roomKey, msg.approvalId, msg.decision);
          } else {
            // Remote peer approving/denying execution on THEIR OWN machine!
            const bundle = await federation.getRoomBundle(roomKey, false);
            const appr = bundle?.approvals.find((a) => a.id === msg.approvalId);
            if (!appr) throw new Error('Approval request not found.');
            if (msg.decision === 'approved') {
              const myFolder = getLocalFolderForRoom(roomKey);
              const execRes = executeRoomTool(myFolder, appr.toolName, appr.toolArgs);
              await federation.completeRemotePeerApproval(roomKey, appr.id, 'approved', execRes);
            } else {
              await federation.completeRemotePeerApproval(roomKey, appr.id, 'denied');
            }
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'previewApprovalDiff' && roomKey.startsWith('local:')) {
          const bundle = await federation.getRoomBundle(roomKey);
          const appr = bundle?.approvals.find((a) => a.id === msg.approvalId);
          if (appr) {
            const uri = vscode.Uri.parse(`${diffScheme}:/approval/${appr.id}.diff`);
            diffProvider.setDocument(uri, appr.previewDiff || JSON.stringify(appr.toolArgs, null, 2));
            await vscode.window.showTextDocument(uri, { preview: true });
          }
        } else if (msg.type === 'openArtifactInVsCode' && roomKey.startsWith('local:')) {
          const bundle = await federation.getRoomBundle(roomKey);
          const art = bundle?.artifacts.find((a) => a.id === msg.artifactId);
          if (art) {
            if (art.oldContent !== undefined && art.newContent !== undefined && art.filePath) {
              const left = vscode.Uri.parse(`${diffScheme}:/before/${art.id}/${art.filePath}`);
              const right = vscode.Uri.parse(`${diffScheme}:/after/${art.id}/${art.filePath}`);
              diffProvider.setDocument(left, art.oldContent);
              diffProvider.setDocument(right, art.newContent);
              await vscode.commands.executeCommand(
                'vscode.diff',
                left,
                right,
                `Group Chat Diff: ${art.filePath} (${art.createdBy})`,
              );
            } else {
              const uri = vscode.Uri.parse(`${diffScheme}:/output/${art.id}.log`);
              diffProvider.setDocument(uri, art.content);
              await vscode.window.showTextDocument(uri, { preview: true });
            }
          }
        } else if (msg.type === 'requestEditorSelection') {
          const ed = vscode.window.activeTextEditor;
          if (!ed) {
            surface.webview.postMessage({ type: 'toast', message: 'Open a file in the editor first.' });
            return;
          }
          const sel = ed.document.getText(ed.selection) || ed.document.getText().slice(0, 1500);
          const rel = vscode.workspace.asRelativePath(ed.document.uri);
          const snippet = `\`${rel}\`\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\``;
          surface.webview.postMessage({ type: 'appendDraft', text: snippet });
        } else if (msg.type === 'copyText') {
          await vscode.env.clipboard.writeText(String(msg.text || ''));
        } else if (msg.type === 'insertIntoEditor') {
          const ed = vscode.window.activeTextEditor;
          if (ed) {
            await ed.edit((builder) => builder.replace(ed.selection, String(msg.text || '')));
          } else {
            await vscode.env.clipboard.writeText(String(msg.text || ''));
          }
        } else if (msg.type === 'handoffToAntigravity') {
          await vscode.env.clipboard.writeText(String(msg.text || ''));
          try {
            await vscode.commands.executeCommand('antigravity.panel.focus');
            vscode.window.showInformationMessage('Prompt copied & Antigravity panel focused — paste to run!');
          } catch {
            vscode.window.showInformationMessage('Copied prompt to clipboard.');
          }
        }
      } catch (err) {
        surface.webview.postMessage({
          type: 'toast',
          message: err instanceof Error ? err.message : String(err),
        });
      }
    });
  };

  // Register Secondary Side Bar WebviewView (sits right next to Antigravity & Claude Code!)
  let primaryViewSurface: BoundWebviewSurface | null = null;
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(
      'workspaceGc.chatView',
      {
        resolveWebviewView(webviewView) {
          if (primaryViewSurface) surfaces.delete(primaryViewSurface);
          const surface: BoundWebviewSurface = { webview: webviewView.webview };
          primaryViewSurface = surface;
          attachWebviewHandlers(surface);
          webviewView.onDidDispose(() => {
            surfaces.delete(surface);
            if (primaryViewSurface === surface) primaryViewSurface = null;
          });
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  // --- Commands ---

  context.subscriptions.push(
    vscode.commands.registerCommand('workspaceGc.selectRoom', async (roomKey: string) => {
      activeRoomKey = roomKey;
      await broadcastAllSurfaces(false);
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
    }),

    vscode.commands.registerCommand('workspaceGc.createRoom', async () => {
      const name = await vscode.window.showInputBox({
        title: 'New Group Chat',
        prompt: 'Enter a name for this Group Chat (each GC is completely isolated)',
        placeHolder: 'e.g. proximity-mesh, backend-api, weekend-game',
      });
      if (!name?.trim()) return;

      const folderPick = await vscode.window.showQuickPick(
        [
          ...(vscode.workspace.workspaceFolders || []).map((f) => ({
            label: `Bind current folder: ${f.name}`,
            description: f.uri.fsPath,
            folderPath: f.uri.fsPath,
          })),
          { label: 'Choose another folder on disk...', description: '', folderPath: '__PICK__' },
          { label: 'No bound folder (chat & snippets only)', description: '', folderPath: '' },
        ],
        { title: 'Isolate this Group Chat to a project folder?' },
      );
      if (!folderPick) return;

      let folderPath = folderPick.folderPath;
      if (folderPath === '__PICK__') {
        const chosen = await vscode.window.showOpenDialog({
          canSelectFolders: true,
          canSelectFiles: false,
          canSelectMany: false,
          openLabel: 'Bind Folder to Group Chat',
        });
        folderPath = chosen?.[0]?.fsPath || '';
      }

      const created = federation.createHostedRoom({ name: name.trim(), folderPath });
      activeRoomKey = created.key;
      await broadcastAllSurfaces(true);
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
    }),

    vscode.commands.registerCommand('workspaceGc.joinRoom', async () => {
      const clip = await vscode.env.clipboard.readText();
      const token = await vscode.window.showInputBox({
        title: "Join Friend's Group Chat",
        prompt: 'Paste the wsvs1:... Secure Invite Token from your friend',
        value: clip.trim().startsWith('wsvs1:') ? clip.trim() : '',
        placeHolder: 'wsvs1:...',
      });
      if (!token?.trim()) return;
      const displayName = await vscode.window.showInputBox({
        title: 'Choose Your Display Name (Locked After Joining)',
        prompt: 'Set the name teammates will see in this Group Chat. After joining, only a Group Admin can change it.',
        value: federation.getLocalUser().name,
        placeHolder: 'e.g. Pradyumna',
      });
      if (displayName === undefined) return;
      const joined = await federation.joinRemoteRoomByToken(token.trim(), displayName.trim());
      activeRoomKey = joined.key;
      await broadcastAllSurfaces(false);
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
      vscode.window.showInformationMessage(`Connected to #${joined.name}!`);
    }),

    vscode.commands.registerCommand('workspaceGc.copyInvite', async (item?: { room?: { key: string; name: string } }) => {
      const key = item?.room?.key || activeRoomKey;
      if (!key) {
        vscode.window.showWarningMessage('Create or select a Group Chat first.');
        return;
      }
      const token = federation.buildInviteToken(key);
      await vscode.env.clipboard.writeText(token);
      const t = hub.getTunnelState();
      const mode = t.status === 'running' ? 'Public Internet' : 'Local Wi-Fi / LAN';
      vscode.window.showInformationMessage(`Copied ${mode} Invite Token to clipboard!`);
    }),

    vscode.commands.registerCommand('workspaceGc.togglePublicTunnel', async () => {
      const cur = hub.getTunnelState();
      if (cur.status === 'running') {
        hub.stopTunnel();
        vscode.window.showInformationMessage('Stopped public internet tunnel.');
      } else {
        await vscode.window.withProgress(
          {
            location: vscode.ProgressLocation.Notification,
            title: 'Starting & verifying public Group Chat tunnel...',
          },
          async () => {
            const st = await hub.startTunnel('auto');
            if (st.status === 'running') {
              vscode.window.showInformationMessage(
                `Public tunnel live via ${st.provider}! Click "Copy Invite Token" to invite remote friends.`,
              );
            } else {
              vscode.window.showErrorMessage(`Tunnel failed: ${st.error}`);
            }
          },
        );
      }
      await broadcastAllSurfaces(false);
    }),

    vscode.commands.registerCommand('workspaceGc.rotateInvite', async (item?: { room?: { key: string } }) => {
      const key = item?.room?.key || activeRoomKey;
      if (!key.startsWith('local:')) return;
      hub.rotateRoomInvite(key.slice('local:'.length));
      const fresh = federation.buildInviteToken(key);
      await vscode.env.clipboard.writeText(fresh);
      vscode.window.showInformationMessage('Old invite tokens revoked. New token copied to clipboard!');
      await broadcastAllSurfaces(false);
    }),

    vscode.commands.registerCommand('workspaceGc.bindFolder', async (item?: { room?: { key: string } }) => {
      const key = item?.room?.key || activeRoomKey;
      if (!key.startsWith('local:')) return;
      const chosen = await vscode.window.showOpenDialog({
        canSelectFolders: true,
        canSelectFiles: false,
        canSelectMany: false,
        openLabel: 'Bind Project Folder',
      });
      if (!chosen?.[0]) return;
      store.updateHostedRoom(key.slice('local:'.length), { folderPath: chosen[0].fsPath });
      await broadcastAllSurfaces(false);
    }),

    vscode.commands.registerCommand('workspaceGc.openInEditorTab', async (item?: { room?: { key: string; name: string } }) => {
      const key = item?.room?.key || activeRoomKey;
      const rooms = federation.listAllRooms();
      const target = rooms.find((r) => r.key === key);
      if (!target) {
        vscode.window.showInformationMessage('Create or join a Group Chat first.');
        return;
      }
      const panel = vscode.window.createWebviewPanel(
        'workspaceGc.roomTab',
        `GC: #${target.name}`,
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true },
      );
      const surface: BoundWebviewSurface = { webview: panel.webview, pinnedRoomKey: target.key };
      attachWebviewHandlers(surface);
      panel.onDidDispose(() => surfaces.delete(surface));
    }),

    vscode.commands.registerCommand('workspaceGc.configureModels', async () => {
      const pick = await vscode.window.showQuickPick(
        [
          {
            label: '$(key) Set Google Gemini API Key (1-click free via Google Account)',
            id: 'gemini-key',
          },
          {
            label: '$(account) Sign in with Google (OAuth 2.0 / Vertex AI)',
            id: 'google-oauth',
          },
          {
            label: '$(github) Verify Identity with GitHub (Built-in VS Code Auth)',
            id: 'github',
          },
          {
            label: '$(server) Configure Local Ollama / LM Studio URL',
            id: 'local-llm',
          },
          {
            label: '$(hubot) Set Optional OpenAI / Anthropic / DeepSeek Key',
            id: 'other-keys',
          },
        ],
        { title: 'Group Chat: AI Models & Authentication' },
      );
      if (!pick) return;

      if (pick.id === 'gemini-key') {
        await promptAndStoreApiKey(context, 'gemini');
      } else if (pick.id === 'google-oauth') {
        await handleGoogleSignIn(context, store, readAiConfig);
      } else if (pick.id === 'github') {
        const s = await vscode.authentication.getSession('github', ['read:user'], { createIfNone: true });
        if (s) store.updateLocalProfile({ name: s.account.label, authProvider: 'github' });
      } else if (pick.id === 'local-llm') {
        await vscode.commands.executeCommand('workbench.action.openSettings', 'workspaceGc');
      } else if (pick.id === 'other-keys') {
        const sub = await vscode.window.showQuickPick(['chatgpt', 'claude', 'deepseek'], {
          title: 'Select provider key to store in OS Keyring',
        });
        if (sub) await promptAndStoreApiKey(context, sub);
      }
      await broadcastAllSurfaces(true);
    }),

    vscode.commands.registerCommand('workspaceGc.sendSelectionToChat', async () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed) return;
      const sel = ed.document.getText(ed.selection);
      if (!sel) return;
      const rel = vscode.workspace.asRelativePath(ed.document.uri);
      const snippet = `\`${rel}\`\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\``;
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
      for (const s of surfaces) {
        if (!s.pinnedRoomKey) s.webview.postMessage({ type: 'appendDraft', text: snippet });
      }
    }),

    vscode.commands.registerCommand('workspaceGc.leaveOrDeleteRoom', async (item?: { room?: { key: string; name: string; kind: string } }) => {
      const key = item?.room?.key || activeRoomKey;
      const target = federation.listAllRooms().find((r) => r.key === key);
      if (!target) return;
      const verb = target.kind === 'hosted' ? 'Delete' : 'Leave';
      const confirm = await vscode.window.showWarningMessage(
        `${verb} Group Chat "#${target.name}"?`,
        { modal: true },
        verb,
      );
      if (confirm !== verb) return;
      federation.leaveOrDeleteRoom(target.key);
      if (activeRoomKey === target.key) {
        activeRoomKey = federation.listAllRooms()[0]?.key || '';
      }
      await broadcastAllSurfaces(false);
    }),

    vscode.commands.registerCommand('workspaceGc.refreshTree', () => {
      clearAgyCaches();
      broadcastAllSurfaces(true).catch(() => {});
    }),

    vscode.commands.registerCommand('workspaceGc.setupAntigravityCli', async () => {
      await runSetupAntigravityCli();
    }),
  );
}

async function promptAndStoreApiKey(
  context: vscode.ExtensionContext,
  provider: string,
): Promise<void> {
  if (provider === 'gemini' || provider === 'google-oauth' || provider === 'antigravity') {
    const action = await vscode.window.showInformationMessage(
      'Paste a Gemini API Key (stored encrypted in your OS Keyring), or open Google AI Studio signed in with your Google Account.',
      'Enter API Key',
      'Open Google AI Studio',
    );
    if (action === 'Open Google AI Studio') {
      await vscode.env.openExternal(vscode.Uri.parse('https://aistudio.google.com/app/api-keys'));
    }
    if (!action) return;
    const key = await vscode.window.showInputBox({
      title: 'Google Gemini API Key (Encrypted OS Keyring)',
      password: true,
      placeHolder: 'AIza...',
    });
    if (key !== undefined) {
      await context.secrets.store(SECRET_KEYS.gemini, key.trim());
      vscode.window.showInformationMessage('Gemini API key saved securely to OS Keyring.');
    }
    return;
  }

  const slot =
    provider === 'chatgpt'
      ? SECRET_KEYS.chatgpt
      : provider === 'claude'
        ? SECRET_KEYS.claude
        : provider === 'deepseek'
          ? SECRET_KEYS.deepseek
          : SECRET_KEYS.customOpenAi;

  const key = await vscode.window.showInputBox({
    title: `${provider.toUpperCase()} API Key (Encrypted OS Keyring)`,
    password: true,
    placeHolder: 'Paste API key...',
  });
  if (key !== undefined) {
    await context.secrets.store(slot, key.trim());
    vscode.window.showInformationMessage(`${provider} key saved to OS Keyring.`);
  }
}

async function handleGoogleSignIn(
  context: vscode.ExtensionContext,
  store: WorkspaceGcStore,
  readAiConfig: () => AiRuntimeConfig,
): Promise<void> {
  const cfg = readAiConfig();
  if (!cfg.googleOAuthClientId) {
    const choice = await vscode.window.showInformationMessage(
      'To use Google models with your Google Account: click "Open Google AI Studio" for an instant key, or set a Desktop OAuth Client ID for browser OAuth.',
      'Open Google AI Studio (Instant)',
      'Set OAuth Client ID',
    );
    if (choice === 'Open Google AI Studio (Instant)') {
      await vscode.env.openExternal(vscode.Uri.parse('https://aistudio.google.com/app/api-keys'));
      await promptAndStoreApiKey(context, 'gemini');
    } else if (choice === 'Set OAuth Client ID') {
      await vscode.commands.executeCommand(
        'workbench.action.openSettings',
        'workspaceGc.googleOAuthClientId',
      );
    }
    return;
  }

  const res = await runGooglePkceSignIn(cfg.googleOAuthClientId, async (url) => {
    await vscode.env.openExternal(vscode.Uri.parse(url));
  });
  await context.secrets.store(SECRET_KEYS.googleAccess, res.accessToken);
  if (res.refreshToken) {
    await context.secrets.store(SECRET_KEYS.googleRefresh, res.refreshToken);
  }
  await context.secrets.store(SECRET_KEYS.googleEmail, res.email);
  store.updateLocalProfile({
    name: res.name,
    email: res.email,
    authProvider: 'google',
  });
  vscode.window.showInformationMessage(`Signed in with Google as ${res.email}!`);
}

export function deactivate(): void {}
