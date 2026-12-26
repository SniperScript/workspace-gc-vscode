import { execFile, execFileSync, spawn, type ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type {
  AgyQuotaBucket,
  AgyQuotaGroup,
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
  const existing = findAgyBinary();
  if (process.platform === 'win32') {
    if (existing) {
      return `& '${existing.replace(/'/g, "''")}' login`;
    }
    return `$p = Join-Path $env:TEMP 'install-agy.ps1'; Invoke-WebRequest -Uri 'https://antigravity.google/cli/install.ps1' -OutFile $p -UseBasicParsing; & $p; $b = @("$env:LOCALAPPDATA\\agy\\bin\\agy.exe", "$env:USERPROFILE\\.local\\bin\\agy.exe", "$env:USERPROFILE\\.gemini\\antigravity\\bin\\agy.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1; if (-not $b) { $b = (Get-Command agy -ErrorAction SilentlyContinue).Source }; if ($b) { & $b login } else { Write-Host 'agy.exe not found after install' -ForegroundColor Red }`;
  }
  if (existing) {
    return `"${existing}" login`;
  }
  return 'curl -fsSL https://antigravity.google/cli/install.sh | bash && (command -v agy >/dev/null 2>&1 && agy login || "$HOME/.local/bin/agy" login)';
}

function clampPct(n: number): number {
  return Math.max(0, Math.min(100, Math.round(n)));
}

export function formatResetHuman(resetIso?: string, fallbackDesc?: string): string {
  if (resetIso) {
    const targetMs = Date.parse(resetIso);
    if (Number.isFinite(targetMs)) {
      const diffMs = targetMs - Date.now();
      if (diffMs <= 60_000) return 'Resets soon';
      const totalMins = Math.floor(diffMs / 60_000);
      const days = Math.floor(totalMins / (60 * 24));
      const hours = Math.floor((totalMins % (60 * 24)) / 60);
      const mins = totalMins % 60;
      if (days > 0) {
        return hours > 0 ? `Resets in ${days}d ${hours}h` : `Resets in ${days}d`;
      }
      if (hours > 0) {
        return mins > 0 ? `Resets in ${hours}h ${mins}m` : `Resets in ${hours}h`;
      }
      return `Resets in ${mins}m`;
    }
  }
  if (fallbackDesc) {
    const m = fallbackDesc.match(/(\d+\s*day[s]?(?:,\s*\d+\s*hour[s]?)?|\d+\s*hour[s]?(?:,\s*\d+\s*minute[s]?)?|\d+\s*minute[s]?)/i);
    if (m) {
      const compact = m[1]
        .replace(/\s*days?/i, 'd')
        .replace(/\s*hours?/i, 'h')
        .replace(/\s*minutes?/i, 'm')
        .replace(/,\s*/g, ' ');
      return `Resets in ${compact}`;
    }
  }
  return '';
}

function normalizeWindowLabel(windowVal: string, rawName: string): string {
  const w = windowVal.toLowerCase();
  if (w === 'weekly' || /weekly/i.test(rawName)) return 'Weekly limit';
  if (w === '5h' || /five\s*hour|5h/i.test(rawName)) return '5h limit';
  return rawName.replace(/\s*remaining\s*/i, '').trim() || 'Quota limit';
}

/**
 * Strictly parses official `agy usage --json` output without EVER hallucinating
 * top-level wrapper keys (`usage`, `command`, `status`) as fake quota bars.
 */
export function parseAgyUsageJson(parsed: unknown): {
  groups: AgyQuotaGroup[];
  quotas: AgyQuotaBucket[];
} {
  const groups: AgyQuotaGroup[] = [];
  const quotas: AgyQuotaBucket[] = [];
  if (!parsed || typeof parsed !== 'object') return { groups, quotas };

  const root = parsed as Record<string, unknown>;
  const cmd = root.command && typeof root.command === 'object'
    ? (root.command as Record<string, unknown>)
    : null;
  const cmdData = cmd?.data && typeof cmd.data === 'object'
    ? (cmd.data as Record<string, unknown>)
    : null;

  const rawGroups = Array.isArray(cmdData?.groups)
    ? (cmdData!.groups as unknown[])
    : Array.isArray(root.groups)
      ? (root.groups as unknown[])
      : null;

  if (rawGroups) {
    for (const g of rawGroups) {
      if (!g || typeof g !== 'object') continue;
      const gObj = g as Record<string, unknown>;
      const groupName = String(gObj.name || gObj.label || '').trim();
      if (!groupName) continue;
      const groupDesc = typeof gObj.description === 'string' ? gObj.description.trim() : undefined;
      const rawBuckets = Array.isArray(gObj.buckets) ? (gObj.buckets as unknown[]) : [];
      const parsedBuckets: AgyQuotaBucket[] = [];

      for (const b of rawBuckets) {
        if (!b || typeof b !== 'object') continue;
        const bObj = b as Record<string, unknown>;
        const id = String(bObj.id || `${groupName}-${parsedBuckets.length}`);
        const windowStr = String(bObj.window || '');
        const rawName = String(bObj.name || bObj.label || '');
        const label = normalizeWindowLabel(windowStr, rawName);
        const disabled = Boolean(bObj.disabled);
        const desc = typeof bObj.description === 'string' ? bObj.description : undefined;
        const resetsAt = typeof bObj.reset_time === 'string' && bObj.reset_time.trim()
          ? bObj.reset_time.trim()
          : typeof bObj.resets_at === 'string' && bObj.resets_at.trim()
            ? bObj.resets_at.trim()
            : undefined;

        let remainingPercent: number | null = null;
        if (typeof bObj.remaining_fraction === 'number' && Number.isFinite(bObj.remaining_fraction)) {
          remainingPercent = clampPct(bObj.remaining_fraction * 100);
        } else if (typeof bObj.remaining_percent === 'number' && Number.isFinite(bObj.remaining_percent)) {
          remainingPercent = clampPct(bObj.remaining_percent);
        } else if (typeof bObj.remainingPercent === 'number' && Number.isFinite(bObj.remainingPercent)) {
          remainingPercent = clampPct(bObj.remainingPercent);
        }

        const usedPercent = remainingPercent !== null ? clampPct(100 - remainingPercent) : null;
        const resetHuman = disabled ? '' : formatResetHuman(resetsAt, desc);
        const detail = disabled
          ? (remainingPercent !== null ? `${remainingPercent}% left` : 'Paused')
          : `${remainingPercent !== null ? `${remainingPercent}% left` : 'Active'}${resetHuman ? ` · ${resetHuman}` : ''}`;

        const bucket: AgyQuotaBucket = {
          id,
          label,
          window: windowStr || (label.toLowerCase().includes('weekly') ? 'weekly' : '5h'),
          remainingPercent,
          usedPercent,
          disabled,
          detail,
          resetsAt,
          resetHuman,
        };
        parsedBuckets.push(bucket);
        quotas.push(bucket);
      }

      if (parsedBuckets.length > 0) {
        groups.push({ name: groupName, description: groupDesc, buckets: parsedBuckets });
      }
    }
    return { groups, quotas };
  }

  // Fallback: TSV `response` string inside JSON (`Group\tBucket\t86%\t2026-12-29T17:00:50Z`)
  if (typeof root.response === 'string' && root.response.trim()) {
    return parseAgyUsageTsv(root.response);
  }

  return { groups, quotas };
}

export function parseAgyUsageTsv(text: string): {
  groups: AgyQuotaGroup[];
  quotas: AgyQuotaBucket[];
} {
  const byGroup = new Map<string, AgyQuotaBucket[]>();
  const quotas: AgyQuotaBucket[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

  for (const line of lines) {
    const cols = line.split('\t').map((c) => c.trim());
    if (cols.length >= 3) {
      const [groupName, bucketName, valStr, resetIso] = cols;
      const disabled = /disabled/i.test(valStr);
      const pctMatch = valStr.match(/(\d+(?:\.\d+)?)\s*%/);
      const remainingPercent = pctMatch ? clampPct(Number(pctMatch[1])) : disabled ? 100 : null;
      if (remainingPercent === null && !disabled) continue;
      const label = normalizeWindowLabel('', bucketName);
      const resetHuman = disabled ? '' : formatResetHuman(resetIso);
      const bucket: AgyQuotaBucket = {
        id: `${groupName}-${label}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
        label,
        window: /weekly/i.test(label) ? 'weekly' : '5h',
        remainingPercent,
        usedPercent: remainingPercent !== null ? clampPct(100 - remainingPercent) : null,
        disabled,
        detail: `${remainingPercent ?? 0}% left${resetHuman ? ` · ${resetHuman}` : ''}`,
        resetsAt: resetIso || undefined,
        resetHuman,
      };
      if (!byGroup.has(groupName)) byGroup.set(groupName, []);
      byGroup.get(groupName)!.push(bucket);
      quotas.push(bucket);
    }
  }

  const groups: AgyQuotaGroup[] = Array.from(byGroup.entries()).map(([name, buckets]) => ({
    name,
    buckets,
  }));
  return { groups, quotas };
}

let cachedStatus: { ts: number; value: AgyStatusSummary } | null = null;
let cachedModels: { ts: number; value: AiModelDescriptor[] } | null = null;
let inFlightProbe: Promise<AgyStatusSummary> | null = null;

export function clearAgyCaches(): void {
  cachedStatus = null;
  cachedModels = null;
}

/**
 * Synchronous 0ms getter for UI state pushes — NEVER blocks the event loop or spawns `agy`.
 */
export function getCachedAgyStatus(): AgyStatusSummary {
  if (cachedStatus) return cachedStatus.value;
  const bin = findAgyBinary();
  return {
    installed: Boolean(bin),
    binaryPath: bin || '',
    authenticated: false,
    groups: [],
    quotas: [],
    checkedAt: '',
  };
}

export async function probeAgyStatus(force = false): Promise<AgyStatusSummary> {
  if (!force && cachedStatus && Date.now() - cachedStatus.ts < 75_000) {
    return cachedStatus.value;
  }
  if (!force && inFlightProbe) {
    return inFlightProbe;
  }

  const run = async (): Promise<AgyStatusSummary> => {
    const agyBin = findAgyBinary();
    if (!agyBin) {
      const value: AgyStatusSummary = {
        installed: false,
        binaryPath: '',
        authenticated: false,
        groups: [],
        quotas: [],
        checkedAt: new Date().toISOString(),
      };
      cachedStatus = { ts: Date.now(), value };
      return value;
    }

    const loginRes = await execFileAsync(agyBin, ['login', '--status'], 5000);
    const authenticated = loginRes.ok && loginRes.code === 0;
    let groups: AgyQuotaGroup[] = [];
    let quotas: AgyQuotaBucket[] = [];

    if (authenticated) {
      const usageJson = await execFileAsync(agyBin, ['usage', '--json'], 9000);
      if (usageJson.ok && usageJson.stdout.trim()) {
        try {
          const parsed = parseAgyUsageJson(JSON.parse(usageJson.stdout.trim()));
          groups = parsed.groups;
          quotas = parsed.quotas;
        } catch {
          const parsed = parseAgyUsageTsv(usageJson.stdout);
          groups = parsed.groups;
          quotas = parsed.quotas;
        }
      }
      if (groups.length === 0) {
        const usageText = await execFileAsync(agyBin, ['usage'], 8000);
        if (usageText.stdout.trim()) {
          const parsed = parseAgyUsageTsv(usageText.stdout);
          groups = parsed.groups;
          quotas = parsed.quotas;
        }
      }
    }

    const value: AgyStatusSummary = {
      installed: true,
      binaryPath: agyBin,
      authenticated,
      planLabel: authenticated ? 'Google Antigravity' : undefined,
      groups,
      quotas,
      checkedAt: new Date().toISOString(),
    };
    cachedStatus = { ts: Date.now(), value };
    return value;
  };

  inFlightProbe = run().finally(() => {
    inFlightProbe = null;
  });
  return inFlightProbe;
}

export async function discoverAgyCliModels(force = false): Promise<AiModelDescriptor[]> {
  if (!force && cachedModels && Date.now() - cachedModels.ts < 180_000) {
    return cachedModels.value;
  }

  const status = await probeAgyStatus(force);
  if (!status.installed || !status.authenticated) {
    const note = !status.installed
      ? 'Sign in with Google Antigravity CLI to unlock Neon, Carbon, Helium, Hydrogen & synced plan quota'
      : 'Click Sign In with Google (Antigravity) to activate all Antigravity models & live quota';
    const placeholders: AiModelDescriptor[] = [
      {
        id: 'agy-cli:gemini-4-neon-medium',
        provider: 'agy-cli',
        model: 'gemini-4-neon-medium',
        label: 'Gemini Neon (Medium) (AGY)',
        mention: '@neon',
        family: 'Gemini Neon',
        effort: 'medium',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-4-neon-high',
        provider: 'agy-cli',
        model: 'gemini-4-neon-high',
        label: 'Gemini Neon (High) (AGY)',
        mention: '@neon-high',
        family: 'Gemini Neon',
        effort: 'high',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-4-carbon-medium',
        provider: 'agy-cli',
        model: 'gemini-4-carbon-medium',
        label: 'Gemini Carbon (Medium) (AGY)',
        mention: '@carbon',
        family: 'Gemini Carbon',
        effort: 'medium',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-helium-medium',
        provider: 'agy-cli',
        model: 'gemini-helium-medium',
        label: 'Gemini Helium (Medium) (AGY)',
        mention: '@helium',
        family: 'Gemini Helium',
        effort: 'medium',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-hydrogen-medium',
        provider: 'agy-cli',
        model: 'gemini-hydrogen-medium',
        label: 'Gemini Hydrogen (Medium) (AGY)',
        mention: '@hydrogen',
        family: 'Gemini Hydrogen',
        effort: 'medium',
        ready: false,
        note,
      },
      {
        id: 'agy-cli:gemini-pro-orchestrator-neon',
        provider: 'agy-cli',
        model: 'gemini-pro-orchestrator-neon',
        label: 'Orchestrator (Neon) (AGY)',
        mention: '@agy-orchestrator',
        family: 'Orchestrator',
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
    for (const raw of modelsRes.stdout.split(/\n/)) {
      // Strip CLI spinner carriage-return prefixes & ANSI escapes cleanly
      const tail = raw.split('\r').pop() || raw;
      const line = tail.replace(/\x1B\[[0-9;]*[A-Za-z]/g, '').trim();
      if (!line) continue;
      const m = line.match(/^([a-z0-9._-]+)\s{2,}(.+)$/i) || line.match(/^([a-z0-9._-]+)\s+(.+)$/i);
      if (m && /[a-z]/i.test(m[1]) && m[1].includes('-')) {
        parsed.push({ slug: m[1].trim(), name: m[2].trim() });
      }
    }
  }

  const detectAgyEffort = (slug: string, name: string): AiModelDescriptor['effort'] => {
    const s = slug.toLowerCase();
    const n = name.toLowerCase();
    if (s.endsWith('-xhigh') || /\(xhigh\)|\(extra high\)/i.test(n)) return 'xhigh';
    if (s.endsWith('-high') || /\(high\)/i.test(n)) return 'high';
    if (s.endsWith('-medium') || /\(medium\)/i.test(n)) return 'medium';
    if (s.endsWith('-low') || /\(low\)/i.test(n)) return 'low';
    return undefined;
  };

  const detectAgyFamily = (slug: string, name: string): string => {
    const s = slug.toLowerCase();
    if (/orchestrator/i.test(s)) return 'Orchestrator';
    if (/neon/i.test(s)) return 'Gemini Neon';
    if (/carbon/i.test(s)) return 'Gemini Carbon';
    if (/helium/i.test(s)) return 'Gemini Helium';
    if (/hydrogen/i.test(s)) return 'Gemini Hydrogen';
    if (/claude-opus/i.test(s)) return 'Claude Opus';
    if (/claude-sonnet/i.test(s)) return 'Claude Sonnet';
    return name.replace(/\s*\((Low|Medium|High|XHigh|Extra High|Neon|Carbon)\)\s*$/i, '').trim() || slug;
  };

  const buildAgyMention = (slug: string): string => {
    const s = slug.toLowerCase();
    const tierSuffix = /-(xhigh|high|low)$/.exec(s)?.[1] || '';
    const suf = tierSuffix ? `-${tierSuffix}` : '';
    if (/neon/i.test(s) && /orchestrator/i.test(s)) return '@agy-orchestrator';
    if (/orchestrator/i.test(s)) return '@agy-orchestrator-carbon';
    if (/neon/i.test(s)) return `@neon${suf}`;
    if (/carbon/i.test(s)) return `@carbon${suf}`;
    if (/helium/i.test(s)) return `@helium${suf}`;
    if (/hydrogen/i.test(s)) return `@hydrogen${suf}`;
    if (/claude-opus/i.test(s)) return `@claude-opus${suf}`;
    if (/claude-sonnet/i.test(s)) return `@claude-sonnet${suf}`;
    return `@${s.replace(/[^a-z0-9_-]/g, '-')}`;
  };

  const out: AiModelDescriptor[] = [];
  const usedSlugs = new Set<string>();
  const familyOrder = (slug: string): number => {
    const s = slug.toLowerCase();
    if (/orchestrator/i.test(s)) return 40;
    if (/neon/i.test(s)) return 10;
    if (/carbon/i.test(s)) return 20;
    if (/helium/i.test(s)) return 25;
    if (/hydrogen/i.test(s)) return 30;
    if (/claude-opus/i.test(s)) return 50;
    if (/claude-sonnet/i.test(s)) return 60;
    return 90;
  };
  const tierOrder = (slug: string): number => {
    const s = slug.toLowerCase();
    if (s.endsWith('-low')) return 1;
    if (s.endsWith('-medium')) return 2;
    if (s.endsWith('-high')) return 3;
    if (s.endsWith('-xhigh')) return 4;
    if (/neon/i.test(s) && /orchestrator/i.test(s)) return 1;
    return 2;
  };

  if (parsed.length > 0) {
    const sorted = [...parsed].sort(
      (a, b) => familyOrder(a.slug) - familyOrder(b.slug) || tierOrder(a.slug) - tierOrder(b.slug),
    );
    for (const item of sorted) {
      if (usedSlugs.has(item.slug)) continue;
      usedSlugs.add(item.slug);
      out.push({
        id: `agy-cli:${item.slug}`,
        provider: 'agy-cli',
        model: item.slug,
        label: `${item.name} (AGY)`,
        mention: buildAgyMention(item.slug),
        family: detectAgyFamily(item.slug, item.name),
        effort: detectAgyEffort(item.slug, item.name),
        ready: true,
        note: 'Google Antigravity Subscription (Synced across App, Web & VS Code)',
      });
    }
  } else {
    const fullFallbackCatalog: Array<{
      slug: string;
      name: string;
      mention: string;
      family: string;
      effort?: AiModelDescriptor['effort'];
    }> = [
      { slug: 'gemini-4-neon-low', name: 'Gemini Neon (Low)', mention: '@neon-low', family: 'Gemini Neon', effort: 'low' },
      { slug: 'gemini-4-neon-medium', name: 'Gemini Neon (Medium)', mention: '@neon', family: 'Gemini Neon', effort: 'medium' },
      { slug: 'gemini-4-neon-high', name: 'Gemini Neon (High)', mention: '@neon-high', family: 'Gemini Neon', effort: 'high' },
      { slug: 'gemini-4-neon-xhigh', name: 'Gemini Neon (XHigh)', mention: '@neon-xhigh', family: 'Gemini Neon', effort: 'xhigh' },
      { slug: 'gemini-4-carbon-low', name: 'Gemini Carbon (Low)', mention: '@carbon-low', family: 'Gemini Carbon', effort: 'low' },
      { slug: 'gemini-4-carbon-medium', name: 'Gemini Carbon (Medium)', mention: '@carbon', family: 'Gemini Carbon', effort: 'medium' },
      { slug: 'gemini-4-carbon-high', name: 'Gemini Carbon (High)', mention: '@carbon-high', family: 'Gemini Carbon', effort: 'high' },
      { slug: 'gemini-helium-low', name: 'Gemini Helium (Low)', mention: '@helium-low', family: 'Gemini Helium', effort: 'low' },
      { slug: 'gemini-helium-medium', name: 'Gemini Helium (Medium)', mention: '@helium', family: 'Gemini Helium', effort: 'medium' },
      { slug: 'gemini-helium-high', name: 'Gemini Helium (High)', mention: '@helium-high', family: 'Gemini Helium', effort: 'high' },
      { slug: 'gemini-helium-xhigh', name: 'Gemini Helium (XHigh)', mention: '@helium-xhigh', family: 'Gemini Helium', effort: 'xhigh' },
      { slug: 'gemini-hydrogen-low', name: 'Gemini Hydrogen (Low)', mention: '@hydrogen-low', family: 'Gemini Hydrogen', effort: 'low' },
      { slug: 'gemini-hydrogen-medium', name: 'Gemini Hydrogen (Medium)', mention: '@hydrogen', family: 'Gemini Hydrogen', effort: 'medium' },
      { slug: 'gemini-hydrogen-high', name: 'Gemini Hydrogen (High)', mention: '@hydrogen-high', family: 'Gemini Hydrogen', effort: 'high' },
      { slug: 'gemini-hydrogen-xhigh', name: 'Gemini Hydrogen (XHigh)', mention: '@hydrogen-xhigh', family: 'Gemini Hydrogen', effort: 'xhigh' },
      { slug: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', mention: '@agy-orchestrator', family: 'Orchestrator' },
      { slug: 'gemini-pro-orchestrator-carbon', name: 'Orchestrator (Carbon)', mention: '@agy-orchestrator-carbon', family: 'Orchestrator' },
    ];
    for (const fb of fullFallbackCatalog) {
      out.push({
        id: `agy-cli:${fb.slug}`,
        provider: 'agy-cli',
        model: fb.slug,
        label: `${fb.name} (AGY)`,
        mention: fb.mention,
        family: fb.family,
        effort: fb.effort,
        ready: true,
        note: 'Google Antigravity Subscription (Synced across App, Web & VS Code)',
      });
    }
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

// --- Warm Persistent Streaming Session Pool (eliminates cold CLI startup latency!) ---

interface ActiveTurn {
  streamedText: string;
  rawFallbackLines: string[];
  thoughts: string[];
  toolEvents: ToolEventRecord[];
  onDelta?: (delta: string, fullText: string) => void;
  turnTimer?: NodeJS.Timeout | null;
  resetTurnTimer?: () => void;
  abortCleanup?: () => void;
  resolve: (res: AgyRunResult) => void;
  reject: (err: Error) => void;
}

class WarmAgySession {
  private child: ChildProcess | null = null;
  private stdoutBuf = '';
  private stderrBuf = '';
  private conversationId = '';
  private activeTurn: ActiveTurn | null = null;
  private queue: Promise<void> = Promise.resolve();
  private idleTimer: NodeJS.Timeout | null = null;
  private dead = false;

  constructor(
    private readonly agyBin: string,
    private readonly modelSlug: string,
    private readonly cwd: string,
    private readonly skipPermissions: boolean,
    private readonly onClose: () => void,
    initialConversationId = '',
  ) {
    this.conversationId = initialConversationId;
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.dispose(), 8 * 60_000);
  }

  private ensureSpawned(): void {
    if (this.child && !this.dead) return;
    const args = ['--input-format', 'stream-json', '--output-format', 'stream-json'];
    if (this.modelSlug) args.push('--model', this.modelSlug);
    if (this.conversationId) args.push('--conversation', this.conversationId);
    if (this.skipPermissions) args.push('--dangerously-skip-permissions');

    const child = spawn(this.agyBin, args, {
      cwd: this.cwd && fs.existsSync(this.cwd) ? this.cwd : process.cwd(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.dead = false;
    this.stdoutBuf = '';
    this.stderrBuf = '';

    child.stdout?.on('data', (chunk: Buffer) => {
      this.stdoutBuf += String(chunk);
      let nl = this.stdoutBuf.indexOf('\n');
      while (nl >= 0) {
        const line = this.stdoutBuf.slice(0, nl);
        this.stdoutBuf = this.stdoutBuf.slice(nl + 1);
        this.handleLine(line);
        nl = this.stdoutBuf.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      this.stderrBuf += String(chunk);
      this.activeTurn?.resetTurnTimer?.();
    });

    const failTurn = (reason: string) => {
      this.dead = true;
      if (this.activeTurn) {
        const t = this.activeTurn;
        this.activeTurn = null;
        if (t.turnTimer) clearTimeout(t.turnTimer);
        t.abortCleanup?.();
        t.reject(new Error(reason));
      }
      this.onClose();
    };

    child.on('error', (err) => failTurn(`agy persistent session error: ${err.message}`));
    child.on('close', (code) => {
      if (this.stdoutBuf.trim()) this.handleLine(this.stdoutBuf);
      failTurn(this.stderrBuf.trim() || `agy persistent session exited (${code})`);
    });
  }

  private handleLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line) return;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
        this.conversationId = obj.conversation_id;
        return;
      }
      const turn = this.activeTurn;
      if (!turn) return;

      if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
        turn.resetTurnTimer?.();
        const su = obj.step_update as Record<string, unknown>;
        if (typeof su.conversation_id === 'string' && !this.conversationId) {
          this.conversationId = su.conversation_id;
        }
        const deltaStr =
          typeof su.text_delta === 'string' && su.text_delta
            ? su.text_delta
            : su.step_type === 'agent_response' && typeof su.text === 'string' && su.text && !turn.streamedText.endsWith(su.text)
              ? su.text
              : '';
        if (su.step_type === 'agent_response' && deltaStr) {
          turn.streamedText += deltaStr;
          turn.onDelta?.(deltaStr, turn.streamedText);
        } else if (su.step_type === 'tool' && su.state === 'DONE') {
          const info = (su.tool_info && typeof su.tool_info === 'object' ? su.tool_info : {}) as Record<string, unknown>;
          const ok = !info.error;
          const toolName = String(su.tool_name || info.name || 'tool');
          const preview = String(info.output || (info.error ? JSON.stringify(info.error) : '')).slice(0, 160);
          turn.toolEvents.push({ tool: toolName, ok, preview });
          turn.thoughts.push(`${toolName}${ok ? '' : ' (error)'}`);
        }
      } else if (obj.event === 'result' && obj.result && typeof obj.result === 'object') {
        const res = obj.result as Record<string, unknown>;
        if (typeof res.conversation_id === 'string') this.conversationId = res.conversation_id;
        const status = String(res.status || '');
        const finalResp =
          typeof res.response === 'string'
            ? res.response
            : typeof res.text === 'string'
              ? res.text
              : '';
        const errText = typeof res.error === 'string' ? res.error : '';
        let promptTokens = 0;
        let completionTokens = 0;
        let thinkingTokens = 0;
        let totalTokens = 0;
        if (res.usage && typeof res.usage === 'object') {
          const u = res.usage as Record<string, unknown>;
          promptTokens = Number(u.input_tokens || 0);
          completionTokens = Number(u.output_tokens || 0);
          thinkingTokens = Number(u.thinking_tokens || 0);
          totalTokens = Number(u.total_tokens || promptTokens + completionTokens + thinkingTokens);
        }
        if (turn.turnTimer) {
          clearTimeout(turn.turnTimer);
          turn.turnTimer = null;
        }
        turn.abortCleanup?.();
        this.activeTurn = null;
        this.touchIdle();
        if (status && status !== 'SUCCESS') {
          turn.reject(new Error(errText || `Antigravity CLI returned ${status}`));
          return;
        }
        const resolvedText = (finalResp || turn.streamedText || turn.rawFallbackLines.join('\n')).trim();
        if (!resolvedText && turn.toolEvents.length === 0) {
          turn.reject(new Error('Antigravity CLI returned an empty response. Retrying...'));
          return;
        }
        turn.resolve({
          content: resolvedText || 'Completed requested actions.',
          thoughts: turn.thoughts.join('\n') || `Warm Antigravity CLI session (${this.modelSlug || 'default'})`,
          conversationId: this.conversationId,
          toolEvents: turn.toolEvents,
          usage: {
            promptTokens,
            completionTokens,
            thinkingTokens,
            totalTokens,
            model: this.modelSlug || 'antigravity',
          },
        });
      }
    } catch {
      if (this.activeTurn && !line.startsWith('{') && !/^\[?(?:INFO|DEBUG|WARN)/i.test(line)) {
        this.activeTurn.rawFallbackLines.push(line);
      }
    }
  }

  sendTurn(
    prompt: string,
    onDelta?: (delta: string, fullText: string) => void,
    signal?: AbortSignal,
  ): Promise<AgyRunResult> {
    const run = async (): Promise<AgyRunResult> => {
      if (signal?.aborted) {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        throw err;
      }
      this.ensureSpawned();
      if (!this.child?.stdin?.writable) {
        throw new Error('Warm agy session stdin unavailable');
      }
      this.touchIdle();
      return new Promise<AgyRunResult>((resolve, reject) => {
        const turn: ActiveTurn = {
          streamedText: '',
          rawFallbackLines: [],
          thoughts: [],
          toolEvents: [],
          onDelta,
          turnTimer: null,
          resolve,
          reject,
        };
        const resetTurnTimer = () => {
          if (turn.turnTimer) clearTimeout(turn.turnTimer);
          turn.turnTimer = setTimeout(() => {
            if (this.activeTurn === turn) {
              this.activeTurn = null;
              turn.abortCleanup?.();
              this.dispose();
              reject(new Error('Antigravity CLI turn timed out after 180s of inactivity.'));
            }
          }, 180_000);
        };
        const onAbort = () => {
          if (this.activeTurn === turn) {
            if (turn.turnTimer) clearTimeout(turn.turnTimer);
            this.activeTurn = null;
            this.dispose();
            const err = new Error('Stopped by user');
            err.name = 'AbortError';
            reject(err);
          }
        };
        if (signal) {
          signal.addEventListener('abort', onAbort, { once: true });
          turn.abortCleanup = () => signal.removeEventListener('abort', onAbort);
        }
        turn.resetTurnTimer = resetTurnTimer;
        resetTurnTimer();
        this.activeTurn = turn;
        const payload = JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n';
        this.child!.stdin!.write(payload, 'utf8', (err) => {
          if (err && this.activeTurn === turn) {
            if (turn.turnTimer) clearTimeout(turn.turnTimer);
            turn.abortCleanup?.();
            this.activeTurn = null;
            turn.reject(err);
          }
        });
      });
    };

    const next = this.queue.then(run, run);
    this.queue = next.then(() => undefined, () => undefined);
    return next;
  }

  dispose(): void {
    this.dead = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.child) {
      try {
        this.child.stdin?.end();
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
    this.onClose();
  }
}

const warmSessions = new Map<string, WarmAgySession>();

export function disposeAgySessions(): void {
  for (const s of [...warmSessions.values()]) {
    s.dispose();
  }
  warmSessions.clear();
}

async function runAgyOneShot(opts: {
  agyBin: string;
  modelSlug?: string;
  cwd?: string;
  prompt: string;
  resumeConversationId?: string;
  skipPermissions?: boolean;
  onDelta?: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
  useStdinStream?: boolean;
}): Promise<AgyRunResult> {
  if (opts.signal?.aborted) {
    const err = new Error('Stopped by user');
    err.name = 'AbortError';
    throw err;
  }
  const useStdin = opts.useStdinStream !== false;
  const safeCliPrompt = opts.prompt.length > 14_000 ? opts.prompt.slice(-14_000) : opts.prompt;
  const args = useStdin
    ? ['--input-format', 'stream-json', '--output-format', 'stream-json']
    : ['-p', safeCliPrompt, '--output-format', 'stream-json'];
  if (opts.modelSlug) args.push('--model', opts.modelSlug);
  if (opts.resumeConversationId) args.push('--conversation', opts.resumeConversationId);
  if (opts.skipPermissions) args.push('--dangerously-skip-permissions');

  return new Promise<AgyRunResult>((resolve, reject) => {
    const child = spawn(opts.agyBin, args, {
      cwd: opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : process.cwd(),
      stdio: [useStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });

    let settled = false;
    let stdoutBuf = '';
    let stderrBuf = '';
    let streamedText = '';
    const rawFallbackLines: string[] = [];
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
    let inactivityTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (inactivityTimer) {
        clearTimeout(inactivityTimer);
        inactivityTimer = null;
      }
      if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
    };

    const doneResolve = (val: AgyRunResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };

    const doneReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const resetTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        doneReject(new Error('Antigravity CLI timed out after 180s of inactivity.'));
      }, 180_000);
    };

    const onAbort = () => {
      try { child.kill(); } catch { /* ignore */ }
      const err = new Error('Stopped by user');
      err.name = 'AbortError';
      doneReject(err);
    };
    if (opts.signal) opts.signal.addEventListener('abort', onAbort, { once: true });
    resetTimer();

    if (useStdin && child.stdin?.writable) {
      const payload = JSON.stringify({ event: 'user', message: { content: opts.prompt } }) + '\n';
      child.stdin.write(payload, 'utf8', () => {
        try { child.stdin?.end(); } catch { /* ignore */ }
      });
    }

    const processLine = (rawLine: string) => {
      const line = rawLine.trim();
      if (!line) return;
      resetTimer();
      try {
        const obj = JSON.parse(line) as Record<string, unknown>;
        if (obj.event === 'init' && typeof obj.conversation_id === 'string') {
          conversationId = obj.conversation_id;
        } else if (obj.event === 'step_update' && obj.step_update && typeof obj.step_update === 'object') {
          const su = obj.step_update as Record<string, unknown>;
          if (typeof su.conversation_id === 'string' && !conversationId) {
            conversationId = su.conversation_id;
          }
          const deltaStr =
            typeof su.text_delta === 'string' && su.text_delta
              ? su.text_delta
              : su.step_type === 'agent_response' && typeof su.text === 'string' && su.text && !streamedText.endsWith(su.text)
                ? su.text
                : '';
          if (su.step_type === 'agent_response' && deltaStr) {
            streamedText += deltaStr;
            opts.onDelta?.(deltaStr, streamedText);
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
          else if (typeof res.text === 'string') finalResponse = res.text;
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
        if (!line.startsWith('{') && !/^\[?(?:INFO|DEBUG|WARN)/i.test(line)) {
          rawFallbackLines.push(line);
        }
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => {
      stdoutBuf += String(chunk);
      let nl = stdoutBuf.indexOf('\n');
      while (nl >= 0) {
        const line = stdoutBuf.slice(0, nl);
        stdoutBuf = stdoutBuf.slice(nl + 1);
        processLine(line);
        nl = stdoutBuf.indexOf('\n');
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrBuf += String(chunk);
      resetTimer();
    });

    child.on('error', (err) => {
      doneReject(new Error(`Failed to launch agy CLI: ${err.message}`));
    });

    child.on('close', (code) => {
      if (stdoutBuf.trim()) processLine(stdoutBuf);
      if (finalStatus && finalStatus !== 'SUCCESS') {
        doneReject(new Error(finalError || `Antigravity CLI exited with status ${finalStatus}`));
        return;
      }
      const content = (finalResponse || streamedText || rawFallbackLines.join('\n')).trim();
      if (code !== 0 && !content) {
        doneReject(new Error(finalError || stderrBuf.trim() || `Antigravity CLI exited (${code})`));
        return;
      }
      if (!content && toolEvents.length === 0) {
        doneReject(new Error(finalError || stderrBuf.trim() || 'Antigravity CLI returned an empty reply.'));
        return;
      }
      doneResolve({
        content: content || 'Completed requested actions.',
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

export async function runAgyCliTurn(opts: {
  agyBin: string;
  modelSlug?: string;
  cwd?: string;
  prompt: string;
  sessionScope?: string;
  resumeConversationId?: string;
  skipPermissions?: boolean;
  onDelta?: (delta: string, fullText: string) => void;
  signal?: AbortSignal;
}): Promise<AgyRunResult> {
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : process.cwd();
  const scope = opts.sessionScope || 'default';
  const key = `${scope}|${opts.modelSlug || 'default'}|${cwd}|${opts.skipPermissions ? '1' : '0'}`;

  let session = warmSessions.get(key);
  if (!session) {
    session = new WarmAgySession(
      opts.agyBin,
      opts.modelSlug || '',
      cwd,
      Boolean(opts.skipPermissions),
      () => {
        if (warmSessions.get(key) === session) warmSessions.delete(key);
      },
      opts.resumeConversationId || '',
    );
    warmSessions.set(key, session);
  }

  try {
    return await session.sendTurn(opts.prompt, opts.onDelta, opts.signal);
  } catch (err) {
    session.dispose();
    warmSessions.delete(key);
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      throw err;
    }
    try {
      return await runAgyOneShot({ ...opts, cwd, useStdinStream: true });
    } catch (err2) {
      if (opts.signal?.aborted || (err2 instanceof Error && err2.name === 'AbortError')) {
        throw err2;
      }
      // Final compatibility fallback for older agy versions without --input-format stream-json
      return runAgyOneShot({ ...opts, cwd, useStdinStream: false });
    }
  }
}
