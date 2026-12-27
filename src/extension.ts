import { execFile, spawn } from 'child_process';
import * as crypto from 'crypto';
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
  buildCrossGroupSoloContext,
  clearModelDiscoveryCache,
  discoverModels,
  extractEmbeddedToolCalls,
  ROOM_TOOL_SPECS,
  runGooglePkceSignIn,
  runRoomAi,
  type AiRuntimeConfig,
  type CrossGroupRoomSnapshot,
  type VsCodeLmBridge,
} from './ai';
import {
  checkLatestGithubRelease,
  downloadVsixToDir,
  type GithubReleaseUpdateInfo,
} from './autoUpdater';
import {
  capturePreState,
  createManualCheckpoint,
  finalizeCheckpoint,
  getCheckpointFiles,
  listCheckpoints,
  rollbackCheckpoint,
} from './checkpoints';
import { executeRoomTool, READ_ONLY_TOOLS } from './executor';
import { FederationManager } from './federation';
import { CyberproofHostHub } from './hub';
import {
  ensureLocalAiServerRunning,
  getLocalAiRuntimeStatus,
  type LocalAiRuntimeStatus,
} from './localAiRuntime';
import { writeMergeBase } from './mergeEngine';
import { isSensitiveFilePath, resolveJailedPath } from './security';
import { WorkspaceGcStore } from './store';
import {
  buildProjectManifest,
  diffProjectManifests,
  ensureDefaultProjectFolder,
  runGitAutoSync,
  writeJailedSyncPayloads,
} from './syncEngine';
import { buildResolvedTheme } from './themeResolver';
import { RoomsTreeProvider } from './treeView';
import type {
  AiModelDescriptor,
  ChatAttachment,
  PeerActivity,
  ProjectSyncManifest,
  ProviderSecrets,
  ResolvedVsCodeTheme,
  RoomApproval,
  SyncStatus,
  TerminalRunCard,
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
  let lastActiveTextEditor: vscode.TextEditor | undefined =
    vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.scheme === 'file'
      ? vscode.window.activeTextEditor
      : undefined;
  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(diffScheme, diffProvider),
  );

  let cachedSecrets: ProviderSecrets | null = null;
  const invalidateSecretsCache = () => {
    cachedSecrets = null;
    clearModelDiscoveryCache();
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
      localAiUrl: cfg.get<string>('localAiUrl', 'http://127.0.0.1:8080/v1'),
      localModelsDir: cfg.get<string>('localModelsDir', ''),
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
    getLocalAiFullPerms: () =>
      vscode.workspace.getConfiguration('workspaceGc').get<boolean>('localAiFullPerms', true),
    getDefaultFolderPath: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '',
    getPermanentTunnelUrl: () =>
      vscode.workspace.getConfiguration('workspaceGc').get<string>('permanentTunnelUrl', '').trim(),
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

  // Auto-resume public tunnel on reload using persisted subdomain so friends reconnect automatically!
  if (store.getTunnelAutoResume()) {
    hub.startTunnel('auto').catch(() => {});
  }

  // Non-blocking auto-start of Local GPU Coding AI (llama-server on RTX GPU, 4 parallel slots)
  let cachedLocalAiStatus: LocalAiRuntimeStatus = {
    running: false,
    url: readAiConfig().localAiUrl || 'http://127.0.0.1:8080/v1',
    binaryPath: '',
    ollamaInstalled: false,
    modelPath: '',
    modelName: '',
    parallelSlots: 4,
    detectedModels: [],
  };
  const refreshLocalAiBackground = async (autoStart = false) => {
    const aiCfg = readAiConfig();
    const url = aiCfg.localAiUrl || 'http://127.0.0.1:8080/v1';
    const extraDirs = aiCfg.localModelsDir ? [aiCfg.localModelsDir] : [];
    if (autoStart) {
      await ensureLocalAiServerRunning(url, undefined, extraDirs).catch(() => {});
    }
    cachedLocalAiStatus = await getLocalAiRuntimeStatus(url, extraDirs);
    // Auto-attach Host's live Local GPU Coding AI as #general base model for any existing hosted room without one!
    if (cachedLocalAiStatus.running) {
      const hostLocals = await hub.getHostSharedLocalModels().catch(() => []);
      if (hostLocals.length > 0) {
        const baseModel = hostLocals[0];
        let updatedAny = false;
        for (const r of store.listHostedRooms()) {
          if (!r.aiModels.some((m) => m.id === baseModel.id)) {
            store.addAiModelToRoom(r.id, baseModel);
            updatedAny = true;
          }
          if (!r.baseModelId) {
            store.updateHostedRoom(r.id, { baseModelId: baseModel.id });
            updatedAny = true;
          }
        }
        if (updatedAny) {
          broadcastAllSurfaces(false).catch(() => {});
        }
      }
    }
    for (const s of surfaces) {
      s.webview.postMessage({ type: 'localAiStatus', localAiStatus: cachedLocalAiStatus });
    }
  };
  refreshLocalAiBackground(true).catch(() => {});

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
    isVisible?: () => boolean;
  }
  const surfaces = new Set<BoundWebviewSurface>();

  // --- Unread Message Notification System ---
  interface UnreadNotificationEntry {
    roomKey: string;
    roomName: string;
    channelId: string;
    senderName: string;
    preview: string;
    createdAt: string;
  }
  const unreadByRoomChannel = new Map<string, Map<string, number>>();
  const recentUnreadItems: UnreadNotificationEntry[] = [];
  const notifiedMsgIds = new Set<string>();
  const lastPopupAtByRoom = new Map<string, number>();
  let primaryWebviewView: vscode.WebviewView | null = null;

  const unreadStatusBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 95);
  unreadStatusBar.command = 'workspaceGc.openNextUnread';
  context.subscriptions.push(unreadStatusBar);

  const getTotalUnread = (): number => {
    let total = 0;
    for (const chMap of unreadByRoomChannel.values()) {
      for (const n of chMap.values()) total += n;
    }
    return total;
  };

  const getUnreadCountsRecord = (): Record<string, Record<string, number>> => {
    const out: Record<string, Record<string, number>> = {};
    for (const [rk, chMap] of unreadByRoomChannel.entries()) {
      const inner: Record<string, number> = {};
      for (const [cid, count] of chMap.entries()) {
        if (count > 0) inner[cid] = count;
      }
      if (Object.keys(inner).length > 0) out[rk] = inner;
    }
    return out;
  };

  const syncUnreadIndicators = () => {
    const total = getTotalUnread();
    const byRoom = new Map<string, number>();
    for (const [rk, chMap] of unreadByRoomChannel.entries()) {
      let sum = 0;
      for (const n of chMap.values()) sum += n;
      if (sum > 0) byRoom.set(rk, sum);
    }
    treeProvider.setUnreadCounts(byRoom);

    if (primaryWebviewView) {
      primaryWebviewView.badge =
        total > 0
          ? { value: total, tooltip: `${total} unread Group Chat message${total === 1 ? '' : 's'}` }
          : undefined;
    }

    if (total > 0) {
      unreadStatusBar.text = `$(bell-dot) Workspace: ${total} unread`;
      unreadStatusBar.tooltip = `${total} unread Workspace message${total === 1 ? '' : 's'} — click to open`;
      unreadStatusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
      unreadStatusBar.show();
    } else {
      unreadStatusBar.hide();
    }
  };

  const markChannelRead = (roomKey: string, channelId: string) => {
    if (!roomKey) return;
    const chId = channelId || 'general';
    const chMap = unreadByRoomChannel.get(roomKey);
    if (chMap && chMap.has(chId)) {
      chMap.delete(chId);
      if (chMap.size === 0) unreadByRoomChannel.delete(roomKey);
    }
    for (let i = recentUnreadItems.length - 1; i >= 0; i -= 1) {
      if (recentUnreadItems[i].roomKey === roomKey && recentUnreadItems[i].channelId === chId) {
        recentUnreadItems.splice(i, 1);
      }
    }
    syncUnreadIndicators();
  };

  const markAllRead = () => {
    unreadByRoomChannel.clear();
    recentUnreadItems.length = 0;
    syncUnreadIndicators();
  };

  const isUserViewingChannel = (roomKey: string, channelId: string): boolean => {
    for (const s of surfaces) {
      const visible = s.isVisible ? s.isVisible() : false;
      if (!visible) continue;
      const targetKey = s.pinnedRoomKey || activeRoomKey;
      if (targetKey === roomKey && getActiveChannel(roomKey) === channelId) {
        return true;
      }
    }
    return false;
  };

  const handleIncomingUnreadMessage = (roomKey: string, rawMsg: Record<string, unknown>) => {
    const msgId = String(rawMsg.id || '');
    if (!msgId || notifiedMsgIds.has(msgId)) return;
    notifiedMsgIds.add(msgId);
    if (notifiedMsgIds.size > 2000) {
      const first = notifiedMsgIds.values().next().value;
      if (first) notifiedMsgIds.delete(first);
    }

    const senderType = String(rawMsg.senderType || '');
    if (senderType === 'system') return;

    const myUid = federation.getMyUserIdForRoom(roomKey);
    const senderId = String(rawMsg.senderId || '');
    if (senderType === 'human' && senderId && senderId === myUid) return;

    const channelId = String(rawMsg.channelId || 'general');
    if (isUserViewingChannel(roomKey, channelId)) return;

    let chMap = unreadByRoomChannel.get(roomKey);
    if (!chMap) {
      chMap = new Map<string, number>();
      unreadByRoomChannel.set(roomKey, chMap);
    }
    chMap.set(channelId, (chMap.get(channelId) || 0) + 1);

    const roomObj = federation.listAllRooms().find((r) => r.key === roomKey);
    const roomName = roomObj?.name || 'Group Chat';
    const senderName = String(rawMsg.senderName || 'Teammate');
    const content = String(rawMsg.content || '').replace(/\s+/g, ' ').trim();
    const preview = content.length > 90 ? `${content.slice(0, 90)}...` : content || '(attachment)';

    recentUnreadItems.unshift({
      roomKey,
      roomName,
      channelId,
      senderName,
      preview,
      createdAt: String(rawMsg.createdAt || new Date().toISOString()),
    });
    if (recentUnreadItems.length > 30) recentUnreadItems.length = 30;

    syncUnreadIndicators();

    const notifMode = vscode.workspace
      .getConfiguration('workspaceGc')
      .get<string>('notifications', 'all');
    if (notifMode === 'off') return;

    const myName = federation.getLocalUser().name || '';
    const isMentioned =
      Boolean(myName) &&
      new RegExp(`@${myName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(content);
    if (notifMode === 'mentions' && !isMentioned) return;

    const now = Date.now();
    const lastPop = lastPopupAtByRoom.get(roomKey) || 0;
    if (now - lastPop < 4500) return;
    lastPopupAtByRoom.set(roomKey, now);

    const chTag = channelId === 'general' ? '' : ` / #${channelId}`;
    vscode.window
      .showInformationMessage(
        `[#${roomName}${chTag}] ${senderName}: ${preview}`,
        'Open Chat',
        'Mute Notifications',
      )
      .then(async (choice) => {
        if (choice === 'Open Chat') {
          activeRoomKey = roomKey;
          activeChannelByRoom.set(roomKey, channelId);
          markChannelRead(roomKey, channelId);
          await broadcastAllSurfaces(false);
          await vscode.commands.executeCommand('workspaceGc.chatView.focus');
        } else if (choice === 'Mute Notifications') {
          await vscode.workspace
            .getConfiguration('workspaceGc')
            .update('notifications', 'off', vscode.ConfigurationTarget.Global);
        }
      });
  };

  let activeRoomKey = federation.listAllRooms()[0]?.key || '';
  const activeChannelByRoom = new Map<string, string>();
  const getActiveChannel = (roomKey: string) => activeChannelByRoom.get(roomKey) || 'general';
  const manifestByRoom = new Map<string, ProjectSyncManifest>();
  const syncStatusByRoom = new Map<string, SyncStatus>();
  const syncDebounceTimers = new Map<string, NodeJS.Timeout>();
  const syncInFlightRooms = new Set<string>();
  const roomWatchers = new Map<string, fs.FSWatcher>();
  const suppressWatchUntil = new Map<string, number>();
  /** Maps cached peer-device editor temp file paths back to (roomKey, peerUserId, peerName, relPath) */
  const peerCacheMap = new Map<string, { roomKey: string; peerUserId: string; peerName: string; relPath: string }>();
  /** Tracks AbortControllers for active local/remote-user AI streams so Stop works immediately */
  const localStreamControllers = new Map<string, AbortController>();
  treeProvider.setActiveRoomKey(activeRoomKey);

  const ensureRoomWatcher = (roomKey: string, folderPath: string) => {
    if (!folderPath || !fs.existsSync(folderPath)) return;
    if (roomWatchers.has(roomKey)) {
      try { roomWatchers.get(roomKey)?.close(); } catch { /* ignore */ }
      roomWatchers.delete(roomKey);
    }
    try {
      const watcher = fs.watch(folderPath, { recursive: true }, (_ev, filename) => {
        const nameStr = String(filename || '').replace(/\\/g, '/');
        if (!nameStr) return;
        if (/(^|\/)(\.git|node_modules|dist|out|\.next|build|__pycache__|\.venv)(\/|$)/.test(nameStr)) return;
        if (isSensitiveFilePath(nameStr)) return;
        if ((suppressWatchUntil.get(roomKey) || 0) > Date.now()) return;
        const autoSync = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('autoSyncFiles', true);
        if (!autoSync) return;

        const prevTimer = syncDebounceTimers.get(`watch:${roomKey}`);
        if (prevTimer) clearTimeout(prevTimer);
        syncDebounceTimers.set(
          `watch:${roomKey}`,
          setTimeout(() => {
            syncDebounceTimers.delete(`watch:${roomKey}`);
            if (roomKey.startsWith('local:')) {
              hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), [nameStr]);
              refreshManifestAndSync(roomKey, false).catch(() => {});
            } else {
              federation
                .syncPushRemoteRoom(roomKey, [nameStr])
                .then(() => refreshManifestAndSync(roomKey, false))
                .catch(() => {});
            }
          }, 750),
        );
      });
      roomWatchers.set(roomKey, watcher);
    } catch {
      // recursive fs.watch unsupported on some FS/OS combos; onDidSaveTextDocument still handles saves
    }
  };
  context.subscriptions.push({
    dispose: () => {
      for (const w of roomWatchers.values()) {
        try { w.close(); } catch { /* ignore */ }
      }
      roomWatchers.clear();
    },
  });

  const emitProjectFilesToSurfaces = (roomKey: string, manifest: ProjectSyncManifest | null, status: SyncStatus) => {
    for (const s of surfaces) {
      if ((s.pinnedRoomKey || activeRoomKey) === roomKey) {
        s.webview.postMessage({ type: 'projectFiles', roomKey, manifest, syncStatus: status });
      }
    }
  };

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

  const refreshManifestAndSync = async (roomKey: string, allowAutoPull = true): Promise<ProjectSyncManifest | null> => {
    if (!roomKey) return null;
    if (syncInFlightRooms.has(roomKey)) {
      return manifestByRoom.get(roomKey) || null;
    }
    syncInFlightRooms.add(roomKey);
    const isRemote = !roomKey.startsWith('local:');
    const localMirrorPath = getLocalFolderForRoom(roomKey);
    const autoSync = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('autoSyncFiles', true);

    const initialStatus: SyncStatus = {
      state: 'syncing',
      localMirrorPath,
      fileCount: manifestByRoom.get(roomKey)?.files.filter((f) => f.type === 'file').length || 0,
      revision: manifestByRoom.get(roomKey)?.revision || 1,
      lastSyncedAt: syncStatusByRoom.get(roomKey)?.lastSyncedAt || '',
      detail: isRemote ? 'Fetching file list from Host...' : 'Scanning project files...',
    };
    syncStatusByRoom.set(roomKey, initialStatus);
    emitProjectFilesToSurfaces(roomKey, manifestByRoom.get(roomKey) || null, initialStatus);

    try {
      // 1. Fetch manifest FIRST so teammates immediately see all files & can open any file right away!
      const manifest = await federation.fetchProjectManifest(roomKey);
      manifestByRoom.set(roomKey, manifest);
      const totalFiles = manifest.files.filter((f) => f.type === 'file').length;

      if (isRemote && allowAutoPull && autoSync && totalFiles > 0) {
        const pullingStatus: SyncStatus = {
          state: 'syncing',
          localMirrorPath: getLocalFolderForRoom(roomKey),
          fileCount: totalFiles,
          revision: manifest.revision,
          lastSyncedAt: syncStatusByRoom.get(roomKey)?.lastSyncedAt || '',
          detail: `Syncing ${totalFiles} files to offline copy (click any file to open now)...`,
        };
        syncStatusByRoom.set(roomKey, pullingStatus);
        emitProjectFilesToSurfaces(roomKey, manifest, pullingStatus);
      }

      // 2. Pull changed/missing files into offline mirror using the already-fetched manifest
      let detail = totalFiles > 0 ? `Offline copy synced (${totalFiles} files)` : 'Folder is empty';
      if (isRemote && allowAutoPull && autoSync) {
        suppressWatchUntil.set(roomKey, Date.now() + 2500);
        const pullRes = await federation.syncPullRemoteRoom(roomKey, undefined, manifest);
        suppressWatchUntil.set(roomKey, Date.now() + 1800);
        detail =
          pullRes.pulledCount > 0
            ? `Pulled ${pullRes.pulledCount} updated file(s) to offline copy`
            : `Offline copy synced (${pullRes.totalFiles} files)`;
      } else if (!isRemote) {
        detail = `Host folder (${totalFiles} files)`;
      }
      const watchTarget = getLocalFolderForRoom(roomKey);
      if (watchTarget && !roomWatchers.has(roomKey)) {
        ensureRoomWatcher(roomKey, watchTarget);
      }

      const status: SyncStatus = {
        state: 'synced',
        localMirrorPath: getLocalFolderForRoom(roomKey),
        fileCount: totalFiles,
        revision: manifest.revision,
        lastSyncedAt: new Date().toISOString(),
        detail,
      };
      syncStatusByRoom.set(roomKey, status);
      emitProjectFilesToSurfaces(roomKey, manifest, status);
      return manifest;
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : 'Sync failed';
      const friendlyDetail = /404|Endpoint not found/i.test(rawMsg)
        ? 'Host needs to update Workspace to v0.5.2+ to share files.'
        : /abort/i.test(rawMsg)
          ? 'Sync timed out — click Pull Now to retry (or Host can restart tunnel).'
          : rawMsg;
      const status: SyncStatus = {
        state: 'error',
        localMirrorPath,
        fileCount: manifestByRoom.get(roomKey)?.files.filter((f) => f.type === 'file').length || 0,
        revision: manifestByRoom.get(roomKey)?.revision || 0,
        lastSyncedAt: new Date().toISOString(),
        detail: friendlyDetail,
      };
      syncStatusByRoom.set(roomKey, status);
      emitProjectFilesToSurfaces(roomKey, manifestByRoom.get(roomKey) || null, status);
      return manifestByRoom.get(roomKey) || null;
    } finally {
      syncInFlightRooms.delete(roomKey);
    }
  };

  // Initial offline pull for all joined remote rooms on startup
  for (const rec of store.listJoinedRemoteRooms()) {
    refreshManifestAndSync(rec.key, true).catch(() => {});
  }

  // Auto Push/Pull on VS Code File Save! (Host save -> notify peers; Remote save -> push to Host!)
  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (doc.uri.scheme !== 'file') return;
      const savedPath = path.resolve(doc.uri.fsPath);

      // Direct save-back to a remote teammate's shared PC folder!
      const peerEntry = peerCacheMap.get(savedPath);
      if (peerEntry) {
        const text = doc.getText();
        federation
          .writePeerFile(peerEntry.roomKey, peerEntry.peerUserId, peerEntry.relPath, text, 'utf8')
          .then(() => {
            for (const s of surfaces) {
              if ((s.pinnedRoomKey || activeRoomKey) === peerEntry.roomKey) {
                s.webview.postMessage({
                  type: 'toast',
                  message: `Saved ${peerEntry.relPath} directly to ${peerEntry.peerName}'s PC!`,
                });
              }
            }
          })
          .catch((err) => {
            vscode.window.showErrorMessage(
              `Failed to save to ${peerEntry.peerName}'s PC: ${err instanceof Error ? err.message : String(err)}`,
            );
          });
        return;
      }

      const autoSync = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('autoSyncFiles', true);
      const autoGit = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('autoGitSync', false);
      if (!autoSync) return;

      for (const r of store.listHostedRooms()) {
        if (r.folderPath && savedPath.startsWith(path.resolve(r.folderPath) + path.sep)) {
          const rel = path.relative(r.folderPath, savedPath).split(path.sep).join('/');
          hub.notifyHostedFilesChanged(r.id, [rel]);
          if (autoGit) {
            setTimeout(() => runGitAutoSync(r.folderPath, 'push'), 500);
          }
          return;
        }
      }

      for (const rec of store.listJoinedRemoteRooms()) {
        if (rec.localFolderPath && savedPath.startsWith(path.resolve(rec.localFolderPath) + path.sep)) {
          const rel = path.relative(rec.localFolderPath, savedPath).split(path.sep).join('/');
          federation
            .syncPushRemoteRoom(rec.key, [rel])
            .then((res) => {
              if (res.pushedCount > 0) {
                refreshManifestAndSync(rec.key, false).catch(() => {});
              }
            })
            .catch(() => {});
          return;
        }
      }
    }),
  );

  // Run a private Solo AI agentic loop using Host's shared Local GPU AI (100% private to this teammate!)
  const collectAllGroupChatsSoloContext = async (activeKey: string): Promise<string> => {
    const allRooms = federation.listAllRooms();
    const snapshots: CrossGroupRoomSnapshot[] = [];
    for (const summary of allRooms) {
      try {
        const b = await federation.getRoomBundle(summary.key, false);
        const r = b?.room || summary;
        snapshots.push({
          key: r.key,
          name: r.name,
          kind: r.kind,
          projectTag: r.projectTag,
          folderPath: r.folderPath,
          branchName: r.branchName,
          notes: r.notes,
          members: (r.memberProfiles || []).map((p) => p.name).filter(Boolean),
          channels: (r.channels || []).map((c) => c.name || c.id).filter(Boolean),
          aiModels: (r.aiModels || []).map((m) => `${m.label} (${m.mention})`),
          messages: b?.messages || [],
        });
      } catch {
        snapshots.push({
          key: summary.key,
          name: summary.name,
          kind: summary.kind,
          projectTag: summary.projectTag,
          folderPath: summary.folderPath,
          branchName: summary.branchName,
          notes: summary.notes,
          members: (summary.memberProfiles || []).map((p) => p.name).filter(Boolean),
          channels: (summary.channels || []).map((c) => c.name || c.id).filter(Boolean),
          aiModels: (summary.aiModels || []).map((m) => `${m.label} (${m.mention})`),
          messages: [],
        });
      }
    }
    return buildCrossGroupSoloContext({ activeRoomKey: activeKey, rooms: snapshots });
  };

  const runHostSharedLocalAiSolo = async (
    roomKey: string,
    model: AiModelDescriptor,
    roomName: string,
    localFolder: string,
    history: ReturnType<typeof store.listSoloMessages>,
    surface: BoundWebviewSurface,
    crossGroupContext = '',
  ) => {
    const me = federation.getLocalUser();
    const localFullPerms = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('localAiFullPerms', true);
    const toolEvents: Array<{ tool: string; ok: boolean; preview?: string; targetName?: string }> = [];
    const thoughts: string[] = [`Using Host's shared Local GPU AI (${model.label}) privately in Solo AI`];
    const hasFolder = Boolean(localFolder && fs.existsSync(localFolder));

    const systemPrompt = [
      `You are **${model.label}**, assisting ${me.name} privately inside Solo AI for project "${roomName}".`,
      hasFolder
        ? `User's local project mirror folder: \`${localFolder}\`. Read real files via tools before answering or editing.`
        : 'No local folder bound yet.',
      'When asked to create, edit, patch, read, list, delete files or run commands, ALWAYS invoke the matching tool (`write_file`, `patch_file`, `read_file`, `list_files`, `delete_file`, `create_directory`, `move_file`, `run_command`).',
      'NEVER claim you created, edited, saved, or deleted a file unless you ACTUALLY invoked a tool and received ok: true. Use the exact filename requested.',
      'Be concise, practical, and write clean production code.',
      crossGroupContext,
    ]
      .filter(Boolean)
      .join('\n\n');

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: systemPrompt },
      ...history
        .filter((m) => m.senderType !== 'system')
        .slice(-16)
        .map((m) => ({
          role: m.senderType === 'ai' ? 'assistant' : 'user',
          content: m.content.length > 2400 ? `${m.content.slice(0, 2400)}\n... [truncated]` : m.content,
        })),
    ];
    const tools = hasFolder
      ? ROOM_TOOL_SPECS.map((fn) => ({ type: 'function', function: fn }))
      : undefined;

    let finalText = '';
    let totalToolsExecuted = 0;
    let nudgedHallucination = false;
    const lastUserSoloText = [...history].reverse().find((m) => m.senderType === 'human')?.content || '';
    for (let step = 0; step < 8; step += 1) {
      surface.webview.postMessage({
        type: 'streamDelta',
        payload: {
          roomKey,
          channelId: 'solo',
          streamId: `solo_host_local_${roomKey}`,
          senderName: `${model.label} (Host GPU · Private)`,
          text: step === 0 ? 'Thinking on Host RTX GPU...' : `Running coding step ${step + 1}...`,
          done: false,
        },
      });

      const data = await federation.proxyHostLocalAiChat(roomKey, {
        modelId: model.id,
        messages,
        tools,
        temperature: 0.2,
      });

      const choices = (data.choices as Array<{
        message?: {
          role?: string;
          content?: string;
          tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
        };
      }>) || [];
      const msg = choices[0]?.message || { role: 'assistant', content: '' };
      messages.push(msg as Record<string, unknown>);
      const calls: Array<{ id?: string; function?: { name?: string; arguments?: string } }> = [
        ...(msg.tool_calls || []),
      ];

      if (calls.length === 0 && hasFolder && msg.content) {
        const embedded = extractEmbeddedToolCalls(String(msg.content));
        if (embedded.calls.length > 0) {
          for (const ec of embedded.calls) {
            calls.push({ id: ec.id, function: { name: ec.name, arguments: JSON.stringify(ec.arguments) } });
          }
          messages.pop();
          messages.push({
            role: 'assistant',
            content: embedded.cleanedText || null,
            tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: c.function })),
          });
        }
      }

      if (calls.length === 0) {
        const msgStr = String(msg.content || '').replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();
        if (hasFolder && totalToolsExecuted === 0 && !nudgedHallucination) {
          const asked = /\b(create|make|write|add|edit|update|modify|patch|delete|remove|rename|move|save)\b/i.test(lastUserSoloText);
          const claimed =
            /\b(i have|i've|successfully|just|already)\s+(created|written|wrote|saved|updated|modified|deleted|removed|made|patched)\b/i.test(msgStr) ||
            /\bcreated\s+(a\s+)?(new\s+)?[^\n]*file/i.test(msgStr);
          if (asked && claimed) {
            nudgedHallucination = true;
            messages.push({
              role: 'user',
              content:
                'SYSTEM VERIFICATION FAILED: You did NOT invoke any file tool, so NOTHING was changed on disk. Call the exact tool now inside <tool_call>{"name":"write_file","arguments":{"path":"<exact_filename>","content":"..."}}</tool_call>.',
            });
            continue;
          }
        }
        finalText = msgStr || 'Done.';
        break;
      }

      for (const tc of calls) {
        const name = tc.function?.name || '';
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          args = {};
        }
        totalToolsExecuted += 1;
        thoughts.push(name);
        if (!READ_ONLY_TOOLS.has(name) && !localFullPerms) {
          const confirm = await vscode.window.showWarningMessage(
            `[${model.label}] Allow ${name} on your local offline mirror?`,
            'Approve',
            'Deny',
          );
          if (confirm !== 'Approve') {
            toolEvents.push({ tool: name, ok: false, preview: 'Denied by user', targetName: me.name });
            messages.push({
              role: 'tool',
              tool_call_id: tc.id || `call_${step}`,
              content: JSON.stringify({ ok: false, output: 'Denied by user.' }),
            });
            continue;
          }
        }
        const execRes = executeRoomTool(localFolder, name, args);
        toolEvents.push({ tool: name, ok: execRes.ok, preview: execRes.output.slice(0, 160), targetName: me.name });
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${step}`,
          content: JSON.stringify({ ok: execRes.ok, output: execRes.output.slice(0, 6000) }),
        });
      }
    }

    surface.webview.postMessage({
      type: 'streamDelta',
      payload: {
        roomKey,
        channelId: 'solo',
        streamId: `solo_host_local_${roomKey}`,
        senderName: `${model.label} (Host GPU · Private)`,
        text: finalText,
        done: true,
      },
    });

    store.addSoloMessage(roomKey, {
      senderType: 'ai',
      senderId: model.id,
      senderName: `${model.label} (Host GPU)`,
      modelId: model.id,
      billedToUserId: me.id,
      billedToUserName: 'Host Local GPU (Free)',
      content: finalText || 'Done.',
      thoughts: thoughts.join('\n'),
      toolEvents,
    });
    await broadcastAllSurfaces(false);
  };

  const matchMentionedLocalModel = (models: AiModelDescriptor[], text: string): AiModelDescriptor | null => {
    const lower = text.toLowerCase();
    const ready = models.filter((m) => m.ready);
    const sorted = [...ready].sort((a, b) => b.mention.length - a.mention.length);
    const makeMentionRe = (escaped: string) =>
      new RegExp(`(?:^|[\\s.,;:!?()\\[\\]{}'"\`]|(?<=\\.[a-z0-9]{1,5}))${escaped}(?![a-z0-9_.-]*\\.[a-z]{2,})(?![a-z0-9_-])`);
    for (const m of sorted) {
      const escaped = m.mention.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (makeMentionRe(escaped).test(lower)) return m;
      if (m.provider === 'orchestrator' && makeMentionRe('@flash').test(lower)) return m;
      if ((m.provider === 'antigravity' || m.provider === 'agy-cli') && makeMentionRe('@agy').test(lower)) return m;
      if ((m.provider === 'local-openai' || m.provider === 'ollama') && makeMentionRe('@(?:local|local-coder|coder)').test(lower)) return m;
    }
    return null;
  };

  const runLocalUserAi = async (
    roomKey: string,
    channelId: string,
    userText: string,
    surface: BoundWebviewSurface,
    triggerMessageId?: string,
    preferredModelId?: string,
  ) => {
    const secrets = await readSecrets();
    const aiCfg = readAiConfig();
    const myModels = await discoverModels(secrets, aiCfg, vsCodeLmBridge);
    const readyModels = myModels.filter((m) => m.ready);
    const isRemoteRoom = !roomKey.startsWith('local:');
    const hostSharedLocals = isRemoteRoom ? await federation.fetchHostSharedLocalModels(roomKey).catch(() => []) : [];

    // In remote rooms, distinguish LIVE local servers from unstarted on-disk Ollama/GGUF entries so friends always route to the Host's live GPU!
    const isLiveLocal = (m: AiModelDescriptor | null) =>
      Boolean(m && (m.provider === 'local-openai' || m.provider === 'ollama') && !/auto-starts/i.test(m.note || ''));
    const remoteHasSharedLocal = federation.isRoomLiveConnected(roomKey) && hostSharedLocals.length > 0;

    // PRIORITY #1 in Solo AI: explicit dropdown pick -> @mention -> Local GPU Coding AI -> Antigravity/Gemini!
    let picked = matchMentionedLocalModel(myModels, userText);
    let useHostSharedLocal = false;

    // If friend matched an UNSTARTED on-disk local model while the Host has that exact live shared model, use the Host's live GPU!
    if (isRemoteRoom && remoteHasSharedLocal && picked && (picked.provider === 'ollama' || picked.provider === 'local-openai') && !isLiveLocal(picked)) {
      const hostMatch =
        hostSharedLocals.find((h) => h.id === picked!.id || h.model === picked!.model || h.mention.toLowerCase() === picked!.mention.toLowerCase()) ||
        null;
      if (hostMatch) {
        if (channelId === 'solo') {
          picked = hostMatch;
          useHostSharedLocal = true;
        } else {
          // Shared channel: defer to the Host hub instead of failing on friend's unstarted 127.0.0.1:11434!
          return;
        }
      }
    }

    if (!picked && preferredModelId) {
      const hostPref = remoteHasSharedLocal ? hostSharedLocals.find((m) => m.id === preferredModelId) : undefined;
      if (hostPref && channelId !== 'solo') {
        // Host hub executes its own shared local GPU model for the whole room
        return;
      }
      const localPref = readyModels.find((m) => m.id === preferredModelId) || null;
      if (localPref && (isLiveLocal(localPref) || !hostPref)) {
        picked = localPref;
      } else if (hostPref && channelId === 'solo') {
        picked = hostPref;
        useHostSharedLocal = true;
      }
    }

    if (channelId === 'solo' && !picked) {
      const matchedHostLocal = matchMentionedLocalModel(hostSharedLocals, userText);
      if (matchedHostLocal) {
        picked = matchedHostLocal;
        useHostSharedLocal = true;
      } else {
        const myLiveLocalGpu = readyModels.find((m) => isLiveLocal(m));
        const myLocalGpu = myLiveLocalGpu || readyModels.find((m) => m.provider === 'local-openai' || m.provider === 'ollama');
        if (myLiveLocalGpu) {
          picked = myLiveLocalGpu;
        } else if (hostSharedLocals.length > 0) {
          picked = hostSharedLocals[0];
          useHostSharedLocal = true;
        } else if (myLocalGpu) {
          picked = myLocalGpu;
        } else {
          picked = readyModels.find((m) => m.provider === 'agy-cli') || readyModels.find((m) => m.provider === 'orchestrator') || readyModels[0] || null;
        }
      }
    } else if (channelId === 'solo' && picked && isRemoteRoom && /(?:^|\s)@(local|local-coder|coder)(?:\b|$)/i.test(userText) && hostSharedLocals.length > 0 && !isLiveLocal(picked)) {
      picked = hostSharedLocals[0];
      useHostSharedLocal = true;
    }

    const wantsSharedBaseAlias =
      channelId !== 'solo' &&
      isRemoteRoom &&
      /(?:^|[\s.,;:!?()[\]{}'"`]|(?<=\.[a-z0-9]{1,5}))@(ai|local|local-coder|coder)(?![a-z0-9_.-]*\.[a-z]{2,})(?![a-z0-9_-])/i.test(userText);

    // If Host is online and exposes a shared local GPU model that matches the friend's @mention in a shared channel, let the Host run it (avoid friend-side `fetch failed`)!
    if (channelId !== 'solo' && isRemoteRoom && remoteHasSharedLocal) {
      const hostMentionMatch = matchMentionedLocalModel(hostSharedLocals, userText);
      if (hostMentionMatch && (!picked || !isLiveLocal(picked))) {
        return;
      }
    }

    // If Host is offline (or active Co-Host has no shared local GPU model), fall back to this member's own local AI so @ai / @local still works!
    if (!picked && wantsSharedBaseAlias && !remoteHasSharedLocal) {
      picked =
        readyModels.find((m) => m.provider === 'local-openai' || m.provider === 'ollama') ||
        readyModels.find((m) => m.provider === 'agy-cli') ||
        readyModels.find((m) => m.provider === 'orchestrator') ||
        readyModels[0] ||
        null;
    }

    if (!picked) {
      if (channelId === 'solo') {
        store.addSoloMessage(roomKey, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content:
            'No AI model is connected yet. Start **Local GPU AI** (free & unlimited) or click **AI** to connect your Google Antigravity account.',
        });
        await broadcastAllSurfaces(false);
      }
      return;
    }

    // In hosted shared channels, Host's hub already runs models added to the room;
    // in remote shared channels, defer @ai/@local-coder ONLY when the live Host/Co-Host actually exposes shared local GPU models!
    if (channelId !== 'solo' && roomKey.startsWith('local:')) return;
    if (wantsSharedBaseAlias && remoteHasSharedLocal) return;

    const bundle = await federation.getRoomBundle(roomKey, false);
    const me = federation.getLocalUser();
    const localFolder = getLocalFolderForRoom(roomKey);
    const roomName = bundle?.room.name || 'Project';
    const history =
      channelId === 'solo'
        ? store.listSoloMessages(roomKey)
        : (bundle?.messages || []).filter((m) => (m.channelId || 'general') === channelId);

    const soloCrossGroupCtx =
      channelId === 'solo' ? await collectAllGroupChatsSoloContext(roomKey).catch(() => '') : '';

    // Private Solo AI powered by Host's RTX GPU (zero latency, 100% private to this teammate!)
    if (channelId === 'solo' && useHostSharedLocal) {
      try {
        await runHostSharedLocalAiSolo(roomKey, picked, roomName, localFolder, history, surface, soloCrossGroupCtx);
      } catch (err) {
        store.addSoloMessage(roomKey, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: `**Host Local AI** error: ${err instanceof Error ? err.message : String(err)}`,
        });
        await broadcastAllSurfaces(false);
      }
      return;
    }

    const toolEvents: Array<{ tool: string; ok: boolean; preview?: string; targetName?: string }> = [];
    const localFullPerms = vscode.workspace.getConfiguration('workspaceGc').get<boolean>('localAiFullPerms', true);
    const isLocalGpuPicked = picked.provider === 'local-openai' || picked.provider === 'ollama';

    const streamId = `local_stream_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const localAbort = new AbortController();
    localStreamControllers.set(streamId, localAbort);
    const isSharedRemote = channelId !== 'solo' && isRemoteRoom;
    const sharedSenderName = `${picked.label} (via ${me.name})`;
    const emitStream = (text: string, done: boolean) => {
      surface.webview.postMessage({
        type: 'streamDelta',
        payload: {
          roomKey,
          channelId,
          streamId,
          senderName: isSharedRemote ? sharedSenderName : picked!.label,
          text,
          done,
        },
      });
      if (isSharedRemote) {
        federation.sendRemoteAiStream(roomKey, {
          channelId,
          streamId,
          senderName: sharedSenderName,
          text,
          done,
        });
      }
    };

    try {
      let lastEmit = 0;
      if (isSharedRemote) emitStream('Thinking...', false);

      // Pre-sync remote mirror BEFORE AI runs so it always edits the latest version of all existing files!
      if (isRemoteRoom && localFolder) {
        suppressWatchUntil.set(roomKey, Date.now() + 2500);
        await federation.syncPullRemoteRoom(roomKey).catch(() => {});
        suppressWatchUntil.set(roomKey, Date.now() + 1200);
      }

      const scopeKey = channelId === 'solo' ? `solo:${roomKey}` : `${roomKey}:${channelId}`;
      const channelMemory = store.refreshChannelMemoryFromMessages(scopeKey, history);
      const resumeConversationId = store.getAgyConversationId(scopeKey, picked.id);
      const beforeManifest =
        localFolder && fs.existsSync(localFolder)
          ? buildProjectManifest(localFolder, roomKey, bundle?.room.filesRevision || 1)
          : null;
      const preCheckpointState =
        localFolder && fs.existsSync(localFolder) ? capturePreState(localFolder) : null;

      const combinedNotes =
        channelId === 'solo' && soloCrossGroupCtx
          ? [bundle?.room.notes || '', soloCrossGroupCtx].filter(Boolean).join('\n\n')
          : bundle?.room.notes || '';

      const aiRes = await runRoomAi({
        model: picked,
        roomName: channelId === 'solo' ? `${roomName} (Private Solo)` : roomName,
        folderPath: localFolder,
        branchName: bundle?.room.branchName || 'main',
        notes: combinedNotes,
        messages: history,
        secrets,
        cfg: aiCfg,
        catchUpMode: false,
        triggerMessageId,
        sessionScope: scopeKey,
        channelMemory,
        resumeConversationId,
        allowAutoTools: localFullPerms,
        signal: localAbort.signal,
        vsCodeLm: vsCodeLmBridge,
        onStatus: (_st, detail) => {
          surface.webview.postMessage({ type: 'toast', message: detail });
        },
        onStreamDelta: (_delta, fullText) => {
          const now = Date.now();
          if (now - lastEmit >= 90) {
            lastEmit = now;
            emitStream(fullText, false);
          }
        },
        invokeTool: async (toolName, toolArgs) => {
          if (toolName === 'peer_list_files' || toolName === 'peer_read_file' || toolName === 'peer_write_file') {
            const rawPeer = String(toolArgs.peer_name || '').trim().toLowerCase().replace(/^@/, '');
            const shares = bundle?.room.peerShares || [];
            const target = shares.find(
              (s) =>
                s.userId.toLowerCase() === rawPeer ||
                s.userName.toLowerCase() === rawPeer ||
                (rawPeer === 'host' && s.isHost) ||
                s.userName.toLowerCase().includes(rawPeer),
            );
            if (!target) {
              const out = `No online shared folder matching "${rawPeer}".`;
              toolEvents.push({ tool: toolName, ok: false, preview: out });
              return { ok: false, output: out };
            }
            try {
              if (toolName === 'peer_list_files') {
                const mf = await federation.fetchPeerFiles(roomKey, target.userId);
                const files = mf.files.filter((f) => f.type === 'file').map((f) => f.path);
                toolEvents.push({ tool: toolName, ok: true, preview: `${target.userName}: ${files.length} files`, targetName: target.userName });
                return { ok: true, output: files.join('\n') || '(empty folder)' };
              }
              if (toolName === 'peer_read_file') {
                const f = await federation.readPeerFile(roomKey, target.userId, String(toolArgs.path || ''));
                toolEvents.push({ tool: toolName, ok: true, preview: `${target.userName}/${f.path}`, targetName: target.userName });
                return { ok: true, output: f.encoding === 'base64' ? '(binary file)' : f.content };
              }
              const rel = String(toolArgs.path || '');
              await federation.writePeerFile(roomKey, target.userId, rel, String(toolArgs.content || ''), 'utf8');
              const out = `Wrote ${rel} directly to ${target.userName}'s PC (${target.folderName}).`;
              toolEvents.push({ tool: toolName, ok: true, preview: out, targetName: target.userName });
              return { ok: true, output: out };
            } catch (err) {
              const out = err instanceof Error ? err.message : String(err);
              toolEvents.push({ tool: toolName, ok: false, preview: out.slice(0, 140), targetName: target.userName });
              return { ok: false, output: out };
            }
          }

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
              modelLabel: picked!.label,
              toolName,
              toolArgs,
              targetUsers: rawTargets,
            });
            const names = created.map((a) => a.targetName).join(', ') || 'target peer';
            const msgOut = `Approval requested on ${names}'s machine for ${toolName}. They will execute it locally upon approval.`;
            toolEvents.push({ tool: toolName, ok: true, preview: msgOut, targetName: names });
            return { ok: true, output: msgOut };
          }

          // Local GPU Coding AI (or user-enabled auto-tools) gets full jailed read/write/shell permissions!
          if (!((isLocalGpuPicked || isSharedRemote) && localFullPerms)) {
            const confirm = await vscode.window.showWarningMessage(
              `[${picked!.label}] Allow ${toolName} on your local folder?`,
              'Approve',
              'Deny',
            );
            if (confirm !== 'Approve') {
              toolEvents.push({ tool: toolName, ok: false, preview: 'Denied by user', targetName: me.name });
              return { ok: false, output: 'User denied local execution.' };
            }
          }
          const res = executeRoomTool(localFolder, toolName, toolArgs);
          toolEvents.push({ tool: toolName, ok: res.ok, preview: res.output.slice(0, 160), targetName: me.name });
          if (res.ok && roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), res.filePath ? [res.filePath] : []);
          } else if (res.ok && isRemoteRoom && !READ_ONLY_TOOLS.has(toolName)) {
            // Immediately push edits made by friend's AI (@neon/@carbon/@gemini) straight back to Host & team!
            await federation.syncPushRemoteRoom(roomKey, res.filePath ? [res.filePath] : undefined).catch(() => {});
          }
          return { ok: res.ok, output: res.output };
        },
      });
      emitStream(aiRes.content, true);

      if (aiRes.conversationId) {
        store.setAgyConversationId(scopeKey, picked.id, aiRes.conversationId);
      }
      if (Array.isArray(aiRes.toolEvents) && aiRes.toolEvents.length > 0) {
        for (const ev of aiRes.toolEvents) {
          toolEvents.push(ev);
        }
      }

      // Diff disk changes made by AI (including agy-cli direct disk edits & deletions) and propagate to ALL users!
      if (localFolder && fs.existsSync(localFolder)) {
        const afterManifest = buildProjectManifest(localFolder, roomKey, bundle?.room.filesRevision || 1);
        const diff = diffProjectManifests(beforeManifest, afterManifest);
        const changed = [...diff.added, ...diff.modified];
        for (const p of diff.added) {
          store.recordFileFact(scopeKey, { path: p, action: 'created', by: picked.label });
          if (!toolEvents.some((e) => e.preview?.includes(p))) {
            toolEvents.push({ tool: 'write_file', ok: true, preview: `Created ${p} (synced to team)`, targetName: me.name });
          }
        }
        for (const p of diff.modified) {
          store.recordFileFact(scopeKey, { path: p, action: 'edited', by: picked.label });
          if (!toolEvents.some((e) => e.preview?.includes(p))) {
            toolEvents.push({ tool: 'patch_file', ok: true, preview: `Edited ${p} (synced to team)`, targetName: me.name });
          }
        }
        for (const p of diff.deleted) {
          store.recordFileFact(scopeKey, { path: p, action: 'deleted', by: picked.label });
          if (!toolEvents.some((e) => e.preview?.includes(p))) {
            toolEvents.push({ tool: 'delete_file', ok: true, preview: `Deleted ${p} (synced to team)`, targetName: me.name });
          }
        }
        if (changed.length > 0 || diff.deleted.length > 0) {
          if (roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), changed, diff.deleted);
          } else {
            await federation.syncPushRemoteRoom(roomKey, changed, undefined, diff.deleted).catch(() => {});
          }
          refreshManifestAndSync(roomKey, false).catch(() => {});
        }
      }

      if (aiRes.usage && aiRes.usage.totalTokens > 0) {
        store.recordTokenUsage({
          ...aiRes.usage,
          billedToUserId: me.id,
          billedToUserName: me.name,
          roomKey,
        });
      }

      const checkpoint =
        preCheckpointState && localFolder && fs.existsSync(localFolder)
          ? finalizeCheckpoint({
              folderPath: localFolder,
              roomKey,
              label: `${picked.label} edit`,
              createdBy: picked.label,
              beforeMap: preCheckpointState,
            })
          : null;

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
          checkpoint,
        });
      } else {
        await federation.postRemoteAiReply(roomKey, {
          channelId,
          modelId: picked.id,
          modelLabel: picked.label,
          content: aiRes.content,
          replyToId: triggerMessageId || null,
          thoughts: aiRes.thoughts,
          toolEvents,
          tokenUsage: aiRes.usage,
          checkpoint,
        });
      }
      await broadcastAllSurfaces(false);
    } catch (err) {
      localStreamControllers.delete(streamId);
      if (localAbort.signal.aborted || (err instanceof Error && /abort/i.test(err.name))) {
        emitStream('', true);
        surface.webview.postMessage({ type: 'toast', message: `Stopped ${picked.label}.` });
        return;
      }
      const errObj = err as { cause?: { code?: string; message?: string } };
      const errCause = errObj?.cause?.code || errObj?.cause?.message || '';
      const errDetail = (err instanceof Error ? err.message : String(err)) + (errCause && !(err instanceof Error && err.message.includes(errCause)) ? ` (${errCause})` : '');
      const errText = `**${picked.label}** error: ${errDetail}`;
      emitStream(errText, true);
      if (channelId === 'solo') {
        store.addSoloMessage(roomKey, {
          senderType: 'system',
          senderId: null,
          senderName: 'System',
          content: errText,
        });
        await broadcastAllSurfaces(false);
      } else {
        // Post error to the shared room so Host & ALL teammates see it too (no silent blind spot!)
        await federation
          .postRemoteAiReply(roomKey, {
            channelId,
            modelId: picked.id,
            modelLabel: picked.label,
            content: errText,
            isError: true,
          })
          .catch(() => {});
        surface.webview.postMessage({ type: 'toast', message: errText });
        await broadcastAllSurfaces(false);
      }
    } finally {
      localStreamControllers.delete(streamId);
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

    const mirrorPathForTarget = targetKey ? getLocalFolderForRoom(targetKey) : '';
    const roomCheckpoints =
      mirrorPathForTarget && fs.existsSync(mirrorPathForTarget)
        ? listCheckpoints(mirrorPathForTarget).slice(0, 15)
        : [];
    const roomConflicts = targetKey ? federation.getRoomConflicts(targetKey) : [];

    surface.webview.postMessage({
      type: 'state',
      payload: {
        rooms,
        activeRoomKey: targetKey,
        activeChannelId: targetKey ? getActiveChannel(targetKey) : 'general',
        soloMessages: targetKey ? store.listSoloMessages(targetKey) : [],
        tokenUsage: store.getTokenUsageSummary(tokenBudget),
        agyStatus,
        localAiStatus: cachedLocalAiStatus,
        projectManifest: targetKey ? manifestByRoom.get(targetKey) || null : null,
        syncStatus: targetKey ? syncStatusByRoom.get(targetKey) || null : null,
        localMirrorPath: mirrorPathForTarget,
        checkpoints: roomCheckpoints,
        syncConflicts: roomConflicts,
        followingUserId,
        myUserId: targetKey ? federation.getMyUserIdForRoom(targetKey) : federation.getLocalUser().id,
        localUser: federation.getLocalUser(),
        bundle,
        ...(models ? { models } : {}),
        tunnel: hub.getTunnelState(),
        unreadCounts: getUnreadCountsRecord(),
        totalUnread: getTotalUnread(),
        recentUnread: recentUnreadItems.slice(0, 15),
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
    const term = vscode.window.createTerminal({
      name: 'Antigravity CLI Setup',
      ...(process.platform === 'win32'
        ? { shellPath: 'powershell.exe', shellArgs: ['-NoLogo', '-ExecutionPolicy', 'Bypass'] }
        : {}),
    });
    term.show(false);
    term.sendText(getAgyInstallCommand(), true);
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
    if (ev && ev.type === 'files_changed') {
      const prevTimer = syncDebounceTimers.get(roomKey);
      if (prevTimer) clearTimeout(prevTimer);
      syncDebounceTimers.set(
        roomKey,
        setTimeout(() => {
          syncDebounceTimers.delete(roomKey);
          refreshManifestAndSync(roomKey, true).catch(() => {});
        }, 700),
      );
      return;
    }
    if (ev && ev.type === 'activity') {
      if (roomKey === activeRoomKey && Array.isArray(ev.activities)) {
        renderPeerEditorDecorations(ev.activities as PeerActivity[], roomKey, true);
      }
    }
    if (ev && ev.type === 'message_created' && ev.message && typeof ev.message === 'object') {
      handleIncomingUnreadMessage(roomKey, ev.message as Record<string, unknown>);
    }
    broadcastAllSurfaces(false).catch(() => {});
  });
  federation.on('tunnel_changed', () => {
    broadcastAllSurfaces(false).catch(() => {});
  });

  // --- v1.0.0: Live Collaborator Editor Gutter Decorations & "Follow Teammate" Camera ---
  const peerPalette = ['#22d3ee', '#34d399', '#fbbf24', '#a78bfa', '#fb7185', '#38bdf8'];
  const peerDecorationTypes = peerPalette.map((hex) =>
    vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: `${hex}14`,
      borderWidth: '0 0 0 3px',
      borderStyle: 'solid',
      borderColor: hex,
      overviewRulerColor: hex,
      overviewRulerLane: vscode.OverviewRulerLane.Right,
    }),
  );
  let followingUserId: string | null = null;
  let followingUserName = '';
  let lastFollowedTargetSig = '';
  const followStatusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 98);
  followStatusItem.command = 'workspaceGc.stopFollowingPeer';
  const updateFollowStatusItem = () => {
    if (followingUserId) {
      followStatusItem.text = `$(eye) Following ${followingUserName || 'Teammate'}`;
      followStatusItem.tooltip = 'Click to stop following teammate cursor';
      followStatusItem.show();
    } else {
      followStatusItem.hide();
    }
  };
  context.subscriptions.push(followStatusItem, ...peerDecorationTypes);

  const hashPeerColorIdx = (uid: string): number => {
    let h = 0;
    for (let i = 0; i < uid.length; i += 1) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
    return h % peerDecorationTypes.length;
  };

  let latestActivitiesCache: PeerActivity[] = [];
  const renderPeerEditorDecorations = (
    activities: PeerActivity[],
    roomKey: string,
    triggerFollowJump = false,
  ) => {
    latestActivitiesCache = activities;
    const roomFolder = getLocalFolderForRoom(roomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    const myId = roomKey ? federation.getMyUserIdForRoom(roomKey) : federation.getLocalUser().id;
    const others = activities.filter((a) => a.userId && a.userId !== myId && a.filePath);

    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.scheme !== 'file' || !roomFolder) {
        for (const dt of peerDecorationTypes) editor.setDecorations(dt, []);
        continue;
      }
      const rel = path.relative(roomFolder, editor.document.uri.fsPath).replace(/\\/g, '/');
      const buckets: vscode.DecorationOptions[][] = peerDecorationTypes.map(() => []);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        for (const act of others) {
          if (act.filePath.replace(/\\/g, '/') !== rel) continue;
          const idx = hashPeerColorIdx(act.userId);
          const color = peerPalette[idx];
          const maxLine = Math.max(0, editor.document.lineCount - 1);
          const startL = Math.min(maxLine, Math.max(0, (act.line || 1) - 1));
          const endL = Math.min(maxLine, Math.max(startL, (act.endLine || act.line || 1) - 1));
          const lineRange = new vscode.Range(startL, 0, endL, editor.document.lineAt(endL).text.length);
          const rangeLabel = endL > startL ? `L${startL + 1}-${endL + 1}` : `L${startL + 1}`;
          buckets[idx].push({
            range: lineRange,
            hoverMessage: new vscode.MarkdownString(`**${act.userName}** is editing \`${act.filePath}\` (${rangeLabel})`),
            renderOptions: {
              after: {
                contentText: `  [${act.userName} ${rangeLabel}]`,
                color,
                fontStyle: 'italic',
              },
            },
          });
        }
      }
      for (let i = 0; i < peerDecorationTypes.length; i += 1) {
        editor.setDecorations(peerDecorationTypes[i], buckets[i]);
      }
    }

    if (triggerFollowJump && followingUserId && roomFolder && fs.existsSync(roomFolder)) {
      const targetAct = others.find((a) => a.userId === followingUserId);
      if (targetAct) {
        const sig = `${targetAct.filePath}:${targetAct.line}`;
        if (sig !== lastFollowedTargetSig) {
          lastFollowedTargetSig = sig;
          try {
            const full = resolveJailedPath(roomFolder, targetAct.filePath);
            if (fs.existsSync(full) && fs.statSync(full).isFile()) {
              vscode.workspace.openTextDocument(full).then((doc) => {
                const pos = new vscode.Position(Math.max(0, (targetAct.line || 1) - 1), Math.max(0, (targetAct.column || 1) - 1));
                vscode.window.showTextDocument(doc, {
                  viewColumn: vscode.ViewColumn.One,
                  preserveFocus: true,
                  preview: true,
                  selection: new vscode.Range(pos, pos),
                }).then((ed) => {
                  ed.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
                }, () => {});
              }, () => {});
            }
          } catch {
            // ignore unmapped peer file
          }
        }
      }
    }
  };

  // --- v1.0.0: Shared Live Terminal Runner (/run <cmd>) & /recap Missed-Activity Digest ---
  const lastRecapAtByRoom = new Map<string, string>();
  const stripAnsi = (s: string): string =>
    s.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '').replace(/\r\n/g, '\n');

  const runSharedTerminalCommand = async (
    roomKey: string,
    channelId: string,
    rawCommand: string,
    surface: BoundWebviewSurface,
  ) => {
    const command = String(rawCommand || '').trim();
    if (!command) return;
    if (!vscode.workspace.isTrusted) {
      surface.webview.postMessage({
        type: 'toast',
        message: 'Workspace must be Trusted in VS Code to run shared terminal commands.',
      });
      return;
    }
    const cwd =
      getLocalFolderForRoom(roomKey) ||
      vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ||
      os.homedir();
    const cwdLabel = path.basename(cwd) || cwd;
    const me = federation.getLocalUser();
    const runId = `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const streamId = `term_stream_${runId}`;
    const startedAt = Date.now();

    const emitLiveTerm = (txt: string, done: boolean) => {
      const formatted = `Running \`${command}\` in \`${cwdLabel}\`...\n\`\`\`text\n${txt.slice(-4000)}\n\`\`\``;
      surface.webview.postMessage({
        type: 'streamDelta',
        payload: {
          roomKey,
          channelId,
          streamId,
          senderName: `${me.name} (Terminal)`,
          text: done ? '' : formatted,
          done,
        },
      });
      if (channelId !== 'solo' && !roomKey.startsWith('local:')) {
        federation.sendRemoteAiStream(roomKey, {
          channelId,
          streamId,
          senderName: `${me.name} (Terminal)`,
          text: done ? '' : formatted,
          done,
        });
      }
    };

    emitLiveTerm('(starting process...)', false);
    const result = await new Promise<{ output: string; exitCode: number | null }>((resolve) => {
      let buf = '';
      let settled = false;
      let lastStream = 0;
      const child = spawn(command, { cwd, shell: true, windowsHide: true });
      const timer = setTimeout(() => {
        if (!settled) {
          buf += '\n[Timed out after 60s]';
          try {
            child.kill();
          } catch {
            // ignore
          }
        }
      }, 60_000);
      const onChunk = (chunk: Buffer) => {
        const clean = stripAnsi(chunk.toString('utf8'));
        if (buf.length < 24_000) {
          buf = (buf + clean).slice(0, 24_000);
        }
        const now = Date.now();
        if (now - lastStream >= 140) {
          lastStream = now;
          emitLiveTerm(buf, false);
        }
      };
      child.stdout?.on('data', onChunk);
      child.stderr?.on('data', onChunk);
      child.on('error', (err) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve({ output: `${buf}\n${err.message}`.trim(), exitCode: 1 });
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        resolve({ output: buf.trim() || '(no output)', exitCode: code });
      });
    });

    emitLiveTerm('', true);
    const card: TerminalRunCard = {
      id: runId,
      command,
      cwdLabel,
      output: result.output,
      exitCode: result.exitCode,
      durationMs: Date.now() - startedAt,
      ranByName: me.name,
      running: false,
    };
    if (channelId === 'solo') {
      store.addSoloMessage(roomKey, {
        senderType: 'human',
        senderId: me.id,
        senderName: me.name,
        content: `Ran \`${command}\` (exit ${result.exitCode ?? 'null'})`,
        terminalRun: card,
      });
    } else {
      await federation.postTerminalRun(roomKey, channelId, card);
    }
    await broadcastAllSurfaces(false);
  };

  const buildAndSendRecap = async (
    roomKey: string,
    channelId: string,
    useAi: boolean,
    surface: BoundWebviewSurface,
  ) => {
    const bundle = await federation.getRoomBundle(roomKey, false);
    if (!bundle) return;
    const prevCutoff = lastRecapAtByRoom.get(roomKey) || '';
    const allChanMsgs =
      channelId === 'solo'
        ? store.listSoloMessages(roomKey)
        : (bundle.messages || []).filter((m) => (m.channelId || 'general') === channelId);
    const recentMsgs = prevCutoff
      ? allChanMsgs.filter((m) => m.createdAt > prevCutoff)
      : allChanMsgs.slice(-25);
    const targetMsgs = recentMsgs.length > 0 ? recentMsgs : allChanMsgs.slice(-15);

    const meName = federation.getLocalUser().name.toLowerCase();
    const mentionsOfMe = targetMsgs.filter((m) => m.content.toLowerCase().includes(`@${meName}`));
    const aiRuns = targetMsgs.filter((m) => m.senderType === 'ai');
    const termRuns = targetMsgs.filter((m) => Boolean(m.terminalRun));
    const scopeKey = channelId === 'solo' ? `solo:${roomKey}` : `${roomKey}:${channelId}`;
    const mem = store.refreshChannelMemoryFromMessages(scopeKey, allChanMsgs);
    const recentFacts = (mem.fileFacts || []).slice(-12);
    const localDir = getLocalFolderForRoom(roomKey);
    const ckpts = localDir && fs.existsSync(localDir) ? listCheckpoints(localDir).slice(0, 5) : [];
    const tasks = bundle.tasks || [];
    const openTasks = tasks.filter((t) => t.status !== 'done');
    const doneTasks = tasks.filter((t) => t.status === 'done');

    const lines: string[] = [];
    lines.push(`### Recap for #${bundle.room.name} (${channelId === 'solo' ? 'Private Solo' : '#' + channelId})`);
    lines.push(
      `- **Activity Window:** ${targetMsgs.length} message(s), ${aiRuns.length} AI reply/replies, ${termRuns.length} terminal run(s)` +
        (mentionsOfMe.length > 0 ? `, **${mentionsOfMe.length} mention(s) of you**` : ''),
    );
    if (recentFacts.length > 0) {
      lines.push(
        `- **Files Touched:** ` +
          recentFacts.map((f) => `\`${f.path}\` (${f.action} by ${f.by})`).join(', '),
      );
    }
    if (ckpts.length > 0) {
      lines.push(
        `- **Recent Checkpoints:** ` +
          ckpts.map((c) => `**${c.label}** (${c.filePaths.length} file(s))`).join(' | '),
      );
    }
    if (tasks.length > 0) {
      lines.push(
        `- **Mission Board:** ${openTasks.length} open (${openTasks.slice(0, 4).map((t) => `\`${t.title}\` [${t.status}]`).join(', ') || 'none'}), ${doneTasks.length} completed`,
      );
    }
    const highlights = targetMsgs
      .filter((m) => m.senderType !== 'system')
      .slice(-6)
      .map((m) => `  - **${m.senderName}:** ${m.content.replace(/\s+/g, ' ').slice(0, 140)}`);
    if (highlights.length > 0) {
      lines.push(`- **Recent Highlights:**\n${highlights.join('\n')}`);
    }

    if (useAi && targetMsgs.length > 0) {
      try {
        const secrets = await readSecrets();
        const ready = (await discoverModels(secrets, readAiConfig(), vsCodeLmBridge)).filter((m) => m.ready);
        const picked = ready[0];
        if (picked) {
          surface.webview.postMessage({ type: 'toast', message: `Generating AI recap with ${picked.label}...` });
          const aiSummary = await runRoomAi({
            model: picked,
            roomName: bundle.room.name,
            folderPath: localDir,
            branchName: bundle.room.branchName || 'main',
            notes: 'Produce a concise 4-bullet developer catch-up summary of key decisions, code edits, and next steps. Do not call any tools.',
            messages: [
              ...targetMsgs.slice(-20),
              {
                id: 'recap_req',
                roomId: bundle.room.id,
                channelId,
                senderType: 'human',
                senderId: federation.getLocalUser().id,
                senderName: federation.getLocalUser().name,
                content: 'Summarize what happened in this channel, what files changed, and any blockers or action items in 4 short bullets.',
                createdAt: new Date().toISOString(),
              },
            ],
            secrets,
            cfg: readAiConfig(),
            catchUpMode: true,
            allowAutoTools: false,
            vsCodeLm: vsCodeLmBridge,
            onStatus: () => {},
            invokeTool: async () => ({ ok: false, output: 'Read-only recap.' }),
          });
          if (aiSummary.content) {
            lines.push(`\n**AI Executive Digest (${picked.label}):**\n${aiSummary.content.trim()}`);
          }
        }
      } catch {
        // Keep deterministic digest if AI call fails
      }
    }

    lastRecapAtByRoom.set(roomKey, new Date().toISOString());
    surface.webview.postMessage({
      type: 'recapDigest',
      payload: {
        roomKey,
        channelId,
        markdown: lines.join('\n'),
        generatedAt: new Date().toISOString(),
      },
    });
  };

  let lastRadarSentAt = 0;
  let lastRadarSig = '';
  const emitLiveCodingRadar = (ed: vscode.TextEditor | undefined) => {
    if (!ed || ed.document.uri.scheme !== 'file' || !activeRoomKey) return;
    const roomFolder = getLocalFolderForRoom(activeRoomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    if (!roomFolder) return;
    const fsPath = ed.document.uri.fsPath;
    const rel = path.relative(roomFolder, fsPath).replace(/\\/g, '/');
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return;
    const startLine = (ed.selection?.start?.line ?? 0) + 1;
    const endLine = (ed.selection?.end?.line ?? startLine - 1) + 1;
    const col = (ed.selection?.active?.character ?? 0) + 1;
    const sig = `${activeRoomKey}|${rel}|${startLine}:${endLine}`;
    const now = Date.now();
    if (sig === lastRadarSig && now - lastRadarSentAt < 15_000) return;
    if (now - lastRadarSentAt < 1800 && sig.startsWith(`${activeRoomKey}|${rel}|`)) return;
    lastRadarSentAt = now;
    lastRadarSig = sig;
    federation.sendActivity(activeRoomKey, rel, startLine, endLine, col);
  };

  context.subscriptions.push(
    vscode.window.onDidChangeActiveColorTheme(() => broadcastTheme()),
    vscode.window.onDidChangeVisibleTextEditors(() => {
      if (activeRoomKey && latestActivitiesCache.length > 0) {
        renderPeerEditorDecorations(latestActivitiesCache, activeRoomKey, false);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor((ed) => {
      if (ed && ed.document.uri.scheme === 'file') {
        lastActiveTextEditor = ed;
        emitLiveCodingRadar(ed);
      }
    }),
    vscode.window.onDidChangeTextEditorSelection((e) => {
      if (e.textEditor && e.textEditor.document.uri.scheme === 'file') {
        lastActiveTextEditor = e.textEditor;
        emitLiveCodingRadar(e.textEditor);
      }
    }),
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
          refreshLocalAiBackground(false).catch(() => {});
          if (getTargetKey()) refreshManifestAndSync(getTargetKey(), true).catch(() => {});
        } else if (msg.type === 'refreshFiles' && roomKey) {
          await refreshManifestAndSync(roomKey, true);
        } else if (msg.type === 'openProjectFile' && roomKey) {
          const relPath = String(msg.path || '');
          if (!relPath) return;
          let localDir = getLocalFolderForRoom(roomKey);
          if (!roomKey.startsWith('local:')) {
            const rec = store.getJoinedRemoteRoom(roomKey);
            if (!localDir && rec) {
              localDir = ensureDefaultProjectFolder(rec.cachedName || 'project', rec.remoteRoomId.slice(-5));
              store.setRemoteRoomLocalFolder(roomKey, localDir);
            }
            if (localDir) {
              fs.mkdirSync(localDir, { recursive: true });
              const targetLocal = resolveJailedPath(localDir, relPath);
              if (!fs.existsSync(targetLocal)) {
                // Fast-path: fetch ONLY this single file on demand so opening is instant even during a full sync!
                const payload = await federation.readProjectFile(roomKey, relPath);
                writeJailedSyncPayloads(localDir, [payload]);
              }
            }
          }
          if (!localDir || !fs.existsSync(localDir)) {
            surface.webview.postMessage({ type: 'toast', message: 'No project folder bound yet.' });
            return;
          }
          const fullPath = resolveJailedPath(localDir, relPath);
          if (!fs.existsSync(fullPath)) {
            surface.webview.postMessage({ type: 'toast', message: `File not found locally: ${relPath}` });
            return;
          }
          await vscode.window.showTextDocument(vscode.Uri.file(fullPath), { preview: false });
        } else if (msg.type === 'createProjectFile' && roomKey) {
          const relPath = await vscode.window.showInputBox({
            title: 'Create File in Shared Project',
            prompt: 'Relative path inside project folder (e.g. src/utils.ts)',
            placeHolder: 'src/index.ts',
          });
          if (!relPath?.trim()) return;
          await federation.writeProjectFile(roomKey, relPath.trim(), '');
          await refreshManifestAndSync(roomKey, true);
          const localDir = getLocalFolderForRoom(roomKey);
          if (localDir) {
            const fullPath = resolveJailedPath(localDir, relPath.trim());
            if (fs.existsSync(fullPath)) {
              await vscode.window.showTextDocument(vscode.Uri.file(fullPath), { preview: false });
            }
          }
        } else if (msg.type === 'syncPullNow' && roomKey) {
          if (roomKey.startsWith('local:')) {
            const r = store.getHostedRoom(roomKey.slice('local:'.length));
            if (r?.folderPath) {
              const g = runGitAutoSync(r.folderPath, 'pull');
              surface.webview.postMessage({ type: 'toast', message: g.output.slice(0, 140) });
            }
            await refreshManifestAndSync(roomKey, false);
          } else {
            const res = await federation.syncPullRemoteRoom(roomKey);
            await refreshManifestAndSync(roomKey, false);
            surface.webview.postMessage({
              type: 'toast',
              message: `Synced offline mirror (${res.pulledCount} updated, ${res.totalFiles} total files).`,
            });
          }
        } else if (msg.type === 'syncPushNow' && roomKey) {
          if (roomKey.startsWith('local:')) {
            const r = store.getHostedRoom(roomKey.slice('local:'.length));
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length));
            if (r?.folderPath) {
              const g = runGitAutoSync(r.folderPath, 'push');
              surface.webview.postMessage({
                type: 'toast',
                message: g.ok ? `Broadcast to peers + ${g.output.slice(0, 100)}` : 'Broadcast latest files to all connected peers!',
              });
            }
          } else {
            const res = await federation.syncPushRemoteRoom(roomKey);
            await refreshManifestAndSync(roomKey, false);
            surface.webview.postMessage({
              type: 'toast',
              message: res.pushedCount > 0 ? `Pushed ${res.pushedCount} file(s) to Host & team!` : 'All local files are already synced.',
            });
          }
        } else if (msg.type === 'gitSyncNow' && roomKey) {
          const folder = getLocalFolderForRoom(roomKey);
          const g = runGitAutoSync(folder, 'both');
          surface.webview.postMessage({ type: 'toast', message: g.output.slice(0, 180) });
          await refreshManifestAndSync(roomKey, false);
        } else if (msg.type === 'changeMirrorFolder' && roomKey) {
          const chosen = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            openLabel: 'Bind Project Folder (Zero Reload)',
          });
          if (!chosen?.[0]) return;
          if (roomKey.startsWith('local:')) {
            store.updateHostedRoom(roomKey.slice('local:'.length), { folderPath: chosen[0].fsPath });
            ensureRoomWatcher(roomKey, chosen[0].fsPath);
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length));
          } else {
            store.setRemoteRoomLocalFolder(roomKey, chosen[0].fsPath);
            ensureRoomWatcher(roomKey, chosen[0].fsPath);
            federation.setPeerShareFolder(roomKey, { sharedFolderPath: chosen[0].fsPath });
          }
          await refreshManifestAndSync(roomKey, true);
          await broadcastAllSurfaces(false);
          surface.webview.postMessage({
            type: 'toast',
            message: `Bound ${path.basename(chosen[0].fsPath)} live (zero VS Code reload, nobody disconnected!).`,
          });
        } else if (msg.type === 'startLocalAi') {
          const aiCfg = readAiConfig();
          const extraDirs = aiCfg.localModelsDir ? [aiCfg.localModelsDir] : [];
          surface.webview.postMessage({ type: 'toast', message: 'Scanning & starting local AI runtime...' });
          const res = await ensureLocalAiServerRunning(
            aiCfg.localAiUrl || 'http://127.0.0.1:8080/v1',
            typeof msg.modelPath === 'string' && msg.modelPath ? msg.modelPath : undefined,
            extraDirs,
          );
          clearModelDiscoveryCache();
          await refreshLocalAiBackground(false);
          surface.webview.postMessage({ type: 'toast', message: res.detail });
          await broadcastAllSurfaces(true);
        } else if (msg.type === 'uploadProjectFiles' && roomKey) {
          const uris = await vscode.window.showOpenDialog({
            canSelectFiles: true,
            canSelectFolders: false,
            canSelectMany: true,
            openLabel: 'Upload File(s) to Shared Room',
          });
          if (!uris?.length) return;
          const targetPeerId = typeof msg.peerUserId === 'string' && msg.peerUserId ? msg.peerUserId : '';
          let uploaded = 0;
          for (const u of uris.slice(0, 40)) {
            try {
              const buf = fs.readFileSync(u.fsPath);
              if (buf.length > 2 * 1024 * 1024) continue;
              const name = path.basename(u.fsPath);
              if (isSensitiveFilePath(name)) continue;
              const isBin = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
              const content = isBin ? buf.toString('base64') : buf.toString('utf8');
              const encoding = isBin ? 'base64' : 'utf8';
              if (targetPeerId) {
                await federation.writePeerFile(roomKey, targetPeerId, name, content, encoding);
              } else if (roomKey.startsWith('local:')) {
                const roomId = roomKey.slice('local:'.length);
                const r = store.getHostedRoom(roomId);
                if (r?.folderPath) {
                  writeJailedSyncPayloads(r.folderPath, [{ path: name, content, encoding }]);
                  hub.notifyHostedFilesChanged(roomId, [name]);
                }
              } else {
                const localDir = getLocalFolderForRoom(roomKey);
                if (localDir) writeJailedSyncPayloads(localDir, [{ path: name, content, encoding }]);
                await federation.syncPushRemoteRoom(roomKey, [name]);
              }
              uploaded += 1;
            } catch {
              // skip failed file
            }
          }
          surface.webview.postMessage({ type: 'toast', message: `Uploaded ${uploaded} file(s)!` });
          if (targetPeerId) {
            const mf = await federation.fetchPeerFiles(roomKey, targetPeerId).catch(() => null);
            if (mf) surface.webview.postMessage({ type: 'peerFilesLoaded', roomKey, peerUserId: targetPeerId, manifest: mf });
          } else {
            await refreshManifestAndSync(roomKey, false);
          }
        } else if (msg.type === 'uploadProjectFolder' && roomKey) {
          const pickedDirs = await vscode.window.showOpenDialog({
            canSelectFolders: true,
            canSelectFiles: false,
            canSelectMany: false,
            openLabel: 'Upload Folder to Shared Room',
          });
          if (!pickedDirs?.[0]) return;
          const srcRoot = pickedDirs[0].fsPath;
          const srcFolderName = path.basename(srcRoot);
          const mf = buildProjectManifest(srcRoot, 'upload', 1);
          const targetPeerId = typeof msg.peerUserId === 'string' && msg.peerUserId ? msg.peerUserId : '';
          let uploaded = 0;
          for (const entry of mf.files.filter((f) => f.type === 'file').slice(0, 100)) {
            try {
              const full = path.join(srcRoot, entry.path);
              const buf = fs.readFileSync(full);
              if (buf.length > 2 * 1024 * 1024) continue;
              const destRel = `${srcFolderName}/${entry.path}`.replace(/\\/g, '/');
              const isBin = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
              const content = isBin ? buf.toString('base64') : buf.toString('utf8');
              const encoding = isBin ? 'base64' : 'utf8';
              if (targetPeerId) {
                await federation.writePeerFile(roomKey, targetPeerId, destRel, content, encoding);
              } else if (roomKey.startsWith('local:')) {
                const roomId = roomKey.slice('local:'.length);
                const r = store.getHostedRoom(roomId);
                if (r?.folderPath) writeJailedSyncPayloads(r.folderPath, [{ path: destRel, content, encoding }]);
              } else {
                const localDir = getLocalFolderForRoom(roomKey);
                if (localDir) writeJailedSyncPayloads(localDir, [{ path: destRel, content, encoding }]);
              }
              uploaded += 1;
            } catch {
              // skip
            }
          }
          if (!targetPeerId) {
            if (roomKey.startsWith('local:')) hub.notifyHostedFilesChanged(roomKey.slice('local:'.length));
            else await federation.syncPushRemoteRoom(roomKey);
            await refreshManifestAndSync(roomKey, false);
          } else {
            const pmf = await federation.fetchPeerFiles(roomKey, targetPeerId).catch(() => null);
            if (pmf) surface.webview.postMessage({ type: 'peerFilesLoaded', roomKey, peerUserId: targetPeerId, manifest: pmf });
          }
          surface.webview.postMessage({ type: 'toast', message: `Uploaded folder "${srcFolderName}" (${uploaded} files)!` });
        } else if (msg.type === 'browsePeerFiles' && roomKey) {
          const peerUserId = String(msg.peerUserId || '');
          if (!peerUserId) return;
          const manifest = await federation.fetchPeerFiles(roomKey, peerUserId);
          surface.webview.postMessage({ type: 'peerFilesLoaded', roomKey, peerUserId, manifest });
        } else if (msg.type === 'openPeerFile' && roomKey) {
          const peerUserId = String(msg.peerUserId || '');
          const peerName = String(msg.peerName || 'Teammate');
          const relPath = String(msg.path || '');
          if (!peerUserId || !relPath) return;
          const payload = await federation.readPeerFile(roomKey, peerUserId, relPath);
          const safeRoom = roomKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
          const cacheRoot = path.join(context.globalStorageUri.fsPath, 'peer-cache', safeRoom, peerUserId);
          fs.mkdirSync(cacheRoot, { recursive: true });
          writeJailedSyncPayloads(cacheRoot, [payload]);
          const localFile = resolveJailedPath(cacheRoot, relPath);
          peerCacheMap.set(path.resolve(localFile), { roomKey, peerUserId, peerName, relPath });
          await vscode.window.showTextDocument(vscode.Uri.file(localFile), { preview: false });
          surface.webview.postMessage({
            type: 'toast',
            message: `Opened ${peerName}/${relPath} — press Ctrl+S to save directly to ${peerName}'s PC!`,
          });
        } else if (msg.type === 'shareMyFolder' && roomKey && !roomKey.startsWith('local:')) {
          const patch: { sharedFolderPath?: string; allowTeamPeerFs?: boolean } = {};
          if (msg.pickNew) {
            const chosen = await vscode.window.showOpenDialog({
              canSelectFolders: true,
              canSelectFiles: false,
              canSelectMany: false,
              openLabel: 'Share Folder from Your PC (Zero Reload)',
            });
            if (!chosen?.[0]) return;
            patch.sharedFolderPath = chosen[0].fsPath;
          }
          if (typeof msg.writable === 'boolean') {
            patch.allowTeamPeerFs = msg.writable;
          }
          federation.setPeerShareFolder(roomKey, patch);
          surface.webview.postMessage({ type: 'toast', message: 'Updated your shared PC folder live!' });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'updateRoomSettings' && roomKey) {
          const patch: { autoApproveLocalAi?: boolean; baseModelId?: string; baseModelAutoReply?: boolean; notes?: string } = {};
          if (typeof msg.autoApproveLocalAi === 'boolean') patch.autoApproveLocalAi = msg.autoApproveLocalAi;
          if (typeof msg.baseModelId === 'string') patch.baseModelId = msg.baseModelId;
          if (typeof msg.baseModelAutoReply === 'boolean') patch.baseModelAutoReply = msg.baseModelAutoReply;
          if (typeof msg.notes === 'string') patch.notes = msg.notes;
          await federation.updateRoomSettings(roomKey, patch);
          if (typeof msg.notes === 'string') {
            surface.webview.postMessage({ type: 'toast', message: 'Saved shared AI project notes!' });
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createProjectFolder' && roomKey) {
          const relDir = await vscode.window.showInputBox({
            title: 'Create Folder in Shared Project',
            prompt: 'Relative directory path (e.g. src/components)',
            placeHolder: 'src/utils',
          });
          if (!relDir?.trim()) return;
          const localDir = getLocalFolderForRoom(roomKey);
          if (!localDir) {
            surface.webview.postMessage({ type: 'toast', message: 'No project folder bound yet.' });
            return;
          }
          const execRes = executeRoomTool(localDir, 'create_directory', { path: relDir.trim() });
          if (!execRes.ok) {
            surface.webview.postMessage({ type: 'toast', message: execRes.output });
            return;
          }
          if (roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length));
          } else {
            await federation.syncPushRemoteRoom(roomKey).catch(() => {});
          }
          await refreshManifestAndSync(roomKey, false);
          surface.webview.postMessage({ type: 'toast', message: `Created folder ${relDir.trim()}` });
        } else if (msg.type === 'deleteProjectFile' && roomKey) {
          const relPath = String(msg.path || '').trim();
          const targetPeerId = typeof msg.peerUserId === 'string' ? msg.peerUserId : '';
          if (!relPath) return;
          const confirm = await vscode.window.showWarningMessage(
            `Delete "${relPath}" from ${targetPeerId ? "teammate's shared folder" : 'the shared project'}?`,
            { modal: true },
            'Delete',
          );
          if (confirm !== 'Delete') return;
          if (targetPeerId) {
            await federation.deletePeerFile(roomKey, targetPeerId, relPath);
            const mf = await federation.fetchPeerFiles(roomKey, targetPeerId).catch(() => null);
            if (mf) surface.webview.postMessage({ type: 'peerFilesLoaded', roomKey, peerUserId: targetPeerId, manifest: mf });
          } else {
            const localDir = getLocalFolderForRoom(roomKey);
            if (localDir) {
              writeJailedSyncPayloads(localDir, [{ path: relPath, content: '', encoding: 'utf8', deleted: true }]);
            }
            if (roomKey.startsWith('local:')) {
              hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), [relPath]);
            } else {
              await federation.syncPushRemoteRoom(roomKey, [relPath]).catch(() => {});
            }
            await refreshManifestAndSync(roomKey, false);
          }
          surface.webview.postMessage({ type: 'toast', message: `Deleted ${relPath}` });
        } else if (msg.type === 'openFileUri') {
          const rawUri = String(msg.uri || '');
          try {
            const fsPath = vscode.Uri.parse(rawUri).fsPath;
            const resolved = path.resolve(fsPath);
            if (!fs.existsSync(resolved)) {
              surface.webview.postMessage({ type: 'toast', message: `File not found: ${path.basename(resolved)}` });
              return;
            }
            if (isSensitiveFilePath(resolved)) {
              surface.webview.postMessage({ type: 'toast', message: 'Blocked opening sensitive credential file.' });
              return;
            }
            const allowedRoots: string[] = [];
            if (roomKey) {
              const roomDir = getLocalFolderForRoom(roomKey);
              if (roomDir) allowedRoots.push(path.resolve(roomDir));
            }
            allowedRoots.push(path.resolve(path.join(context.globalStorageUri.fsPath, 'peer-cache')));
            for (const wf of vscode.workspace.workspaceFolders || []) {
              allowedRoots.push(path.resolve(wf.uri.fsPath));
            }
            const allowed = allowedRoots.some((root) => resolved === root || resolved.startsWith(root + path.sep));
            if (!allowed) {
              surface.webview.postMessage({ type: 'toast', message: 'Blocked opening file outside active workspace/project.' });
              return;
            }
            await vscode.window.showTextDocument(vscode.Uri.file(resolved), { preview: false });
          } catch (err) {
            surface.webview.postMessage({ type: 'toast', message: err instanceof Error ? err.message : 'Could not open file link.' });
          }
        } else if (msg.type === 'openExternalUrl') {
          const url = String(msg.url || '').trim();
          if (/^https?:\/\//i.test(url)) {
            await vscode.env.openExternal(vscode.Uri.parse(url));
          }
        } else if (msg.type === 'saveCodeBlockToFile' && roomKey) {
          const lang = String(msg.lang || '').toLowerCase();
          const extMap: Record<string, string> = {
            python: 'py', py: 'py', typescript: 'ts', ts: 'ts', tsx: 'tsx',
            javascript: 'js', js: 'js', jsx: 'jsx', json: 'json', html: 'html',
            css: 'css', bash: 'sh', sh: 'sh', shell: 'sh', c: 'c', cpp: 'cpp',
            rust: 'rs', rs: 'rs', go: 'go', java: 'java', sql: 'sql', yaml: 'yaml', yml: 'yml', md: 'md',
          };
          const defExt = extMap[lang] || 'txt';
          const relPath = await vscode.window.showInputBox({
            title: 'Save Code Block to Project File',
            prompt: 'Relative path inside the bound project folder',
            value: `snippet.${defExt}`,
          });
          if (!relPath?.trim()) return;
          const localDir = getLocalFolderForRoom(roomKey);
          if (!localDir) {
            surface.webview.postMessage({ type: 'toast', message: 'No project folder bound yet.' });
            return;
          }
          const execRes = executeRoomTool(localDir, 'write_file', { path: relPath.trim(), content: String(msg.text || '') });
          if (!execRes.ok) {
            surface.webview.postMessage({ type: 'toast', message: execRes.output });
            return;
          }
          if (roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), [relPath.trim()]);
          } else {
            await federation.syncPushRemoteRoom(roomKey, [relPath.trim()]).catch(() => {});
          }
          await refreshManifestAndSync(roomKey, false);
          const full = resolveJailedPath(localDir, relPath.trim());
          await vscode.window.showTextDocument(vscode.Uri.file(full), { preview: false });
          surface.webview.postMessage({ type: 'toast', message: `Saved ${relPath.trim()}!` });
        } else if (msg.type === 'editMessage' && roomKey) {
          const msgId = String(msg.messageId || '');
          const curText = String(msg.currentContent || '');
          const updated = await vscode.window.showInputBox({
            title: 'Edit Message',
            value: curText,
            prompt: 'Update your message text',
          });
          if (!updated?.trim() || updated.trim() === curText.trim()) return;
          await federation.editMessage(roomKey, msgId, updated.trim());
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'deleteMessage' && roomKey) {
          const msgId = String(msg.messageId || '');
          const confirm = await vscode.window.showWarningMessage(
            'Delete this message for everyone in the channel?',
            { modal: true },
            'Delete',
          );
          if (confirm !== 'Delete') return;
          await federation.deleteMessage(roomKey, msgId);
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'stopAiStream' && roomKey) {
          const streamId = String(msg.streamId || '');
          const ctrl = localStreamControllers.get(streamId);
          if (ctrl) {
            ctrl.abort();
            localStreamControllers.delete(streamId);
          } else if (streamId) {
            await federation.cancelStream(roomKey, streamId);
          }
        } else if (msg.type === 'forceStopAll' && roomKey) {
          let localStopped = 0;
          for (const [sid, ctrl] of [...localStreamControllers.entries()]) {
            try {
              ctrl.abort();
            } catch {
              // ignore
            }
            localStreamControllers.delete(sid);
            localStopped += 1;
          }
          const remoteRes = await federation.forceStopRoom(roomKey).catch(() => ({
            stoppedStreams: 0,
            cancelledApprovals: 0,
          }));
          const totalStopped = localStopped + remoteRes.stoppedStreams;
          const totalAppr = remoteRes.cancelledApprovals;
          surface.webview.postMessage({
            type: 'toast',
            message:
              totalStopped || totalAppr
                ? `Force-stopped ${totalStopped} AI task${totalStopped === 1 ? '' : 's'} and cancelled ${totalAppr} pending approval${totalAppr === 1 ? '' : 's'}.`
                : 'No active tasks or pending approvals to stop.',
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'cancelApproval' && roomKey) {
          await federation.cancelApproval(roomKey, String(msg.approvalId || ''));
          surface.webview.postMessage({ type: 'toast', message: 'Cancelled pending permission request.' });
          await broadcastAllSurfaces(false);
          surface.webview.postMessage({ type: 'toast', message: 'Stopping AI generation...' });
        } else if (msg.type === 'clearSoloChat' && roomKey) {
          store.clearSoloMessages(roomKey);
          await broadcastAllSurfaces(false);
          surface.webview.postMessage({ type: 'toast', message: 'Cleared private Solo AI chat.' });
        } else if (msg.type === 'retryPrompt' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          const prompt = String(msg.content || '').trim();
          if (!prompt) return;
          const sentMsg = await federation.sendMessage(roomKey, prompt, null, chId, []);
          await broadcastAllSurfaces(false);
          if (!roomKey.startsWith('local:') && /@[a-zA-Z0-9._-]+/.test(prompt)) {
            runLocalUserAi(roomKey, chId, prompt, surface, sentMsg.id).catch(() => {});
          }
        } else if (msg.type === 'toggleLocalAiFullPerms' && roomKey) {
          await federation.setAutoApproveLocalAi(roomKey, Boolean(msg.enabled));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'refreshModels') {
          await pushStateToSurface(surface, true, false);
        } else if (msg.type === 'refreshQuota') {
          clearAgyCaches();
          refreshAgyQuotaBackground(true);
          if (msg.silent !== true) {
            surface.webview.postMessage({ type: 'toast', message: 'Syncing live Antigravity quota...' });
          }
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
          if (typeof msg.channelId === 'string' && msg.channelId) {
            activeChannelByRoom.set(msg.roomKey, msg.channelId);
          }
          markChannelRead(msg.roomKey, getActiveChannel(msg.roomKey));
          await broadcastAllSurfaces(false);
          refreshManifestAndSync(msg.roomKey, true).catch(() => {});
        } else if (msg.type === 'selectChannel' && roomKey) {
          const nextCh = String(msg.channelId || 'general');
          activeChannelByRoom.set(roomKey, nextCh);
          markChannelRead(roomKey, nextCh);
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'markAllRead') {
          markAllRead();
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createChannel' && roomKey) {
          await federation.createSubgroupChannel(
            roomKey,
            String(msg.name || '').trim(),
            Array.isArray(msg.memberIds) ? msg.memberIds.map(String) : [],
            typeof msg.description === 'string' ? msg.description.trim() : undefined,
          );
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'deleteChannel' && roomKey) {
          const chId = String(msg.channelId || '');
          const chName = String(msg.channelName || 'this sub-group');
          const confirm = await vscode.window.showWarningMessage(
            `Remove sub-group "#${chName}" from this Community? All messages in this sub-group will be deleted.`,
            { modal: true },
            'Remove Sub-Group',
          );
          if (confirm !== 'Remove Sub-Group') return;
          await federation.deleteSubgroupChannel(roomKey, chId);
          if (getActiveChannel(roomKey) === chId) {
            activeChannelByRoom.set(roomKey, 'general');
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'updateChannel' && roomKey) {
          await federation.updateSubgroupChannel(roomKey, String(msg.channelId || ''), {
            name: typeof msg.name === 'string' ? msg.name : undefined,
            description: typeof msg.description === 'string' ? msg.description : undefined,
            memberIds: Array.isArray(msg.memberIds) ? msg.memberIds.map(String) : undefined,
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'leaveChannel' && roomKey) {
          const chId = String(msg.channelId || '');
          await federation.leaveSubgroupChannel(roomKey, chId);
          if (getActiveChannel(roomKey) === chId) {
            activeChannelByRoom.set(roomKey, 'general');
          }
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createRoom') {
          const baseDir = vscode.workspace.getConfiguration('workspaceGc').get<string>('defaultProjectsDir', '');
          const defaultFolder =
            msg.bindCurrent && vscode.workspace.workspaceFolders?.[0]
              ? vscode.workspace.workspaceFolders[0].uri.fsPath
              : ensureDefaultProjectFolder(String(msg.name || 'project'), '', baseDir);
          const created = federation.createHostedRoom({
            name: msg.name,
            folderPath: defaultFolder,
          });
          // Automatically attach Host's ready Local GPU Coding AI as Base Model for every new GC!
          const hostLocals = await hub.getHostSharedLocalModels().catch(() => []);
          if (hostLocals.length > 0) {
            store.addAiModelToRoom(created.id, hostLocals[0]);
            store.updateHostedRoom(created.id, { baseModelId: hostLocals[0].id });
          }
          activeRoomKey = created.key;
          await broadcastAllSurfaces(true);
          refreshManifestAndSync(created.key, false).catch(() => {});
        } else if (msg.type === 'joinRoom') {
          const joined = await federation.joinRemoteRoomByToken(msg.token, msg.displayName);
          activeRoomKey = joined.key;
          await broadcastAllSurfaces(false);
          refreshManifestAndSync(joined.key, true).catch(() => {});
          vscode.window.showInformationMessage(
            `Joined Group Chat #${joined.name} & syncing offline mirror folder!`,
          );
        } else if (msg.type === 'sendMessage' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          const rawText = String(msg.content || '').trim();
          // v1.0.0 Slash Commands: `/recap [ai]` and `/run <command>`
          if (/^\/recap(?:\s+(ai))?$/i.test(rawText)) {
            const wantsAi = /^\/recap\s+ai$/i.test(rawText);
            await buildAndSendRecap(roomKey, chId, wantsAi, surface);
            return;
          }
          const runMatch = rawText.match(/^\/run\s+([\s\S]+)$/i);
          if (runMatch) {
            runSharedTerminalCommand(roomKey, chId, runMatch[1], surface).catch((err) => {
              surface.webview.postMessage({
                type: 'toast',
                message: `Terminal run error: ${err instanceof Error ? err.message : String(err)}`,
              });
            });
            return;
          }
          const attachments = Array.isArray(msg.attachments) ? (msg.attachments as ChatAttachment[]) : [];
          const preferredModelId = typeof msg.preferredModelId === 'string' ? msg.preferredModelId : undefined;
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
            runLocalUserAi(roomKey, 'solo', String(msg.content || ''), surface, undefined, preferredModelId).catch(() => {});
          } else {
            // Fast-path send: skip slow model discovery for plain human messages or already-attached models!
            if (roomKey.startsWith('local:')) {
              const localRoomId = roomKey.slice('local:'.length);
              const hostedRoom = store.getHostedRoom(localRoomId);
              const textStr = String(msg.content || '');
              const hasMention = /(?:^|[\s.,;:!?()[\]{}'"`]|(?<=\.[a-z0-9]{1,5}))@[a-zA-Z0-9._-]+(?![a-z0-9_.-]*\.[a-z]{2,})/.test(textStr);
              if (hostedRoom && (preferredModelId || hasMention)) {
                const alreadyAttached =
                  (preferredModelId ? hostedRoom.aiModels.some((m) => m.id === preferredModelId) : false) ||
                  (!preferredModelId && Boolean(matchMentionedLocalModel(hostedRoom.aiModels, textStr)));
                if (!alreadyAttached) {
                  const secrets = await readSecrets();
                  const allModels = await discoverModels(secrets, readAiConfig(), vsCodeLmBridge);
                  const readyAll = allModels.filter((m) => m.ready);
                  const matchedModel =
                    (preferredModelId ? readyAll.find((m) => m.id === preferredModelId) : undefined) ||
                    matchMentionedLocalModel(readyAll, textStr) ||
                    undefined;
                  if (matchedModel && !hostedRoom.aiModels.some((m) => m.id === matchedModel.id)) {
                    store.addAiModelToRoom(localRoomId, matchedModel);
                  }
                }
              }
            }
            const sentMsg = await federation.sendMessage(
              roomKey,
              msg.content,
              msg.replyToId || null,
              chId,
              attachments,
              preferredModelId,
            );
            await broadcastAllSurfaces(false);
            // If this is a remote GC and the user mentioned or picked one of THEIR own AI models (@neon, @helium-high, @claude-opus, etc.), run it locally and stream + post live to everyone!
            if (!roomKey.startsWith('local:') && (preferredModelId || /(?:^|[\s.,;:!?()[\]{}'"`]|(?<=\.[a-z0-9]{1,5}))@[a-zA-Z0-9._-]+(?![a-z0-9_.-]*\.[a-z]{2,})/.test(String(msg.content || '')))) {
              runLocalUserAi(roomKey, chId, String(msg.content || ''), surface, sentMsg.id, preferredModelId).catch(() => {});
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
        } else if (msg.type === 'syncGoogleAvatar') {
          const updated = await handleAvatarSyncPicker(context, federation, store, readAiConfig);
          if (updated) {
            invalidateSecretsCache();
            await broadcastAllSurfaces(false);
          }
        } else if (msg.type === 'setAvatarDataUrl') {
          const dataUrl = typeof msg.dataUrl === 'string' ? msg.dataUrl : '';
          if (dataUrl) {
            await federation.syncMyAvatarToAllRooms({ avatarDataUrl: dataUrl });
            surface.webview.postMessage({ type: 'toast', message: 'Profile picture updated & synced to teammates.' });
            await broadcastAllSurfaces(false);
          }
        } else if (msg.type === 'clearAvatar') {
          await federation.syncMyAvatarToAllRooms({ avatarUrl: '', avatarDataUrl: '' });
          surface.webview.postMessage({ type: 'toast', message: 'Profile picture removed.' });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'googleSignIn') {
          await handleGoogleSignIn(context, federation, store, readAiConfig);
          invalidateSecretsCache();
          await broadcastAllSurfaces(true);
        } else if (msg.type === 'githubSignIn') {
          const session = await vscode.authentication.getSession('github', ['read:user'], {
            createIfNone: true,
          });
          if (session) {
            const ghAvatar = await fetchGitHubAvatarDataUrl(session.accessToken);
            store.updateLocalProfile({
              name: session.account.label,
              authProvider: 'github',
              ...(ghAvatar ? { avatarDataUrl: ghAvatar.dataUrl, avatarUrl: ghAvatar.url } : {}),
            });
            if (ghAvatar) {
              await federation.syncMyAvatarToAllRooms({
                avatarUrl: ghAvatar.url,
                avatarDataUrl: ghAvatar.dataUrl,
              });
            }
            vscode.window.showInformationMessage(`Signed in as ${session.account.label} (GitHub)${ghAvatar ? ' with profile photo!' : ''}`);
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
        } else if (msg.type === 'insertGitSnippet') {
          const folder = (roomKey ? getLocalFolderForRoom(roomKey) : '') || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          const mode = msg.mode === 'status' ? 'status' : 'diff';
          if (!folder || !fs.existsSync(folder)) {
            surface.webview.postMessage({ type: 'toast', message: 'Bind or open a project folder first.' });
            return;
          }
          const gitArgs = mode === 'status' ? ['status', '-sb'] : ['diff', '--stat', '-p'];
          execFile('git', gitArgs, { cwd: folder, maxBuffer: 512 * 1024, timeout: 5000 }, (err, stdout, stderr) => {
            if (err) {
              surface.webview.postMessage({ type: 'toast', message: `Git ${mode} unavailable: ${(stderr || err.message).slice(0, 80)}` });
              return;
            }
            const out = (stdout || '').trim();
            if (!out) {
              surface.webview.postMessage({ type: 'toast', message: mode === 'diff' ? 'No unstaged git changes right now.' : 'Git working tree is clean.' });
              return;
            }
            const clipped = out.length > 3600 ? `${out.slice(0, 3600)}\n... [truncated]` : out;
            const snippet = `\`git ${mode}\`\n\`\`\`${mode === 'diff' ? 'diff' : 'text'}\n${clipped}\n\`\`\``;
            surface.webview.postMessage({ type: 'appendDraft', text: snippet });
            surface.webview.postMessage({ type: 'toast', message: `Inserted git ${mode} into composer` });
          });
        } else if (msg.type === 'requestEditorSelection') {
          const ed =
            (vscode.window.activeTextEditor && vscode.window.activeTextEditor.document.uri.scheme === 'file'
              ? vscode.window.activeTextEditor
              : undefined) ||
            (lastActiveTextEditor && !lastActiveTextEditor.document.isClosed
              ? lastActiveTextEditor
              : undefined);
          if (ed && !ed.selection.isEmpty) {
            const sel = ed.document.getText(ed.selection);
            const rel = vscode.workspace.asRelativePath(ed.document.uri);
            const startLine = ed.selection.start.line + 1;
            const endLine = ed.selection.end.line + 1;
            const loc = startLine === endLine ? `${rel}:${startLine}` : `${rel}:${startLine}-${endLine}`;
            const snippet = `\`${loc}\`\n\`\`\`${ed.document.languageId || 'text'}\n${sel}\n\`\`\``;
            surface.webview.postMessage({ type: 'appendDraft', text: snippet });
            surface.webview.postMessage({ type: 'toast', message: `Inserted selection from ${loc}` });
            return;
          }
          const items: Array<vscode.QuickPickItem & { action: 'active' | 'pick' | 'diff' | 'status' | 'blank' }> = [];
          if (ed) {
            const rel = vscode.workspace.asRelativePath(ed.document.uri);
            const lineCount = ed.document.lineCount;
            items.push({
              label: `$(file-code) Insert active file: ${rel}`,
              description: lineCount > 200 ? `First 200 of ${lineCount} lines` : `${lineCount} lines`,
              detail: 'Tip: highlight lines in your editor first to insert just that selection',
              action: 'active',
            });
          }
          items.push({
            label: '$(git-compare) Insert Git Diff (unstaged changes)',
            description: 'Share exact code changes with teammates or AI in 1 click',
            action: 'diff',
          });
          items.push({
            label: '$(git-branch) Insert Git Status & Branch',
            description: 'Share current branch and modified files list',
            action: 'status',
          });
          items.push({
            label: '$(folder-opened) Pick a file from this PC...',
            description: 'Insert any code file as a syntax-highlighted block',
            action: 'pick',
          });
          items.push({
            label: '$(code) Insert blank code block',
            description: 'Adds ```...``` so you can type or paste code directly',
            action: 'blank',
          });
          const choice = await vscode.window.showQuickPick(items, {
            title: 'Insert Code or Git Context into Chat',
            placeHolder: 'Select lines in an editor first, or choose what to share',
          });
          if (!choice) return;
          if (choice.action === 'diff' || choice.action === 'status') {
            const folder = (roomKey ? getLocalFolderForRoom(roomKey) : '') || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
            if (!folder || !fs.existsSync(folder)) {
              surface.webview.postMessage({ type: 'toast', message: 'Bind or open a project folder first.' });
              return;
            }
            const gitArgs = choice.action === 'status' ? ['status', '-sb'] : ['diff', '--stat', '-p'];
            execFile('git', gitArgs, { cwd: folder, maxBuffer: 512 * 1024, timeout: 5000 }, (err, stdout, stderr) => {
              if (err) {
                surface.webview.postMessage({ type: 'toast', message: `Git ${choice.action} unavailable: ${(stderr || err.message).slice(0, 80)}` });
                return;
              }
              const out = (stdout || '').trim();
              if (!out) {
                surface.webview.postMessage({ type: 'toast', message: choice.action === 'diff' ? 'No unstaged git changes right now.' : 'Git working tree is clean.' });
                return;
              }
              const clipped = out.length > 3600 ? `${out.slice(0, 3600)}\n... [truncated]` : out;
              const snippet = `\`git ${choice.action}\`\n\`\`\`${choice.action === 'diff' ? 'diff' : 'text'}\n${clipped}\n\`\`\``;
              surface.webview.postMessage({ type: 'appendDraft', text: snippet });
            });
          } else if (choice.action === 'active' && ed) {
            const rel = vscode.workspace.asRelativePath(ed.document.uri);
            const lines = ed.document.getText().split(/\r?\n/);
            const truncated = lines.length > 200;
            const body = truncated ? lines.slice(0, 200).join('\n') + '\n// ... (truncated)' : lines.join('\n');
            const snippet = `\`${rel}\`\n\`\`\`${ed.document.languageId || 'text'}\n${body}\n\`\`\``;
            surface.webview.postMessage({ type: 'appendDraft', text: snippet });
          } else if (choice.action === 'pick') {
            const uris = await vscode.window.showOpenDialog({
              canSelectFiles: true,
              canSelectFolders: false,
              canSelectMany: false,
              openLabel: 'Insert Code',
            });
            if (uris && uris[0]) {
              const doc = await vscode.workspace.openTextDocument(uris[0]);
              const rel = vscode.workspace.asRelativePath(uris[0]);
              const lines = doc.getText().split(/\r?\n/);
              const truncated = lines.length > 200;
              const body = truncated ? lines.slice(0, 200).join('\n') + '\n// ... (truncated)' : lines.join('\n');
              const snippet = `\`${rel}\`\n\`\`\`${doc.languageId || 'text'}\n${body}\n\`\`\``;
              surface.webview.postMessage({ type: 'appendDraft', text: snippet });
            }
          } else if (choice.action === 'blank') {
            surface.webview.postMessage({ type: 'appendDraft', text: '```\n\n```' });
          }
        } else if (msg.type === 'copyText') {
          await vscode.env.clipboard.writeText(String(msg.text || ''));
        } else if (msg.type === 'insertIntoEditor') {
          const ed = vscode.window.activeTextEditor;
          if (ed) {
            await ed.edit((builder) => builder.replace(ed.selection, String(msg.text || '')));
          } else {
            await vscode.env.clipboard.writeText(String(msg.text || ''));
          }
        } else if (msg.type === 'checkForUpdates') {
          await runUpdateCheck(true);
        } else if (msg.type === 'jumpToPeerActivity' && roomKey) {
          const relPath = String(msg.filePath || '').trim().replace(/^\/+/, '');
          const targetLine = Math.max(1, Number(msg.line || 1));
          const folder = getLocalFolderForRoom(roomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          if (!folder || !relPath) {
            surface.webview.postMessage({ type: 'toast', message: 'Sync or bind the project folder first to jump to teammate files.' });
            return;
          }
          const abs = path.resolve(folder, relPath);
          if (!abs.startsWith(path.resolve(folder))) {
            surface.webview.postMessage({ type: 'toast', message: 'Blocked path outside project folder.' });
            return;
          }
          if (!fs.existsSync(abs)) {
            surface.webview.postMessage({ type: 'toast', message: `${relPath} is not synced locally yet — click Pull in Files.` });
            return;
          }
          const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(abs));
          const editor = await vscode.window.showTextDocument(doc, { preview: false });
          const pos = new vscode.Position(Math.min(Math.max(0, targetLine - 1), Math.max(0, doc.lineCount - 1)), 0);
          editor.selection = new vscode.Selection(pos, pos);
          editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
        } else if (msg.type === 'createTask' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          await federation.createTask(roomKey, String(msg.title || ''), String(msg.assignee || ''), chId);
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'updateTask' && roomKey) {
          await federation.updateTask(roomKey, String(msg.taskId || ''), {
            ...(msg.status ? { status: msg.status } : {}),
            ...(typeof msg.title === 'string' ? { title: msg.title } : {}),
            ...(typeof msg.assignee === 'string' ? { assignee: msg.assignee } : {}),
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'deleteTask' && roomKey) {
          await federation.deleteTask(roomKey, String(msg.taskId || ''));
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'runTaskWithAi' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          const taskId = String(msg.taskId || '');
          const title = String(msg.title || '').trim();
          const assignee = String(msg.assignee || '').trim();
          if (taskId) {
            await federation.updateTask(roomKey, taskId, { status: 'doing' }).catch(() => {});
          }
          const bundle = await federation.getRoomBundle(roomKey);
          const aiModels = bundle?.room?.aiModels || [];
          const hasExplicitAi = assignee.startsWith('@') && aiModels.some((m) => m.mention.toLowerCase() === assignee.toLowerCase());
          const fallbackMention =
            aiModels.find((m) => m.id === bundle?.room?.baseModelId)?.mention ||
            aiModels.find((m) => m.provider === 'local-openai')?.mention ||
            aiModels[0]?.mention ||
            '@local-coder';
          const mention = hasExplicitAi ? assignee : fallbackMention;
          const promptText = `${mention} Complete this team mission board task in the project: ${title}`;
          await federation.sendMessage(roomKey, promptText, null, chId, []);
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'handoffToAntigravity') {
          await vscode.env.clipboard.writeText(String(msg.text || ''));
          try {
            await vscode.commands.executeCommand('antigravity.panel.focus');
            vscode.window.showInformationMessage('Prompt copied & Antigravity panel focused — paste to run!');
          } catch {
            vscode.window.showInformationMessage('Copied prompt to clipboard.');
          }
        } else if (msg.type === 'requestRecap' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          await buildAndSendRecap(roomKey, chId, Boolean(msg.useAi), surface);
        } else if (msg.type === 'runSharedTerminal' && roomKey) {
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          const cmdInput =
            typeof msg.command === 'string' && msg.command.trim()
              ? msg.command.trim()
              : await vscode.window.showInputBox({
                  title: 'Run Shared Project Command',
                  prompt: 'Executes in your bound project folder and posts a live output card to this channel',
                  placeHolder: 'npm test',
                });
          if (cmdInput) {
            runSharedTerminalCommand(roomKey, chId, cmdInput, surface).catch(() => {});
          }
        } else if (msg.type === 'toggleFollowPeer') {
          const targetId = String(msg.userId || '').trim();
          const targetName = String(msg.userName || 'Teammate').trim();
          if (!targetId || followingUserId === targetId) {
            followingUserId = null;
            followingUserName = '';
            lastFollowedTargetSig = '';
          } else {
            followingUserId = targetId;
            followingUserName = targetName;
            lastFollowedTargetSig = '';
            if (roomKey && latestActivitiesCache.length > 0) {
              renderPeerEditorDecorations(latestActivitiesCache, roomKey, true);
            }
          }
          updateFollowStatusItem();
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'createManualCheckpoint' && roomKey) {
          const localDir = getLocalFolderForRoom(roomKey);
          if (!localDir || !fs.existsSync(localDir)) {
            throw new Error('Bind or sync a project folder first to create a checkpoint.');
          }
          const labelInput = await vscode.window.showInputBox({
            title: 'Create Project Checkpoint',
            placeHolder: 'Before refactoring auth middleware',
            value: `Checkpoint ${new Date().toLocaleTimeString()}`,
          });
          if (!labelInput) return;
          const created = createManualCheckpoint({
            folderPath: localDir,
            roomKey,
            label: labelInput,
            createdBy: federation.getLocalUser().name,
          });
          if (!created) throw new Error('Project folder has no trackable files yet.');
          surface.webview.postMessage({
            type: 'toast',
            message: `Saved checkpoint "${created.label}" (${created.filePaths.length} files).`,
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'viewCheckpointDiff' && roomKey) {
          const localDir = getLocalFolderForRoom(roomKey);
          const ckptId = String(msg.checkpointId || '');
          if (!localDir || !ckptId) return;
          const files = getCheckpointFiles(localDir, ckptId);
          if (files.length === 0) {
            throw new Error('Checkpoint files are only stored on the machine where the checkpoint was created.');
          }
          let target = files[0];
          if (files.length > 1) {
            const picked = await vscode.window.showQuickPick(
              files.map((f) => ({
                label: f.path,
                description: f.before === null ? 'created' : f.after === null ? 'deleted' : 'modified',
                file: f,
              })),
              { title: `Inspect Checkpoint Diff (${files.length} files)` },
            );
            if (!picked) return;
            target = picked.file;
          }
          const leftUri = vscode.Uri.parse(`${diffScheme}:/checkpoint-before/${encodeURIComponent(ckptId)}/${target.path}`);
          const rightUri = vscode.Uri.parse(`${diffScheme}:/checkpoint-after/${encodeURIComponent(ckptId)}/${target.path}`);
          diffProvider.setDocument(leftUri, target.before ?? '');
          diffProvider.setDocument(rightUri, target.after ?? '');
          await vscode.commands.executeCommand(
            'vscode.diff',
            leftUri,
            rightUri,
            `${target.path} (Before <-> After Checkpoint)`,
          );
        } else if (msg.type === 'rollbackCheckpoint' && roomKey) {
          const localDir = getLocalFolderForRoom(roomKey);
          const ckptId = String(msg.checkpointId || '');
          if (!localDir || !ckptId) return;
          const confirm = await vscode.window.showWarningMessage(
            'Roll back project files to before this checkpoint and sync to the group?',
            { modal: true },
            'Rollback Files',
          );
          if (confirm !== 'Rollback Files') return;
          suppressWatchUntil.set(roomKey, Date.now() + 3000);
          const res = rollbackCheckpoint(localDir, ckptId);
          for (const p of res.restored) {
            try {
              const full = resolveJailedPath(localDir, p);
              if (fs.existsSync(full)) writeMergeBase(localDir, p, fs.readFileSync(full, 'utf8'));
            } catch {
              // ignore binary
            }
          }
          if (roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), res.restored, res.removed);
          } else {
            await federation.syncPushRemoteRoom(roomKey, res.restored, localDir, res.removed).catch(() => {});
          }
          await refreshManifestAndSync(roomKey, false);
          const chId = String(msg.channelId || getActiveChannel(roomKey) || 'general');
          if (chId !== 'solo') {
            await federation
              .sendMessage(
                roomKey,
                `Rolled back checkpoint \`${ckptId}\` (${res.restored.length} restored, ${res.removed.length} removed).`,
                null,
                chId,
                [],
              )
              .catch(() => {});
          }
          surface.webview.postMessage({
            type: 'toast',
            message: `Rolled back ${res.restored.length} file(s) and removed ${res.removed.length} created file(s).`,
          });
          await broadcastAllSurfaces(false);
        } else if (msg.type === 'jumpToCodeLocation' && roomKey) {
          const rawRef = String(msg.relPath || '').trim();
          const localDir = getLocalFolderForRoom(roomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          if (!rawRef || !localDir) return;
          const cleanPath = rawRef.replace(/:\d+(?:-\d+)?$/, '');
          const startL = Math.max(1, Number(msg.startLine || 1));
          const endL = Math.max(startL, Number(msg.endLine || startL));
          const full = resolveJailedPath(localDir, cleanPath);
          if (!fs.existsSync(full)) throw new Error(`File not found in room folder: ${cleanPath}`);
          const doc = await vscode.workspace.openTextDocument(full);
          const sPos = new vscode.Position(Math.min(doc.lineCount - 1, startL - 1), 0);
          const eLineIdx = Math.min(doc.lineCount - 1, endL - 1);
          const ePos = new vscode.Position(eLineIdx, doc.lineAt(eLineIdx).text.length);
          const ed = await vscode.window.showTextDocument(doc, {
            viewColumn: vscode.ViewColumn.One,
            selection: new vscode.Range(sPos, ePos),
          });
          ed.revealRange(new vscode.Range(sPos, ePos), vscode.TextEditorRevealType.InCenter);
        } else if (msg.type === 'previewCodeBlockDiff' && roomKey) {
          const rawRef = String(msg.relPath || '').trim().replace(/:\d+(?:-\d+)?$/, '');
          const snippetCode = String(msg.code || '');
          const localDir = getLocalFolderForRoom(roomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          if (!rawRef || !localDir) return;
          const full = resolveJailedPath(localDir, rawRef);
          const currentText = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
          let proposedText = snippetCode;
          const startL = Number(msg.startLine || 0);
          const endL = Number(msg.endLine || 0);
          if (currentText && startL >= 1 && endL >= startL) {
            const lines = currentText.replace(/\r\n/g, '\n').split('\n');
            if (startL <= lines.length + 1) {
              lines.splice(startL - 1, Math.max(0, endL - startL + 1), ...snippetCode.replace(/\r\n/g, '\n').split('\n'));
              proposedText = lines.join('\n');
            }
          }
          const leftUri = vscode.Uri.parse(`${diffScheme}:/code-current/${rawRef}`);
          const rightUri = vscode.Uri.parse(`${diffScheme}:/code-proposed/${rawRef}`);
          diffProvider.setDocument(leftUri, currentText);
          diffProvider.setDocument(rightUri, proposedText);
          await vscode.commands.executeCommand('vscode.diff', leftUri, rightUri, `${rawRef} (Current <-> Chat Snippet)`);
        } else if (msg.type === 'applyCodeBlockToFile' && roomKey) {
          const rawRef = String(msg.relPath || '').trim().replace(/:\d+(?:-\d+)?$/, '');
          const snippetCode = String(msg.code || '');
          const localDir = getLocalFolderForRoom(roomKey) || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
          if (!rawRef || !localDir) throw new Error('Bind a project folder before applying code blocks.');
          const full = resolveJailedPath(localDir, rawRef);
          const currentText = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
          let nextText = snippetCode;
          const startL = Number(msg.startLine || 0);
          const endL = Number(msg.endLine || 0);
          if (currentText && startL >= 1 && endL >= startL) {
            const lines = currentText.replace(/\r\n/g, '\n').split('\n');
            if (startL <= lines.length + 1) {
              lines.splice(startL - 1, Math.max(0, endL - startL + 1), ...snippetCode.replace(/\r\n/g, '\n').split('\n'));
              nextText = lines.join('\n');
            }
          }
          suppressWatchUntil.set(roomKey, Date.now() + 2500);
          writeJailedSyncPayloads(localDir, [{ path: rawRef, content: nextText, encoding: 'utf8' }]);
          writeMergeBase(localDir, rawRef, nextText);
          if (roomKey.startsWith('local:')) {
            hub.notifyHostedFilesChanged(roomKey.slice('local:'.length), [rawRef]);
          } else {
            await federation.syncPushRemoteRoom(roomKey, [rawRef], localDir).catch(() => {});
          }
          await refreshManifestAndSync(roomKey, false);
          const doc = await vscode.workspace.openTextDocument(full);
          await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.One });
          surface.webview.postMessage({ type: 'toast', message: `Applied snippet to ${rawRef} & synced!` });
        } else if (msg.type === 'openConflictDiff' && roomKey) {
          const relPath = String(msg.relPath || '');
          const conflict = federation.getRoomConflicts(roomKey).find((c) => c.path === relPath);
          if (!conflict) return;
          const leftUri = vscode.Uri.parse(`${diffScheme}:/conflict-local/${relPath}`);
          const rightUri = vscode.Uri.parse(`${diffScheme}:/conflict-remote/${relPath}`);
          diffProvider.setDocument(leftUri, conflict.localContent);
          diffProvider.setDocument(rightUri, conflict.remoteContent);
          await vscode.commands.executeCommand(
            'vscode.diff',
            leftUri,
            rightUri,
            `Conflict: ${relPath} (Yours <-> Teammate)`,
          );
        } else if (msg.type === 'resolveConflict' && roomKey) {
          const relPath = String(msg.relPath || '');
          const choice = msg.choice === 'ours' || msg.choice === 'theirs' ? msg.choice : 'markers';
          await federation.resolveRoomConflict(roomKey, relPath, choice);
          await refreshManifestAndSync(roomKey, false);
          await broadcastAllSurfaces(false);
          surface.webview.postMessage({ type: 'toast', message: `Resolved conflict on ${relPath} (${choice}).` });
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
          primaryWebviewView = webviewView;
          const surface: BoundWebviewSurface = {
            webview: webviewView.webview,
            isVisible: () => webviewView.visible,
          };
          primaryViewSurface = surface;
          attachWebviewHandlers(surface);
          syncUnreadIndicators();
          webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible && activeRoomKey) {
              markChannelRead(activeRoomKey, getActiveChannel(activeRoomKey));
              broadcastAllSurfaces(false).catch(() => {});
            }
          });
          webviewView.onDidDispose(() => {
            surfaces.delete(surface);
            if (primaryViewSurface === surface) primaryViewSurface = null;
            if (primaryWebviewView === webviewView) primaryWebviewView = null;
          });
        },
      },
      { webviewOptions: { retainContextWhenHidden: true } },
    ),
  );

  // --- Commands ---

  context.subscriptions.push(
    vscode.commands.registerCommand('workspaceGc.openNextUnread', async () => {
      const next = recentUnreadItems[0];
      if (next) {
        activeRoomKey = next.roomKey;
        activeChannelByRoom.set(next.roomKey, next.channelId);
        markChannelRead(next.roomKey, next.channelId);
      } else {
        for (const [rk, chMap] of unreadByRoomChannel.entries()) {
          const firstCh = chMap.keys().next().value;
          if (firstCh) {
            activeRoomKey = rk;
            activeChannelByRoom.set(rk, firstCh);
            markChannelRead(rk, firstCh);
            break;
          }
        }
      }
      await broadcastAllSurfaces(false);
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
    }),

    vscode.commands.registerCommand('workspaceGc.selectRoom', async (roomKey: string) => {
      activeRoomKey = roomKey;
      markChannelRead(roomKey, getActiveChannel(roomKey));
      await broadcastAllSurfaces(false);
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
    }),

    vscode.commands.registerCommand('workspaceGc.createRoom', async () => {
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
      if (surfaces.size > 0) {
        for (const s of surfaces) {
          if (!s.pinnedRoomKey) s.webview.postMessage({ type: 'openDrawer', drawer: 'create' });
        }
        return;
      }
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

      const baseDir = vscode.workspace.getConfiguration('workspaceGc').get<string>('defaultProjectsDir', '');
      const finalFolder = folderPath || ensureDefaultProjectFolder(name.trim(), '', baseDir);
      const created = federation.createHostedRoom({ name: name.trim(), folderPath: finalFolder });
      const hostLocals = await hub.getHostSharedLocalModels().catch(() => []);
      if (hostLocals.length > 0) {
        store.addAiModelToRoom(created.id, hostLocals[0]);
        store.updateHostedRoom(created.id, { baseModelId: hostLocals[0].id });
      }
      activeRoomKey = created.key;
      await broadcastAllSurfaces(true);
      refreshManifestAndSync(created.key, false).catch(() => {});
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
    }),

    vscode.commands.registerCommand('workspaceGc.joinRoom', async () => {
      const clip = (await vscode.env.clipboard.readText()).trim();
      const prefillToken = clip.startsWith('wsvs1:') ? clip : '';
      await vscode.commands.executeCommand('workspaceGc.chatView.focus');
      if (surfaces.size > 0) {
        for (const s of surfaces) {
          if (!s.pinnedRoomKey) {
            s.webview.postMessage({ type: 'openDrawer', drawer: 'join', clipboardToken: prefillToken });
          }
        }
        return;
      }
      const token = await vscode.window.showInputBox({
        title: "Join Friend's Group Chat",
        prompt: 'Paste the wsvs1:... Secure Invite Token from your friend',
        value: prefillToken,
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
      ensureRoomWatcher(key, chosen[0].fsPath);
      await refreshManifestAndSync(key, false);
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
      const surface: BoundWebviewSurface = {
        webview: panel.webview,
        pinnedRoomKey: target.key,
        isVisible: () => panel.visible,
      };
      attachWebviewHandlers(surface);
      panel.onDidChangeViewState(() => {
        if (panel.visible) {
          markChannelRead(target.key, getActiveChannel(target.key));
          broadcastAllSurfaces(false).catch(() => {});
        }
      });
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
        await handleGoogleSignIn(context, federation, store, readAiConfig);
      } else if (pick.id === 'github') {
        const s = await vscode.authentication.getSession('github', ['read:user'], { createIfNone: true });
        if (s) {
          const ghAvatar = await fetchGitHubAvatarDataUrl(s.accessToken);
          store.updateLocalProfile({
            name: s.account.label,
            authProvider: 'github',
            ...(ghAvatar ? { avatarDataUrl: ghAvatar.dataUrl, avatarUrl: ghAvatar.url } : {}),
          });
          if (ghAvatar) {
            await federation.syncMyAvatarToAllRooms({
              avatarUrl: ghAvatar.url,
              avatarDataUrl: ghAvatar.dataUrl,
            });
          }
        }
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

    vscode.commands.registerCommand('workspaceGc.stopFollowingPeer', async () => {
      followingUserId = null;
      followingUserName = '';
      lastFollowedTargetSig = '';
      updateFollowStatusItem();
      await broadcastAllSurfaces(false);
    }),

    vscode.commands.registerCommand('workspaceGc.sendSelectionToChat', async () => {
      const ed = vscode.window.activeTextEditor || lastActiveTextEditor;
      if (!ed) return;
      const sel = ed.document.getText(ed.selection);
      if (!sel) return;
      const roomFolder = activeRoomKey ? getLocalFolderForRoom(activeRoomKey) : '';
      const rel =
        roomFolder && ed.document.uri.fsPath.startsWith(path.resolve(roomFolder) + path.sep)
          ? path.relative(roomFolder, ed.document.uri.fsPath).replace(/\\/g, '/')
          : vscode.workspace.asRelativePath(ed.document.uri).replace(/\\/g, '/');
      const startL = ed.selection.start.line + 1;
      const endL = ed.selection.end.line + 1;
      const rangeTag = endL > startL ? `${rel}:${startL}-${endL}` : `${rel}:${startL}`;
      const diags = vscode.languages
        .getDiagnostics(ed.document.uri)
        .filter(
          (d) =>
            (d.severity === vscode.DiagnosticSeverity.Error ||
              d.severity === vscode.DiagnosticSeverity.Warning) &&
            d.range.end.line >= ed.selection.start.line &&
            d.range.start.line <= ed.selection.end.line,
        )
        .slice(0, 6);
      const diagLines =
        diags.length > 0
          ? '\nDiagnostics:\n' +
            diags
              .map(
                (d) =>
                  `- [${d.severity === vscode.DiagnosticSeverity.Error ? 'Error' : 'Warn'} L${d.range.start.line + 1}] ${d.message}`,
              )
              .join('\n')
          : '';
      const snippet = `\`${rangeTag}\`\n\`\`\`${ed.document.languageId}\n${sel}\n\`\`\`${diagLines}`;
      await vscode.commands.executeCommand('workspaceGc.chatView.focus').then(undefined, () => {});
      for (const s of surfaces) {
        if (!s.pinnedRoomKey || s.pinnedRoomKey === activeRoomKey) {
          s.webview.postMessage({ type: 'appendDraft', text: snippet });
        }
      }
    }),

    vscode.commands.registerCommand('workspaceGc.sendDiagnosticsToChat', async () => {
      const ed = vscode.window.activeTextEditor || lastActiveTextEditor;
      const targetUri = ed?.document.uri;
      let entries: Array<{ uri: vscode.Uri; diags: vscode.Diagnostic[] }> = [];
      if (targetUri) {
        const fileDiags = vscode.languages
          .getDiagnostics(targetUri)
          .filter(
            (d) =>
              d.severity === vscode.DiagnosticSeverity.Error ||
              d.severity === vscode.DiagnosticSeverity.Warning,
          );
        if (fileDiags.length > 0) entries.push({ uri: targetUri, diags: fileDiags.slice(0, 6) });
      }
      if (entries.length === 0) {
        entries = vscode.languages
          .getDiagnostics()
          .map(([uri, ds]) => ({
            uri,
            diags: ds.filter(
              (d) =>
                d.severity === vscode.DiagnosticSeverity.Error ||
                d.severity === vscode.DiagnosticSeverity.Warning,
            ),
          }))
          .filter((e) => e.diags.length > 0)
          .slice(0, 3);
      }
      if (entries.length === 0) {
        vscode.window.showInformationMessage('No active Errors or Warnings found in the current file or workspace.');
        return;
      }
      const roomFolder = activeRoomKey ? getLocalFolderForRoom(activeRoomKey) : '';
      const blocks: string[] = [];
      for (const item of entries) {
        const rel =
          roomFolder && item.uri.fsPath.startsWith(path.resolve(roomFolder) + path.sep)
            ? path.relative(roomFolder, item.uri.fsPath).replace(/\\/g, '/')
            : vscode.workspace.asRelativePath(item.uri).replace(/\\/g, '/');
        const doc = await vscode.workspace.openTextDocument(item.uri).then((d) => d, () => null);
        for (const d of item.diags.slice(0, 4)) {
          const errLine = d.range.start.line + 1;
          let ctxBlock = '';
          if (doc) {
            const from = Math.max(0, d.range.start.line - 1);
            const to = Math.min(doc.lineCount - 1, d.range.end.line + 1);
            const slice = doc.getText(new vscode.Range(from, 0, to, doc.lineAt(to).text.length));
            ctxBlock = `\n\`${rel}:${from + 1}-${to + 1}\`\n\`\`\`${doc.languageId}\n${slice}\n\`\`\``;
          }
          blocks.push(
            `- **[${d.severity === vscode.DiagnosticSeverity.Error ? 'Error' : 'Warn'} ${rel}:${errLine}]** ${d.message}${ctxBlock}`,
          );
        }
      }
      const draft = `Compiler / Editor Problems:\n${blocks.join('\n')}`;
      await vscode.commands.executeCommand('workspaceGc.chatView.focus').then(undefined, () => {});
      for (const s of surfaces) {
        if (!s.pinnedRoomKey || s.pinnedRoomKey === activeRoomKey) {
          s.webview.postMessage({ type: 'appendDraft', text: draft });
        }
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

    vscode.commands.registerCommand('workspaceGc.startLocalAi', async () => {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: 'Starting Local GPU Coding AI (llama-server on RTX GPU)...',
        },
        async () => {
          const res = await ensureLocalAiServerRunning(readAiConfig().localAiUrl || 'http://127.0.0.1:8080/v1');
          await refreshLocalAiBackground(false);
          if (res.ok) vscode.window.showInformationMessage(res.detail);
          else vscode.window.showWarningMessage(res.detail);
          await broadcastAllSurfaces(true);
        },
      );
    }),

    vscode.commands.registerCommand('workspaceGc.checkForUpdates', async () => {
      await runUpdateCheck(true);
    }),
  );

  // --- Built-In GitHub Auto-Updater ---
  let updateCheckInFlight = false;
  const installUpdateFromRelease = async (info: GithubReleaseUpdateInfo) => {
    await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: `Updating Workspace to v${info.latestVersion}...`,
        cancellable: false,
      },
      async (progress) => {
        progress.report({ message: `Downloading ${info.vsixName}...` });
        const updatesDir = path.join(context.globalStorageUri.fsPath, 'updates');
        const vsixPath = await downloadVsixToDir(
          info.vsixDownloadUrl,
          updatesDir,
          info.vsixName,
          info.currentVersion,
        );
        progress.report({ message: 'Installing extension package...' });
        try {
          await vscode.commands.executeCommand(
            'workbench.extensions.installExtension',
            vscode.Uri.file(vsixPath),
          );
        } catch {
          await new Promise<void>((resolve, reject) => {
            const bin = process.platform === 'win32' ? 'code.cmd' : 'code';
            execFile(bin, ['--install-extension', vsixPath, '--force'], { timeout: 60_000 }, (err) => {
              if (err) reject(err);
              else resolve();
            });
          });
        }
      },
    );
    const reload = await vscode.window.showInformationMessage(
      `Workspace v${info.latestVersion} installed! Reload VS Code to activate the new version.`,
      'Reload Now',
      'Later',
    );
    if (reload === 'Reload Now') {
      await vscode.commands.executeCommand('workbench.action.reloadWindow');
    }
  };

  const runUpdateCheck = async (manual = false) => {
    if (updateCheckInFlight) return;
    const cfgNow = vscode.workspace.getConfiguration('workspaceGc');
    const mode = cfgNow.get<string>('autoUpdate', 'notify');
    if (!manual && mode === 'off') return;
    const repo = cfgNow.get<string>('updateRepo', 'SniperScript/workspace-gc-vscode');
    const currentVersion = String(context.extension.packageJSON?.version || '0.9.6');

    updateCheckInFlight = true;
    try {
      const info = await checkLatestGithubRelease({ repo, currentVersion });
      if (!info || !info.hasUpdate) {
        if (manual) {
          vscode.window.showInformationMessage(`Workspace v${currentVersion} is up to date!`);
        }
        return;
      }
      const skipped = context.globalState.get<string>('workspaceGc.skippedUpdateVersion', '');
      if (!manual && skipped === info.latestVersion) return;

      if (mode === 'auto') {
        await installUpdateFromRelease(info);
        return;
      }

      const choice = await vscode.window.showInformationMessage(
        `Workspace v${info.latestVersion} is available (you have v${info.currentVersion}).`,
        'Install Update',
        'Release Notes',
        'Skip Version',
      );
      if (choice === 'Install Update') {
        await installUpdateFromRelease(info);
      } else if (choice === 'Release Notes' && info.releaseUrl) {
        await vscode.env.openExternal(vscode.Uri.parse(info.releaseUrl));
      } else if (choice === 'Skip Version') {
        await context.globalState.update('workspaceGc.skippedUpdateVersion', info.latestVersion);
      }
    } catch (err) {
      if (manual) {
        vscode.window.showWarningMessage(
          `Update check failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    } finally {
      updateCheckInFlight = false;
    }
  };

  const startupUpdateTimer = setTimeout(() => {
    runUpdateCheck(false).catch(() => {});
  }, 8_000);
  const periodicUpdateTimer = setInterval(() => {
    runUpdateCheck(false).catch(() => {});
  }, 6 * 60 * 60_000);
  context.subscriptions.push({
    dispose: () => {
      clearTimeout(startupUpdateTimer);
      clearInterval(periodicUpdateTimer);
    },
  });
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

async function fetchImageAsDataUrl(
  rawUrl: string,
  headers?: Record<string, string>,
): Promise<string | null> {
  try {
    const u = new URL(rawUrl.trim());
    if (u.protocol !== 'https:') return null;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const resp = await fetch(u.toString(), {
      headers: {
        'User-Agent': 'workspace-gc-vscode/0.9.0',
        ...(headers || {}),
      },
      signal: ctrl.signal,
    }).finally(() => clearTimeout(timer));
    if (!resp.ok) return null;
    const ctype = (resp.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!/^image\/(png|jpeg|jpg|webp|gif)$/.test(ctype)) return null;
    const buf = Buffer.from(await resp.arrayBuffer());
    if (!buf.length || buf.length > 95_000) return null;
    return `data:${ctype};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}

async function fetchGitHubAvatarDataUrl(
  accessToken: string,
): Promise<{ url: string; dataUrl: string } | null> {
  try {
    const resp = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'workspace-gc-vscode/0.9.0',
      },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { avatar_url?: string };
    if (!data.avatar_url) return null;
    const sized = `${data.avatar_url}${data.avatar_url.includes('?') ? '&' : '?'}s=96`;
    const dataUrl = await fetchImageAsDataUrl(sized);
    if (!dataUrl) return null;
    return { url: sized, dataUrl };
  } catch {
    return null;
  }
}

async function fetchGravatarDataUrl(email: string): Promise<{ url: string; dataUrl: string } | null> {
  const clean = email.trim().toLowerCase();
  if (!clean) return null;
  const hash = crypto.createHash('sha256').update(clean).digest('hex');
  const url = `https://www.gravatar.com/avatar/${hash}?s=96&d=404`;
  const dataUrl = await fetchImageAsDataUrl(url);
  if (!dataUrl) return null;
  return { url, dataUrl };
}

async function handleAvatarSyncPicker(
  context: vscode.ExtensionContext,
  federation: FederationManager,
  store: WorkspaceGcStore,
  readAiConfig: () => AiRuntimeConfig,
): Promise<boolean> {
  const me = store.getOrCreateLocalProfile();
  const savedEmail = (await context.secrets.get(SECRET_KEYS.googleEmail)) || me.email || '';
  const pick = await vscode.window.showQuickPick(
    [
      {
        label: '$(account) Sync from Google Account (OAuth)',
        description: 'Auto-pulls your Google profile photo (lh3.googleusercontent.com)',
        id: 'google-oauth',
      },
      {
        label: '$(link) Paste Google Profile Photo URL',
        description: 'Open myaccount.google.com, right-click photo -> Copy image address',
        id: 'google-url',
      },
      {
        label: '$(github) Sync from GitHub Profile Photo',
        description: '1-click built-in VS Code GitHub avatar sync',
        id: 'github',
      },
      {
        label: '$(mail) Check Gravatar for Email',
        description: savedEmail || 'Enter your email address',
        id: 'gravatar',
      },
      {
        label: '$(folder-opened) Upload Image from PC...',
        description: 'Choose any PNG / JPG / WebP photo',
        id: 'local-file',
      },
      ...(me.avatarDataUrl || me.avatarUrl
        ? [{ label: '$(trash) Remove Profile Photo', description: 'Switch back to initials avatar', id: 'clear' }]
        : []),
    ],
    { title: 'Sync Profile Picture (PFP) to Chat' },
  );
  if (!pick) return false;

  if (pick.id === 'google-oauth') {
    await handleGoogleSignIn(context, federation, store, readAiConfig);
    return true;
  }
  if (pick.id === 'google-url') {
    const pasted = await vscode.window.showInputBox({
      title: 'Paste Google Profile Photo URL',
      prompt: 'Tip: Go to myaccount.google.com -> click your photo -> right-click -> Copy image address (HTTPS)',
      placeHolder: 'https://lh3.googleusercontent.com/...',
      ignoreFocusOut: true,
    });
    if (!pasted) return false;
    const dataUrl = await fetchImageAsDataUrl(pasted);
    if (!dataUrl) {
      vscode.window.showWarningMessage(
        'Could not fetch that image (must be HTTPS PNG/JPG/WebP under 95 KB). Try copying the smaller avatar URL or use "Upload Image from PC...".',
      );
      return false;
    }
    await federation.syncMyAvatarToAllRooms({ avatarUrl: pasted.trim(), avatarDataUrl: dataUrl });
    vscode.window.showInformationMessage('Google profile photo synced to chat & teammates!');
    return true;
  }
  if (pick.id === 'github') {
    const session = await vscode.authentication.getSession('github', ['read:user'], { createIfNone: true });
    if (!session) return false;
    const gh = await fetchGitHubAvatarDataUrl(session.accessToken);
    if (!gh) {
      vscode.window.showWarningMessage('Could not download GitHub profile photo.');
      return false;
    }
    await federation.syncMyAvatarToAllRooms({ avatarUrl: gh.url, avatarDataUrl: gh.dataUrl });
    vscode.window.showInformationMessage('GitHub profile photo synced to chat & teammates!');
    return true;
  }
  if (pick.id === 'gravatar') {
    const email = savedEmail || (await vscode.window.showInputBox({
      title: 'Email for Gravatar Lookup',
      placeHolder: 'you@gmail.com',
      ignoreFocusOut: true,
    })) || '';
    if (!email) return false;
    const grav = await fetchGravatarDataUrl(email);
    if (!grav) {
      vscode.window.showInformationMessage(`No Gravatar photo found for ${email}. Try pasting your Google photo URL or uploading an image.`);
      return false;
    }
    await federation.syncMyAvatarToAllRooms({ avatarUrl: grav.url, avatarDataUrl: grav.dataUrl });
    vscode.window.showInformationMessage('Gravatar photo synced to chat & teammates!');
    return true;
  }
  if (pick.id === 'local-file') {
    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: { Images: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      openLabel: 'Use as Profile Picture',
    });
    if (!uris || !uris[0]) return false;
    const buf = fs.readFileSync(uris[0].fsPath);
    if (buf.length > 95_000) {
      vscode.window.showWarningMessage('Pick a smaller image (under 95 KB) or use the Upload button inside Group Info to auto-resize.');
      return false;
    }
    const ext = path.extname(uris[0].fsPath).toLowerCase().replace('.', '');
    const mime = ext === 'jpg' ? 'jpeg' : ext || 'png';
    const dataUrl = `data:image/${mime};base64,${buf.toString('base64')}`;
    await federation.syncMyAvatarToAllRooms({ avatarUrl: '', avatarDataUrl: dataUrl });
    vscode.window.showInformationMessage('Profile photo updated & synced to teammates!');
    return true;
  }
  if (pick.id === 'clear') {
    await federation.syncMyAvatarToAllRooms({ avatarUrl: '', avatarDataUrl: '' });
    vscode.window.showInformationMessage('Profile photo removed.');
    return true;
  }
  return false;
}

async function handleGoogleSignIn(
  context: vscode.ExtensionContext,
  federation: FederationManager,
  store: WorkspaceGcStore,
  readAiConfig: () => AiRuntimeConfig,
): Promise<void> {
  const cfg = readAiConfig();
  if (!cfg.googleOAuthClientId) {
    const pick = await vscode.window.showQuickPick(
      [
        {
          label: '$(sparkle) Sign in with Google via Antigravity CLI (Recommended)',
          description: 'Opens Google Sign-In in your browser & unlocks Neon, Carbon, Quota %',
          id: 'agy',
        },
        {
          label: '$(key) Open Google AI Studio (Instant Free Gemini API Key)',
          description: 'Opens aistudio.google.com in your browser and stores key in OS Keyring',
          id: 'aistudio',
        },
        {
          label: '$(settings-gear) Configure Custom Google OAuth Client ID',
          description: 'Set workspaceGc.googleOAuthClientId in VS Code Settings',
          id: 'oauth-id',
        },
      ],
      { title: 'Sign in with Google' },
    );
    if (!pick) return;
    if (pick.id === 'agy') {
      await vscode.commands.executeCommand('workspaceGc.setupAntigravityCli');
    } else if (pick.id === 'aistudio') {
      await vscode.env.openExternal(vscode.Uri.parse('https://aistudio.google.com/app/api-keys'));
      await promptAndStoreApiKey(context, 'gemini');
    } else if (pick.id === 'oauth-id') {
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
  let avatarDataUrl = '';
  let avatarUrl = res.picture || '';
  if (avatarUrl) {
    // Request a compact 96px thumbnail from Google lh3 when possible
    if (/lh\d\.googleusercontent\.com/i.test(avatarUrl) && !/=s\d+/.test(avatarUrl)) {
      avatarUrl = `${avatarUrl}=s96-c`;
    }
    avatarDataUrl = (await fetchImageAsDataUrl(avatarUrl)) || '';
  }
  store.updateLocalProfile({
    name: res.name,
    email: res.email,
    authProvider: 'google',
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(avatarDataUrl ? { avatarDataUrl } : {}),
  });
  if (avatarDataUrl || avatarUrl) {
    await federation.syncMyAvatarToAllRooms({ avatarUrl, avatarDataUrl });
  }
  vscode.window.showInformationMessage(`Signed in with Google as ${res.email}${avatarDataUrl ? ' (profile photo synced!)' : ''}!`);
}

export function deactivate(): void {}
