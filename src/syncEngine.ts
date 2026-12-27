import { execFileSync } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { getActiveBranch } from './executor';
import {
  CHECKPOINT_DIR,
} from './checkpoints';
import {
  deleteMergeBase,
  MERGE_BASE_DIR,
  readMergeBase,
  threeWayMergeText,
  writeMergeBase,
} from './mergeEngine';
import { isSensitiveFilePath, resolveJailedPath } from './security';
import type { ProjectFileEntry, ProjectSyncManifest, SyncConflictRecord, SyncFilePayload } from './types';

const SYNC_IGNORED_DIRS = new Set([
  '.git',
  '.venv',
  'venv',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.workspace-worktrees',
  CHECKPOINT_DIR,
  MERGE_BASE_DIR,
  'dist',
  'out',
  '.next',
  'build',
  'target',
  '.gradle',
  '.idea',
]);

const MAX_SYNC_FILE_BYTES = 2 * 1024 * 1024; // 2 MB per file
const MAX_SYNC_FILES = 600;

function slugifyDir(name: string): string {
  return (
    String(name || 'workspace-gc')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'workspace-gc'
  );
}

/**
 * Provisions a dedicated local project directory inside ~/WorkspaceXC-Projects (or custom base)
 * WITHOUT ever triggering a VS Code workspace reload or disconnecting active peers!
 */
export function ensureDefaultProjectFolder(
  roomName: string,
  suffix = '',
  customBaseDir = '',
): string {
  const base = customBaseDir.trim()
    ? path.resolve(customBaseDir.trim())
    : path.join(os.homedir(), 'WorkspaceXC-Projects');
  fs.mkdirSync(base, { recursive: true });
  const slug = slugifyDir(roomName);
  const folderName = suffix ? `${slug}-${suffix}` : slug;
  const target = path.join(base, folderName);
  fs.mkdirSync(target, { recursive: true });
  return target;
}

export function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function isLikelyBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) {
    if (sample[i] === 0) return true;
  }
  return false;
}

export function hasGitOriginRemote(folderPath: string): boolean {
  if (!folderPath || !fs.existsSync(folderPath)) return false;
  try {
    const out = execFileSync('git', ['remote'], {
      cwd: folderPath,
      encoding: 'utf8',
      timeout: 3000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return Boolean(out);
  } catch {
    return false;
  }
}

export function buildProjectManifest(
  folderPath: string,
  roomId: string,
  revision = 1,
): ProjectSyncManifest {
  const generatedAt = new Date().toISOString();
  if (!folderPath || !fs.existsSync(folderPath)) {
    return {
      roomId,
      folderName: '',
      branchName: 'unbound',
      revision,
      hasGitRemote: false,
      files: [],
      generatedAt,
    };
  }

  const root = fs.realpathSync(path.resolve(folderPath));
  const files: ProjectFileEntry[] = [];

  const walk = (dir: string, depth: number) => {
    if (depth > 8 || files.length >= MAX_SYNC_FILES) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const item of items) {
      if (files.length >= MAX_SYNC_FILES) return;
      if (SYNC_IGNORED_DIRS.has(item.name) || item.isSymbolicLink()) continue;
      const full = path.join(dir, item.name);
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (!rel || isSensitiveFilePath(rel)) continue;

      if (item.isDirectory()) {
        files.push({ path: rel, type: 'dir', size: 0, mtimeMs: 0 });
        walk(full, depth + 1);
      } else if (item.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > MAX_SYNC_FILE_BYTES) continue;
          const buf = fs.readFileSync(full);
          files.push({
            path: rel,
            type: 'file',
            size: stat.size,
            mtimeMs: Math.round(stat.mtimeMs),
            sha256: sha256Buffer(buf),
          });
        } catch {
          // skip unreadable file
        }
      }
    }
  };

  walk(root, 0);

  return {
    roomId,
    folderName: path.basename(root),
    branchName: getActiveBranch(root),
    revision,
    hasGitRemote: hasGitOriginRemote(root),
    files,
    generatedAt,
  };
}

export function readJailedFileForSync(folderPath: string, relPath: string): SyncFilePayload {
  if (!folderPath || !fs.existsSync(folderPath)) {
    throw new Error('No project folder bound.');
  }
  const cleanRel = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const target = resolveJailedPath(folderPath, cleanRel);
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
    throw new Error(`File not found: ${cleanRel}`);
  }
  const stat = fs.statSync(target);
  if (stat.size > MAX_SYNC_FILE_BYTES) {
    throw new Error(`File exceeds 2 MB sync limit: ${cleanRel}`);
  }
  const buf = fs.readFileSync(target);
  const binary = isLikelyBinary(buf);
  return {
    path: cleanRel,
    content: binary ? buf.toString('base64') : buf.toString('utf8'),
    encoding: binary ? 'base64' : 'utf8',
    sha256: sha256Buffer(buf),
  };
}

export function writeJailedSyncPayloads(
  folderPath: string,
  payloads: SyncFilePayload[],
  opts: { enableThreeWayMerge?: boolean; oursLabel?: string; theirsLabel?: string } = {},
): { written: string[]; deleted: string[]; merged: string[]; conflicts: SyncConflictRecord[] } {
  if (!folderPath || !fs.existsSync(folderPath)) {
    throw new Error('No project folder bound.');
  }
  const written: string[] = [];
  const deleted: string[] = [];
  const merged: string[] = [];
  const conflicts: SyncConflictRecord[] = [];

  for (const item of payloads.slice(0, 120)) {
    const cleanRel = String(item.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || isSensitiveFilePath(cleanRel)) continue;
    const target = resolveJailedPath(folderPath, cleanRel);

    if (item.deleted) {
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        fs.rmSync(target, { force: true });
        deleted.push(cleanRel);
      }
      deleteMergeBase(folderPath, cleanRel);
      continue;
    }

    const isBase64 = item.encoding === 'base64';
    const incomingText = isBase64 ? '' : String(item.content || '');
    const buf = isBase64
      ? Buffer.from(String(item.content || ''), 'base64')
      : Buffer.from(incomingText, 'utf8');
    if (buf.length > MAX_SYNC_FILE_BYTES) continue;

    // Skip identical write to prevent fs.watch echo loops (and refresh merge base if missing)
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      const existingBuf = fs.readFileSync(target);
      const existingHash = sha256Buffer(existingBuf);
      if (existingHash === sha256Buffer(buf)) {
        if (!isBase64 && readMergeBase(folderPath, cleanRel) === null) {
          writeMergeBase(folderPath, cleanRel, incomingText);
        }
        continue;
      }

      // Smart 3-Way Merge when both local disk and incoming payload diverged from common base!
      if (opts.enableThreeWayMerge && !isBase64 && !isLikelyBinary(existingBuf)) {
        const diskText = existingBuf.toString('utf8');
        const baseText =
          typeof item.baseContent === 'string'
            ? item.baseContent
            : readMergeBase(folderPath, cleanRel);
        if (baseText !== null && baseText !== diskText && baseText !== incomingText) {
          const mergeRes = threeWayMergeText(baseText, diskText, incomingText, {
            ours: opts.oursLabel || 'local',
            theirs: opts.theirsLabel || 'incoming',
          });
          if (mergeRes.clean) {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, mergeRes.mergedText, 'utf8');
            writeMergeBase(folderPath, cleanRel, mergeRes.mergedText);
            written.push(cleanRel);
            merged.push(cleanRel);
            continue;
          } else {
            // Preserve local disk file intact instead of clobbering, and record conflict for diff resolution!
            conflicts.push({
              path: cleanRel,
              localContent: diskText,
              remoteContent: incomingText,
              mergedWithMarkers: mergeRes.mergedText,
              detectedAt: new Date().toISOString(),
            });
            continue;
          }
        }
      }
    }

    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf);
    if (!isBase64) {
      writeMergeBase(folderPath, cleanRel, incomingText);
    }
    written.push(cleanRel);
  }

  return { written, deleted, merged, conflicts };
}

export function diffProjectManifests(
  before: ProjectSyncManifest | null,
  after: ProjectSyncManifest | null,
): { added: string[]; modified: string[]; deleted: string[] } {
  const beforeMap = new Map<string, string>();
  const afterMap = new Map<string, string>();
  for (const f of before?.files || []) {
    if (f.type === 'file') beforeMap.set(f.path, f.sha256 || `${f.size}:${f.mtimeMs}`);
  }
  for (const f of after?.files || []) {
    if (f.type === 'file') afterMap.set(f.path, f.sha256 || `${f.size}:${f.mtimeMs}`);
  }
  const added: string[] = [];
  const modified: string[] = [];
  const deleted: string[] = [];
  for (const [p, hash] of afterMap.entries()) {
    if (!beforeMap.has(p)) added.push(p);
    else if (beforeMap.get(p) !== hash) modified.push(p);
  }
  for (const p of beforeMap.keys()) {
    if (!afterMap.has(p)) deleted.push(p);
  }
  return { added, modified, deleted };
}

export function computePathsToPull(
  remoteManifest: ProjectSyncManifest,
  localFolderPath: string,
  previousSyncedPaths?: Set<string>,
): { pathsToPull: string[]; dirsToEnsure: string[]; pathsToDelete: string[] } {
  const pathsToPull: string[] = [];
  const dirsToEnsure: string[] = [];
  const pathsToDelete: string[] = [];
  if (!localFolderPath) return { pathsToPull, dirsToEnsure, pathsToDelete };

  fs.mkdirSync(localFolderPath, { recursive: true });

  const remoteFileSet = new Set<string>();
  for (const entry of remoteManifest.files) {
    if (entry.type === 'dir') {
      dirsToEnsure.push(entry.path);
      continue;
    }
    remoteFileSet.add(entry.path);
    try {
      const localPath = resolveJailedPath(localFolderPath, entry.path);
      if (!fs.existsSync(localPath)) {
        pathsToPull.push(entry.path);
        continue;
      }
      const localHash = sha256Buffer(fs.readFileSync(localPath));
      if (entry.sha256 && localHash !== entry.sha256) {
        pathsToPull.push(entry.path);
      }
    } catch {
      // skip invalid path
    }
  }

  const candidateDeletes = new Set<string>(remoteManifest.deletedPaths || []);
  if (previousSyncedPaths) {
    for (const prevPath of previousSyncedPaths) {
      if (!remoteFileSet.has(prevPath)) candidateDeletes.add(prevPath);
    }
  }
  for (const rel of candidateDeletes) {
    if (remoteFileSet.has(rel) || isSensitiveFilePath(rel)) continue;
    try {
      const localPath = resolveJailedPath(localFolderPath, rel);
      if (fs.existsSync(localPath) && fs.statSync(localPath).isFile()) {
        pathsToDelete.push(rel);
      }
    } catch {
      // skip invalid path
    }
  }

  return { pathsToPull, dirsToEnsure, pathsToDelete };
}

export function collectLocalPayloadsForPush(
  localFolderPath: string,
  remoteManifest: ProjectSyncManifest | null,
  specificRelPaths?: string[],
  deletedRelPaths?: string[],
): SyncFilePayload[] {
  if (!localFolderPath || !fs.existsSync(localFolderPath)) return [];

  const remoteHashes = new Map<string, string>();
  for (const f of remoteManifest?.files || []) {
    if (f.type === 'file' && f.sha256) remoteHashes.set(f.path, f.sha256);
  }

  const targets = specificRelPaths?.length
    ? specificRelPaths
    : buildProjectManifest(localFolderPath, remoteManifest?.roomId || 'local', 0)
        .files.filter((f) => f.type === 'file')
        .map((f) => f.path);

  const out: SyncFilePayload[] = [];
  const seen = new Set<string>();
  for (const rel of targets.slice(0, 400)) {
    const cleanRel = rel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || seen.has(cleanRel) || isSensitiveFilePath(cleanRel)) continue;
    seen.add(cleanRel);
    try {
      const full = resolveJailedPath(localFolderPath, cleanRel);
      if (!fs.existsSync(full)) {
        if (specificRelPaths?.length) {
          out.push({ path: cleanRel, content: '', encoding: 'utf8', deleted: true });
        }
        continue;
      }
      if (!fs.statSync(full).isFile()) continue;
      const payload = readJailedFileForSync(localFolderPath, cleanRel);
      const remoteHash = remoteHashes.get(cleanRel);
      if (remoteHash !== payload.sha256) {
        if (payload.encoding === 'utf8') {
          const baseText = readMergeBase(localFolderPath, cleanRel);
          if (
            baseText !== null &&
            baseText.length <= 256_000 &&
            remoteHash &&
            sha256Buffer(Buffer.from(baseText, 'utf8')) !== remoteHash
          ) {
            payload.baseContent = baseText;
          }
        }
        out.push(payload);
      } else if (payload.encoding === 'utf8' && readMergeBase(localFolderPath, cleanRel) === null) {
        writeMergeBase(localFolderPath, cleanRel, payload.content);
      }
    } catch {
      // skip invalid file
    }
  }

  for (const delRel of deletedRelPaths || []) {
    const cleanRel = delRel.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!cleanRel || seen.has(cleanRel) || isSensitiveFilePath(cleanRel)) continue;
    seen.add(cleanRel);
    out.push({ path: cleanRel, content: '', encoding: 'utf8', deleted: true });
  }

  return out;
}

export function runGitAutoSync(
  folderPath: string,
  mode: 'pull' | 'push' | 'both' = 'both',
): { ok: boolean; output: string } {
  if (!folderPath || !fs.existsSync(folderPath)) {
    return { ok: false, output: 'No folder bound for Git sync.' };
  }
  if (!hasGitOriginRemote(folderPath)) {
    return { ok: false, output: 'No Git remote configured (offline P2P mirror sync still active).' };
  }

  const run = (args: string[]) => {
    try {
      const out = execFileSync('git', ['-c', 'http.version=HTTP/1.1', ...args], {
        cwd: folderPath,
        encoding: 'utf8',
        timeout: 25_000,
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trim();
      return { ok: true, out };
    } catch (err: unknown) {
      const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string };
      return {
        ok: false,
        out: `${e.stdout ? String(e.stdout) : ''}\n${e.stderr ? String(e.stderr) : e.message || ''}`.trim(),
      };
    }
  };

  const logs: string[] = [];
  if (mode === 'pull' || mode === 'both') {
    const p = run(['pull', '--rebase', '--autostash']);
    logs.push(p.ok ? `git pull: ${p.out || 'up to date'}` : `git pull error: ${p.out}`);
    if (!p.ok && mode === 'pull') return { ok: false, output: logs.join('\n') };
  }

  if (mode === 'push' || mode === 'both') {
    const st = run(['status', '--porcelain']);
    if (st.ok && st.out) {
      run(['add', '-A']);
      run(['commit', '-m', `Workspace auto-sync ${new Date().toISOString().slice(0, 19)}`]);
    }
    const push = run(['push']);
    logs.push(push.ok ? `git push: ${push.out || 'pushed'}` : `git push error: ${push.out}`);
    return { ok: push.ok, output: logs.join('\n') };
  }

  return { ok: true, output: logs.join('\n') };
}
