import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { discoverAgyCliModels, findAgyBinary, runAgyCliTurn } from './agyBridge';
import {
  discoverAllSystemLocalModels,
  ensureLocalAiServerRunning,
  isUsableChatModelName,
} from './localAiRuntime';
import type {
  AiModelDescriptor,
  ChatAttachment,
  ChatMessage,
  ProviderSecrets,
  RoomChannelMemory,
  RoomStatus,
  ToolEventRecord,
} from './types';

export interface AiRuntimeConfig {
  ollamaUrl: string;
  lmStudioUrl: string;
  localAiUrl?: string;
  localModelsDir?: string;
  customOpenAiUrl: string;
  customOpenAiModel: string;
  googleCloudProject: string;
  googleOAuthClientId: string;
}

export interface VsCodeLmBridge {
  listModels: () => Promise<AiModelDescriptor[]>;
  runModel: (modelId: string, prompt: string) => Promise<string>;
}

export const ROOM_TOOL_SPECS = [
  {
    name: 'list_files',
    description: 'List files inside this Group Chat’s bound project folder.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path (default ".")' },
      },
    },
  },
  {
    name: 'read_file',
    description: 'Read a file from the bound project folder before answering or editing.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        start_line: { type: 'integer', description: 'Optional 1-based start line' },
        end_line: { type: 'integer', description: 'Optional 1-based end line' },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_code',
    description: 'Search text across files in the bound project folder.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search substring' },
      },
      required: ['query'],
    },
  },
  {
    name: 'write_file',
    description:
      'Create or update a file in the shared bound project folder (auto-synced to all teammates). Omit target_users unless the user explicitly asks to execute on a specific teammate’s PC.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        content: { type: 'string', description: 'Complete file contents' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'ONLY use if the user explicitly names a specific teammate PC (e.g. ["@Name"]). Omit for normal shared project writes.',
        },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'patch_file',
    description:
      'Surgical search-and-replace inside an existing file in the bound project folder. Always read_file first so old_text matches verbatim.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        old_text: { type: 'string', description: 'Exact existing text to replace' },
        new_text: { type: 'string', description: 'Replacement text' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file or directory inside the bound project folder (requires target approval).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file or directory path to delete' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'create_directory',
    description: 'Create a directory (and parents) inside the bound project folder (requires target approval).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative directory path to create' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['path'],
    },
  },
  {
    name: 'move_file',
    description: 'Move or rename a file or directory inside the bound project folder (requires target approval).',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Relative source path' },
        to: { type: 'string', description: 'Relative destination path' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['from', 'to'],
    },
  },
  {
    name: 'run_command',
    description: 'Run a shell command in the bound project folder (requires target approval).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command string' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['command'],
    },
  },
  {
    name: 'git_status',
    description: 'Inspect git branch and modified files in the bound project folder.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'git_diff',
    description: 'Inspect uncommitted git diff in the bound project folder.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'peer_list_files',
    description: 'List files inside an online teammate’s shared PC folder (specify peer_name, e.g. "sahaa").',
    parameters: {
      type: 'object',
      properties: {
        peer_name: { type: 'string', description: 'Teammate display name or userId sharing a folder' },
      },
      required: ['peer_name'],
    },
  },
  {
    name: 'peer_read_file',
    description: 'Read a file directly from an online teammate’s shared PC folder.',
    parameters: {
      type: 'object',
      properties: {
        peer_name: { type: 'string', description: 'Teammate display name or userId' },
        path: { type: 'string', description: 'Relative file path inside their shared folder' },
      },
      required: ['peer_name', 'path'],
    },
  },
  {
    name: 'peer_write_file',
    description: 'Write or create a file directly inside an online teammate’s writable shared PC folder.',
    parameters: {
      type: 'object',
      properties: {
        peer_name: { type: 'string', description: 'Teammate display name or userId' },
        path: { type: 'string', description: 'Relative file path inside their shared folder' },
        content: { type: 'string', description: 'Complete file contents' },
      },
      required: ['peer_name', 'path', 'content'],
    },
  },
];

export function findCliBinary(name: string): string | null {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', name),
    path.join(os.homedir(), '.gemini', 'antigravity', 'bin', name),
    path.join(os.homedir(), '.npm-global', 'bin', name),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .trim()
      .split(/\r?\n/)[0];
    return out || null;
  } catch {
    return null;
  }
}

let cachedGcloudToken: { ts: number; token: string } | null = null;

export function tryReadGcloudAccessToken(force = false): string {
  if (!force && cachedGcloudToken && Date.now() - cachedGcloudToken.ts < 300_000) {
    return cachedGcloudToken.token;
  }
  try {
    const gcloud = findCliBinary('gcloud');
    if (!gcloud) {
      cachedGcloudToken = { ts: Date.now(), token: '' };
      return '';
    }
    const token = execFileSync(gcloud, ['auth', 'application-default', 'print-access-token'], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    cachedGcloudToken = { ts: Date.now(), token };
    return token;
  } catch {
    cachedGcloudToken = { ts: Date.now(), token: '' };
    return '';
  }
}

/**
 * Browser OAuth 2.0 PKCE Loopback Sign-In for Google Accounts
 */
export async function runGooglePkceSignIn(
  clientId: string,
  openExternalUrl: (url: string) => Promise<void>,
): Promise<{ accessToken: string; refreshToken: string; email: string; name: string; picture: string }> {
  if (!clientId.trim()) {
    throw new Error(
      'Set "workspaceGc.googleOAuthClientId" in VS Code Settings first, or click "Get Free Gemini Key (Google Account)" for 1-click Google AI Studio setup.',
    );
  }

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');

  return new Promise((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname !== '/oauth2callback') {
          res.writeHead(404);
          res.end();
          return;
        }
        if (u.searchParams.get('state') !== state) {
          throw new Error('OAuth state mismatch.');
        }
        const code = u.searchParams.get('code');
        if (!code) {
          throw new Error(u.searchParams.get('error') || 'Google sign-in cancelled.');
        }

        const addr = server.address();
        const port = typeof addr === 'object' && addr ? addr.port : 0;
        const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;

        const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId.trim(),
            code,
            code_verifier: verifier,
            grant_type: 'authorization_code',
            redirect_uri: redirectUri,
          }),
        });
        if (!tokenResp.ok) {
          throw new Error(`Token exchange failed (${tokenResp.status}): ${await tokenResp.text()}`);
        }
        const tokens = (await tokenResp.json()) as {
          access_token: string;
          refresh_token?: string;
        };

        const profileResp = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
          headers: { Authorization: `Bearer ${tokens.access_token}` },
        });
        const profile = profileResp.ok
          ? ((await profileResp.json()) as { email?: string; name?: string; picture?: string })
          : {};

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          '<html><body style="background:#18181c;color:#e6e6ec;font-family:sans-serif;padding:40px;text-align:center;"><h2>Signed in to Workspace Group Chat</h2><p>You can close this tab and return to VS Code.</p></body></html>',
        );
        server.close();
        resolve({
          accessToken: tokens.access_token,
          refreshToken: tokens.refresh_token || '',
          email: profile.email || '',
          name: profile.name || profile.email?.split('@')[0] || 'Google User',
          picture: typeof profile.picture === 'string' ? profile.picture : '',
        });
      } catch (err) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Google Sign-In failed. Return to VS Code.');
        server.close();
        reject(err);
      }
    });

    server.listen(0, '127.0.0.1', async () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      const redirectUri = `http://127.0.0.1:${port}/oauth2callback`;
      const scopes = [
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/cloud-platform',
      ].join(' ');

      const authUrl =
        `https://accounts.google.com/o/oauth2/v2/auth?` +
        new URLSearchParams({
          client_id: clientId.trim(),
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: scopes,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          access_type: 'offline',
          prompt: 'consent',
          state,
        }).toString();

      setTimeout(() => {
        try {
          server.close();
        } catch {
          // ignore
        }
        reject(new Error('Google Sign-In timed out after 3 minutes.'));
      }, 180_000);

      await openExternalUrl(authUrl);
    });
  });
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 1100): Promise<T | null> {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    const res = await fetch(url, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

let cachedLiveGeminiModels: { keyHash: string; ts: number; models: string[] } | null = null;
let cachedDiscoveredModels: { fp: string; ts: number; models: AiModelDescriptor[] } | null = null;

export function clearModelDiscoveryCache(): void {
  cachedDiscoveredModels = null;
  cachedLiveGeminiModels = null;
  cachedGcloudToken = null;
}

async function fetchLiveGeminiModels(secrets: ProviderSecrets): Promise<string[]> {
  const apiKey = secrets.geminiApiKey;
  const oauthToken = secrets.googleAccessToken || (!apiKey ? tryReadGcloudAccessToken() : '');
  if (!apiKey && !oauthToken) return [];

  const keyHash = crypto
    .createHash('sha256')
    .update(apiKey || oauthToken)
    .digest('hex')
    .slice(0, 12);
  if (
    cachedLiveGeminiModels &&
    cachedLiveGeminiModels.keyHash === keyHash &&
    Date.now() - cachedLiveGeminiModels.ts < 300_000
  ) {
    return cachedLiveGeminiModels.models;
  }

  try {
    const url = apiKey
      ? `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey)}&pageSize=100`
      : 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100';
    const headers: Record<string, string> = {};
    if (!apiKey && oauthToken) headers.Authorization = `Bearer ${oauthToken}`;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    const resp = await fetch(url, { headers, signal: ctrl.signal });
    clearTimeout(timer);
    if (!resp.ok) return [];
    const data = (await resp.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const ids = (data.models || [])
      .filter(
        (m) =>
          m.name &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent'),
      )
      .map((m) => String(m.name).replace(/^models\//, ''))
      .filter((id) => /^gemini-/i.test(id) && !/(embedding|aqa|tts|image|veo|live)/i.test(id));

    // Sort newest STABLE Flash models FIRST (avoiding 0-RPM preview/exp Pro defaults that hit 429)
    const score = (id: string) => {
      let s = 0;
      const isPreview = /(preview|exp)/i.test(id);
      if (/gemini-3\.8/i.test(id)) s += 340;
      else if (/gemini-3\.6/i.test(id)) s += 320;
      else if (/gemini-3/i.test(id)) s += 290;
      else if (/gemini-2\.5/i.test(id)) s += 260;
      else if (/gemini-2\.0/i.test(id)) s += 150;
      if (/flash/i.test(id) && !/lite/i.test(id)) s += 80;
      else if (/flash-lite/i.test(id)) s += 55;
      else if (/pro/i.test(id)) s += 30;
      if (isPreview) s -= 90;
      return s;
    };
    ids.sort((a, b) => score(b) - score(a));
    cachedLiveGeminiModels = { keyHash, ts: Date.now(), models: ids };
    return ids;
  } catch {
    return [];
  }
}

export async function discoverModels(
  secrets: ProviderSecrets,
  cfg: AiRuntimeConfig,
  vsCodeLm?: VsCodeLmBridge,
  forceRefresh = false,
): Promise<AiModelDescriptor[]> {
  const fp = crypto
    .createHash('sha1')
    .update(
      JSON.stringify({
        g: Boolean(secrets.geminiApiKey),
        go: Boolean(secrets.googleAccessToken),
        c: Boolean(secrets.chatgptApiKey),
        cl: Boolean(secrets.claudeApiKey),
        d: Boolean(secrets.deepseekApiKey),
        la: cfg.localAiUrl,
        lmDir: cfg.localModelsDir,
        ol: cfg.ollamaUrl,
        lm: cfg.lmStudioUrl,
        cu: cfg.customOpenAiUrl,
        cm: cfg.customOpenAiModel,
      }),
    )
    .digest('hex');

  if (!forceRefresh && cachedDiscoveredModels && cachedDiscoveredModels.fp === fp && Date.now() - cachedDiscoveredModels.ts < 45_000) {
    return cachedDiscoveredModels.models;
  }

  const gcloudToken = !secrets.geminiApiKey && !secrets.googleAccessToken ? tryReadGcloudAccessToken(forceRefresh) : '';
  const hasGoogleAuth = Boolean(secrets.geminiApiKey || secrets.googleAccessToken || gcloudToken);
  const googleAuthMode = secrets.geminiApiKey
    ? 'Google AI Studio Key'
    : secrets.googleAccessToken
      ? `Google Sign-In (${secrets.googleUserEmail || 'OAuth'})`
      : gcloudToken
        ? 'Google Cloud ADC'
        : '';

  const localOpenAiCandidates = Array.from(
    new Set(
      [
        (cfg.localAiUrl || 'http://127.0.0.1:8080/v1').replace(/\/$/, ''),
        (cfg.lmStudioUrl || 'http://127.0.0.1:1234/v1').replace(/\/$/, ''),
        'http://127.0.0.1:1337/v1', // Jan AI
        'http://127.0.0.1:5001/v1', // KoboldCPP
        'http://127.0.0.1:8000/v1', // vLLM / llama-cpp-python
        'http://127.0.0.1:4891/v1', // GPT4All API Server
      ].filter(Boolean),
    ),
  );
  const ollamaBase = (cfg.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');

  const [agyCliModels, liveGemini, localOpenAiResults, ollamaTags, vscModels] = await Promise.all([
    discoverAgyCliModels(forceRefresh),
    hasGoogleAuth ? fetchLiveGeminiModels(secrets) : Promise.resolve([]),
    Promise.all(
      localOpenAiCandidates.map(async (base) => ({
        base,
        res: await fetchJsonWithTimeout<{ data?: Array<{ id: string }> }>(`${base}/models`, 400),
      })),
    ),
    fetchJsonWithTimeout<{ models?: Array<{ name: string }> }>(`${ollamaBase}/api/tags`, 400),
    vsCodeLm ? vsCodeLm.listModels().catch(() => [] as AiModelDescriptor[]) : Promise.resolve([] as AiModelDescriptor[]),
  ]);

  const bestFlash =
    liveGemini.find((m) => /flash/i.test(m) && !/lite/i.test(m) && !/preview|exp/i.test(m)) ||
    liveGemini.find((m) => /flash/i.test(m) && !/lite/i.test(m)) ||
    liveGemini[0] ||
    'gemini-3.8-flash';
  const bestPro =
    liveGemini.find((m) => /pro/i.test(m) && !/preview|exp/i.test(m)) ||
    liveGemini.find((m) => /pro/i.test(m)) ||
    liveGemini.find((m) => m !== bestFlash) ||
    bestFlash;

  const agyBin = findAgyBinary();
  const agyAuthed = agyCliModels.some((m) => m.ready);

  const localPriorityList: AiModelDescriptor[] = [];

  // PRIORITY #1: Auto-detected Local AI Servers (llama-server :8080, LM Studio :1234, Jan :1337, Kobold :5001, vLLM :8000, GPT4All :4891, Ollama :11434)
  const seenLocalMentions = new Set<string>();
  const serverLabelFor = (base: string) =>
    base.includes(':8080')
      ? 'Local GPU'
      : base.includes(':1234')
        ? 'LM Studio'
        : base.includes(':1337')
          ? 'Jan AI'
          : base.includes(':5001')
            ? 'KoboldCPP'
            : base.includes(':4891')
              ? 'GPT4All'
              : 'Local LM';

  for (const { base, res } of localOpenAiResults) {
    if (res?.data?.length) {
      for (const m of res.data.slice(0, 6)) {
        const rawShort = m.id.split('/').pop() || 'local-coder';
        if (!isUsableChatModelName(rawShort)) continue;
        const cleanSlug = rawShort.replace(/\.gguf$/i, '').replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
        const isPrimary = base.includes(':8080') || /coder|local-coder/i.test(cleanSlug);
        const mention = isPrimary && !seenLocalMentions.has('@local-coder') ? '@local-coder' : `@${cleanSlug}`;
        if (seenLocalMentions.has(mention)) continue;
        seenLocalMentions.add(mention);
        localPriorityList.push({
          id: `local-openai:${base}|${m.id}`,
          provider: 'local-openai',
          model: `${base}|${m.id}`,
          label: `${serverLabelFor(base)} · ${rawShort.replace(/\.gguf$/i, '')}`,
          mention,
          ready: true,
          note: `Auto-detected Local AI · Full Perms · Shared with Teammates (${base})`,
        });
      }
    }
  }

  if (ollamaTags?.models) {
    for (const m of ollamaTags.models) {
      if (!isUsableChatModelName(m.name)) continue;
      const slug = m.name.split(':')[0].replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
      const mention = `@${slug}`;
      if (seenLocalMentions.has(mention)) continue;
      seenLocalMentions.add(mention);
      localPriorityList.push({
        id: `ollama:${m.name}`,
        provider: 'ollama',
        model: m.name,
        label: `Local Ollama · ${m.name}`,
        mention,
        ready: true,
        note: `Auto-detected Ollama · Shared with Teammates (${ollamaBase})`,
      });
    }
  }

  // Also surface usable on-disk GGUF / Ollama models detected anywhere on the user's PC (auto-launched on demand!)
  const extraDirs = cfg.localModelsDir ? [cfg.localModelsDir] : [];
  const onDiskModels = discoverAllSystemLocalModels(extraDirs, forceRefresh);
  const localBase8080 = (cfg.localAiUrl || 'http://127.0.0.1:8080/v1').replace(/\/$/, '');
  const port8080Live = localOpenAiResults.some((r) => r.base === localBase8080 && r.res?.data?.length);
  for (const dm of onDiskModels.slice(0, 6)) {
    if (!dm.usable) continue;
    if (dm.runtime === 'ollama') {
      const slug = dm.name.split(':')[0].replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
      const mention = `@${slug}`;
      if (seenLocalMentions.has(mention)) continue;
      seenLocalMentions.add(mention);
      localPriorityList.push({
        id: `ollama:${dm.name}`,
        provider: 'ollama',
        model: dm.name,
        label: `Local Ollama · ${dm.name}`,
        mention,
        ready: true,
        note: `Auto-detected Ollama model (${dm.sizeLabel || 'on disk'}) — auto-starts Ollama on demand`,
      });
    } else if (dm.runtime === 'gguf' && !port8080Live) {
      const slug = dm.name.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase().slice(0, 28);
      const mention = !seenLocalMentions.has('@local-coder') ? '@local-coder' : `@${slug}`;
      if (seenLocalMentions.has(mention)) continue;
      seenLocalMentions.add(mention);
      localPriorityList.push({
        id: `local-openai:${localBase8080}|${dm.path}`,
        provider: 'local-openai',
        model: `${localBase8080}|${dm.path}`,
        label: `Local GPU · ${dm.name}`,
        mention,
        ready: true,
        note: `Auto-detected ${dm.source} GGUF (${dm.sizeLabel}) — auto-launches llama-server on first use`,
      });
    }
  }

  if (cfg.customOpenAiUrl && cfg.customOpenAiModel) {
    const base = cfg.customOpenAiUrl.replace(/\/$/, '');
    localPriorityList.push({
      id: `local-openai:${base}|${cfg.customOpenAiModel}`,
      provider: 'local-openai',
      model: `${base}|${cfg.customOpenAiModel}`,
      label: `Local · ${cfg.customOpenAiModel}`,
      mention: '@local',
      ready: true,
      note: `Priority Local/Custom Server (${base})`,
    });
  }

  const list: AiModelDescriptor[] = [
    // PRIORITY #1: Host Local Coding AI (always highest authority ahead of shared free Gemini!)
    ...localPriorityList,
    // PRIORITY #2: Official Google Antigravity CLI models (Neon, Carbon, Helium, Hydrogen, Orchestrator)
    ...agyCliModels,
    // PRIORITY #3: Cloud Gemini API models (kept as optional fallback/companion)
    {
      id: `orchestrator:${bestFlash}`,
      provider: 'orchestrator',
      model: `${bestFlash}|${bestPro}`,
      label: `Flash Orchestrator (${bestFlash})`,
      mention: '@orchestrator',
      ready: hasGoogleAuth,
      note: hasGoogleAuth
        ? `Cloud streaming + 429 auto-fallback (${bestFlash} → ${bestPro})`
        : 'Connect your own Google Account or Gemini Key',
    },
    {
      id: `gemini:${bestFlash}`,
      provider: secrets.geminiApiKey ? 'gemini' : 'google-oauth',
      model: bestFlash,
      label: `Gemini Flash (${bestFlash})`,
      mention: '@gemini',
      ready: hasGoogleAuth,
      note: hasGoogleAuth ? `Cloud · ${googleAuthMode}` : 'Connect Google Account or Gemini Key',
    },
    ...(bestPro !== bestFlash
      ? [
          {
            id: `gemini:${bestPro}`,
            provider: (secrets.geminiApiKey ? 'gemini' : 'google-oauth') as 'gemini' | 'google-oauth',
            model: bestPro,
            label: `Gemini Pro (${bestPro})`,
            mention: '@gemini-pro',
            ready: hasGoogleAuth,
            note: hasGoogleAuth ? `Cloud · ${googleAuthMode}` : 'Connect Google Account or Gemini Key',
          },
        ]
      : []),
    {
      id: 'antigravity:agent',
      provider: 'antigravity',
      model: agyAuthed ? 'gemini-4-neon-high' : bestFlash,
      label: 'Google Antigravity',
      mention: '@antigravity',
      ready: Boolean(agyAuthed || hasGoogleAuth),
      note: agyAuthed && agyBin
        ? `Ready · Antigravity CLI (${agyBin})`
        : hasGoogleAuth
          ? `Ready · Streaming Flash (${bestFlash}) + 429 fallback`
          : 'Install/Sign in Antigravity CLI or add Gemini Key',
    },
  ];

  // Add up to 4 additional live Gemini models discovered on the user's account
  for (const extraId of liveGemini) {
    if (extraId === bestFlash || extraId === bestPro) continue;
    if (list.length >= 16) break;
    const slug = extraId.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    list.push({
      id: `gemini:${extraId}`,
      provider: secrets.geminiApiKey ? 'gemini' : 'google-oauth',
      model: extraId,
      label: `Gemini · ${extraId}`,
      mention: `@${slug}`,
      ready: true,
      note: `Cloud · ${googleAuthMode}`,
    });
  }

  // VS Code Built-in Language Models (`vscode.lm`)
  if (vscModels.length > 0) {
    list.push(...vscModels);
  }

  // 5. Optional Cloud API keys if user configured them
  if (secrets.chatgptApiKey) {
    list.push({
      id: 'chatgpt:gpt-4o',
      provider: 'chatgpt',
      model: 'gpt-4o',
      label: 'ChatGPT (GPT-4o)',
      mention: '@chatgpt',
      ready: true,
      note: 'Ready · OpenAI Key',
    });
  }
  if (secrets.claudeApiKey) {
    list.push({
      id: 'claude:claude-3-7-sonnet-latest',
      provider: 'claude',
      model: 'claude-3-7-sonnet-latest',
      label: 'Claude 3.7 Sonnet',
      mention: '@claude',
      ready: true,
      note: 'Ready · Anthropic Key',
    });
  }
  if (secrets.deepseekApiKey) {
    list.push({
      id: 'deepseek:deepseek-chat',
      provider: 'deepseek',
      model: 'deepseek-chat',
      label: 'DeepSeek V3',
      mention: '@deepseek',
      ready: true,
      note: 'Ready · DeepSeek Key',
    });
  }

  cachedDiscoveredModels = { fp, ts: Date.now(), models: list };
  return list;
}

function summarizeCompletedActions(messages: ChatMessage[]): string[] {
  const done: string[] = [];
  for (const m of messages) {
    if (m.senderType === 'ai' && Array.isArray(m.toolEvents)) {
      for (const ev of m.toolEvents) {
        if (ev.ok && (ev.tool === 'write_file' || ev.tool === 'run_command')) {
          done.push(`- ${m.senderName} already completed ${ev.tool}: ${ev.preview || 'ok'}`);
        }
      }
    }
  }
  return done.slice(-15);
}

const DEFAULT_ALLOWED_TOOL_NAMES = new Set(ROOM_TOOL_SPECS.map((t) => t.name));

/**
 * Turns verbose API JSON error payloads into a clean 1-line human-readable error string.
 */
export function formatApiError(provider: string, status: number, rawBody: string): string {
  const trimmed = String(rawBody || '').trim();
  let msg = '';
  let statusCode = '';
  try {
    const parsed = JSON.parse(trimmed) as {
      error?: { message?: string; status?: string; code?: number };
      message?: string;
      detail?: string;
    };
    if (parsed.error && typeof parsed.error === 'object') {
      msg = String(parsed.error.message || '').trim();
      statusCode = String(parsed.error.status || '').trim();
    } else if (typeof parsed.message === 'string') {
      msg = parsed.message.trim();
    } else if (typeof parsed.detail === 'string') {
      msg = parsed.detail.trim();
    }
  } catch {
    msg = trimmed.replace(/\s+/g, ' ').slice(0, 220);
  }
  const cleanMsg = (msg || 'Unexpected error').replace(/\s+/g, ' ').slice(0, 220);
  const tag = statusCode ? ` ${statusCode}` : '';
  return `${provider} error (${status}${tag}): ${cleanMsg}`;
}

export interface EmbeddedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

function coerceToolCallObject(
  raw: unknown,
  allowedNames: Set<string>,
  idx: number,
): EmbeddedToolCall | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const fnObj = obj.function && typeof obj.function === 'object' ? (obj.function as Record<string, unknown>) : obj;
  const name = typeof fnObj.name === 'string' ? fnObj.name.trim() : '';
  if (!name || !allowedNames.has(name)) return null;
  const rawArgs = fnObj.arguments ?? fnObj.args ?? fnObj.parameters ?? {};
  let args: Record<string, unknown> = {};
  if (typeof rawArgs === 'string') {
    try {
      const parsed = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    args = rawArgs as Record<string, unknown>;
  }
  return {
    id: `emb_${Date.now()}_${idx}`,
    name,
    arguments: args,
  };
}

function parseJsonToolCandidate(
  jsonText: string,
  allowedNames: Set<string>,
  startIdx: number,
): EmbeddedToolCall[] {
  const clean = jsonText.trim();
  if (!clean) return [];
  try {
    const parsed = JSON.parse(clean);
    if (Array.isArray(parsed)) {
      const out: EmbeddedToolCall[] = [];
      for (const item of parsed) {
        const coerced = coerceToolCallObject(item, allowedNames, startIdx + out.length);
        if (coerced) out.push(coerced);
      }
      return out;
    }
    const single = coerceToolCallObject(parsed, allowedNames, startIdx);
    return single ? [single] : [];
  } catch {
    return [];
  }
}

/**
 * Recovers tool calls emitted as plain text by local GGUF models (e.g. Qwen2.5-Coder)
 * inside `<tool_call>...</tool_call>`, fenced ```` ```json ... ``` ```` blocks, or bare JSON objects.
 */
export function extractEmbeddedToolCalls(
  text: string,
  allowedNames: Set<string> = DEFAULT_ALLOWED_TOOL_NAMES,
): { calls: EmbeddedToolCall[]; cleanedText: string } {
  const calls: EmbeddedToolCall[] = [];
  let cleaned = String(text || '');

  // 1. <tool_call>...</tool_call> blocks
  cleaned = cleaned.replace(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi, (full, inner: string) => {
    const found = parseJsonToolCandidate(inner, allowedNames, calls.length);
    if (found.length > 0) {
      calls.push(...found);
      return '';
    }
    return full;
  });

  // 2. Fenced ```json ... ``` or ``` ... ``` blocks containing valid tool JSON
  if (calls.length === 0) {
    cleaned = cleaned.replace(/```(?:json)?\s*\n([\s\S]*?)\n?```/gi, (full, inner: string) => {
      const found = parseJsonToolCandidate(inner, allowedNames, calls.length);
      if (found.length > 0) {
        calls.push(...found);
        return '';
      }
      return full;
    });
  }

  // 3. Balanced bare JSON objects containing `"name": "<allowedTool>"`
  if (calls.length === 0) {
    const ranges: Array<[number, number]> = [];
    let i = 0;
    while (i < cleaned.length) {
      const open = cleaned.indexOf('{', i);
      if (open < 0) break;
      let depth = 0;
      let inStr = false;
      let esc = false;
      let end = -1;
      for (let j = open; j < cleaned.length; j += 1) {
        const ch = cleaned[j];
        if (esc) { esc = false; continue; }
        if (inStr) {
          if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
          continue;
        }
        if (ch === '"') inStr = true;
        else if (ch === '{') depth += 1;
        else if (ch === '}') {
          depth -= 1;
          if (depth === 0) { end = j; break; }
        }
      }
      if (end < 0) break;
      const slice = cleaned.slice(open, end + 1);
      if (/"name"\s*:/.test(slice)) {
        const found = parseJsonToolCandidate(slice, allowedNames, calls.length);
        if (found.length > 0) {
          calls.push(...found);
          ranges.push([open, end + 1]);
        }
      }
      i = end + 1;
    }
    if (ranges.length > 0) {
      for (let r = ranges.length - 1; r >= 0; r -= 1) {
        const [s, e] = ranges[r];
        cleaned = `${cleaned.slice(0, s)}${cleaned.slice(e)}`;
      }
    }
  }

  // 4. Pseudo-CLI tool invocations (e.g. `write_file path="example.txt" content="..."`) sometimes emitted by 7B models
  if (calls.length === 0) {
    const cliRe = /^(?:```(?:bash|sh|shell|text|code)?\s*\n)?\s*(write_file|delete_file|create_directory|read_file|list_files)\s+((?:[a-z_]+\s*=\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s`]+)\s*)+)(?:\n?```)?$/gim;
    cleaned = cleaned.replace(cliRe, (full, rawName: string, rawKvs: string) => {
      const name = String(rawName || '').trim();
      if (!allowedNames.has(name)) return full;
      const args: Record<string, unknown> = {};
      const kvRe = /([a-z_]+)\s*=\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^\s`]+))/gi;
      let kv: RegExpExecArray | null;
      while ((kv = kvRe.exec(rawKvs)) !== null) {
        const k = kv[1];
        const v = kv[2] !== undefined
          ? kv[2].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
          : kv[3] !== undefined
            ? kv[3].replace(/\\n/g, '\n').replace(/\\'/g, "'").replace(/\\\\/g, '\\')
            : kv[4];
        args[k] = v;
      }
      if (Object.keys(args).length === 0) return full;
      calls.push({ id: `cli_${Date.now()}_${calls.length}`, name, arguments: args });
      return '';
    });
  }

  return { calls, cleanedText: cleaned.trim() };
}

function buildMemorySection(memory?: RoomChannelMemory): string {
  if (!memory) return '';
  const parts: string[] = [];
  if (memory.summary && memory.summary.trim()) {
    parts.push(`## Earlier Conversation Memory\n${memory.summary.trim()}`);
  }
  if (Array.isArray(memory.fileFacts) && memory.fileFacts.length > 0) {
    const facts = memory.fileFacts
      .slice(-20)
      .map((f) => `- \`${f.path}\` (${f.action} by ${f.by})`)
      .join('\n');
    parts.push(`## Verified Project Files Touched In This Chat\n${facts}`);
  }
  return parts.join('\n\n');
}

export interface CrossGroupRoomSnapshot {
  key: string;
  name: string;
  kind: 'hosted' | 'remote';
  projectTag?: string;
  folderPath?: string;
  branchName?: string;
  notes?: string;
  members?: string[];
  channels?: string[];
  aiModels?: string[];
  messages: ChatMessage[];
}

/**
 * Builds a complete, structured cross-Group-Chat digest for Solo AI so there is
 * zero knowledge gap across #general, all sub-groups, and every Group Chat the user belongs to.
 */
export function buildCrossGroupSoloContext(params: {
  activeRoomKey: string;
  rooms: CrossGroupRoomSnapshot[];
  maxChars?: number;
}): string {
  const maxChars = params.maxChars ?? 14_000;
  if (!params.rooms.length) return '';

  // Active room first (deepest detail), then all other Group Chats
  const ordered = [...params.rooms].sort((a, b) => {
    if (a.key === params.activeRoomKey) return -1;
    if (b.key === params.activeRoomKey) return 1;
    return 0;
  });

  const sections: string[] = [
    `## Complete Workspace Context Across All ${ordered.length} Group Chat${ordered.length === 1 ? '' : 's'} (Zero Knowledge Gap)`,
    'You are assisting the user privately in Solo AI. Below is live context from EVERY Group Chat and channel (#general + all sub-groups) the user belongs to. Reference any room, sub-group, decision, file, or teammate accurately.',
  ];
  let usedChars = sections.join('\n\n').length;

  for (const room of ordered) {
    const isActive = room.key === params.activeRoomKey;
    const msgLimit = isActive ? 36 : 18;
    const perMsgMax = isActive ? 420 : 280;

    const lines: string[] = [];
    const headerMeta = [
      room.kind === 'hosted' ? 'Hosted' : 'Joined',
      room.projectTag ? `Project: ${room.projectTag}` : '',
      room.folderPath ? `Folder: ${room.folderPath}` : '',
      room.branchName ? `Branch: ${room.branchName}` : '',
    ]
      .filter(Boolean)
      .join(' | ');
    lines.push(`### ${isActive ? '[ACTIVE GC] ' : ''}#${room.name} (${headerMeta})`);

    if (room.members && room.members.length) {
      lines.push(`Members: ${room.members.join(', ')}`);
    }
    if (room.channels && room.channels.length) {
      lines.push(`Channels: ${room.channels.map((c) => `#${c}`).join(', ')}`);
    }
    if (room.aiModels && room.aiModels.length) {
      lines.push(`AI Models: ${room.aiModels.join(', ')}`);
    }
    if (room.notes && room.notes.trim()) {
      lines.push(`Shared Notes: ${room.notes.trim().slice(0, 600)}`);
    }

    const nonSystem = (room.messages || []).filter((m) => m.senderType !== 'system');
    const pinned = nonSystem.filter((m) => m.pinned).slice(-5);
    if (pinned.length) {
      lines.push('Pinned Messages:');
      for (const p of pinned) {
        const ch = p.channelId || 'general';
        const snippet = String(p.content || '').replace(/\s+/g, ' ').trim().slice(0, 220);
        lines.push(`- [#${ch} | ${p.senderName}]: ${snippet}`);
      }
    }

    const recent = nonSystem.slice(-msgLimit);
    if (recent.length) {
      lines.push('Recent Conversation Across All Channels:');
      for (const m of recent) {
        const ch = m.channelId || 'general';
        const body = String(m.content || '').replace(/\s+/g, ' ').trim();
        const clipped = body.length > perMsgMax ? `${body.slice(0, perMsgMax)}...` : body;
        const tools =
          Array.isArray(m.toolEvents) && m.toolEvents.length
            ? ` [tools: ${m.toolEvents.map((t) => `${t.tool}${t.ok ? '' : '(failed)'}`).join(', ')}]`
            : '';
        lines.push(`- [#${ch} | ${m.senderName}${tools}]: ${clipped || '(attachment)'}`);
      }
    } else {
      lines.push('(No messages yet in this Group Chat.)');
    }

    const block = lines.join('\n');
    if (usedChars + block.length + 2 > maxChars) {
      const remaining = maxChars - usedChars - 40;
      if (remaining > 180) {
        sections.push(`${block.slice(0, remaining)}\n... [truncated to fit context budget]`);
      }
      break;
    }
    sections.push(block);
    usedChars += block.length + 2;
  }

  return sections.join('\n\n');
}

function listWorkspaceFilesCompact(folderPath: string, limit = 40): string[] {
  if (!folderPath) return [];
  const out: string[] = [];
  const skip = new Set(['.git', 'node_modules', 'dist', 'out', '.next', '__pycache__', '.venv', 'venv']);
  const walk = (dir: string, relPrefix: string, depth: number) => {
    if (out.length >= limit || depth > 2) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (out.length >= limit) break;
      if (skip.has(ent.name) || ent.name.startsWith('.env')) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        walk(path.join(dir, ent.name), rel, depth + 1);
      } else if (ent.isFile()) {
        out.push(rel);
      }
    }
  };
  walk(folderPath, '', 0);
  return out;
}

function buildSystemPrompt(
  roomName: string,
  folderPath: string,
  branchName: string,
  notes: string,
  modelLabel: string,
  messages: ChatMessage[],
  catchUpMode: boolean,
  channelMemory?: RoomChannelMemory,
): string {
  const folderFiles = folderPath ? listWorkspaceFilesCompact(folderPath, 40) : [];
  const filesSection = folderPath
    ? `\n## Actual Files Currently In Project Folder\n${folderFiles.length ? folderFiles.map((f) => `- ${f}`).join('\n') : '(folder is currently empty)'}`
    : '';
  const folderCtx = folderPath
    ? `Bound project folder for this Group Chat ONLY: \`${folderPath}\` (branch \`${branchName}\`). All edits you make in this folder are automatically synced to every teammate in the Group Chat. You CANNOT and MUST NOT touch files outside this folder.${filesSection}`
    : 'This Group Chat has no bound local folder (discussion & code-snippet mode).';

  const completed = summarizeCompletedActions(messages);
  const completedSection = completed.length
    ? `\n## Already Completed Actions (NEVER REPEAT)\n${completed.join('\n')}`
    : '';
  const memorySection = buildMemorySection(channelMemory);

  const mode = catchUpMode
    ? 'You were just added to this Group Chat. Review the conversation history; if there is an unfinished request, help with it, otherwise greet the team concisely.'
    : 'Respond ONLY to the `[LATEST MESSAGE DIRECTED TO YOU]`. Use earlier messages and conversation memory strictly as factual context and NEVER re-run already completed tasks.';

  return [
    `You are **${modelLabel}**, collaborating inside VS Code Group Chat "${roomName}".`,
    mode,
    'Rules:',
    '1. Never prefix your response with "[Model Name]:".',
    '2. Read real files via tools before making claims about the project — never guess or hallucinate file contents.',
    '3. When asked to create, edit, patch, read, list, search, move, delete files, or run commands in the project folder, ALWAYS invoke the matching tool (`write_file`, `patch_file`, `read_file`, `list_files`, `delete_file`, `create_directory`, `move_file`, `run_command`).',
    '4. NEVER claim you created, edited, saved, cleared, or deleted a file — and NEVER say "I will write/clear..." and stop — unless you ACTUALLY invoked a tool in this turn and received `ok: true`. Printing code in a markdown block does NOT save it to disk.',
    '5. Always use the exact filename and path requested by the user, and NEVER invent fake timestamps or dates. Omit `target_users` for normal shared project edits.',
    '6. Keep responses concise, technical, and clear.',
    folderCtx,
    notes ? `Shared Room Notes:\n${notes}` : '',
    memorySection,
    completedSection,
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildAgyGroundedPrompt(params: {
  roomName: string;
  folderPath: string;
  branchName: string;
  notes: string;
  modelLabel: string;
  messages: ChatMessage[];
  catchUpMode: boolean;
  triggerMessageId?: string;
  channelMemory?: RoomChannelMemory;
}): string {
  let relevant = params.messages.filter((m) => m.senderType !== 'system');
  if (params.triggerMessageId) {
    const idx = relevant.findIndex(
      (m) => m.id === params.triggerMessageId || (m.clientMsgId && m.clientMsgId === params.triggerMessageId),
    );
    if (idx >= 0) relevant = relevant.slice(0, idx + 1);
  }
  const recent = relevant.slice(-24);
  const transcript = recent
    .map((m, idx) => {
      const isLast = idx === recent.length - 1;
      const body = m.content.length > 2400 && idx < recent.length - 4
        ? `${m.content.slice(0, 2400)}\n... [truncated]`
        : m.content;
      const toolTag =
        m.senderType === 'ai' && Array.isArray(m.toolEvents) && m.toolEvents.length > 0
          ? ` [Verified tools: ${m.toolEvents.filter((t) => t.ok).map((t) => t.tool).join(', ')}]`
          : '';
      const marker = !params.catchUpMode && isLast && m.senderType === 'human' ? '[LATEST REQUEST] ' : '';
      return `${marker}${m.senderName}${toolTag}: ${body}`;
    })
    .join('\n');

  const latestHuman = [...recent].reverse().find((m) => m.senderType === 'human');
  const latestClean = (latestHuman?.content || '').replace(/@[a-zA-Z0-9._-]+/g, '').trim();
  const memorySection = buildMemorySection(params.channelMemory);
  const completed = summarizeCompletedActions(params.messages);

  return [
    `You are **${params.modelLabel}** inside VS Code Group Chat "${params.roomName}".`,
    params.folderPath
      ? `Bound project folder: \`${params.folderPath}\` (branch \`${params.branchName}\`). Any file edits you make here are automatically synced to every teammate in the Group Chat.`
      : 'No local project folder is bound (discussion mode).',
    'Strict grounding rules: Always read existing files before editing or describing them. Never hallucinate past messages, files, or edits. Only report file changes you actually executed on disk in this turn.',
    params.notes ? `## Shared Room Notes\n${params.notes}` : '',
    memorySection,
    completed.length ? `## Already Completed Actions\n${completed.join('\n')}` : '',
    transcript ? `## Recent Group Chat History\n${transcript}` : '',
    params.catchUpMode
      ? 'Review the group chat above and assist with any open task concisely.'
      : `Respond concisely to the [LATEST REQUEST]: ${latestClean || '(see latest message above)'}`,
  ]
    .filter(Boolean)
    .join('\n\n');
}

interface ConversationTurn {
  role: 'user' | 'assistant';
  text: string;
  attachments?: ChatAttachment[];
}

function buildTurns(
  messages: ChatMessage[],
  catchUpMode: boolean,
  triggerMessageId?: string,
): ConversationTurn[] {
  let relevant = messages.filter((m) => m.senderType !== 'system');
  if (triggerMessageId) {
    const trigIdx = relevant.findIndex(
      (m) => m.id === triggerMessageId || (m.clientMsgId && m.clientMsgId === triggerMessageId),
    );
    if (trigIdx >= 0) {
      relevant = relevant.slice(0, trigIdx + 1);
    }
  }
  // Keep recent context lean (max 28 messages) so local 7B models stay fast and never mimic stale filenames
  if (relevant.length > 28) {
    relevant = relevant.slice(-28);
  }
  const turns: ConversationTurn[] = relevant.map((m, idx) => {
    const isLast = idx === relevant.length - 1;
    const isOlder = idx < relevant.length - 6;
    const capText = (t: string) =>
      isOlder && t.length > 2400 ? `${t.slice(0, 2400)}\n... [truncated]` : t;
    if (m.senderType === 'ai') {
      const text = capText(m.content);
      const claimedFile = /\b(i have|i've|successfully|just|already)\s+(created|written|wrote|saved|updated|modified|deleted|removed|made|patched)\b/i.test(text);
      const hadTools = Array.isArray(m.toolEvents) && m.toolEvents.length > 0;
      return {
        role: 'assistant' as const,
        text: claimedFile && !hadTools ? `[Previous note: no tool ran] ${text}` : text,
      };
    }
    const prefix = !catchUpMode && isLast ? '[LATEST MESSAGE DIRECTED TO YOU] ' : '';
    return {
      role: 'user' as const,
      text: `${prefix}${m.senderName}: ${capText(m.content)}`,
      attachments: m.attachments,
    };
  });
  if (catchUpMode) {
    turns.push({
      role: 'user',
      text: 'System: Review the conversation above and assist with any open task, or say hello briefly.',
    });
  }
  return turns;
}

export type ToolInvoker = (
  toolName: string,
  toolArgs: Record<string, unknown>,
) => Promise<{ ok: boolean; output: string }>;

export interface AiRunResult {
  content: string;
  thoughts: string;
  conversationId?: string;
  toolEvents?: ToolEventRecord[];
  usage: {
    promptTokens: number;
    completionTokens: number;
    thinkingTokens?: number;
    totalTokens: number;
    model: string;
  };
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil((text || '').length / 4));
}

export async function runRoomAi(params: {
  model: AiModelDescriptor;
  roomName: string;
  folderPath: string;
  branchName: string;
  notes: string;
  messages: ChatMessage[];
  secrets: ProviderSecrets;
  cfg: AiRuntimeConfig;
  catchUpMode: boolean;
  triggerMessageId?: string;
  sessionScope?: string;
  channelMemory?: RoomChannelMemory;
  resumeConversationId?: string;
  allowAutoTools?: boolean;
  invokeTool: ToolInvoker;
  onStatus: (state: RoomStatus['state'], detail: string) => void;
  onStreamDelta?: (delta: string, fullText: string) => void;
  vsCodeLm?: VsCodeLmBridge;
  signal?: AbortSignal;
}): Promise<AiRunResult> {
  const {
    model,
    messages,
    secrets,
    cfg,
    catchUpMode,
    triggerMessageId,
    sessionScope,
    channelMemory,
    resumeConversationId,
    allowAutoTools,
    invokeTool,
    onStatus,
    onStreamDelta,
    signal,
  } = params;
  const thoughts: string[] = [];
  const hasFolder = Boolean(params.folderPath);
  const systemPrompt = buildSystemPrompt(
    params.roomName,
    params.folderPath,
    params.branchName,
    params.notes,
    model.label,
    messages,
    catchUpMode,
    channelMemory,
  );
  const history = buildTurns(messages, catchUpMode, triggerMessageId);

  if (model.provider === 'vscode-lm' && params.vsCodeLm) {
    onStatus('thinking', `${model.label} thinking...`);
    const flatPrompt = `${systemPrompt}\n\nConversation:\n${history
      .map((h) => `${h.role.toUpperCase()}: ${h.text}`)
      .join('\n')}`;
    const reply = await params.vsCodeLm.runModel(model.model, flatPrompt);
    const pTok = estimateTokens(flatPrompt);
    const cTok = estimateTokens(reply);
    return {
      content: reply.trim() || 'Done.',
      thoughts: 'Executed via VS Code Language Model API',
      usage: { promptTokens: pTok, completionTokens: cTok, totalTokens: pTok + cTok, model: model.model },
    };
  }

  if (model.provider === 'agy-cli') {
    const agyBin = findAgyBinary();
    if (!agyBin) {
      throw new Error(
        'Antigravity CLI (`agy`) is not installed yet. Open AI drawer → "Install & Sign In Antigravity CLI" to unlock Gemini Neon, Carbon & your plan quota.',
      );
    }
    const promptText = buildAgyGroundedPrompt({
      roomName: params.roomName,
      folderPath: params.folderPath,
      branchName: params.branchName,
      notes: params.notes,
      modelLabel: model.label,
      messages,
      catchUpMode,
      triggerMessageId,
      channelMemory,
    });
    onStatus('thinking', `${model.label} running via Antigravity CLI...`);
    const res = await runAgyCliTurn({
      agyBin,
      modelSlug: model.model,
      cwd: params.folderPath || undefined,
      prompt: promptText,
      sessionScope,
      resumeConversationId,
      skipPermissions: Boolean(allowAutoTools),
      onDelta: onStreamDelta,
      signal,
    });
    return {
      content: res.content,
      thoughts: res.thoughts,
      conversationId: res.conversationId,
      toolEvents: res.toolEvents,
      usage: res.usage,
    };
  }

  if (model.provider === 'orchestrator') {
    const [flashModel, heavyModel] = model.model.split('|');
    const latest = [...messages].reverse().find((m) => m.senderType === 'human');
    const latestText = latest?.content || '';
    const needsHeavy =
      latestText.length > 320 ||
      /\b(architect|refactor|debug|optimize|security|multi-file|implement|rewrite|migrate)\b/i.test(latestText);
    const chosen = needsHeavy && heavyModel ? heavyModel : flashModel || 'gemini-3.8-flash';
    thoughts.push(
      `Flash Orchestrator routed task -> ${chosen} (${needsHeavy ? 'deep coding' : 'fast response'}) using your own credentials`,
    );
    onStatus('thinking', `Flash Orchestrator → ${chosen}...`);
    return runGeminiLoop({
      modelId: chosen,
      secrets,
      googleCloudProject: cfg.googleCloudProject,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'antigravity') {
    const agyBin = findAgyBinary();
    if (agyBin) {
      try {
        const agyModels = await discoverAgyCliModels(false);
        if (agyModels.some((m) => m.ready)) {
          const promptText = buildAgyGroundedPrompt({
            roomName: params.roomName,
            folderPath: params.folderPath,
            branchName: params.branchName,
            notes: params.notes,
            modelLabel: model.label,
            messages,
            catchUpMode,
            triggerMessageId,
            channelMemory,
          });
          onStatus('thinking', 'Google Antigravity CLI thinking...');
          const res = await runAgyCliTurn({
            agyBin,
            modelSlug: model.model && !model.model.includes('/') ? model.model : undefined,
            cwd: params.folderPath || undefined,
            prompt: promptText,
            sessionScope,
            resumeConversationId,
            skipPermissions: Boolean(allowAutoTools),
            onDelta: onStreamDelta,
            signal,
          });
          return {
            content: res.content,
            thoughts: res.thoughts,
            conversationId: res.conversationId,
            toolEvents: res.toolEvents,
            usage: res.usage,
          };
        }
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw err;
        }
        thoughts.push(`Antigravity CLI unavailable (${err instanceof Error ? err.message : String(err)}); falling back to Gemini API`);
      }
    }
    const live = await fetchLiveGeminiModels(secrets);
    const targetModel =
      live.find((m) => /flash/i.test(m) && !/preview|exp/i.test(m)) ||
      live[0] ||
      'gemini-3.8-flash';
    return runGeminiLoop({
      modelId: targetModel,
      secrets,
      googleCloudProject: cfg.googleCloudProject,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'gemini' || model.provider === 'google-oauth') {
    return runGeminiLoop({
      modelId: model.model,
      secrets,
      googleCloudProject: cfg.googleCloudProject,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'ollama') {
    const ollamaUrl = cfg.ollamaUrl || 'http://127.0.0.1:11434';
    const probe = await fetchJsonWithTimeout(`${ollamaUrl.replace(/\/$/, '')}/api/tags`, 400);
    if (!probe) {
      onStatus('thinking', `Starting local Ollama for ${model.model}...`);
      await ensureLocalAiServerRunning(`${ollamaUrl.replace(/\/$/, '')}/v1`);
    }
    const localHistory = history.length > 12 ? history.slice(-12) : history;
    return runOllamaLoop({
      baseUrl: ollamaUrl,
      modelId: model.model,
      systemPrompt,
      history: localHistory,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'local-openai') {
    const [baseUrl, actualModel] = model.model.split('|');
    const localHistory = history.length > 12 ? history.slice(-12) : history;
    let resolvedModelId = actualModel;
    if (actualModel && actualModel.toLowerCase().endsWith('.gguf') && fs.existsSync(actualModel)) {
      onStatus('thinking', `Auto-launching local model ${path.basename(actualModel)}...`);
      const boot = await ensureLocalAiServerRunning(
        baseUrl,
        actualModel,
        cfg.localModelsDir ? [cfg.localModelsDir] : [],
      );
      if (!boot.ok) {
        throw new Error(boot.detail);
      }
      resolvedModelId =
        path
          .basename(actualModel, '.gguf')
          .replace(/[^a-zA-Z0-9._-]/g, '-')
          .slice(0, 48) || 'local-coder';
    }
    return runOpenAiCompatLoop({
      baseUrl,
      apiKey: secrets.customOpenAiKey || '',
      modelId: resolvedModelId,
      systemPrompt,
      history: localHistory,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'chatgpt') {
    return runOpenAiCompatLoop({
      baseUrl: 'https://api.openai.com/v1',
      apiKey: secrets.chatgptApiKey,
      modelId: model.model,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'deepseek') {
    return runOpenAiCompatLoop({
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: secrets.deepseekApiKey,
      modelId: model.model,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
      onStreamDelta,
      signal,
    });
  }

  if (model.provider === 'claude') {
    return runClaudeLoop({
      apiKey: secrets.claudeApiKey,
      modelId: model.model,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
    });
  }

  throw new Error(`Provider "${model.provider}" is not configured.`);
}

export async function runGeminiLoop(opts: {
  modelId: string;
  secrets: ProviderSecrets;
  googleCloudProject: string;
  systemPrompt: string;
  history: ConversationTurn[];
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
  onStreamDelta?: (delta: string, fullText: string) => void;
  baseUrlOverride?: string;
  signal?: AbortSignal;
  retryDelayMs?: number;
}): Promise<AiRunResult> {
  const apiKey = opts.secrets.geminiApiKey;
  const oauthToken = opts.secrets.googleAccessToken || (!apiKey ? tryReadGcloudAccessToken() : '');
  if (!apiKey && !oauthToken) {
    throw new Error(
      'No Google Gemini credentials configured. Click AI → Install/Sign In Antigravity CLI or paste a free Google AI Studio key.',
    );
  }

  const useVertex = !apiKey && Boolean(oauthToken && opts.googleCloudProject);
  const buildUrl = (mId: string, streaming = true) => {
    if (opts.baseUrlOverride) {
      const root = opts.baseUrlOverride.replace(/\/$/, '');
      const method = streaming ? 'streamGenerateContent' : 'generateContent';
      return `${root}/v1beta/models/${encodeURIComponent(mId)}:${method}${streaming ? '?alt=sse' : ''}`;
    }
    const method = streaming ? 'streamGenerateContent' : 'generateContent';
    if (apiKey) {
      return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mId)}:${method}?key=${encodeURIComponent(apiKey)}${streaming ? '&alt=sse' : ''}`;
    }
    if (useVertex) {
      return `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(opts.googleCloudProject)}/locations/global/publishers/google/models/${encodeURIComponent(mId)}:${method}${streaming ? '?alt=sse' : ''}`;
    }
    return `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mId)}:${method}${streaming ? '?alt=sse' : ''}`;
  };

  let activeModelId = opts.modelId;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!apiKey && oauthToken) {
    headers.Authorization = `Bearer ${oauthToken}`;
  }

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const h of opts.history) {
    const role = h.role === 'assistant' ? 'model' : 'user';
    const imgParts = (h.attachments || [])
      .filter((a) => a.kind === 'image' && a.dataBase64 && a.mimeType)
      .map((a) => ({ inlineData: { mimeType: a.mimeType, data: a.dataBase64 } }));

    if (contents.length > 0 && contents[contents.length - 1].role === role && imgParts.length === 0) {
      const firstPart = contents[contents.length - 1].parts[0];
      if (firstPart && typeof firstPart.text === 'string') {
        firstPart.text = `${firstPart.text}\n${h.text}`;
      } else {
        contents[contents.length - 1].parts.push({ text: h.text });
      }
    } else {
      contents.push({
        role,
        parts: [{ text: h.text }, ...imgParts],
      });
    }
  }
  if (contents.length === 0) contents.push({ role: 'user', parts: [{ text: 'Hello' }] });

  const toolsPayload = opts.hasFolder ? [{ functionDeclarations: ROOM_TOOL_SPECS }] : undefined;
  let promptTokens = 0;
  let completionTokens = 0;
  let thinkingTokens = 0;
  let totalTokens = 0;
  const triedModels = new Set<string>([activeModelId]);
  let fallbacksUsed = 0;

  type GeminiRawPart = Record<string, unknown> & {
    text?: string;
    thought?: boolean;
    thoughtSignature?: string;
    thought_signature?: string;
    functionCall?: { name: string; args: Record<string, unknown> };
  };

  const parseGeminiResponse = async (
    resp: Response,
  ): Promise<{
    parts: GeminiRawPart[];
    usage?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number };
  }> => {
    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    const collectedParts: GeminiRawPart[] = [];
    let usage: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number; totalTokenCount?: number } | undefined;

    if (!contentType.includes('text/event-stream') || !resp.body) {
      const data = (await resp.json()) as {
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        };
        candidates?: Array<{
          content?: {
            role: string;
            parts: GeminiRawPart[];
          };
        }>;
      };
      const parts = data.candidates?.[0]?.content?.parts || [];
      const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
      if (text) opts.onStreamDelta?.(text, text);
      return { parts, usage: data.usageMetadata };
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let streamedText = '';

    const handleSseLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) return;
      const jsonStr = line.slice(5).trim();
      if (!jsonStr || jsonStr === '[DONE]') return;
      try {
        const chunk = JSON.parse(jsonStr) as {
          usageMetadata?: {
            promptTokenCount?: number;
            candidatesTokenCount?: number;
            thoughtsTokenCount?: number;
            totalTokenCount?: number;
          };
          candidates?: Array<{
            content?: {
              parts?: GeminiRawPart[];
            };
          }>;
        };
        if (chunk.usageMetadata) usage = chunk.usageMetadata;
        const parts = chunk.candidates?.[0]?.content?.parts || [];
        for (const p of parts) {
          if (p.functionCall) {
            // Preserve the FULL raw part object verbatim (including thoughtSignature / thought_signature)!
            collectedParts.push({ ...p });
          } else if (typeof p.text === 'string' && p.text) {
            if (!p.thought) {
              streamedText += p.text;
              opts.onStreamDelta?.(p.text, streamedText);
            }
            collectedParts.push({ ...p });
          } else if (p.thoughtSignature || p.thought_signature) {
            collectedParts.push({ ...p });
          }
        }
      } catch {
        // ignore partial/malformed SSE chunk
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        handleSseLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
    }
    if (buffer.trim()) handleSseLine(buffer);

    return { parts: collectedParts, usage };
  };

  const disabledThinkingModels = new Set<string>();
  const isFlashModelFor = (mId: string) => /^gemini-(2\.5|3(\.\d+)?)-flash(?!-lite)/i.test(mId);
  const buildBodyFor = (mId: string, withThinkingBudget: boolean) =>
    JSON.stringify({
      systemInstruction: { parts: [{ text: opts.systemPrompt }] },
      contents,
      generationConfig: {
        temperature: 0.25,
        ...(withThinkingBudget && isFlashModelFor(mId) ? { thinkingConfig: { thinkingBudget: 512 } } : {}),
      },
      ...(toolsPayload ? { tools: toolsPayload } : {}),
    });

  const sendGeminiStep = async (mId: string): Promise<Response> => {
    const useThink = isFlashModelFor(mId) && !disabledThinkingModels.has(mId);
    let r = await fetch(buildUrl(mId, true), {
      method: 'POST',
      headers,
      body: buildBodyFor(mId, useThink),
      signal: opts.signal,
    });
    if (r.status === 400 && useThink) {
      const peek = await r.clone().text().catch(() => '');
      if (/thinkingConfig|thinkingBudget|thinking_config|thinking_budget/i.test(peek)) {
        disabledThinkingModels.add(mId);
        r = await fetch(buildUrl(mId, true), {
          method: 'POST',
          headers,
          body: buildBodyFor(mId, false),
          signal: opts.signal,
        });
      }
    }
    return r;
  };

  const retryDelay = opts.retryDelayMs ?? 750;
  for (let step = 0; step < 8; step += 1) {
    opts.onStatus('thinking', `${activeModelId} streaming (step ${step + 1})...`);
    let resp = await sendGeminiStep(activeModelId);

    // First retry the same model once after a brief backoff on transient 500/502/503/504 spikes
    if (resp.status === 500 || resp.status === 502 || resp.status === 503 || resp.status === 504) {
      opts.thoughts.push(`${activeModelId} returned HTTP ${resp.status}, retrying once...`);
      await new Promise((r) => setTimeout(r, retryDelay));
      resp = await sendGeminiStep(activeModelId);
    }

    // Auto-heal 429 (Quota), 404 (Deprecated/Missing), or 500/502/503/504 (Busy) across stable Flash fallbacks
    while (
      (resp.status === 429 || resp.status === 404 || resp.status === 500 || resp.status === 502 || resp.status === 503 || resp.status === 504) &&
      fallbacksUsed < 4
    ) {
      const prevStatus = resp.status;
      const prevModel = activeModelId;
      fallbacksUsed += 1;
      const live = opts.baseUrlOverride ? [] : await fetchLiveGeminiModels(opts.secrets);
      const candidates = [
        ...live.filter((m) => /flash/i.test(m) && !/preview|exp/i.test(m)),
        'gemini-2.5-flash',
        'gemini-2.5-flash-lite',
        'gemini-2.0-flash',
        'gemini-3.8-flash',
        'gemini-3.6-flash',
        ...live,
      ];
      const fallback = candidates.find((m) => !triedModels.has(m));
      if (!fallback) break;
      triedModels.add(fallback);
      activeModelId = fallback;
      opts.thoughts.push(`Auto-switched ${prevModel} (HTTP ${prevStatus}) -> ${fallback}`);
      opts.onStatus('thinking', `Switched to ${fallback} (HTTP ${prevStatus} fallback)...`);
      resp = await sendGeminiStep(activeModelId);
    }

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(formatApiError('Gemini', resp.status, errText));
    }

    const parsed = await parseGeminiResponse(resp);
    if (parsed.usage) {
      const p = Number(parsed.usage.promptTokenCount || 0);
      const c = Number(parsed.usage.candidatesTokenCount || 0);
      const th = Number(parsed.usage.thoughtsTokenCount || 0);
      const t = Number(parsed.usage.totalTokenCount || p + c + th);
      promptTokens += p;
      completionTokens += c;
      thinkingTokens += th;
      totalTokens += t;
    }

    if (!parsed.parts || parsed.parts.length === 0) {
      return {
        content: 'Empty response from Gemini.',
        thoughts: opts.thoughts.join('\n'),
        usage: { promptTokens, completionTokens, thinkingTokens, totalTokens, model: activeModelId },
      };
    }

    // Preserve FULL raw functionCall parts (including thoughtSignature / thought_signature) for Gemini 3.x!
    const fnCalls = parsed.parts.filter((p) => p.functionCall);
    const fullText = parsed.parts.filter((p) => !p.thought).map((p) => p.text || '').join('');
    const modelParts: Array<Record<string, unknown>> = [];
    if (fnCalls.length === 0) {
      if (fullText) modelParts.push({ text: fullText });
    } else {
      // Preserve order & every field (thoughtSignature / thought_signature) verbatim on model parts!
      let nonThoughtText = '';
      for (const p of parsed.parts) {
        if (p.functionCall) {
          if (nonThoughtText) {
            modelParts.push({ text: nonThoughtText });
            nonThoughtText = '';
          }
          modelParts.push({ ...p });
        } else if (p.thought) {
          modelParts.push({ ...p });
        } else if (typeof p.text === 'string' && p.text) {
          nonThoughtText += p.text;
        } else if (p.thoughtSignature || p.thought_signature) {
          modelParts.push({ ...p });
        }
      }
      if (nonThoughtText) modelParts.push({ text: nonThoughtText });
    }
    contents.push({ role: 'model', parts: modelParts });

    if (fnCalls.length === 0) {
      return {
        content: fullText.trim() || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: { promptTokens, completionTokens, thinkingTokens, totalTokens, model: activeModelId },
      };
    }

    const fnResponses: Array<Record<string, unknown>> = [];
    for (const part of fnCalls) {
      const call = part.functionCall!;
      opts.thoughts.push(`${call.name}(${JSON.stringify(call.args || {})})`);
      const res = await opts.invokeTool(call.name, call.args || {});
      fnResponses.push({
        functionResponse: {
          name: call.name,
          response: { ok: res.ok, output: res.output.slice(0, 8000) },
        },
      });
    }
    contents.push({ role: 'user', parts: fnResponses });
  }

  return {
    content: 'Completed max tool steps.',
    thoughts: opts.thoughts.join('\n'),
    usage: { promptTokens, completionTokens, thinkingTokens, totalTokens, model: activeModelId },
  };
}

function describeFetchError(err: unknown, endpoint: string): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string; address?: string; port?: number } };
  const baseMsg = e instanceof Error ? e.message : String(err);
  const cause = e?.cause;
  if (cause && (cause.code || cause.message)) {
    const addr = cause.address ? ` (${cause.address}${cause.port ? `:${cause.port}` : ''})` : '';
    const detail = [cause.code, cause.message].filter(Boolean).join(' - ');
    return `${baseMsg}: ${detail}${addr} while calling ${endpoint}`;
  }
  if (/fetch failed/i.test(baseMsg)) {
    return `${baseMsg} while calling ${endpoint} (check that the local server is running and reachable)`;
  }
  return baseMsg;
}

async function runOllamaLoop(opts: {
  baseUrl: string;
  modelId: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
  onStreamDelta?: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
}): Promise<AiRunResult> {
  const endpoint = `${opts.baseUrl.replace(/\/$/, '')}/api/chat`;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: opts.systemPrompt },
    ...opts.history.map((h) => ({ role: h.role, content: h.text })),
  ];
  let tools: Array<{ type: string; function: unknown }> | undefined = opts.hasFolder
    ? ROOM_TOOL_SPECS.map((fn) => ({ type: 'function', function: fn }))
    : undefined;
  let promptTokens = 0;
  let completionTokens = 0;

  for (let step = 0; step < 8; step += 1) {
    opts.onStatus('thinking', `Local ${opts.modelId} streaming...`);
    let resp: Response;
    try {
      resp = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: opts.modelId, messages, stream: true, ...(tools ? { tools } : {}) }),
        signal: opts.signal,
      });
    } catch (err) {
      if (opts.signal?.aborted || (err instanceof Error && /abort/i.test(err.name))) throw err;
      throw new Error(describeFetchError(err, endpoint));
    }
    // Some Ollama models (or older builds) return HTTP 400 when `tools` is passed — auto-retry cleanly without tools!
    if (!resp.ok && resp.status === 400 && tools) {
      tools = undefined;
      try {
        resp = await fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: opts.modelId, messages, stream: true }),
          signal: opts.signal,
        });
      } catch (err) {
        if (opts.signal?.aborted || (err instanceof Error && /abort/i.test(err.name))) throw err;
        throw new Error(describeFetchError(err, endpoint));
      }
    }
    if (!resp.ok) {
      throw new Error(formatApiError('Ollama', resp.status, await resp.text()));
    }

    // Stream NDJSON chunks so thinking/cold-loading models (like qwen3.5:9b) send headers immediately & never time out!
    const contentParts: string[] = [];
    const thinkingParts: string[] = [];
    const toolCalls: Array<{ function?: { name: string; arguments?: unknown } }> = [];
    let fullContent = '';

    const handleLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      let chunk: {
        error?: string;
        prompt_eval_count?: number;
        eval_count?: number;
        message?: {
          role?: string;
          content?: string;
          thinking?: string;
          tool_calls?: Array<{ function?: { name: string; arguments?: unknown } }>;
        };
      };
      try {
        chunk = JSON.parse(line);
      } catch {
        return;
      }
      if (chunk.error) {
        throw new Error(`Ollama error: ${chunk.error}`);
      }
      if (typeof chunk.prompt_eval_count === 'number') promptTokens += chunk.prompt_eval_count;
      if (typeof chunk.eval_count === 'number') completionTokens += chunk.eval_count;
      const m = chunk.message;
      if (!m) return;
      if (m.thinking) {
        thinkingParts.push(m.thinking);
      }
      if (m.content) {
        contentParts.push(m.content);
        fullContent += m.content;
        opts.onStreamDelta?.(m.content, fullContent);
      }
      if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
        for (const tc of m.tool_calls) toolCalls.push(tc);
      }
    };

    if (resp.body && typeof resp.body.getReader === 'function') {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const ln of lines) handleLine(ln);
        }
        buf += decoder.decode();
        if (buf.trim()) handleLine(buf);
      } catch (err) {
        if (opts.signal?.aborted || (err instanceof Error && /abort/i.test(err.name))) throw err;
        throw new Error(describeFetchError(err, endpoint));
      }
    } else {
      const rawText = await resp.text();
      for (const ln of rawText.split('\n')) handleLine(ln);
    }

    if (thinkingParts.length > 0) {
      const compact = thinkingParts.join('').trim();
      if (compact) opts.thoughts.push(compact.slice(0, 2000));
    }
    const msg: Record<string, unknown> = {
      role: 'assistant',
      content: fullContent,
      ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
    };
    messages.push(msg);

    if (toolCalls.length === 0) {
      return {
        content: fullContent.trim() || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          model: opts.modelId,
        },
      };
    }
    for (const tc of toolCalls) {
      const name = tc.function?.name || '';
      let args: Record<string, unknown> = {};
      if (typeof tc.function?.arguments === 'string') {
        try {
          args = JSON.parse(tc.function.arguments);
        } catch {
          args = {};
        }
      } else if (tc.function?.arguments && typeof tc.function.arguments === 'object') {
        args = tc.function.arguments as Record<string, unknown>;
      }
      opts.thoughts.push(`${name}`);
      const res = await opts.invokeTool(name, args);
      messages.push({
        role: 'tool',
        content: JSON.stringify({ ok: res.ok, output: res.output.slice(0, 6000) }),
      });
    }
  }
  return {
    content: 'Completed local model steps.',
    thoughts: opts.thoughts.join('\n'),
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      model: opts.modelId,
    },
  };
}

export async function runOpenAiCompatLoop(opts: {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  systemPrompt: string;
  history: ConversationTurn[];
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
  onStreamDelta?: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
}): Promise<AiRunResult> {
  const endpoint = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
  // Local text/code llama-server models (e.g. Qwen2.5-Coder without mmproj) throw HTTP 500 if image_url is sent!
  const isLocalHostServer = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(opts.baseUrl);
  const buildMessages = (allowVision: boolean): Array<Record<string, unknown>> => [
    { role: 'system', content: opts.systemPrompt },
    ...opts.history.map((h) => {
      const imgs = (h.attachments || []).filter((a) => a.kind === 'image' && a.dataBase64 && a.mimeType);
      if (imgs.length > 0 && h.role === 'user') {
        if (allowVision) {
          return {
            role: 'user',
            content: [
              { type: 'text', text: h.text },
              ...imgs.map((a) => ({
                type: 'image_url',
                image_url: { url: `data:${a.mimeType};base64,${a.dataBase64}` },
              })),
            ],
          };
        }
        const imgNote = imgs.map((a) => `[Image attached: ${a.name}]`).join(' ');
        return { role: 'user', content: `${h.text}${h.text ? '\n' : ''}${imgNote}` };
      }
      return { role: h.role, content: h.text };
    }),
  ];
  let messages = buildMessages(!isLocalHostServer);
  const tools = opts.hasFolder
    ? ROOM_TOOL_SPECS.map((fn) => ({ type: 'function', function: fn }))
    : undefined;
  const lastUserText = [...opts.history].reverse().find((h) => h.role === 'user')?.text || '';
  const userAskedWriteAction =
    /\b(write|save|create|make|clear|empty|update|edit|patch|delete|remove|append|rename|move|fix|implement|add|log)\b/i.test(lastUserText) &&
    (/\.[a-z0-9]{1,6}\b/i.test(lastUserText) || /\b(file|log|script|code|folder|directory|function|class|component|bug)\b/i.test(lastUserText));
  const userAskedReadAction =
    /\b(read|show|check|inspect|list|view|open|search|find|what'?s in|contents? of|tell me what)\b/i.test(lastUserText) &&
    (/\.[a-z0-9]{1,6}\b/i.test(lastUserText) || /\b(file|log|folder|directory|project|repo|codebase|code)\b/i.test(lastUserText));
  const userAskedToolAction = Boolean(opts.hasFolder && (userAskedWriteAction || userAskedReadAction));

  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let totalToolsExecuted = 0;
  let nudgesUsed = 0;

  for (let step = 0; step < 8; step += 1) {
    opts.onStatus('thinking', `${opts.modelId} streaming (step ${step + 1})...`);
    const makeBody = (msgs: Array<Record<string, unknown>>) =>
      JSON.stringify({
        model: opts.modelId,
        messages: msgs,
        temperature: 0.2,
        max_tokens: 2048,
        stream: Boolean(opts.onStreamDelta),
        ...(opts.onStreamDelta ? { stream_options: { include_usage: true } } : {}),
        ...(tools ? { tools, tool_choice: 'auto' } : {}),
      });
    let resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      body: makeBody(messages),
      signal: opts.signal,
    });
    if (!resp.ok) {
      const errTxt = await resp.text();
      // Auto-heal if any server rejects image_url (e.g. local GGUF without mmproj)
      if (/image input is not supported|mmproj|vision/i.test(errTxt) && step === 0) {
        messages = buildMessages(false);
        resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
          },
          body: makeBody(messages),
          signal: opts.signal,
        });
        if (!resp.ok) {
          throw new Error(formatApiError('Model server', resp.status, await resp.text()));
        }
      } else {
        throw new Error(formatApiError('Model server', resp.status, errTxt));
      }
    }

    const contentType = (resp.headers.get('content-type') || '').toLowerCase();
    let msgContent = '';
    const calls: Array<{ id: string; function: { name: string; arguments: string } }> = [];

    if (contentType.includes('text/event-stream') && resp.body) {
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      const tcMap = new Map<number, { id: string; name: string; arguments: string }>();

      const handleLine = (rawLine: string) => {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) return;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr || jsonStr === '[DONE]') return;
        try {
          const chunk = JSON.parse(jsonStr) as {
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
            choices?: Array<{
              delta?: {
                content?: string;
                tool_calls?: Array<{
                  index?: number;
                  id?: string;
                  function?: { name?: string; arguments?: string };
                }>;
              };
            }>;
          };
          if (chunk.usage) {
            const p = Number(chunk.usage.prompt_tokens || 0);
            const c = Number(chunk.usage.completion_tokens || 0);
            promptTokens += p;
            completionTokens += c;
            totalTokens += Number(chunk.usage.total_tokens || p + c);
          }
          const delta = chunk.choices?.[0]?.delta;
          if (delta?.content) {
            msgContent += delta.content;
            const trimmedStart = msgContent.trimStart();
            const looksLikeToolJson =
              trimmedStart.startsWith('<tool_call') ||
              (/^```(?:json)?\s*\n?\s*\{/.test(trimmedStart) && /"name"/.test(trimmedStart));
            if (looksLikeToolJson) {
              opts.onStreamDelta?.('', 'Preparing tool call...');
            } else {
              opts.onStreamDelta?.(delta.content, msgContent);
            }
          }
          if (Array.isArray(delta?.tool_calls)) {
            for (const tc of delta.tool_calls) {
              const idx = Number(tc.index ?? 0);
              const cur = tcMap.get(idx) || { id: tc.id || `call_${step}_${idx}`, name: '', arguments: '' };
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (tc.function?.arguments) cur.arguments += tc.function.arguments;
              tcMap.set(idx, cur);
            }
          }
        } catch {
          // ignore partial SSE chunk
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let nl = buf.indexOf('\n');
        while (nl >= 0) {
          handleLine(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          nl = buf.indexOf('\n');
        }
      }
      if (buf.trim()) handleLine(buf);

      for (const [, v] of [...tcMap.entries()].sort((a, b) => a[0] - b[0])) {
        if (v.name) calls.push({ id: v.id, function: { name: v.name, arguments: v.arguments } });
      }
      messages.push({
        role: 'assistant',
        content: msgContent || null,
        ...(calls.length > 0 ? { tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: c.function })) } : {}),
      });
    } else {
      const data = (await resp.json()) as {
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
        choices?: Array<{
          message?: {
            role: string;
            content?: string;
            tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: string } }>;
          };
        }>;
      };
      if (data.usage) {
        const p = Number(data.usage.prompt_tokens || 0);
        const c = Number(data.usage.completion_tokens || 0);
        promptTokens += p;
        completionTokens += c;
        totalTokens += Number(data.usage.total_tokens || p + c);
      }
      const msg = data.choices?.[0]?.message || { role: 'assistant', content: '' };
      msgContent = msg.content || '';
      if (msgContent) {
        const trimmedStart = msgContent.trimStart();
        const looksLikeToolJson =
          trimmedStart.startsWith('<tool_call') ||
          (/^```(?:json)?\s*\n?\s*\{/.test(trimmedStart) && /"name"/.test(trimmedStart));
        opts.onStreamDelta?.(looksLikeToolJson ? '' : msgContent, looksLikeToolJson ? 'Preparing tool call...' : msgContent);
      }
      messages.push(msg);
      for (const tc of msg.tool_calls || []) {
        if (tc.function?.name) {
          calls.push({
            id: tc.id || `call_${step}_${calls.length}`,
            function: { name: tc.function.name, arguments: tc.function.arguments || '{}' },
          });
        }
      }
    }

    // Recover tool calls emitted as plain text (<tool_call> or ```json {"name": ...} ```) by local GGUF models!
    if (calls.length === 0 && opts.hasFolder && msgContent) {
      const embedded = extractEmbeddedToolCalls(msgContent);
      if (embedded.calls.length > 0) {
        for (const ec of embedded.calls) {
          calls.push({
            id: ec.id,
            function: { name: ec.name, arguments: JSON.stringify(ec.arguments) },
          });
        }
        // Replace the trailing assistant message so `tool_calls` + `tool_call_id` pair properly in llama-server Jinja!
        messages.pop();
        messages.push({
          role: 'assistant',
          content: embedded.cleanedText || null,
          tool_calls: calls.map((c) => ({ id: c.id, type: 'function', function: c.function })),
        });
      }
    }

    if (calls.length === 0) {
      // Unconditional anti-hallucination guardrail: NEVER let a model claim it read/wrote/cleared/saved a file with 0 tool calls!
      const modelClaimedOrPromised =
        /\b(i have|i've|successfully|just|already)\s+(created|written|wrote|saved|cleared|updated|modified|deleted|removed|made|patched|read|checked|inspected)\b/i.test(msgContent) ||
        /\b(i'll|i will|let me|understood\.?\s+i\s+will|sure,?\s+i'll)\s+(create|write|save|clear|empty|update|edit|modify|delete|remove|patch|log|read|check|list)\b/i.test(msgContent) ||
        /\bcreated\s+(a\s+)?(new\s+)?[^\n]*file/i.test(msgContent) ||
        /\bthis will create\s+/i.test(msgContent) ||
        (userAskedWriteAction && /```[\s\S]+```/.test(msgContent)) ||
        userAskedToolAction;
      if (opts.hasFolder && totalToolsExecuted === 0 && modelClaimedOrPromised) {
        if (nudgesUsed < 2) {
          nudgesUsed += 1;
          opts.thoughts.push(`Verification guardrail caught unexecuted file action (nudge ${nudgesUsed}/2)`);
          messages.push({
            role: 'user',
            content: userAskedReadAction && !userAskedWriteAction
              ? 'SYSTEM ERROR: ZERO tools were executed, so you have NOT read any real file on disk. Do NOT guess file contents. Call `read_file` or `list_files` NOW using ONLY this exact XML+JSON format:\n<tool_call>\n{"name": "read_file", "arguments": {"path": "exact_filename.ext"}}\n</tool_call>'
              : 'SYSTEM ERROR: ZERO tools were executed, so NOTHING was written, cleared, or saved on disk. Do NOT say "I will write..." or print a markdown code block. Call `write_file` NOW (omit `target_users`) using ONLY this exact XML+JSON format:\n<tool_call>\n{"name": "write_file", "arguments": {"path": "exact_filename.ext", "content": "file content here"}}\n</tool_call>',
          });
          continue;
        }
        const warned = `${msgContent.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim()}\n\n> **Verification:** No file tool actually ran on disk — nothing was read or modified. Click **Save** on a code block, or try \`@neon\`.`;
        return {
          content: warned,
          thoughts: opts.thoughts.join('\n'),
          usage: {
            promptTokens: promptTokens || estimateTokens(opts.systemPrompt),
            completionTokens: completionTokens || estimateTokens(warned),
            totalTokens: totalTokens || estimateTokens(opts.systemPrompt) + estimateTokens(warned),
            model: opts.modelId,
          },
        };
      }
      const cleanFinal = msgContent.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, '').trim();
      return {
        content: cleanFinal || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: {
          promptTokens: promptTokens || estimateTokens(opts.systemPrompt),
          completionTokens: completionTokens || estimateTokens(cleanFinal),
          totalTokens: totalTokens || estimateTokens(opts.systemPrompt) + estimateTokens(cleanFinal),
          model: opts.modelId,
        },
      };
    }

    for (const tc of calls) {
      const name = tc.function.name || '';
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function.arguments || '{}');
      } catch {
        args = {};
      }
      totalToolsExecuted += 1;
      opts.thoughts.push(`${name}`);
      const res = await opts.invokeTool(name, args);
      messages.push({
        role: 'tool',
        tool_call_id: tc.id,
        content: JSON.stringify({ ok: res.ok, output: res.output.slice(0, 6000) }),
      });
    }
  }
  return {
    content: 'Completed steps.',
    thoughts: opts.thoughts.join('\n'),
    usage: { promptTokens, completionTokens, totalTokens, model: opts.modelId },
  };
}

async function runClaudeLoop(opts: {
  apiKey: string;
  modelId: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
}): Promise<AiRunResult> {
  const messages: Array<{ role: string; content: unknown }> = [];
  for (const h of opts.history) {
    const role = h.role === 'assistant' ? 'assistant' : 'user';
    if (messages.length === 0 && role === 'assistant') continue;
    if (messages.length > 0 && messages[messages.length - 1].role === role) {
      messages[messages.length - 1].content = `${messages[messages.length - 1].content}\n${h.text}`;
    } else {
      messages.push({ role, content: h.text });
    }
  }
  if (messages.length === 0) messages.push({ role: 'user', content: 'Hello' });

  const tools = opts.hasFolder
    ? ROOM_TOOL_SPECS.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }))
    : undefined;
  let promptTokens = 0;
  let completionTokens = 0;

  for (let step = 0; step < 6; step += 1) {
    opts.onStatus('thinking', `Claude thinking...`);
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: opts.modelId,
        max_tokens: 4096,
        system: opts.systemPrompt,
        messages,
        ...(tools ? { tools } : {}),
      }),
    });
    if (!resp.ok) {
      throw new Error(`Anthropic error (${resp.status}): ${(await resp.text()).slice(0, 240)}`);
    }
    const data = (await resp.json()) as {
      usage?: { input_tokens?: number; output_tokens?: number };
      content?: Array<{ type: string; text?: string; id?: string; name?: string; input?: Record<string, unknown> }>;
    };
    if (data.usage) {
      promptTokens += Number(data.usage.input_tokens || 0);
      completionTokens += Number(data.usage.output_tokens || 0);
    }
    const blocks = data.content || [];
    messages.push({ role: 'assistant', content: blocks });
    const toolUses = blocks.filter((b) => b.type === 'tool_use');
    if (toolUses.length === 0) {
      const text = blocks
        .filter((b) => b.type === 'text')
        .map((b) => b.text || '')
        .join('\n')
        .trim();
      return {
        content: text || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          model: opts.modelId,
        },
      };
    }
    const results: Array<Record<string, unknown>> = [];
    for (const tu of toolUses) {
      const res = await opts.invokeTool(tu.name!, tu.input || {});
      results.push({
        type: 'tool_result',
        tool_use_id: tu.id,
        content: JSON.stringify({ ok: res.ok, output: res.output.slice(0, 6000) }),
      });
    }
    messages.push({ role: 'user', content: results });
  }
  return {
    content: 'Completed steps.',
    thoughts: opts.thoughts.join('\n'),
    usage: {
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      model: opts.modelId,
    },
  };
}
