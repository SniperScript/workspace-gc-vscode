import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/**
 * Smart 3-Way Line Merge Engine
 * -----------------------------
 * Merges concurrent / offline edits to the SAME text file made by two people
 * starting from a common ancestor (`base`). Edits to different line regions merge
 * cleanly; overlapping divergent edits produce git-style conflict markers instead
 * of silently overwriting someone's work.
 */

export interface ThreeWayMergeResult {
  clean: boolean;
  mergedText: string;
  conflictCount: number;
}

interface Hunk {
  /** Inclusive start index in base */
  start: number;
  /** Exclusive end index in base */
  end: number;
  lines: string[];
  side: 'ours' | 'theirs';
}

const MAX_LCS_CELLS = 6_000_000;

function splitLines(text: string): string[] {
  return String(text ?? '').replace(/\r\n/g, '\n').split('\n');
}

/** Computes change hunks transforming `base` into `other` using LCS on lines. */
function computeHunks(base: string[], other: string[], side: 'ours' | 'theirs'): Hunk[] | null {
  // Trim common prefix / suffix to keep the DP tiny for typical edits
  let pre = 0;
  while (pre < base.length && pre < other.length && base[pre] === other[pre]) pre += 1;
  let suf = 0;
  while (
    suf < base.length - pre &&
    suf < other.length - pre &&
    base[base.length - 1 - suf] === other[other.length - 1 - suf]
  ) {
    suf += 1;
  }
  const a = base.slice(pre, base.length - suf);
  const b = other.slice(pre, other.length - suf);
  if (a.length === 0 && b.length === 0) return [];
  if ((a.length + 1) * (b.length + 1) > MAX_LCS_CELLS) return null;

  const n = a.length;
  const m = b.length;
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * (m + 1));
  for (let i = n - 1; i >= 0; i -= 1) {
    for (let j = m - 1; j >= 0; j -= 1) {
      dp[i * w + j] = a[i] === b[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let cur: Hunk | null = null;
  const flush = () => {
    if (cur) {
      hunks.push(cur);
      cur = null;
    }
  };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      flush();
      i += 1;
      j += 1;
    } else if (j < m && (i >= n || dp[i * w + j + 1] >= dp[(i + 1) * w + j])) {
      if (!cur) cur = { start: pre + i, end: pre + i, lines: [], side };
      cur.lines.push(b[j]);
      j += 1;
    } else {
      if (!cur) cur = { start: pre + i, end: pre + i, lines: [], side };
      cur.end = pre + i + 1;
      i += 1;
    }
  }
  flush();
  return hunks;
}

function applySide(base: string[], from: number, to: number, hunks: Hunk[]): string[] {
  const out: string[] = [];
  let pos = from;
  for (const h of hunks) {
    out.push(...base.slice(pos, h.start));
    out.push(...h.lines);
    pos = h.end;
  }
  out.push(...base.slice(pos, to));
  return out;
}

export function threeWayMergeText(
  baseText: string,
  oursText: string,
  theirsText: string,
  labels: { ours?: string; theirs?: string } = {},
): ThreeWayMergeResult {
  if (oursText === theirsText) return { clean: true, mergedText: oursText, conflictCount: 0 };
  if (oursText === baseText) return { clean: true, mergedText: theirsText, conflictCount: 0 };
  if (theirsText === baseText) return { clean: true, mergedText: oursText, conflictCount: 0 };

  const base = splitLines(baseText);
  const ours = splitLines(oursText);
  const theirs = splitLines(theirsText);
  const oursLabel = labels.ours || 'yours (local)';
  const theirsLabel = labels.theirs || 'team (incoming)';

  const hOurs = computeHunks(base, ours, 'ours');
  const hTheirs = computeHunks(base, theirs, 'theirs');
  if (!hOurs || !hTheirs) {
    return {
      clean: false,
      mergedText: [`<<<<<<< ${oursLabel}`, ...ours, '=======', ...theirs, `>>>>>>> ${theirsLabel}`].join('\n'),
      conflictCount: 1,
    };
  }

  const all = [...hOurs, ...hTheirs].sort((x, y) => x.start - y.start || x.end - y.end);
  const out: string[] = [];
  let basePos = 0;
  let conflicts = 0;
  let idx = 0;
  while (idx < all.length) {
    const group: Hunk[] = [all[idx]];
    let gStart = all[idx].start;
    let gEnd = all[idx].end;
    idx += 1;
    // Group overlapping / touching hunks (adjacent edits are treated as overlapping, like git)
    while (idx < all.length && all[idx].start <= gEnd) {
      group.push(all[idx]);
      gEnd = Math.max(gEnd, all[idx].end);
      gStart = Math.min(gStart, all[idx].start);
      idx += 1;
    }
    out.push(...base.slice(basePos, gStart));
    const gOurs = group.filter((h) => h.side === 'ours');
    const gTheirs = group.filter((h) => h.side === 'theirs');
    if (gTheirs.length === 0) {
      out.push(...applySide(base, gStart, gEnd, gOurs));
    } else if (gOurs.length === 0) {
      out.push(...applySide(base, gStart, gEnd, gTheirs));
    } else {
      const oursRegion = applySide(base, gStart, gEnd, gOurs);
      const theirsRegion = applySide(base, gStart, gEnd, gTheirs);
      if (oursRegion.join('\n') === theirsRegion.join('\n')) {
        out.push(...oursRegion);
      } else {
        conflicts += 1;
        out.push(`<<<<<<< ${oursLabel}`, ...oursRegion, '=======', ...theirsRegion, `>>>>>>> ${theirsLabel}`);
      }
    }
    basePos = gEnd;
  }
  out.push(...base.slice(basePos));
  return { clean: conflicts === 0, mergedText: out.join('\n'), conflictCount: conflicts };
}

// --- Merge base (common ancestor) cache stored inside the project folder ---

export const MERGE_BASE_DIR = '.workspace-merge-base';

function baseFileFor(folderPath: string, relPath: string): string {
  const clean = String(relPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
  const hash = crypto.createHash('sha1').update(clean).digest('hex');
  return path.join(folderPath, MERGE_BASE_DIR, `${hash}.base`);
}

export function readMergeBase(folderPath: string, relPath: string): string | null {
  try {
    const f = baseFileFor(folderPath, relPath);
    return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
  } catch {
    return null;
  }
}

export function writeMergeBase(folderPath: string, relPath: string, content: string): void {
  try {
    const f = baseFileFor(folderPath, relPath);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content, 'utf8');
  } catch {
    // best-effort cache
  }
}

export function deleteMergeBase(folderPath: string, relPath: string): void {
  try {
    const f = baseFileFor(folderPath, relPath);
    if (fs.existsSync(f)) fs.rmSync(f, { force: true });
  } catch {
    // ignore
  }
}
