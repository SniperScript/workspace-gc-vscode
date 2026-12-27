import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isSensitiveFilePath, resolveJailedPath } from './security';
import type { RoomCheckpointSummary } from './types';

/**
 * 1-Click AI Checkpoints & Instant Rollback
 * -----------------------------------------
 * Snapshots files before an AI run (or on demand) and stores ONLY the delta of files
 * that were touched, so any multi-file AI edit can be inspected and rolled back.
 */

export const CHECKPOINT_DIR = '.workspace-checkpoints';
const MAX_CHECKPOINTS = 25;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_FILES = 800;
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  'venv',
  '__pycache__',
  'dist',
  'out',
  'build',
  '.next',
  'target',
  '.workspace-worktrees',
  CHECKPOINT_DIR,
  '.workspace-merge-base',
]);

export interface FileSnapshot {
  content: string;
  encoding: 'utf8' | 'base64';
}

export type PreStateMap = Map<string, FileSnapshot>;

interface CheckpointEntry {
  path: string;
  before: FileSnapshot | null;
  after: FileSnapshot | null;
}

interface CheckpointFile extends RoomCheckpointSummary {
  entries: CheckpointEntry[];
}

function isBinary(buf: Buffer): boolean {
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  for (let i = 0; i < sample.length; i += 1) if (sample[i] === 0) return true;
  return false;
}

function snapshotBuffer(buf: Buffer): FileSnapshot {
  return isBinary(buf)
    ? { content: buf.toString('base64'), encoding: 'base64' }
    : { content: buf.toString('utf8'), encoding: 'utf8' };
}

function sameSnapshot(a: FileSnapshot | null, b: FileSnapshot | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.encoding === b.encoding && a.content === b.content;
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 10 || out.length >= MAX_FILES) return;
    let items: fs.Dirent[];
    try {
      items = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const it of items) {
      if (out.length >= MAX_FILES) return;
      if (IGNORED_DIRS.has(it.name) || it.isSymbolicLink()) continue;
      const full = path.join(dir, it.name);
      if (it.isDirectory()) walk(full, depth + 1);
      else if (it.isFile()) {
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (!isSensitiveFilePath(rel)) out.push(rel);
      }
    }
  };
  walk(root, 0);
  return out;
}

function readSnapshot(root: string, rel: string): FileSnapshot | null {
  try {
    const full = resolveJailedPath(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) return null;
    const st = fs.statSync(full);
    if (st.size > MAX_FILE_BYTES) return null;
    return snapshotBuffer(fs.readFileSync(full));
  } catch {
    return null;
  }
}

/** Capture the current content of every (non-ignored) file in `folderPath`. */
export function capturePreState(folderPath: string): PreStateMap {
  const map: PreStateMap = new Map();
  if (!folderPath || !fs.existsSync(folderPath)) return map;
  for (const rel of walkFiles(folderPath)) {
    const snap = readSnapshot(folderPath, rel);
    if (snap) map.set(rel, snap);
  }
  return map;
}

function checkpointDir(folderPath: string): string {
  return path.join(folderPath, CHECKPOINT_DIR);
}

function checkpointPath(folderPath: string, id: string): string {
  const safe = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return path.join(checkpointDir(folderPath), `${safe}.json`);
}

/**
 * Persist a checkpoint holding the before/after delta of every file that changed since `beforeMap`.
 * Returns null when nothing changed.
 */
export function finalizeCheckpoint(params: {
  folderPath: string;
  roomKey: string;
  label: string;
  createdBy: string;
  beforeMap: PreStateMap;
}): RoomCheckpointSummary | null {
  const { folderPath, beforeMap } = params;
  if (!folderPath || !fs.existsSync(folderPath)) return null;
  const afterPaths = new Set(walkFiles(folderPath));
  const candidates = new Set<string>([...beforeMap.keys(), ...afterPaths]);
  const entries: CheckpointEntry[] = [];
  for (const rel of candidates) {
    const before = beforeMap.get(rel) || null;
    const after = afterPaths.has(rel) ? readSnapshot(folderPath, rel) : null;
    if (!sameSnapshot(before, after)) entries.push({ path: rel, before, after });
  }
  if (entries.length === 0) return null;
  return writeCheckpoint(params, entries);
}

/** Manual checkpoint: snapshot the full current state of all files so the team can restore it later. */
export function createManualCheckpoint(params: {
  folderPath: string;
  roomKey: string;
  label: string;
  createdBy: string;
}): RoomCheckpointSummary | null {
  const { folderPath } = params;
  if (!folderPath || !fs.existsSync(folderPath)) return null;
  const entries: CheckpointEntry[] = [];
  for (const rel of walkFiles(folderPath)) {
    const snap = readSnapshot(folderPath, rel);
    if (snap) entries.push({ path: rel, before: snap, after: snap });
  }
  if (entries.length === 0) return null;
  return writeCheckpoint(params, entries, true);
}

function writeCheckpoint(
  params: { folderPath: string; roomKey: string; label: string; createdBy: string },
  entries: CheckpointEntry[],
  manual = false,
): RoomCheckpointSummary {
  const id = `ckpt_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const summary: RoomCheckpointSummary = {
    id,
    roomKey: params.roomKey,
    label: String(params.label || (manual ? 'Manual checkpoint' : 'AI edit')).slice(0, 120),
    createdBy: String(params.createdBy || 'Unknown').slice(0, 80),
    filePaths: entries.map((e) => e.path).slice(0, 200),
    manual,
    createdAt: new Date().toISOString(),
  };
  const file: CheckpointFile = { ...summary, entries };
  const dir = checkpointDir(params.folderPath);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(checkpointPath(params.folderPath, id), JSON.stringify(file), 'utf8');
  pruneCheckpoints(params.folderPath);
  return summary;
}

function pruneCheckpoints(folderPath: string): void {
  try {
    const dir = checkpointDir(folderPath);
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => ({ f, t: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
    for (const old of files.slice(MAX_CHECKPOINTS)) {
      fs.rmSync(path.join(dir, old.f), { force: true });
    }
  } catch {
    // ignore
  }
}

function loadCheckpoint(folderPath: string, id: string): CheckpointFile | null {
  try {
    const p = checkpointPath(folderPath, id);
    if (!fs.existsSync(p)) return null;
    return JSON.parse(fs.readFileSync(p, 'utf8')) as CheckpointFile;
  } catch {
    return null;
  }
}

export function listCheckpoints(folderPath: string): RoomCheckpointSummary[] {
  try {
    const dir = checkpointDir(folderPath);
    if (!fs.existsSync(dir)) return [];
    const out: RoomCheckpointSummary[] = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const cp = loadCheckpoint(folderPath, f.replace(/\.json$/, ''));
      if (cp) {
        const { entries: _e, ...summary } = cp;
        out.push(summary);
      }
    }
    return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch {
    return [];
  }
}

/** Returns per-file before/after text so the UI can open a native VS Code diff. */
export function getCheckpointFiles(
  folderPath: string,
  id: string,
): Array<{ path: string; before: string | null; after: string | null; binary: boolean }> {
  const cp = loadCheckpoint(folderPath, id);
  if (!cp) return [];
  return cp.entries.map((e) => ({
    path: e.path,
    before: e.before && e.before.encoding === 'utf8' ? e.before.content : e.before ? '(binary file)' : null,
    after: e.after && e.after.encoding === 'utf8' ? e.after.content : e.after ? '(binary file)' : null,
    binary: e.before?.encoding === 'base64' || e.after?.encoding === 'base64',
  }));
}

/** Compact unified-ish text preview of a checkpoint (used in chat / tests). */
export function getCheckpointDiffPreview(folderPath: string, id: string): string {
  const files = getCheckpointFiles(folderPath, id);
  return files
    .map((f) => {
      const status = f.before === null ? 'created' : f.after === null ? 'deleted' : 'modified';
      return `${status}: ${f.path}`;
    })
    .join('\n');
}

/**
 * Restore every file in the checkpoint to its `before` state:
 * - files that existed before are rewritten byte-for-byte
 * - files created by the AI run are removed
 */
export function rollbackCheckpoint(folderPath: string, id: string): { restored: string[]; removed: string[] } {
  const cp = loadCheckpoint(folderPath, id);
  if (!cp) throw new Error('Checkpoint not found (it may have been pruned).');
  const restored: string[] = [];
  const removed: string[] = [];
  for (const e of cp.entries) {
    const full = resolveJailedPath(folderPath, e.path);
    if (e.before) {
      const buf = e.before.encoding === 'base64' ? Buffer.from(e.before.content, 'base64') : Buffer.from(e.before.content, 'utf8');
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, buf);
      restored.push(e.path);
    } else if (fs.existsSync(full)) {
      fs.rmSync(full, { force: true });
      removed.push(e.path);
    }
  }
  return { restored, removed };
}
