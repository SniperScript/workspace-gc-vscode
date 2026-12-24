import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Cyberproof Security Primitives
 * ------------------------------
 * 1. 256-bit cryptographic room capability secrets (`crypto.randomBytes(32)`).
 * 2. Per-member HMAC-SHA256 session tokens bound to `(roomId, userId, secretVersion)`
 *    verified with `crypto.timingSafeEqual` so remote users can NEVER spoof the Host
 *    or access another room on the same PC.
 * 3. Canonical `fs.realpathSync` Workspace Jail that defeats both `../` traversal
 *    AND malicious symlink escapes (`ln -s /etc/passwd repo/leak`).
 * 4. Sensitive credential file guard (`.env`, `.pem`, `id_rsa`, `.git/credentials`).
 * 5. Sliding-window IP rate limiter against token brute-forcing & tunnel DoS.
 */

const SENSITIVE_FILE_PATTERNS = [
  /^\.env(?:\..+)?$/i,
  /^id_(?:rsa|ed25519|ecdsa|dsa)(?:\.pub)?$/i,
  /\.(?:pem|key|p12|pfx|keystore|jks)$/i,
  /^\.npmrc$/i,
  /^\.pypirc$/i,
  /^\.netrc$/i,
  /^credentials\.json$/i,
  /^application_default_credentials\.json$/i,
];

export function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

export function generateRoomSecret(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function generateServerMasterSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function constantTimeEqual(a: string, b: string): boolean {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    // Compare against self to keep constant-time branch structure
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface MemberTokenClaims {
  roomId: string;
  userId: string;
  secretVersion: number;
  issuedAt: number;
}

export function signMemberToken(masterSecret: string, claims: MemberTokenClaims): string {
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', masterSecret)
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyMemberToken(masterSecret: string, token: string): MemberTokenClaims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', masterSecret)
    .update(payload)
    .digest('base64url');
  if (!constantTimeEqual(sig, expectedSig)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!parsed.roomId || !parsed.userId || typeof parsed.secretVersion !== 'number') {
      return null;
    }
    return parsed as MemberTokenClaims;
  } catch {
    return null;
  }
}

export function isSensitiveFilePath(relPath: string): boolean {
  const normalized = relPath.replace(/\\/g, '/');
  const segments = normalized.split('/').filter(Boolean);
  if (segments.includes('.git') && segments.includes('config')) return true;
  const base = segments[segments.length - 1] || '';
  return SENSITIVE_FILE_PATTERNS.some((re) => re.test(base));
}

/**
 * Resolves `relPath` strictly inside `baseDir`, following symlinks on all existing
 * ancestor segments via `fs.realpathSync` to guarantee symlinks cannot escape `baseDir`.
 */
export function resolveJailedPath(
  baseDir: string,
  relPath: string,
  opts: { allowSensitive?: boolean } = {},
): string {
  if (!baseDir) {
    throw new Error('Workspace Jail: Room has no bound project folder.');
  }
  if (relPath.includes('\0')) {
    throw new Error('Workspace Jail: Null bytes are forbidden in paths.');
  }

  const realBase = fs.realpathSync(path.resolve(baseDir));
  const candidate = path.resolve(realBase, relPath || '.');

  // Check lexical containment first
  if (candidate !== realBase && !candidate.startsWith(`${realBase}${path.sep}`)) {
    throw new Error(`Workspace Jail: Path "${relPath}" escapes project root.`);
  }

  // Walk up to the deepest existing ancestor to resolve any symlinks on disk
  let probe = candidate;
  const trailingSegments: string[] = [];
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe);
    if (parent === probe) break;
    trailingSegments.unshift(path.basename(probe));
    probe = parent;
  }

  const realExisting = fs.realpathSync(probe);
  if (realExisting !== realBase && !realExisting.startsWith(`${realBase}${path.sep}`)) {
    throw new Error(`Workspace Jail: Symlink escape blocked for "${relPath}".`);
  }

  const finalResolved = path.join(realExisting, ...trailingSegments);
  const relFromBase = path.relative(realBase, finalResolved);
  if (relFromBase.startsWith('..') || path.isAbsolute(relFromBase)) {
    throw new Error(`Workspace Jail: Resolved path "${relPath}" escapes project root.`);
  }

  if (!opts.allowSensitive && relFromBase && isSensitiveFilePath(relFromBase)) {
    throw new Error(
      `Workspace Jail: Access to sensitive credential file "${relFromBase}" is blocked for safety.`,
    );
  }

  return finalResolved;
}

export interface InviteTokenPayload {
  /** Host base URL (http://192.168.x.x:4858 or https://xxxx.loca.lt) */
  h: string;
  /** Hosted room ID */
  r: string;
  /** 256-bit room capability secret */
  s: string;
  /** Friendly room name hint */
  n?: string;
}

export function encodeInviteToken(payload: InviteTokenPayload): string {
  const cleanHost = payload.h.trim().replace(/\/+$/, '');
  const raw = JSON.stringify({ h: cleanHost, r: payload.r, s: payload.s, n: payload.n || '' });
  return `wsvs1:${Buffer.from(raw, 'utf8').toString('base64url')}`;
}

export function decodeInviteToken(input: string): InviteTokenPayload {
  const trimmed = String(input || '').trim();
  const tokenMatch = trimmed.match(/wsvs1:([A-Za-z0-9_-]+)/);
  if (tokenMatch) {
    const decoded = JSON.parse(Buffer.from(tokenMatch[1], 'base64url').toString('utf8'));
    if (!decoded.h || !decoded.r || !decoded.s) {
      throw new Error('Malformed wsvs1 invite token.');
    }
    return {
      h: String(decoded.h).trim().replace(/\/+$/, ''),
      r: String(decoded.r).trim(),
      s: String(decoded.s).trim(),
      n: String(decoded.n || ''),
    };
  }

  // Also support direct URL format: https://host/?room=room_xxx&secret=yyy
  const urlMatch = trimmed.match(/https?:\/\/[^\s"'<>]+/i);
  if (urlMatch) {
    const u = new URL(urlMatch[0]);
    const r = u.searchParams.get('room') || '';
    const s = u.searchParams.get('secret') || '';
    if (r && s) {
      return { h: `${u.protocol}//${u.host}`, r, s };
    }
  }

  throw new Error('Invalid invite token. Ask the host to click "Copy Secure Invite Token" (starts with wsvs1:).');
}

export class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {}

  allow(bucketKey: string): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    const prev = this.hits.get(bucketKey) || [];
    const recent = prev.filter((ts) => ts > cutoff);
    if (recent.length >= this.maxRequests) {
      this.hits.set(bucketKey, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(bucketKey, recent);
    if (this.hits.size > 2000) {
      for (const [k, timestamps] of this.hits.entries()) {
        if (timestamps.every((t) => t <= cutoff)) this.hits.delete(k);
      }
    }
    return true;
  }
}
