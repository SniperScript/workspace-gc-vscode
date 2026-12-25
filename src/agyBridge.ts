import { execFile, execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  AgyQuotaBucket,
  AgyStatusSummary,
  AiModelDescriptor,
  ToolEventRecord,
} from './types';

function execFileAsync(
  bin: string,
  args: string[],
  timeoutMs: number,
): Promise<{ ok: boolean; stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const code = typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number'
            ? Number((err as { code: number }).code)
            : 1;
          resolve({
            ok: false,
            stdout: String(stdout || ''),
            stderr: String(stderr || err.message || ''),
            code,
          });
          return;
        }
        resolve({
          ok: true,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          code: 0,
        });
      },
    );
  });
}

export function findAgyBinary(): string | null {
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', exe),
    path.join(os.homedir(), '.gemini', 'antigravity', 'bin', exe),
    path.join(os.homedir(), '.npm-global', 'bin', exe),
  ];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    candidates.unshift(path.join(process.env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
  }
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['agy'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(/\r?\n/)[0];
    if (out && fs.existsSync(out)) return out;
  } catch {
    // not installed
  }
  return null;
}

export function getAgyInstallCommand(): string {
  if (process.platform === 'win32') {
    return 'powershell -NoExit -Command "irm https://antigravity.google/cli/install.ps1 | iex; & \\"$env:LOCALAPPDATA\\agy\\bin\\agy.exe\\" login"';
  }
  return 'curl -fsSL https://antigravity.google/cli/install.sh | bash && "$HOME/.local/bin/agy" login';
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n * 10) / 10));
}

function parseQuotasFromJson(parsed: unknown): AgyQuotaBucket[] {
  const out: AgyQuotaBucket[] = [];
  const list = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>).quotas ||
        (parsed as Record<string, unknown>).limits ||
        (parsed as Record<string, unknown>).buckets ||
        (parsed as Record<string, unknown>).groups ||
        (parsed as Record<string, unknown>).models ||
        null
      : null;

  const pushObj = (obj: Record<string, unknown>, fallbackLabel: string) => {
    const label = String(obj.label || obj.name || obj.group || obj.model || obj.bucket || fallbackLabel).trim();
    if (!label) return;
    let remainingPercent: number | null = null;
    let usedPercent: number | null = null;

    if (typeof obj.remaining_percent === 'number') remainingPercent = clampPct(obj.remaining_percent);
    else if (typeof obj.remainingPercent === 'number') remainingPercent = clampPct(obj.remainingPercent);
    else if (typeof obj.remaining_pct === 'number') remainingPercent = clampPct(obj.remaining_pct);
    else if (typeof obj.percent_remaining === 'number') remainingPercent = clampPct(obj.percent_remaining);

    if (typeof obj.used_percent === 'number') usedPercent = clampPct(obj.used_percent);
    else if (typeof obj.usedPercent === 'number') usedPercent = clampPct(obj.usedPercent);
    else if (typeof obj.percent_used === 'number') usedPercent = clampPct(obj.percent_used);

    const remainingNum =
      typeof obj.remaining === 'number'
        ? obj.remaining
        : typeof obj.left === 'number'
          ? obj.left
          : null;
    const limitNum =
      typeof obj.limit === 'number'
        ? obj.limit
        : typeof obj.total === 'number'
          ? obj.total
          : null;
    const usedNum = typeof obj.used === 'number' ? obj.used : null;

    if (remainingPercent === null && remainingNum !== null && limitNum && limitNum > 0) {
      remainingPercent = clampPct((remainingNum / limitNum) * 100);
    }
    if (remainingPercent === null && usedNum !== null && limitNum && limitNum > 0) {
      usedPercent = clampPct((usedNum / limitNum) * 100);
      remainingPercent = clampPct(100 - usedPercent);
    }
    if (remainingPercent === null && usedPercent !== null) {
      remainingPercent = clampPct(100 - usedPercent);
    }
    if (usedPercent === null && remainingPercent !== null) {
      usedPercent = clampPct(100 - remainingPercent);
    }

    const resetsAt = String(obj.resets_at || obj.resetsAt || obj.reset || obj.reset_time || '').trim() || undefined;
    const detailParts: string[] = [];
    if (typeof obj.window === 'string' && obj.window) detailParts.push(obj.window);
    if (remainingPercent !== null) detailParts.push(`${remainingPercent}% left`);
    else if (remainingNum !== null && limitNum) detailParts.push(`${remainingNum}/${limitNum} left`);
    if (resetsAt) detailParts.push(`resets ${resetsAt}`);

    out.push({
      label,
      remainingPercent,
      usedPercent,
      detail: detailParts.join(' · ') || 'Active plan quota',
      resetsAt,
    });
  };

  if (Array.isArray(list)) {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (item && typeof item === 'object') {
        pushObj(item as Record<string, unknown>, `Quota ${i + 1}`);
      }
    }
  } else if (list && typeof list === 'object') {
    for (const [k, v] of Object.entries(list as Record<string, unknown>)) {
      if (v && typeof v === 'object') {
        pushObj(v as Record<string, unknown>, k);
      }
    }
  } else if (parsed && typeof parsed === 'object') {
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        pushObj(v as Record<string, unknown>, k);
      }
    }
  }

  return out;
}

function parseQuotasFromText(text: string): AgyQuotaBucket[] {
  const out: AgyQuotaBucket[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const pctMatch = line.match(/(\d+(?:\.\d+)?)\s*%/);
    if (!pctMatch) continue;
    const pct = clampPct(Number(pctMatch[1]));
    const isUsed = /\bused\b/i.test(line);
    const label = line
      .split(/\s{2,}|\t|\|/)[0]
      .replace(/(\d+(?:\.\d+)?)\s*%.*/, '')
      .trim()
      .slice(0, 48);
    if (!label) continue;
    const remainingPercent = isUsed ? clampPct(100 - pct) : pct;
    const usedPercent = isUsed ? pct : clampPct(100 - pct);
    const resetMatch = line.match(/reset[s]?\s*(?:in|at)?\s*[:\-]?\s*([A-Za-z0-9: ,/-]+)/i);
    const resetsAt = resetMatch ? resetMatch[1].trim().slice(0, 32) : undefined;
    out.push({
      label,
      remainingPercent,
      usedPercent,
      detail: `${remainingPercent}% left${resetsAt ? ` · resets ${resetsAt}` : ''}`,
      resetsAt,
    });
  }
  return out;
}

let cachedStatus: { ts: number; value: AgyStatusSummary } | null = null;
let cachedModels: { ts: number; value: AiModelDescriptor[] } | null = null;

export function clearAgyCaches(): void {
  cachedStatus = null;
  cachedModels = null;
}

export async function probeAgyStatus(force = false): Promise<AgyStatusSummary> {
  if (!force && cachedStatus && Date.now() - cachedStatus.ts < 45_000) {
    return cachedStatus.value;
  }

  const agyBin = findAgyBinary();
  if (!agyBin) {
    const value: AgyStatusSummary = {
      installed: false,
      binaryPath: '',
      authenticated: false,
      quotas: [],
      checkedAt: new Date().toISOString(),
    };
    cachedStatus = { ts: Date.now(), value };
    return value;
  }

  const loginRes = await execFileAsync(agyBin, ['login', '--status'], 4500);
  const authenticated = loginRes.ok && loginRes.code === 0;
  let quotas: AgyQuotaBucket[] = [];

  if (authenticated) {
    const usageJson = await execFileAsync(agyBin, ['usage', '--json'], 7000);
    if (usageJson.ok && usageJson.stdout.trim()) {
      try {
        quotas = parseQuotasFromJson(JSON.parse(usageJson.stdout.trim()));
      } catch {
        quotas = parseQuotasFromText(usageJson.stdout);
      }
    }
    if (quotas.length === 0) {
      const usageText = await execFileAsync(agyBin, ['usage'], 7000);
      if (usageText.stdout.trim()) {
        quotas = parseQuotasFromText(usageText.stdout);
      }
    }
  }

  const value: AgyStatusSummary = {
    installed: true,
    binaryPath: agyBin,
    authenticated,
    quotas,
    checkedAt: new Date().toISOString(),
  };
  cachedStatus = { ts: Date.now(), value };
  return value;
}

export async function discoverAgyCliModels(force = false): Promise<AiModelDescriptor[]> {
  if (!force && cachedModels && Date.now() - cachedModels.ts < 180_000) {
    return cachedModels.value;
  }

  const status = await probeAgyStatus(force);
  if (!status.installed || !status.authenticated) {
    const note = !status.installed
      ? 'Install & sign in Antigravity CLI to use your Pro/Ultra Neon & Carbon models'
      : 'Click Sign In to Antigravity Account to activate Neon, Carbon & plan quota';
    const placeholders: AiModelDescriptor[] = [
      {
        id: 'agy-cli:gemini-4-neon-high',
        provider: 'agy-cli',
        model: 'gemini-4-neon-high',
        label: 'Gemini Neon (Antigravity)',
        mention: '@neon',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-4-carbon-high',
        provider: 'agy-cli',
        model: 'gemini-4-carbon-high',
        label: 'Gemini Carbon (Antigravity)',
        mention: '@carbon',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-pro-orchestrator-neon',
        provider: 'agy-cli',
        model: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon)',
        mention: '@agy-orchestrator',
        ready: false,
        note,
      },
    ];
    cachedModels = { ts: Date.now(), value: placeholders };
    return placeholders;
  }

  const modelsRes = await execFileAsync(status.binaryPath, ['models'], 6000);
  const parsed: Array<{ slug: string; name: string }> = [];
  if (modelsRes.stdout.trim()) {
    for (const raw of modelsRes.stdout.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line) continue;
      const m = line.match(/^([a-z0-9._-]+)\s{2,}(.+)$/i) || line.match(/^([a-z0-9._-]+)\s+(.+)$/i);
      if (m && /[a-z]/i.test(m[1]) && m[1].includes('-')) {
        parsed.push({ slug: m[1].trim(), name: m[2].trim() });
      }
    }
  }

  const out: AiModelDescriptor[] = [];
  const usedSlugs = new Set<string>();
  const addCurated = (
    matchFn: (slug: string) => boolean,
    fallbackSlug: string,
    fallbackLabel: string,
    mention: string,
  ) => {
    const found = parsed.find((p) => matchFn(p.slug) && !usedSlugs.has(p.slug));
    const slug = found ? found.slug : fallbackSlug;
    const label = found ? `${found.name} (AGY)` : fallbackLabel;
    if (usedSlugs.has(slug)) return;
    usedSlugs.add(slug);
    out.push({
      id: `agy-cli:${slug}`,
      provider: 'agy-cli',
      model: slug,
      label,
      mention,
      ready: true,
      note: 'Google Antigravity Subscription (Your plan quota)',
    });
  };

  if (parsed.length > 0) {
    addCurated((s) => /^gemini-4-neon-high$/i.test(s) || /neon.*high/i.test(s) || /neon/i.test(s), 'gemini-4-neon-high', 'Gemini Neon (High)', '@neon');
    addCurated((s) => /^gemini-4-carbon-high$/i.test(s) || /carbon.*high/i.test(s) || /carbon/i.test(s), 'gemini-4-carbon-high', 'Gemini Carbon (High)', '@carbon');
    addCurated((s) => /^gemini-helium-high$/i.test(s) || /helium.*high/i.test(s) || /helium/i.test(s), 'gemini-helium-high', 'Gemini Helium (High)', '@helium');
    addCurated((s) => /^gemini-4-hydrogen-medium$/i.test(s) || /hydrogen/i.test(s), 'gemini-4-hydrogen-medium', 'Gemini Hydrogen', '@hydrogen');
    addCurated((s) => /^gemini-pro-orchestrator-neon$/i.test(s) || /orchestrator/i.test(s), 'gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', '@agy-orchestrator');
    for (const extra of parsed) {
      if (out.length >= 8) break;
      if (usedSlugs.has(extra.slug)) continue;
      if (/3\.8-flash|3\.1-pro|claude/i.test(extra.slug)) {
        usedSlugs.add(extra.slug);
        out.push({
          id: `agy-cli:${extra.slug}`,
          provider: 'agy-cli',
          model: extra.slug,
          label: `${extra.name} (AGY)`,
          mention: `@${extra.slug.replace(/[^a-zA-Z0-9_-]/g, '-').toLowerCase()}`,
          ready: true,
          note: 'Google Antigravity Subscription (Your plan quota)',
        });
      }
    }
  } else {
    addCurated(() => true, 'gemini-4-neon-high', 'Gemini Neon (High)', '@neon');
    addCurated(() => false, 'gemini-4-carbon-high', 'Gemini Carbon (High)', '@carbon');
    addCurated(() => false, 'gemini-pro-orchestrator-neon', 'Orchestrator (Neon)', '@agy-orchestrator');
  }

  cachedModels = { ts: Date.now(), value: out };
  return out;
}

export interface AgyRunResult {
  content: string;
  thoughts: string;
  conversationId: string;
  toolEvents: ToolEventRecord[];
  usage: {
    promptTokens: number;
    completionTokens: number;
    thinkingTokens: number;
    totalTokens: number;
    model: string;
  };
}

export async function runAgyCliTurn(opts: {
  agyBin: string;
  modelSlug?: string;
  cwd?: string;
  prompt: string;
  resumeConversationId?: string;
  skipPermissions?: boolean;
  onDelta?: (delta: string, fullText: string) => void;
}): Promise<AgyRunResult> {
  const args = ['-p', opts.prompt, '--output-format', 'stream-json'];
  if (opts.modelSlug) args.push('--model', opts.modelSlug);
  if (opts.resumeConversationId) args.push('--conversation', opts.resumeConversationId);
  if (opts.skipPermissions) args.push('--dangerously-skip-permissions');

  return new Promise<AgyRunResult>((resolve, reject) => {
    const child = spawn(opts.agyBin, args, {
      cwd: opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrBuf = '';
    let streamedText = '';
    let finalResponse = '';
    let conversationId = opts.resumeConversationId || '';
    let finalError = '';
    let finalStatus = '';
    const thoughts: string[] = [];
    const toolEvents: ToolEventRecord[] = [];
    let promptTokens = 0;
    let completionTokens = 0;
    let thinkingTokens = 0;
    let totalTokens = 0;

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
          conversationId = obj.conversation_id;
        } else if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
          const su = obj.step_update as Record<string, unknown>;
          if (typeof su.conversation_id === 'string' && !conversationId) {
            conversationId = su.conversation_id;
          }
          if (su.step_type === 'agent_response' && typeof su.text_delta === 'string' && su.text_delta) {
            streamedText += su.text_delta;
            opts.onDelta?.(su.text_delta, streamedText);
          } else if (su.step_type === 'tool' && su.state === 'DONE') {
            const info = (su.tool_info && typeof su.tool_info === 'object'
              ? su.tool_info
              : {}) as Record<string, unknown>;
            const ok = !info.error;
            const toolName = String(su.tool_name || info.name || 'tool');
            const preview = String(info.output || (info.error ? JSON.stringify(info.error) : '')).slice(0, 160);
            toolEvents.push({ tool: toolName, ok, preview });
            thoughts.push(`${toolName}${ok ? '' : ' (error)'}`);
          }
        } else if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
          const res = obj.result as Record<string, unknown>;
          if (typeof res.conversation_id === 'string') conversationId = res.conversation_id;
          if (typeof res.status === 'string') finalStatus = res.status;
          if (typeof res.response === 'string') finalResponse = res.response;
          if (typeof res.error === 'string') finalError = res.error;
          if (res.usage && typeof res.usage === 'object') {
            const u = res.usage as Record<string, unknown>;
            promptTokens = Number(u.input_tokens || 0);
            completionTokens = Number(u.output_tokens || 0);
            thinkingTokens = Number(u.thinking_tokens || 0);
            totalTokens = Number(u.total_tokens || promptTokens + completionTokens + thinkingTokens);
          }
        }
      } catch {
        // ignore non-JSON diagnostic lines
      }
    };

    child.stdout.on('data', (chunk: Buffer) => {
      stdoutBuf += String(chunk);
      let nl = stdoutBuf.indexOf('\n');
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        processLine(line);
        nl = stdoutBuf.indexOf('\n');
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf += String(chunk);
    });

    child.on('error', (err) => {
      reject(new Error(`Failed to launch agy CLI: ${err.message}`));
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      if (finalStatus && finalStatus !== 'SUCCESS') {
        reject(new Error(finalError || `Antigravity CLI exited with status ${finalStatus}`));
        return;
      }
      if (code !== 0 && !finalResponse && !streamedText) {
        reject(new Error(finalError || stderrBuf.trim() || `Antigravity CLI exited (${code})`));
        return;
      }
      const content = (finalResponse || streamedText).trim() || 'Done.';
      resolve({
        content,
        thoughts: thoughts.join('\n') || `Executed via Antigravity CLI (${opts.modelSlug || 'default'})`,
        conversationId,
        toolEvents,
        usage: {
          promptTokens,
          completionTokens,
          thinkingTokens,
          totalTokens,
          model: opts.modelSlug || 'antigravity',
        },
      });
    });
  });
}
