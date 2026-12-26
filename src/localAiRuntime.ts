import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface DetectedLocalModel {
  name: string;
  path: string;
  runtime: 'gguf' | 'ollama';
  source: string;
  sizeBytes: number;
  sizeLabel: string;
  quantization: string;
  usable: boolean;
  score: number;
}

export interface LocalAiRuntimeStatus {
  running: boolean;
  url: string;
  binaryPath: string;
  ollamaInstalled: boolean;
  modelPath: string;
  modelName: string;
  parallelSlots: number;
  detectedModels: DetectedLocalModel[];
}

const UNUSABLE_MODEL_RE =
  /(?:mmproj|embed(?:ding)?|bge-|rerank|whisper|clip|vae|vision[-_]?proj|tts|bark|kokoro|all-minilm|snowflake-arctic-embed)/i;

export function isUsableChatModelName(name: string): boolean {
  const clean = String(name || '').trim();
  if (!clean) return false;
  return !UNUSABLE_MODEL_RE.test(clean);
}

function formatSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function extractQuantization(fileName: string): string {
  const m = fileName.match(/\b(IQ[1-4]_[A-Z0-9_]+|Q[2-8]_[0-9A-Z_]+|F16|BF16|FP16)\b/i);
  return m ? m[1].toUpperCase() : '';
}

function scoreLocalModel(name: string, sizeBytes: number): number {
  let s = 0;
  if (/coder|code|starcoder|codellama|deepseek-coder|qwen.*coder/i.test(name)) s += 120;
  if (/qwen|deepseek|llama-?3|mistral|gemma|phi-?[34]/i.test(name)) s += 45;
  if (/instruct|chat/i.test(name)) s += 20;
  if (/7b|8b|9b|14b/i.test(name)) s += 25;
  else if (/3b|4b/i.test(name)) s += 12;
  // Prefer realistic quantized chat models (~1.5 GB - 24 GB)
  const gb = sizeBytes / (1024 * 1024 * 1024);
  if (gb >= 1.2 && gb <= 24) s += 15;
  return s;
}

function hasValidGgufMagic(filePath: string): boolean {
  let fd = -1;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(4);
    const bytesRead = fs.readSync(fd, buf, 0, 4, 0);
    return bytesRead === 4 && buf.toString('ascii') === 'GGUF';
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function resolveBin(name: string, extraPaths: string[]): string | null {
  for (const c of extraPaths) {
    try {
      if (c && fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .trim()
      .split(/\r?\n/)[0];
    if (out && fs.existsSync(out)) return out;
  } catch {
    // not on PATH
  }
  return null;
}

export function findLlamaServerBinary(): string | null {
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, '.local', 'bin', exe),
          path.join(home, 'AppData', 'Local', 'llama.cpp', exe),
          path.join(home, 'AppData', 'Local', 'Programs', 'llama.cpp', exe),
          path.join('C:', 'llama.cpp', exe),
        ]
      : [
          path.join(home, '.local', 'bin', exe),
          path.join(home, '.local', 'share', 'llama-cpp', exe),
          '/usr/local/bin/llama-server',
          '/opt/homebrew/bin/llama-server',
          '/usr/bin/llama-server',
        ];
  return resolveBin('llama-server', candidates);
}

export function findOllamaBinary(): string | null {
  const exe = process.platform === 'win32' ? 'ollama.exe' : 'ollama';
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [path.join(home, 'AppData', 'Local', 'Programs', 'Ollama', exe)]
      : ['/usr/local/bin/ollama', '/usr/bin/ollama', '/opt/homebrew/bin/ollama', path.join(home, '.local', 'bin', exe)];
  return resolveBin('ollama', candidates);
}

function getStandardGgufSearchRoots(extraDirs: string[] = []): Array<{ dir: string; source: string; maxDepth: number }> {
  const home = os.homedir();
  const roots: Array<{ dir: string; source: string; maxDepth: number }> = [
    { dir: path.join(home, '.local', 'share', 'workspace-gc-models'), source: 'Workspace', maxDepth: 2 },
    { dir: path.join(home, '.cache', 'lm-studio', 'models'), source: 'LM Studio', maxDepth: 4 },
    { dir: path.join(home, '.lmstudio', 'models'), source: 'LM Studio', maxDepth: 4 },
    { dir: path.join(home, '.cache', 'huggingface', 'hub'), source: 'HuggingFace', maxDepth: 4 },
    { dir: path.join(home, '.local', 'share', 'nomic.ai', 'GPT4All'), source: 'GPT4All', maxDepth: 2 },
    { dir: path.join(home, 'jan', 'models'), source: 'Jan', maxDepth: 3 },
    { dir: path.join(home, '.config', 'jan', 'models'), source: 'Jan', maxDepth: 3 },
    { dir: path.join(home, 'models'), source: 'Models', maxDepth: 3 },
    { dir: path.join(home, 'Models'), source: 'Models', maxDepth: 3 },
    { dir: path.join(home, 'Documents', 'models'), source: 'Models', maxDepth: 3 },
    { dir: path.join(home, 'Downloads'), source: 'Downloads', maxDepth: 1 },
  ];
  if (process.platform === 'win32') {
    roots.push(
      { dir: path.join(home, 'AppData', 'Local', 'nomic.ai', 'GPT4All'), source: 'GPT4All', maxDepth: 2 },
      { dir: path.join(home, 'AppData', 'Local', 'llama.cpp', 'models'), source: 'llama.cpp', maxDepth: 2 },
      { dir: 'C:\\models', source: 'Models', maxDepth: 2 },
    );
  } else if (process.platform === 'darwin') {
    roots.push({
      dir: path.join(home, 'Library', 'Application Support', 'nomic.ai', 'GPT4All'),
      source: 'GPT4All',
      maxDepth: 2,
    });
  }
  for (const extra of extraDirs) {
    const clean = String(extra || '').trim();
    if (clean) roots.unshift({ dir: clean, source: 'Custom', maxDepth: 4 });
  }
  return roots;
}

/**
 * Scans standard local AI directories across Linux/Windows/macOS for usable `.gguf` chat/coding models.
 * Verifies real GGUF magic header and filters out adapters (`mmproj`), embeddings, and corrupt/tiny files.
 */
export function discoverLocalGgufModels(options?: {
  extraDirs?: string[];
  onlyExtraDirs?: boolean;
  minBytes?: number;
  hasRuntime?: boolean;
}): DetectedLocalModel[] {
  const minBytes = options?.minBytes ?? 40 * 1024 * 1024; // 40 MB minimum for real GGUF models
  const hasLlamaBin = options?.hasRuntime ?? Boolean(findLlamaServerBinary());
  const roots = options?.onlyExtraDirs
    ? (options.extraDirs || []).filter(Boolean).map((d) => ({ dir: d, source: 'Custom', maxDepth: 4 }))
    : getStandardGgufSearchRoots(options?.extraDirs);

  const seenRealPaths = new Set<string>();
  const found: DetectedLocalModel[] = [];
  const skipDirs = new Set(['node_modules', '.git', 'blobs']);

  const walk = (dir: string, source: string, depth: number, maxDepth: number) => {
    if (depth > maxDepth || found.length >= 24) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (found.length >= 24) break;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!skipDirs.has(ent.name)) {
          walk(full, source, depth + 1, maxDepth);
        }
        continue;
      }
      if (!ent.name.toLowerCase().endsWith('.gguf')) continue;
      if (!isUsableChatModelName(ent.name)) continue;
      let real = full;
      let st: fs.Stats;
      try {
        real = fs.realpathSync(full);
        st = fs.statSync(real);
      } catch {
        continue;
      }
      if (!st.isFile() || st.size < minBytes) continue;
      if (seenRealPaths.has(real)) continue;
      if (!hasValidGgufMagic(real)) continue;
      seenRealPaths.add(real);
      const baseName = path.basename(ent.name, path.extname(ent.name));
      found.push({
        name: baseName,
        path: real,
        runtime: 'gguf',
        source,
        sizeBytes: st.size,
        sizeLabel: formatSize(st.size),
        quantization: extractQuantization(ent.name),
        usable: hasLlamaBin,
        score: scoreLocalModel(baseName, st.size),
      });
    }
  };

  for (const r of roots) {
    if (fs.existsSync(r.dir)) {
      walk(r.dir, r.source, 0, r.maxDepth);
    }
  }

  found.sort((a, b) => b.score - a.score || b.sizeBytes - a.sizeBytes);
  return found;
}

let cachedOllamaCli: { ts: number; models: DetectedLocalModel[] } | null = null;

export function discoverOllamaCliModels(force = false): DetectedLocalModel[] {
  if (!force && cachedOllamaCli && Date.now() - cachedOllamaCli.ts < 30_000) {
    return cachedOllamaCli.models;
  }
  const bin = findOllamaBinary();
  if (!bin) {
    cachedOllamaCli = { ts: Date.now(), models: [] };
    return [];
  }
  try {
    const out = execFileSync(bin, ['list'], {
      encoding: 'utf8',
      timeout: 2200,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const models: DetectedLocalModel[] = [];
    for (const raw of out.split(/\r?\n/).slice(1)) {
      const line = raw.trim();
      if (!line) continue;
      const cols = line.split(/\s{2,}/);
      const name = (cols[0] || '').trim();
      if (!name || !isUsableChatModelName(name)) continue;
      const sizeLabel = (cols[2] || '').trim();
      models.push({
        name,
        path: name,
        runtime: 'ollama',
        source: 'Ollama',
        sizeBytes: 0,
        sizeLabel,
        quantization: '',
        usable: true,
        score: scoreLocalModel(name, 4 * 1024 * 1024 * 1024),
      });
    }
    models.sort((a, b) => b.score - a.score);
    cachedOllamaCli = { ts: Date.now(), models };
    return models;
  } catch {
    cachedOllamaCli = { ts: Date.now(), models: [] };
    return [];
  }
}

export function discoverAllSystemLocalModels(extraDirs: string[] = [], force = false): DetectedLocalModel[] {
  const ggufs = discoverLocalGgufModels({ extraDirs });
  const ollas = discoverOllamaCliModels(force);
  return [...ggufs, ...ollas].sort((a, b) => Number(b.usable) - Number(a.usable) || b.score - a.score);
}

export function findBestLocalGgufModel(extraDirs: string[] = []): string | null {
  const all = discoverLocalGgufModels({ extraDirs });
  return all.length > 0 ? all[0].path : null;
}

export async function isLocalAiHealthy(baseUrl = 'http://127.0.0.1:8080/v1'): Promise<boolean> {
  const root = baseUrl.replace(/\/v1\/?$/, '').replace(/\/+$/, '');
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const resp = await fetch(`${root}/health`, { signal: ctrl.signal });
    clearTimeout(timer);
    if (resp.ok) return true;
  } catch {
    // try /v1/models fallback
  }
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 900);
    const resp = await fetch(`${baseUrl.replace(/\/+$/, '')}/models`, { signal: ctrl.signal });
    clearTimeout(timer);
    return resp.ok;
  } catch {
    return false;
  }
}

export async function getLocalAiRuntimeStatus(
  baseUrl = 'http://127.0.0.1:8080/v1',
  extraDirs: string[] = [],
): Promise<LocalAiRuntimeStatus> {
  const binaryPath = findLlamaServerBinary() || '';
  const ollamaInstalled = Boolean(findOllamaBinary());
  const detectedModels = discoverAllSystemLocalModels(extraDirs);
  const firstGguf = detectedModels.find((m) => m.runtime === 'gguf');
  const modelPath = firstGguf?.path || '';
  const running = await isLocalAiHealthy(baseUrl);
  return {
    running,
    url: baseUrl,
    binaryPath,
    ollamaInstalled,
    modelPath,
    modelName: firstGguf?.name || '',
    parallelSlots: 4,
    detectedModels: detectedModels.slice(0, 12),
  };
}

/**
 * Ensures the detached GPU `llama-server` (or `ollama serve` fallback) is running.
 * Runs detached so VS Code reloads NEVER kill the local coding AI!
 */
export async function ensureLocalAiServerRunning(
  baseUrl = 'http://127.0.0.1:8080/v1',
  explicitModelPath?: string,
  extraDirs: string[] = [],
): Promise<{ ok: boolean; detail: string }> {
  if (!explicitModelPath && (await isLocalAiHealthy(baseUrl))) {
    return { ok: true, detail: `Local GPU Coding AI is already live at ${baseUrl}` };
  }

  // Try systemd --user service first if installed on Linux and no specific alternate model requested
  if (!explicitModelPath && process.platform === 'linux') {
    const svcPath = path.join(os.homedir(), '.config', 'systemd', 'user', 'workspace-xc-local-ai.service');
    if (fs.existsSync(svcPath)) {
      try {
        execFileSync('systemctl', ['--user', 'start', 'workspace-xc-local-ai.service'], {
          timeout: 8000,
          stdio: 'ignore',
        });
        for (let i = 0; i < 20; i += 1) {
          if (await isLocalAiHealthy(baseUrl)) {
            return { ok: true, detail: `Started Local GPU Coding AI service at ${baseUrl}` };
          }
          await new Promise((r) => setTimeout(r, 750));
        }
      } catch {
        // fall through to direct detached spawn
      }
    }
  }

  const bin = findLlamaServerBinary();
  const modelPath =
    explicitModelPath && fs.existsSync(explicitModelPath)
      ? explicitModelPath
      : findBestLocalGgufModel(extraDirs);

  // If llama-server or GGUF is missing, try auto-starting Ollama if installed on this machine!
  if (!bin || !modelPath) {
    const ollamaBin = findOllamaBinary();
    if (ollamaBin) {
      try {
        const child = spawn(ollamaBin, ['serve'], { detached: true, stdio: 'ignore' });
        child.unref();
        for (let i = 0; i < 12; i += 1) {
          if (await isLocalAiHealthy('http://127.0.0.1:11434/v1')) {
            return { ok: true, detail: 'Started local Ollama server on http://127.0.0.1:11434' };
          }
          await new Promise((r) => setTimeout(r, 500));
        }
      } catch {
        // fall through
      }
    }
    if (!bin) {
      return {
        ok: false,
        detail: modelPath
          ? `Found local model (${path.basename(modelPath)}), but llama-server/Ollama is not installed yet.`
          : 'No llama-server or Ollama runtime found on this PC.',
      };
    }
    return {
      ok: false,
      detail: 'No usable .gguf model found in LM Studio, HuggingFace, ~/models, ~/Downloads, or Workspace models folder.',
    };
  }

  // If explicitly switching models while llama-server is already live on this port, stop the old instance cleanly
  if (explicitModelPath && (await isLocalAiHealthy(baseUrl))) {
    try {
      if (process.platform === 'linux') {
        execFileSync('systemctl', ['--user', 'stop', 'workspace-xc-local-ai.service'], {
          timeout: 4000,
          stdio: 'ignore',
        });
      }
    } catch {
      // ignore if not systemd-managed
    }
    try {
      const killer = process.platform === 'win32' ? 'taskkill' : 'pkill';
      const kArgs = process.platform === 'win32' ? ['/IM', 'llama-server.exe', '/F'] : ['-f', 'llama-server.*--port'];
      execFileSync(killer, kArgs, { timeout: 3000, stdio: 'ignore' });
      await new Promise((r) => setTimeout(r, 600));
    } catch {
      // ignore
    }
  }

  // Prefer discrete NVIDIA GPU (Vulkan1) if listed by llama-server --list-devices
  let deviceArgs: string[] = [];
  try {
    const devs = execFileSync(bin, ['--list-devices'], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const nvidiaMatch = devs.match(/(Vulkan\d+):\s*[^\n]*(?:NVIDIA|RTX|GeForce)/i);
    if (nvidiaMatch) {
      deviceArgs = ['--device', nvidiaMatch[1]];
    }
  } catch {
    // auto device
  }

  const portMatch = baseUrl.match(/:(\d+)/);
  const port = portMatch ? portMatch[1] : '8080';
  const alias = path
    .basename(modelPath, '.gguf')
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .slice(0, 48) || 'local-coder';
  const args = [
    '-m',
    modelPath,
    '--alias',
    explicitModelPath ? alias : 'local-coder',
    '--host',
    '127.0.0.1',
    '--port',
    port,
    '--n-gpu-layers',
    '99',
    '--ctx-size',
    '32768',
    '--parallel',
    '4',
    '--flash-attn',
    'on',
    '--jinja',
    ...deviceArgs,
  ];

  const logDir = path.join(os.homedir(), '.local', 'share', 'workspace-gc-models');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, 'llama-server.log');
  const logFd = fs.openSync(logPath, 'a');
  const child = spawn(bin, args, {
    detached: true,
    stdio: ['ignore', logFd, logFd],
  });
  child.unref();

  for (let i = 0; i < 30; i += 1) {
    if (await isLocalAiHealthy(baseUrl)) {
      return { ok: true, detail: `Local GPU Coding AI (${path.basename(modelPath)}) live on ${baseUrl}` };
    }
    await new Promise((r) => setTimeout(r, 750));
  }

  return { ok: false, detail: `llama-server started (PID ${child.pid}) — still loading model into GPU VRAM. Check ${logPath}` };
}
