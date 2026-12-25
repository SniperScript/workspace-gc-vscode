import { execFileSync, spawn, type ChildProcess } from 'child_process';
import * as crypto from 'crypto';
import type { TunnelProviderName, TunnelStatus } from './types';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const localtunnel = require('localtunnel');

function hasBinary(name: string): boolean {
  try {
    const cmd = process.platform === 'win32' ? 'where' : 'which';
    execFileSync(cmd, [name], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export async function verifyTunnelHealth(baseUrl: string, retries = 3): Promise<boolean> {
  const clean = baseUrl.replace(/\/$/, '');
  for (let i = 0; i < retries; i += 1) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4500);
      const res = await fetch(`${clean}/api/health`, {
        headers: {
          'bypass-tunnel-reminder': 'true',
          'User-Agent': 'workspace-gc-vscode/0.5.0',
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
  private restarting = false;
  private lastPort = 0;
  private lastPreferred: TunnelProviderName = 'auto';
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
  }

  private armWatchdog(): void {
    this.clearWatchdog();
    this.watchdogTimer = setInterval(async () => {
      if (this.restarting || this.state.status !== 'running' || !this.state.publicUrl) return;
      const ok = await verifyTunnelHealth(this.state.publicUrl, 2);
      if (!ok && this.state.status === 'running' && !this.restarting && this.lastPort > 0) {
        this.restarting = true;
        try {
          await this.start(this.lastPort, this.lastOnUpdate, this.lastPreferred);
        } finally {
          this.restarting = false;
        }
      }
    }, 25_000);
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
    this.clearWatchdog();
    this.cleanupProcess();
    this.state = { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' };
    return this.getState();
  }

  async start(
    port: number,
    onUpdate?: (st: TunnelStatus) => void,
    preferred: TunnelProviderName = 'auto',
  ): Promise<TunnelStatus> {
    if (
      this.state.status === 'running' &&
      this.state.publicUrl &&
      (preferred === 'auto' || this.state.provider === preferred)
    ) {
      return this.getState();
    }

    this.lastPort = port;
    this.lastPreferred = preferred;
    this.lastOnUpdate = onUpdate;

    this.clearWatchdog();
    this.cleanupProcess();

    const emit = () => onUpdate?.(this.getState());
    const nullKnownHosts = process.platform === 'win32' ? 'NUL' : '/dev/null';

    const order: Array<'localtunnel' | 'serveo' | 'localhost.run' | 'cloudflared'> =
      preferred === 'cloudflared'
        ? ['cloudflared', 'localtunnel', 'serveo', 'localhost.run']
        : preferred === 'serveo'
          ? ['serveo', 'localtunnel', 'localhost.run', 'cloudflared']
          : preferred === 'localhost.run'
            ? ['localhost.run', 'localtunnel', 'serveo']
            : preferred === 'localtunnel'
              ? ['localtunnel', 'serveo', 'localhost.run', 'cloudflared']
              : ['localtunnel', 'serveo', 'localhost.run', 'cloudflared'];

    let lastError = 'Could not open public internet tunnel.';

    for (const provider of order) {
      if (provider === 'serveo' && hasBinary('ssh')) {
        const res = await this.spawnProvider(
          'serveo',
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
      } else if (provider === 'cloudflared' && hasBinary('cloudflared')) {
        const res = await this.spawnProvider(
          'cloudflared',
          'cloudflared',
          ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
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
        if (!settled) finish({ ok: false, error: `${name} exited (${code ?? 'unknown'}).` });
        else if (this.state.status === 'running') {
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
      });
    });
  }
}
