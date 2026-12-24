import { execFileSync, spawn, type ChildProcess } from 'child_process';
import type { TunnelStatus } from './types';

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

async function verifyTunnelHealth(baseUrl: string, retries = 3): Promise<boolean> {
  const clean = baseUrl.replace(/\/$/, '');
  for (let i = 0; i < retries; i += 1) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(`${clean}/api/health`, {
        headers: {
          'bypass-tunnel-reminder': 'true',
          'User-Agent': 'workspace-gc-vscode/0.1.0',
        },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 1100));
  }
  return false;
}

export class TunnelController {
  private ltInstance: { url: string; close: () => void; on: (ev: string, fn: (...a: unknown[]) => void) => void } | null = null;
  private proc: ChildProcess | null = null;
  private state: TunnelStatus = {
    status: 'stopped',
    publicUrl: '',
    provider: '',
    verified: false,
    error: '',
  };

  getState(): TunnelStatus {
    return { ...this.state };
  }

  stop(): TunnelStatus {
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
    this.state = { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' };
    return this.getState();
  }

  async start(
    port: number,
    onUpdate?: (st: TunnelStatus) => void,
    preferred: 'auto' | 'localtunnel' | 'cloudflared' | 'localhost.run' = 'auto',
  ): Promise<TunnelStatus> {
    if (this.state.status === 'running' && this.state.publicUrl) {
      return this.getState();
    }
    this.stop();

    const emit = () => onUpdate?.(this.getState());
    const order =
      preferred === 'cloudflared'
        ? ['cloudflared', 'localtunnel', 'localhost.run']
        : preferred === 'localhost.run'
          ? ['localhost.run', 'localtunnel']
          : ['localtunnel', 'cloudflared', 'localhost.run'];

    let lastError = 'Could not open public internet tunnel.';

    for (const provider of order) {
      if (provider === 'localtunnel') {
        this.state = { status: 'starting', publicUrl: '', provider: 'localtunnel', verified: false, error: '' };
        emit();
        try {
          const tunnel = await localtunnel({ port });
          this.ltInstance = tunnel;
          tunnel.on('close', () => {
            if (this.ltInstance === tunnel) {
              this.ltInstance = null;
              this.state = { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' };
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
            return this.getState();
          }
          lastError = `localtunnel (${tunnel.url}) failed health verification.`;
          this.stop();
        } catch (err: unknown) {
          lastError = `localtunnel: ${(err as Error)?.message || String(err)}`;
          this.stop();
        }
      } else if (provider === 'cloudflared' && hasBinary('cloudflared')) {
        const res = await this.spawnProvider(
          'cloudflared',
          'cloudflared',
          ['tunnel', '--url', `http://127.0.0.1:${port}`, '--no-autoupdate'],
          /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
          emit,
        );
        if (res.ok) return this.getState();
        lastError = res.error;
      } else if (provider === 'localhost.run' && hasBinary('ssh')) {
        const res = await this.spawnProvider(
          'localhost.run',
          'ssh',
          [
            '-o',
            'StrictHostKeyChecking=no',
            '-o',
            'UserKnownHostsFile=/dev/null',
            '-o',
            'ServerAliveInterval=30',
            '-o',
            'ExitOnForwardFailure=yes',
            '-R',
            `80:127.0.0.1:${port}`,
            'nokey@localhost.run',
          ],
          /https:\/\/[a-z0-9.-]+\.lhr\.life/i,
          emit,
        );
        if (res.ok) return this.getState();
        lastError = res.error;
      }
    }

    this.state = { status: 'error', publicUrl: '', provider: '', verified: false, error: lastError };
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
        this.stop();
        finish({ ok: false, error: `${name} timed out.` });
      }, 14000);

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
            this.stop();
            finish({ ok: false, error: `${name} (${captured}) unreachable from network.` });
          }
        }
      };

      proc.stdout?.on('data', onData);
      proc.stderr?.on('data', onData);
      proc.on('error', (err) => {
        clearTimeout(timer);
        this.stop();
        finish({ ok: false, error: err.message });
      });
      proc.on('exit', (code) => {
        clearTimeout(timer);
        if (this.proc === proc) this.proc = null;
        if (!settled) finish({ ok: false, error: `${name} exited (${code ?? 'unknown'}).` });
        else if (this.state.status === 'running') {
          this.state = { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' };
          emit();
        }
      });
    });
  }
}
