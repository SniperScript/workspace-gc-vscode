import * as fs from 'fs';
import * as path from 'path';
import type { ResolvedSyntaxTokens, ResolvedVsCodeTheme } from './types';

interface TextMateRule {
  scope?: string | string[];
  settings?: {
    foreground?: string;
    fontStyle?: string;
  };
}

interface RawThemeJson {
  name?: string;
  type?: string;
  include?: string;
  colors?: Record<string, string>;
  tokenColors?: TextMateRule[];
}

/**
 * Strips `//` and `/* ... * /` comments + trailing commas from VS Code JSONC theme files
 * while preserving strings containing `//` (such as URLs).
 */
export function parseJsonc<T>(raw: string): T {
  let out = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < raw.length) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === '/' && next === '/') {
      i += 2;
      while (i < raw.length && raw[i] !== '\n') i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  // Remove trailing commas before `}` or `]`
  const cleaned = out.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(cleaned) as T;
}

export function loadThemeFileRecursive(
  themeFilePath: string,
  depth = 0,
): { colors: Record<string, string>; tokenColors: TextMateRule[]; type?: string } {
  if (depth > 5 || !fs.existsSync(themeFilePath)) {
    return { colors: {}, tokenColors: [] };
  }

  try {
    const raw = fs.readFileSync(themeFilePath, 'utf8');
    const parsed = parseJsonc<RawThemeJson>(raw);
    let baseColors: Record<string, string> = {};
    let baseTokens: TextMateRule[] = [];

    if (parsed.include) {
      const parentPath = path.resolve(path.dirname(themeFilePath), parsed.include);
      const parent = loadThemeFileRecursive(parentPath, depth + 1);
      baseColors = parent.colors;
      baseTokens = parent.tokenColors;
    }

    return {
      type: parsed.type,
      colors: { ...baseColors, ...(parsed.colors || {}) },
      tokenColors: [...baseTokens, ...(parsed.tokenColors || [])],
    };
  } catch {
    return { colors: {}, tokenColors: [] };
  }
}

function normalizeScopes(scope: string | string[] | undefined): string[] {
  if (!scope) return [];
  const arr = Array.isArray(scope) ? scope : [scope];
  return arr
    .flatMap((s) => s.split(','))
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export function extractSyntaxFromRules(
  rules: TextMateRule[],
  isLight: boolean,
): ResolvedSyntaxTokens {
  const defaults: ResolvedSyntaxTokens = isLight
    ? {
        keyword: '#af00db',
        string: '#098658',
        number: '#098658',
        comment: '#6a737d',
        func: '#795e26',
        type: '#267f99',
        variable: '#001080',
        operator: '#383a42',
      }
    : {
        keyword: '#c586c0',
        string: '#6a9955',
        number: '#b5cea8',
        comment: '#6a9955',
        func: '#dcdcaa',
        type: '#4ec9b0',
        variable: '#9cdcfe',
        operator: '#d4d4d4',
      };

  const out = { ...defaults };

  const matchesAny = (scopes: string[], targets: string[]) =>
    scopes.some((s) => targets.some((t) => s === t || s.startsWith(`${t}.`)));

  for (const rule of rules) {
    const fg = rule.settings?.foreground;
    if (!fg || !fg.startsWith('#')) continue;
    const scopes = normalizeScopes(rule.scope);
    if (scopes.length === 0) continue;

    if (matchesAny(scopes, ['comment', 'punctuation.definition.comment'])) {
      out.comment = fg;
    }
    if (matchesAny(scopes, ['keyword.operator'])) {
      out.operator = fg;
    } else if (matchesAny(scopes, ['keyword.control', 'storage.type', 'storage.modifier', 'keyword'])) {
      out.keyword = fg;
    }
    if (matchesAny(scopes, ['string', 'string.quoted'])) {
      out.string = fg;
    }
    if (matchesAny(scopes, ['constant.numeric', 'constant.language', 'constant'])) {
      out.number = fg;
    }
    if (matchesAny(scopes, ['entity.name.function', 'support.function'])) {
      out.func = fg;
    }
    if (matchesAny(scopes, ['entity.name.type', 'support.type', 'entity.name.class'])) {
      out.type = fg;
    }
    if (matchesAny(scopes, ['variable', 'entity.name.variable', 'meta.parameter'])) {
      out.variable = fg;
    }
  }

  return out;
}

export interface ThemeResolutionInputs {
  activeThemeName: string;
  isLight: boolean;
  fontFamily: string;
  fontSize: number;
  themeJsonPath?: string;
  colorCustomizations?: Record<string, unknown>;
  tokenColorCustomizations?: Record<string, unknown>;
  materialPrimaryColor?: string;
}

/**
 * Combines the active VS Code theme's `.json` colors & tokenColors with the user's
 * `settings.json` overrides (`workbench.colorCustomizations`, `editor.tokenColorCustomizations`,
 * and theme-specific `[Theme Name]` blocks like `[Material Code]`).
 */
export function buildResolvedTheme(input: ThemeResolutionInputs): ResolvedVsCodeTheme {
  const loaded = input.themeJsonPath
    ? loadThemeFileRecursive(input.themeJsonPath)
    : { colors: {}, tokenColors: [] };

  const colors: Record<string, string> = { ...loaded.colors };
  const rules: TextMateRule[] = [...loaded.tokenColors];

  const bracketKey = `[${input.activeThemeName}]`;

  // Merge workbench.colorCustomizations (global + [ThemeName] block)
  if (input.colorCustomizations && typeof input.colorCustomizations === 'object') {
    for (const [k, v] of Object.entries(input.colorCustomizations)) {
      if (typeof v === 'string') colors[k] = v;
    }
    const scoped = input.colorCustomizations[bracketKey];
    if (scoped && typeof scoped === 'object') {
      for (const [k, v] of Object.entries(scoped as Record<string, unknown>)) {
        if (typeof v === 'string') colors[k] = v;
      }
    }
  }

  // Respect Material Code's primaryColor override if set in settings.json
  if (input.materialPrimaryColor && /^#[0-9a-fA-F]{6}$/.test(input.materialPrimaryColor)) {
    colors['material.primaryOverride'] = input.materialPrimaryColor;
  }

  // Merge editor.tokenColorCustomizations (global + [ThemeName] block)
  const applyTokenCust = (block: Record<string, unknown>) => {
    if (typeof block.comments === 'string') {
      rules.push({ scope: 'comment', settings: { foreground: block.comments } });
    }
    if (typeof block.strings === 'string') {
      rules.push({ scope: 'string', settings: { foreground: block.strings } });
    }
    if (typeof block.keywords === 'string') {
      rules.push({ scope: 'keyword', settings: { foreground: block.keywords } });
    }
    if (typeof block.numbers === 'string') {
      rules.push({ scope: 'constant.numeric', settings: { foreground: block.numbers } });
    }
    if (typeof block.functions === 'string') {
      rules.push({ scope: 'entity.name.function', settings: { foreground: block.functions } });
    }
    if (typeof block.types === 'string') {
      rules.push({ scope: 'entity.name.type', settings: { foreground: block.types } });
    }
    if (typeof block.variables === 'string') {
      rules.push({ scope: 'variable', settings: { foreground: block.variables } });
    }
    if (Array.isArray(block.textMateRules)) {
      rules.push(...(block.textMateRules as TextMateRule[]));
    }
  };

  if (input.tokenColorCustomizations && typeof input.tokenColorCustomizations === 'object') {
    applyTokenCust(input.tokenColorCustomizations);
    const scopedTok = input.tokenColorCustomizations[bracketKey];
    if (scopedTok && typeof scopedTok === 'object') {
      applyTokenCust(scopedTok as Record<string, unknown>);
    }
  }

  return {
    themeName: input.activeThemeName,
    isLight: input.isLight,
    fontFamily: input.fontFamily || 'monospace',
    fontSize: input.fontSize || 13,
    colors,
    syntax: extractSyntaxFromRules(rules, input.isLight),
  };
}
