import * as crypto from 'crypto';

export function buildChatWebviewHtml(): string {
  const nonce = crypto.randomBytes(18).toString('base64');

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob: https:; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Workspace</title>
  <style>
    :root {
      --gc-bg: var(--vscode-sideBar-background, var(--vscode-editor-background, #181719));
      --gc-surface: var(--vscode-editor-background, #1c1b1e);
      --gc-fg: var(--vscode-foreground, #e4e0e2);
      --gc-muted: var(--vscode-descriptionForeground, #9a9699);
      --gc-card: var(--vscode-editorWidget-background, rgba(128,128,128,0.10));
      --gc-hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.14));
      --gc-input-bg: var(--vscode-input-background, #232125);
      --gc-input-fg: var(--vscode-input-foreground, var(--gc-fg));
      --gc-border: var(--vscode-widget-border, var(--vscode-panel-border, rgba(128,128,128,0.20)));
      --gc-accent: var(--vscode-button-background, #7c83ff);
      --gc-accent-fg: var(--vscode-button-foreground, #ffffff);
      --gc-accent-hover: var(--vscode-button-hoverBackground, var(--gc-accent));
      --gc-sec-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18));
      --gc-sec-fg: var(--vscode-button-secondaryForeground, var(--gc-fg));
      --gc-link: var(--vscode-textLink-foreground, var(--gc-accent));
      --gc-added: var(--vscode-gitDecoration-addedResourceForeground, #4ade80);
      --gc-deleted: var(--vscode-errorForeground, #f87171);
      --gc-warn: var(--vscode-editorWarning-foreground, #f59e0b);
      --gc-code-bg: var(--vscode-textCodeBlock-background, rgba(0,0,0,0.28));
      --gc-code-font: var(--vscode-editor-font-family, monospace);
      --gc-code-size: clamp(12px, 0.92vw, 13.5px);
      --gc-radius-sm: 10px;
      --gc-radius-md: 16px;
      --gc-radius-lg: 20px;
      --gc-radius-pill: 999px;

      /* Dynamic syntax tokens populated live from active VS Code theme .json + settings.json */
      --gc-syn-keyword: #c586c0;
      --gc-syn-string: #6a9955;
      --gc-syn-number: #b5cea8;
      --gc-syn-comment: #6a9955;
      --gc-syn-func: #dcdcaa;
      --gc-syn-type: #4ec9b0;
      --gc-syn-var: var(--gc-fg);
      --gc-syn-op: var(--gc-muted);
    }

    * { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      height: 100%;
      width: 100%;
      background: var(--gc-bg);
      color: var(--gc-fg);
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
      font-size: clamp(13.5px, 1.02vw, 15.5px);
      line-height: 1.48;
      overflow: hidden;
      -webkit-font-smoothing: antialiased;
    }

    button, select, input, textarea {
      font-family: inherit;
      font-size: inherit;
      color: inherit;
    }

    .app {
      display: flex;
      flex-direction: column;
      height: 100%;
      width: 100%;
      position: relative;
    }

    /* Curvy WhatsApp-inspired Top Header */
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 48px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--gc-border);
      background: color-mix(in srgb, var(--gc-card) 78%, var(--gc-bg));
      flex-shrink: 0;
      user-select: none;
    }
    .top-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }
    .xc-badge {
      width: 28px;
      height: 28px;
      border-radius: 10px;
      background: color-mix(in srgb, var(--gc-accent) 20%, transparent);
      border: 1px solid color-mix(in srgb, var(--gc-accent) 42%, transparent);
      color: var(--gc-link);
      font-weight: 800;
      font-size: 11px;
      letter-spacing: -0.02em;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .room-select {
      background: color-mix(in srgb, var(--gc-hover) 55%, transparent);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 4px 12px;
      font-weight: 700;
      font-size: 0.96em;
      max-width: 195px;
      cursor: pointer;
      outline: none;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .room-select:hover, .room-select:focus {
      background: var(--gc-hover);
      border-color: var(--gc-link);
    }
    .room-select option {
      background: var(--gc-input-bg);
      color: var(--gc-fg);
    }

    .info-chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: color-mix(in srgb, var(--gc-hover) 55%, transparent);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 3px 10px;
      font-size: 0.8em;
      color: var(--gc-muted);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .info-chip:hover, .info-chip.active {
      background: var(--gc-hover);
      color: var(--gc-fg);
      border-color: color-mix(in srgb, var(--gc-link) 55%, transparent);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--gc-added);
      display: inline-block;
      box-shadow: 0 0 6px color-mix(in srgb, var(--gc-added) 60%, transparent);
    }
    .dot.off { background: var(--gc-muted); opacity: 0.5; box-shadow: none; }

    .icon-row {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
      justify-content: flex-end;
    }
    .tbtn {
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--gc-radius-pill);
      padding: 5px 10px;
      font-size: 0.84em;
      font-weight: 500;
      color: var(--gc-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 5px;
      white-space: nowrap;
      transition: all 0.15s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .tbtn:hover, .tbtn.active {
      background: var(--gc-hover);
      border-color: var(--gc-border);
      color: var(--gc-fg);
    }
    .tbtn.quota-btn {
      background: color-mix(in srgb, var(--gc-card) 80%, transparent);
      border: 1px solid var(--gc-border);
      color: var(--gc-fg);
      padding: 4px 10px;
    }
    .tbtn.quota-btn:hover, .tbtn.quota-btn.active {
      border-color: var(--gc-link);
    }

    .btn-primary {
      background: var(--gc-accent);
      color: var(--gc-accent-fg);
      border: none;
      border-radius: var(--gc-radius-pill);
      padding: 7px 14px;
      font-size: 0.88em;
      font-weight: 600;
      cursor: pointer;
      transition: transform 0.12s ease, filter 0.15s ease;
    }
    .btn-primary:hover:not(:disabled) { filter: brightness(1.08); transform: translateY(-1px); }
    .btn-primary:disabled { opacity: 0.45; cursor: default; transform: none; }

    .btn-sec {
      background: var(--gc-sec-bg);
      color: var(--gc-sec-fg);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 6px 12px;
      font-size: 0.86em;
      font-weight: 500;
      cursor: pointer;
      transition: background 0.15s ease, border-color 0.15s ease;
    }
    .btn-sec:hover:not(:disabled) { background: var(--gc-hover); border-color: color-mix(in srgb, var(--gc-fg) 25%, transparent); }
    .btn-sec:disabled { opacity: 0.45; cursor: default; }

    .btn-danger {
      background: color-mix(in srgb, var(--gc-deleted) 16%, transparent);
      color: var(--gc-deleted);
      border: 1px solid color-mix(in srgb, var(--gc-deleted) 45%, transparent);
      border-radius: var(--gc-radius-pill);
      padding: 6px 12px;
      font-size: 0.86em;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-danger:hover { background: color-mix(in srgb, var(--gc-deleted) 26%, transparent); }

    /* Channel Pills Bar */
    .chan-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 7px 12px;
      border-bottom: 1px solid var(--gc-border);
      overflow-x: auto;
      flex-shrink: 0;
      background: color-mix(in srgb, var(--gc-bg) 92%, var(--gc-card));
    }
    .chan-bar::-webkit-scrollbar { height: 4px; }
    .chan-tab {
      background: color-mix(in srgb, var(--gc-hover) 40%, transparent);
      border: 1px solid transparent;
      border-radius: var(--gc-radius-pill);
      padding: 4px 12px;
      font-size: 0.84em;
      font-weight: 500;
      color: var(--gc-muted);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.15s ease;
    }
    .chan-tab:hover { background: var(--gc-hover); color: var(--gc-fg); }
    .chan-tab.active {
      background: color-mix(in srgb, var(--gc-accent) 22%, transparent);
      color: var(--gc-fg);
      border-color: color-mix(in srgb, var(--gc-accent) 55%, transparent);
      font-weight: 700;
    }
    .chan-tab.solo.active {
      background: color-mix(in srgb, var(--gc-warn) 18%, transparent);
      border-color: color-mix(in srgb, var(--gc-warn) 55%, transparent);
    }

    /* Curvy Floating Dropdown Drawers */
    .drawer {
      margin: 8px 12px 4px 12px;
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-lg);
      background: color-mix(in srgb, var(--gc-card) 92%, var(--gc-surface));
      padding: 14px 16px;
      font-size: 0.92em;
      max-height: 68%;
      overflow-y: auto;
      flex-shrink: 0;
      box-shadow: 0 12px 32px rgba(0, 0, 0, 0.28);
    }
    .drawer.drawer-open-anim {
      animation: slideDown 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes slideDown {
      from { opacity: 0; transform: translateY(-6px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 700;
      font-size: 1.04em;
      margin-bottom: 8px;
    }
    .drawer-desc {
      color: var(--gc-muted);
      font-size: 0.86em;
      margin-bottom: 10px;
      line-height: 1.45;
      padding: 8px 11px;
      border-radius: var(--gc-radius-sm);
      background: color-mix(in srgb, var(--gc-bg) 60%, transparent);
      border: 1px solid var(--gc-border);
    }

    .stat-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(110px, 1fr));
      gap: 8px;
      margin: 8px 0 12px 0;
    }
    .stat-card {
      padding: 9px 11px;
      border-radius: var(--gc-radius-md);
      background: var(--gc-bg);
      border: 1px solid var(--gc-border);
    }
    .stat-val { font-weight: 800; font-size: 1.15em; }
    .stat-lbl { font-size: 0.78em; color: var(--gc-muted); }

    .field {
      width: 100%;
      background: var(--gc-input-bg);
      color: var(--gc-input-fg);
      border: 1px solid var(--gc-border);
      border-radius: 12px;
      padding: 8px 12px;
      font-size: 0.92em;
      outline: none;
      transition: border-color 0.15s ease;
    }
    .field:focus { border-color: var(--gc-link); }
    .row { display: flex; align-items: center; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
    .row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 8px; flex-wrap: wrap; }
    .muted { color: var(--gc-muted); font-size: 0.85em; line-height: 1.42; }
    .mono { font-family: var(--gc-code-font); font-size: 0.86em; }

    .card-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 12px;
      border-radius: var(--gc-radius-md);
      border: 1px solid var(--gc-border);
      background: var(--gc-bg);
      margin-top: 7px;
    }

    /* Authentic Antigravity Usage Panel (Matches Antigravity App UI) */
    .agy-usage-group {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--gc-border);
    }
    .agy-usage-group:first-of-type { margin-top: 4px; border-top: none; padding-top: 2px; }
    .agy-group-title {
      font-weight: 700;
      font-size: 0.98em;
      margin-bottom: 2px;
    }
    .agy-group-sub {
      font-size: 0.78em;
      color: var(--gc-muted);
      margin-bottom: 8px;
    }
    .agy-bucket-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 8px 4px;
    }
    .agy-bucket-left { display: flex; flex-direction: column; gap: 2px; }
    .agy-bucket-name { font-size: 0.94em; font-weight: 500; }
    .agy-bucket-reset { font-size: 0.82em; color: var(--gc-muted); }
    .agy-bucket-right {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      font-size: 0.92em;
      font-weight: 600;
      white-space: nowrap;
    }
    .agy-pct-warn { color: var(--gc-warn); }
    .agy-pct-muted { color: var(--gc-muted); font-weight: 500; }
    .agy-plan-footer {
      margin-top: 12px;
      padding-top: 10px;
      border-top: 1px solid var(--gc-border);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    /* Pinned Banner */
    .pins-bar {
      padding: 7px 14px;
      border-bottom: 1px solid var(--gc-border);
      font-size: 0.84em;
      background: color-mix(in srgb, var(--gc-accent) 10%, var(--gc-bg));
      flex-shrink: 0;
      cursor: pointer;
      transition: background 0.14s ease;
    }
    .pins-bar:hover {
      background: color-mix(in srgb, var(--gc-accent) 18%, var(--gc-bg));
    }

    /* WhatsApp-Style Chat Stream */
    .stream {
      flex: 1;
      overflow-y: auto;
      padding: 12px 14px 8px 14px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .stream::-webkit-scrollbar, .drawer::-webkit-scrollbar, pre::-webkit-scrollbar {
      width: 6px; height: 6px;
    }
    .stream::-webkit-scrollbar-thumb, .drawer::-webkit-scrollbar-thumb, pre::-webkit-scrollbar-thumb {
      background: rgba(128,128,128,0.28);
      border-radius: 99px;
    }

    .empty-state {
      margin: auto;
      text-align: center;
      max-width: 340px;
      padding: 28px 18px;
      border-radius: var(--gc-radius-lg);
      background: color-mix(in srgb, var(--gc-card) 75%, transparent);
      border: 1px solid var(--gc-border);
    }
    .empty-title {
      font-weight: 700;
      font-size: 1.1em;
      margin-bottom: 6px;
    }

    .msg-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      max-width: 100%;
    }
    .msg-row.grouped {
      margin-top: -5px;
    }
    .msg-row.grouped .avatar-spacer {
      width: 28px;
      flex-shrink: 0;
    }
    .msg-row.me { justify-content: flex-end; }
    .msg-row.system { justify-content: center; }

    .avatar {
      width: 28px;
      height: 28px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 0.78em;
      flex-shrink: 0;
      color: #ffffff;
      user-select: none;
      margin-bottom: 2px;
      overflow: hidden;
      text-overflow: clip;
      white-space: nowrap;
      position: relative;
    }
    .avatar img.avatar-img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
      border-radius: 50%;
    }

    .msg-col {
      display: flex;
      flex-direction: column;
      gap: 3px;
      max-width: 84%;
      min-width: 0;
    }
    .msg-row.me .msg-col { align-items: flex-end; }
    .msg-row.ai .msg-col { max-width: 92%; }

    .bubble {
      padding: 7px 12px;
      border-radius: 16px 16px 16px 5px;
      background: color-mix(in srgb, var(--gc-card) 92%, var(--gc-hover));
      border: 1px solid var(--gc-border);
      word-break: break-word;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
      min-width: 120px;
    }
    .msg-row.me .bubble {
      background: color-mix(in srgb, var(--gc-accent) 22%, var(--gc-card));
      border-color: color-mix(in srgb, var(--gc-accent) 42%, var(--gc-border));
      border-radius: 16px 16px 5px 16px;
    }
    .msg-row.ai .bubble {
      background: color-mix(in srgb, var(--gc-surface) 92%, var(--gc-card));
      border-color: color-mix(in srgb, var(--gc-link) 34%, var(--gc-border));
      border-left: 2.5px solid color-mix(in srgb, var(--gc-link) 72%, var(--gc-accent));
      border-radius: 14px 16px 16px 6px;
      padding: 9px 13px;
    }
    .msg-row.ai.err .bubble {
      background: color-mix(in srgb, var(--gc-deleted) 10%, var(--gc-surface));
      border-color: color-mix(in srgb, var(--gc-deleted) 48%, var(--gc-border));
    }

    .msg-sender {
      font-size: 0.92em;
      font-weight: 700;
      margin-bottom: 3px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
    }
    .msg-sender-left {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      flex-wrap: wrap;
      min-width: 0;
    }
    .msg-time-top {
      font-size: 0.78em;
      font-weight: 500;
      color: var(--gc-muted);
      white-space: nowrap;
      flex-shrink: 0;
      margin-left: auto;
    }
    .chan-tab-wrap {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .chan-mini-act {
      background: transparent;
      border: none;
      color: var(--gc-muted);
      cursor: pointer;
      padding: 2px 5px;
      border-radius: 999px;
      font-size: 0.78em;
      line-height: 1;
    }
    .chan-mini-act:hover { background: var(--gc-hover); color: var(--gc-fg); }
    .chan-mini-act.del:hover { color: var(--gc-deleted); }
    .badge {
      font-size: 0.72em;
      font-weight: 600;
      padding: 1px 7px;
      border-radius: var(--gc-radius-pill);
      background: color-mix(in srgb, var(--gc-accent) 18%, transparent);
      color: var(--gc-link);
    }
    .badge.admin {
      background: color-mix(in srgb, var(--gc-added) 16%, transparent);
      color: var(--gc-added);
    }
    .badge.owner {
      background: color-mix(in srgb, var(--gc-warn) 18%, transparent);
      color: var(--gc-warn);
    }

    .sys-pill {
      font-size: 0.82em;
      color: var(--gc-muted);
      text-align: center;
      padding: 6px 13px;
      border-radius: 14px;
      background: color-mix(in srgb, var(--gc-card) 78%, transparent);
      border: 1px solid var(--gc-border);
      max-width: 92%;
      word-break: break-word;
    }
    .sys-pill.err {
      text-align: left;
      color: var(--gc-fg);
      background: color-mix(in srgb, var(--gc-deleted) 10%, var(--gc-card));
      border-color: color-mix(in srgb, var(--gc-deleted) 48%, var(--gc-border));
      padding: 9px 13px;
      border-radius: 14px;
    }
    .err-head {
      font-weight: 700;
      color: var(--gc-deleted);
      margin-bottom: 3px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .err-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 8px;
      flex-wrap: wrap;
    }
    .file-link-chip {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, var(--gc-link) 38%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-link) 12%, transparent);
      color: var(--gc-link);
      font-family: var(--gc-code-font);
      font-size: 0.88em;
      cursor: pointer;
      vertical-align: baseline;
    }
    .file-link-chip:hover {
      background: color-mix(in srgb, var(--gc-link) 22%, transparent);
    }
    .ext-link {
      color: var(--gc-link);
      text-decoration: underline;
      text-decoration-color: color-mix(in srgb, var(--gc-link) 45%, transparent);
    }
    .md-h { font-weight: 700; margin: 6px 0 3px 0; line-height: 1.3; }
    .md-h1 { font-size: 1.15em; }
    .md-h2 { font-size: 1.07em; }
    .md-h3 { font-size: 1.0em; }
    .md-list { margin: 4px 0 4px 18px; padding: 0; }
    .md-list li { margin: 2px 0; }
    .md-quote {
      border-left: 3px solid var(--gc-link);
      padding: 3px 9px;
      margin: 4px 0;
      color: var(--gc-muted);
      background: color-mix(in srgb, var(--gc-bg) 45%, transparent);
      border-radius: 2px 8px 8px 2px;
    }

    .reply-quote {
      border-left: 3px solid var(--gc-link);
      background: color-mix(in srgb, var(--gc-bg) 55%, transparent);
      border-radius: 3px 10px 10px 3px;
      padding: 4px 9px;
      font-size: 0.82em;
      color: var(--gc-muted);
      margin-bottom: 6px;
      cursor: pointer;
      transition: background 0.14s ease, transform 0.12s ease;
    }
    .reply-quote:hover {
      background: color-mix(in srgb, var(--gc-accent) 14%, var(--gc-bg));
    }
    .msg-row.msg-jump-highlight .bubble {
      animation: jumpPulse 1.25s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes jumpPulse {
      0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--gc-link) 60%, transparent); }
      28% { box-shadow: 0 0 0 4px color-mix(in srgb, var(--gc-link) 45%, transparent); }
      100% { box-shadow: 0 0 0 0 transparent; }
    }
    .pill-mini:active, .rx-chip:active, .model-picker-btn:active, .effort-picker-btn:active {
      transform: scale(0.96);
    }
    .btn-primary:active, .btn-sec:active, .tbtn:active {
      transform: scale(0.97);
    }

    .msg-body { line-height: 1.5; }
    .msg-body p { margin: 0 0 6px 0; }
    .msg-body p:last-child { margin-bottom: 0; }
    .msg-body code.inline {
      font-family: var(--gc-code-font);
      font-size: 0.9em;
      background: var(--gc-code-bg);
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid var(--gc-border);
    }
    .mention-chip {
      color: var(--gc-link);
      background: color-mix(in srgb, var(--gc-link) 15%, transparent);
      border-radius: 6px;
      padding: 1px 5px;
      font-weight: 600;
    }

    .msg-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 5px;
      font-size: 0.76em;
      color: var(--gc-muted);
    }
    .ticks { color: var(--gc-link); font-weight: 700; margin-left: 3px; }

    /* Interactive Poll Card inside Chat Bubble */
    .poll-card {
      min-width: 240px;
      margin-top: 4px;
    }
    .poll-q { font-weight: 700; font-size: 1em; margin-bottom: 3px; }
    .poll-sub { font-size: 0.78em; color: var(--gc-muted); margin-bottom: 8px; }
    .poll-opt {
      position: relative;
      overflow: hidden;
      width: 100%;
      text-align: left;
      background: var(--gc-bg);
      border: 1px solid var(--gc-border);
      border-radius: 12px;
      padding: 8px 12px;
      margin-top: 6px;
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      transition: border-color 0.15s ease;
    }
    .poll-opt:hover { border-color: var(--gc-link); }
    .poll-opt.voted { border-color: var(--gc-added); }
    .poll-bar {
      position: absolute;
      left: 0; top: 0; bottom: 0;
      background: color-mix(in srgb, var(--gc-accent) 22%, transparent);
      pointer-events: none;
      transition: width 0.25s ease;
    }
    .poll-opt.voted .poll-bar {
      background: color-mix(in srgb, var(--gc-added) 22%, transparent);
    }
    .poll-opt-lbl, .poll-opt-stat { position: relative; z-index: 1; font-size: 0.9em; }
    .poll-opt-stat { font-size: 0.8em; color: var(--gc-muted); font-weight: 600; }

    /* Code Blocks colored from active VS Code theme .json */
    .code-wrap {
      margin: 8px 0;
      border: 1px solid var(--gc-border);
      border-radius: 12px;
      background: var(--gc-code-bg);
      overflow: hidden;
    }
    .code-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 5px 10px;
      border-bottom: 1px solid var(--gc-border);
      font-size: 0.78em;
      color: var(--gc-muted);
    }
    .code-actions { display: flex; gap: 6px; }
    .code-btn {
      background: transparent;
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 2px 8px;
      font-size: 0.9em;
      color: var(--gc-muted);
      cursor: pointer;
    }
    .code-btn:hover { background: var(--gc-hover); color: var(--gc-fg); }
    pre.code-body {
      margin: 0;
      padding: 10px 12px;
      overflow-x: auto;
      font-family: var(--gc-code-font);
      font-size: var(--gc-code-size);
      line-height: 1.5;
    }
    .tok-kw { color: var(--gc-syn-keyword); }
    .tok-str { color: var(--gc-syn-string); }
    .tok-num { color: var(--gc-syn-number); }
    .tok-com { color: var(--gc-syn-comment); font-style: italic; }
    .tok-fn { color: var(--gc-syn-func); }
    .tok-type { color: var(--gc-syn-type); }

    /* Images & Attachments */
    .msg-images {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
      margin-top: 7px;
    }
    .msg-img {
      max-width: 280px;
      max-height: 220px;
      border-radius: 12px;
      border: 1px solid var(--gc-border);
      cursor: zoom-in;
      object-fit: cover;
      background: var(--gc-code-bg);
      display: block;
    }
    .attach-preview-bar {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 10px 0 10px;
      flex-wrap: wrap;
    }
    .attach-thumb {
      position: relative;
      display: inline-flex;
      border: 1px solid var(--gc-border);
      border-radius: 10px;
      overflow: hidden;
      background: var(--gc-code-bg);
    }
    .attach-thumb img { width: 54px; height: 54px; object-fit: cover; display: block; }
    .attach-rm {
      position: absolute;
      top: 2px; right: 2px;
      width: 18px; height: 18px;
      border-radius: 50%;
      border: none;
      background: rgba(0,0,0,0.78);
      color: #fff;
      font-size: 11px;
      cursor: pointer;
      display: flex; align-items: center; justify-content: center;
    }
    .lightbox {
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.86);
      display: flex;
      align-items: center;
      justify-content: center;
      z-index: 999;
      padding: 20px;
      cursor: zoom-out;
    }
    .lightbox img {
      max-width: 94%;
      max-height: 92%;
      border-radius: 14px;
      box-shadow: 0 14px 48px rgba(0,0,0,0.65);
    }

    /* Tool pills & Reactions */
    .tool-list { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 6px; }
    .tool-pill {
      display: inline-flex; align-items: center; gap: 5px;
      padding: 3px 9px; border-radius: var(--gc-radius-pill);
      border: 1px solid var(--gc-border); background: var(--gc-bg);
      font-size: 0.78em; color: var(--gc-muted); cursor: pointer;
    }
    .tool-pill:hover { background: var(--gc-hover); color: var(--gc-fg); }

    .msg-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      margin-top: 2px;
      opacity: 0;
      transition: opacity 0.14s ease;
    }
    .msg-row:hover .msg-actions, .msg-actions.has-rx { opacity: 1; }
    .act-btn {
      background: transparent;
      border: 1px solid transparent;
      border-radius: var(--gc-radius-pill);
      padding: 2px 7px;
      font-size: 0.78em;
      color: var(--gc-muted);
      cursor: pointer;
    }
    .act-btn:hover { background: var(--gc-hover); color: var(--gc-fg); border-color: var(--gc-border); }
    .rx-chip {
      background: var(--gc-card);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 2px 8px;
      font-size: 0.78em;
      cursor: pointer;
    }
    .rx-chip.mine { border-color: var(--gc-link); }

    /* Approval Banner */
    .approval-card {
      border: 1px solid var(--gc-warn);
      background: color-mix(in srgb, var(--gc-warn) 10%, var(--gc-card));
      border-radius: var(--gc-radius-md);
      padding: 10px 13px;
      margin: 4px 0;
    }
    .approval-title { font-weight: 700; font-size: 0.92em; margin-bottom: 4px; }
    .approval-diff {
      font-family: var(--gc-code-font);
      font-size: 0.82em;
      background: var(--gc-code-bg);
      padding: 8px;
      border-radius: 10px;
      max-height: 150px;
      overflow: auto;
      white-space: pre;
      margin: 6px 0;
    }

    /* Curvy Floating Composer */
    .composer-wrap {
      padding: 8px 12px 12px 12px;
      flex-shrink: 0;
      position: relative;
    }
    .status-line {
      font-size: 0.8em;
      color: var(--gc-muted);
      margin-bottom: 6px;
      padding: 0 6px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .reply-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      background: var(--gc-card);
      border: 1px solid var(--gc-border);
      border-radius: 12px;
      padding: 5px 10px;
      font-size: 0.82em;
      margin-bottom: 6px;
    }
    .composer {
      border: 1px solid var(--gc-border);
      border-radius: 18px;
      background: color-mix(in srgb, var(--gc-input-bg) 96%, var(--gc-card));
      box-shadow: 0 6px 22px rgba(0, 0, 0, 0.22);
      transition: border-color 0.15s ease, box-shadow 0.15s ease;
    }
    .composer:focus-within {
      border-color: var(--gc-link);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--gc-link) 55%, transparent), 0 8px 26px rgba(0, 0, 0, 0.28);
    }
    .composer.dragover {
      border-color: var(--gc-added);
      background: color-mix(in srgb, var(--gc-added) 8%, var(--gc-input-bg));
    }
    .composer textarea {
      width: 100%;
      background: transparent;
      border: none;
      outline: none;
      resize: none;
      padding: 11px 14px 4px 14px;
      min-height: 44px;
      max-height: 160px;
      line-height: 1.45;
      color: var(--gc-input-fg);
    }
    .composer-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 4px 10px 8px 10px;
      gap: 6px;
    }
    .composer-tools {
      display: flex;
      align-items: center;
      gap: 4px;
      overflow-x: auto;
      flex: 1;
    }
    .composer-tools::-webkit-scrollbar { height: 0; }
    .pill-mini {
      background: color-mix(in srgb, var(--gc-hover) 55%, transparent);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 3px 9px;
      font-size: 0.78em;
      color: var(--gc-muted);
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.14s ease;
    }
    .pill-mini:hover { background: var(--gc-hover); color: var(--gc-fg); border-color: var(--gc-link); }

    .send-btn {
      width: 34px;
      height: 34px;
      border-radius: 50%;
      border: none;
      background: var(--gc-accent);
      color: var(--gc-accent-fg);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      transition: transform 0.12s ease, filter 0.14s ease;
    }
    .send-btn:hover:not(:disabled) { filter: brightness(1.08); transform: scale(1.05); }
    .send-btn:disabled { opacity: 0.4; cursor: default; transform: none; }

    /* Autocomplete Popup */
    .ac-menu {
      position: absolute;
      left: 14px;
      right: 14px;
      bottom: calc(100% - 4px);
      background: var(--gc-card);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-md);
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.34);
      max-height: 200px;
      overflow-y: auto;
      z-index: 40;
      padding: 4px;
    }
    .ac-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 7px 11px;
      border-radius: 10px;
      cursor: pointer;
      font-size: 0.9em;
    }
    .ac-item:hover, .ac-item.active { background: var(--gc-hover); }

    .toast {
      position: fixed;
      bottom: 86px;
      left: 50%;
      transform: translateX(-50%);
      background: var(--gc-card);
      border: 1px solid var(--gc-link);
      color: var(--gc-fg);
      border-radius: var(--gc-radius-pill);
      padding: 6px 14px;
      font-size: 0.85em;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
      z-index: 120;
      pointer-events: none;
    }

    details.adv-box {
      margin-top: 10px;
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-md);
      padding: 8px 12px;
      background: color-mix(in srgb, var(--gc-bg) 65%, transparent);
    }
    details.adv-box summary {
      cursor: pointer;
      font-size: 0.86em;
      font-weight: 600;
      color: var(--gc-muted);
      user-select: none;
    }

    .file-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      border-radius: 10px;
      cursor: pointer;
      border: 1px solid transparent;
      transition: background 0.12s ease, border-color 0.12s ease;
    }
    .file-row:hover {
      background: var(--gc-hover);
      border-color: var(--gc-border);
    }
    .file-list {
      max-height: 230px;
      overflow-y: auto;
      margin-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .gpu-banner {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 13px;
      border-radius: var(--gc-radius-md);
      background: color-mix(in srgb, var(--gc-added) 11%, var(--gc-bg));
      border: 1px solid color-mix(in srgb, var(--gc-added) 38%, var(--gc-border));
      margin-bottom: 8px;
    }
    .sync-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 0.78em;
      padding: 2px 9px;
      border-radius: var(--gc-radius-pill);
      background: color-mix(in srgb, var(--gc-added) 14%, transparent);
      color: var(--gc-added);
      font-weight: 600;
    }

    @keyframes pulseDot {
      0%, 100% { opacity: 1; }
      50% { opacity: 0.35; }
    }
    .pulse-dot {
      display: inline-block;
      width: 7px; height: 7px;
      border-radius: 50%;
      background: var(--gc-link);
      animation: pulseDot 1s infinite;
    }

    /* VS Code-aesthetic floating tooltip */
    .gc-tooltip {
      position: fixed;
      z-index: 150;
      pointer-events: none;
      max-width: 280px;
      padding: 6px 10px;
      border-radius: 8px;
      background: var(--vscode-editorHoverWidget-background, var(--gc-card));
      color: var(--vscode-editorHoverWidget-foreground, var(--gc-fg));
      border: 1px solid var(--vscode-editorHoverWidget-border, var(--gc-border));
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.36);
      font-size: 0.8em;
      line-height: 1.38;
      white-space: normal;
      opacity: 0;
      transform: translateY(2px);
      transition: opacity 0.1s ease, transform 0.1s ease;
    }
    .gc-tooltip.visible {
      opacity: 1;
      transform: translateY(0);
    }

    /* Peer Shared Devices Switcher */
    .device-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      overflow-x: auto;
      margin-bottom: 8px;
      padding-bottom: 2px;
    }
    .device-bar::-webkit-scrollbar { height: 3px; }
    .device-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 10px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid var(--gc-border);
      background: var(--gc-bg);
      color: var(--gc-muted);
      font-size: 0.8em;
      font-weight: 500;
      cursor: pointer;
      white-space: nowrap;
      transition: all 0.12s ease;
    }
    .device-pill:hover {
      background: var(--gc-hover);
      color: var(--gc-fg);
    }
    .device-pill.active {
      background: color-mix(in srgb, var(--gc-accent) 20%, transparent);
      border-color: color-mix(in srgb, var(--gc-accent) 55%, transparent);
      color: var(--gc-fg);
      font-weight: 600;
    }
    .base-ai-pill {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 3px 9px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid color-mix(in srgb, var(--gc-added) 38%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-added) 10%, transparent);
      color: var(--gc-fg);
      font-size: 0.78em;
      font-weight: 600;
      white-space: nowrap;
      margin-left: auto;
      cursor: pointer;
    }
    .base-ai-pill.off {
      border-color: var(--gc-border);
      background: transparent;
      color: var(--gc-muted);
    }
    .base-ai-pill:hover {
      border-color: var(--gc-link);
    }
    .search-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 12px;
      border-bottom: 1px solid var(--gc-border);
      background: color-mix(in srgb, var(--gc-card) 82%, var(--gc-bg));
      flex-shrink: 0;
    }
    .search-bar input {
      flex: 1;
      padding: 5px 10px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid var(--gc-border);
      background: var(--gc-input-bg);
      color: var(--gc-input-fg);
      font-size: 0.86em;
      outline: none;
    }
    .search-bar input:focus { border-color: var(--gc-link); }
    .unread-dot {
      display: inline-block;
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 99px;
      background: var(--gc-accent);
      color: var(--gc-accent-fg);
      font-size: 0.72em;
      font-weight: 700;
      line-height: 16px;
      text-align: center;
      margin-left: 4px;
    }
    .jump-btn {
      position: fixed;
      right: 18px;
      bottom: 108px;
      z-index: 35;
      background: var(--gc-card);
      color: var(--gc-fg);
      border: 1px solid var(--gc-link);
      border-radius: var(--gc-radius-pill);
      padding: 5px 12px;
      font-size: 0.8em;
      font-weight: 600;
      cursor: pointer;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    }
    .jump-btn:hover { background: var(--gc-hover); }
    .stop-stream-btn {
      background: color-mix(in srgb, var(--gc-deleted) 18%, transparent);
      color: var(--gc-deleted);
      border: 1px solid color-mix(in srgb, var(--gc-deleted) 48%, transparent);
      border-radius: var(--gc-radius-pill);
      padding: 1px 8px;
      font-size: 0.76em;
      font-weight: 600;
      cursor: pointer;
    }
    .stop-stream-btn:hover { background: color-mix(in srgb, var(--gc-deleted) 30%, transparent); }
    .file-del-btn {
      background: transparent;
      border: none;
      color: var(--gc-muted);
      cursor: pointer;
      padding: 2px 5px;
      border-radius: 6px;
      opacity: 0;
      font-size: 0.85em;
    }
    .file-row:hover .file-del-btn { opacity: 1; }
    .file-del-btn:hover { color: var(--gc-deleted); background: color-mix(in srgb, var(--gc-deleted) 14%, transparent); }
    .edited-tag {
      font-size: 0.84em;
      color: var(--gc-muted);
      font-style: italic;
      margin-left: 4px;
    }

    /* Codicon-style inline SVG alignment */
    .ico {
      display: inline-block;
      vertical-align: middle;
      flex-shrink: 0;
    }
    .ico-spin {
      animation: gcSpin 1s linear infinite;
    }
    @keyframes gcSpin {
      from { transform: rotate(0deg); }
      to { transform: rotate(360deg); }
    }

    /* Antigravity background snow layer + accumulated drift overlay */
    .snow-canvas {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 0;
    }
    .snow-pile-canvas {
      position: fixed;
      inset: 0;
      width: 100%;
      height: 100%;
      pointer-events: none;
      z-index: 26;
    }
    .topbar, .chan-bar, .search-bar, .drawer, .pins-bar, .stream {
      position: relative;
      z-index: 1;
    }
    .composer-wrap {
      z-index: 25;
    }

    /* Collapsible Antigravity-style tool trace */
    .tool-trace {
      margin-top: 7px;
      border-top: 1px solid color-mix(in srgb, var(--gc-border) 65%, transparent);
      padding-top: 5px;
    }
    .tool-trace summary {
      cursor: pointer;
      font-size: 0.78em;
      color: var(--gc-muted);
      display: inline-flex;
      align-items: center;
      gap: 5px;
      user-select: none;
      list-style: none;
    }
    .tool-trace summary::-webkit-details-marker { display: none; }
    .tool-trace summary:hover { color: var(--gc-fg); }

    /* v1.0.0: Checkpoints, Terminal Run Cards, Conflict Guard, Recap & Follow */
    .ckpt-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      margin-top: 7px;
      padding: 5px 8px;
      border-radius: 8px;
      border: 1px solid color-mix(in srgb, var(--gc-border) 80%, transparent);
      background: color-mix(in srgb, var(--gc-card) 60%, transparent);
      font-size: 0.78em;
    }
    .ckpt-bar strong { color: var(--gc-fg); font-weight: 600; }
    .ckpt-list {
      margin-top: 8px;
      border-top: 1px solid color-mix(in srgb, var(--gc-border) 70%, transparent);
      padding-top: 8px;
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .term-card {
      margin-top: 6px;
      border-radius: 10px;
      border: 1px solid color-mix(in srgb, var(--gc-border) 90%, transparent);
      background: color-mix(in srgb, var(--gc-bg) 88%, #000 12%);
      overflow: hidden;
      font-size: 0.82em;
    }
    .term-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 10px;
      background: color-mix(in srgb, var(--gc-card) 85%, transparent);
      border-bottom: 1px solid color-mix(in srgb, var(--gc-border) 70%, transparent);
      cursor: pointer;
    }
    .term-cmd { font-family: var(--vscode-editor-font-family, monospace); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .term-badge {
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 0.75em;
      font-weight: 700;
      flex-shrink: 0;
    }
    .term-badge.ok { color: var(--gc-added); background: color-mix(in srgb, var(--gc-added) 16%, transparent); }
    .term-badge.err { color: var(--gc-deleted); background: color-mix(in srgb, var(--gc-deleted) 16%, transparent); }
    .term-out {
      margin: 0;
      padding: 8px 10px;
      max-height: 220px;
      overflow: auto;
      font-family: var(--vscode-editor-font-family, monospace);
      font-size: 0.86em;
      white-space: pre-wrap;
      word-break: break-word;
      color: var(--gc-fg);
    }
    .term-foot {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 6px;
      padding: 5px 8px;
      border-top: 1px solid color-mix(in srgb, var(--gc-border) 60%, transparent);
      background: color-mix(in srgb, var(--gc-card) 55%, transparent);
    }
    .conflict-banner {
      margin: 6px 10px 0;
      padding: 8px 10px;
      border-radius: 10px;
      border: 1px solid var(--gc-warn);
      background: color-mix(in srgb, var(--gc-warn) 12%, var(--gc-card));
      font-size: 0.82em;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .recap-card {
      margin: 6px 10px 0;
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--gc-accent);
      background: color-mix(in srgb, var(--gc-accent) 9%, var(--gc-card));
      font-size: 0.84em;
    }
    .radar-item {
      display: inline-flex;
      align-items: center;
      gap: 2px;
    }
    .radar-follow-btn {
      border: 1px solid color-mix(in srgb, var(--gc-border) 80%, transparent);
      background: transparent;
      color: var(--gc-muted);
      border-radius: 999px;
      padding: 2px 6px;
      font-size: 0.72em;
      cursor: pointer;
    }
    .radar-follow-btn:hover { color: var(--gc-fg); border-color: var(--gc-accent); }
    .radar-follow-btn.active { color: var(--gc-bg); background: var(--gc-accent); border-color: var(--gc-accent); font-weight: 600; }

    /* Antigravity Model Picker Pill & Floating Model/Usage Popover */
    .model-picker-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      background: color-mix(in srgb, var(--gc-hover) 55%, transparent);
      border: 1px solid var(--gc-border);
      border-radius: var(--gc-radius-pill);
      padding: 3px 9px;
      font-size: 0.79em;
      font-weight: 500;
      color: var(--gc-fg);
      cursor: pointer;
      white-space: nowrap;
      max-width: 210px;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .model-picker-btn:hover, .model-picker-btn.active {
      background: var(--gc-hover);
      border-color: var(--gc-link);
    }
    .effort-picker-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      background: color-mix(in srgb, var(--gc-accent) 14%, transparent);
      border: 1px solid color-mix(in srgb, var(--gc-accent) 40%, var(--gc-border));
      border-radius: var(--gc-radius-pill);
      padding: 3px 8px;
      font-size: 0.77em;
      font-weight: 600;
      color: var(--gc-link);
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .effort-picker-btn:hover, .effort-picker-btn.active {
      background: color-mix(in srgb, var(--gc-accent) 24%, transparent);
      border-color: var(--gc-link);
      color: var(--gc-fg);
    }
    .model-picker-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .agy-popover-wrap {
      position: absolute;
      left: 12px;
      right: 12px;
      bottom: calc(100% - 2px);
      display: flex;
      align-items: flex-end;
      gap: 8px;
      z-index: 60;
      pointer-events: none;
    }
    .agy-model-pop, .agy-usage-pop, .agy-tier-pop {
      pointer-events: auto;
      background: var(--vscode-editorWidget-background, var(--vscode-menu-background, var(--gc-card)));
      border: 1px solid var(--vscode-editorWidget-border, var(--gc-border));
      border-radius: 14px;
      box-shadow: 0 14px 36px rgba(0, 0, 0, 0.48);
      padding: 8px;
      contain: layout paint;
    }
    .agy-model-pop.pop-open-anim, .agy-usage-pop.pop-open-anim, .agy-tier-pop.pop-open-anim {
      animation: agyPopIn 0.12s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    @keyframes agyPopIn {
      from { opacity: 0.35; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
    }
    .agy-model-pop {
      width: min(310px, 100%);
      max-height: 360px;
      display: flex;
      flex-direction: column;
    }
    .agy-usage-pop, .agy-tier-pop {
      width: min(260px, 100%);
      padding: 10px 12px;
      max-height: 340px;
      overflow-y: auto;
    }
    .agy-tier-pop {
      width: min(230px, 100%);
      padding: 8px;
    }
    .model-clear-btn {
      background: transparent;
      border: none;
      color: var(--gc-muted);
      cursor: pointer;
      padding: 0 2px;
      margin-left: 2px;
      display: inline-flex;
      align-items: center;
      border-radius: 99px;
      line-height: 1;
    }
    .model-clear-btn:hover { color: var(--gc-fg); background: var(--gc-hover); }
    @media (max-width: 580px) {
      .agy-popover-wrap {
        flex-direction: column-reverse;
        align-items: stretch;
      }
      .agy-model-pop, .agy-usage-pop { width: 100%; }
    }
    .agy-pop-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 2px 6px 6px 6px;
      font-size: 0.8em;
      font-weight: 600;
      color: var(--gc-muted);
    }
    .agy-pop-list {
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    .agy-pop-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 9px;
      padding: 7px 8px;
      text-align: left;
      font-size: 0.86em;
      color: var(--gc-fg);
      cursor: pointer;
      transition: background 0.12s ease;
    }
    .agy-pop-row:hover { background: var(--gc-hover); }
    .agy-pop-row.selected {
      background: color-mix(in srgb, var(--gc-hover) 80%, transparent);
    }
    .agy-pop-row-left {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .agy-pop-title {
      font-weight: 500;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .agy-pop-tier {
      color: var(--gc-muted);
      font-size: 0.9em;
      font-weight: 400;
      white-space: nowrap;
    }
    .agy-pop-badge {
      font-size: 0.68em;
      font-weight: 600;
      padding: 1px 5px;
      border-radius: 99px;
      border: 1px solid var(--gc-border);
      color: var(--gc-muted);
      white-space: nowrap;
    }
    .agy-pop-row-right {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--gc-muted);
      font-size: 0.78em;
      flex-shrink: 0;
    }
    .agy-pop-sep {
      height: 1px;
      background: var(--gc-border);
      margin: 6px 2px;
    }
    .agy-pop-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 6px 2px 6px;
      font-size: 0.78em;
    }

    /* Live Multiplayer Coding Radar Strip */
    .radar-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 4px 12px;
      border-bottom: 1px solid var(--gc-border);
      background: color-mix(in srgb, var(--gc-added) 6%, var(--gc-bg));
      overflow-x: auto;
      flex-shrink: 0;
      position: relative;
      z-index: 1;
    }
    .radar-bar::-webkit-scrollbar { height: 0; }
    .radar-label {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 0.74em;
      font-weight: 700;
      color: var(--gc-added);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      flex-shrink: 0;
    }
    .radar-chip {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 2px 9px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid color-mix(in srgb, var(--gc-added) 36%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-card) 92%, var(--gc-bg));
      color: var(--gc-fg);
      font-size: 0.78em;
      cursor: pointer;
      white-space: nowrap;
      transition: border-color 0.14s ease, background 0.14s ease;
    }
    .radar-chip:hover {
      border-color: var(--gc-link);
      background: var(--gc-hover);
    }

    /* Delegated Model Badge & Optimistic Bubble */
    .delegated-badge {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 1px 7px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid color-mix(in srgb, var(--gc-link) 45%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-link) 14%, transparent);
      color: var(--gc-link);
      font-size: 0.74em;
      font-weight: 600;
    }
    .msg-row.optimistic .bubble {
      opacity: 0.86;
    }

    /* Shared Mission Board Tasks */
    .task-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 10px;
      border: 1px solid var(--gc-border);
      border-radius: 10px;
      background: color-mix(in srgb, var(--gc-card) 86%, var(--gc-bg));
      margin-top: 6px;
    }
    .task-row.done { opacity: 0.62; }
    .task-row.done .task-title { text-decoration: line-through; }
    .task-status-btn {
      padding: 2px 8px;
      border-radius: var(--gc-radius-pill);
      border: 1px solid var(--gc-border);
      background: transparent;
      color: var(--gc-muted);
      font-size: 0.75em;
      font-weight: 700;
      cursor: pointer;
      text-transform: uppercase;
      flex-shrink: 0;
    }
    .task-status-btn.doing {
      border-color: var(--gc-warn);
      color: var(--gc-warn);
      background: color-mix(in srgb, var(--gc-warn) 12%, transparent);
    }
    .task-status-btn.done {
      border-color: var(--gc-added);
      color: var(--gc-added);
      background: color-mix(in srgb, var(--gc-added) 12%, transparent);
    }
  </style>
</head>
<body>
  <canvas id="gc-snow" class="snow-canvas" aria-hidden="true"></canvas>
  <div id="root" class="app"></div>
  <canvas id="gc-snow-pile" class="snow-pile-canvas" aria-hidden="true"></canvas>
  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    let state = {
      rooms: [],
      activeRoomKey: '',
      activeChannelId: 'general',
      soloMessages: [],
      tokenUsage: null,
      agyStatus: { installed: false, binaryPath: '', authenticated: false, groups: [], quotas: [], checkedAt: '' },
      localAiStatus: { running: false, url: 'http://127.0.0.1:8080/v1', binaryPath: '', modelPath: '', modelName: '', parallelSlots: 4 },
      projectManifest: null,
      syncStatus: null,
      localMirrorPath: '',
      myUserId: '',
      localUser: { id: '', name: 'Developer' },
      bundle: null,
      models: [],
      tunnel: { status: 'stopped', publicUrl: '', provider: '', verified: false, error: '' },
      unreadCounts: {},
      totalUnread: 0,
      recentUnread: [],
      sendWithEnter: true,
      hasGeminiKey: false,
      googleEmail: '',
    };

    let drawer = null; // null | 'files' | 'info' | 'invite' | 'models' | 'usage' | 'poll' | 'schedule' | 'create' | 'join' | 'channel' | 'editChannel'
    let lastRenderedDrawer = null;
    let selectedFilePeerId = ''; // '' = Host shared folder, otherwise peerUserId
    let peerManifests = {}; // peerUserId -> ProjectSyncManifest
    let editingChannelId = '';
    let replyTo = null;
    let draftText = '';
    let prefillJoinToken = '';
    let fileFilterText = '';
    let pendingAttachments = [];
    /** Supports multiple concurrent AI streams simultaneously (zero blocking!) */
    let liveStreams = {}; // streamId -> { roomKey, channelId, streamId, senderName, text }
    let optimisticMessages = []; // Instant 0ms local echo bubbles reconciled when server/state confirms
    let typingPeers = {}; // userId -> { name, timer }
    let lightboxSrc = null;
    let toastMsg = '';
    let toastTimer = null;
    let acItems = [];
    let acIdx = 0;
    let acTriggerStart = -1;
    let busyAddModels = new Set();
    let lastTypingSent = 0;
    let searchOpen = false;
    let searchQuery = '';
    let recapDigest = null;
    let unreadByChannel = {};
    let seenMsgIds = new Set();
    let initializedSeenRoom = '';
    let showJumpBtn = false;
    const savedUiState = (typeof vscode.getState === 'function' && vscode.getState()) || {};
    let snowEnabled = savedUiState.snowEnabled !== undefined ? Boolean(savedUiState.snowEnabled) : true;
    let modelPopOpen = false;
    let effortPopOpen = false;
    let usageFlyoutOpen = false;
    let openTierFamily = '';
    let modelPopAnim = false;
    let usagePopAnim = false;
    let tierPopAnim = false;
    let lastModelFetchMs = 0;
    let lastAgySig = '';
    let selectedModelIdByRoom = savedUiState.selectedModelIdByRoom && typeof savedUiState.selectedModelIdByRoom === 'object'
      ? { ...savedUiState.selectedModelIdByRoom }
      : {};
    let soloModelIdByRoom = savedUiState.soloModelIdByRoom && typeof savedUiState.soloModelIdByRoom === 'object'
      ? { ...savedUiState.soloModelIdByRoom }
      : {};

    function persistUiState() {
      if (typeof vscode.setState === 'function') {
        vscode.setState({ snowEnabled, selectedModelIdByRoom, soloModelIdByRoom });
      }
    }

    // Crisp VS Code Codicon-style inline SVG icons (zero Unicode emojis!)
    const ICONS = {
      sparkle: '<path fill="currentColor" d="M8 1.5l1.35 4.15L13.5 7l-4.15 1.35L8 12.5 6.65 8.35 2.5 7l4.15-1.35L8 1.5z"/>',
      claude: '<path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 1.5v13M2.37 4.75l11.26 6.5M13.63 4.75l-11.26 6.5"/>',
      zap: '<path fill="currentColor" d="M9.1 1.2L3 9h4.3l-.4 5.8L13 7H8.7l.4-5.8z"/>',
      folder: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M1.8 3.8h4.1l1.2 1.4h7.1v7.6a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V3.8z"/>',
      folderAdd: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M1.8 3.8h4.1l1.2 1.4h7.1v7.6a1 1 0 0 1-1 1H2.8a1 1 0 0 1-1-1V3.8z"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 7.6v4M6 9.6h4"/>',
      file: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M3.5 1.8h6l3 3v9.4h-9V1.8z"/><path fill="none" stroke="currentColor" stroke-width="1.2" d="M9.5 1.8v3h3"/>',
      fileAdd: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M3.5 1.8h6l3 3v9.4h-9V1.8z"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 7.5v4M6 9.5h4"/>',
      upload: '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M8 10.8V2.5M4.8 5.5L8 2.3l3.2 3.2M2.5 12.2v1.3h11v-1.3"/>',
      download: '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M8 2.3v8.3M4.8 7.6L8 10.8l3.2-3.2M2.5 12.2v1.3h11v-1.3"/>',
      refresh: '<path fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" d="M13.2 8A5.2 5.2 0 1 1 11.7 4.3M12.5 2v2.8H9.7"/>',
      search: '<circle cx="7" cy="7" r="4.3" fill="none" stroke="currentColor" stroke-width="1.5"/><path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M10.2 10.2l3.4 3.4"/>',
      globe: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><ellipse cx="8" cy="8" rx="2.6" ry="5.8" fill="none" stroke="currentColor" stroke-width="1.2"/><path stroke="currentColor" stroke-width="1.2" d="M2.4 8h11.2"/>',
      lock: '<rect x="3.2" y="7" width="9.6" height="6.8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/>',
      plus: '<path stroke="currentColor" stroke-width="1.6" stroke-linecap="round" d="M8 2.8v10.4M2.8 8h10.4"/>',
      close: '<path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M3.8 3.8l8.4 8.4M12.2 3.8l-8.4 8.4"/>',
      check: '<path fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" d="M2.8 8.3l3.4 3.4 7-7"/>',
      chevronDown: '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M4.2 6.2L8 10l3.8-3.8"/>',
      chevronRight: '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M6.2 4.2L10 8l-3.8 3.8"/>',
      gauge: '<path fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" d="M2.8 11.4a5.8 5.8 0 1 1 10.4 0"/><path stroke="currentColor" stroke-width="1.5" stroke-linecap="round" d="M8 9.2l2.9-3.1"/>',
      shield: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M8 1.6l5.2 2v4.3c0 3.3-2.2 5.4-5.2 6.5-3-1.1-5.2-3.2-5.2-6.5V3.6L8 1.6z"/>',
      trash: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M2.8 4.2h10.4M6 4.2V2.6h4v1.6M4.4 4.2l.7 9.4h5.8l.7-9.4"/>',
      edit: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M2.5 13.5l2.7-.6 7.4-7.4a1.4 1.4 0 0 0-2-2l-7.4 7.4-.7 2.6z"/>',
      pin: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M5.5 2.4h5l-.6 4.2 2 1.8v1.2H4.1V8.4l2-1.8-.6-4.2zM8 9.6v4.2"/>',
      reply: '<path fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" d="M6.4 4L2.4 7.8l4 3.8M2.8 7.8h6.4a4.2 4.2 0 0 1 4.2 4.2v1.2"/>',
      copy: '<rect x="5.4" y="5.4" width="8.2" height="8.2" rx="1.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" d="M10.6 5.4V3.6a1.2 1.2 0 0 0-1.2-1.2H3.6a1.2 1.2 0 0 0-1.2 1.2v5.8a1.2 1.2 0 0 0 1.2 1.2h1.8"/>',
      image: '<rect x="2" y="2.8" width="12" height="10.4" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="5.6" cy="6.2" r="1.1" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" d="M2.5 11.4l3.3-3 2.5 2.2 2.2-1.8 3 2.6"/>',
      code: '<path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M5.5 4.4L2 8l3.5 3.6M10.5 4.4L14 8l-3.5 3.6"/>',
      poll: '<path stroke="currentColor" stroke-width="1.7" stroke-linecap="round" d="M3.8 12.8V8.2M8 12.8V3.4M12.2 12.8V6.2"/>',
      clock: '<circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 4.6v3.6l2.4 1.6"/>',
      stop: '<rect x="3.5" y="3.5" width="9" height="9" rx="1.8" fill="currentColor"/>',
      warning: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M8 2L1.8 13h12.4L8 2z"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 6v3.4M8 11.2h.01"/>',
      git: '<circle cx="4.6" cy="3.6" r="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="4.6" cy="12.4" r="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="11.4" cy="5.6" r="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" d="M4.6 5.2v5.6M11.4 7.2c0 2.8-6.8 1.5-6.8 3.6"/>',
      thumbsUp: '<path fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" d="M5.2 7.2l2.1-4.5c.7-.3 1.4.2 1.3 1l-.3 2.5h4.2c.9 0 1.5.8 1.3 1.7l-.8 3.8c-.2.7-.8 1.2-1.5 1.2H5.2V7.2zM2.2 7.2h3v5.7h-3z"/>',
      flame: '<path fill="none" stroke="currentColor" stroke-width="1.35" stroke-linejoin="round" d="M8.4 1.8c.4 2.1-.6 3.3-1.4 4.1-.5-.8-.8-1.5-.8-2.3-1.8 1.2-3 3.3-3 5.4a4.8 4.8 0 0 0 9.6 0c0-2.6-1.8-5.4-4.4-7.2z"/>',
      settings: '<circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M8 1.8v1.6M8 12.6v1.6M1.8 8h1.6M12.6 8h1.6M3.6 3.6l1.1 1.1M11.3 11.3l1.1 1.1M12.4 3.6l-1.1 1.1M4.7 11.3l-1.1 1.1"/>',
      link: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M6.8 9.2l2.4-2.4M5.4 10.6L4.2 11.8a2.3 2.3 0 0 1-3.2-3.2l2.1-2.1a2.3 2.3 0 0 1 3.2 0M10.6 5.4l1.2-1.2a2.3 2.3 0 0 1 3.2 3.2l-2.1 2.1a2.3 2.3 0 0 1-3.2 0"/>',
      external: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M9.6 2.4h4v4M13.6 2.4L7.2 8.8M11.8 8.8v4.2a1 1 0 0 1-1 1H3.2a1 1 0 0 1-1-1V5.2a1 1 0 0 1 1-1h4.2"/>',
      snowflake: '<path stroke="currentColor" stroke-width="1.35" stroke-linecap="round" d="M8 1.8v12.4M2.6 4.9l10.8 6.2M13.4 4.9L2.6 11.1M6.4 3L8 4.2 9.6 3M6.4 13L8 11.8 9.6 13"/>',
      computer: '<rect x="1.8" y="2.8" width="12.4" height="8.2" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M5.2 13.4h5.6M8 11v2.4"/>',
      users: '<circle cx="6" cy="5.4" r="2.2" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M2 13.2a4 4 0 0 1 8 0"/><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" d="M10.4 3.6a2 2 0 0 1 0 3.8M11.6 9.8a3.2 3.2 0 0 1 2.4 3.2"/>',
      chat: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M2.2 3.2h11.6a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H6.2L2.8 14.4V12H2.2a1 1 0 0 1-1-1V4.2a1 1 0 0 1 1-1z"/>',
      play: '<path fill="currentColor" d="M4.2 2.8l8.6 5.2-8.6 5.2V2.8z"/>',
      arrowDown: '<path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" d="M8 2.8v10M4 9l4 4 4-4"/>',
      logout: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M6 2.6H3a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1h3M10.2 5l3.2 3-3.2 3M6.2 8h7"/>',
      home: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M2 7.6L8 2.4l6 5.2M3.6 6.4v6.8h8.8V6.4"/>',
      rocket: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M9.6 2.2c2.2 0 3.9 1.6 4.1 3.8-.5 2.4-2.2 4.6-4.7 6L6 9c1.4-2.5 3.6-4.2 6-4.7zM6 9L3.6 12.4M6.8 12.2l1.4-1.4M3.6 8.2l1.4-1.4"/>',
      bell: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M8 2a3.8 3.8 0 0 0-3.8 3.8v2.4L3 10.6h10l-1.2-2.4V5.8A3.8 3.8 0 0 0 8 2zM6.6 12.6a1.5 1.5 0 0 0 2.8 0"/>',
      checklist: '<path fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" d="M2.4 4.4l1.5 1.5 2.5-2.7M8.2 4.6h5.4M2.4 9.6l1.5 1.5 2.5-2.7M8.2 9.8h5.4M8.2 13h4"/>',
      radar: '<circle cx="8" cy="8" r="5.6" fill="none" stroke="currentColor" stroke-width="1.35"/><circle cx="8" cy="8" r="2.2" fill="none" stroke="currentColor" stroke-width="1.3"/><path stroke="currentColor" stroke-width="1.4" stroke-linecap="round" d="M8 8l3.8-3.4"/>',
      delegate: '<path fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" d="M3.2 3.4v4.4a2 2 0 0 0 2 2h7.2M9.8 7l2.8 2.8-2.8 2.8"/>',
      eye: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round" d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2" fill="none" stroke="currentColor" stroke-width="1.4"/>',
      history: '<path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8L2.5 5.9M2.5 2.6v3.3h3.3M8 5v3.2l2.1 1.3"/>',
      terminal: '<rect x="1.8" y="2.6" width="12.4" height="10.8" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.4"/><path fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" d="M4.6 6.2L6.8 8l-2.2 1.8M8.2 9.8h3.2"/>',
      dot: '<circle cx="8" cy="8" r="3.2" fill="currentColor"/>',
    };

    function ico(name, size, extraStyle) {
      const s = size || 14;
      const body = ICONS[name] || ICONS.sparkle;
      return '<svg class="ico" width="' + s + '" height="' + s + '" viewBox="0 0 16 16" aria-hidden="true"' + (extraStyle ? ' style="' + extraStyle + '"' : '') + '>' + body + '</svg>';
    }

    function modelIcon(m, size) {
      const s = size || 14;
      const txt = ((m && m.label) || '') + ' ' + ((m && m.model) || '') + ' ' + ((m && m.mention) || '');
      if (m && (m.provider === 'local-openai' || m.provider === 'ollama')) {
        return ico('zap', s, 'color:var(--gc-added)');
      }
      if (/claude/i.test(txt)) {
        return ico('claude', s, 'color:#d97757');
      }
      if (/neon/i.test(txt)) return ico('sparkle', s, 'color:#60a5fa');
      if (/carbon/i.test(txt)) return ico('sparkle', s, 'color:#a78bfa');
      if (/helium/i.test(txt)) return ico('sparkle', s, 'color:#2dd4bf');
      if (/hydrogen/i.test(txt)) return ico('sparkle', s, 'color:#fbbf24');
      if (/orchestrator/i.test(txt)) return ico('sparkle', s, 'color:#38bdf8');
      return ico('sparkle', s, 'color:var(--gc-link)');
    }

    function splitModelDisplay(m) {
      const raw = String((m && m.label) || 'Model').replace(/\\s*\\(AGY\\)\\s*/i, '').trim();
      const tierMatch = raw.match(/^(.*?)\\s*\\((High|Medium|Low|XHigh|Extra High|Neon|Carbon)\\)$/i);
      if (tierMatch) {
        const t = /^xhigh$/i.test(tierMatch[2]) ? 'Extra High' : tierMatch[2];
        return { name: tierMatch[1].trim(), tier: t };
      }
      if (/^Local GPU\\s*·\\s*/i.test(raw)) return { name: 'Local GPU', tier: raw.replace(/^Local GPU\\s*·\\s*/i, '') };
      return { name: raw, tier: '' };
    }

    function tierSubtitle(tier) {
      const t = String(tier || '').toLowerCase();
      if (t === 'low') return 'Fastest · lowest quota';
      if (t === 'medium') return 'Balanced speed & depth';
      if (t === 'high') return 'Deep reasoning';
      if (t === 'extra high' || t === 'xhigh') return 'Maximum depth';
      return '';
    }

    function isNewModelBadge(m) {
      const txt = ((m && m.label) || '') + ' ' + ((m && m.model) || '');
      return /neon|helium|orchestrator/i.test(txt) && m.provider === 'agy-cli';
    }

    function getReadyModelsForDropdown() {
      const room = state.bundle && state.bundle.room;
      const seen = new Set();
      const combined = [];
      const push = (m) => {
        if (!m || m.ready === false) return;
        const key = (m.id || m.mention || '').toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        combined.push(m);
      };
      // Prioritize user's live ready models first, then room-added models
      (state.models || []).forEach(push);
      ((room && room.aiModels) || []).forEach(push);
      return combined;
    }

    function groupReadyModelsByFamily() {
      const ready = getReadyModelsForDropdown();
      const families = [];
      const byKey = new Map();
      for (const m of ready) {
        const disp = splitModelDisplay(m);
        const fKey = (m.provider + ':' + disp.name).toLowerCase();
        let fam = byKey.get(fKey);
        if (!fam) {
          fam = { key: fKey, name: disp.name, provider: m.provider, primary: m, variants: [] };
          byKey.set(fKey, fam);
          families.push(fam);
        }
        fam.variants.push({ model: m, tier: disp.tier || 'Default' });
        if (/^medium$/i.test(disp.tier)) fam.primary = m;
      }
      return families;
    }

    function getSelectedModelObj() {
      const ready = getReadyModelsForDropdown();
      if (!ready.length) return null;
      const wantedId = selectedModelIdByRoom[state.activeRoomKey] || '';
      if (state.activeChannelId === 'solo') {
        const soloId = soloModelIdByRoom[state.activeRoomKey] || '';
        return ready.find((m) => m.id === soloId) || ready[0];
      }
      // In shared group chats, default to NO selected model unless explicitly chosen
      if (!wantedId) return null;
      return ready.find((m) => m.id === wantedId) || null;
    }

    function getModelUsageHint(m) {
      if (!m) return { text: '', pct: null, warn: false };
      if (m.provider === 'local-openai' || m.provider === 'ollama') {
        return { text: '∞', pct: 100, warn: false };
      }
      const agy = state.agyStatus || {};
      const groups = agy.groups || [];
      if (m.provider === 'agy-cli' && groups.length > 0) {
        const isClaude = /claude|gpt/i.test((m.label || '') + ' ' + (m.model || ''));
        const grp = groups.find((g) => isClaude ? /claude|gpt/i.test(g.name) : /gemini/i.test(g.name)) || groups[0];
        const activeBuckets = (grp && grp.buckets ? grp.buckets : []).filter((b) => !b.disabled && b.remainingPercent !== null);
        if (activeBuckets.length > 0) {
          const lowest = activeBuckets.reduce((a, b) => (a.remainingPercent <= b.remainingPercent ? a : b));
          return {
            text: lowest.remainingPercent + '%',
            pct: lowest.remainingPercent,
            warn: lowest.remainingPercent <= 15,
          };
        }
      }
      return { text: '', pct: null, warn: false };
    }

    function showToast(text) {
      toastMsg = text;
      renderToast();
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastMsg = ''; renderToast(); }, 3200);
    }

    function renderToast() {
      let el = document.getElementById('gc-toast');
      if (!toastMsg) { if (el) el.remove(); return; }
      if (!el) {
        el = document.createElement('div');
        el.id = 'gc-toast';
        el.className = 'toast';
        document.body.appendChild(el);
      }
      el.textContent = toastMsg;
    }

    function applyResolvedTheme(theme) {
      if (!theme) return;
      const root = document.documentElement.style;
      const c = theme.colors || {};
      if (c['sideBar.background'] || c['editor.background']) root.setProperty('--gc-bg', c['sideBar.background'] || c['editor.background']);
      if (c['editor.background']) root.setProperty('--gc-surface', c['editor.background']);
      if (c['foreground'] || c['editor.foreground']) root.setProperty('--gc-fg', c['foreground'] || c['editor.foreground']);
      if (c['descriptionForeground']) root.setProperty('--gc-muted', c['descriptionForeground']);
      if (c['editorWidget.background']) root.setProperty('--gc-card', c['editorWidget.background']);
      if (c['input.background']) root.setProperty('--gc-input-bg', c['input.background']);
      if (c['input.foreground']) root.setProperty('--gc-input-fg', c['input.foreground']);
      if (c['button.background']) root.setProperty('--gc-accent', c['button.background']);
      if (c['button.foreground']) root.setProperty('--gc-accent-fg', c['button.foreground']);
      if (c['textLink.foreground']) root.setProperty('--gc-link', c['textLink.foreground']);
      if (theme.fontFamily) root.setProperty('--gc-code-font', theme.fontFamily);
      const s = theme.syntax || {};
      if (s.keyword) root.setProperty('--gc-syn-keyword', s.keyword);
      if (s.string) root.setProperty('--gc-syn-string', s.string);
      if (s.number) root.setProperty('--gc-syn-number', s.number);
      if (s.comment) root.setProperty('--gc-syn-comment', s.comment);
      if (s.func) root.setProperty('--gc-syn-func', s.func);
      if (s.type) root.setProperty('--gc-syn-type', s.type);
      if (s.variable) root.setProperty('--gc-syn-var', s.variable);
      if (s.operator) root.setProperty('--gc-syn-op', s.operator);
    }

    function esc(str) {
      return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    }

    function fmtTime(iso) {
      try { return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
      catch { return ''; }
    }

    function avatarColor(name) {
      const palette = ['#6366f1', '#ec4899', '#14b8a6', '#f59e0b', '#8b5cf6', '#10b981', '#0ea5e9', '#f43f5e'];
      let h = 0;
      const s = String(name || 'U');
      for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
      return palette[h % palette.length];
    }

    function initials(name) {
      const clean = String(name || '?').trim();
      const parts = clean.split(/\\s+/).filter(Boolean);
      if (parts.length >= 2) return ((parts[0][0] || '') + (parts[1][0] || '')).toUpperCase() || '?';
      return clean.slice(0, 2).toUpperCase() || '?';
    }

    function getMemberProfile(userId, fallbackName) {
      const room = state.bundle && state.bundle.room;
      const list = (room && room.memberProfiles) || [];
      if (userId) {
        const byId = list.find((p) => p.id === userId);
        if (byId) return byId;
      }
      if (state.localUser && userId && state.localUser.id === userId) return state.localUser;
      if (fallbackName) {
        const low = String(fallbackName).toLowerCase();
        const byName = list.find((p) => String(p.name || '').toLowerCase() === low);
        if (byName) return byName;
      }
      return null;
    }

    function renderUserAvatar(user, fallbackName, extraStyle) {
      const name = (user && user.name) || fallbackName || '?';
      const src = (user && (user.avatarDataUrl || user.avatarUrl)) || '';
      const bg = avatarColor(name);
      const st = 'background:' + bg + (extraStyle ? ';' + extraStyle : '');
      if (src) {
        return '<div class="avatar" style="' + st + '">'
          + '<img class="avatar-img" src="' + esc(src) + '" alt="' + esc(name) + '" data-avatar-fb="' + esc(initials(name)) + '" />'
          + '</div>';
      }
      return '<div class="avatar" style="' + st + '">' + esc(initials(name)) + '</div>';
    }

    function ringSvg(pct, disabled, size = 18) {
      const r = 7;
      const circ = 2 * Math.PI * r;
      const cleanPct = pct === null || pct === undefined ? 0 : Math.max(0, Math.min(100, pct));
      const offset = circ * (1 - cleanPct / 100);
      const stroke = disabled || cleanPct === 0
        ? 'rgba(148,163,184,0.32)'
        : cleanPct >= 30
          ? '#4ade80'
          : '#f59e0b';
      return '<svg width="' + size + '" height="' + size + '" viewBox="0 0 18 18" style="display:block;flex-shrink:0">'
        + '<circle cx="9" cy="9" r="' + r + '" fill="none" stroke="rgba(148,163,184,0.22)" stroke-width="2.2"/>'
        + (cleanPct > 0 && !disabled
          ? '<circle cx="9" cy="9" r="' + r + '" fill="none" stroke="' + stroke + '" stroke-width="2.2" stroke-linecap="round" stroke-dasharray="' + circ.toFixed(2) + '" stroke-dashoffset="' + offset.toFixed(2) + '" transform="rotate(-90 9 9)"/>'
          : '')
        + '</svg>';
    }

    function highlightCode(raw) {
      const src = String(raw || '');
      const re = /(\\/\\*[\\s\\S]*?\\*\\/|\\/\\/[^\\n]*|#[^\\n]*)|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|\\b(const|let|var|function|return|if|else|for|while|class|interface|type|export|import|from|async|await|try|catch|finally|new|def|elif|pass|with|as|lambda|struct|void|int|float|double|bool|true|false|null|None|True|False|self|this|uint8_t|uint32_t|public|private|package|fn|pub|mut|match)\\b|\\b(\\d+(?:\\.\\d+)?)\\b|\\b([A-Z][A-Za-z0-9_]{1,})\\b|\\b([a-z_][A-Za-z0-9_]*)(?=\\s*\\()/g;
      let out = '';
      let last = 0;
      let m;
      while ((m = re.exec(src)) !== null) {
        if (m.index > last) out += esc(src.slice(last, m.index));
        const tok = esc(m[0]);
        if (m[1]) out += '<span class="tok-com">' + tok + '</span>';
        else if (m[2]) out += '<span class="tok-str">' + tok + '</span>';
        else if (m[3]) out += '<span class="tok-kw">' + tok + '</span>';
        else if (m[4]) out += '<span class="tok-num">' + tok + '</span>';
        else if (m[5]) out += '<span class="tok-type">' + tok + '</span>';
        else if (m[6]) out += '<span class="tok-fn">' + tok + '</span>';
        else out += tok;
        last = re.lastIndex;
      }
      if (last < src.length) out += esc(src.slice(last));
      return out;
    }

    function formatInlineMd(text) {
      const segments = String(text || '').split(/(\`[^\`]+\`)/g);
      return segments.map((seg) => {
        if (seg.startsWith('\`') && seg.endsWith('\`') && seg.length >= 2) {
          return '<code class="inline">' + esc(seg.slice(1, -1)) + '</code>';
        }
        let h = esc(seg);
        // Markdown file:/// links -> clickable VS Code open chip
        h = h.replace(/\\[([^\\]]+)\\]\\((file:\\/\\/\\/[^\\s)]+)\\)/g, (_m, lbl, uri) => {
          return '<button class="file-link-chip" data-open-uri="' + uri + '" data-tip="Open file in VS Code">' + ico('file', 12) + ' ' + lbl + '</button>';
        });
        // Markdown https:// / http:// links -> safe external link
        h = h.replace(/\\[([^\\]]+)\\]\\((https?:\\/\\/[^\\s)]+)\\)/g, (_m, lbl, url) => {
          return '<a class="ext-link" href="#" data-open-ext="' + url + '" data-tip="Open in browser: ' + url + '">' + lbl + ' ' + ico('external', 11) + '</a>';
        });
        h = h.replace(/\\*\\*([^*]+)\\*\\*/g, '<strong>$1</strong>');
        h = h.replace(/~~([^~]+)~~/g, '<del>$1</del>');
        h = h.replace(/(^|[\\s(>])\\*([^\\s*][^*]*?)\\*(?=[\\s.,;:!?)]|$)/g, '$1<em>$2</em>');
        h = h.replace(/(^|[\\s.,;:!?([{"'])((?:@[a-zA-Z0-9._-]+))/g, '$1<span class="mention-chip">$2</span>');
        return h;
      }).join('');
    }

    function renderMarkdown(rawText) {
      const text = String(rawText || '');
      const parts = text.split(/(\`\`\`[\\s\\S]*?\`\`\`)/g);
      return parts.map((part, idx) => {
        if (part.startsWith('\`\`\`') && part.endsWith('\`\`\`')) {
          const inner = part.slice(3, -3);
          const nl = inner.indexOf('\\n');
          const lang = nl >= 0 ? inner.slice(0, nl).trim() : 'code';
          const code = nl >= 0 ? inner.slice(nl + 1) : inner;
          const b64 = btoa(unescape(encodeURIComponent(code)));
          let fileRef = '';
          let refStart = 0;
          let refEnd = 0;
          if (idx > 0) {
            const prevTxt = String(parts[idx - 1] || '').trimEnd();
            const fMatch = prevTxt.match(/\`([^\`\\n]+\\.[a-zA-Z0-9]{1,8})(?::(\\d+)(?:-(\\d+))?)?\`[\\s:]*$/);
            if (fMatch) {
              fileRef = fMatch[1];
              refStart = fMatch[2] ? Number(fMatch[2]) : 0;
              refEnd = fMatch[3] ? Number(fMatch[3]) : refStart;
            }
          }
          const locAttrs = fileRef
            ? ' data-file-ref="' + esc(fileRef) + '" data-line-start="' + refStart + '" data-line-end="' + refEnd + '"'
            : '';
          return '<div class="code-wrap">'
            + '<div class="code-head"><span>' + esc(fileRef ? fileRef + (refStart ? ':' + refStart + (refEnd > refStart ? '-' + refEnd : '') : '') + ' · ' + (lang || 'code') : (lang || 'code')) + '</span>'
            + '<div class="code-actions">'
            + (fileRef ? '<button class="code-btn" data-jump-code="1"' + locAttrs + ' data-tip="Jump to file &amp; line in VS Code">Jump</button>' : '')
            + (fileRef ? '<button class="code-btn" data-diff-code="' + b64 + '"' + locAttrs + ' data-tip="Preview diff against file on disk">Diff</button>' : '')
            + (fileRef ? '<button class="code-btn" data-apply-code="' + b64 + '"' + locAttrs + ' data-tip="Apply snippet directly to file &amp; sync">Apply</button>' : '')
            + '<button class="code-btn" data-copy-code="' + b64 + '" data-tip="Copy code block">Copy</button>'
            + '<button class="code-btn" data-insert-code="' + b64 + '" data-tip="Insert at editor cursor">Insert</button>'
            + '<button class="code-btn" data-save-code="' + b64 + '" data-save-lang="' + esc(lang || '') + '" data-tip="Save directly as a file in your project">Save</button>'
            + '</div></div>'
            + '<pre class="code-body"><code>' + highlightCode(code) + '</code></pre>'
            + '</div>';
        }
        const lines = part.split('\\n');
        let out = '';
        let inUl = false;
        let inOl = false;
        const closeLists = () => {
          if (inUl) { out += '</ul>'; inUl = false; }
          if (inOl) { out += '</ol>'; inOl = false; }
        };
        for (const rawLine of lines) {
          const line = rawLine;
          const hMatch = line.match(/^(#{1,3})\\s+(.+)$/);
          const ulMatch = line.match(/^\\s*[-*]\\s+(.+)$/);
          const olMatch = line.match(/^\\s*\\d+\\.\\s+(.+)$/);
          const qMatch = line.match(/^\\s*>\\s?(.*)$/);
          if (hMatch) {
            closeLists();
            const lvl = hMatch[1].length;
            out += '<div class="md-h md-h' + lvl + '">' + formatInlineMd(hMatch[2]) + '</div>';
          } else if (ulMatch) {
            if (inOl) { out += '</ol>'; inOl = false; }
            if (!inUl) { out += '<ul class="md-list">'; inUl = true; }
            out += '<li>' + formatInlineMd(ulMatch[1]) + '</li>';
          } else if (olMatch) {
            if (inUl) { out += '</ul>'; inUl = false; }
            if (!inOl) { out += '<ol class="md-list">'; inOl = true; }
            out += '<li>' + formatInlineMd(olMatch[1]) + '</li>';
          } else if (qMatch) {
            closeLists();
            out += '<div class="md-quote">' + formatInlineMd(qMatch[1]) + '</div>';
          } else if (!line.trim()) {
            closeLists();
            if (out && !out.endsWith('<br/>')) out += '<div style="height:5px;"></div>';
          } else {
            closeLists();
            out += '<p>' + formatInlineMd(line) + '</p>';
          }
        }
        closeLists();
        return out;
      }).join('');
    }

    function isAmAdmin() {
      const room = state.bundle && state.bundle.room;
      if (!room) return false;
      if (room.kind === 'hosted') return true;
      const admins = room.adminUserIds || [room.hostUserId];
      return admins.includes(state.myUserId) || room.hostUserId === state.myUserId;
    }

    function isMyNameLocked() {
      const room = state.bundle && state.bundle.room;
      if (!room || room.kind === 'hosted') return false;
      return !isAmAdmin();
    }

    function getPrimaryQuotaBadge() {
      const agy = state.agyStatus || {};
      if (!agy.installed || !agy.authenticated) {
        return { text: 'Usage', pct: null, disabled: true };
      }
      const groups = agy.groups || [];
      const gemGroup = groups.find((g) => /gemini/i.test(g.name)) || groups[0];
      if (!gemGroup || !gemGroup.buckets || !gemGroup.buckets.length) {
        return { text: 'Usage', pct: null, disabled: false };
      }
      const fiveH = gemGroup.buckets.find((b) => b.window === '5h' && !b.disabled);
      const weekly = gemGroup.buckets.find((b) => b.window === 'weekly' && !b.disabled);
      const pick = fiveH || weekly || gemGroup.buckets[0];
      return {
        text: pick.remainingPercent !== null ? pick.remainingPercent + '% left' : 'Usage',
        pct: pick.remainingPercent,
        disabled: Boolean(pick.disabled),
      };
    }

    function compressDataUrlToAttachment(dataUrl, name, origMime) {
      return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
          const maxDim = 1280;
          let w = img.width || 1;
          let h = img.height || 1;
          if (w > maxDim || h > maxDim) {
            const scale = Math.min(maxDim / w, maxDim / h);
            w = Math.max(1, Math.round(w * scale));
            h = Math.max(1, Math.round(h * scale));
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const outMime = origMime === 'image/png' ? 'image/png' : 'image/jpeg';
          let outUrl = canvas.toDataURL(outMime, 0.84);
          if (outUrl.length > 1_100_000) {
            outUrl = canvas.toDataURL('image/jpeg', 0.72);
          }
          const b64 = outUrl.replace(/^data:[^;]+;base64,/, '');
          const finalMime = outUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg';
          resolve({
            id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
            kind: 'image',
            name: name || 'screenshot.png',
            mimeType: finalMime,
            dataBase64: b64,
            width: w,
            height: h,
          });
        };
        img.onerror = () => {
          // Fallback: attach raw base64 directly if browser canvas couldn't decode
          const b64 = String(dataUrl || '').replace(/^data:[^;]+;base64,/, '');
          if (b64 && b64.length < 1_200_000) {
            resolve({
              id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              kind: 'image',
              name: name || 'image.png',
              mimeType: origMime || 'image/png',
              dataBase64: b64,
            });
          } else {
            resolve(null);
          }
        };
        img.src = dataUrl;
      });
    }

    async function addImageFiles(fileList) {
      const files = Array.from(fileList || []).filter((f) => f && /^image\\//i.test(f.type));
      if (!files.length) return;
      for (const file of files.slice(0, 4 - pendingAttachments.length)) {
        const dataUrl = await new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => resolve('');
          reader.readAsDataURL(file);
        });
        if (!dataUrl) continue;
        const att = await compressDataUrlToAttachment(dataUrl, file.name, file.type);
        if (att) pendingAttachments.push(att);
      }
      render();
    }

    function renderDrawer() {
      if (!drawer) return '';
      const dCls = drawer !== lastRenderedDrawer ? 'drawer drawer-open-anim' : 'drawer';
      const room = state.bundle ? state.bundle.room : null;
      const isHosted = room && room.kind === 'hosted';
      const amAdmin = isAmAdmin();

      if (drawer === 'notifications') {
        const items = Array.isArray(state.recentUnread) ? state.recentUnread : [];
        const total = Number(state.totalUnread || 0);
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head">'
          + '<span>' + ico('bell', 15) + ' Unread Notifications' + (total > 0 ? ' (' + total + ')' : '') + '</span>'
          + '<div style="display:flex;align-items:center;gap:6px;">'
          + (total > 0 ? '<button class="btn-sec" id="btnMarkAllRead" style="padding:3px 10px;font-size:0.84em;">Mark all read</button>' : '')
          + '<button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button>'
          + '</div></div>'
          + (items.length
            ? items.map((it) =>
                '<div class="card-row" style="cursor:pointer;" data-jump-unread-room="' + esc(it.roomKey) + '" data-jump-unread-ch="' + esc(it.channelId || 'general') + '">'
                + '<div style="min-width:0;flex:1;">'
                + '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">'
                + '<strong style="color:var(--gc-link);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#' + esc(it.roomName) + (it.channelId && it.channelId !== 'general' ? ' / #' + esc(it.channelId) : '') + '</strong>'
                + '<span class="muted" style="flex-shrink:0;">' + fmtTime(it.createdAt) + '</span>'
                + '</div>'
                + '<div style="font-size:0.9em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' + esc(it.senderName) + ':</strong> ' + esc(it.preview) + '</div>'
                + '</div></div>'
              ).join('')
            : '<div class="muted" style="padding:14px 4px;text-align:center;">You&#39;re all caught up — no unread messages!</div>')
          + '</div>';
      }

      if (drawer === 'tasks' && room) {
        const tasks = (state.bundle && state.bundle.tasks) || [];
        const openCount = tasks.filter((t) => t.status !== 'done').length;
        const readyModels = getReadyModelsForDropdown();
        const members = room.memberProfiles || [];
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('checklist', 15) + ' Team Mission Board (' + openCount + ' open)</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Shared tasks synced live across all teammates. Assign to a teammate or an AI model (like <code>@local-coder</code> or <code>@neon</code>), then hit <strong>Run</strong> to dispatch straight into chat!</div>'
          + '<div class="row">'
          + '<input id="newTaskTitle" class="field" placeholder="e.g. Add JWT auth middleware &amp; tests..." style="flex:1;" />'
          + '</div>'
          + '<div class="row">'
          + '<select id="newTaskAssignee" class="field" style="flex:1;">'
          + '<option value="">Unassigned</option>'
          + readyModels.slice(0, 12).map((m) => '<option value="' + esc(m.mention) + '">' + esc(m.mention) + ' (' + esc(m.label) + ')</option>').join('')
          + members.map((p) => '<option value="@' + esc(String(p.name || '').replace(/\\s+/g, '')) + '">@' + esc(p.name) + ' (Teammate)</option>').join('')
          + '</select>'
          + '<button class="btn-primary" id="doCreateTask">' + ico('plus', 13) + ' Add Task</button>'
          + '</div>'
          + (tasks.length
            ? tasks.map((t) => {
                const nextStatus = t.status === 'todo' ? 'doing' : (t.status === 'doing' ? 'done' : 'todo');
                return '<div class="task-row ' + esc(t.status) + '">'
                  + '<button class="task-status-btn ' + esc(t.status) + '" data-cycle-task="' + esc(t.id) + '" data-next-status="' + nextStatus + '" data-tip="Click to switch status to ' + nextStatus + '">' + esc(t.status) + '</button>'
                  + '<div style="min-width:0;flex:1;">'
                  + '<div class="task-title" style="font-weight:500;">' + esc(t.title) + '</div>'
                  + '<div class="muted" style="font-size:0.8em;">' + (t.assignee ? '<span class="mention-chip">' + esc(t.assignee) + '</span> · ' : '') + 'by ' + esc(t.createdByName) + '</div>'
                  + '</div>'
                  + '<div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">'
                  + (t.status !== 'done'
                    ? '<button class="btn-sec" style="padding:3px 8px;font-size:0.8em;" data-run-task="' + esc(t.id) + '" data-task-name="' + esc(t.title) + '" data-run-assignee="' + esc(t.assignee || '') + '" data-tip="Dispatch this task directly to AI in the current channel">' + ico('play', 11) + ' Run</button>'
                    : '')
                  + '<button class="tbtn" data-del-task="' + esc(t.id) + '" data-tip="Delete task">' + ico('trash', 12) + '</button>'
                  + '</div></div>';
              }).join('')
            : '<div class="muted" style="padding:14px 4px;text-align:center;">No mission tasks yet — add one above or type <code>/task Build login page</code> in chat!</div>')
          + '</div>';
      }

      if (drawer === 'create') {
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('plus', 15) + ' New Group Chat</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Creates an isolated coding Group Chat with its own dedicated project folder (auto-provisioned in <code>~/WorkspaceXC-Projects</code> if none is open — <strong>zero VS Code reload</strong>), auto-attached Local GPU AI, channels, polls &amp; offline sync.</div>'
          + '<input id="newRoomName" class="field" placeholder="e.g. proximity-mesh, hackathon-squad" />'
          + '<label class="row muted"><input id="bindCurrentChk" type="checkbox" checked /> Bind current VS Code folder (otherwise auto-create a dedicated folder with zero reload)</label>'
          + '<div class="row"><button class="btn-primary" id="doCreateRoom">Create Group Chat</button></div>'
          + '</div>';
      }

      if (drawer === 'files' && room) {
        const peerShares = room.peerShares || [];
        if (selectedFilePeerId && !peerShares.some((p) => p.userId === selectedFilePeerId)) {
          selectedFilePeerId = '';
        }
        const activePeer = selectedFilePeerId ? peerShares.find((p) => p.userId === selectedFilePeerId) : null;
        const mf = activePeer ? (peerManifests[activePeer.userId] || null) : state.projectManifest;
        const ss = state.syncStatus;
        const allFiles = (mf && mf.files ? mf.files : []).filter((f) => f.type === 'file');
        const q = fileFilterText.trim().toLowerCase();
        const filtered = q ? allFiles.filter((f) => f.path.toLowerCase().includes(q)) : allFiles;
        const fmtSize = (b) => b >= 1024 * 1024 ? (b / (1024 * 1024)).toFixed(1) + ' MB' : b >= 1024 ? (b / 1024).toFixed(1) + ' KB' : b + ' B';
        const myShare = !isHosted ? peerShares.find((p) => p.userId === state.myUserId) : null;
        const hostFolderLabel = (room.folderPath || '').split(/[\\/]/).filter(Boolean).pop() || 'project';
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head">'
          + '<span>' + ico('folder', 15) + ' ' + (activePeer ? esc(activePeer.userName) + '&#39;s Shared Folder' : 'Project Files &amp; Offline Sync') + ' (' + allFiles.length + ')</span>'
          + '<div style="display:flex;gap:4px;align-items:center;">'
          + (!activePeer && ss ? '<span class="sync-pill">' + (ss.state === 'syncing' ? ico('refresh', 12) + ' Syncing' : ss.state === 'error' ? ico('warning', 12) + ' Error' : ico('check', 12) + ' Synced') + '</span>' : '')
          + (activePeer ? '<span class="sync-pill">' + (activePeer.writable ? 'R/W' : 'RO') + '</span>' : '')
          + '<button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div></div>'
          + '<div class="device-bar">'
          + '<button class="device-pill ' + (!activePeer ? 'active' : '') + '" data-file-peer="" data-tip="Browse &amp; sync Host&#39;s shared project folder">' + ico('computer', 13) + ' Host · ' + esc(hostFolderLabel) + '</button>'
          + peerShares.map((p) =>
              '<button class="device-pill ' + (selectedFilePeerId === p.userId ? 'active' : '') + '" data-file-peer="' + esc(p.userId) + '" data-tip="Browse ' + esc(p.userName) + '&#39;s shared PC folder (' + (p.writable ? 'Read/Write' : 'Read-Only') + ')">' + ico('computer', 13) + ' ' + esc(p.userName) + ' · ' + esc(p.folderName || 'folder') + ' (' + (p.writable ? 'R/W' : 'RO') + ')</button>'
            ).join('')
          + '</div>'
          + '<div class="drawer-desc">'
          + (activePeer
            ? 'Live view of <strong>' + esc(activePeer.userName) + '</strong>&#39;s shared PC folder. Click any file to open in VS Code — saving (<code>Ctrl+S</code>) writes directly to their PC' + (activePeer.writable ? '.' : ' (Read-Only mode).')
            : 'Every member automatically keeps a synced offline copy on disk. Click any file to edit it directly in VS Code — saving (<code>Ctrl+S</code>) auto-pushes changes to the Host and auto-pulls to teammates!')
          + '</div>'
          + (!activePeer
            ? '<div class="card-row">'
              + '<div style="min-width:0;">'
              + '<div style="font-weight:600;">' + (isHosted ? 'Host Project Folder' : 'Your Offline Mirror Folder') + (mf && mf.branchName ? ' · <span class="mono">' + esc(mf.branchName) + '</span>' : '') + '</div>'
              + '<div class="muted mono" style="overflow:hidden;text-overflow:ellipsis;">' + esc(state.localMirrorPath || room.folderPath || 'Auto-provisioning...') + '</div>'
              + (ss && ss.detail ? '<div class="muted">' + esc(ss.detail) + '</div>' : '')
              + '</div>'
              + '<button class="btn-sec" id="doChangeMirrorFolder" data-tip="Switch folder live without reloading VS Code">Change Folder</button>'
              + '</div>'
            : '')
          + (!isHosted
            ? '<div class="card-row">'
              + '<div style="min-width:0;">'
              + '<div style="font-weight:600;display:flex;align-items:center;gap:5px;">' + ico('computer', 14) + ' Share My PC Folder</div>'
              + '<div class="muted">' + (myShare ? 'Sharing <strong>' + esc(myShare.folderName || 'folder') + '</strong> (' + (myShare.writable ? 'Team R/W' : 'Read-Only') + ')' : 'Let teammates browse &amp; edit a folder on your PC.') + '</div>'
              + '</div>'
              + '<div style="display:flex;align-items:center;gap:8px;flex-shrink:0;">'
              + '<label class="muted" style="display:flex;align-items:center;gap:4px;cursor:pointer;" data-tip="Allow teammates &amp; AI models to write into your shared folder"><input type="checkbox" id="chkAllowTeamPeerFs" ' + (myShare && myShare.writable ? 'checked' : '') + ' /> R/W</label>'
              + '<button class="btn-sec" id="doPickMyShareFolder" data-tip="Pick a folder from your PC to share live with teammates">Pick Folder</button>'
              + '</div></div>'
            : '')
          + '<div class="row">'
          + (!activePeer ? '<button class="btn-primary" id="doCreateFile" data-tip="Create a new file inside the shared project">' + ico('fileAdd', 13) + ' New File</button>' : '')
          + (!activePeer ? '<button class="btn-sec" id="doCreateFolder" data-tip="Create a new folder inside the shared project">' + ico('folderAdd', 13) + ' Folder</button>' : '')
          + '<button class="btn-sec" id="doUploadFiles" data-tip="Upload local file(s) into ' + (activePeer ? esc(activePeer.userName) + '&#39;s shared folder' : 'the Host project folder') + '">' + ico('upload', 13) + ' Upload Files</button>'
          + '<button class="btn-sec" id="doUploadFolder" data-tip="Upload an entire local folder into ' + (activePeer ? esc(activePeer.userName) + '&#39;s shared folder' : 'the Host project folder') + '">' + ico('folder', 13) + ' Upload Folder</button>'
          + (!activePeer ? '<button class="btn-sec" id="doSyncPull" data-tip="Pull latest changes from Host">' + ico('download', 13) + ' Pull</button>' : '')
          + (!activePeer ? '<button class="btn-sec" id="doSyncPush" data-tip="Push your local edits to Host">' + ico('upload', 13) + ' Push</button>' : '')
          + (!activePeer ? '<button class="btn-sec" id="doCreateCheckpoint" data-tip="Save a manual restore checkpoint of current files">' + ico('history', 13) + ' Checkpoint</button>' : '')
          + (!activePeer && mf && mf.hasGitRemote ? '<button class="btn-sec" id="doGitSync" data-tip="Git pull &amp; push remote repo">' + ico('git', 13) + ' Git Sync</button>' : '')
          + '<button class="btn-sec" id="doRefreshFiles" data-tip="Refresh file listing">' + ico('refresh', 13) + '</button>'
          + '</div>'
          + '<div class="row"><input id="fileFilterInput" class="field" value="' + esc(fileFilterText) + '" placeholder="Filter files (e.g. src/, .ts, .py)..." /></div>'
          + '<div class="file-list">'
          + (filtered.length
            ? filtered.slice(0, 120).map((f) =>
                activePeer
                  ? '<div class="file-row" data-open-peer-file="' + esc(f.path) + '" data-peer-id="' + esc(activePeer.userId) + '" data-peer-name="' + esc(activePeer.userName) + '" data-tip="Open ' + esc(activePeer.userName) + '/' + esc(f.path) + ' in VS Code (Ctrl+S writes back to their PC)">'
                    + '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;display:inline-flex;align-items:center;gap:6px;">' + ico('file', 13) + ' ' + esc(f.path) + '</span>'
                    + '<span class="muted" style="flex-shrink:0;">' + fmtSize(f.size) + '</span>'
                    + (activePeer.writable ? '<button class="file-del-btn" data-del-file="' + esc(f.path) + '" data-del-peer="' + esc(activePeer.userId) + '" data-tip="Delete from ' + esc(activePeer.userName) + '&#39;s PC">' + ico('trash', 13) + '</button>' : '')
                    + '</div>'
                  : '<div class="file-row" data-open-file="' + esc(f.path) + '" data-tip="Open in VS Code Editor (auto-syncs on save)">'
                    + '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;display:inline-flex;align-items:center;gap:6px;">' + ico('file', 13) + ' ' + esc(f.path) + '</span>'
                    + '<span class="muted" style="flex-shrink:0;">' + fmtSize(f.size) + '</span>'
                    + '<button class="file-del-btn" data-del-file="' + esc(f.path) + '" data-del-peer="" data-tip="Delete file from shared project">' + ico('trash', 13) + '</button>'
                    + '</div>'
              ).join('')
            : '<div class="muted" style="padding:12px 4px;text-align:center;">'
              + (activePeer && !mf
                ? 'Loading ' + esc(activePeer.userName) + '&#39;s shared folder...'
                : (allFiles.length ? 'No matching files.' : 'Folder is empty — upload files or ask @local-coder to scaffold your project!'))
              + '</div>')
          + '</div>'
          + (!activePeer && state.checkpoints && state.checkpoints.length
            ? '<div class="ckpt-list">'
              + '<div class="muted" style="font-weight:600;display:flex;align-items:center;gap:5px;">' + ico('history', 12) + ' Checkpoints (' + state.checkpoints.length + ')</div>'
              + state.checkpoints.slice(0, 6).map((cp) =>
                  '<div class="card-row" style="padding:5px 8px;">'
                  + '<div style="min-width:0;flex:1;">'
                  + '<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(cp.label) + '</div>'
                  + '<div class="muted" style="font-size:0.76em;">' + esc(cp.filePaths.length) + ' file(s) · ' + esc(fmtTime(cp.createdAt)) + '</div>'
                  + '</div>'
                  + '<div style="display:flex;gap:4px;flex-shrink:0;">'
                  + '<button class="btn-sec" data-view-ckpt="' + esc(cp.id) + '" style="padding:2px 6px;font-size:0.75em;">Diff</button>'
                  + '<button class="btn-sec" data-rollback-ckpt="' + esc(cp.id) + '" style="padding:2px 6px;font-size:0.75em;">Rollback</button>'
                  + '</div></div>'
                ).join('')
              + '</div>'
            : '')
          + '</div>';
      }

      if (drawer === 'join') {
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('link', 15) + ' Join Friend&#39;s Group Chat</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Paste the encrypted <code>wsvs1:...</code> invite token from your friend and choose your display name. <strong>Note:</strong> Your display name is locked after joining — only a Group Admin can change it later.</div>'
          + '<input id="joinTokenInput" class="field mono" value="' + esc(prefillJoinToken) + '" placeholder="Paste wsvs1:... invite token" />'
          + '<div class="row"><input id="joinNameInput" class="field" value="' + esc(state.localUser.name) + '" placeholder="Your Display Name (locked after joining)" /></div>'
          + '<div class="row"><button class="btn-primary" id="doJoinRoom">Join Group Chat</button></div>'
          + '</div>';
      }

      if (drawer === 'channel' && room) {
        const members = room.memberProfiles || [];
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span># New Community Sub-Group</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Works just like <strong>WhatsApp Communities</strong>: create a focused sub-group inside <strong>#' + esc(room.name) + '</strong> with selected members. Admins or the creator can edit members or remove it anytime.</div>'
          + '<input id="newChanName" class="field" placeholder="Sub-group name (e.g. backend-team, ui-fixes)" />'
          + '<div class="row"><input id="newChanDesc" class="field" placeholder="Optional description (e.g. API &amp; database tasks)" /></div>'
          + '<div class="muted" style="margin-top:8px;">Select community members for this sub-group:</div>'
          + members.map((m) =>
            '<label class="row" style="margin-top:5px;">'
            + '<input type="checkbox" class="chan-member-chk" value="' + esc(m.id) + '" ' + (m.id === state.myUserId ? 'checked disabled' : 'checked') + ' /> '
            + '<span>' + esc(m.name) + (m.id === state.myUserId ? ' (You)' : '') + '</span></label>'
          ).join('')
          + '<div class="row"><button class="btn-primary" id="doCreateChannel">Create Sub-Group</button></div>'
          + '</div>';
      }

      if (drawer === 'editChannel' && room) {
        const targetCh = (room.channels || []).find((c) => c.id === editingChannelId && c.kind === 'subgroup');
        if (!targetCh) {
          drawer = null;
          return '';
        }
        const canManage = amAdmin || targetCh.createdByUserId === state.myUserId;
        const members = room.memberProfiles || [];
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('settings', 15) + ' Manage Sub-Group · #' + esc(targetCh.name) + '</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">WhatsApp Community sub-group settings — rename, add/remove members, exit sub-group, or permanently remove this sub-group.</div>'
          + (canManage
            ? '<input id="editChanName" class="field" value="' + esc(targetCh.name) + '" placeholder="Sub-group name" />'
              + '<div class="row"><input id="editChanDesc" class="field" value="' + esc(targetCh.description || '') + '" placeholder="Optional description" /></div>'
              + '<div class="muted" style="margin-top:8px;">Members in this sub-group:</div>'
              + members.map((m) =>
                '<label class="row" style="margin-top:5px;">'
                + '<input type="checkbox" class="edit-chan-member-chk" value="' + esc(m.id) + '" ' + ((targetCh.memberIds || []).includes(m.id) ? 'checked' : '') + ' /> '
                + '<span>' + esc(m.name) + (m.id === state.myUserId ? ' (You)' : '') + '</span></label>'
              ).join('')
              + '<div class="row-between" style="margin-top:12px;">'
              + '<button class="btn-primary" id="doSaveChannel">Save Sub-Group</button>'
              + '<button class="btn-danger" data-delete-chan="' + esc(targetCh.id) + '" data-delete-chan-name="' + esc(targetCh.name) + '">' + ico('trash', 13) + ' Remove Sub-Group</button>'
              + '</div>'
            : '<div class="muted">Members (' + (targetCh.memberIds || []).length + '): '
              + members.filter((m) => (targetCh.memberIds || []).includes(m.id)).map((m) => esc(m.name)).join(', ')
              + '</div>'
              + '<div class="row" style="margin-top:10px;"><button class="btn-sec" data-leave-chan="' + esc(targetCh.id) + '">Exit Sub-Group</button></div>')
          + '</div>';
      }

      if (drawer === 'info' && room) {
        const members = room.memberProfiles || [];
        const admins = room.adminUserIds || [room.hostUserId];
        const pendingNameReqs = ((state.bundle && state.bundle.nameRequests) || []).filter((r) => r.status === 'pending');
        const meProf = getMemberProfile(state.myUserId, (state.localUser && state.localUser.name) || '') || state.localUser || {};
        const hasMyAvatar = Boolean(meProf.avatarDataUrl || meProf.avatarUrl);
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('chat', 15) + ' Group Info · #' + esc(room.name) + '</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Manage workspace overview, your profile photo, WhatsApp-style admin roles, locked display names, connected AI models, and room deletion.</div>'
          + '<div class="card-row" style="margin-bottom:10px;">'
          + '<div style="display:flex;align-items:center;gap:10px;min-width:0;">'
          + renderUserAvatar(meProf, meProf.name || 'You', 'width:34px;height:34px;font-size:0.9em;')
          + '<div style="min-width:0;"><div style="font-weight:700;">' + esc(meProf.name || 'Developer') + '</div>'
          + '<div class="muted">' + (hasMyAvatar ? 'Profile photo synced to teammates' : 'Sync your Google, GitHub, or custom photo') + '</div></div></div>'
          + '<div style="display:flex;gap:5px;flex-wrap:wrap;">'
          + '<button class="btn-sec" id="btnSyncGoogleAvatar">' + ico('sparkle', 12) + ' Sync Google PFP</button>'
          + '<button class="btn-sec" id="btnUploadAvatar">' + ico('image', 12) + ' Upload</button>'
          + (hasMyAvatar ? '<button class="btn-danger" id="btnClearAvatar">Remove</button>' : '')
          + '<input type="file" id="avatarFileInput" accept="image/*" style="display:none;" />'
          + '</div></div>'
          + '<div class="stat-grid">'
          + '<div class="stat-card"><div class="stat-val">' + members.length + '</div><div class="stat-lbl">Total People</div></div>'
          + '<div class="stat-card"><div class="stat-val">' + (room.onlineUserIds || []).length + '</div><div class="stat-lbl">Online Now</div></div>'
          + '<div class="stat-card"><div class="stat-val">' + (room.aiModels || []).length + '</div><div class="stat-lbl">AI Models</div></div>'
          + '<div class="stat-card"><div class="stat-val">' + (room.channels || []).length + '</div><div class="stat-lbl">Channels</div></div>'
          + '</div>'
          + '<div class="card-row">'
          + '<div><div style="font-weight:600;">Project Folder Sandbox (Zero-Reload Binding)</div><div class="muted mono">' + esc(state.localMirrorPath || room.folderPath || 'Auto-provisioned on disk') + '</div></div>'
          + '<button class="btn-sec" id="doChangeMirrorFolder">Change Folder</button>'
          + '</div>'
          + (amAdmin
            ? '<div class="card-row">'
              + '<div><div style="font-weight:600;display:flex;align-items:center;gap:5px;">' + ico('zap', 13, 'color:var(--gc-added)') + ' Local GPU AI Full Permissions</div><div class="muted">Allow Host&#39;s Local Coding AI to read, write, create, delete &amp; run commands inside this project folder automatically.</div></div>'
              + '<label style="display:flex;align-items:center;gap:6px;cursor:pointer;"><input type="checkbox" id="chkLocalFullPerms" ' + (room.autoApproveLocalAi !== false ? 'checked' : '') + ' /> <strong>Full</strong></label>'
              + '</div>'
            : '')
          + '<div style="font-weight:700;margin-top:12px;">Community Sub-Groups (' + (room.channels || []).length + ')</div>'
          + (room.channels || []).map((c) => {
            const isSub = c.kind === 'subgroup';
            const canManage = isSub && (amAdmin || c.createdByUserId === state.myUserId);
            return '<div class="card-row">'
              + '<div style="min-width:0;">'
              + '<div style="font-weight:600;">#' + esc(c.name) + (c.kind === 'general' ? ' <span class="badge">Main</span>' : ' <span class="muted">(' + (c.memberIds || []).length + ' members)</span>') + '</div>'
              + (c.description ? '<div class="muted">' + esc(c.description) + '</div>' : '')
              + '</div>'
              + '<div style="display:flex;gap:5px;">'
              + (canManage ? '<button class="btn-sec" data-edit-chan="' + esc(c.id) + '">Manage</button>' : '')
              + (canManage ? '<button class="btn-danger" data-delete-chan="' + esc(c.id) + '" data-delete-chan-name="' + esc(c.name) + '">Remove</button>' : '')
              + (isSub && !canManage ? '<button class="btn-sec" data-leave-chan="' + esc(c.id) + '">Exit</button>' : '')
              + '</div></div>';
          }).join('')
          + '<div style="font-weight:700;margin-top:12px;">Shared AI Project Notes</div>'
          + (amAdmin
            ? '<textarea id="roomNotesInput" class="field" rows="3" placeholder="Tech stack, coding conventions, branch rules — injected into every AI model&#39;s system prompt...">' + esc(room.notes || '') + '</textarea>'
              + '<div class="row"><button class="btn-sec" id="doSaveRoomNotes">Save AI Notes</button></div>'
            : '<div class="muted" style="margin-top:4px;padding:7px 10px;border-radius:10px;background:var(--gc-bg);border:1px solid var(--gc-border);">' + (room.notes ? esc(room.notes) : 'No shared AI project notes set by Admins yet.') + '</div>')
          + '<div style="font-weight:700;margin-top:12px;">Connected AI Models (' + (room.aiModels || []).length + ')</div>'
          + ((room.aiModels || []).length
            ? '<div class="row">' + room.aiModels.map((m) => '<span class="badge">' + esc(m.label) + ' (' + esc(m.mention) + ')</span>').join('') + '</div>'
            : '<div class="muted" style="margin-top:4px;">No AI models added yet — click <strong>AI</strong> in the top bar to add Gemini Neon, Carbon, Flash, or Local LLMs.</div>')
          + '<div style="font-weight:700;margin-top:14px;">Members &amp; Admins (' + members.length + ')</div>'
          + members.map((m) => {
            const isOwner = m.id === room.hostUserId;
            const isAdm = isOwner || admins.includes(m.id);
            const isOnline = (room.onlineUserIds || []).includes(m.id);
            const isMe = m.id === state.myUserId;
            return '<div class="card-row">'
              + '<div style="display:flex;align-items:center;gap:9px;min-width:0;">'
              + renderUserAvatar(m, m.name)
              + '<div style="min-width:0;">'
              + '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">'
              + '<strong>' + esc(m.name) + (isMe ? ' (You)' : '') + '</strong>'
              + (isOwner ? '<span class="badge owner">Owner</span>' : isAdm ? '<span class="badge admin">Admin</span>' : '')
              + '</div>'
              + '<div class="muted"><span class="dot ' + (isOnline ? '' : 'off') + '"></span> ' + (isOnline ? 'Online' : 'Offline') + '</div>'
              + '</div></div>'
              + '<div style="display:flex;gap:5px;flex-wrap:wrap;">'
              + (amAdmin && !isOwner
                ? '<button class="btn-sec" data-set-admin="' + esc(m.id) + '" data-make-admin="' + (isAdm ? '0' : '1') + '">' + (isAdm ? 'Dismiss Admin' : 'Make Admin') + '</button>'
                : '')
              + (amAdmin
                ? '<button class="btn-sec" data-rename-user="' + esc(m.id) + '" data-rename-cur="' + esc(m.name) + '">Rename</button>'
                : '')
              + (amAdmin && !isOwner
                ? '<button class="btn-danger" data-kick="' + esc(m.id) + '">Remove</button>'
                : '')
              + '</div></div>';
          }).join('')
          + (amAdmin && pendingNameReqs.length
            ? '<div style="font-weight:700;margin-top:14px;">Pending Name Change Requests (' + pendingNameReqs.length + ')</div>'
              + pendingNameReqs.map((r) =>
                '<div class="card-row">'
                + '<div><strong>' + esc(r.currentName) + '</strong> → <strong>' + esc(r.requestedName) + '</strong></div>'
                + '<div style="display:flex;gap:6px;">'
                + '<button class="btn-primary" data-decide-name="' + esc(r.id) + '" data-name-dec="approved">Approve</button>'
                + '<button class="btn-sec" data-decide-name="' + esc(r.id) + '" data-name-dec="denied">Deny</button>'
                + '</div></div>'
              ).join('')
            : '')
          + (isMyNameLocked()
            ? '<div style="margin-top:14px;padding-top:10px;border-top:1px solid var(--gc-border);">'
              + '<div style="font-weight:700;">Display Name (Locked)</div>'
              + '<div class="muted">You set your name when joining. To change it, submit a request for a Group Admin to approve.</div>'
              + '<div class="row">'
              + '<input id="reqNameInput" class="field" style="flex:1;" placeholder="Requested new name..." />'
              + '<button class="btn-sec" id="doReqNameChange">Ask Admin</button>'
              + '</div></div>'
            : '')
          + '<div class="row-between" style="margin-top:14px;padding-top:12px;border-top:1px solid var(--gc-border);">'
          + (amAdmin
            ? '<span class="muted">Only Group Admins can delete this Group Chat for everyone.</span><button class="btn-danger" id="doDeleteRoom">' + ico('trash', 13) + ' Delete Group Chat</button>'
            : '<span class="muted">Only Group Admins can delete this Group Chat.</span><button class="btn-sec" id="doLeaveRoom">Leave Group Chat</button>')
          + '</div>'
          + '</div>';
      }

      if (drawer === 'invite' && room) {
        const t = state.tunnel;
        const live = t.status === 'running';
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('globe', 15) + ' Invite Friends · #' + esc(room.name) + '</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Share an encrypted 256-bit <code>wsvs1:...</code> invite token. For friends on different Wi-Fi / networks, turn on <strong>Go Live</strong> first so your room gets a verified public tunnel.</div>'
          + '<div class="row">'
          + '<button class="btn-primary" id="doCopyInvite">' + ico('copy', 13) + ' Copy Secure Invite Token</button>'
          + (isHosted ? '<button class="btn-sec" id="doToggleTunnel">' + (live ? ico('stop', 12) + ' Stop Public Tunnel' : ico('globe', 13) + ' Go Live (Public Internet)') + '</button>' : '')
          + (isHosted ? '<button class="btn-sec" id="doRotateInvite">' + ico('shield', 13) + ' Rotate / Revoke Old Links</button>' : '')
          + '</div>'
          + '<div class="row-between">'
          + '<span class="muted" style="display:inline-flex;align-items:center;gap:5px;">' + (live ? ico('dot', 10, 'color:var(--gc-added)') + ' Public Tunnel Active (' + esc(t.provider) + '): ' + esc(t.publicUrl) : ico('home', 13) + ' Local LAN / Wi-Fi Mode (' + esc(room.hostUrl) + ')') + '</span>'
          + '</div>'
          + (isHosted
            ? '<div class="row"><span class="muted">Tunnel Engine:</span>'
              + '<select id="tunnelProvSelect" class="field" style="width:auto;padding:4px 10px;">'
              + '<option value="auto"' + (t.provider === '' ? ' selected' : '') + '>Auto (Best Reliable)</option>'
              + '<option value="localtunnel"' + (t.provider === 'localtunnel' ? ' selected' : '') + '>LocalTunnel (HTTPS Persistent)</option>'
              + '<option value="serveo"' + (t.provider === 'serveo' ? ' selected' : '') + '>Serveo SSH</option>'
              + '<option value="localhost.run"' + (t.provider === 'localhost.run' ? ' selected' : '') + '>localhost.run SSH</option>'
              + '</select></div>'
            : '')
          + (t.error ? '<div style="color:var(--gc-deleted);margin-top:6px;">' + esc(t.error) + '</div>' : '')
          + '</div>';
      }

      if (drawer === 'usage') {
        const agy = state.agyStatus || {};
        const groups = agy.groups || [];
        const tu = state.tokenUsage;
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head">'
          + '<span>Usage</span>'
          + '<div style="display:flex;gap:4px;align-items:center;">'
          + '<button class="tbtn" id="doRefreshQuota" data-tip="Refresh live Antigravity quota">' + ico('refresh', 13) + ' Refresh</button>'
          + '<button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button>'
          + '</div></div>'
          + '<div class="drawer-desc">Live cross-platform Antigravity account limits synced directly from your Google account across Antigravity App, Web, CLI &amp; VS Code.</div>'
          + (agy.installed && agy.authenticated
            ? (groups.length > 0
              ? groups.map((g) =>
                '<div class="agy-usage-group">'
                + '<div class="agy-group-title">' + esc(g.name) + '</div>'
                + (g.description ? '<div class="agy-group-sub">' + esc(g.description) + '</div>' : '')
                + (g.buckets || []).map((b) => {
                  const pctText = b.remainingPercent !== null ? b.remainingPercent + '% left' : '—';
                  const pctCls = b.disabled ? 'agy-pct-muted' : (b.remainingPercent === 0 ? 'agy-pct-warn' : '');
                  return '<div class="agy-bucket-row">'
                    + '<div class="agy-bucket-left">'
                    + '<div class="agy-bucket-name">' + esc(b.label) + '</div>'
                    + (b.resetHuman ? '<div class="agy-bucket-reset">' + esc(b.resetHuman) + '</div>' : '')
                    + '</div>'
                    + '<div class="agy-bucket-right">'
                    + '<span class="' + pctCls + '">' + esc(pctText) + '</span>'
                    + ringSvg(b.remainingPercent, b.disabled, 20)
                    + '</div></div>';
                }).join('')
                + '</div>'
              ).join('')
              : '<div class="muted" style="padding:10px 0;">Syncing real Antigravity limits... click Refresh in a second if empty.</div>')
            : '<div class="card-row">'
              + '<div><div style="font-weight:600;">Connect Google Antigravity</div><div class="muted">Sign in once to link your real Gemini Neon, Carbon, Claude &amp; GPT limits across all platforms.</div></div>'
              + '<button class="btn-primary" id="doSetupAgy">Sign in with Google</button>'
              + '</div>')
          + '<div class="agy-plan-footer">'
          + '<div><div style="font-weight:700;">' + esc(agy.planLabel || 'Google Antigravity') + '</div>'
          + '<div class="muted">' + (agy.authenticated ? 'Linked &amp; synced' + (agy.checkedAt ? ' · ' + fmtTime(agy.checkedAt) : '') : 'Not signed in') + '</div></div>'
          + '<button class="btn-sec" id="doOpenModelsFromUsage">AI Models →</button>'
          + '</div>'
          + (tu && tu.totalTokens > 0
            ? '<details class="adv-box"><summary>Local VS Code Extension Session Telemetry (' + tu.totalTokens.toLocaleString() + ' tokens)</summary>'
              + '<div class="muted" style="margin-top:6px;">Local session breakdown for direct API calls in this extension (separate from your Antigravity account quota above).</div>'
              + Object.entries(tu.byModel || {}).map(([m, s]) =>
                '<div class="row-between muted"><span>' + esc(m) + '</span><span>' + s.total.toLocaleString() + ' tok (' + s.calls + ' calls)</span></div>'
              ).join('')
              + '<div class="row"><button class="btn-sec" id="doResetTokens">Reset Local Telemetry</button></div>'
              + '</details>'
            : '')
          + '</div>';
      }

      if (drawer === 'models') {
        const addedIds = new Set((room && room.aiModels || []).map((m) => m.id));
        const agy = state.agyStatus || {};
        const lAi = state.localAiStatus || {};
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('sparkle', 15, 'color:var(--gc-link)') + ' AI Models (Local GPU Priority + Cloud)</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc"><strong>Local GPU Coding AI</strong> runs first with full read/write/shell permissions and <strong>4 concurrent slots</strong> — shared with all teammates in Main GC AND their private <code>Solo AI</code> chats. Mention <code>@local-coder</code>, <code>@neon</code>, <code>@carbon</code>, etc.</div>'
          + '<div class="gpu-banner">'
          + '<div style="min-width:0;">'
          + '<div style="font-weight:700;display:flex;align-items:center;gap:6px;">' + ico('zap', 14, 'color:var(--gc-added)') + (lAi.running ? ' Local GPU Coding AI Active' : ' Local GPU Coding AI (RTX 4070)') + '</div>'
          + '<div class="muted">' + (lAi.running ? esc(lAi.modelName || 'Qwen2.5-Coder-7B') + ' · 4 concurrent slots · Shared with team' : 'Start local llama-server to replace slow free cloud models with instant GPU coding AI.') + '</div>'
          + '</div>'
          + '<button class="' + (lAi.running ? 'btn-sec' : 'btn-primary') + '" id="doStartLocalAi">' + (lAi.running ? ico('refresh', 13) + ' Check GPU' : ico('play', 12) + ' Start Local GPU') + '</button>'
          + '</div>'
          + (Array.isArray(lAi.detectedModels) && lAi.detectedModels.length
            ? '<div style="margin:6px 0 10px 0;">'
              + '<div class="muted" style="font-size:0.82em;font-weight:600;margin-bottom:4px;">Auto-Detected Local Models on This PC (' + lAi.detectedModels.length + ')</div>'
              + lAi.detectedModels.slice(0, 6).map((dm) => {
                  const isLoaded = lAi.running && dm.runtime === 'gguf' && lAi.modelPath === dm.path;
                  return '<div class="card-row" style="padding:6px 9px;">'
                    + '<div style="min-width:0;">'
                    + '<div style="font-weight:600;font-size:0.92em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(dm.name) + '</div>'
                    + '<div class="muted" style="font-size:0.8em;">' + esc(dm.source) + (dm.sizeLabel ? ' · ' + esc(dm.sizeLabel) : '') + (dm.quantization ? ' · ' + esc(dm.quantization) : '') + (!dm.usable ? ' · Install llama-server or Ollama to run' : '') + '</div>'
                    + '</div>'
                    + (dm.runtime === 'gguf' && dm.usable
                      ? '<button class="' + (isLoaded ? 'btn-sec' : 'btn-primary') + '" data-load-gguf="' + esc(dm.path) + '" style="padding:3px 9px;font-size:0.82em;">' + (isLoaded ? 'Active' : 'Load') + '</button>'
                      : '<span class="badge">' + esc(dm.usable ? 'Ready' : 'No Runtime') + '</span>')
                    + '</div>';
                }).join('')
              + '</div>'
            : '')
          + '<div class="card-row">'
          + '<div>'
          + '<div style="font-weight:700;display:flex;align-items:center;gap:6px;">' + ico('sparkle', 14, 'color:var(--gc-link)') + (agy.authenticated ? ' Google Antigravity Connected' : ' Google Antigravity Sign-In') + '</div>'
          + '<div class="muted">' + (agy.authenticated ? 'Uses your synced Antigravity subscription across App, Web &amp; VS Code.' : 'One-click Google sign-in unlocks Gemini Neon, Carbon, Helium &amp; live cross-platform quota.') + '</div>'
          + '</div>'
          + '<div style="display:flex;gap:6px;">'
          + (agy.authenticated
            ? '<button class="btn-sec" id="doViewUsageFromModels">View Usage →</button>'
            : '<button class="btn-primary" id="doSetupAgy">Sign in with Google</button>')
          + '</div></div>'
          + '<div class="row-between" style="margin-top:10px;">'
          + '<span style="font-weight:700;">Available Models</span>'
          + '<label class="muted" style="display:flex;align-items:center;gap:5px;"><input id="catchUpChk" type="checkbox" /> Read history on add</label>'
          + '</div>'
          + (state.models || []).map((m) => {
            const added = addedIds.has(m.id);
            const busy = busyAddModels.has(m.id);
            return '<div class="card-row">'
              + '<div style="min-width:0;">'
              + '<div style="font-weight:600;display:flex;align-items:center;gap:6px;">' + modelIcon(m, 14) + ' ' + esc(m.label) + ' <span class="mention-chip">' + esc(m.mention) + '</span></div>'
              + '<div class="muted">' + esc(m.note) + '</div>'
              + '</div>'
              + (isHosted
                ? (added
                  ? '<button class="btn-sec" data-remove-ai="' + esc(m.id) + '">' + ico('check', 12) + ' Added</button>'
                  : (m.ready
                    ? '<button class="btn-primary" data-add-ai="' + esc(m.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Adding...' : '+ Add') + '</button>'
                    : (m.provider === 'agy-cli'
                      ? '<button class="btn-primary" data-setup-agy="1">Sign In</button>'
                      : '<button class="btn-sec" data-key-provider="' + esc(m.provider) + '">Connect</button>')))
                : '<span class="muted">' + (m.ready ? 'Ready for your @mentions' : 'Not configured') + '</span>')
              + '</div>';
          }).join('')
          + '<details class="adv-box"><summary>Advanced: Optional Gemini API Key, GitHub &amp; Local LLMs</summary>'
          + '<div class="row" style="margin-top:8px;">'
          + '<button class="btn-sec" id="doGeminiKey">' + (state.hasGeminiKey ? ico('check', 12) + ' Update Gemini API Key' : '+ Gemini API Key (AI Studio)') + '</button>'
          + '<button class="btn-sec" id="doGithubAuth">GitHub Identity</button>'
          + '<button class="btn-sec" id="doGoogleAuth">Google OAuth</button>'
          + '</div>'
          + (!isMyNameLocked()
            ? '<div class="row" style="margin-top:8px;"><input id="profileNameInput" class="field" style="flex:1;" value="' + esc(state.localUser.name) + '" placeholder="Host Display Name" /><button class="btn-sec" id="doSaveProfile">Save Name</button></div>'
            : '<div class="muted" style="margin-top:8px;">Your name is locked in this joined Group Chat. Use <strong>Group Info</strong> to request a rename from an Admin.</div>')
          + '</details>'
          + '</div>';
      }

      if (drawer === 'poll' && room) {
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('poll', 15) + ' Create Group Poll</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Start a live WhatsApp-style poll in <strong>#' + esc(state.activeChannelId) + '</strong>. Everyone sees vote percentages update in real time.</div>'
          + '<input id="pollQuestion" class="field" placeholder="Ask a question (e.g. Which backend stack for v2?)" />'
          + '<div class="row"><input class="field poll-opt-in" placeholder="Option 1" /></div>'
          + '<div class="row"><input class="field poll-opt-in" placeholder="Option 2" /></div>'
          + '<div class="row"><input class="field poll-opt-in" placeholder="Option 3 (optional)" /></div>'
          + '<div class="row"><input class="field poll-opt-in" placeholder="Option 4 (optional)" /></div>'
          + '<div class="row-between">'
          + '<label class="muted" style="display:flex;align-items:center;gap:6px;"><input id="pollMultiChk" type="checkbox" /> Allow multiple answers</label>'
          + '<button class="btn-primary" id="doSendPoll">Send Poll</button>'
          + '</div>'
          + '</div>';
      }

      if (drawer === 'schedule' && room) {
        const schedules = (state.bundle && state.bundle.schedules) || [];
        const aiList = room.aiModels || [];
        return '<div class="' + dCls + '">'
          + '<div class="drawer-head"><span>' + ico('clock', 15) + ' Scheduled AI Prompts</span><button class="tbtn" data-close-drawer>' + ico('close', 14) + '</button></div>'
          + '<div class="drawer-desc">Automatically send a prompt to an AI model in this channel after a delay or on a recurring interval (e.g. automated standups, build checks, or reminders).</div>'
          + '<div class="row">'
          + '<select id="schedModel" class="field" style="flex:1;">'
          + '<option value="">No specific @model (plain message or write @mention below)</option>'
          + aiList.map((m) => '<option value="' + esc(m.mention) + '">' + esc(m.label) + ' (' + esc(m.mention) + ')</option>').join('')
          + '</select>'
          + '</div>'
          + '<div class="row"><input id="schedPrompt" class="field" placeholder="e.g. Summarize recent changes and list open TODOs" /></div>'
          + '<div class="row">'
          + '<select id="schedDelay" class="field" style="flex:1;">'
          + '<option value="1">Run in 1 minute</option>'
          + '<option value="5" selected>Run in 5 minutes</option>'
          + '<option value="15">Run in 15 minutes</option>'
          + '<option value="30">Run in 30 minutes</option>'
          + '<option value="60">Run in 1 hour</option>'
          + '</select>'
          + '<select id="schedRepeat" class="field" style="flex:1;">'
          + '<option value="0" selected>One-time</option>'
          + '<option value="15">Repeat every 15 min</option>'
          + '<option value="30">Repeat every 30 min</option>'
          + '<option value="60">Repeat every 1 hour</option>'
          + '<option value="1440">Repeat daily</option>'
          + '</select>'
          + '<button class="btn-primary" id="doCreateSchedule">Schedule</button>'
          + '</div>'
          + (schedules.length
            ? '<div style="font-weight:700;margin-top:12px;">Active Schedules (' + schedules.length + ')</div>'
              + schedules.map((s) =>
                '<div class="card-row">'
                + '<div style="min-width:0;">'
                + '<div><strong>' + esc(s.modelMention || 'Message') + '</strong> · ' + esc(s.prompt.slice(0, 75)) + '</div>'
                + '<div class="muted">' + (s.enabled ? 'Next: ' + fmtTime(s.nextRunAt) : 'Completed') + (s.intervalMinutes > 0 ? ' · Every ' + s.intervalMinutes + 'm' : ' · One-time') + ' · Runs: ' + s.runCount + '</div>'
                + '</div>'
                + '<button class="btn-sec" data-del-sched="' + esc(s.id) + '">Remove</button>'
                + '</div>'
              ).join('')
            : '')
          + '</div>';
      }

      return '';
    }

    function renderMessages(bundle) {
      const chId = state.activeChannelId || 'general';
      const isSolo = chId === 'solo';
      const rawBaseMessages = isSolo
        ? (state.soloMessages || [])
        : (bundle.messages || []).filter((m) => (m.channelId || 'general') === chId);
      const pendingLocalEchoes = optimisticMessages.filter(
        (om) => om.roomKey === state.activeRoomKey && (om.channelId || 'general') === chId,
      );
      const rawMessages = pendingLocalEchoes.length ? rawBaseMessages.concat(pendingLocalEchoes) : rawBaseMessages;
      const qSearch = searchOpen ? searchQuery.trim().toLowerCase() : '';
      const messages = qSearch
        ? rawMessages.filter((m) =>
            String(m.content || '').toLowerCase().includes(qSearch) ||
            String(m.senderName || '').toLowerCase().includes(qSearch)
          )
        : rawMessages;
      const pendingApprovals = isSolo
        ? []
        : (bundle.approvals || []).filter((a) => a.status === 'pending' && (a.channelId || 'general') === chId);
      const byId = new Map(rawMessages.map((m) => [m.id, m]));
      const admins = bundle.room.adminUserIds || [bundle.room.hostUserId];
      const hasLocalGpu = (bundle.room.aiModels || []).some((mm) => mm.provider === 'local-openai' || mm.provider === 'ollama');

      let html = '';
      if (isSolo) {
        const gcCount = (state.rooms || []).length || 1;
        html += '<div class="msg-row system"><div class="sys-pill" style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;">'
          + ico('lock', 13)
          + ' Private Solo AI · Full context synced across ' + gcCount + ' Group Chat' + (gcCount === 1 ? '' : 's')
          + ' <button class="act-btn" id="btnClearSolo" data-tip="Clear private Solo AI history" style="margin-left:4px;">Clear</button></div></div>';
      }
      if (!messages.length && !pendingApprovals.length) {
        html += '<div class="empty-state">'
          + '<div class="empty-title" style="display:flex;align-items:center;justify-content:center;gap:7px;">' + (qSearch ? ico('search', 16) + ' No matching messages' : (isSolo ? ico('lock', 16) + ' Private Solo AI' : ico('chat', 16) + ' #' + esc(bundle.room.name))) + '</div>'
          + '<div class="muted">'
          + (qSearch
            ? 'No messages matched "' + esc(searchQuery) + '".'
            : (isSolo
              ? 'Ask your personal AI anything about this project privately without notifying teammates.'
              : 'Chat with teammates, paste screenshots with Ctrl+V, create polls, schedule prompts, or pick a model below to code together.'))
          + '</div></div>';
      }

      let lastHumanPrompt = '';
      let prevRenderedMsg = null;
      for (const m of messages) {
        if (m.senderType === 'human' && m.content) lastHumanPrompt = m.content;
        if (m.senderType === 'system') {
          prevRenderedMsg = null;
          const isErrSys = /\\berror\\b|\\(50[0234]\\)|\\(429\\)|\\(400\\)|UNAVAILABLE/i.test(String(m.content || ''));
          if (isErrSys) {
            const isCloudBusy = /gemini|503|429|UNAVAILABLE|demand/i.test(String(m.content || ''));
            const retryB64 = btoa(unescape(encodeURIComponent(lastHumanPrompt || '')));
            const localPrompt = lastHumanPrompt
              ? '@local-coder ' + lastHumanPrompt.replace(/@[a-zA-Z0-9._-]+/g, '').trim()
              : '';
            const localB64 = btoa(unescape(encodeURIComponent(localPrompt)));
            html += '<div class="msg-row system"><div class="sys-pill err">'
              + '<div class="err-head">' + ico('warning', 14) + ' Model Error</div>'
              + '<div class="msg-body">' + renderMarkdown(m.content) + '</div>'
              + (lastHumanPrompt && !isSolo
                ? '<div class="err-actions">'
                  + '<button class="btn-sec" style="padding:3px 10px;font-size:0.86em;" data-retry-prompt="' + retryB64 + '" data-tip="Re-send the previous prompt">' + ico('refresh', 12) + ' Retry</button>'
                  + (isCloudBusy && hasLocalGpu
                    ? '<button class="btn-primary" style="padding:3px 10px;font-size:0.86em;" data-retry-prompt="' + localB64 + '" data-tip="Switch to your fast unlimited Local GPU Coding AI">' + ico('zap', 12) + ' Ask @local-coder</button>'
                    : '')
                  + '</div>'
                : '')
              + '</div></div>';
          } else {
            html += '<div class="msg-row system"><div class="sys-pill">' + renderMarkdown(m.content) + '</div></div>';
          }
          continue;
        }
        const isMe = m.senderType === 'human' && m.senderId === state.myUserId;
        const isAi = m.senderType === 'ai';
        const isGrouped = Boolean(
          prevRenderedMsg &&
          !isAi &&
          prevRenderedMsg.senderType === 'human' &&
          prevRenderedMsg.senderId === m.senderId &&
          !m.replyToId &&
          !m.poll &&
          (Date.parse(m.createdAt) - Date.parse(prevRenderedMsg.createdAt) < 180_000),
        );
        prevRenderedMsg = m;
        const rowCls = (isMe ? 'me' : (isAi ? (m.isError ? 'ai err' : 'ai') : 'other')) + (isGrouped ? ' grouped' : '') + (m._optimistic ? ' optimistic' : '');
        const quoted = m.replyToId ? byId.get(m.replyToId) : null;
        const isSenderOwner = m.senderId === bundle.room.hostUserId;
        const isSenderAdmin = m.senderId && admins.includes(m.senderId);
        const rxEntries = Object.entries(m.reactions || {});

        let pollHtml = '';
        if (m.poll) {
          const totalVotes = m.poll.options.reduce((acc, o) => acc + (o.voterIds || []).length, 0);
          pollHtml = '<div class="poll-card">'
            + '<div class="poll-q" style="display:flex;align-items:center;gap:6px;">' + ico('poll', 14, 'color:var(--gc-link)') + ' ' + esc(m.poll.question) + '</div>'
            + '<div class="poll-sub">' + (m.poll.allowMultiple ? 'Select one or more' : 'Select one') + ' · ' + totalVotes + ' vote' + (totalVotes === 1 ? '' : 's') + '</div>'
            + m.poll.options.map((opt) => {
              const count = (opt.voterIds || []).length;
              const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0;
              const voted = (opt.voterIds || []).includes(state.myUserId);
              return '<button class="poll-opt ' + (voted ? 'voted' : '') + '" data-vote-msg="' + esc(m.id) + '" data-vote-opt="' + esc(opt.id) + '">'
                + '<span class="poll-bar" style="width:' + pct + '%"></span>'
                + '<span class="poll-opt-lbl">' + (voted ? ico('check', 12) + ' ' : '') + esc(opt.text) + '</span>'
                + '<span class="poll-opt-stat">' + count + ' (' + pct + '%)</span>'
                + '</button>';
            }).join('')
            + '</div>';
        }

        const imgsHtml = (m.attachments && m.attachments.length)
          ? '<div class="msg-images">' + m.attachments.map((att) => {
              const src = 'data:' + esc(att.mimeType) + ';base64,' + att.dataBase64;
              return '<img class="msg-img" src="' + src + '" alt="' + esc(att.name) + '" data-lightbox="' + src + '" />';
            }).join('') + '</div>'
          : '';

        const toolsHtml = (m.toolEvents && m.toolEvents.length)
          ? '<details class="tool-trace"><summary>' + ico('code', 12) + ' Worked with ' + m.toolEvents.length + ' tool' + (m.toolEvents.length === 1 ? '' : 's') + ' ' + ico('chevronRight', 11) + '</summary>'
            + '<div class="tool-list">' + m.toolEvents.map((t) =>
              '<span class="tool-pill" ' + (t.artifactId ? 'data-open-artifact="' + esc(t.artifactId) + '"' : '') + '>'
              + (t.ok ? ico('check', 11, 'color:var(--gc-added)') : ico('close', 11, 'color:var(--gc-deleted)')) + ' ' + esc(t.tool) + (t.targetName ? ' · ' + esc(t.targetName) : '')
              + '</span>'
            ).join('') + '</div></details>'
          : '';

        const checkpointHtml = m.checkpoint
          ? '<div class="ckpt-bar">'
            + ico('history', 12, 'color:var(--gc-link)')
            + '<strong>Checkpoint</strong>'
            + '<span class="muted">' + esc((m.checkpoint.filePaths || []).length) + ' file(s) changed</span>'
            + '<button class="code-btn" data-view-ckpt="' + esc(m.checkpoint.id) + '" data-tip="Open Before vs After diff in VS Code">View Diff</button>'
            + '<button class="code-btn" data-rollback-ckpt="' + esc(m.checkpoint.id) + '" data-tip="Restore files to before this AI edit &amp; sync">Rollback</button>'
            + '</div>'
          : '';

        const tr = m.terminalRun;
        const termFailed = Boolean(tr && tr.exitCode !== null && tr.exitCode !== 0);
        const termB64 = tr ? btoa(unescape(encodeURIComponent('Fix this failing command \`' + tr.command + '\` (exit ' + tr.exitCode + '):\\n\`\`\`\\n' + String(tr.output || '').slice(-3000) + '\\n\`\`\`'))) : '';
        const termCardHtml = tr
          ? '<div class="term-card">'
            + '<details ' + (termFailed ? 'open' : '') + '>'
            + '<summary class="term-head">'
            + '<span style="display:inline-flex;align-items:center;gap:6px;min-width:0;">' + ico('terminal', 13, 'color:var(--gc-link)') + '<span class="term-cmd">' + esc(tr.command) + '</span></span>'
            + '<span style="display:inline-flex;align-items:center;gap:6px;flex-shrink:0;">'
            + '<span class="muted" style="font-size:0.76em;">' + Math.round(Number(tr.durationMs || 0)) + 'ms</span>'
            + '<span class="term-badge ' + (termFailed ? 'err' : 'ok') + '">EXIT ' + esc(tr.exitCode === null ? '?' : tr.exitCode) + '</span>'
            + '</span></summary>'
            + '<pre class="term-out">' + esc(tr.output || '(no output)') + '</pre>'
            + '</details>'
            + '<div class="term-foot">'
            + '<button class="code-btn" data-copy-code="' + btoa(unescape(encodeURIComponent(String(tr.output || '')))) + '">Copy Log</button>'
            + (termFailed ? '<button class="code-btn" style="color:var(--gc-link);border-color:var(--gc-accent);" data-ask-ai-fix="' + termB64 + '">' + ico('sparkle', 11) + ' Ask AI to Fix</button>' : '')
            + '</div></div>'
          : '';

        const senderProf = !isAi && !isMe ? getMemberProfile(m.senderId, m.senderName) : null;
        html += '<div class="msg-row ' + rowCls + '" data-msg-id="' + esc(m.id) + '">'
          + (!isMe
            ? (isGrouped
              ? '<div class="avatar-spacer"></div>'
              : (isAi
                ? '<div class="avatar" style="background:color-mix(in srgb, var(--gc-accent) 26%, var(--gc-card))">' + ico('sparkle', 14, 'color:var(--gc-link)') + '</div>'
                : renderUserAvatar(senderProf, m.senderName)))
            : '')
          + '<div class="msg-col">'
          + '<div class="bubble">'
          + (!isGrouped
            ? '<div class="msg-sender">'
              + '<span class="msg-sender-left">'
              + (!isMe
                ? '<span style="color:' + (isAi ? 'var(--gc-link)' : avatarColor(m.senderName)) + '">' + esc(m.senderName) + '</span>'
                  + (isSenderOwner ? '<span class="badge owner">Owner</span>' : isSenderAdmin ? '<span class="badge admin">Admin</span>' : '')
                  + (isAi && m.delegatedByModel ? '<span class="delegated-badge" data-tip="1-hop model-to-model @mention delegation">' + ico('delegate', 11) + ' Delegated by ' + esc(m.delegatedByModel) + '</span>' : '')
                  + (isAi && m.billedToUserName ? '<span class="muted" style="font-weight:400;">' + esc(m.billedToUserName) + (m.tokenUsage && m.tokenUsage.totalTokens ? ' · ' + m.tokenUsage.totalTokens.toLocaleString() + ' tok' : '') + '</span>' : '')
                : '<span style="color:var(--gc-link)">You</span>')
              + (m.pinned ? '<span style="color:var(--gc-link);">' + ico('pin', 12) + '</span>' : '')
              + '</span>'
              + '<span class="msg-time-top">' + fmtTime(m.createdAt) + (m.editedAt ? '<span class="edited-tag">(edited)</span>' : '') + (m.pendingSync ? '<span class="edited-tag">(queued)</span>' : '') + (isMe ? '<span class="ticks">' + (m._optimistic || m.pendingSync ? ico('clock', 11) : ico('check', 12)) + '</span>' : '') + '</span>'
              + '</div>'
            : '')
          + (quoted ? '<div class="reply-quote" data-jump-msg="' + esc(quoted.id) + '" data-tip="Jump to original message"><strong>' + esc(quoted.senderName) + ':</strong> ' + esc(quoted.content.slice(0, 90)) + '</div>' : '')
          + (m.poll ? pollHtml : (m.terminalRun ? termCardHtml : '<div class="msg-body">' + renderMarkdown(m.content) + '</div>'))
          + imgsHtml
          + checkpointHtml
          + toolsHtml
          + '</div>'
          + '<div class="msg-actions ' + (rxEntries.length ? 'has-rx' : '') + '">'
          + rxEntries.map(([em, users]) => {
              const rxLbl = em === '+1' || em === '\\uD83D\\uDC4D' ? ico('thumbsUp', 11) : em === 'fire' || em === '\\uD83D\\uDD25' ? ico('flame', 11) : esc(em);
              return '<button class="rx-chip ' + (users.includes(state.myUserId) ? 'mine' : '') + '" data-rx-msg="' + esc(m.id) + '" data-rx-em="' + esc(em) + '">' + rxLbl + ' ' + users.length + '</button>';
            }).join('')
          + '<button class="act-btn" data-rx-msg="' + esc(m.id) + '" data-rx-em="+1" data-tip="Upvote">' + ico('thumbsUp', 12) + '</button>'
          + '<button class="act-btn" data-rx-msg="' + esc(m.id) + '" data-rx-em="fire" data-tip="Highlight">' + ico('flame', 12) + '</button>'
          + (!isSolo ? '<button class="act-btn" data-reply="' + esc(m.id) + '">Reply</button>' : '')
          + (!isSolo ? '<button class="act-btn" data-pin="' + esc(m.id) + '">' + (m.pinned ? 'Unpin' : 'Pin') + '</button>' : '')
          + (!isSolo && isMe && !m.poll ? '<button class="act-btn" data-edit-msg="' + esc(m.id) + '" data-edit-cur="' + btoa(unescape(encodeURIComponent(m.content || ''))) + '" data-tip="Edit message">' + ico('edit', 12) + '</button>' : '')
          + (!isSolo && (isMe || isAmAdmin()) ? '<button class="act-btn" data-del-msg="' + esc(m.id) + '" data-tip="Delete message" style="color:var(--gc-deleted);">' + ico('trash', 12) + '</button>' : '')
          + '<button class="act-btn" data-copy-msg="' + btoa(unescape(encodeURIComponent(m.content || ''))) + '">Copy</button>'
          + (isMe ? '<button class="act-btn" data-handoff="' + btoa(unescape(encodeURIComponent(m.content || ''))) + '">→ AGY</button>' : '')
          + '</div>'
          + '</div></div>';
      }

      html += '<div id="liveStreamHost">' + renderLiveStreamsHtml(chId) + '</div>';

      for (const a of pendingApprovals) {
        const isForMe = a.targetUserId === state.myUserId;
        html += '<div class="approval-card">'
          + '<div class="approval-title" style="display:flex;align-items:center;gap:6px;">' + ico('shield', 14, 'color:var(--gc-warn)') + ' Permission Requested on ' + esc(a.targetName) + '&#39;s Machine · ' + esc(a.toolName) + '</div>'
          + '<div class="muted">' + esc(a.modelLabel) + ' (triggered by ' + esc(a.triggeredByName) + ')</div>'
          + '<div class="approval-diff">' + esc(a.previewDiff || JSON.stringify(a.toolArgs, null, 2)) + '</div>'
          + (isForMe
            ? '<div class="row">'
              + '<button class="btn-primary" data-approve="' + esc(a.id) + '">' + ico('check', 12) + ' Approve &amp; Execute</button>'
              + '<button class="btn-sec" data-preview-appr="' + esc(a.id) + '">View Diff</button>'
              + '<button class="btn-danger" data-deny="' + esc(a.id) + '">Deny</button>'
              + '</div>'
            : '<div class="row-between" style="margin-top:6px;">'
              + '<span class="muted">Waiting for <strong>' + esc(a.targetName) + '</strong> to approve on their VS Code...</span>'
              + (isAmAdmin() || a.triggeredByUserId === state.myUserId
                ? '<button class="btn-danger" data-cancel-appr="' + esc(a.id) + '" style="padding:3px 9px;font-size:0.84em;">' + ico('stop', 10) + ' Cancel / Force Stop</button>'
                : '')
              + '</div>')
          + '</div>';
      }

      return html;
    }

    function renderLiveStreamsHtml(chId) {
      const activeStreamList = Object.values(liveStreams).filter(
        (ls) => ls && ls.roomKey === state.activeRoomKey && (ls.channelId || 'general') === chId,
      );
      let out = '';
      for (const ls of activeStreamList) {
        out += '<div class="msg-row ai">'
          + '<div class="avatar" style="background:color-mix(in srgb, var(--gc-accent) 26%, var(--gc-card))">' + ico('sparkle', 14, 'color:var(--gc-link)') + '</div>'
          + '<div class="msg-col"><div class="bubble">'
          + '<div class="msg-sender"><span style="color:var(--gc-link)">' + esc(ls.senderName || 'AI') + '</span>'
          + '<span style="display:inline-flex;align-items:center;gap:6px;"><span class="pulse-dot"></span><button class="stop-stream-btn" data-stop-stream="' + esc(ls.streamId || '') + '" data-tip="Stop generating">' + ico('stop', 10) + ' Stop</button></span></div>'
          + '<div class="msg-body">' + renderMarkdown(ls.text || 'Thinking...') + '</div>'
          + '</div></div></div>';
      }
      return out;
    }

    function renderStatusLineHtml() {
      const bundle = state.bundle;
      const st = (bundle && bundle.status) || { state: 'idle', detail: '' };
      const typingNames = Object.values(typingPeers).map((t) => t.name);
      const hasPendingApprovals = Boolean(bundle && Array.isArray(bundle.approvals) && bundle.approvals.some((a) => a.status === 'pending'));
      const hasActiveTasks = Boolean((st.state !== 'idle' && st.detail) || Object.keys(liveStreams).length > 0 || hasPendingApprovals);
      const statusMsg = typingNames.length
        ? typingNames.join(', ') + (typingNames.length === 1 ? ' is typing...' : ' are typing...')
        : (st.state !== 'idle' && st.detail ? st.detail : (hasPendingApprovals ? 'Pending permission request waiting...' : ''));
      if (!statusMsg && !hasActiveTasks) return '';
      return '<div class="status-line" style="display:flex;align-items:center;justify-content:space-between;gap:8px;">'
        + '<span><span class="pulse-dot"></span> ' + esc(statusMsg || 'AI task running...') + '</span>'
        + (hasActiveTasks
          ? '<button class="stop-stream-btn" id="btnForceStopAll" data-tip="Force-stop all ongoing AI tasks &amp; cancel stuck approvals (/stop)">' + ico('stop', 10) + ' Force Stop</button>'
          : '')
        + '</div>';
    }

    function updateStatusLineOnly() {
      const host = document.getElementById('statusLineHost');
      if (host) {
        host.innerHTML = renderStatusLineHtml();
        const btn = document.getElementById('btnForceStopAll');
        if (btn) {
          btn.addEventListener('click', () => {
            liveStreams = {};
            vscode.postMessage({ type: 'forceStopAll' });
            render();
          });
        }
      }
    }

    function updateLiveStreamOnly() {
      const host = document.getElementById('liveStreamHost');
      if (!host) return;
      const chId = state.activeChannelId || 'general';
      const stream = document.getElementById('stream');
      const nearBottom = !stream || (stream.scrollHeight - stream.scrollTop - stream.clientHeight < 90);
      host.innerHTML = renderLiveStreamsHtml(chId);
      host.querySelectorAll('[data-stop-stream]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'stopAiStream', streamId: btn.getAttribute('data-stop-stream') });
        });
      });
      if (stream && nearBottom) stream.scrollTop = stream.scrollHeight;
    }

    function render() {
      const activeEl = document.activeElement;
      const activeId = activeEl && activeEl.id ? activeEl.id : '';
      const isTextInput = activeEl && (activeEl.tagName === 'TEXTAREA' || activeEl.tagName === 'INPUT');
      const savedSelStart = isTextInput && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
      const savedSelEnd = isTextInput && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;
      const savedInputVal = isTextInput && activeId && activeId !== 'msgInput' ? activeEl.value : null;
      const prevMsgInput = document.getElementById('msgInput');
      if (prevMsgInput) draftText = prevMsgInput.value;
      const prevStream = document.getElementById('stream');
      const prevScrollTop = prevStream ? prevStream.scrollTop : 0;
      const wasNearBottom = !prevStream || (prevStream.scrollHeight - prevStream.scrollTop - prevStream.clientHeight < 90);

      const root = document.getElementById('root');
      const bundle = state.bundle;
      const room = bundle ? bundle.room : null;
      const quotaBadge = getPrimaryQuotaBadge();
      const channels = room ? (room.channels || []) : [];
      const pinnedMsgs = bundle && state.activeChannelId !== 'solo'
        ? (bundle.messages || []).filter((m) => m.pinned && (m.channelId || 'general') === state.activeChannelId)
        : [];

      let html = '';

      // Top Header
      const totalUnread = Number(state.totalUnread || 0);
      const getRoomUnreadTotal = (rk) => {
        const chMap = (state.unreadCounts && state.unreadCounts[rk]) || {};
        return Object.values(chMap).reduce((acc, n) => acc + (Number(n) || 0), 0);
      };
      html += '<div class="topbar">'
        + '<div class="top-left">'
        + (state.rooms.length
          ? '<select id="roomSelect" class="room-select">'
            + state.rooms.map((r) => {
                const ru = getRoomUnreadTotal(r.key);
                return '<option value="' + esc(r.key) + '"' + (r.key === state.activeRoomKey ? ' selected' : '') + '>#' + esc(r.name) + (r.kind === 'remote' ? ' (remote)' : '') + (ru > 0 ? ' (' + ru + ' unread)' : '') + '</option>';
              }).join('')
            + '</select>'
          : '<span style="font-weight:700;">Workspace</span>')
        + (room
          ? '<button class="info-chip ' + (drawer === 'info' ? 'active' : '') + '" data-drawer="info" data-tip="Group Info, Members, Admins &amp; Delete GC">'
            + '<span class="dot ' + (room.connected ? '' : 'off') + '"></span>'
            + '<span>' + (room.onlineUserIds || []).length + '/' + (room.members || []).length + '</span>'
            + '<span>▾</span></button>'
            + (room.kind === 'remote' && room.activeCoHostName
                ? '<span class="info-chip" style="border-color:var(--gc-warn);color:var(--gc-warn);" data-tip="Primary Host is offline — connected live via Co-Host ' + esc(room.activeCoHostName) + '. Messages &amp; file edits will auto-sync back when Host returns.">' + ico('clock', 11) + '<span>Co-Host: ' + esc(room.activeCoHostName) + (room.pendingOutboxCount ? ' (' + room.pendingOutboxCount + ')' : '') + '</span></span>'
                : room.kind === 'remote' && !room.connected
                  ? '<span class="info-chip" style="border-color:var(--gc-warn);color:var(--gc-warn);" data-tip="Primary Host is offline — local chat, AI models &amp; file edits remain active and will auto-sync on reconnect.">' + ico('clock', 11) + '<span>Offline Mode' + (room.pendingOutboxCount ? ' (' + room.pendingOutboxCount + ' queued)' : '') + '</span></span>'
                  : '')
          : '')
        + '</div>'
        + '<div class="icon-row">'
        + '<button class="tbtn ' + (drawer === 'notifications' ? 'active' : '') + '" id="btnNotifications" data-drawer="notifications" data-tip="' + (totalUnread > 0 ? totalUnread + ' unread message(s)' : 'Unread notifications') + '">' + ico('bell', 14, totalUnread > 0 ? 'color:var(--gc-warn)' : '') + (totalUnread > 0 ? '<span class="unread-dot" style="margin-left:2px;">' + totalUnread + '</span>' : '') + '</button>'
        + '<button class="tbtn ' + (snowEnabled ? 'active' : '') + '" id="btnToggleSnow" data-tip="' + (snowEnabled ? 'Disable ambient snow' : 'Enable Antigravity snow') + '">' + ico('snowflake', 14) + '</button>'
        + (room ? '<button class="tbtn ' + (searchOpen ? 'active' : '') + '" id="btnToggleSearch" data-tip="Search messages in this channel (Ctrl+F)">' + ico('search', 14) + '</button>' : '')
        + (room ? '<button class="tbtn ' + (drawer === 'files' ? 'active' : '') + '" data-drawer="files" data-tip="Shared Project Files &amp; Offline Mirror Sync">' + ico('folder', 14) + ' Files' + (state.projectManifest && state.projectManifest.files ? ' (' + state.projectManifest.files.filter((f) => f.type === 'file').length + ')' : '') + '</button>' : '')
        + (room ? '<button class="tbtn" id="btnRecap" data-tip="Show /recap digest of missed messages, files &amp; tasks">' + ico('history', 13) + ' Recap</button>' : '')
        + (room ? '<button class="tbtn ' + (drawer === 'tasks' ? 'active' : '') + '" id="btnTasks" data-drawer="tasks" data-tip="Shared Team Mission Board — assign tasks to teammates or AI &amp; 1-click Run">' + ico('checklist', 14) + ' Tasks' + (bundle && bundle.tasks && bundle.tasks.filter((t) => t.status !== 'done').length ? ' (' + bundle.tasks.filter((t) => t.status !== 'done').length + ')' : '') + '</button>' : '')
        + '<button class="tbtn quota-btn ' + (drawer === 'usage' ? 'active' : '') + '" data-drawer="usage" data-tip="Live Cross-Platform Antigravity Usage">'
        + ringSvg(quotaBadge.pct, quotaBadge.disabled, 16)
        + '<span>' + esc(quotaBadge.text) + '</span></button>'
        + (room ? '<button class="tbtn ' + (drawer === 'invite' ? 'active' : '') + '" data-drawer="invite">Invite</button>' : '')
        + '<button class="tbtn ' + (drawer === 'models' ? 'active' : '') + '" data-drawer="models">AI</button>'
        + '</div></div>';

      // Channel Tabs Bar (WhatsApp Communities style with quick sub-group manage/remove!)
      if (room) {
        const amAdmin = isAmAdmin();
        const baseModelObj = room.baseModelId ? (room.aiModels || []).find((m) => m.id === room.baseModelId) : null;
        const baseMention = baseModelObj ? baseModelObj.mention : '@local-coder';
        const baseAuto = Boolean(room.baseModelAutoReply);
        html += '<div class="chan-bar">'
          + channels.map((c) => {
            const isActive = state.activeChannelId === c.id;
            const isSub = c.kind === 'subgroup';
            const canManage = isSub && (amAdmin || c.createdByUserId === state.myUserId);
            const extUnread = Number((state.unreadCounts && state.unreadCounts[state.activeRoomKey] && state.unreadCounts[state.activeRoomKey][c.id]) || 0);
            const chUnread = Math.max(extUnread, Number(unreadByChannel[c.id] || 0));
            return '<span class="chan-tab-wrap">'
              + '<button class="chan-tab ' + (isActive ? 'active' : '') + '" data-chan="' + esc(c.id) + '" data-tip="' + esc(c.description || '#' + c.name) + '">#' + esc(c.name) + (!isActive && chUnread ? '<span class="unread-dot">' + chUnread + '</span>' : '') + '</button>'
              + (isActive && canManage ? '<button class="chan-mini-act" data-edit-chan="' + esc(c.id) + '" data-tip="Manage sub-group members &amp; settings">' + ico('settings', 12) + '</button>' : '')
              + (isActive && canManage ? '<button class="chan-mini-act del" data-delete-chan="' + esc(c.id) + '" data-delete-chan-name="' + esc(c.name) + '" data-tip="Remove sub-group">' + ico('close', 11) + '</button>' : '')
              + (isActive && isSub && !canManage ? '<button class="chan-mini-act del" data-leave-chan="' + esc(c.id) + '" data-tip="Exit sub-group">' + ico('logout', 12) + '</button>' : '')
              + '</span>';
          }).join('')
          + '<button class="chan-tab solo ' + (state.activeChannelId === 'solo' ? 'active' : '') + '" data-chan="solo">' + ico('lock', 12) + ' Solo AI</button>'
          + '<button class="chan-tab" data-drawer="channel">+ Sub-Group</button>'
          + (state.activeChannelId === 'general' && (room.baseModelId || (room.aiModels || []).some((m) => m.provider === 'local-openai'))
            ? '<button class="base-ai-pill ' + (baseAuto ? '' : 'off') + '" id="btnToggleBaseAuto" data-tip="' + (amAdmin ? 'Click to toggle automatic base AI replies in #general (when ON, messages reply automatically without @mention)' : 'Base AI for #general (Admin controls Auto ON/OFF)') + '">' + ico('zap', 12) + ' Base: ' + esc(baseMention) + ' · Auto: ' + (baseAuto ? 'ON' : 'OFF') + '</button>'
            : '')
          + '</div>';

        // Live Multiplayer Coding Radar Strip (Jump to file:line OR Follow teammate live!)
        const radarPeers = (room.peerActivities || []).filter((a) => a && a.userId !== state.myUserId && a.filePath);
        if (radarPeers.length) {
          html += '<div class="radar-bar">'
            + '<span class="radar-label">' + ico('radar', 12) + ' Live</span>'
            + radarPeers.map((a) => {
                const base = String(a.filePath || '').split(/[\\/]/).pop() || a.filePath;
                const loc = base + (a.line ? ':' + a.line : '');
                const isFollowing = state.followingUserId === a.userId;
                return '<span class="radar-item">'
                  + '<button class="radar-chip" data-jump-peer-file="' + esc(a.filePath) + '" data-jump-peer-line="' + esc(a.line || 1) + '" data-tip="Click to jump to ' + esc(a.userName) + ' at ' + esc(a.filePath) + (a.line ? ':' + a.line : '') + '">'
                  + '<span class="dot"></span>'
                  + '<strong>' + esc(a.userName) + '</strong>'
                  + '<span class="mono muted">' + esc(loc) + '</span>'
                  + '</button>'
                  + '<button class="radar-follow-btn ' + (isFollowing ? 'active' : '') + '" data-follow-peer="' + esc(a.userId) + '" data-follow-name="' + esc(a.userName) + '" data-tip="' + (isFollowing ? 'Stop following ' + esc(a.userName) : 'Follow ' + esc(a.userName) + ' live across files') + '">' + (isFollowing ? 'Following' : 'Follow') + '</button>'
                  + '</span>';
              }).join('')
            + '</div>';
        }

        // Smart 3-Way Merge Conflict Guard Banner
        const activeConflicts = state.syncConflicts || [];
        if (activeConflicts.length) {
          html += '<div class="conflict-banner">'
            + '<div style="display:flex;align-items:center;gap:6px;font-weight:700;color:var(--gc-warn);">' + ico('warning', 13) + ' Sync Conflict Detected (' + activeConflicts.length + ' file' + (activeConflicts.length === 1 ? '' : 's') + ') — local copy kept safe</div>'
            + activeConflicts.map((c) =>
                '<div class="row-between" style="gap:6px;">'
                + '<span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(c.path) + '</span>'
                + '<span style="display:flex;gap:4px;flex-shrink:0;">'
                + '<button class="code-btn" data-conflict-diff="' + esc(c.path) + '">Diff</button>'
                + '<button class="code-btn" data-conflict-resolve="' + esc(c.path) + '" data-choice="ours">Keep Mine</button>'
                + '<button class="code-btn" data-conflict-resolve="' + esc(c.path) + '" data-choice="theirs">Accept Team</button>'
                + '<button class="code-btn" data-conflict-resolve="' + esc(c.path) + '" data-choice="markers">Markers</button>'
                + '</span></div>'
              ).join('')
            + '</div>';
        }

        // Dismissible /recap Digest Card
        if (recapDigest && recapDigest.roomKey === state.activeRoomKey) {
          html += '<div class="recap-card">'
            + '<div class="row-between" style="margin-bottom:6px;">'
            + '<span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">' + ico('history', 13, 'color:var(--gc-link)') + ' Catch-Up Recap</span>'
            + '<span style="display:flex;gap:4px;">'
            + '<button class="code-btn" id="btnRecapAi">AI Summary</button>'
            + '<button class="code-btn" id="btnCloseRecap">Close</button>'
            + '</span></div>'
            + '<div class="msg-body">' + renderMarkdown(recapDigest.markdown) + '</div>'
            + '</div>';
        }
      }

      // In-Chat Search Bar
      if (room && searchOpen) {
        html += '<div class="search-bar">'
          + '<input id="chatSearchInput" value="' + esc(searchQuery) + '" placeholder="Search messages in #' + esc(state.activeChannelId) + '..." />'
          + '<button class="tbtn" id="btnCloseSearch" data-tip="Close search">' + ico('close', 13) + '</button>'
          + '</div>';
      }

      // Active Dropdown Drawer
      html += renderDrawer();

      // Pinned Message Banner (click to jump smoothly to pinned message)
      if (pinnedMsgs.length) {
        const lastPin = pinnedMsgs[pinnedMsgs.length - 1];
        html += '<div class="pins-bar" data-jump-msg="' + esc(lastPin.id) + '" data-tip="Click to jump to pinned message" style="display:flex;align-items:center;gap:6px;">' + ico('pin', 12, 'color:var(--gc-link)') + ' <strong>' + esc(lastPin.senderName) + ':</strong> ' + esc(lastPin.content.slice(0, 100)) + '</div>';
      }

      // Chat Stream
      html += '<div id="stream" class="stream">';
      if (!room) {
        html += '<div class="empty-state">'
          + '<div class="empty-title">Welcome to Workspace</div>'
          + '<div class="muted" style="margin-bottom:14px;">WhatsApp-style multiplayer coding group chats right inside VS Code. Create a room or join a friend&#39;s invite token to start collaborating with synced Antigravity models.</div>'
          + '<div class="row" style="justify-content:center;">'
          + '<button class="btn-primary" data-drawer="create">+ New Group Chat</button>'
          + '<button class="btn-sec" data-drawer="join">Join with Token</button>'
          + '</div></div>';
      } else {
        html += renderMessages(bundle);
      }
      html += '</div>';

      // Floating Jump-to-Latest Button
      if (room && showJumpBtn) {
        html += '<button class="jump-btn" id="btnJumpLatest" data-tip="Scroll to latest message">' + ico('arrowDown', 12) + ' Latest</button>';
      }

      // Floating Curvy Composer with Antigravity-style Model, Effort Tiers & Usage Dropdown
      if (room) {
        const families = groupReadyModelsByFamily();
        const activeModel = getSelectedModelObj();
        const activeDisp = activeModel ? splitModelDisplay(activeModel) : { name: 'Select Model', tier: '' };
        const activeUsage = activeModel ? getModelUsageHint(activeModel) : { text: '', pct: null, warn: false };
        const activeFamilyForEffort = activeModel
          ? families.find((f) => f.variants.some((v) => v.model.id === activeModel.id))
          : null;
        const hasInlineEffort = Boolean(activeFamilyForEffort && activeFamilyForEffort.variants.length > 1);

        let modelPopoverHtml = '';
        if (effortPopOpen && activeFamilyForEffort && activeFamilyForEffort.variants.length > 1) {
          modelPopoverHtml = '<div class="agy-popover-wrap" id="modelPopoverWrap">'
            + '<div class="agy-tier-pop' + (tierPopAnim ? ' pop-open-anim' : '') + '">'
            + '<div class="agy-pop-head"><span>' + esc(activeFamilyForEffort.name) + ' · Effort Level</span></div>'
            + '<div class="agy-pop-list">'
            + activeFamilyForEffort.variants.map((v) => {
                const isSel = activeModel && activeModel.id === v.model.id;
                const sub = tierSubtitle(v.tier);
                return '<button class="agy-pop-row ' + (isSel ? 'selected' : '') + '" data-pick-model-id="' + esc(v.model.id) + '" data-pick-model-mention="' + esc(v.model.mention) + '">'
                  + '<span class="agy-pop-row-left" style="flex-direction:column;align-items:flex-start;gap:1px;">'
                  + '<span class="agy-pop-title">' + esc(v.tier) + '</span>'
                  + '<span class="muted" style="font-size:0.78em;">' + esc(sub || v.model.mention) + '</span>'
                  + '</span>'
                  + '<span class="agy-pop-row-right">'
                  + '<span class="muted" style="font-size:0.78em;">' + esc(v.model.mention) + '</span>'
                  + (isSel ? ico('check', 13, 'color:var(--gc-fg)') : '')
                  + '</span></button>';
              }).join('')
            + '</div></div></div>';
        } else if (modelPopOpen) {
          const agy = state.agyStatus || {};
          const lAi = state.localAiStatus || {};
          const groups = agy.groups || [];
          const activeFamilyObj = openTierFamily ? families.find((f) => f.key === openTierFamily) : null;
          modelPopoverHtml = '<div class="agy-popover-wrap" id="modelPopoverWrap">'
            + '<div class="agy-model-pop' + (modelPopAnim ? ' pop-open-anim' : '') + '">'
            + '<div class="agy-pop-head"><span>Model</span><button class="tbtn" id="btnPopRefreshModels" style="padding:2px 5px;" data-tip="Refresh available models &amp; usage">' + ico('refresh', 12) + '</button></div>'
            + '<div class="agy-pop-list">'
            + (state.activeChannelId !== 'solo' && activeModel
              ? '<button class="agy-pop-row" id="btnClearPickedModel">'
                + '<span class="agy-pop-row-left">' + ico('chat', 13, 'color:var(--gc-muted)') + '<span class="agy-pop-title" style="color:var(--gc-muted);">No Model (Human Chat)</span></span>'
                + '<span class="agy-pop-row-right">' + ico('close', 11) + '</span></button>'
              : '')
            + (families.length
              ? families.map((fam) => {
                  const hasTiers = fam.variants.length > 1;
                  const selVar = activeModel ? fam.variants.find((v) => v.model.id === activeModel.id) : null;
                  const rep = selVar ? selVar.model : fam.primary;
                  const disp = splitModelDisplay(rep);
                  const isSel = Boolean(selVar);
                  const isExpanded = openTierFamily === fam.key;
                  const uh = getModelUsageHint(rep);
                  const attr = hasTiers
                    ? 'data-open-family="' + esc(fam.key) + '"'
                    : 'data-pick-model-id="' + esc(rep.id) + '" data-pick-model-mention="' + esc(rep.mention) + '"';
                  return '<button class="agy-pop-row ' + (isSel || isExpanded ? 'selected' : '') + '" ' + attr + '>'
                    + '<span class="agy-pop-row-left">'
                    + modelIcon(rep, 14)
                    + '<span class="agy-pop-title">' + esc(fam.name) + '</span>'
                    + (disp.tier ? '<span class="agy-pop-tier">' + esc(disp.tier) + '</span>' : '')
                    + (isNewModelBadge(rep) ? '<span class="agy-pop-badge">New</span>' : '')
                    + '</span>'
                    + '<span class="agy-pop-row-right">'
                    + (uh.text ? '<span style="' + (uh.warn ? 'color:var(--gc-warn);font-weight:600;' : '') + '">' + esc(uh.text) + '</span>' : '')
                    + (hasTiers ? ico('chevronRight', 12) : (isSel ? ico('check', 13, 'color:var(--gc-fg)') : ''))
                    + '</span></button>';
                }).join('')
              : '<div class="muted" style="padding:10px 8px;">No ready models detected. Open AI drawer to connect Local GPU or Antigravity.</div>')
            + '</div>'
            + '<div class="agy-pop-sep"></div>'
            + '<button class="agy-pop-row ' + (usageFlyoutOpen ? 'selected' : '') + '" id="btnToggleUsageFlyout">'
            + '<span class="agy-pop-row-left">' + ico('gauge', 14) + '<span>View Usage</span></span>'
            + '<span class="agy-pop-row-right">' + ico('chevronRight', 12) + '</span>'
            + '</button>'
            + '<div class="agy-pop-sep"></div>'
            + '<div class="agy-pop-foot">'
            + '<div><div style="font-weight:600;">' + esc(agy.planLabel || (lAi.running ? 'Local GPU + Cloud' : 'Workspace')) + '</div>'
            + '<div class="muted" style="font-size:0.9em;">' + (agy.authenticated ? 'Synced across App &amp; VS Code' : 'Only ready models shown') + '</div></div>'
            + '<button class="btn-sec" id="btnOpenManageAi" style="padding:3px 9px;font-size:0.9em;">Manage</button>'
            + '</div></div>';

          if (activeFamilyObj && activeFamilyObj.variants.length > 1) {
            modelPopoverHtml += '<div class="agy-tier-pop' + (tierPopAnim ? ' pop-open-anim' : '') + '">'
              + '<div class="agy-pop-head"><span>' + esc(activeFamilyObj.name) + ' · Effort</span></div>'
              + '<div class="agy-pop-list">'
              + activeFamilyObj.variants.map((v) => {
                  const isSel = activeModel && activeModel.id === v.model.id;
                  const sub = tierSubtitle(v.tier);
                  return '<button class="agy-pop-row ' + (isSel ? 'selected' : '') + '" data-pick-model-id="' + esc(v.model.id) + '" data-pick-model-mention="' + esc(v.model.mention) + '">'
                    + '<span class="agy-pop-row-left" style="flex-direction:column;align-items:flex-start;gap:1px;">'
                    + '<span class="agy-pop-title">' + esc(v.tier) + '</span>'
                    + '<span class="muted" style="font-size:0.78em;">' + esc(sub || v.model.mention) + '</span>'
                    + '</span>'
                    + '<span class="agy-pop-row-right">'
                    + '<span class="muted" style="font-size:0.78em;">' + esc(v.model.mention) + '</span>'
                    + (isSel ? ico('check', 13, 'color:var(--gc-fg)') : '')
                    + '</span></button>';
                }).join('')
              + '</div></div>';
          } else if (usageFlyoutOpen) {
            modelPopoverHtml += '<div class="agy-usage-pop' + (usagePopAnim ? ' pop-open-anim' : '') + '">'
              + '<div class="agy-pop-head"><span>Usage</span><button class="tbtn" id="btnPopRefreshUsage" style="padding:2px 5px;" data-tip="Refresh live usage">' + ico('refresh', 12) + '</button></div>'
              + (lAi.running
                ? '<div class="agy-usage-group" style="margin-top:4px;padding-top:4px;border-top:none;">'
                  + '<div class="agy-group-title" style="font-size:0.88em;">Local GPU (RTX)</div>'
                  + '<div class="agy-bucket-row" style="padding:4px 2px;">'
                  + '<div class="agy-bucket-left"><div class="agy-bucket-name" style="font-size:0.84em;">4 concurrent slots</div><div class="agy-bucket-reset" style="font-size:0.76em;">Unlimited local</div></div>'
                  + '<div class="agy-bucket-right" style="font-size:0.82em;"><span style="color:var(--gc-added);">100%</span>' + ringSvg(100, false, 16) + '</div>'
                  + '</div></div>'
                : '')
              + (groups.length
                ? groups.map((g) =>
                    '<div class="agy-usage-group" style="margin-top:8px;padding-top:8px;">'
                    + '<div class="agy-group-title" style="font-size:0.88em;">' + esc(g.name) + '</div>'
                    + (g.buckets || []).map((b) => {
                        const pctTxt = b.remainingPercent !== null ? b.remainingPercent + '% left' : '—';
                        const pctCls = b.disabled ? 'agy-pct-muted' : (b.remainingPercent <= 15 ? 'agy-pct-warn' : '');
                        return '<div class="agy-bucket-row" style="padding:4px 2px;">'
                          + '<div class="agy-bucket-left"><div class="agy-bucket-name" style="font-size:0.84em;">' + esc(b.label) + '</div>'
                          + (b.resetHuman ? '<div class="agy-bucket-reset" style="font-size:0.76em;">' + esc(b.resetHuman) + '</div>' : '')
                          + '</div>'
                          + '<div class="agy-bucket-right" style="font-size:0.82em;"><span class="' + pctCls + '">' + esc(pctTxt) + '</span>' + ringSvg(b.remainingPercent, b.disabled, 16) + '</div>'
                          + '</div>';
                      }).join('')
                    + '</div>'
                  ).join('')
                : '<div class="muted" style="padding:6px 2px;">Sign in to Antigravity in Manage to sync live quota.</div>')
              + '</div>';
          }
          modelPopoverHtml += '</div>';
        }

        html += '<div class="composer-wrap">'
          + '<div id="statusLineHost">' + renderStatusLineHtml() + '</div>'
          + (replyTo
            ? '<div class="reply-banner"><span>Replying to <strong>' + esc(replyTo.senderName) + '</strong>: ' + esc(replyTo.content.slice(0, 60)) + '</span><button class="tbtn" id="clearReply">' + ico('close', 12) + '</button></div>'
            : '')
          + '<div id="acContainer"></div>'
          + modelPopoverHtml
          + '<div id="composerBox" class="composer">'
          + (pendingAttachments.length
            ? '<div class="attach-preview-bar">' + pendingAttachments.map((att) =>
                '<div class="attach-thumb"><img src="data:' + esc(att.mimeType) + ';base64,' + att.dataBase64 + '" alt="' + esc(att.name) + '" />'
                + '<button class="attach-rm" data-rm-att="' + esc(att.id) + '">×</button></div>'
              ).join('') + '</div>'
            : '')
          + '<textarea id="msgInput" rows="1" placeholder="' + (state.activeChannelId === 'solo' ? 'Ask ' + esc(activeDisp.name) + (activeDisp.tier ? ' (' + esc(activeDisp.tier) + ')' : '') + ' privately, or paste screenshot (Ctrl+V)...' : (activeModel ? 'Ask ' + esc(activeDisp.name) + (activeDisp.tier ? ' (' + esc(activeDisp.tier) + ')' : '') + ' in #' + esc(state.activeChannelId) + '...' : 'Message #' + esc(state.activeChannelId) + ', @mention AI, or / for commands...')) + '">' + esc(draftText) + '</textarea>'
          + '<div class="composer-bar">'
          + '<div class="composer-tools">'
          + '<button class="model-picker-btn ' + (modelPopOpen ? 'active' : '') + '" id="btnModelPicker" data-tip="Pick AI model &amp; live usage (Alt+M)">'
          + (activeModel ? modelIcon(activeModel, 13) : ico('sparkle', 13, 'color:var(--gc-muted)'))
          + '<span class="model-picker-name">' + esc(activeDisp.name) + (!hasInlineEffort && activeDisp.tier ? ' <span class="muted">' + esc(activeDisp.tier) + '</span>' : '') + '</span>'
          + (activeUsage.text ? '<span style="font-size:0.88em;' + (activeUsage.warn ? 'color:var(--gc-warn);font-weight:600;' : 'color:var(--gc-muted);') + '">' + esc(activeUsage.text) + '</span>' : '')
          + ico('chevronDown', 12)
          + '</button>'
          + (hasInlineEffort
            ? '<button class="effort-picker-btn ' + (effortPopOpen ? 'active' : '') + '" id="btnEffortPicker" data-tip="Change effort level (' + esc(activeDisp.tier || 'Medium') + ')">'
              + '<span>' + esc(activeDisp.tier || 'Medium') + '</span>'
              + ico('chevronDown', 11)
              + '</button>'
            : '')
          + (activeModel && state.activeChannelId !== 'solo'
            ? '<button class="model-clear-btn" id="btnClearModelInline" data-tip="Clear selected model (switch to human chat)">' + ico('close', 11) + '</button>'
            : '')
          + '<button class="pill-mini" id="btnPickImage" data-tip="Attach image or screenshot (or press Ctrl+V)">' + ico('image', 12) + ' Image</button>'
          + '<button class="pill-mini" id="btnAddSel" data-tip="Insert code: editor selection, file, or blank block">' + ico('code', 12) + ' Code</button>'
          + '<button class="pill-mini" id="btnRunCmd" data-tip="Run a command locally &amp; share live terminal output card (/run)">' + ico('terminal', 12) + ' Run</button>'
          + (state.activeChannelId !== 'solo' ? '<button class="pill-mini" data-drawer="poll" data-tip="Create interactive group poll">' + ico('poll', 12) + ' Poll</button>' : '')
          + (state.activeChannelId !== 'solo' ? '<button class="pill-mini" data-drawer="schedule" data-tip="Schedule AI prompts">' + ico('clock', 12) + ' Schedule</button>' : '')
          + '</div>'
          + '<button id="sendBtn" class="send-btn" data-tip="Send message">'
          + '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><line x1="22" y1="2" x2="11" y2="13"></line><polygon points="22 2 15 22 11 13 2 9 22 2"></polygon></svg>'
          + '</button>'
          + '</div></div></div>';
      }

      if (lightboxSrc) {
        html += '<div class="lightbox" id="lightboxOverlay"><img src="' + lightboxSrc + '" /></div>';
      }

      root.innerHTML = html;
      bindEvents();
      const nextMsgInput = document.getElementById('msgInput');
      if (nextMsgInput && draftText) {
        nextMsgInput.style.height = 'auto';
        nextMsgInput.style.height = Math.min(160, nextMsgInput.scrollHeight) + 'px';
      }
      if (activeId) {
        const restored = document.getElementById(activeId);
        if (restored) {
          if (savedInputVal !== null && 'value' in restored) restored.value = savedInputVal;
          restored.focus();
          if (savedSelStart !== null && typeof restored.setSelectionRange === 'function') {
            try { restored.setSelectionRange(savedSelStart, savedSelEnd !== null ? savedSelEnd : savedSelStart); } catch {}
          }
        }
      }
      const stream = document.getElementById('stream');
      if (stream) stream.scrollTop = wasNearBottom ? stream.scrollHeight : prevScrollTop;
      lastRenderedDrawer = drawer;
    }

    const SLASH_COMMANDS = [
      { mention: '/recap', label: 'Instant catch-up digest of missed messages, files & tasks', provider: 'command' },
      { mention: '/recap ai', label: 'Generate AI-summarized catch-up digest', provider: 'command' },
      { mention: '/run', label: 'Run a project command & post a live shared terminal card (/run npm test)', provider: 'command' },
      { mention: '/checkpoint', label: 'Save a manual rollback checkpoint of current project files', provider: 'command' },
      { mention: '/task', label: 'Add a shared Mission Board task (/task title) or open board', provider: 'command' },
      { mention: '/stop', label: 'Force-stop all ongoing AI tasks & stuck approvals', provider: 'command' },
      { mention: '/diff', label: 'Insert current unstaged Git diff into chat', provider: 'command' },
      { mention: '/git', label: 'Insert current Git branch & status into chat', provider: 'command' },
      { mention: '/files', label: 'Open Shared Project Files drawer', provider: 'command' },
      { mention: '/invite', label: 'Copy Invite / Go Live tunnel', provider: 'command' },
      { mention: '/poll', label: 'Create a WhatsApp-style group poll', provider: 'command' },
      { mention: '/schedule', label: 'Schedule a recurring AI prompt', provider: 'command' },
      { mention: '/notes', label: 'Open Shared AI Project Notes in Group Info', provider: 'command' },
      { mention: '/solo', label: 'Switch to private Solo AI chat', provider: 'command' },
      { mention: '/clear', label: 'Clear private Solo AI history', provider: 'command' },
      { mention: '/help', label: 'Show Workspace quick shortcuts', provider: 'command' },
    ];

    function updateAutocomplete(textarea) {
      const box = document.getElementById('acContainer');
      if (!box || !textarea) return;
      const pos = textarea.selectionStart || 0;
      const before = textarea.value.slice(0, pos);
      const slashMatch = before.match(/^\\/([a-zA-Z]*)$/);
      if (slashMatch) {
        const q = slashMatch[1].toLowerCase();
        acTriggerStart = 0;
        acItems = SLASH_COMMANDS.filter((c) => c.mention.slice(1).startsWith(q));
        if (!acItems.length) { box.innerHTML = ''; return; }
        acIdx = Math.min(acIdx, acItems.length - 1);
        box.innerHTML = '<div class="ac-menu">' + acItems.map((m, i) =>
          '<div class="ac-item ' + (i === acIdx ? 'active' : '') + '" data-ac-pick="' + i + '">'
          + '<span><strong>' + esc(m.mention) + '</strong> · ' + esc(m.label) + '</span>'
          + '<span class="muted">slash</span></div>'
        ).join('') + '</div>';
        box.querySelectorAll('[data-ac-pick]').forEach((el) => {
          el.addEventListener('mousedown', (e) => {
            e.preventDefault();
            applyAutocomplete(textarea, Number(el.getAttribute('data-ac-pick')));
          });
        });
        return;
      }
      const match = before.match(/(?:^|[\\s.,;:!?([{"']|(?<=\\.[a-z0-9]{1,5}))@([a-zA-Z0-9._-]*)$/);
      if (!match) {
        acItems = [];
        box.innerHTML = '';
        return;
      }
      const query = match[1].toLowerCase();
      acTriggerStart = pos - query.length - 1;
      const models = getReadyModelsForDropdown();
      const room = state.bundle && state.bundle.room;
      const onlineIds = new Set((room && room.onlineUserIds) || []);
      const teammates = state.activeChannelId !== 'solo' && room && Array.isArray(room.memberProfiles)
        ? room.memberProfiles
            .filter((p) => p && p.id !== state.myUserId && p.name)
            .map((p) => ({
              mention: '@' + String(p.name).trim().replace(/\\s+/g, ''),
              label: p.name + (onlineIds.has(p.id) ? ' (Online)' : ''),
              provider: 'teammate',
              isTeammate: true,
              online: onlineIds.has(p.id),
            }))
        : [];
      const matchingTeammates = teammates.filter((t) =>
        t.mention.toLowerCase().includes(query) || t.label.toLowerCase().includes(query)
      );
      const matchingModels = models.filter((m) =>
        m.mention.toLowerCase().includes(query) || m.label.toLowerCase().includes(query)
      );
      acItems = [...matchingTeammates.slice(0, 4), ...matchingModels].slice(0, 8);
      if (!acItems.length) {
        box.innerHTML = '';
        return;
      }
      acIdx = Math.max(0, Math.min(acIdx, acItems.length - 1));
      box.innerHTML = '<div class="ac-menu">' + acItems.map((m, i) =>
        '<div class="ac-item ' + (i === acIdx ? 'active' : '') + '" data-ac-pick="' + i + '">'
        + '<span style="display:inline-flex;align-items:center;gap:6px;">'
        + (m.isTeammate ? '<span class="dot ' + (m.online ? '' : 'off') + '"></span>' : modelIcon(m, 13))
        + '<strong>' + esc(m.mention) + '</strong> · ' + esc(m.label) + '</span>'
        + '<span class="muted">' + esc(m.provider) + '</span></div>'
      ).join('') + '</div>';
      box.querySelectorAll('[data-ac-pick]').forEach((el) => {
        el.addEventListener('mousedown', (e) => {
          e.preventDefault();
          applyAutocomplete(textarea, Number(el.getAttribute('data-ac-pick')));
        });
      });
    }

    function applyAutocomplete(textarea, idx) {
      const picked = acItems[idx];
      if (!picked || !textarea) return;
      const isSlash = String(picked.mention || '').startsWith('/');
      const box = document.getElementById('acContainer');
      if (isSlash) {
        acItems = [];
        acIdx = 0;
        if (box) box.innerHTML = '';
        textarea.value = '';
        draftText = '';
        runSlashCommand(picked.mention);
        return;
      }
      const pos = textarea.selectionStart || textarea.value.length;
      const start = acTriggerStart >= 0 ? acTriggerStart : pos;
      const insertText = picked.mention + ' ';
      const next = textarea.value.slice(0, start) + insertText + textarea.value.slice(pos);
      const nextCaret = start + insertText.length;
      textarea.value = next;
      draftText = next;
      textarea.style.height = 'auto';
      textarea.style.height = Math.min(160, textarea.scrollHeight) + 'px';
      acItems = [];
      acIdx = 0;
      if (box) box.innerHTML = '';
      textarea.focus();
      try { textarea.setSelectionRange(nextCaret, nextCaret); } catch {}
    }

    function runSlashCommand(cmd) {
      const trimmed = String(cmd || '').trim();
      const clean = trimmed.toLowerCase();
      if (clean === '/recap' || clean === '/recap ai') {
        vscode.postMessage({ type: 'requestRecap', channelId: state.activeChannelId || 'general', useAi: clean === '/recap ai' });
        return true;
      }
      if (clean === '/checkpoint') {
        vscode.postMessage({ type: 'createManualCheckpoint' });
        return true;
      }
      if (clean === '/run') {
        vscode.postMessage({ type: 'runSharedTerminal', channelId: state.activeChannelId || 'general' });
        return true;
      }
      if (clean.startsWith('/run ')) {
        const cmdStr = trimmed.slice(5).trim();
        if (cmdStr) {
          vscode.postMessage({ type: 'runSharedTerminal', channelId: state.activeChannelId || 'general', command: cmdStr });
          return true;
        }
      }
      if (clean === '/task') { drawer = 'tasks'; render(); return true; }
      if (clean.startsWith('/task ')) {
        const title = trimmed.slice(6).trim();
        if (title) {
          vscode.postMessage({ type: 'createTask', channelId: state.activeChannelId || 'general', title, assignee: '' });
          drawer = 'tasks';
          render();
          showToast('Added task to Mission Board!');
          return true;
        }
      }
      if (clean === '/stop') { liveStreams = {}; vscode.postMessage({ type: 'forceStopAll' }); render(); return true; }
      if (clean === '/diff') { vscode.postMessage({ type: 'insertGitSnippet', mode: 'diff' }); return true; }
      if (clean === '/git') { vscode.postMessage({ type: 'insertGitSnippet', mode: 'status' }); return true; }
      if (clean === '/files') { drawer = 'files'; vscode.postMessage({ type: 'refreshFiles' }); render(); return true; }
      if (clean === '/invite') { drawer = 'invite'; render(); return true; }
      if (clean === '/poll') { drawer = 'poll'; render(); return true; }
      if (clean === '/schedule') { drawer = 'schedule'; render(); return true; }
      if (clean === '/notes') { drawer = 'info'; render(); return true; }
      if (clean === '/solo') { state.activeChannelId = 'solo'; vscode.postMessage({ type: 'selectChannel', channelId: 'solo' }); render(); return true; }
      if (clean === '/clear') {
        if (state.activeChannelId === 'solo') vscode.postMessage({ type: 'clearSoloChat' });
        else showToast('Use /clear inside Solo AI to clear private history.');
        return true;
      }
      if (clean === '/help') {
        showToast('Commands: /diff /git /files /invite /poll /schedule /notes /solo /clear · Alt+M models · Ctrl+F search');
        return true;
      }
      return false;
    }

    function doSend() {
      const input = document.getElementById('msgInput');
      const text = input ? input.value.trim() : draftText.trim();
      if (!text && !pendingAttachments.length) return;
      if (text.startsWith('/') && !pendingAttachments.length && runSlashCommand(text)) {
        draftText = '';
        if (input) { input.value = ''; input.style.height = 'auto'; }
        return;
      }
      const atts = pendingAttachments.slice();
      draftText = '';
      pendingAttachments = [];
      const rId = replyTo ? replyTo.id : null;
      replyTo = null;
      modelPopOpen = false;
      effortPopOpen = false;
      usageFlyoutOpen = false;
      openTierFamily = '';
      const selModel = getSelectedModelObj();
      const targetChannelId = state.activeChannelId || 'general';
      if (input) { input.value = ''; input.style.height = 'auto'; }
      // 0ms Optimistic local echo so sent text appears immediately with zero perceived lag!
      const clientMsgId = 'opt_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
      optimisticMessages.push({
        id: clientMsgId,
        _optimistic: true,
        _sentAtMs: Date.now(),
        roomKey: state.activeRoomKey,
        channelId: targetChannelId,
        senderType: 'human',
        senderId: state.myUserId,
        senderName: (state.localUser && state.localUser.name) || 'You',
        content: text,
        attachments: atts,
        replyToId: rId,
        createdAt: new Date().toISOString(),
        reactions: {},
      });
      vscode.postMessage({
        type: 'sendMessage',
        clientMsgId,
        channelId: targetChannelId,
        content: text,
        attachments: atts,
        replyToId: rId,
        preferredModelId: selModel ? selModel.id : undefined,
      });
      render();
      const streamEl = document.getElementById('stream');
      if (streamEl) streamEl.scrollTop = streamEl.scrollHeight;
      const nextInp = document.getElementById('msgInput');
      if (nextInp) nextInp.focus();
    }

    function bindEvents() {
      const roomSelect = document.getElementById('roomSelect');
      if (roomSelect) {
        roomSelect.addEventListener('change', () => {
          drawer = null;
          vscode.postMessage({ type: 'selectRoom', roomKey: roomSelect.value });
        });
      }

      document.querySelectorAll('[data-drawer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const target = btn.getAttribute('data-drawer');
          drawer = drawer === target ? null : target;
          if (drawer === 'models') vscode.postMessage({ type: 'refreshModels' });
          if (drawer === 'usage') vscode.postMessage({ type: 'refreshQuota' });
          if (drawer === 'files') vscode.postMessage({ type: 'refreshFiles' });
          render();
        });
      });

      document.querySelectorAll('[data-close-drawer]').forEach((btn) => {
        btn.addEventListener('click', () => { drawer = null; render(); });
      });

      const btnMarkAllRead = document.getElementById('btnMarkAllRead');
      if (btnMarkAllRead) {
        btnMarkAllRead.addEventListener('click', () => {
          unreadByChannel = {};
          vscode.postMessage({ type: 'markAllRead' });
          drawer = null;
          render();
        });
      }

      document.querySelectorAll('[data-jump-unread-room]').forEach((el) => {
        el.addEventListener('click', () => {
          const rk = el.getAttribute('data-jump-unread-room') || '';
          const ch = el.getAttribute('data-jump-unread-ch') || 'general';
          if (!rk) return;
          drawer = null;
          state.activeChannelId = ch;
          delete unreadByChannel[ch];
          vscode.postMessage({ type: 'selectRoom', roomKey: rk, channelId: ch });
          render();
        });
      });

      document.querySelectorAll('[data-chan]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const ch = btn.getAttribute('data-chan');
          state.activeChannelId = ch;
          delete unreadByChannel[ch];
          drawer = null;
          vscode.postMessage({ type: 'selectChannel', channelId: ch });
          render();
          const inp = document.getElementById('msgInput');
          if (inp) inp.focus();
        });
      });

      const btnToggleSnow = document.getElementById('btnToggleSnow');
      if (btnToggleSnow) {
        btnToggleSnow.addEventListener('click', () => {
          snowEnabled = !snowEnabled;
          persistUiState();
          if (window.__gcUpdateSnow) window.__gcUpdateSnow(snowEnabled);
          render();
        });
      }

      const btnModelPicker = document.getElementById('btnModelPicker');
      if (btnModelPicker) {
        btnModelPicker.addEventListener('click', (e) => {
          e.stopPropagation();
          effortPopOpen = false;
          modelPopOpen = !modelPopOpen;
          if (modelPopOpen) {
            modelPopAnim = true;
            usagePopAnim = false;
            tierPopAnim = false;
            openTierFamily = '';
            const now = Date.now();
            if (now - lastModelFetchMs > 20000) {
              lastModelFetchMs = now;
              vscode.postMessage({ type: 'refreshModels' });
              vscode.postMessage({ type: 'refreshQuota', silent: true });
            }
          } else {
            usageFlyoutOpen = false;
            openTierFamily = '';
            modelPopAnim = false;
            usagePopAnim = false;
            tierPopAnim = false;
          }
          render();
          modelPopAnim = false;
          usagePopAnim = false;
          tierPopAnim = false;
        });
      }

      const btnEffortPicker = document.getElementById('btnEffortPicker');
      if (btnEffortPicker) {
        btnEffortPicker.addEventListener('click', (e) => {
          e.stopPropagation();
          modelPopOpen = false;
          usageFlyoutOpen = false;
          openTierFamily = '';
          effortPopOpen = !effortPopOpen;
          tierPopAnim = effortPopOpen;
          render();
          tierPopAnim = false;
        });
      }

      const modelPopoverWrap = document.getElementById('modelPopoverWrap');
      if (modelPopoverWrap) {
        modelPopoverWrap.addEventListener('click', (e) => e.stopPropagation());
      }

      const clearSelectedModel = () => {
        if (state.activeRoomKey) {
          selectedModelIdByRoom[state.activeRoomKey] = '';
          persistUiState();
        }
        modelPopOpen = false;
        effortPopOpen = false;
        usageFlyoutOpen = false;
        openTierFamily = '';
        if (state.activeChannelId !== 'solo') {
          const inp = document.getElementById('msgInput');
          const cur = inp ? inp.value : draftText;
          draftText = cur.replace(/^@[a-zA-Z0-9._-]+\\s*/, '');
          if (inp) inp.value = draftText;
        }
        render();
      };
      const btnClearPickedModel = document.getElementById('btnClearPickedModel');
      if (btnClearPickedModel) btnClearPickedModel.addEventListener('click', (e) => { e.stopPropagation(); clearSelectedModel(); });
      const btnClearModelInline = document.getElementById('btnClearModelInline');
      if (btnClearModelInline) btnClearModelInline.addEventListener('click', (e) => { e.stopPropagation(); clearSelectedModel(); });

      document.querySelectorAll('[data-open-family]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const fKey = btn.getAttribute('data-open-family') || '';
          openTierFamily = openTierFamily === fKey ? '' : fKey;
          usageFlyoutOpen = false;
          tierPopAnim = Boolean(openTierFamily);
          render();
          tierPopAnim = false;
        });
      });

      document.querySelectorAll('[data-pick-model-id]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          const mid = btn.getAttribute('data-pick-model-id') || '';
          const mention = btn.getAttribute('data-pick-model-mention') || '';
          if (state.activeRoomKey && mid) {
            if (state.activeChannelId === 'solo') {
              soloModelIdByRoom[state.activeRoomKey] = mid;
            } else {
              selectedModelIdByRoom[state.activeRoomKey] = mid;
            }
            persistUiState();
          }
          modelPopOpen = false;
          effortPopOpen = false;
          usageFlyoutOpen = false;
          openTierFamily = '';
          // Automatically insert/replace the leading @mention in the chatbox to save time!
          if (mention) {
            const inp = document.getElementById('msgInput');
            const cur = inp ? inp.value : draftText;
            draftText = mention + ' ' + cur.replace(/^@[a-zA-Z0-9._-]+\\s*/, '');
            if (inp) inp.value = draftText;
          }
          render();
          const inp2 = document.getElementById('msgInput');
          if (inp2) {
            inp2.focus();
            try { inp2.setSelectionRange(inp2.value.length, inp2.value.length); } catch {}
          }
        });
      });

      document.querySelectorAll('[data-jump-msg]').forEach((el) => {
        el.addEventListener('click', () => {
          const targetId = el.getAttribute('data-jump-msg');
          if (!targetId) return;
          const row = document.querySelector('[data-msg-id="' + targetId.replace(/"/g, '\\"') + '"]');
          if (!row) {
            showToast('Original message is outside the current view.');
            return;
          }
          row.scrollIntoView({ behavior: 'smooth', block: 'center' });
          row.classList.remove('msg-jump-highlight');
          void row.offsetWidth;
          row.classList.add('msg-jump-highlight');
          setTimeout(() => row.classList.remove('msg-jump-highlight'), 1300);
        });
      });

      const btnToggleUsageFlyout = document.getElementById('btnToggleUsageFlyout');
      if (btnToggleUsageFlyout) {
        btnToggleUsageFlyout.addEventListener('click', (e) => {
          e.stopPropagation();
          usageFlyoutOpen = !usageFlyoutOpen;
          if (usageFlyoutOpen) openTierFamily = '';
          usagePopAnim = usageFlyoutOpen;
          if (usageFlyoutOpen && Date.now() - lastModelFetchMs > 15000) {
            lastModelFetchMs = Date.now();
            vscode.postMessage({ type: 'refreshQuota', silent: true });
          }
          render();
          usagePopAnim = false;
        });
      }
      const btnPopRefreshModels = document.getElementById('btnPopRefreshModels');
      if (btnPopRefreshModels) {
        btnPopRefreshModels.addEventListener('click', () => {
          vscode.postMessage({ type: 'refreshModels' });
          vscode.postMessage({ type: 'refreshQuota' });
          showToast('Refreshing models & usage...');
        });
      }
      const btnPopRefreshUsage = document.getElementById('btnPopRefreshUsage');
      if (btnPopRefreshUsage) {
        btnPopRefreshUsage.addEventListener('click', () => {
          vscode.postMessage({ type: 'refreshQuota' });
          showToast('Refreshing usage...');
        });
      }
      const btnOpenManageAi = document.getElementById('btnOpenManageAi');
      if (btnOpenManageAi) {
        btnOpenManageAi.addEventListener('click', () => {
          modelPopOpen = false;
          usageFlyoutOpen = false;
          drawer = 'models';
          vscode.postMessage({ type: 'refreshModels' });
          render();
        });
      }

      const btnToggleSearch = document.getElementById('btnToggleSearch');
      if (btnToggleSearch) {
        btnToggleSearch.addEventListener('click', () => {
          searchOpen = !searchOpen;
          if (!searchOpen) searchQuery = '';
          render();
          if (searchOpen) {
            const inp = document.getElementById('chatSearchInput');
            if (inp) inp.focus();
          }
        });
      }
      const btnCloseSearch = document.getElementById('btnCloseSearch');
      if (btnCloseSearch) {
        btnCloseSearch.addEventListener('click', () => { searchOpen = false; searchQuery = ''; render(); });
      }
      const chatSearchInput = document.getElementById('chatSearchInput');
      if (chatSearchInput) {
        chatSearchInput.addEventListener('input', () => {
          searchQuery = chatSearchInput.value;
          render();
          const re = document.getElementById('chatSearchInput');
          if (re) { re.focus(); re.setSelectionRange(searchQuery.length, searchQuery.length); }
        });
      }

      const btnClearSolo = document.getElementById('btnClearSolo');
      if (btnClearSolo) btnClearSolo.addEventListener('click', () => vscode.postMessage({ type: 'clearSoloChat' }));

      const doCreateFolder = document.getElementById('doCreateFolder');
      if (doCreateFolder) doCreateFolder.addEventListener('click', () => vscode.postMessage({ type: 'createProjectFolder' }));

      document.querySelectorAll('[data-del-file]').forEach((btn) => {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          vscode.postMessage({
            type: 'deleteProjectFile',
            path: btn.getAttribute('data-del-file'),
            peerUserId: btn.getAttribute('data-del-peer') || '',
          });
        });
      });

      document.querySelectorAll('img[data-avatar-fb]').forEach((img) => {
        img.addEventListener('error', () => {
          const parent = img.parentElement;
          if (parent) parent.textContent = img.getAttribute('data-avatar-fb') || '?';
        }, { once: true });
      });

      const btnSyncGoogleAvatar = document.getElementById('btnSyncGoogleAvatar');
      if (btnSyncGoogleAvatar) {
        btnSyncGoogleAvatar.addEventListener('click', () => vscode.postMessage({ type: 'syncGoogleAvatar' }));
      }
      const btnClearAvatar = document.getElementById('btnClearAvatar');
      if (btnClearAvatar) {
        btnClearAvatar.addEventListener('click', () => vscode.postMessage({ type: 'clearAvatar' }));
      }
      const btnUploadAvatar = document.getElementById('btnUploadAvatar');
      const avatarFileInput = document.getElementById('avatarFileInput');
      if (btnUploadAvatar && avatarFileInput) {
        btnUploadAvatar.addEventListener('click', () => avatarFileInput.click());
        avatarFileInput.addEventListener('change', () => {
          const file = avatarFileInput.files && avatarFileInput.files[0];
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            const img = new Image();
            img.onload = () => {
              const c = document.createElement('canvas');
              const sz = 96;
              c.width = sz;
              c.height = sz;
              const cx = c.getContext('2d');
              if (!cx) return;
              const minSide = Math.min(img.width, img.height);
              const sx = (img.width - minSide) / 2;
              const sy = (img.height - minSide) / 2;
              cx.drawImage(img, sx, sy, minSide, minSide, 0, 0, sz, sz);
              const dataUrl = c.toDataURL('image/jpeg', 0.84);
              vscode.postMessage({ type: 'setAvatarDataUrl', dataUrl });
            };
            img.src = String(reader.result || '');
          };
          reader.readAsDataURL(file);
        });
      }

      const doSaveRoomNotes = document.getElementById('doSaveRoomNotes');
      if (doSaveRoomNotes) {
        doSaveRoomNotes.addEventListener('click', () => {
          const val = ((document.getElementById('roomNotesInput') || {}).value || '');
          vscode.postMessage({ type: 'updateRoomSettings', notes: val });
        });
      }

      document.querySelectorAll('[data-edit-msg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const cur = decodeURIComponent(escape(atob(btn.getAttribute('data-edit-cur') || '')));
          vscode.postMessage({ type: 'editMessage', messageId: btn.getAttribute('data-edit-msg'), currentContent: cur });
        });
      });

      document.querySelectorAll('[data-del-msg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'deleteMessage', messageId: btn.getAttribute('data-del-msg') });
        });
      });

      document.querySelectorAll('[data-stop-stream]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'stopAiStream', streamId: btn.getAttribute('data-stop-stream') });
        });
      });

      const btnForceStopAll = document.getElementById('btnForceStopAll');
      if (btnForceStopAll) {
        btnForceStopAll.addEventListener('click', () => {
          liveStreams = {};
          vscode.postMessage({ type: 'forceStopAll' });
          render();
        });
      }

      document.querySelectorAll('[data-cancel-appr]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'cancelApproval', approvalId: btn.getAttribute('data-cancel-appr') });
        });
      });

      document.querySelectorAll('[data-retry-prompt]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-retry-prompt') || '')));
          if (txt) {
            vscode.postMessage({ type: 'retryPrompt', channelId: state.activeChannelId || 'general', content: txt });
          }
        });
      });

      document.querySelectorAll('[data-open-uri]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({ type: 'openFileUri', uri: btn.getAttribute('data-open-uri') });
        });
      });

      document.querySelectorAll('[data-open-ext]').forEach((a) => {
        a.addEventListener('click', (e) => {
          e.preventDefault();
          vscode.postMessage({ type: 'openExternalUrl', url: a.getAttribute('data-open-ext') });
        });
      });

      document.querySelectorAll('[data-save-code]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-save-code') || '')));
          vscode.postMessage({ type: 'saveCodeBlockToFile', text: txt, lang: btn.getAttribute('data-save-lang') || '' });
        });
      });

      const streamEl = document.getElementById('stream');
      if (streamEl) {
        streamEl.addEventListener('scroll', () => {
          const dist = streamEl.scrollHeight - streamEl.scrollTop - streamEl.clientHeight;
          const want = dist > 140;
          if (want !== showJumpBtn) {
            showJumpBtn = want;
            const existing = document.getElementById('btnJumpLatest');
            if (want && !existing) {
              const b = document.createElement('button');
              b.id = 'btnJumpLatest';
              b.className = 'jump-btn';
              b.textContent = '↓ Latest';
              b.addEventListener('click', () => { streamEl.scrollTop = streamEl.scrollHeight; showJumpBtn = false; b.remove(); });
              const rootEl = document.getElementById('root');
              if (rootEl) rootEl.appendChild(b);
            } else if (!want && existing) {
              existing.remove();
            }
          }
        });
      }
      const btnJumpLatest = document.getElementById('btnJumpLatest');
      if (btnJumpLatest && streamEl) {
        btnJumpLatest.addEventListener('click', () => {
          streamEl.scrollTop = streamEl.scrollHeight;
          showJumpBtn = false;
          btnJumpLatest.remove();
        });
      }

      const doCreateRoom = document.getElementById('doCreateRoom');
      if (doCreateRoom) {
        doCreateRoom.addEventListener('click', () => {
          const name = (document.getElementById('newRoomName') || {}).value || '';
          const bindCurrent = Boolean((document.getElementById('bindCurrentChk') || {}).checked);
          if (!name.trim()) return showToast('Enter a Group Chat name.');
          drawer = null;
          vscode.postMessage({ type: 'createRoom', name: name.trim(), bindCurrent });
        });
      }

      const doJoinRoom = document.getElementById('doJoinRoom');
      if (doJoinRoom) {
        doJoinRoom.addEventListener('click', () => {
          const token = ((document.getElementById('joinTokenInput') || {}).value || '').trim();
          const displayName = ((document.getElementById('joinNameInput') || {}).value || '').trim();
          if (!token) return showToast('Paste a wsvs1:... invite token.');
          drawer = null;
          vscode.postMessage({ type: 'joinRoom', token, displayName });
        });
      }

      const doCreateChannel = document.getElementById('doCreateChannel');
      if (doCreateChannel) {
        doCreateChannel.addEventListener('click', () => {
          const name = ((document.getElementById('newChanName') || {}).value || '').trim();
          const description = ((document.getElementById('newChanDesc') || {}).value || '').trim();
          const memberIds = Array.from(document.querySelectorAll('.chan-member-chk:checked')).map((el) => el.value);
          if (!name) return showToast('Enter a sub-group name.');
          drawer = null;
          vscode.postMessage({ type: 'createChannel', name, description, memberIds });
        });
      }

      document.querySelectorAll('[data-edit-chan]').forEach((btn) => {
        btn.addEventListener('click', () => {
          editingChannelId = btn.getAttribute('data-edit-chan') || '';
          drawer = 'editChannel';
          render();
        });
      });

      const doSaveChannel = document.getElementById('doSaveChannel');
      if (doSaveChannel) {
        doSaveChannel.addEventListener('click', () => {
          const name = ((document.getElementById('editChanName') || {}).value || '').trim();
          const description = ((document.getElementById('editChanDesc') || {}).value || '').trim();
          const memberIds = Array.from(document.querySelectorAll('.edit-chan-member-chk:checked')).map((el) => el.value);
          if (!name) return showToast('Sub-group name cannot be empty.');
          if (!memberIds.length) return showToast('Select at least 1 member.');
          drawer = null;
          vscode.postMessage({ type: 'updateChannel', channelId: editingChannelId, name, description, memberIds });
        });
      }

      document.querySelectorAll('[data-delete-chan]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const channelId = btn.getAttribute('data-delete-chan');
          const channelName = btn.getAttribute('data-delete-chan-name') || 'sub-group';
          drawer = null;
          vscode.postMessage({ type: 'deleteChannel', channelId, channelName });
        });
      });

      document.querySelectorAll('[data-leave-chan]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const channelId = btn.getAttribute('data-leave-chan');
          drawer = null;
          vscode.postMessage({ type: 'leaveChannel', channelId });
        });
      });

      const doCopyInvite = document.getElementById('doCopyInvite');
      if (doCopyInvite) doCopyInvite.addEventListener('click', () => vscode.postMessage({ type: 'copyInvite' }));

      const doToggleTunnel = document.getElementById('doToggleTunnel');
      if (doToggleTunnel) {
        doToggleTunnel.addEventListener('click', () => {
          const sel = document.getElementById('tunnelProvSelect');
          vscode.postMessage({ type: 'toggleTunnel', provider: sel ? sel.value : 'auto' });
        });
      }

      const tunnelProvSelect = document.getElementById('tunnelProvSelect');
      if (tunnelProvSelect) {
        tunnelProvSelect.addEventListener('change', () => {
          if (state.tunnel.status === 'running') {
            vscode.postMessage({ type: 'setTunnelProvider', provider: tunnelProvSelect.value });
          }
        });
      }

      const doRotateInvite = document.getElementById('doRotateInvite');
      if (doRotateInvite) doRotateInvite.addEventListener('click', () => vscode.postMessage({ type: 'rotateInvite' }));

      const doBindFolder = document.getElementById('doBindFolder');
      if (doBindFolder) doBindFolder.addEventListener('click', () => vscode.postMessage({ type: 'changeMirrorFolder' }));

      const doChangeMirrorFolder = document.getElementById('doChangeMirrorFolder');
      if (doChangeMirrorFolder) doChangeMirrorFolder.addEventListener('click', () => vscode.postMessage({ type: 'changeMirrorFolder' }));

      const doCreateFile = document.getElementById('doCreateFile');
      if (doCreateFile) doCreateFile.addEventListener('click', () => vscode.postMessage({ type: 'createProjectFile' }));

      const doSyncPull = document.getElementById('doSyncPull');
      if (doSyncPull) doSyncPull.addEventListener('click', () => vscode.postMessage({ type: 'syncPullNow' }));

      const doSyncPush = document.getElementById('doSyncPush');
      if (doSyncPush) doSyncPush.addEventListener('click', () => vscode.postMessage({ type: 'syncPushNow' }));

      const doGitSync = document.getElementById('doGitSync');
      if (doGitSync) doGitSync.addEventListener('click', () => vscode.postMessage({ type: 'gitSyncNow' }));

      const doRefreshFiles = document.getElementById('doRefreshFiles');
      if (doRefreshFiles) {
        doRefreshFiles.addEventListener('click', () => {
          if (selectedFilePeerId) {
            vscode.postMessage({ type: 'browsePeerFiles', peerUserId: selectedFilePeerId });
          } else {
            vscode.postMessage({ type: 'refreshFiles' });
          }
        });
      }

      const doUploadFiles = document.getElementById('doUploadFiles');
      if (doUploadFiles) {
        doUploadFiles.addEventListener('click', () => {
          vscode.postMessage({ type: 'uploadProjectFiles', peerUserId: selectedFilePeerId || '' });
        });
      }

      const doUploadFolder = document.getElementById('doUploadFolder');
      if (doUploadFolder) {
        doUploadFolder.addEventListener('click', () => {
          vscode.postMessage({ type: 'uploadProjectFolder', peerUserId: selectedFilePeerId || '' });
        });
      }

      document.querySelectorAll('[data-file-peer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const peerId = btn.getAttribute('data-file-peer') || '';
          selectedFilePeerId = peerId;
          if (peerId) {
            vscode.postMessage({ type: 'browsePeerFiles', peerUserId: peerId });
          } else {
            vscode.postMessage({ type: 'refreshFiles' });
          }
          render();
        });
      });

      document.querySelectorAll('[data-open-peer-file]').forEach((row) => {
        row.addEventListener('click', () => {
          vscode.postMessage({
            type: 'openPeerFile',
            peerUserId: row.getAttribute('data-peer-id'),
            peerName: row.getAttribute('data-peer-name'),
            path: row.getAttribute('data-open-peer-file'),
          });
        });
      });

      const doPickMyShareFolder = document.getElementById('doPickMyShareFolder');
      if (doPickMyShareFolder) {
        doPickMyShareFolder.addEventListener('click', () => {
          vscode.postMessage({ type: 'shareMyFolder', pickNew: true });
        });
      }

      const chkAllowTeamPeerFs = document.getElementById('chkAllowTeamPeerFs');
      if (chkAllowTeamPeerFs) {
        chkAllowTeamPeerFs.addEventListener('change', () => {
          vscode.postMessage({ type: 'shareMyFolder', writable: Boolean(chkAllowTeamPeerFs.checked) });
        });
      }

      const btnToggleBaseAuto = document.getElementById('btnToggleBaseAuto');
      if (btnToggleBaseAuto) {
        btnToggleBaseAuto.addEventListener('click', () => {
          if (!isAmAdmin()) return showToast('Only Group Admins can toggle Auto Base AI replies.');
          const r = state.bundle && state.bundle.room;
          vscode.postMessage({ type: 'updateRoomSettings', baseModelAutoReply: !(r && r.baseModelAutoReply) });
        });
      }

      const fileFilterInput = document.getElementById('fileFilterInput');
      if (fileFilterInput) {
        fileFilterInput.addEventListener('input', () => {
          fileFilterText = fileFilterInput.value;
          render();
          const re = document.getElementById('fileFilterInput');
          if (re) { re.focus(); re.setSelectionRange(fileFilterText.length, fileFilterText.length); }
        });
      }

      document.querySelectorAll('[data-open-file]').forEach((row) => {
        row.addEventListener('click', () => {
          vscode.postMessage({ type: 'openProjectFile', path: row.getAttribute('data-open-file') });
        });
      });

      const doStartLocalAi = document.getElementById('doStartLocalAi');
      if (doStartLocalAi) doStartLocalAi.addEventListener('click', () => vscode.postMessage({ type: 'startLocalAi' }));

      document.querySelectorAll('[data-load-gguf]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const mp = btn.getAttribute('data-load-gguf') || '';
          if (mp) vscode.postMessage({ type: 'startLocalAi', modelPath: mp });
        });
      });

      const chkLocalFullPerms = document.getElementById('chkLocalFullPerms');
      if (chkLocalFullPerms) {
        chkLocalFullPerms.addEventListener('change', () => {
          vscode.postMessage({ type: 'toggleLocalAiFullPerms', enabled: Boolean(chkLocalFullPerms.checked) });
        });
      }

      const doRefreshQuota = document.getElementById('doRefreshQuota');
      if (doRefreshQuota) doRefreshQuota.addEventListener('click', () => vscode.postMessage({ type: 'refreshQuota' }));

      const doResetTokens = document.getElementById('doResetTokens');
      if (doResetTokens) doResetTokens.addEventListener('click', () => vscode.postMessage({ type: 'resetTokenUsage' }));

      const doSetupAgy = document.getElementById('doSetupAgy');
      if (doSetupAgy) doSetupAgy.addEventListener('click', () => vscode.postMessage({ type: 'installOrLoginAgy' }));

      document.querySelectorAll('[data-setup-agy]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'installOrLoginAgy' }));
      });

      const doViewUsageFromModels = document.getElementById('doViewUsageFromModels');
      if (doViewUsageFromModels) {
        doViewUsageFromModels.addEventListener('click', () => {
          drawer = 'usage';
          vscode.postMessage({ type: 'refreshQuota' });
          render();
        });
      }

      const doOpenModelsFromUsage = document.getElementById('doOpenModelsFromUsage');
      if (doOpenModelsFromUsage) {
        doOpenModelsFromUsage.addEventListener('click', () => {
          drawer = 'models';
          vscode.postMessage({ type: 'refreshModels' });
          render();
        });
      }

      const doGeminiKey = document.getElementById('doGeminiKey');
      if (doGeminiKey) doGeminiKey.addEventListener('click', () => vscode.postMessage({ type: 'promptApiKey', provider: 'gemini' }));

      const doGithubAuth = document.getElementById('doGithubAuth');
      if (doGithubAuth) doGithubAuth.addEventListener('click', () => vscode.postMessage({ type: 'githubSignIn' }));

      const doGoogleAuth = document.getElementById('doGoogleAuth');
      if (doGoogleAuth) doGoogleAuth.addEventListener('click', () => vscode.postMessage({ type: 'googleSignIn' }));

      const doSaveProfile = document.getElementById('doSaveProfile');
      if (doSaveProfile) {
        doSaveProfile.addEventListener('click', () => {
          const val = ((document.getElementById('profileNameInput') || {}).value || '').trim();
          if (val) vscode.postMessage({ type: 'updateProfileName', name: val });
        });
      }

      document.querySelectorAll('[data-add-ai]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const modelId = btn.getAttribute('data-add-ai');
          if (busyAddModels.has(modelId)) return;
          busyAddModels.add(modelId);
          btn.disabled = true;
          btn.textContent = 'Adding...';
          const catchUp = Boolean((document.getElementById('catchUpChk') || {}).checked);
          vscode.postMessage({ type: 'addAi', modelId, catchUp });
        });
      });

      document.querySelectorAll('[data-remove-ai]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'removeAi', modelId: btn.getAttribute('data-remove-ai') }));
      });

      document.querySelectorAll('[data-key-provider]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'promptApiKey', provider: btn.getAttribute('data-key-provider') }));
      });

      // WhatsApp Admin Controls
      document.querySelectorAll('[data-set-admin]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'setAdmin',
            userId: btn.getAttribute('data-set-admin'),
            makeAdmin: btn.getAttribute('data-make-admin') === '1',
          });
        });
      });

      document.querySelectorAll('[data-kick]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'kickMember', userId: btn.getAttribute('data-kick') }));
      });

      document.querySelectorAll('[data-rename-user]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'directRenameMember',
            userId: btn.getAttribute('data-rename-user'),
            currentName: btn.getAttribute('data-rename-cur'),
          });
        });
      });

      const doReqNameChange = document.getElementById('doReqNameChange');
      if (doReqNameChange) {
        doReqNameChange.addEventListener('click', () => {
          const val = ((document.getElementById('reqNameInput') || {}).value || '').trim();
          if (!val) return showToast('Enter a requested display name.');
          vscode.postMessage({ type: 'requestNameChange', requestedName: val });
        });
      }

      document.querySelectorAll('[data-decide-name]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'decideNameChange',
            requestId: btn.getAttribute('data-decide-name'),
            decision: btn.getAttribute('data-name-dec'),
          });
        });
      });

      const doDeleteRoom = document.getElementById('doDeleteRoom');
      if (doDeleteRoom) doDeleteRoom.addEventListener('click', () => vscode.postMessage({ type: 'deleteRoom' }));

      const doLeaveRoom = document.getElementById('doLeaveRoom');
      if (doLeaveRoom) doLeaveRoom.addEventListener('click', () => vscode.postMessage({ type: 'leaveRoom' }));

      // Polls
      const doSendPoll = document.getElementById('doSendPoll');
      if (doSendPoll) {
        doSendPoll.addEventListener('click', () => {
          const question = ((document.getElementById('pollQuestion') || {}).value || '').trim();
          const options = Array.from(document.querySelectorAll('.poll-opt-in')).map((el) => el.value.trim()).filter(Boolean);
          const allowMultiple = Boolean((document.getElementById('pollMultiChk') || {}).checked);
          if (!question) return showToast('Enter a poll question.');
          if (options.length < 2) return showToast('Add at least 2 poll options.');
          drawer = null;
          vscode.postMessage({
            type: 'createPoll',
            channelId: state.activeChannelId || 'general',
            question,
            options,
            allowMultiple,
          });
          render();
        });
      }

      document.querySelectorAll('[data-vote-msg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'votePoll',
            messageId: btn.getAttribute('data-vote-msg'),
            optionId: btn.getAttribute('data-vote-opt'),
          });
        });
      });

      // Scheduled AI Prompts
      const doCreateSchedule = document.getElementById('doCreateSchedule');
      if (doCreateSchedule) {
        doCreateSchedule.addEventListener('click', () => {
          const prompt = ((document.getElementById('schedPrompt') || {}).value || '').trim();
          const modelMention = ((document.getElementById('schedModel') || {}).value || '').trim();
          const delayMinutes = Number(((document.getElementById('schedDelay') || {}).value || '5'));
          const intervalMinutes = Number(((document.getElementById('schedRepeat') || {}).value || '0'));
          if (!prompt) return showToast('Enter a prompt to schedule.');
          vscode.postMessage({
            type: 'createSchedule',
            channelId: state.activeChannelId || 'general',
            prompt,
            modelMention,
            delayMinutes,
            intervalMinutes,
          });
          drawer = null;
          render();
        });
      }

      document.querySelectorAll('[data-del-sched]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'deleteSchedule', scheduleId: btn.getAttribute('data-del-sched') }));
      });

      // Live Coding Radar click-to-jump + Shared Mission Board tasks
      document.querySelectorAll('[data-jump-peer-file]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'jumpToPeerActivity',
            filePath: btn.getAttribute('data-jump-peer-file'),
            line: Number(btn.getAttribute('data-jump-peer-line') || '1'),
          });
        });
      });

      document.querySelectorAll('[data-follow-peer]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'toggleFollowPeer',
            userId: btn.getAttribute('data-follow-peer'),
            userName: btn.getAttribute('data-follow-name'),
          });
        });
      });

      // v1.0.0: Recap, Shared Terminal, Checkpoints, Code Jump/Diff/Apply & Conflict Guard
      const btnRecap = document.getElementById('btnRecap');
      if (btnRecap) btnRecap.addEventListener('click', () => vscode.postMessage({ type: 'requestRecap', channelId: state.activeChannelId || 'general', useAi: false }));
      const btnRecapAi = document.getElementById('btnRecapAi');
      if (btnRecapAi) btnRecapAi.addEventListener('click', () => vscode.postMessage({ type: 'requestRecap', channelId: state.activeChannelId || 'general', useAi: true }));
      const btnCloseRecap = document.getElementById('btnCloseRecap');
      if (btnCloseRecap) btnCloseRecap.addEventListener('click', () => { recapDigest = null; render(); });
      const btnRunCmd = document.getElementById('btnRunCmd');
      if (btnRunCmd) btnRunCmd.addEventListener('click', () => vscode.postMessage({ type: 'runSharedTerminal', channelId: state.activeChannelId || 'general' }));
      const doCreateCheckpoint = document.getElementById('doCreateCheckpoint');
      if (doCreateCheckpoint) doCreateCheckpoint.addEventListener('click', () => vscode.postMessage({ type: 'createManualCheckpoint' }));

      document.querySelectorAll('[data-view-ckpt]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'viewCheckpointDiff', checkpointId: btn.getAttribute('data-view-ckpt') }));
      });
      document.querySelectorAll('[data-rollback-ckpt]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'rollbackCheckpoint', checkpointId: btn.getAttribute('data-rollback-ckpt'), channelId: state.activeChannelId || 'general' }));
      });
      document.querySelectorAll('[data-ask-ai-fix]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-ask-ai-fix'))));
          draftText = txt;
          render();
          const inp = document.getElementById('msgInput');
          if (inp) { inp.value = txt; inp.focus(); }
        });
      });
      document.querySelectorAll('[data-jump-code]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({
          type: 'jumpToCodeLocation',
          relPath: btn.getAttribute('data-file-ref'),
          startLine: Number(btn.getAttribute('data-line-start') || '1'),
          endLine: Number(btn.getAttribute('data-line-end') || '1'),
        }));
      });
      document.querySelectorAll('[data-diff-code]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({
          type: 'previewCodeBlockDiff',
          relPath: btn.getAttribute('data-file-ref'),
          startLine: Number(btn.getAttribute('data-line-start') || '0'),
          endLine: Number(btn.getAttribute('data-line-end') || '0'),
          code: decodeURIComponent(escape(atob(btn.getAttribute('data-diff-code')))),
        }));
      });
      document.querySelectorAll('[data-apply-code]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({
          type: 'applyCodeBlockToFile',
          relPath: btn.getAttribute('data-file-ref'),
          startLine: Number(btn.getAttribute('data-line-start') || '0'),
          endLine: Number(btn.getAttribute('data-line-end') || '0'),
          code: decodeURIComponent(escape(atob(btn.getAttribute('data-apply-code')))),
        }));
      });
      document.querySelectorAll('[data-conflict-diff]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'openConflictDiff', relPath: btn.getAttribute('data-conflict-diff') }));
      });
      document.querySelectorAll('[data-conflict-resolve]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({
          type: 'resolveConflict',
          relPath: btn.getAttribute('data-conflict-resolve'),
          choice: btn.getAttribute('data-choice'),
        }));
      });

      const doCreateTask = document.getElementById('doCreateTask');
      if (doCreateTask) {
        doCreateTask.addEventListener('click', () => {
          const title = ((document.getElementById('newTaskTitle') || {}).value || '').trim();
          const assignee = ((document.getElementById('newTaskAssignee') || {}).value || '').trim();
          if (!title) return showToast('Enter a task title.');
          vscode.postMessage({
            type: 'createTask',
            channelId: state.activeChannelId || 'general',
            title,
            assignee,
          });
          const inp = document.getElementById('newTaskTitle');
          if (inp) inp.value = '';
        });
      }

      document.querySelectorAll('[data-cycle-task]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'updateTask',
            taskId: btn.getAttribute('data-cycle-task'),
            status: btn.getAttribute('data-next-status'),
          });
        });
      });

      document.querySelectorAll('[data-run-task]').forEach((btn) => {
        btn.addEventListener('click', () => {
          drawer = null;
          vscode.postMessage({
            type: 'runTaskWithAi',
            channelId: state.activeChannelId || 'general',
            taskId: btn.getAttribute('data-run-task'),
            title: btn.getAttribute('data-task-name'),
            assignee: btn.getAttribute('data-run-assignee'),
          });
          render();
        });
      });

      document.querySelectorAll('[data-del-task]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'deleteTask',
            taskId: btn.getAttribute('data-del-task'),
          });
        });
      });

      // Message & Code Actions
      document.querySelectorAll('[data-rx-msg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          vscode.postMessage({
            type: 'toggleReaction',
            messageId: btn.getAttribute('data-rx-msg'),
            emoji: btn.getAttribute('data-rx-em'),
          });
        });
      });

      document.querySelectorAll('[data-reply]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-reply');
          const msg = (state.bundle && state.bundle.messages || []).find((m) => m.id === id);
          if (msg) { replyTo = msg; render(); }
        });
      });

      const clearReply = document.getElementById('clearReply');
      if (clearReply) clearReply.addEventListener('click', () => { replyTo = null; render(); });

      document.querySelectorAll('[data-pin]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'togglePin', messageId: btn.getAttribute('data-pin') }));
      });

      document.querySelectorAll('[data-copy-msg]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-copy-msg'))));
          vscode.postMessage({ type: 'copyText', text: txt });
          showToast('Copied message');
        });
      });

      document.querySelectorAll('[data-handoff]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-handoff'))));
          vscode.postMessage({ type: 'handoffToAntigravity', text: txt });
        });
      });

      document.querySelectorAll('[data-copy-code]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-copy-code'))));
          vscode.postMessage({ type: 'copyText', text: txt });
          showToast('Copied code block');
        });
      });

      document.querySelectorAll('[data-insert-code]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const txt = decodeURIComponent(escape(atob(btn.getAttribute('data-insert-code'))));
          vscode.postMessage({ type: 'insertIntoEditor', text: txt });
          showToast('Inserted into editor');
        });
      });

      document.querySelectorAll('[data-open-artifact]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'openArtifactInVsCode', artifactId: btn.getAttribute('data-open-artifact') }));
      });

      document.querySelectorAll('[data-approve]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'decideApproval', approvalId: btn.getAttribute('data-approve'), decision: 'approved' }));
      });
      document.querySelectorAll('[data-deny]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'decideApproval', approvalId: btn.getAttribute('data-deny'), decision: 'denied' }));
      });
      document.querySelectorAll('[data-preview-appr]').forEach((btn) => {
        btn.addEventListener('click', () => vscode.postMessage({ type: 'previewApprovalDiff', approvalId: btn.getAttribute('data-preview-appr') }));
      });

      // Images: native picker, lightbox, remove
      const btnPickImage = document.getElementById('btnPickImage');
      if (btnPickImage) {
        btnPickImage.addEventListener('click', () => vscode.postMessage({ type: 'pickImageFiles' }));
      }
      document.querySelectorAll('[data-rm-att]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const id = btn.getAttribute('data-rm-att');
          pendingAttachments = pendingAttachments.filter((a) => a.id !== id);
          render();
        });
      });
      document.querySelectorAll('[data-lightbox]').forEach((img) => {
        img.addEventListener('click', () => { lightboxSrc = img.getAttribute('data-lightbox'); render(); });
      });
      const lb = document.getElementById('lightboxOverlay');
      if (lb) lb.addEventListener('click', () => { lightboxSrc = null; render(); });

      const btnAddSel = document.getElementById('btnAddSel');
      if (btnAddSel) btnAddSel.addEventListener('click', () => vscode.postMessage({ type: 'requestEditorSelection' }));

      document.querySelectorAll('[data-insert-mention]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const m = btn.getAttribute('data-insert-mention');
          const inp = document.getElementById('msgInput');
          if (inp) {
            inp.value = (inp.value ? inp.value + ' ' : '') + m + ' ';
            draftText = inp.value;
            inp.focus();
          }
        });
      });

      const sendBtn = document.getElementById('sendBtn');
      if (sendBtn) sendBtn.addEventListener('click', doSend);

      const input = document.getElementById('msgInput');
      if (input) {
        input.addEventListener('input', () => {
          draftText = input.value;
          input.style.height = 'auto';
          input.style.height = Math.min(160, input.scrollHeight) + 'px';
          updateAutocomplete(input);
          const now = Date.now();
          if (now - lastTypingSent > 2000 && state.activeChannelId !== 'solo') {
            lastTypingSent = now;
            vscode.postMessage({ type: 'typing', isTyping: true, channelId: state.activeChannelId || 'general' });
          }
        });

        input.addEventListener('paste', async (e) => {
          const cd = e.clipboardData;
          if (!cd) return;
          const imgFiles = [];
          if (cd.items) {
            for (const item of cd.items) {
              if (item.type && item.type.startsWith('image/')) {
                const f = item.getAsFile();
                if (f) imgFiles.push(f);
              }
            }
          }
          if (!imgFiles.length && cd.files) {
            for (const f of cd.files) {
              if (f.type && f.type.startsWith('image/')) imgFiles.push(f);
            }
          }
          if (imgFiles.length) {
            e.preventDefault();
            await addImageFiles(imgFiles);
          }
        });

        input.addEventListener('keydown', (e) => {
          if (acItems.length) {
            if (e.key === 'ArrowDown') { e.preventDefault(); acIdx = (acIdx + 1) % acItems.length; updateAutocomplete(input); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); acIdx = (acIdx - 1 + acItems.length) % acItems.length; updateAutocomplete(input); return; }
            if (e.key === 'Tab' || e.key === 'Enter') { e.preventDefault(); applyAutocomplete(input, acIdx); return; }
            if (e.key === 'Escape') { e.preventDefault(); acItems = []; acIdx = 0; const box = document.getElementById('acContainer'); if (box) box.innerHTML = ''; return; }
          }
          if (e.key === 'Enter' && !e.shiftKey && state.sendWithEnter) {
            e.preventDefault();
            doSend();
          } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !state.sendWithEnter) {
            e.preventDefault();
            doSend();
          }
        });
      }

      const composerBox = document.getElementById('composerBox');
      if (composerBox) {
        composerBox.addEventListener('dragover', (e) => { e.preventDefault(); composerBox.classList.add('dragover'); });
        composerBox.addEventListener('dragleave', () => composerBox.classList.remove('dragover'));
        composerBox.addEventListener('drop', async (e) => {
          e.preventDefault();
          composerBox.classList.remove('dragover');
          if (e.dataTransfer && e.dataTransfer.files) {
            await addImageFiles(e.dataTransfer.files);
          }
        });
      }
    }

    window.addEventListener('message', async (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'theme') {
        applyResolvedTheme(msg.theme);
      } else if (msg.type === 'state') {
        const prevKey = state.activeRoomKey;
        state = { ...state, ...msg.payload };
        busyAddModels.clear();
        // Auto-fallback to #general if the currently open sub-group was removed
        if (state.bundle && state.bundle.room && state.activeChannelId !== 'solo') {
          const chIds = (state.bundle.room.channels || []).map((c) => c.id);
          if (chIds.length && !chIds.includes(state.activeChannelId)) {
            state.activeChannelId = 'general';
          }
        }
        if (prevKey !== state.activeRoomKey) {
          liveStreams = {};
          optimisticMessages = [];
          typingPeers = {};
          selectedFilePeerId = '';
          peerManifests = {};
          unreadByChannel = {};
          seenMsgIds = new Set();
          initializedSeenRoom = '';
          showJumpBtn = false;
        }
        // Reconcile 0ms optimistic messages once confirmed in bundle or soloMessages (or expired after 15s)
        if (optimisticMessages.length) {
          const nowMs = Date.now();
          const confirmedRoomMsgs = (state.bundle && state.bundle.messages) || [];
          const confirmedSoloMsgs = state.soloMessages || [];
          optimisticMessages = optimisticMessages.filter((om) => {
            if (nowMs - (om._sentAtMs || 0) > 15_000) return false;
            const pool = om.channelId === 'solo' ? confirmedSoloMsgs : confirmedRoomMsgs;
            const matched = pool.some((m) =>
              m.senderType === 'human' &&
              m.senderId === state.myUserId &&
              (m.channelId || 'general') === (om.channelId || 'general') &&
              String(m.content || '').trim() === String(om.content || '').trim() &&
              Math.abs(Date.parse(m.createdAt) - (om._sentAtMs || 0)) < 20_000,
            );
            return !matched;
          });
        }
        // Track unread counts for inactive channels when new messages arrive
        const incomingMsgs = (state.bundle && state.bundle.messages) || [];
        if (initializedSeenRoom !== state.activeRoomKey) {
          seenMsgIds = new Set(incomingMsgs.map((m) => m.id));
          initializedSeenRoom = state.activeRoomKey;
        } else {
          for (const m of incomingMsgs) {
            if (!seenMsgIds.has(m.id)) {
              seenMsgIds.add(m.id);
              const ch = m.channelId || 'general';
              if (ch !== state.activeChannelId && m.senderType !== 'system') {
                unreadByChannel[ch] = (unreadByChannel[ch] || 0) + 1;
              }
            }
          }
        }
        render();
      } else if (msg.type === 'peerFilesLoaded') {
        if ((!msg.roomKey || msg.roomKey === state.activeRoomKey) && msg.peerUserId) {
          peerManifests[msg.peerUserId] = msg.manifest;
          render();
        }
      } else if (msg.type === 'agyStatus') {
        const nextSig = JSON.stringify(msg.agyStatus || {});
        if (nextSig !== lastAgySig) {
          lastAgySig = nextSig;
          state.agyStatus = msg.agyStatus;
          render();
        }
      } else if (msg.type === 'localAiStatus') {
        state.localAiStatus = msg.localAiStatus;
        render();
      } else if (msg.type === 'projectFiles') {
        if (!msg.roomKey || msg.roomKey === state.activeRoomKey) {
          state.projectManifest = msg.manifest;
          state.syncStatus = msg.syncStatus;
          if (msg.syncStatus && msg.syncStatus.localMirrorPath) {
            state.localMirrorPath = msg.syncStatus.localMirrorPath;
          }
          render();
        }
      } else if (msg.type === 'pickedImages' && Array.isArray(msg.images)) {
        for (const item of msg.images.slice(0, 4 - pendingAttachments.length)) {
          const dataUrl = 'data:' + item.mimeType + ';base64,' + item.dataBase64;
          const att = await compressDataUrlToAttachment(dataUrl, item.name, item.mimeType);
          if (att) pendingAttachments.push(att);
        }
        render();
      } else if (msg.type === 'streamDelta') {
        const p = msg.payload || {};
        const sid = p.streamId || 'default';
        if (p.done) delete liveStreams[sid];
        else liveStreams[sid] = p;
        updateLiveStreamOnly();
      } else if (msg.type === 'typing') {
        const p = msg.payload || {};
        if (p.userId && p.userId !== state.myUserId && (p.channelId || 'general') === (state.activeChannelId || 'general')) {
          if (typingPeers[p.userId] && typingPeers[p.userId].timer) clearTimeout(typingPeers[p.userId].timer);
          if (p.isTyping) {
            typingPeers[p.userId] = {
              name: p.userName || 'Teammate',
              timer: setTimeout(() => { delete typingPeers[p.userId]; updateStatusLineOnly(); }, 3500),
            };
          } else {
            delete typingPeers[p.userId];
          }
          updateStatusLineOnly();
        }
      } else if (msg.type === 'recapDigest') {
        recapDigest = msg.payload || null;
        render();
      } else if (msg.type === 'appendDraft') {
        const inp = document.getElementById('msgInput');
        const cur = inp ? inp.value : draftText;
        draftText = (cur ? cur + '\\n' : '') + String(msg.text || '');
        if (inp) inp.value = draftText;
        render();
        const inp2 = document.getElementById('msgInput');
        if (inp2) {
          inp2.focus();
          try { inp2.setSelectionRange(inp2.value.length, inp2.value.length); } catch {}
        }
      } else if (msg.type === 'openDrawer' && msg.drawer) {
        drawer = drawer === msg.drawer ? null : msg.drawer;
        if (msg.drawer === 'join' && typeof msg.clipboardToken === 'string') {
          prefillJoinToken = msg.clipboardToken;
        }
        render();
        if (drawer === 'create') {
          const el = document.getElementById('newRoomName');
          if (el) el.focus();
        } else if (drawer === 'join') {
          const el = document.getElementById(prefillJoinToken ? 'joinNameInput' : 'joinTokenInput');
          if (el) el.focus();
        }
      } else if (msg.type === 'toast') {
        showToast(msg.message);
      }
    });

    // Sleek VS Code-aesthetic edge-clamped hover tooltip
    (function setupGcTooltip() {
      let tipEl = null;
      let hideTimer = null;
      let activeTarget = null;

      function ensureTip() {
        if (!tipEl) {
          tipEl = document.createElement('div');
          tipEl.id = 'gc-tooltip';
          tipEl.className = 'gc-tooltip';
          document.body.appendChild(tipEl);
        }
        return tipEl;
      }

      function positionTip(el, target) {
        const rect = target.getBoundingClientRect();
        const tipRect = el.getBoundingClientRect();
        const pad = 8;
        let left = rect.left + (rect.width - tipRect.width) / 2;
        left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));
        let top = rect.bottom + 7;
        if (top + tipRect.height + pad > window.innerHeight) {
          top = Math.max(pad, rect.top - tipRect.height - 7);
        }
        el.style.left = Math.round(left) + 'px';
        el.style.top = Math.round(top) + 'px';
      }

      document.addEventListener('mouseover', (e) => {
        const t = e.target && e.target.closest ? e.target.closest('[data-tip]') : null;
        if (!t || t === activeTarget) return;
        const text = t.getAttribute('data-tip');
        if (!text) return;
        if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }
        activeTarget = t;
        const el = ensureTip();
        el.textContent = text;
        el.style.left = '-9999px';
        el.style.top = '-9999px';
        el.classList.add('visible');
        positionTip(el, t);
      });

      document.addEventListener('mouseout', (e) => {
        if (!activeTarget) return;
        const related = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('[data-tip]') : null;
        if (related === activeTarget) return;
        activeTarget = null;
        if (tipEl) tipEl.classList.remove('visible');
      });

      document.addEventListener('mousedown', () => {
        activeTarget = null;
        if (tipEl) tipEl.classList.remove('visible');
      });

      window.addEventListener('scroll', () => {
        if (tipEl) tipEl.classList.remove('visible');
        activeTarget = null;
      }, true);
    })();

    document.addEventListener('click', (e) => {
      if (!modelPopOpen && !effortPopOpen) return;
      const inPop = e.target && e.target.closest && (
        e.target.closest('#modelPopoverWrap') ||
        e.target.closest('#btnModelPicker') ||
        e.target.closest('#btnEffortPicker')
      );
      if (!inPop) {
        modelPopOpen = false;
        effortPopOpen = false;
        usageFlyoutOpen = false;
        openTierFamily = '';
        render();
      }
    });

    document.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        searchOpen = true;
        render();
        const inp = document.getElementById('chatSearchInput');
        if (inp) inp.focus();
      } else if (e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        effortPopOpen = false;
        modelPopOpen = !modelPopOpen;
        if (modelPopOpen) {
          modelPopAnim = true;
          if (Date.now() - lastModelFetchMs > 20000) {
            lastModelFetchMs = Date.now();
            vscode.postMessage({ type: 'refreshModels' });
            vscode.postMessage({ type: 'refreshQuota', silent: true });
          }
        } else {
          usageFlyoutOpen = false;
        }
        render();
        modelPopAnim = false;
      } else if (e.key === 'Escape' && (modelPopOpen || effortPopOpen)) {
        modelPopOpen = false;
        effortPopOpen = false;
        usageFlyoutOpen = false;
        openTierFamily = '';
        render();
      } else if (e.key === 'Escape' && searchOpen) {
        searchOpen = false;
        searchQuery = '';
        render();
      }
    });

    // Antigravity ambient snowfall + accumulating frosted drift on top of the composer box
    (function setupAntigravitySnow() {
      const canvas = document.getElementById('gc-snow');
      const pileCanvas = document.getElementById('gc-snow-pile');
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      const pctx = pileCanvas ? pileCanvas.getContext('2d') : null;
      if (!ctx) return;
      const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      let active = snowEnabled && !reduced;
      let rafId = 0;
      let w = 0;
      let h = 0;
      const flakes = [];
      const BINS = 140;
      let drift = new Float32Array(BINS);
      const MAX_DRIFT = 5.4;
      const FULL_THRESHOLD = 4.45;
      const plow = { active: false, x: -40, baseSpeed: 0.58, wheelAngle: 0, beaconPhase: 0 };
      const spray = [];

      function edgeCornerTaper(t) {
        // Flat continuous snowbank across the full composer top, curving down smoothly only at the left/right rounded corners
        const corner = 0.032;
        if (t < corner) return Math.sin((t / corner) * (Math.PI * 0.5));
        if (t > 1 - corner) return Math.sin(((1 - t) / corner) * (Math.PI * 0.5));
        return 1;
      }

      function seedInitialDrift() {
        for (let i = 0; i < BINS; i++) {
          const t = i / (BINS - 1);
          const mounds =
            1.65
            + 0.65 * Math.sin(t * Math.PI * 13.0 + 0.4)
            + 0.40 * Math.sin(t * Math.PI * 27.0 + 1.7)
            + 0.25 * Math.cos(t * Math.PI * 43.0 + 0.9);
          drift[i] = Math.max(0.7, Math.min(MAX_DRIFT, mounds));
        }
      }

      function isSnowFull() {
        let sum = 0;
        const start = Math.floor(BINS * 0.1);
        const end = Math.ceil(BINS * 0.9);
        for (let i = start; i < end; i++) sum += drift[i];
        return (sum / Math.max(1, end - start)) >= FULL_THRESHOLD;
      }

      function drawSnowplowTruck(left, span, baseY, isLight) {
        if (!pctx || !plow.active) return;
        const right = left + span;
        const px = plow.x;
        // Smooth ease-in at left edge and ease-out past right edge
        let alpha = 1;
        if (px < left + 18) alpha = Math.max(0, Math.min(1, (px - (left - 28)) / 46));
        else if (px > right - 16) alpha = Math.max(0, Math.min(1, (right + 28 - px) / 44));
        if (alpha <= 0.01) return;

        // Subtle suspension micro-bob for lifelike smooth cruising
        const bob = Math.sin(plow.wheelAngle * 1.6) * 0.24;

        pctx.save();
        pctx.globalAlpha = alpha;
        pctx.translate(px, baseY);

        // Soft warm headlight beam illuminating snow ahead of blade
        const beamGrad = pctx.createLinearGradient(11, -5, 42, -2);
        beamGrad.addColorStop(0, isLight ? 'rgba(251, 191, 36, 0.34)' : 'rgba(255, 236, 170, 0.28)');
        beamGrad.addColorStop(1, 'rgba(255, 236, 170, 0)');
        pctx.fillStyle = beamGrad;
        pctx.beginPath();
        pctx.moveTo(11, -6.2 + bob);
        pctx.lineTo(42, -10.5);
        pctx.lineTo(42, 0.3);
        pctx.lineTo(11, -2.6 + bob);
        pctx.closePath();
        pctx.fill();

        // Tiny rolling snow curl pushed right in front of the curved blade
        pctx.fillStyle = isLight ? 'rgba(232, 242, 255, 0.92)' : 'rgba(236, 246, 255, 0.88)';
        pctx.beginPath();
        pctx.arc(16.8, -1.6, 2.1, Math.PI, 0);
        pctx.fill();

        // Truck body group with gentle suspension bob
        pctx.save();
        pctx.translate(0, bob);

        // Rear crimson truck bed
        const bedGrad = pctx.createLinearGradient(0, -8.8, 0, -3.2);
        bedGrad.addColorStop(0, isLight ? '#dc2626' : '#ef4444');
        bedGrad.addColorStop(1, isLight ? '#991b1b' : '#b91c1c');
        pctx.fillStyle = bedGrad;
        pctx.beginPath();
        pctx.roundRect(-14.5, -8.4, 13.8, 5.2, [1.6, 1.0, 0.8, 1.2]);
        pctx.fill();

        // Subtle metallic bed trim stripe
        pctx.fillStyle = isLight ? 'rgba(255,255,255,0.45)' : 'rgba(255,255,255,0.28)';
        pctx.fillRect(-13.6, -6.3, 11.8, 0.85);

        // Front ruby-red cab
        const cabGrad = pctx.createLinearGradient(0, -12.0, 0, -3.2);
        cabGrad.addColorStop(0, isLight ? '#ef4444' : '#f87171');
        cabGrad.addColorStop(0.35, isLight ? '#dc2626' : '#dc2626');
        cabGrad.addColorStop(1, isLight ? '#991b1b' : '#991b1b');
        pctx.fillStyle = cabGrad;
        pctx.beginPath();
        pctx.roundRect(-1.4, -11.8, 12.0, 8.6, [2.2, 3.0, 1.0, 1.0]);
        pctx.fill();

        // Sleek cab window
        pctx.fillStyle = isLight ? '#e0f2fe' : '#1e293b';
        pctx.beginPath();
        pctx.roundRect(3.4, -10.5, 5.6, 4.1, [0.9, 1.8, 0.6, 0.6]);
        pctx.fill();
        // Window reflection glint
        pctx.strokeStyle = 'rgba(255,255,255,0.35)';
        pctx.lineWidth = 0.7;
        pctx.beginPath();
        pctx.moveTo(4.4, -9.8);
        pctx.lineTo(6.2, -7.2);
        pctx.stroke();

        // Glowing front headlight lens
        pctx.fillStyle = '#fef08a';
        pctx.beginPath();
        pctx.arc(10.4, -4.6, 1.05, 0, Math.PI * 2);
        pctx.fill();

        // Soft pulsing crimson-white roof beacon
        const beaconGlow = 0.45 + 0.55 * Math.sin(plow.beaconPhase);
        pctx.fillStyle = 'rgba(254, 202, 202, ' + (beaconGlow * 0.45).toFixed(2) + ')';
        pctx.beginPath();
        pctx.arc(3.0, -13.0, 2.8, 0, Math.PI * 2);
        pctx.fill();
        pctx.fillStyle = 'rgba(248, 113, 113, ' + (0.65 + beaconGlow * 0.35).toFixed(2) + ')';
        pctx.beginPath();
        pctx.arc(3.0, -13.0, 1.35, 0, Math.PI * 2);
        pctx.fill();

        // Dark steel chassis & rear bumper
        pctx.fillStyle = isLight ? '#334155' : '#475569';
        pctx.fillRect(-15.0, -3.5, 26.2, 1.5);

        // Hydraulic plow arm & curved steel snowplow blade
        pctx.strokeStyle = isLight ? '#475569' : '#94a3b8';
        pctx.lineWidth = 1.6;
        pctx.lineCap = 'round';
        pctx.beginPath();
        pctx.moveTo(11.0, -2.5);
        pctx.lineTo(14.0, -1.9);
        pctx.stroke();

        pctx.strokeStyle = isLight ? '#991b1b' : '#f1f5f9';
        pctx.lineWidth = 2.2;
        pctx.beginPath();
        pctx.moveTo(13.4, -8.5);
        pctx.quadraticCurveTo(17.2, -4.6, 14.7, -0.4);
        pctx.stroke();
        pctx.restore();

        // Spinning detailed wheels (stay grounded on baseY)
        for (const wx of [-9.2, 5.8]) {
          pctx.fillStyle = isLight ? '#1e293b' : '#0f172a';
          pctx.beginPath();
          pctx.arc(wx, -2.0, 2.45, 0, Math.PI * 2);
          pctx.fill();
          pctx.strokeStyle = isLight ? '#cbd5e1' : '#94a3b8';
          pctx.lineWidth = 0.75;
          pctx.beginPath();
          pctx.moveTo(wx - Math.cos(plow.wheelAngle) * 1.25, -2.0 - Math.sin(plow.wheelAngle) * 1.25);
          pctx.lineTo(wx + Math.cos(plow.wheelAngle) * 1.25, -2.0 + Math.sin(plow.wheelAngle) * 1.25);
          pctx.stroke();
          pctx.fillStyle = '#e2e8f0';
          pctx.beginPath();
          pctx.arc(wx, -2.0, 0.7, 0, Math.PI * 2);
          pctx.fill();
        }
        pctx.restore();
      }

      function updateAndDrawSpray(isLight) {
        if (!pctx || !spray.length) return;
        const rgb = isLight ? '160, 192, 232' : '236, 246, 255';
        for (let i = spray.length - 1; i >= 0; i--) {
          const sp = spray[i];
          sp.x += sp.vx;
          sp.y += sp.vy;
          sp.vy += 0.08;
          sp.life -= 0.045;
          if (sp.life <= 0) {
            spray.splice(i, 1);
            continue;
          }
          pctx.beginPath();
          pctx.arc(sp.x, sp.y, sp.r, 0, Math.PI * 2);
          pctx.fillStyle = 'rgba(' + rgb + ',' + (sp.life * 0.9).toFixed(2) + ')';
          pctx.fill();
        }
      }

      function resize() {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        w = window.innerWidth;
        h = window.innerHeight;
        canvas.width = Math.max(1, Math.floor(w * dpr));
        canvas.height = Math.max(1, Math.floor(h * dpr));
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (pileCanvas && pctx) {
          pileCanvas.width = Math.max(1, Math.floor(w * dpr));
          pileCanvas.height = Math.max(1, Math.floor(h * dpr));
          pctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        }
      }

      function seedFlakes() {
        flakes.length = 0;
        const count = Math.min(60, Math.max(28, Math.floor((window.innerWidth * window.innerHeight) / 16000)));
        for (let i = 0; i < count; i++) {
          flakes.push({
            x: Math.random() * (window.innerWidth || 600),
            y: Math.random() * (window.innerHeight || 800),
            r: 0.9 + Math.random() * 1.9,
            vy: 0.28 + Math.random() * 0.56,
            vx: (Math.random() - 0.5) * 0.25,
            phase: Math.random() * Math.PI * 2,
            alpha: 0.25 + Math.random() * 0.45,
          });
        }
      }

      function addSnowAt(x, boxLeft, boxW, amount) {
        if (boxW < 40) return;
        const u = (x - boxLeft) / boxW;
        if (u < 0 || u > 1) return;
        const center = u * (BINS - 1);
        for (let i = Math.max(0, Math.floor(center - 3)); i <= Math.min(BINS - 1, Math.ceil(center + 3)); i++) {
          const dist = (i - center) / 1.5;
          const add = amount * Math.exp(-dist * dist);
          drift[i] = Math.min(MAX_DRIFT, drift[i] + add);
        }
      }

      function relaxDrift() {
        // Real angle-of-repose relaxation: preserves pillowy organic mini-mounds instead of melting into a flat arch!
        for (let i = 1; i < BINS - 1; i++) {
          const diffL = drift[i] - drift[i - 1];
          const diffR = drift[i] - drift[i + 1];
          if (diffL > 0.72) {
            const transfer = (diffL - 0.72) * 0.22;
            drift[i] -= transfer;
            drift[i - 1] += transfer;
          }
          if (diffR > 0.72) {
            const transfer = (diffR - 0.72) * 0.22;
            drift[i] -= transfer;
            drift[i + 1] += transfer;
          }
        }
      }

      function drawSnowPile(rect, isLight) {
        if (!pctx || !pileCanvas) return;
        pctx.clearRect(0, 0, w, h);
        if (!rect || rect.width < 60 || rect.top < 20 || rect.top > h) return;
        const inset = Math.min(11, rect.width * 0.022);
        const left = rect.left + inset;
        const span = rect.width - inset * 2;
        const baseY = rect.top + 0.6;
        let maxSnow = 0;
        for (let i = 0; i < BINS; i++) if (drift[i] > maxSnow) maxSnow = drift[i];

        if (maxSnow > 0.08) {
          pctx.save();
          pctx.beginPath();
          pctx.moveTo(left, baseY + 0.5);
          for (let i = 0; i < BINS; i++) {
            const t = i / (BINS - 1);
            const x = left + t * span;
            const y = baseY - drift[i] * edgeCornerTaper(t);
            if (i === 0) {
              pctx.lineTo(x, y);
            } else {
              const pt = (i - 1) / (BINS - 1);
              const px = left + pt * span;
              const py = baseY - drift[i - 1] * edgeCornerTaper(pt);
              pctx.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5);
            }
          }
          pctx.lineTo(left + span, baseY + 0.5);
          pctx.closePath();

          const grad = pctx.createLinearGradient(0, baseY - MAX_DRIFT, 0, baseY + 1);
          if (isLight) {
            grad.addColorStop(0, 'rgba(250, 252, 255, 0.98)');
            grad.addColorStop(0.65, 'rgba(220, 234, 252, 0.95)');
            grad.addColorStop(1, 'rgba(188, 210, 240, 0.88)');
          } else {
            grad.addColorStop(0, 'rgba(238, 246, 255, 0.97)');
            grad.addColorStop(0.6, 'rgba(206, 224, 246, 0.94)');
            grad.addColorStop(1, 'rgba(176, 200, 232, 0.86)');
          }
          pctx.fillStyle = grad;
          pctx.fill();

          // Subtle crisp frost highlight along the bumpy snow crest
          pctx.beginPath();
          for (let i = 0; i < BINS; i++) {
            const t = i / (BINS - 1);
            const x = left + t * span;
            const y = baseY - drift[i] * edgeCornerTaper(t);
            if (i === 0) pctx.moveTo(x, y);
            else pctx.lineTo(x, y);
          }
          pctx.strokeStyle = isLight ? 'rgba(255, 255, 255, 0.95)' : 'rgba(255, 255, 255, 0.72)';
          pctx.lineWidth = 0.9;
          pctx.stroke();
          pctx.restore();
        }

        // Update & draw mini snowplow truck when snow is full (moves left -> right, clears snow, disappears)
        if (!plow.active && isSnowFull()) {
          plow.active = true;
          plow.x = left - 28;
          plow.wheelAngle = 0;
          plow.beaconPhase = 0;
        }
        if (plow.active) {
          // Gentle ease-in/out cruise speed
          const progress = Math.max(0, Math.min(1, (plow.x - left) / Math.max(1, span)));
          const edgeEase = progress < 0.08 ? (0.55 + 0.45 * (progress / 0.08)) : (progress > 0.92 ? (0.55 + 0.45 * ((1 - progress) / 0.08)) : 1);
          const stepSpeed = plow.baseSpeed * edgeEase;
          plow.x += stepSpeed;
          plow.wheelAngle += stepSpeed * 0.22;
          plow.beaconPhase += 0.12;
          const bladeX = plow.x + 15.6;
          const clearedU = (bladeX - left) / Math.max(1, span);
          const clearedIdx = Math.floor(clearedU * (BINS - 1));
          let plowedSnow = 0;
          for (let i = 0; i <= Math.min(BINS - 1, clearedIdx); i++) {
            if (drift[i] > 0.02) {
              plowedSnow += drift[i];
              drift[i] = 0;
            }
          }
          // Kick up soft, airy snow mist while actively plowing
          if (plowedSnow > 0.22 && spray.length < 34 && Math.random() < 0.55) {
            spray.push({
              x: bladeX + Math.random() * 2.5,
              y: baseY - 2.2 - Math.random() * 2.4,
              vx: 0.45 + Math.random() * 0.95,
              vy: -0.65 - Math.random() * 0.95,
              r: 0.75 + Math.random() * 1.0,
              life: 0.78 + Math.random() * 0.22,
            });
          }
          drawSnowplowTruck(left, span, baseY, isLight);
          if (plow.x > left + span + 30) {
            plow.active = false;
            drift.fill(0);
          }
        }
        updateAndDrawSpray(isLight);

        // Keep open Model/Usage popover crisp and unoccluded by the snowbank & plow
        if (modelPopOpen) {
          const mp = document.getElementById('modelPopoverWrap');
          if (mp) {
            const mr = mp.getBoundingClientRect();
            pctx.clearRect(mr.left - 2, mr.top - 2, mr.width + 4, mr.height + 4);
          }
        }
      }

      function tick() {
        if (!active) {
          ctx.clearRect(0, 0, w, h);
          if (pctx) pctx.clearRect(0, 0, w, h);
          rafId = 0;
          return;
        }
        ctx.clearRect(0, 0, w, h);
        const isLight = document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light');
        const rgb = isLight ? '90, 115, 165' : '228, 236, 255';
        const composerEl = document.getElementById('composerBox');
        const cRect = composerEl ? composerEl.getBoundingClientRect() : null;
        const inset = cRect ? Math.min(18, cRect.width * 0.04) : 0;

        for (const f of flakes) {
          f.phase += 0.012;
          f.y += f.vy;
          f.x += f.vx + Math.sin(f.phase) * 0.18;
          // Land gently on the composer snowbank!
          if (cRect && f.y >= cRect.top - 3 && f.y <= cRect.top + 8 && f.x >= cRect.left + inset && f.x <= cRect.right - inset) {
            addSnowAt(f.x, cRect.left + inset, cRect.width - inset * 2, 0.34 + f.r * 0.14);
            f.y = -6 - Math.random() * 14;
            f.x = Math.random() * w;
          } else if (f.y > h + 6) {
            f.y = -6;
            f.x = Math.random() * w;
          }
          if (f.x > w + 6) f.x = -6;
          if (f.x < -6) f.x = w + 6;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(' + rgb + ',' + f.alpha.toFixed(2) + ')';
          ctx.fill();
        }
        relaxDrift();
        drawSnowPile(cRect, isLight);
        rafId = requestAnimationFrame(tick);
      }

      window.__gcUpdateSnow = (on) => {
        active = Boolean(on) && !reduced;
        if (active) {
          if (!rafId) rafId = requestAnimationFrame(tick);
        } else {
          ctx.clearRect(0, 0, w, h);
          if (pctx) pctx.clearRect(0, 0, w, h);
          drift = new Float32Array(BINS);
          plow.active = false;
          spray.length = 0;
        }
      };

      resize();
      seedFlakes();
      seedInitialDrift();
      window.addEventListener('resize', resize);
      if (active) rafId = requestAnimationFrame(tick);
    })();

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
