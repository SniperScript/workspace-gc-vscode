import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface LocalAiRuntimeStatus {
  running: boolean;
  url: string;
  binaryPath: string;
  modelPath: string;
  modelName: string;
  parallelSlots: number;
}

export function findLlamaServerBinary(): string | null {
  const exe = process.platform === 'win32' ? 'llama-server.exe' : 'llama-server';
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', exe),
    path.join(os.homedir(), '.local', 'share', 'llama-cpp', exe),
    '/usr/local/bin/llama-server',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, ['llama-server'], {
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

export function findBestLocalGgufModel(): string | null {
  const dir = path.join(os.homedir(), '.local', 'share', 'workspace-gc-models');
  if (!fs.existsSync(dir)) return null;
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.toLowerCase().endsWith('.gguf') && !f.toLowerCase().includes('mmproj'))
    .map((f) => path.join(dir, f));
  if (files.length === 0) return null;
  // Prioritize coding specialist models first
  files.sort((a, b) => {
    const score = (p: string) =>
      (/coder|code/i.test(p) ? 100 : 0) + (/qwen/i.test(p) ? 40 : 0) + (/7b|8b|9b/i.test(p) ? 20 : 0);
    return score(b) - score(a);
  });
  return files[0];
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
): Promise<LocalAiRuntimeStatus> {
  const binaryPath = findLlamaServerBinary() || '';
  const modelPath = findBestLocalGgufModel() || '';
  const running = await isLocalAiHealthy(baseUrl);
  return {
    running,
    url: baseUrl,
    binaryPath,
    modelPath,
    modelName: modelPath ? path.basename(modelPath, '.gguf') : '',
    parallelSlots: 4,
  };
}

/**
 * Ensures the detached GPU `llama-server` is running on 127.0.0.1:8080 with 4 parallel slots.
 * Runs detached so VS Code reloads NEVER kill the local coding AI!
 */
export async function ensureLocalAiServerRunning(
  baseUrl = 'http://127.0.0.1:8080/v1',
): Promise<{ ok: boolean; detail: string }> {
  if (await isLocalAiHealthy(baseUrl)) {
    return { ok: true, detail: `Local GPU Coding AI is already live at ${baseUrl}` };
  }

  // Try systemd --user service first if installed on Linux
  if (process.platform === 'linux') {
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
  const modelPath = findBestLocalGgufModel();
  if (!bin) return { ok: false, detail: 'llama-server binary not found in ~/.local/bin.' };
  if (!modelPath) return { ok: false, detail: 'No .gguf model found in ~/.local/share/workspace-gc-models.' };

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
  const args = [
    '-m',
    modelPath,
    '--alias',
    'local-coder',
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

  const logPath = path.join(os.homedir(), '.local', 'share', 'workspace-gc-models', 'llama-server.log');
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
