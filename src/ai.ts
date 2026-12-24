import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import type {
  AiModelDescriptor,
  ChatMessage,
  ProviderSecrets,
  RoomStatus,
} from './types';

export interface AiRuntimeConfig {
  ollamaUrl: string;
  lmStudioUrl: string;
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
      'Create or update a file in a bound project folder. Optionally specify target_users (e.g. ["self"], ["host"], ["@Teammate"], or ["all"]) to request execution on specific teammates’ machines (each target must approve).',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Relative file path' },
        content: { type: 'string', description: 'Complete file contents' },
        target_users: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional target machines: ["self"], ["host"], ["@Name"], or ["all"].',
        },
      },
      required: ['path', 'content'],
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

export function tryReadGcloudAccessToken(): string {
  try {
    const gcloud = findCliBinary('gcloud');
    if (!gcloud) return '';
    return execFileSync(gcloud, ['auth', 'application-default', 'print-access-token'], {
      encoding: 'utf8',
      timeout: 3500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

/**
 * Browser OAuth 2.0 PKCE Loopback Sign-In for Google Accounts
 */
export async function runGooglePkceSignIn(
  clientId: string,
  openExternalUrl: (url: string) => Promise<void>,
): Promise<{ accessToken: string; refreshToken: string; email: string; name: string }> {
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
          ? ((await profileResp.json()) as { email?: string; name?: string })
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
        'https://www.googleapis.com/auth/generative-language.retriever',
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

    // Sort newest & most capable first
    const score = (id: string) => {
      let s = 0;
      if (/gemini-3/i.test(id)) s += 300;
      else if (/gemini-2\.5/i.test(id)) s += 200;
      else if (/gemini-2\.0/i.test(id)) s += 100;
      if (/flash/i.test(id)) s += 40;
      if (/pro/i.test(id)) s += 30;
      if (/lite/i.test(id)) s -= 10;
      if (/exp|preview/i.test(id)) s -= 5;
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
): Promise<AiModelDescriptor[]> {
  const gcloudToken = !secrets.googleAccessToken ? tryReadGcloudAccessToken() : '';
  const hasGoogleAuth = Boolean(secrets.geminiApiKey || secrets.googleAccessToken || gcloudToken);
  const googleAuthMode = secrets.geminiApiKey
    ? 'Google AI Studio Key'
    : secrets.googleAccessToken
      ? `Google Sign-In (${secrets.googleUserEmail || 'OAuth'})`
      : gcloudToken
        ? 'Google Cloud ADC'
        : '';

  const liveGemini = hasGoogleAuth ? await fetchLiveGeminiModels(secrets) : [];
  const bestFlash =
    liveGemini.find((m) => /flash/i.test(m) && !/lite/i.test(m)) ||
    liveGemini[0] ||
    'gemini-3.8-flash';
  const bestPro =
    liveGemini.find((m) => /pro/i.test(m)) ||
    liveGemini.find((m) => m !== bestFlash) ||
    bestFlash;

  const agyBin = findCliBinary('agy');
  const hasAgyLs = Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN);

  const list: AiModelDescriptor[] = [
    {
      id: `orchestrator:${bestFlash}`,
      provider: 'orchestrator',
      model: `${bestFlash}|${bestPro}`,
      label: `Flash Orchestrator (${bestFlash})`,
      mention: '@orchestrator',
      ready: hasGoogleAuth,
      note: hasGoogleAuth
        ? `Routes your prompts using YOUR tokens (${bestFlash} → ${bestPro})`
        : 'Connect your own Google Account or Gemini Key',
    },
    {
      id: `gemini:${bestFlash}`,
      provider: secrets.geminiApiKey ? 'gemini' : 'google-oauth',
      model: bestFlash,
      label: `Gemini Flash (${bestFlash})`,
      mention: '@gemini',
      ready: hasGoogleAuth,
      note: hasGoogleAuth ? `Ready · ${googleAuthMode}` : 'Connect Google Account or Gemini Key',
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
            note: hasGoogleAuth ? `Ready · ${googleAuthMode}` : 'Connect Google Account or Gemini Key',
          },
        ]
      : []),
    {
      id: 'antigravity:agent',
      provider: 'antigravity',
      model: agyBin || bestPro,
      label: 'Google Antigravity',
      mention: '@antigravity',
      ready: Boolean(agyBin || hasAgyLs || hasGoogleAuth),
      note: agyBin
        ? `Ready · Antigravity CLI (${agyBin})`
        : hasGoogleAuth
          ? `Ready · Agent Runtime (${bestPro}) + → AGY panel handoff`
          : 'Connect Google / Gemini Key to enable',
    },
  ];

  // Add up to 4 additional live Gemini models discovered on the user's account
  for (const extraId of liveGemini) {
    if (extraId === bestFlash || extraId === bestPro) continue;
    if (list.length >= 8) break;
    const slug = extraId.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase();
    list.push({
      id: `gemini:${extraId}`,
      provider: secrets.geminiApiKey ? 'gemini' : 'google-oauth',
      model: extraId,
      label: `Gemini · ${extraId}`,
      mention: `@${slug}`,
      ready: true,
      note: `Live on your account · ${googleAuthMode}`,
    });
  }

  // 1. Auto-discover Local Ollama models (:11434)
  const ollamaBase = (cfg.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/$/, '');
  const ollamaTags = await fetchJsonWithTimeout<{ models?: Array<{ name: string }> }>(
    `${ollamaBase}/api/tags`,
  );
  if (ollamaTags?.models) {
    for (const m of ollamaTags.models) {
      const slug = m.name.split(':')[0].replace(/[^a-zA-Z0-9_-]/g, '-');
      list.push({
        id: `ollama:${m.name}`,
        provider: 'ollama',
        model: m.name,
        label: `Local · ${m.name}`,
        mention: `@${slug}`,
        ready: true,
        note: `Ollama (${ollamaBase})`,
      });
    }
  }

  // 2. Auto-discover Local LM Studio / llama.cpp / vLLM servers (:1234, :8080)
  const localOpenAiEndpoints = [
    (cfg.lmStudioUrl || 'http://127.0.0.1:1234/v1').replace(/\/$/, ''),
    'http://127.0.0.1:8080/v1',
  ];
  for (const base of localOpenAiEndpoints) {
    const res = await fetchJsonWithTimeout<{ data?: Array<{ id: string }> }>(`${base}/models`, 850);
    if (res?.data?.length) {
      for (const m of res.data.slice(0, 8)) {
        const cleanSlug = m.id.split('/').pop()?.replace(/[^a-zA-Z0-9_-]/g, '-') || 'local-lm';
        list.push({
          id: `local-openai:${base}|${m.id}`,
          provider: 'local-openai',
          model: `${base}|${m.id}`,
          label: `Local LM · ${m.id}`,
          mention: `@${cleanSlug}`,
          ready: true,
          note: `Local Server (${base})`,
        });
      }
    }
  }

  // 3. Custom OpenAI-compatible endpoint (OpenRouter, Groq, vLLM, etc.)
  if (cfg.customOpenAiUrl && cfg.customOpenAiModel) {
    const base = cfg.customOpenAiUrl.replace(/\/$/, '');
    list.push({
      id: `local-openai:${base}|${cfg.customOpenAiModel}`,
      provider: 'local-openai',
      model: `${base}|${cfg.customOpenAiModel}`,
      label: `Custom · ${cfg.customOpenAiModel}`,
      mention: '@local',
      ready: true,
      note: `Custom (${base})`,
    });
  }

  // 4. VS Code Built-in Language Models (`vscode.lm`)
  if (vsCodeLm) {
    try {
      const vscModels = await vsCodeLm.listModels();
      list.push(...vscModels);
    } catch {
      // ignore if vscode.lm unavailable
    }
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

function buildSystemPrompt(
  roomName: string,
  folderPath: string,
  branchName: string,
  notes: string,
  modelLabel: string,
  messages: ChatMessage[],
  catchUpMode: boolean,
): string {
  const folderCtx = folderPath
    ? `Bound project folder for this Group Chat ONLY: \`${folderPath}\` (branch \`${branchName}\`). You CANNOT and MUST NOT touch files outside this folder.`
    : 'This Group Chat has no bound local folder (discussion & code-snippet mode).';

  const completed = summarizeCompletedActions(messages);
  const completedSection = completed.length
    ? `\n## Already Completed Actions (NEVER REPEAT)\n${completed.join('\n')}`
    : '';

  const mode = catchUpMode
    ? 'You were just added to this Group Chat. Review the conversation history; if there is an unfinished request, help with it, otherwise greet the team concisely.'
    : 'Respond ONLY to the `[LATEST MESSAGE DIRECTED TO YOU]`. Use earlier messages strictly as background context and NEVER re-run already completed tasks.';

  return [
    `You are **${modelLabel}**, collaborating inside VS Code Group Chat "${roomName}".`,
    mode,
    'Rules:',
    '1. Never prefix your response with "[Model Name]:".',
    '2. Read real files via tools before making claims about the project.',
    '3. Keep responses concise, technical, and clear.',
    folderCtx,
    notes ? `Shared Room Notes:\n${notes}` : '',
    completedSection,
  ]
    .filter(Boolean)
    .join('\n\n');
}

function buildTurns(messages: ChatMessage[], catchUpMode: boolean): Array<{ role: 'user' | 'assistant'; text: string }> {
  const relevant = messages.filter((m) => m.senderType !== 'system');
  const turns = relevant.map((m, idx) => {
    const isLast = idx === relevant.length - 1;
    if (m.senderType === 'ai') {
      return { role: 'assistant' as const, text: m.content };
    }
    const prefix = !catchUpMode && isLast ? '[LATEST MESSAGE DIRECTED TO YOU] ' : '';
    return { role: 'user' as const, text: `${prefix}${m.senderName}: ${m.content}` };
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
  usage: {
    promptTokens: number;
    completionTokens: number;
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
  invokeTool: ToolInvoker;
  onStatus: (state: RoomStatus['state'], detail: string) => void;
  vsCodeLm?: VsCodeLmBridge;
}): Promise<AiRunResult> {
  const { model, messages, secrets, cfg, catchUpMode, invokeTool, onStatus } = params;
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
  );
  const history = buildTurns(messages, catchUpMode);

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

  if (model.provider === 'orchestrator') {
    const [flashModel, heavyModel] = model.model.split('|');
    const latest = [...messages].reverse().find((m) => m.senderType === 'human');
    const latestText = latest?.content || '';
    const needsHeavy =
      latestText.length > 260 ||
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
    });
  }

  if (model.provider === 'antigravity') {
    const agyBin = findCliBinary('agy');
    if (agyBin && hasFolder) {
      const latest = [...messages].reverse().find((m) => m.senderType === 'human');
      const promptText = (latest?.content || 'Summarize workspace status')
        .replace(/@[a-zA-Z0-9_-]+/g, '')
        .trim();
      onStatus('tool_call', 'Antigravity CLI executing...');
      const escaped = promptText.replace(/"/g, '\\"');
      const res = await invokeTool('run_command', { command: `"${agyBin}" "${escaped}"` });
      const pTok = estimateTokens(promptText);
      const cTok = estimateTokens(res.output);
      return {
        content: `\`\`\`text\n${res.output.slice(0, 6000)}\n\`\`\``,
        thoughts: 'Delegated to Antigravity CLI',
        usage: { promptTokens: pTok, completionTokens: cTok, totalTokens: pTok + cTok, model: 'antigravity-cli' },
      };
    }
    const live = await fetchLiveGeminiModels(secrets);
    const targetModel =
      (model.model && model.model !== 'agy' && !model.model.includes('/') ? model.model : '') ||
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
    });
  }

  if (model.provider === 'ollama') {
    return runOllamaLoop({
      baseUrl: cfg.ollamaUrl || 'http://127.0.0.1:11434',
      modelId: model.model,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
    });
  }

  if (model.provider === 'local-openai') {
    const [baseUrl, actualModel] = model.model.split('|');
    return runOpenAiCompatLoop({
      baseUrl,
      apiKey: secrets.customOpenAiKey || '',
      modelId: actualModel,
      systemPrompt,
      history,
      hasFolder,
      invokeTool,
      thoughts,
      onStatus,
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

async function runGeminiLoop(opts: {
  modelId: string;
  secrets: ProviderSecrets;
  googleCloudProject: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
}): Promise<AiRunResult> {
  const apiKey = opts.secrets.geminiApiKey;
  const oauthToken = opts.secrets.googleAccessToken || (!apiKey ? tryReadGcloudAccessToken() : '');
  if (!apiKey && !oauthToken) {
    throw new Error(
      'No Google Gemini credentials configured. Click the AI Models button to sign in with Google or paste a free Google AI Studio key.',
    );
  }

  const useVertex = !apiKey && Boolean(oauthToken && opts.googleCloudProject);
  const buildUrl = (mId: string) =>
    apiKey
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mId)}:generateContent?key=${encodeURIComponent(apiKey)}`
      : useVertex
        ? `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(opts.googleCloudProject)}/locations/global/publishers/google/models/${encodeURIComponent(mId)}:generateContent`
        : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(mId)}:generateContent`;

  let activeModelId = opts.modelId;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (!apiKey && oauthToken) {
    headers.Authorization = `Bearer ${oauthToken}`;
  }

  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const h of opts.history) {
    const role = h.role === 'assistant' ? 'model' : 'user';
    if (contents.length > 0 && contents[contents.length - 1].role === role) {
      contents[contents.length - 1].parts[0].text = `${contents[contents.length - 1].parts[0].text}\n${h.text}`;
    } else {
      contents.push({ role, parts: [{ text: h.text }] });
    }
  }
  if (contents.length === 0) contents.push({ role: 'user', parts: [{ text: 'Hello' }] });

  const toolsPayload = opts.hasFolder ? [{ functionDeclarations: ROOM_TOOL_SPECS }] : undefined;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;
  let triedFallback = false;

  for (let step = 0; step < 8; step += 1) {
    opts.onStatus('thinking', `${activeModelId} thinking (step ${step + 1})...`);
    let resp = await fetch(buildUrl(activeModelId), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.systemPrompt }] },
        contents,
        generationConfig: { temperature: 0.25 },
        ...(toolsPayload ? { tools: toolsPayload } : {}),
      }),
    });

    // Auto-heal 404 deprecated/unavailable model by switching to live account model!
    if (resp.status === 404 && !triedFallback) {
      triedFallback = true;
      cachedLiveGeminiModels = null;
      const live = await fetchLiveGeminiModels(opts.secrets);
      const fallback = live.find((m) => m !== activeModelId) || 'gemini-3.8-flash';
      opts.thoughts.push(`Auto-switched unavailable model ${activeModelId} -> ${fallback}`);
      activeModelId = fallback;
      resp = await fetch(buildUrl(activeModelId), {
        method: 'POST',
        headers,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: opts.systemPrompt }] },
          contents,
          generationConfig: { temperature: 0.25 },
          ...(toolsPayload ? { tools: toolsPayload } : {}),
        }),
      });
    }

    if (!resp.ok) {
      const errText = await resp.text();
      throw new Error(`Gemini error (${resp.status}): ${errText.slice(0, 260)}`);
    }
    const data = (await resp.json()) as {
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
      candidates?: Array<{
        content?: { role: string; parts: Array<{ text?: string; functionCall?: { name: string; args: Record<string, unknown> } }> };
      }>;
    };
    if (data.usageMetadata) {
      const p = Number(data.usageMetadata.promptTokenCount || 0);
      const c = Number(data.usageMetadata.candidatesTokenCount || 0);
      const t = Number(data.usageMetadata.totalTokenCount || p + c);
      promptTokens += p;
      completionTokens += c;
      totalTokens += t;
    }

    const content = data.candidates?.[0]?.content;
    if (!content?.parts) {
      return {
        content: 'Empty response from Gemini.',
        thoughts: opts.thoughts.join('\n'),
        usage: { promptTokens, completionTokens, totalTokens, model: activeModelId },
      };
    }
    contents.push(content as { role: string; parts: Array<Record<string, unknown>> });

    const fnCalls = content.parts.filter((p) => p.functionCall);
    if (fnCalls.length === 0) {
      const text = content.parts.map((p) => p.text || '').join('').trim();
      return {
        content: text || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: { promptTokens, completionTokens, totalTokens, model: activeModelId },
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
    usage: { promptTokens, completionTokens, totalTokens, model: activeModelId },
  };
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
}): Promise<AiRunResult> {
  const endpoint = `${opts.baseUrl.replace(/\/$/, '')}/api/chat`;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: opts.systemPrompt },
    ...opts.history.map((h) => ({ role: h.role, content: h.text })),
  ];
  const tools = opts.hasFolder
    ? ROOM_TOOL_SPECS.map((fn) => ({ type: 'function', function: fn }))
    : undefined;
  let promptTokens = 0;
  let completionTokens = 0;

  for (let step = 0; step < 6; step += 1) {
    opts.onStatus('thinking', `Local ${opts.modelId} thinking...`);
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: opts.modelId, messages, stream: false, ...(tools ? { tools } : {}) }),
    });
    if (!resp.ok) {
      throw new Error(`Ollama error (${resp.status}): ${(await resp.text()).slice(0, 240)}`);
    }
    const data = (await resp.json()) as {
      prompt_eval_count?: number;
      eval_count?: number;
      message?: {
        role: string;
        content?: string;
        tool_calls?: Array<{ function?: { name: string; arguments?: unknown } }>;
      };
    };
    promptTokens += Number(data.prompt_eval_count || 0);
    completionTokens += Number(data.eval_count || 0);
    const msg = data.message || { role: 'assistant', content: '' };
    messages.push(msg);

    const calls = msg.tool_calls || [];
    if (calls.length === 0) {
      return {
        content: (msg.content || '').trim() || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          model: opts.modelId,
        },
      };
    }
    for (const tc of calls) {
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

async function runOpenAiCompatLoop(opts: {
  baseUrl: string;
  apiKey: string;
  modelId: string;
  systemPrompt: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  hasFolder: boolean;
  invokeTool: ToolInvoker;
  thoughts: string[];
  onStatus: (state: RoomStatus['state'], detail: string) => void;
}): Promise<AiRunResult> {
  const endpoint = `${opts.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: opts.systemPrompt },
    ...opts.history.map((h) => ({ role: h.role, content: h.text })),
  ];
  const tools = opts.hasFolder
    ? ROOM_TOOL_SPECS.map((fn) => ({ type: 'function', function: fn }))
    : undefined;
  let promptTokens = 0;
  let completionTokens = 0;
  let totalTokens = 0;

  for (let step = 0; step < 6; step += 1) {
    opts.onStatus('thinking', `${opts.modelId} thinking...`);
    const resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(opts.apiKey ? { Authorization: `Bearer ${opts.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: opts.modelId,
        messages,
        ...(tools ? { tools } : {}),
      }),
    });
    if (!resp.ok) {
      throw new Error(`Model server error (${resp.status}): ${(await resp.text()).slice(0, 240)}`);
    }
    const data = (await resp.json()) as {
      usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      choices?: Array<{
        message?: {
          role: string;
          content?: string;
          tool_calls?: Array<{ id: string; function?: { name: string; arguments?: string } }>;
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
    messages.push(msg);

    const calls = msg.tool_calls || [];
    if (calls.length === 0) {
      return {
        content: (msg.content || '').trim() || 'Done.',
        thoughts: opts.thoughts.join('\n'),
        usage: { promptTokens, completionTokens, totalTokens, model: opts.modelId },
      };
    }
    for (const tc of calls) {
      const name = tc.function?.name || '';
      let args: Record<string, unknown> = {};
      try {
        args = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        args = {};
      }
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
