import { execFileSync, spawn, type ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { TunnelProviderName, TunnelStatus } from './types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const localtunnel = require('localtunnel');

function resolveBinary(name: string): string | null {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(cmd, [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    if (first && fs.existsSync(first)) return first;
  } catch {
    // fallback to common user/system bin paths (VS Code extension host often strips ~/.local/bin from PATH)
  }
  const home = os.homedir();
  const candidates =
    process.platform === 'win32'
      ? [
          path.join(home, 'AppData', 'Local', 'Programs', name, `${name}.exe`),
          path.join(home, '.local', 'bin', `${name}.exe`),
        ]
      : [
          path.join(home, '.local', 'bin', name),
          path.join(home, 'bin', name),
          `/usr/local/bin/${name}`,
          `/opt/homebrew/bin/${name}`,
          `/usr/bin/${name}`,
        ];
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {
      // ignore
    }
  }
  return null;
}

function hasBinary(name: string): boolean {
  return Boolean(resolveBinary(name));
}

export async function verifyTunnelHealth(baseUrl: string, retries = 3, timeoutMs = 6500): Promise<boolean> {
  const clean = baseUrl.replace(/\/$/, '');
  for (let i = 0; i < retries; i += 1) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(`${clean}/api/health`, {
        headers: {
          'bypass-tunnel-reminder': 'true',
          'User-Agent': 'workspace-gc-vscode/0.9.7',
        },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 900));
  }
  return false;
}

export class TunnelController {
  private ltInstance: {
    url: string;
    close: () => void;
    on: (ev: string, fn: (...a: unknown[]) => void) => void;
  } | null = null;
  private proc: ChildProcess | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private restarting = false;
  private userStopped = true;
  private consecutiveHealthFails = 0;
  private reconnectAttempt = 0;
  private lastPort = 0;
  private lastPreferred: TunnelProviderName = 'auto';
  private lastPermanentUrl = '';
  private lastOnUpdate?: (st: TunnelStatus) => void;
  private readonly preferredSubdomain: string;
  private state: TunnelStatus = {
    status: 'stopped',
    publicUrl: '',
    provider: '',
    verified: false,
    error: '',
  };

  constructor(persistedSubdomain?: string) {
    this.preferredSubdomain =
      persistedSubdomain && /^[a-z0-9-]+$/i.test(persistedSubdomain)
        ? persistedSubdomain
        : `wsgc-${crypto.randomBytes(5).toString('hex')}`;
  }

  getState(): TunnelStatus {
    return { ...this.state };
  }

  private clearWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private scheduleAutoReconnect(reason: string): void {
    if (this.userStopped || this.restarting || this.lastPort <= 0) return;
    if (this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    const delayMs = Math.min(12_000, 1800 * Math.pow(1.6, Math.min(this.reconnectAttempt - 1, 5)));
    this.state = {
      status: 'starting',
      publicUrl: this.state.publicUrl,
      provider: this.state.provider,
      verified: false,
      error: `${reason} — auto-reconnecting in ${Math.round(delayMs / 1000)}s...`,
    };
    this.lastOnUpdate?.(this.getState());
    this.reconnectTimer = setTimeout(async () => {
      this.reconnectTimer = null;
      if (this.userStopped || this.restarting || this.lastPort <= 0) return;
      this.restarting = true;
      try {
        await this.start(this.lastPort, this.lastOnUpdate, this.lastPreferred, true, this.lastPermanentUrl);
      } finally {
        this.restarting = false;
      }
    }, delayMs);
  }

  private armWatchdog(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.consecutiveHealthFails = 0;
    this.reconnectAttempt = 0;
    // Fault-tolerant keepalive check every 35s; require 3 consecutive failures (~105s) before restarting so transient ISP blips NEVER drop teammates!
    this.watchdogTimer = setInterval(async () => {
      if (this.userStopped || this.restarting || this.state.status !== 'running' || !this.state.publicUrl) return;
      const ok = await verifyTunnelHealth(this.state.publicUrl, 2, 7000);
      if (ok) {
        this.consecutiveHealthFails = 0;
        return;
      }
      this.consecutiveHealthFails += 1;
      if (this.consecutiveHealthFails >= 3 && !this.userStopped && !this.restarting && this.lastPort > 0) {
        this.consecutiveHealthFails = 0;
        this.restarting = true;
        try {
          await this.start(this.lastPort, this.lastOnUpdate, this.lastPreferred, true, this.lastPermanentUrl);
        } finally {
          this.restarting = false;
        }
      }
    }, 35_000);
  }

  private cleanupProcess(): void {
    if (this.ltInstance) {
      try {
        this.ltInstance.close();
      } catch {
        // ignore
      }
      this.ltInstance = null;
    }
    if (this.proc) {
      try {
        this.proc.kill('SIGTERM');
      } catch {
        // ignore
      }
      this.proc = null;
    }
  }

  stop(): TunnelStatus {
    this.userStopped = true;
    this.clearWatchdog();
    this.cleanupProcess();
    this.state = { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' };
    return this.getState();
  }

  async start(
    port: number,
    onUpdate?: (st: TunnelStatus) => void,
    preferred: TunnelProviderName = 'auto',
    forceRestart = false,
    permanentUrl = '',
  ): Promise<TunnelStatus> {
    if (
      !forceRestart &&
      this.state.status === 'running' &&
      this.state.publicUrl &&
      (preferred === 'auto' || this.state.provider === preferred)
    ) {
      return this.getState();
    }

    this.userStopped = false;
    this.lastPort = port;
    this.lastPreferred = preferred;
    this.lastOnUpdate = onUpdate;
    this.lastPermanentUrl = permanentUrl.trim().replace(/\/+$/, '');

    this.clearWatchdog();
    this.cleanupProcess();

    const emit = () => onUpdate?.(this.getState());
    const nullKnownHosts = process.platform === 'win32' ? 'NUL' : '/dev/null';

    // 0. If the user configured a permanent static URL (Cloudflare Named Tunnel / Tailscale Funnel / custom domain), verify & use it directly!
    if (this.lastPermanentUrl && /^https:\/\/[a-z0-9.-]+/i.test(this.lastPermanentUrl)) {
      this.state = { status: 'starting', publicUrl: '', provider: 'permanent', verified: false, error: '' };
      emit();
      const ok = await verifyTunnelHealth(this.lastPermanentUrl, 3, 6000);
      if (ok) {
        this.state = {
          status: 'running',
          publicUrl: this.lastPermanentUrl,
          provider: 'permanent',
          verified: true,
          error: '',
        };
        emit();
        this.armWatchdog();
        return this.getState();
      }
    }

    // Prefer Cloudflared first in auto mode (reliable HTTPS + WebSockets, virtually zero HTTP 503s unlike localtunnel!)
    const order: Array<'cloudflared' | 'serveo' | 'localhost.run' | 'localtunnel'> =
      preferred === 'cloudflared'
        ? ['cloudflared', 'serveo', 'localhost.run', 'localtunnel']
        : preferred === 'serveo'
          ? ['serveo', 'cloudflared', 'localhost.run', 'localtunnel']
          : preferred === 'localhost.run'
            ? ['localhost.run', 'cloudflared', 'serveo', 'localtunnel']
            : preferred === 'localtunnel'
              ? ['localtunnel', 'cloudflared', 'serveo', 'localhost.run']
              : ['cloudflared', 'serveo', 'localhost.run', 'localtunnel'];

    let lastError = 'Could not open public internet tunnel.';

    for (const provider of order) {
      const sshBin = resolveBinary('ssh');
      const cfBin = resolveBinary('cloudflared');
      if (provider === 'serveo' && sshBin) {
        const res = await this.spawnProvider(
          'serveo',
          sshBin,
          [
            '-T',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            `UserKnownHostsFile=${nullKnownHosts}`,
            '-o',
            'ServerAliveInterval=15',
            '-o',
            'ServerAliveCountMax=4',
            '-o',
            'ExitOnForwardFailure=yes',
            '-R',
            `${this.preferredSubdomain}:80:127.0.0.1:${port}`,
            'serveo.net',
          ],
          /https:\/\/[a-z0-9.-]+\.serveousercontent\.com/i,
          emit,
        );
        if (res.ok) {
          this.armWatchdog();
          return this.getState();
        }
        lastError = res.error;
      } else if (provider === 'cloudflared' && cfBin) {
        const res = await this.spawnProvider(
          'cloudflared',
          cfBin,
          ['tunnel', '--url', `http://127.0.0.1:${port}`, '--protocol', 'http2', '--no-autoupdate'],
          /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
          emit,
        );
        if (res.ok) {
          this.armWatchdog();
          return this.getState();
        }
        lastError = res.error;
      } else if (provider === 'localtunnel') {
        this.state = {
          status: 'starting',
          publicUrl: '',
          provider: 'localtunnel',
          verified: false,
          error: '',
        };
        emit();
        try {
          const tunnel = await localtunnel({ port, subdomain: this.preferredSubdomain });
          this.ltInstance = tunnel;
          tunnel.on('close', () => {
            if (this.ltInstance === tunnel) {
              this.ltInstance = null;
              if (!this.userStopped) {
                this.scheduleAutoReconnect('localtunnel disconnected');
              } else {
                this.clearWatchdog();
                this.state = {
                  status: 'stopped',
                  publicUrl: '',
                  provider: '',
                  verified: false,
                  error: '',
                };
                emit();
              }
            }
          });
          tunnel.on('error', (err: unknown) => {
            lastError = String((err as Error)?.message || err);
          });
          const ok = await verifyTunnelHealth(tunnel.url, 3);
          if (ok) {
            this.state = {
              status: 'running',
              publicUrl: tunnel.url,
              provider: 'localtunnel',
              verified: true,
              error: '',
            };
            emit();
            this.armWatchdog();
            return this.getState();
          }
          lastError = `localtunnel (${tunnel.url}) failed health verification.`;
          this.cleanupProcess();
        } catch (err: unknown) {
          lastError = `localtunnel: ${(err as Error)?.message || String(err)}`;
          this.cleanupProcess();
        }
      } else if (provider === 'localhost.run' && hasBinary('ssh')) {
        const res = await this.spawnProvider(
          'localhost.run',
          'ssh',
          [
            '-T',
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            `UserKnownHostsFile=${nullKnownHosts}`,
            '-o',
            'ServerAliveInterval=20',
            '-o',
            'ServerAliveCountMax=3',
            '-o',
            'ExitOnForwardFailure=yes',
            '-R',
            `80:127.0.0.1:${port}`,
            'nokey@localhost.run',
          ],
          /https:\/\/[a-z0-9.-]+\.lhr\.life/i,
          emit,
        );
        if (res.ok) {
          this.armWatchdog();
          return this.getState();
        }
        lastError = res.error;
      }
    }

    this.state = {
      status: 'error',
      publicUrl: '',
      provider: '',
      verified: false,
      error: lastError,
    };
    emit();
    return this.getState();
  }

  private spawnProvider(
    name: string,
    bin: string,
    args: string[],
    regex: RegExp,
    emit: () => void,
  ): Promise<{ ok: boolean; error: string }> {
    this.state = { status: 'starting', publicUrl: '', provider: name, verified: false, error: '' };
    emit();

    return new Promise((resolve) => {
      let settled = false;
      const finish = (r: { ok: boolean; error: string }) => {
        if (!settled) {
          settled = true;
          resolve(r);
        }
      };

      const proc = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      this.proc = proc;

      const timer = setTimeout(() => {
        this.cleanupProcess();
        finish({ ok: false, error: `${name} timed out.` });
      }, 14_000);

      let captured = '';
      const onData = async (chunk: Buffer) => {
        if (captured) return;
        const m = String(chunk).match(regex);
        if (m) {
          captured = m[0];
          clearTimeout(timer);
          const ok = await verifyTunnelHealth(captured, 3);
          if (ok) {
            this.state = {
              status: 'running',
              publicUrl: captured,
              provider: name,
              verified: true,
              error: '',
            };
            emit();
            finish({ ok: true, error: '' });
          } else {
            this.cleanupProcess();
            finish({ ok: false, error: `${name} (${captured}) unreachable from network.` });
          }
        }
      };

      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', (err) => {
        clearTimeout(timer);
        this.cleanupProcess();
        finish({ ok: false, error: err.message });
      });
      proc.on('exit', (code) => {
        clearTimeout(timer);
        if (this.proc === proc) this.proc = null;
        if (!settled) {
          finish({ ok: false, error: `${name} exited (${code ?? 'unknown'}).` });
        } else if (!this.userStopped && this.state.status === 'running') {
          // Never randomly kill Go Live on transient tunnel exit — auto-reconnect cleanly!
          this.scheduleAutoReconnect(`${name} exited (${code ?? 'signal'})`);
        }
      });
    });
  }
}
