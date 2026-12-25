import { execFileSync, execSync } from 'child_process';
import { createTwoFilesPatch } from 'diff';
import * as fs from 'fs';
import * as path from 'path';
import { isSensitiveFilePath, resolveJailedPath } from './security';

const IGNORED_DIRS = new Set([
  '.git',
  '.venv',
  'node_modules',
  '__pycache__',
  '.pytest_cache',
  '.workspace-worktrees',
  'dist',
  'out',
  '.next',
  'build',
]);

export const READ_ONLY_TOOLS = new Set([
  'list_files',
  'read_file',
  'search_code',
  'git_status',
  'git_diff',
  'peer_list_files',
  'peer_read_file',
]);

function runGit(cwd: string, args: string[]): { ok: boolean; output: string } {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      timeout: 20000,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ok: true, output: out.trim() };
  } catch (err: unknown) {
    const e = err as { stdout?: Buffer; stderr?: Buffer; message?: string };
    const stdout = e.stdout ? String(e.stdout) : '';
    const stderr = e.stderr ? String(e.stderr) : e.message || 'git error';
    return { ok: false, output: `${stdout}\n${stderr}`.trim() };
  }
}

export function getActiveBranch(dir: string): string {
  if (!dir || !fs.existsSync(dir)) return 'main';
  const res = runGit(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return res.ok && res.output ? res.output : 'main';
}

export function buildToolPreview(
  folderPath: string,
  toolName: string,
  toolArgs: Record<string, unknown>,
): string {
  if (!folderPath || !fs.existsSync(folderPath)) {
    return JSON.stringify(toolArgs, null, 2);
  }
  const root = fs.realpathSync(path.resolve(folderPath));
  if (toolName === 'write_file') {
    const rel = String(toolArgs.path || '');
    const content = String(toolArgs.content || '');
    const target = resolveJailedPath(root, rel);
    const oldContent = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    return createTwoFilesPatch(`a/${rel}`, `b/${rel}`, oldContent, content, '', '');
  }
  if (toolName === 'patch_file') {
    const rel = String(toolArgs.path || '');
    const oldText = String(toolArgs.old_text || '');
    const newText = String(toolArgs.new_text || '');
    const target = resolveJailedPath(root, rel);
    const existing = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
    const updated = oldText && existing.includes(oldText) ? existing.replace(oldText, () => newText) : existing;
    return createTwoFilesPatch(`a/${rel}`, `b/${rel}`, existing, updated, '', '');
  }
  if (toolName === 'delete_file') {
    const rel = String(toolArgs.path || '');
    const target = resolveJailedPath(root, rel);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) {
      const oldContent = fs.readFileSync(target, 'utf8');
      return createTwoFilesPatch(`a/${rel}`, `/dev/null`, oldContent, '', '', '');
    }
    return `DELETE ${rel} (inside ${root})`;
  }
  if (toolName === 'create_directory') {
    return `MKDIR ${String(toolArgs.path || '')} (inside ${root})`;
  }
  if (toolName === 'move_file') {
    return `MOVE ${String(toolArgs.from || '')} -> ${String(toolArgs.to || '')} (inside ${root})`;
  }
  if (toolName === 'run_command') {
    return `# Working directory: ${root}\n$ ${String(toolArgs.command || '')}`;
  }
  return JSON.stringify(toolArgs, null, 2);
}

export interface ToolExecutionResult {
  ok: boolean;
  output: string;
  diff?: string;
  filePath?: string;
  oldContent?: string;
  newContent?: string;
  activeBranch: string;
}

export function executeRoomTool(
  folderPath: string,
  toolName: string,
  toolArgs: Record<string, unknown> = {},
): ToolExecutionResult {
  if (!folderPath || !fs.existsSync(folderPath)) {
    return {
      ok: false,
      output: 'No project folder is bound to this Group Chat yet. The host can bind a folder from the Group Chats tree.',
      activeBranch: 'unbound',
    };
  }

  const cwd = fs.realpathSync(path.resolve(folderPath));
  const activeBranch = getActiveBranch(cwd);

  try {
    if (toolName === 'list_files') {
      const target = resolveJailedPath(cwd, String(toolArgs.path || '.'));
      if (!fs.existsSync(target)) {
        return { ok: false, output: `Path not found: ${toolArgs.path}`, activeBranch };
      }
      const entries: string[] = [];
      const walk = (dir: string, depth: number) => {
        if (depth > 3 || entries.length >= 160) return;
        const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
        for (const item of items) {
          if (IGNORED_DIRS.has(item.name)) continue;
          const full = path.join(dir, item.name);
          const rel = path.relative(cwd, full);
          if (isSensitiveFilePath(rel)) continue;
          if (item.isSymbolicLink()) continue;
          if (item.isDirectory()) walk(full, depth + 1);
          else {
            entries.push(rel);
            if (entries.length >= 160) return;
          }
        }
      };
      walk(target, 0);
      return { ok: true, output: entries.join('\n') || '(empty folder)', activeBranch };
    }

    if (toolName === 'read_file') {
      const rel = String(toolArgs.path || '');
      const target = resolveJailedPath(cwd, rel);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { ok: false, output: `File not found: ${rel}`, activeBranch };
      }
      const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
      const start = Math.max(1, Number(toolArgs.start_line) || 1);
      const end = Math.min(lines.length, Number(toolArgs.end_line) || Math.min(lines.length, start + 299));
      const numbered: string[] = [];
      for (let i = start; i <= end; i += 1) {
        numbered.push(`${i}: ${lines[i - 1]}`);
      }
      return { ok: true, output: numbered.join('\n') || '(empty file)', activeBranch };
    }

    if (toolName === 'search_code') {
      const q = String(toolArgs.query || '').trim().toLowerCase();
      if (!q) return { ok: false, output: 'Empty search query.', activeBranch };
      const hits: string[] = [];
      const walk = (dir: string) => {
        if (hits.length >= 50) return;
        for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
          if (IGNORED_DIRS.has(item.name) || item.isSymbolicLink()) continue;
          const full = path.join(dir, item.name);
          const rel = path.relative(cwd, full);
          if (isSensitiveFilePath(rel)) continue;
          if (item.isDirectory()) {
            walk(full);
          } else {
            const stat = fs.statSync(full);
            if (stat.size > 400_000) continue;
            const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
            for (let i = 0; i < lines.length; i += 1) {
              if (lines[i].toLowerCase().includes(q)) {
                hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 140)}`);
                if (hits.length >= 50) return;
              }
            }
          }
        }
      };
      walk(cwd);
      return { ok: true, output: hits.join('\n') || `No matches for "${toolArgs.query}".`, activeBranch };
    }

    if (toolName === 'write_file') {
      const rel = String(toolArgs.path || '');
      const content = String(toolArgs.content || '');
      const target = resolveJailedPath(cwd, rel);
      const oldContent = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, content, 'utf8');
      const diff = createTwoFilesPatch(`a/${rel}`, `b/${rel}`, oldContent, content, '', '');
      return {
        ok: true,
        output: `Updated ${rel} (${content.length} bytes).`,
        diff,
        filePath: rel,
        oldContent,
        newContent: content,
        activeBranch,
      };
    }

    if (toolName === 'patch_file') {
      const rel = String(toolArgs.path || '').trim();
      const oldText = String(toolArgs.old_text ?? '');
      const newText = String(toolArgs.new_text ?? '');
      if (!rel) return { ok: false, output: 'Missing file path.', activeBranch };
      if (!oldText) return { ok: false, output: 'Missing non-empty old_text to replace.', activeBranch };
      const target = resolveJailedPath(cwd, rel);
      if (!fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return { ok: false, output: `File not found: ${rel}`, activeBranch };
      }
      const oldContent = fs.readFileSync(target, 'utf8');
      const idx = oldContent.indexOf(oldText);
      if (idx < 0) {
        return { ok: false, output: `old_text not found in ${rel}. Read the file first and match exact text.`, activeBranch };
      }
      const newContent = oldContent.slice(0, idx) + newText + oldContent.slice(idx + oldText.length);
      fs.writeFileSync(target, newContent, 'utf8');
      const diff = createTwoFilesPatch(`a/${rel}`, `b/${rel}`, oldContent, newContent, '', '');
      return {
        ok: true,
        output: `Patched ${rel} (${oldText.length} -> ${newText.length} bytes).`,
        diff,
        filePath: rel,
        oldContent,
        newContent,
        activeBranch,
      };
    }

    if (toolName === 'delete_file') {
      const rel = String(toolArgs.path || '').trim();
      if (!rel || rel === '.' || rel === '/') {
        return { ok: false, output: 'Refusing to delete project root.', activeBranch };
      }
      const target = resolveJailedPath(cwd, rel);
      if (target === cwd) {
        return { ok: false, output: 'Refusing to delete project root.', activeBranch };
      }
      if (!fs.existsSync(target)) {
        return { ok: false, output: `Path not found: ${rel}`, activeBranch };
      }
      const stat = fs.statSync(target);
      const oldContent = stat.isFile() ? fs.readFileSync(target, 'utf8') : '';
      fs.rmSync(target, { recursive: stat.isDirectory(), force: false });
      const diff = stat.isFile()
        ? createTwoFilesPatch(`a/${rel}`, `/dev/null`, oldContent, '', '', '')
        : `Deleted directory ${rel}`;
      return {
        ok: true,
        output: `Deleted ${stat.isDirectory() ? 'directory' : 'file'} ${rel}.`,
        diff,
        filePath: rel,
        oldContent,
        newContent: '',
        activeBranch,
      };
    }

    if (toolName === 'create_directory') {
      const rel = String(toolArgs.path || '').trim();
      if (!rel) return { ok: false, output: 'Empty directory path.', activeBranch };
      const target = resolveJailedPath(cwd, rel);
      fs.mkdirSync(target, { recursive: true });
      return {
        ok: true,
        output: `Created directory ${rel}.`,
        filePath: rel,
        activeBranch,
      };
    }

    if (toolName === 'move_file') {
      const fromRel = String(toolArgs.from || '').trim();
      const toRel = String(toolArgs.to || '').trim();
      if (!fromRel || !toRel) {
        return { ok: false, output: 'Both "from" and "to" paths are required.', activeBranch };
      }
      const src = resolveJailedPath(cwd, fromRel);
      const dst = resolveJailedPath(cwd, toRel);
      if (!fs.existsSync(src)) {
        return { ok: false, output: `Source path not found: ${fromRel}`, activeBranch };
      }
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.renameSync(src, dst);
      return {
        ok: true,
        output: `Moved ${fromRel} -> ${toRel}.`,
        filePath: toRel,
        activeBranch,
      };
    }

    if (toolName === 'run_command') {
      const cmd = String(toolArgs.command || '').trim();
      if (!cmd) return { ok: false, output: 'Empty command.', activeBranch };
      try {
        const out = execSync(cmd, {
          cwd,
          encoding: 'utf8',
          timeout: 60000,
          maxBuffer: 2 * 1024 * 1024,
        });
        return { ok: true, output: `[exit 0]\n${out.trim()}`.trim(), activeBranch };
      } catch (err: unknown) {
        const e = err as { status?: number; stdout?: string; stderr?: string; message?: string };
        const code = e.status ?? 1;
        const combined = `${e.stdout || ''}\n${e.stderr || e.message || ''}`.trim();
        return { ok: false, output: `[exit ${code}]\n${combined}`, activeBranch };
      }
    }

    if (toolName === 'git_status') {
      const res = runGit(cwd, ['status', '--short', '--branch']);
      return { ok: res.ok, output: res.output || 'Not a git repository.', activeBranch };
    }

    if (toolName === 'git_diff') {
      const res = runGit(cwd, ['diff']);
      return {
        ok: res.ok,
        output: res.output || '(no uncommitted changes)',
        diff: res.output || undefined,
        activeBranch,
      };
    }

    return { ok: false, output: `Unknown tool: ${toolName}`, activeBranch };
  } catch (err: unknown) {
    return {
      ok: false,
      output: err instanceof Error ? err.message : String(err),
      activeBranch,
    };
  }
}
