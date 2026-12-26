import * as fs from 'fs';
import * as path from 'path';

export interface GithubReleaseUpdateInfo {
  currentVersion: string;
  latestVersion: string;
  tagName: string;
  releaseName: string;
  releaseUrl: string;
  vsixName: string;
  vsixDownloadUrl: string;
  vsixSize: number;
  publishedAt: string;
  hasUpdate: boolean;
}

/**
 * Compares two semantic version strings (e.g. "0.9.6" vs "0.9.5" or "v0.9.6").
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const parse = (v: string): number[] =>
    String(v || '')
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => {
        const parsed = parseInt(n, 10);
        return Number.isFinite(parsed) ? parsed : 0;
      });
  const pa = parse(a);
  const pb = parse(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const na = pa[i] || 0;
    const nb = pb[i] || 0;
    if (na !== nb) return na > nb ? 1 : -1;
  }
  return 0;
}

export function parseLatestReleasePayload(
  raw: Record<string, unknown>,
  currentVersion: string,
): GithubReleaseUpdateInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const tagName = String(raw.tag_name || '').trim();
  const latestVersion = tagName.replace(/^v/i, '').trim();
  if (!latestVersion) return null;

  const assets = Array.isArray(raw.assets) ? (raw.assets as Array<Record<string, unknown>>) : [];
  const vsixAsset = assets.find(
    (a) =>
      typeof a?.name === 'string' &&
      a.name.toLowerCase().endsWith('.vsix') &&
      typeof a?.browser_download_url === 'string' &&
      a.browser_download_url.startsWith('https://'),
  );

  const hasUpdate = compareSemver(latestVersion, currentVersion) > 0 && Boolean(vsixAsset);
  return {
    currentVersion,
    latestVersion,
    tagName,
    releaseName: String(raw.name || tagName).trim(),
    releaseUrl: String(raw.html_url || '').trim(),
    vsixName: vsixAsset ? String(vsixAsset.name) : '',
    vsixDownloadUrl: vsixAsset ? String(vsixAsset.browser_download_url) : '',
    vsixSize: vsixAsset ? Number(vsixAsset.size || 0) : 0,
    publishedAt: String(raw.published_at || ''),
    hasUpdate,
  };
}

export async function checkLatestGithubRelease(params: {
  repo: string;
  currentVersion: string;
  apiBaseUrl?: string;
  timeoutMs?: number;
}): Promise<GithubReleaseUpdateInfo | null> {
  const cleanRepo = String(params.repo || 'SniperScript/workspace-gc-vscode')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(cleanRepo)) {
    throw new Error(`Invalid GitHub update repository: "${params.repo}"`);
  }
  const base = (params.apiBaseUrl || 'https://api.github.com').replace(/\/+$/, '');
  const url = `${base}/repos/${cleanRepo}/releases/latest`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), params.timeoutMs || 10_000);
  try {
    const resp = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `workspace-gc-vscode/${params.currentVersion}`,
      },
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      if (resp.status === 404 || resp.status === 403) return null;
      throw new Error(`GitHub release check failed (HTTP ${resp.status})`);
    }
    const data = (await resp.json()) as Record<string, unknown>;
    return parseLatestReleasePayload(data, params.currentVersion);
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadVsixToDir(
  downloadUrl: string,
  destDir: string,
  fileName: string,
  currentVersion: string,
  timeoutMs = 45_000,
): Promise<string> {
  if (!/^https?:\/\//i.test(downloadUrl)) {
    throw new Error('Invalid VSIX download URL.');
  }
  fs.mkdirSync(destDir, { recursive: true });
  const safeName = path.basename(fileName || 'workspace-gc-update.vsix').replace(/[^a-zA-Z0-9._-]/g, '_');
  const destPath = path.join(destDir, safeName);
  const tmpPath = `${destPath}.part`;

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(downloadUrl, {
      redirect: 'follow',
      headers: {
        Accept: 'application/octet-stream',
        'User-Agent': `workspace-gc-vscode/${currentVersion}`,
      },
      signal: ctrl.signal,
    });
    if (!resp.ok) {
      throw new Error(`Failed to download update VSIX (HTTP ${resp.status}).`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length < 10_000 || buf.length > 80 * 1024 * 1024) {
      throw new Error(`Downloaded VSIX size (${buf.length} bytes) looks invalid.`);
    }
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, destPath);
    return destPath;
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
