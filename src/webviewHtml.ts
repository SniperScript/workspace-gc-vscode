import * as crypto from 'crypto';

export function buildChatWebviewHtml(): string {
  const nonce = crypto.randomBytes(18).toString('base64');

  return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <title>Group Chat</title>
  <style>
    :root {
      --gc-bg: var(--vscode-sideBar-background, var(--vscode-editor-background, #181719));
      --gc-fg: var(--vscode-foreground, #d7d3d5);
      --gc-muted: var(--vscode-descriptionForeground, #929092);
      --gc-card: var(--vscode-editorWidget-background, rgba(128,128,128,0.09));
      --gc-hover: var(--vscode-list-hoverBackground, rgba(128,128,128,0.12));
      --gc-input-bg: var(--vscode-input-background, #201f21);
      --gc-input-fg: var(--vscode-input-foreground, var(--gc-fg));
      --gc-border: var(--vscode-widget-border, var(--vscode-panel-border, rgba(128,128,128,0.18)));
      --gc-accent: var(--vscode-button-background, #bfc2ff);
      --gc-accent-fg: var(--vscode-button-foreground, #252968);
      --gc-accent-hover: var(--vscode-button-hoverBackground, var(--gc-accent));
      --gc-sec-bg: var(--vscode-button-secondaryBackground, rgba(128,128,128,0.18));
      --gc-sec-fg: var(--vscode-button-secondaryForeground, var(--gc-fg));
      --gc-link: var(--vscode-textLink-foreground, var(--gc-accent));
      --gc-added: var(--vscode-gitDecoration-addedResourceForeground, #87d7ab);
      --gc-deleted: var(--vscode-errorForeground, #ffb2bc);
      --gc-warn: var(--vscode-editorWarning-foreground, #d3c968);
      --gc-code-bg: var(--vscode-textCodeBlock-background, rgba(0,0,0,0.22));
      --gc-code-font: var(--vscode-editor-font-family, monospace);
      --gc-code-size: 12px;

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
      font-family: var(--vscode-font-family, -apple-system, BlinkMacSystemFont, sans-serif);
      font-size: var(--vscode-font-size, 13px);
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
    }

    /* Top compact bar matching Antigravity / Claude Code Secondary Side Bar */
    .topbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      height: 34px;
      padding: 0 8px;
      border-bottom: 1px solid var(--gc-border);
      flex-shrink: 0;
      user-select: none;
    }
    .room-select {
      background: transparent;
      border: 1px solid transparent;
      border-radius: 4px;
      padding: 2px 4px;
      font-weight: 600;
      font-size: 12px;
      max-width: 165px;
      cursor: pointer;
      outline: none;
    }
    .room-select:hover, .room-select:focus {
      background: var(--gc-hover);
      border-color: var(--gc-border);
    }
    .room-select option {
      background: var(--gc-input-bg);
      color: var(--gc-fg);
    }

    .online-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 11px;
      color: var(--gc-muted);
      white-space: nowrap;
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: var(--gc-added);
      display: inline-block;
    }
    .dot.off { background: var(--gc-muted); opacity: 0.5; }

    .icon-row {
      display: flex;
      align-items: center;
      gap: 2px;
    }
    .tbtn {
      background: transparent;
      border: none;
      border-radius: 4px;
      padding: 4px 6px;
      font-size: 11px;
      color: var(--gc-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      white-space: nowrap;
    }
    .tbtn:hover, .tbtn.active {
      background: var(--gc-hover);
      color: var(--gc-fg);
    }

    .btn-primary {
      background: var(--gc-accent);
      color: var(--gc-accent-fg);
      border: none;
      border-radius: 4px;
      padding: 5px 10px;
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-primary:hover:not(:disabled) { background: var(--gc-accent-hover); filter: brightness(1.04); }
    .btn-primary:disabled { opacity: 0.4; cursor: default; }

    .btn-sec {
      background: var(--gc-sec-bg);
      color: var(--gc-sec-fg);
      border: 1px solid var(--gc-border);
      border-radius: 4px;
      padding: 4px 9px;
      font-size: 11.5px;
      cursor: pointer;
    }
    .btn-sec:hover { background: var(--gc-hover); }

    /* Slide-down Drawers (Invite / Models / Create / Join) */
    .drawer {
      border-bottom: 1px solid var(--gc-border);
      background: var(--gc-card);
      padding: 10px 12px;
      font-size: 12px;
      max-height: 62%;
      overflow-y: auto;
      flex-shrink: 0;
    }
    .drawer-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-weight: 600;
      margin-bottom: 8px;
    }
    .field {
      width: 100%;
      background: var(--gc-input-bg);
      color: var(--gc-input-fg);
      border: 1px solid var(--gc-border);
      border-radius: 4px;
      padding: 5px 8px;
      font-size: 12px;
      outline: none;
    }
    .field:focus { border-color: var(--gc-link); }
    .row { display: flex; align-items: center; gap: 6px; margin-top: 6px; }
    .row-between { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 6px; }
    .muted { color: var(--gc-muted); font-size: 11px; line-height: 1.4; }
    .mono { font-family: var(--gc-code-font); font-size: 11px; }

    .model-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 4px;
      border: 1px solid var(--gc-border);
      background: var(--gc-bg);
      margin-top: 5px;
    }

    /* Pinned Banner */
    .pins-bar {
      padding: 5px 10px;
      border-bottom: 1px solid var(--gc-border);
      font-size: 11px;
      background: var(--gc-hover);
      flex-shrink: 0;
    }

    /* Messages Stream */
    .stream {
      flex: 1;
      overflow-y: auto;
      padding: 12px 12px 8px 12px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .stream::-webkit-scrollbar, .drawer::-webkit-scrollbar, pre::-webkit-scrollbar {
      width: 6px; height: 6px;
    }
    .stream::-webkit-scrollbar-thumb, .drawer::-webkit-scrollbar-thumb, pre::-webkit-scrollbar-thumb {
      background: rgba(128,128,128,0.26);
      border-radius: 99px;
    }

    .empty-state {
      margin: auto;
      text-align: center;
      max-width: 280px;
      padding: 24px 8px;
    }
    .empty-title {
      font-weight: 600;
      font-size: 13px;
      margin-bottom: 6px;
    }

    /* Human Message Bubbles */
    .msg-human {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
    }
    .msg-human.me { align-items: flex-end; }
    .msg-meta {
      font-size: 10.5px;
      color: var(--gc-muted);
      margin-bottom: 3px;
      padding: 0 3px;
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .bubble {
      max-width: 88%;
      background: var(--gc-input-bg);
      border: 1px solid var(--gc-border);
      border-radius: 8px;
      padding: 7px 10px;
      line-height: 1.5;
      word-break: break-word;
    }
    .msg-human.me .bubble {
      background: color-mix(in srgb, var(--gc-accent) 16%, var(--gc-input-bg));
      border-color: color-mix(in srgb, var(--gc-accent) 34%, var(--gc-border));
    }

    /* Borderless AI Responses (Matches Antigravity & Claude Code natively!) */
    .msg-ai {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 2px 0;
    }
    .ai-header {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--gc-muted);
      cursor: pointer;
      user-select: none;
    }
    .ai-header:hover { color: var(--gc-fg); }
    .tool-list {
      margin: 2px 0 4px 4px;
      padding-left: 8px;
      border-left: 1px solid var(--gc-border);
      font-family: var(--gc-code-font);
      font-size: 11px;
      color: var(--gc-muted);
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .diff-strip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 5px 8px;
      border-radius: 5px;
      border: 1px solid var(--gc-border);
      background: var(--gc-input-bg);
      font-size: 11.5px;
    }

    .msg-sys {
      text-align: center;
      font-size: 11px;
      color: var(--gc-muted);
      padding: 2px 6px;
    }

    .reply-quote {
      border-left: 2px solid var(--gc-link);
      padding-left: 6px;
      margin-bottom: 5px;
      font-size: 11px;
      color: var(--gc-muted);
    }

    .msg-actions {
      display: flex;
      align-items: center;
      gap: 6px;
      margin-top: 3px;
      font-size: 10.5px;
      color: var(--gc-muted);
      opacity: 0.55;
      transition: opacity 120ms ease;
    }
    .msg-human:hover .msg-actions, .msg-ai:hover .msg-actions { opacity: 1; }
    .act-btn {
      background: transparent;
      border: none;
      color: inherit;
      padding: 1px 3px;
      cursor: pointer;
      border-radius: 3px;
      font-size: 10.5px;
    }
    .act-btn:hover { background: var(--gc-hover); color: var(--gc-fg); }

    .reactions {
      display: flex;
      flex-wrap: wrap;
      gap: 4px;
      margin-top: 4px;
    }
    .react-chip {
      background: var(--gc-input-bg);
      border: 1px solid var(--gc-border);
      border-radius: 99px;
      padding: 1px 6px;
      font-size: 10.5px;
      cursor: pointer;
    }
    .react-chip.mine {
      border-color: var(--gc-link);
      background: color-mix(in srgb, var(--gc-accent) 18%, transparent);
    }

    /* Code blocks with live .json theme syntax highlighting */
    .code-wrap {
      margin: 5px 0;
      border-radius: 6px;
      border: 1px solid var(--gc-border);
      background: var(--gc-code-bg);
      overflow: hidden;
    }
    .code-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 3px 8px;
      border-bottom: 1px solid var(--gc-border);
      font-family: var(--gc-code-font);
      font-size: 10.5px;
      color: var(--gc-muted);
    }
    pre.code-body {
      margin: 0;
      padding: 8px 10px;
      overflow-x: auto;
      font-family: var(--gc-code-font);
      font-size: var(--gc-code-size);
      line-height: 1.5;
      color: var(--gc-syn-var);
    }
    code.inline-code {
      font-family: var(--gc-code-font);
      font-size: 0.92em;
      background: var(--gc-code-bg);
      padding: 1px 4px;
      border-radius: 3px;
    }
    .mention-tag {
      font-family: var(--gc-code-font);
      font-size: 0.92em;
      color: var(--gc-link);
      background: color-mix(in srgb, var(--gc-link) 14%, transparent);
      padding: 1px 4px;
      border-radius: 3px;
    }

    /* Syntax token spans */
    .syn-kw { color: var(--gc-syn-keyword); }
    .syn-str { color: var(--gc-syn-string); }
    .syn-num { color: var(--gc-syn-number); }
    .syn-com { color: var(--gc-syn-comment); font-style: italic; }
    .syn-fn { color: var(--gc-syn-func); }
    .syn-typ { color: var(--gc-syn-type); }
    .diff-add { color: var(--gc-added); background: color-mix(in srgb, var(--gc-added) 12%, transparent); display: block; }
    .diff-del { color: var(--gc-deleted); background: color-mix(in srgb, var(--gc-deleted) 12%, transparent); display: block; }

    /* Approval Card */
    .approval-card {
      border: 1px solid color-mix(in srgb, var(--gc-warn) 45%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-warn) 8%, var(--gc-input-bg));
      border-radius: 6px;
      padding: 9px 10px;
      font-size: 12px;
    }

    /* Status strip */
    .status-line {
      padding: 2px 12px;
      font-size: 11px;
      color: var(--gc-link);
      display: flex;
      justify-content: space-between;
      flex-shrink: 0;
    }

    /* Unified Bottom Composer matching Antigravity & Claude Code */
    .composer-outer {
      padding: 6px 10px 10px 10px;
      flex-shrink: 0;
    }
    .composer-box {
      position: relative;
      background: var(--gc-input-bg);
      border: 1px solid var(--gc-border);
      border-radius: 8px;
      padding: 7px 9px 6px 9px;
      transition: border-color 120ms ease;
    }
    .composer-box:focus-within {
      border-color: var(--vscode-focusBorder, var(--gc-link));
    }
    .composer-input {
      width: 100%;
      background: transparent;
      border: none;
      outline: none;
      resize: none;
      min-height: 22px;
      max-height: 110px;
      line-height: 1.45;
      color: var(--gc-input-fg);
    }
    .composer-input::placeholder {
      color: var(--vscode-input-placeholderForeground, var(--gc-muted));
    }
    .composer-foot {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      margin-top: 5px;
    }
    .chip-row {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 4px;
    }
    .model-chip {
      background: transparent;
      border: none;
      border-radius: 4px;
      padding: 2px 5px;
      font-size: 11px;
      color: var(--gc-muted);
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .model-chip:hover { background: var(--gc-hover); color: var(--gc-fg); }

    .send-circle {
      width: 24px;
      height: 24px;
      border-radius: 50%;
      border: none;
      background: var(--gc-accent);
      color: var(--gc-accent-fg);
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
    }
    .send-circle:disabled { opacity: 0.3; cursor: default; }

    .popup-menu {
      position: absolute;
      bottom: 100%;
      left: 6px;
      right: 6px;
      margin-bottom: 5px;
      background: var(--gc-bg);
      border: 1px solid var(--gc-border);
      border-radius: 6px;
      padding: 4px;
      box-shadow: 0 8px 24px rgba(0,0,0,0.35);
      z-index: 30;
    }
    .popup-item {
      display: flex;
      justify-content: space-between;
      width: 100%;
      background: transparent;
      border: none;
      padding: 5px 8px;
      border-radius: 4px;
      font-size: 11.5px;
      cursor: pointer;
      text-align: left;
    }
    .popup-item:hover, .popup-item.sel {
      background: var(--gc-hover);
    }

    .toast {
      padding: 5px 10px;
      font-size: 11.5px;
      background: color-mix(in srgb, var(--gc-deleted) 18%, var(--gc-input-bg));
      color: var(--gc-deleted);
      border-bottom: 1px solid var(--gc-border);
    }
    .channel-bar {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 8px;
      border-bottom: 1px solid var(--gc-border);
      overflow-x: auto;
      flex-shrink: 0;
    }
    .ch-tab {
      background: transparent;
      border: 1px solid transparent;
      color: var(--gc-muted);
      border-radius: 4px;
      padding: 2px 7px;
      font-size: 11px;
      cursor: pointer;
      white-space: nowrap;
    }
    .ch-tab:hover { background: var(--gc-hover); color: var(--gc-fg); }
    .ch-tab.active {
      background: color-mix(in srgb, var(--gc-accent) 18%, var(--gc-input-bg));
      border-color: color-mix(in srgb, var(--gc-accent) 40%, var(--gc-border));
      color: var(--gc-fg);
      font-weight: 600;
    }
    .tok-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      font-size: 10.5px;
      padding: 2px 7px;
      border-radius: 99px;
      border: 1px solid var(--gc-border);
      color: var(--gc-fg);
      background: var(--gc-input-bg);
      cursor: pointer;
    }
    .mini-bar {
      width: 34px;
      height: 5px;
      border-radius: 99px;
      background: color-mix(in srgb, var(--gc-border) 80%, transparent);
      overflow: hidden;
      display: inline-block;
    }
    .mini-fill {
      height: 100%;
      background: var(--gc-accent);
      border-radius: 99px;
      transition: width 160ms ease;
    }
    .agy-card {
      padding: 8px 10px;
      border-radius: 7px;
      border: 1px solid color-mix(in srgb, var(--gc-accent) 45%, var(--gc-border));
      background: color-mix(in srgb, var(--gc-accent) 8%, var(--gc-input-bg));
      margin-top: 8px;
    }
    .quota-row { margin-top: 6px; }
    .quota-bar {
      width: 100%;
      height: 6px;
      border-radius: 99px;
      background: color-mix(in srgb, var(--gc-border) 80%, transparent);
      overflow: hidden;
      margin-top: 3px;
    }
    .quota-fill {
      height: 100%;
      border-radius: 99px;
      background: var(--gc-accent);
      transition: width 180ms ease;
    }
    .quota-fill.warn { background: #e5a00d; }
    .quota-fill.crit { background: var(--gc-deleted, #f14c4c); }
    .att-strip {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      padding: 4px 0 6px 0;
    }
    .att-thumb-wrap {
      position: relative;
      display: inline-flex;
      border-radius: 6px;
      overflow: hidden;
      border: 1px solid var(--gc-border);
      background: var(--gc-code-bg);
    }
    .att-thumb-wrap img {
      width: 56px;
      height: 56px;
      object-fit: cover;
      display: block;
    }
    .att-rm {
      position: absolute;
      top: 2px;
      right: 2px;
      background: rgba(0,0,0,0.72);
      color: #fff;
      border: none;
      border-radius: 99px;
      width: 16px;
      height: 16px;
      font-size: 10px;
      cursor: pointer;
      line-height: 16px;
      padding: 0;
    }
    .msg-attachments {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 6px;
    }
    .msg-img {
      max-width: 240px;
      max-height: 180px;
      border-radius: 6px;
      border: 1px solid var(--gc-border);
      cursor: zoom-in;
      display: block;
    }
    .lightbox {
      position: fixed;
      inset: 0;
      background: rgba(0,0,0,0.84);
      z-index: 999;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 16px;
      cursor: zoom-out;
    }
    .lightbox img {
      max-width: 96%;
      max-height: 92%;
      border-radius: 8px;
      box-shadow: 0 12px 48px rgba(0,0,0,0.6);
    }
    .agy-svg {
      width: 14px;
      height: 14px;
      display: inline-block;
      vertical-align: -2px;
      flex-shrink: 0;
    }
    .drop-active {
      outline: 2px dashed var(--gc-accent);
      outline-offset: -4px;
    }
    .stream-card {
      padding: 6px 2px;
      border-left: 2px solid var(--gc-accent);
      padding-left: 9px;
      margin-top: 4px;
    }
    .stream-cursor {
      display: inline-block;
      width: 6px;
      height: 12px;
      background: var(--gc-accent);
      margin-left: 2px;
      vertical-align: -1px;
      animation: blink 1s steps(2, start) infinite;
    }
    @keyframes blink { to { visibility: hidden; } }
  </style>
</head>
<body>
  <div id="app" class="app"></div>

  <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();

    let state = {
      rooms: [],
      activeRoomKey: '',
      activeChannelId: 'general',
      soloMessages: [],
      tokenUsage: {
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        totalThinkingTokens: 0,
        totalTokens: 0,
        budgetTokens: 250000,
        percentUsed: 0,
        requestCount: 0,
        byModel: {},
        recent: [],
      },
      agyStatus: { installed: false, binaryPath: '', authenticated: false, quotas: [], checkedAt: '' },
      myUserId: '',
      localUser: { id: '', name: 'Developer', email: '', authProvider: 'local' },
      bundle: null,
      models: [],
      tunnel: { status: 'stopped', publicUrl: '', provider: '', error: '' },
      tunnelProvider: 'auto',
      inviteToken: '',
      sendWithEnter: true,
      hasGeminiKey: false,
      googleEmail: '',
      drawer: null, // null | 'invite' | 'models' | 'new' | 'join' | 'new-channel'
      replyTo: null,
      pendingAttachments: [],
      lightboxSrc: '',
      streaming: null, // { streamId, senderName, text, channelId }
      expandedTools: {},
      showPins: false,
      toast: '',
      draft: '',
      popupIdx: 0,
    };

    const AGY_ICON_SVG = '<svg class="agy-svg" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 2L14.9 9.1L22 12L14.9 14.9L12 22L9.1 14.9L2 12L9.1 9.1L12 2Z" fill="currentColor" opacity="0.95"/></svg>';

    function shortTok(n) {
      n = Number(n || 0);
      if (n >= 1000000) return (n / 1000000).toFixed(1) + 'M';
      if (n >= 1000) return (n / 1000).toFixed(1) + 'k';
      return String(n);
    }

    function compressImageFile(file) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('Could not read image.'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('Unsupported image format.'));
          img.onload = () => {
            const maxDim = 1280;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (w > maxDim || h > maxDim) {
              if (w >= h) { h = Math.round((h * maxDim) / w); w = maxDim; }
              else { w = Math.round((w * maxDim) / h); h = maxDim; }
            }
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, w);
            canvas.height = Math.max(1, h);
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            let dataUrl = canvas.toDataURL('image/webp', 0.84);
            let mimeType = 'image/webp';
            if (!dataUrl.startsWith('data:image/webp')) {
              dataUrl = canvas.toDataURL('image/jpeg', 0.84);
              mimeType = 'image/jpeg';
            }
            const base64 = dataUrl.split(',')[1] || '';
            if (base64.length > 900000) {
              dataUrl = canvas.toDataURL('image/jpeg', 0.65);
              mimeType = 'image/jpeg';
            }
            const finalB64 = dataUrl.split(',')[1] || '';
            resolve({
              id: 'att_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
              kind: 'image',
              name: file.name || 'screenshot.jpg',
              mimeType,
              dataBase64: finalB64,
              width: canvas.width,
              height: canvas.height,
            });
          };
          img.src = String(reader.result);
        };
        reader.readAsDataURL(file);
      });
    }

    async function addImageFiles(fileList) {
      const imgs = Array.from(fileList || []).filter((f) => f && /^image\//i.test(f.type));
      if (imgs.length === 0) return;
      for (const f of imgs) {
        if (state.pendingAttachments.length >= 4) {
          state.toast = 'Max 4 attachments per message.';
          break;
        }
        try {
          const att = await compressImageFile(f);
          state.pendingAttachments.push(att);
        } catch (err) {
          state.toast = err && err.message ? err.message : 'Failed to attach image.';
        }
      }
      render();
    }

    function esc(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function applyResolvedTheme(theme) {
      if (!theme) return;
      const root = document.documentElement;
      const c = theme.colors || {};
      const pick = (...keys) => {
        for (const k of keys) {
          if (c[k] && !/^#ffffff00$/i.test(c[k])) return c[k];
        }
        return '';
      };

      const bg = pick('sideBar.background', 'editor.background', 'panel.background');
      const fg = pick('sideBar.foreground', 'foreground', 'editor.foreground');
      const muted = pick('tab.inactiveForeground', 'input.placeholderForeground', 'editorLineNumber.foreground');
      const inputBg = pick('input.background', 'editorWidget.background');
      const border = pick('widget.border', 'editorGroup.border', 'panel.border');
      const accent = pick('material.primaryOverride', 'button.background', 'textLink.foreground');
      const accentFg = pick('button.foreground');

      if (bg) root.style.setProperty('--gc-bg', bg);
      if (fg) root.style.setProperty('--gc-fg', fg);
      if (muted) root.style.setProperty('--gc-muted', muted);
      if (inputBg) root.style.setProperty('--gc-input-bg', inputBg);
      if (border) root.style.setProperty('--gc-border', border);
      if (accent) root.style.setProperty('--gc-accent', accent);
      if (accentFg && !c['material.primaryOverride']) root.style.setProperty('--gc-accent-fg', accentFg);
      if (theme.fontFamily) root.style.setProperty('--gc-code-font', theme.fontFamily);
      if (theme.fontSize) root.style.setProperty('--gc-code-size', Math.max(11, theme.fontSize - 1) + 'px');

      if (theme.syntax) {
        root.style.setProperty('--gc-syn-keyword', theme.syntax.keyword);
        root.style.setProperty('--gc-syn-string', theme.syntax.string);
        root.style.setProperty('--gc-syn-number', theme.syntax.number);
        root.style.setProperty('--gc-syn-comment', theme.syntax.comment);
        root.style.setProperty('--gc-syn-func', theme.syntax.func);
        root.style.setProperty('--gc-syn-type', theme.syntax.type);
        root.style.setProperty('--gc-syn-var', theme.syntax.variable);
        root.style.setProperty('--gc-syn-op', theme.syntax.operator);
      }
    }

    function highlightCodeHtml(code, lang) {
      if (lang === 'diff' || /^(--- |\\+\\+\\+ |@@ )/m.test(code)) {
        return code
          .split('\\n')
          .map((ln) => {
            const safe = esc(ln);
            if (ln.startsWith('+') && !ln.startsWith('+++')) return '<span class="diff-add">' + safe + '</span>';
            if (ln.startsWith('-') && !ln.startsWith('---')) return '<span class="diff-del">' + safe + '</span>';
            return safe;
          })
          .join('\\n');
      }

      const tokenRe = /(\\/\\/.*$|#.*$|"(?:\\\\.|[^"\\\\])*"|'(?:\\\\.|[^'\\\\])*'|\`(?:\\\\.|[^\`\\\\])*\`|\\b(?:const|let|var|function|return|if|else|for|while|await|async|import|from|export|default|class|interface|type|struct|void|int|float|double|bool|auto|public|private|try|catch|throw|new|def|elif|None|True|False|fn|pub|mut|match|impl)\\b|\\b(?:string|number|boolean|uint32_t|uint8_t|size_t|Promise|Record|Array)\\b|\\b\\d+(?:\\.\\d+)?f?\\b|\\b[a-zA-Z_]\\w*(?=\\s*\\())/gm;

      let last = 0;
      let html = '';
      let m;
      while ((m = tokenRe.exec(code)) !== null) {
        html += esc(code.slice(last, m.index));
        const tok = m[0];
        if (tok.startsWith('//') || tok.startsWith('#')) {
          html += '<span class="syn-com">' + esc(tok) + '</span>';
        } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('\`')) {
          html += '<span class="syn-str">' + esc(tok) + '</span>';
        } else if (/^\\d/.test(tok)) {
          html += '<span class="syn-num">' + esc(tok) + '</span>';
        } else if (/^(string|number|boolean|uint32_t|uint8_t|size_t|Promise|Record|Array)$/.test(tok)) {
          html += '<span class="syn-typ">' + esc(tok) + '</span>';
        } else if (/^(const|let|var|function|return|if|else|for|while|await|async|import|from|export|default|class|interface|type|struct|void|int|float|double|bool|auto|public|private|try|catch|throw|new|def|elif|None|True|False|fn|pub|mut|match|impl)$/.test(tok)) {
          html += '<span class="syn-kw">' + esc(tok) + '</span>';
        } else {
          html += '<span class="syn-fn">' + esc(tok) + '</span>';
        }
        last = tokenRe.lastIndex;
      }
      html += esc(code.slice(last));
      return html;
    }

    function renderMarkdown(text) {
      const chunks = String(text || '').split(/(\`\`\`[\\s\\S]*?\`\`\`)/g);
      return chunks
        .map((chunk, idx) => {
          if (chunk.startsWith('\`\`\`') && chunk.endsWith('\`\`\`')) {
            const inner = chunk.slice(3, -3);
            const nl = inner.indexOf('\\n');
            const lang = nl >= 0 ? inner.slice(0, nl).trim() : '';
            const body = nl >= 0 ? inner.slice(nl + 1) : inner;
            const enc = encodeURIComponent(body);
            return (
              '<div class="code-wrap">' +
              '<div class="code-bar"><span>' + esc(lang || 'code') + '</span>' +
              '<span><button class="act-btn" data-action="insert-code" data-code="' + enc + '">Insert</button> ' +
              '<button class="act-btn" data-action="copy-code" data-code="' + enc + '">Copy</button></span></div>' +
              '<pre class="code-body"><code>' + highlightCodeHtml(body, lang) + '</code></pre>' +
              '</div>'
            );
          }

          return chunk
            .split('\\n')
            .map((line) => {
              const parts = line.split(/(\\*\\*.*?\\*\\*|\`[^\`]+\`|@[a-zA-Z0-9_-]+)/g);
              return (
                '<div>' +
                parts
                  .map((p) => {
                    if (p.startsWith('**') && p.endsWith('**')) return '<strong>' + esc(p.slice(2, -2)) + '</strong>';
                    if (p.startsWith('\`') && p.endsWith('\`')) return '<code class="inline-code">' + esc(p.slice(1, -1)) + '</code>';
                    if (/^@[a-zA-Z0-9_-]+$/.test(p)) return '<span class="mention-tag">' + esc(p) + '</span>';
                    return esc(p) || '&nbsp;';
                  })
                  .join('') +
                '</div>'
              );
            })
            .join('');
        })
        .join('');
    }

    function shortTime(iso) {
      try {
        return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      } catch {
        return '';
      }
    }

    const SLASH_LIST = [
      { cmd: '/invite', desc: 'Invite friends & public tunnel' },
      { cmd: '/models', desc: 'Attach AI models & Google auth' },
      { cmd: '/new', desc: 'Create a new Group Chat' },
      { cmd: '/join', desc: 'Join a friend’s Group Chat' },
      { cmd: '/folder', desc: 'Bind project folder to this GC' },
    ];

    function getAutocompleteItems() {
      const room = state.bundle?.room;
      const mMatch = state.draft.match(/(?:^|\\s)@([a-zA-Z0-9_-]*)$/);
      if (mMatch && room?.aiModels?.length) {
        const q = mMatch[1].toLowerCase();
        return room.aiModels
          .filter((m) => m.mention.toLowerCase().includes('@' + q) || m.label.toLowerCase().includes(q))
          .map((m) => ({ kind: 'mention', value: m.mention, label: m.label, right: m.mention }));
      }
      const sMatch = state.draft.match(/^\\/([a-z]*)$/i);
      if (sMatch) {
        const q = '/' + sMatch[1].toLowerCase();
        return SLASH_LIST.filter((s) => s.cmd.startsWith(q)).map((s) => ({
          kind: 'slash',
          value: s.cmd,
          label: s.cmd,
          right: s.desc,
        }));
      }
      return [];
    }

    function render() {
      const root = document.getElementById('app');
      const prevInput = document.getElementById('composer-textarea');
      const hadFocus = document.activeElement === prevInput;
      const selStart = prevInput ? prevInput.selectionStart : 0;

      const room = state.bundle?.room || null;
      const activeCh = state.activeChannelId || 'general';
      const isSolo = activeCh === 'solo';
      const rawMessages = isSolo
        ? (state.soloMessages || [])
        : (state.bundle?.messages || []).filter((m) => (m.channelId || 'general') === activeCh);
      const messages = rawMessages;
      const approvals = isSolo
        ? []
        : (state.bundle?.approvals || []).filter(
            (a) => a.status === 'pending' && (a.channelId || 'general') === activeCh,
          );
      const status = state.bundle?.status || { state: 'idle', detail: '' };
      const pinned = messages.filter((m) => m.pinned);
      const msgMap = Object.fromEntries(messages.map((m) => [m.id, m]));
      const totalTok = state.tokenUsage?.totalTokens || 0;

      let html = '';

      // Top bar
      html += '<div class="topbar">';
      html += '<div style="display:flex;align-items:center;gap:6px;min-width:0;">';
      if (state.rooms.length > 0) {
        html += '<select id="room-switcher" class="room-select" title="Switch Group Chat">';
        for (const r of state.rooms) {
          const sel = r.key === state.activeRoomKey ? 'selected' : '';
          const tag = r.kind === 'hosted' ? '' : ' (joined)';
          html += '<option value="' + esc(r.key) + '" ' + sel + '>#' + esc(r.name + tag) + '</option>';
        }
        html += '</select>';
      } else {
        html += '<span style="font-weight:600;font-size:12px;">Group Chat</span>';
      }

      if (room) {
        const online = Math.max(room.kind === 'hosted' ? 1 : 0, (room.onlineUserIds || []).length);
        html +=
          '<span class="online-pill"><span class="dot ' +
          (room.connected ? '' : 'off') +
          '"></span>' +
          online +
          '</span>';
      }
      // Smooth live streaming placeholder (patched directly via DOM on streamDelta!)
      html += '<div id="live-stream-slot">';
      if (state.streaming && state.streaming.channelId === activeCh && state.streaming.text) {
        html +=
          '<div class="stream-card"><div class="ai-header">' +
          AGY_ICON_SVG + ' <span>' + esc(state.streaming.senderName) + ' · streaming...</span></div>' +
          '<div id="live-stream-body">' + renderMarkdown(state.streaming.text) + '<span class="stream-cursor"></span></div></div>';
      }
      html += '</div>';
      html += '</div>';

      html += '<div class="icon-row">';
      if (room) {
        const firstAgyQ = (state.agyStatus?.quotas || []).find((q) => typeof q.remainingPercent === 'number');
        const pillPct = firstAgyQ ? Math.round(firstAgyQ.remainingPercent) : Math.round(state.tokenUsage?.percentUsed || 0);
        const pillLabel = firstAgyQ
          ? AGY_ICON_SVG + ' ' + pillPct + '%'
          : '⚡ ' + shortTok(totalTok) + ' (' + pillPct + '%)';
        html +=
          '<button class="tok-pill" data-action="toggle-drawer" data-drawer="models" title="Antigravity Plan Quota % & Token Usage">' +
          pillLabel +
          '<span class="mini-bar"><span class="mini-fill" style="width:' + Math.min(100, Math.max(0, pillPct)) + '%"></span></span>' +
          '</button>';
        html +=
          '<button class="tbtn ' +
          (state.drawer === 'invite' ? 'active' : '') +
          '" data-action="toggle-drawer" data-drawer="invite" title="Invite Friends & Go Public">Invite</button>';
        html +=
          '<button class="tbtn ' +
          (state.drawer === 'models' ? 'active' : '') +
          '" data-action="toggle-drawer" data-drawer="models" title="Antigravity, AI Models & Quota %">AI</button>';
      }
      html +=
        '<button class="tbtn ' +
        (state.drawer === 'new' ? 'active' : '') +
        '" data-action="toggle-drawer" data-drawer="new" title="New Group Chat">+ New</button>';
      html +=
        '<button class="tbtn ' +
        (state.drawer === 'join' ? 'active' : '') +
        '" data-action="toggle-drawer" data-drawer="join" title="Join Friend’s Group Chat">Join</button>';
      html += '</div></div>';

      // Project Sub-Group & Private Solo AI Channel Strip
      if (room) {
        const channels = Array.isArray(room.channels) && room.channels.length > 0
          ? room.channels
          : [{ id: 'general', name: 'general', kind: 'general' }];
        html += '<div class="channel-bar">';
        for (const ch of channels) {
          html +=
            '<button class="ch-tab ' +
            (activeCh === ch.id ? 'active' : '') +
            '" data-action="select-channel" data-cid="' +
            esc(ch.id) +
            '">#' +
            esc(ch.name) +
            '</button>';
        }
        html +=
          '<button class="ch-tab ' +
          (isSolo ? 'active' : '') +
          '" data-action="select-channel" data-cid="solo" title="Private Solo AI Chat (100% local, invisible to teammates)">🔒 Solo AI</button>';
        html +=
          '<button class="ch-tab" data-action="toggle-drawer" data-drawer="new-channel" title="Create Sub-Group inside this project">+ Sub-Group</button>';
        html += '</div>';
      }

      if (state.toast) {
        html += '<div class="toast">' + esc(state.toast) + '</div>';
      }

      if (state.drawer === 'new-channel' && room) {
        html +=
          '<div class="drawer">' +
          '<div class="drawer-head"><span>New Sub-Group in #' + esc(room.name) + '</span><button class="act-btn" data-action="close-drawer">✕</button></div>' +
          '<input id="new-ch-name" class="field" placeholder="Sub-group name (e.g. frontend, auth-team)" />' +
          '<div style="margin-top:8px;font-size:11px;font-weight:600;">Select Project Members:</div>' +
          '<div style="display:flex;flex-wrap:wrap;gap:8px;margin-top:4px;">';
        for (const mp of room.memberProfiles || []) {
          const isMe = mp.id === state.myUserId;
          html +=
            '<label class="muted" style="display:flex;align-items:center;gap:4px;cursor:pointer;">' +
            '<input type="checkbox" class="new-ch-member" value="' + esc(mp.id) + '" ' + (isMe ? 'checked disabled' : 'checked') + ' /> ' +
            esc(mp.name) + (isMe ? ' (you)' : '') + '</label>';
        }
        html +=
          '</div><div class="row" style="justify-content:flex-end;margin-top:8px;">' +
          '<button class="btn-primary" data-action="submit-new-channel">Create Sub-Group</button>' +
          '</div></div>';
      }

      // Drawers
      if (state.drawer === 'new') {
        html +=
          '<div class="drawer">' +
          '<div class="drawer-head"><span>Create Isolated Group Chat</span><button class="act-btn" data-action="close-drawer">✕</button></div>' +
          '<input id="new-room-name" class="field" placeholder="Group Chat name (e.g. proximity-core, frontend-team)" />' +
          '<div class="row" style="margin-top:8px;">' +
          '<label class="muted" style="display:flex;align-items:center;gap:5px;cursor:pointer;"><input type="checkbox" id="new-room-bind" checked /> Bind current VS Code workspace folder</label>' +
          '</div>' +
          '<div class="row" style="justify-content:flex-end;margin-top:8px;">' +
          '<button class="btn-primary" data-action="submit-new-room">Create GC</button>' +
          '</div></div>';
      } else if (state.drawer === 'join') {
        html +=
          '<div class="drawer">' +
          '<div class="drawer-head"><span>Join Friend’s Group Chat</span><button class="act-btn" data-action="close-drawer">✕</button></div>' +
          '<input id="join-token-input" class="field mono" placeholder="Paste wsvs1:... secure invite token" />' +
          '<div class="muted" style="margin-top:6px;">Connects independently — your existing Group Chats stay active and isolated.</div>' +
          '<div class="row" style="justify-content:flex-end;margin-top:8px;">' +
          '<button class="btn-primary" data-action="submit-join-room">Connect &amp; Join</button>' +
          '</div></div>';
      } else if (state.drawer === 'invite' && room) {
        const tunnelLive = state.tunnel?.status === 'running' && state.tunnel?.publicUrl;
        html +=
          '<div class="drawer">' +
          '<div class="drawer-head"><span>Invite Friends to #' + esc(room.name) + '</span><button class="act-btn" data-action="close-drawer">✕</button></div>' +
          '<div class="row">' +
          '<button class="btn-primary" style="flex:1;" data-action="copy-invite">Copy Secure Invite Token (wsvs1)</button>' +
          (room.kind === 'hosted'
            ? '<button class="btn-sec" data-action="rotate-invite" title="Invalidate old invite links">Rotate</button>'
            : '') +
          '</div>';

        if (room.kind === 'hosted') {
          const curProv = state.tunnelProvider || 'auto';
          html +=
            '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);">' +
            '<div class="row-between">' +
            '<div style="min-width:0;"><div style="font-weight:600;">Internet Tunnel (Different Wi-Fi)</div>' +
            '<div class="muted">' +
            (tunnelLive
              ? 'Live via <strong>' + esc(state.tunnel.provider) + '</strong> · auto-healed &amp; verified'
              : state.tunnel?.status === 'starting'
                ? 'Opening & verifying tunnel...'
                : 'Currently LAN-only · Click Go Live for remote friends') +
            '</div></div>' +
            '<button class="' +
            (tunnelLive ? 'btn-sec' : 'btn-primary') +
            '" data-action="toggle-tunnel">' +
            (tunnelLive ? 'Stop' : 'Go Live') +
            '</button></div>' +
            '<div class="row" style="margin-top:6px;">' +
            '<select id="tunnel-provider-select" class="field" style="font-size:11px;">' +
            '<option value="auto" ' + (curProv === 'auto' ? 'selected' : '') + '>Auto — Persistent Localtunnel + Watchdog (Fastest, Auto-Heals 503)</option>' +
            '<option value="serveo" ' + (curProv === 'serveo' ? 'selected' : '') + '>Serveo SSH (*.serveousercontent.com)</option>' +
            '<option value="cloudflared" ' + (curProv === 'cloudflared' ? 'selected' : '') + '>Cloudflared (*.trycloudflare.com)</option>' +
            '<option value="localtunnel" ' + (curProv === 'localtunnel' ? 'selected' : '') + '>Localtunnel (*.loca.lt)</option>' +
            '<option value="localhost.run" ' + (curProv === 'localhost.run' ? 'selected' : '') + '>localhost.run (*.lhr.life)</option>' +
            '</select></div></div>';

          if (state.tunnel?.error) {
            html += '<div class="muted" style="color:var(--gc-deleted);margin-top:4px;">' + esc(state.tunnel.error) + '</div>';
          }

          html +=
            '<div class="row-between" style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);">' +
            '<div style="min-width:0;"><div style="font-weight:600;">Bound Project Folder</div>' +
            '<div class="muted mono" style="overflow:hidden;text-overflow:ellipsis;">' +
            esc(room.folderPath || 'None (discussion-only GC)') +
            '</div></div>' +
            '<button class="btn-sec" data-action="bind-folder">Change...</button></div>';

          if (room.memberProfiles && room.memberProfiles.length > 1) {
            html += '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);"><div style="font-weight:600;margin-bottom:4px;">Members</div>';
            for (const mp of room.memberProfiles) {
              const isHost = mp.id === room.hostUserId;
              html +=
                '<div class="row-between"><span>' +
                esc(mp.name) +
                (isHost ? ' <span class="muted">(Host)</span>' : '') +
                '</span>' +
                (!isHost
                  ? '<button class="act-btn" style="color:var(--gc-deleted);" data-action="kick-member" data-uid="' +
                    esc(mp.id) +
                    '">Remove</button>'
                  : '') +
                '</div>';
            }
            html += '</div>';
          }
        }
        html += '</div>';
      } else if (state.drawer === 'models') {
        const agy = state.agyStatus || { installed: false, authenticated: false, quotas: [] };
        html +=
          '<div class="drawer">' +
          '<div class="drawer-head"><span>' + AGY_ICON_SVG + ' Antigravity, Google Auth &amp; Quota %</span><button class="act-btn" data-action="close-drawer">✕</button></div>' +
          '<div class="row">' +
          '<input id="profile-name-input" class="field" value="' + esc(state.localUser?.name || '') + '" placeholder="Your display name" />' +
          '<button class="btn-sec" data-action="save-profile">Save Name</button>' +
          '</div>';

        // Official Antigravity Subscription & Quota % Card
        html += '<div class="agy-card">';
        if (!agy.installed) {
          html +=
            '<div class="row-between"><span style="font-weight:600;">' + AGY_ICON_SVG + ' Google Antigravity Engine</span><span class="muted">Not installed</span></div>' +
            '<div class="muted" style="margin-top:3px;">Connect your Google AI Pro/Ultra subscription directly to use <strong>Gemini Neon, Carbon, Helium &amp; Orchestrator</strong> with live quota % (no free-key 429 walls).</div>' +
            '<div class="row" style="margin-top:7px;"><button class="btn-primary" data-action="setup-agy">Install &amp; Sign In Antigravity CLI</button></div>';
        } else if (!agy.authenticated) {
          html +=
            '<div class="row-between"><span style="font-weight:600;">' + AGY_ICON_SVG + ' Google Antigravity Engine</span><span class="muted">Sign-in needed</span></div>' +
            '<div class="muted" style="margin-top:3px;">Antigravity CLI detected. Sign in once with your Google account to unlock Neon, Carbon &amp; live quota %.</div>' +
            '<div class="row" style="margin-top:7px;"><button class="btn-primary" data-action="setup-agy">Sign In to Antigravity Account</button><button class="btn-sec" data-action="refresh-quota">Recheck</button></div>';
        } else {
          html +=
            '<div class="row-between"><span style="font-weight:600;">' + AGY_ICON_SVG + ' Antigravity Connected ✓</span><button class="act-btn" data-action="refresh-quota">Refresh Quota</button></div>';
          if (agy.quotas && agy.quotas.length > 0) {
            for (const q of agy.quotas) {
              const pct = typeof q.remainingPercent === 'number' ? q.remainingPercent : 100;
              const cls = pct <= 15 ? 'crit' : pct <= 35 ? 'warn' : '';
              html +=
                '<div class="quota-row">' +
                '<div class="row-between" style="font-size:11px;"><span>' + esc(q.label) + '</span><span class="muted">' + esc(q.detail) + '</span></div>' +
                '<div class="quota-bar"><div class="quota-fill ' + cls + '" style="width:' + Math.max(0, Math.min(100, pct)) + '%"></div></div>' +
                '</div>';
            }
          } else {
            html += '<div class="muted" style="margin-top:4px;">Signed in to Antigravity. Use @neon, @carbon, @helium, @hydrogen or @agy-orchestrator below.</div>';
          }
        }
        html += '</div>';

        html +=
          '<div class="row" style="flex-wrap:wrap;margin-top:8px;">' +
          '<button class="btn-sec" data-action="google-signin">' +
          (state.googleEmail ? 'Google: ' + esc(state.googleEmail) : 'Sign in with Google') +
          '</button>' +
          '<button class="btn-sec" data-action="github-signin">GitHub Identity</button>' +
          '<button class="btn-sec" data-action="set-gemini-key">' +
          (state.hasGeminiKey ? 'Update Gemini Key ✓' : 'Set Gemini API Key') +
          '</button>' +
          '</div>';

        if (room && room.kind === 'hosted') {
          html +=
            '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);">' +
            '<div class="row-between"><span style="font-weight:600;">Models for #' +
            esc(room.name) +
            '</span><label class="muted"><input type="checkbox" id="catchup-check" /> Read history on add</label></div>';

          for (const m of state.models) {
            const added = room.aiModels.some((x) => x.id === m.id);
            const icon = (m.provider === 'agy-cli' || m.provider === 'antigravity') ? AGY_ICON_SVG + ' ' : '';
            html +=
              '<div class="model-item">' +
              '<div style="min-width:0;"><div style="font-weight:600;">' +
              icon +
              esc(m.label) +
              ' <span class="mention-tag">' +
              esc(m.mention) +
              '</span></div><div class="muted">' +
              esc(m.note) +
              '</div></div>' +
              (added
                ? '<button class="btn-sec" data-action="remove-ai" data-mid="' + esc(m.id) + '">Added ✕</button>'
                : m.ready
                  ? '<button class="btn-primary" data-action="add-ai" data-mid="' + esc(m.id) + '">Add</button>'
                  : m.provider === 'agy-cli'
                    ? '<button class="btn-sec" data-action="setup-agy">Sign In</button>'
                    : '<button class="btn-sec" data-action="set-provider-key" data-prov="' + esc(m.provider) + '">Configure</button>') +
              '</div>';
          }
          html += '</div>';
        } else if (room) {
          html +=
            '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);">' +
            '<div style="font-weight:600;margin-bottom:4px;">Your Personal Models (Your Tokens Only)</div>' +
            '<div class="muted" style="margin-bottom:6px;">When you @mention a model here or chat in 🔒 Solo AI, it runs locally using YOUR own Antigravity / Google / Local credentials — never the Host’s tokens.</div>';
          for (const m of state.models) {
            const icon = (m.provider === 'agy-cli' || m.provider === 'antigravity') ? AGY_ICON_SVG + ' ' : '';
            html +=
              '<div class="model-item">' +
              '<div style="min-width:0;"><div style="font-weight:600;">' +
              icon +
              esc(m.label) +
              ' <span class="mention-tag">' +
              esc(m.mention) +
              '</span></div><div class="muted">' +
              esc(m.note) +
              '</div></div>' +
              (m.ready
                ? '<span class="muted">Ready ✓</span>'
                : m.provider === 'agy-cli'
                  ? '<button class="btn-sec" data-action="setup-agy">Sign In</button>'
                  : '<button class="btn-sec" data-action="set-provider-key" data-prov="' + esc(m.provider) + '">Configure</button>') +
              '</div>';
          }
          html += '</div>';
        }

        // Personal Token Budget % Dashboard
        const tu = state.tokenUsage || {
          totalPromptTokens: 0,
          totalCompletionTokens: 0,
          totalThinkingTokens: 0,
          totalTokens: 0,
          budgetTokens: 250000,
          percentUsed: 0,
          requestCount: 0,
          byModel: {},
        };
        const budPct = Math.max(0, Math.min(100, Number(tu.percentUsed || 0)));
        const budCls = budPct >= 85 ? 'crit' : budPct >= 60 ? 'warn' : '';
        html +=
          '<div style="margin-top:10px;padding-top:8px;border-top:1px solid var(--gc-border);">' +
          '<div class="row-between"><span style="font-weight:600;">Your Token Budget</span>' +
          '<span class="muted">' + shortTok(tu.totalTokens) + ' / ' + shortTok(tu.budgetTokens || 250000) + ' (<strong>' + budPct + '%</strong>) ' +
          '<button class="act-btn" data-action="reset-usage" title="Reset local token usage counter">Reset</button></span></div>' +
          '<div class="quota-bar"><div class="quota-fill ' + budCls + '" style="width:' + budPct + '%"></div></div>' +
          '<div class="muted" style="margin-top:4px;font-size:11px;">Input: ' +
          tu.totalPromptTokens.toLocaleString() +
          ' · Output: ' +
          tu.totalCompletionTokens.toLocaleString() +
          ' · Thinking: ' +
          (tu.totalThinkingTokens || 0).toLocaleString() +
          ' · ' +
          tu.requestCount +
          ' calls</div>';
        for (const [mName, stats] of Object.entries(tu.byModel || {})) {
          const share = tu.totalTokens > 0 ? Math.round((stats.total / tu.totalTokens) * 100) : 0;
          html +=
            '<div class="quota-row">' +
            '<div class="row-between muted" style="font-size:11px;"><span>' +
            esc(mName) +
            ' (' + stats.calls + 'x)</span><span>' +
            stats.total.toLocaleString() +
            ' tok (' + share + '%)</span></div>' +
            '<div class="quota-bar" style="height:4px;"><div class="quota-fill" style="width:' + share + '%"></div></div>' +
            '</div>';
        }
        html += '</div>';
        html += '</div>';
      }

      // Pinned drawer
      if (room && pinned.length > 0) {
        html +=
          '<div class="pins-bar">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;cursor:pointer;" data-action="toggle-pins">' +
          '<span>📌 ' + pinned.length + ' pinned</span><span>' + (state.showPins ? '▾' : '▸') + '</span></div>';
        if (state.showPins) {
          for (const pm of pinned) {
            html +=
              '<div class="row-between" style="margin-top:4px;"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><strong>' +
              esc(pm.senderName) +
              ':</strong> ' +
              esc(pm.content.slice(0, 90)) +
              '</span><button class="act-btn" data-action="pin-msg" data-id="' +
              esc(pm.id) +
              '">Unpin</button></div>';
          }
        }
        html += '</div>';
      }

      // Main Stream
      html += '<div id="msg-stream" class="stream">';
      if (!room) {
        html +=
          '<div class="empty-state">' +
          '<div class="empty-title">Multiplayer Coding Group Chats</div>' +
          '<div class="muted">Create isolated Group Chats for each project, invite friends across any network, and summon @gemini, @antigravity, or local LLMs together.</div>' +
          '<div class="row" style="justify-content:center;margin-top:12px;">' +
          '<button class="btn-primary" data-action="toggle-drawer" data-drawer="new">+ New Group Chat</button>' +
          '<button class="btn-sec" data-action="toggle-drawer" data-drawer="join">Join Friend</button>' +
          '</div></div>';
      } else if (messages.length === 0) {
        html +=
          '<div class="empty-state">' +
          '<div class="empty-title">#' + esc(room.name) + ' is ready</div>' +
          '<div class="muted">Click <strong>Invite</strong> to copy a secure token for teammates, or click <strong>AI</strong> to attach Gemini, Antigravity, or Local LLMs.</div>' +
          '</div>';
      } else {
        for (const msg of messages) {
          if (msg.senderType === 'system') {
            html += '<div class="msg-sys">' + renderMarkdown(msg.content) + '</div>';
            continue;
          }

          const reactions = Object.entries(msg.reactions || {}).filter(([, arr]) => arr.length > 0);
          const reactHtml = reactions.length
            ? '<div class="reactions">' +
              reactions
                .map(
                  ([em, arr]) =>
                    '<button class="react-chip ' +
                    (arr.includes(state.myUserId) ? 'mine' : '') +
                    '" data-action="react-msg" data-id="' +
                    esc(msg.id) +
                    '" data-emoji="' +
                    esc(em) +
                    '">' +
                    esc(em) +
                    ' ' +
                    arr.length +
                    '</button>',
                )
                .join('') +
              '</div>'
            : '';

          if (msg.senderType === 'ai') {
            const tools = msg.toolEvents || [];
            const open = Boolean(state.expandedTools[msg.id]);
            const artId = tools.find((t) => t.artifactId)?.artifactId || '';

            const billingBadge =
              msg.billedToUserName || msg.tokenUsage
                ? ' · <span class="muted">' +
                  (msg.billedToUserName ? 'billed: ' + esc(msg.billedToUserName) : '') +
                  (msg.tokenUsage && msg.tokenUsage.totalTokens
                    ? (msg.billedToUserName ? ' · ' : '') + msg.tokenUsage.totalTokens.toLocaleString() + ' tok'
                    : '') +
                  '</span>'
                : '';

            html += '<div class="msg-ai">';
            if (tools.length > 0) {
              html +=
                '<div class="ai-header" data-action="toggle-tools" data-id="' +
                esc(msg.id) +
                '"><span>' +
                esc(msg.senderName) +
                ' · Worked with ' +
                tools.length +
                ' ' +
                (tools.length === 1 ? 'tool' : 'tools') +
                ' ' +
                (open ? '▾' : '▸') +
                billingBadge +
                '</span></div>';
              if (open) {
                html +=
                  '<div class="tool-list">' +
                  tools
                    .map((t) => '<div>' + (t.ok ? '● ' : '✕ ') + esc(t.tool) + (t.targetName ? ' [' + esc(t.targetName) + ']' : '') + '</div>')
                    .join('') +
                  '</div>';
              }
            } else {
              html += '<div class="ai-header"><span>' + esc(msg.senderName) + billingBadge + '</span></div>';
            }

            html += '<div>' + renderMarkdown(msg.content) + '</div>';

            if (artId && room.kind === 'hosted') {
              html +=
                '<div class="diff-strip"><span>Workspace output recorded</span>' +
                '<button class="btn-sec" data-action="open-artifact" data-art="' +
                esc(artId) +
                '">Review in VS Code</button></div>';
            }

            html += reactHtml;
            html +=
              '<div class="msg-actions">' +
              '<button class="act-btn" data-action="react-msg" data-id="' + esc(msg.id) + '" data-emoji="👍">👍</button>' +
              '<button class="act-btn" data-action="react-msg" data-id="' + esc(msg.id) + '" data-emoji="🔥">🔥</button>' +
              '<button class="act-btn" data-action="reply-msg" data-id="' + esc(msg.id) + '">Reply</button>' +
              '<button class="act-btn" data-action="pin-msg" data-id="' + esc(msg.id) + '">' + (msg.pinned ? 'Unpin' : 'Pin') + '</button>' +
              '<button class="act-btn" data-action="copy-msg" data-id="' + esc(msg.id) + '">Copy</button>' +
              '<span style="margin-left:auto;">' + shortTime(msg.createdAt) + '</span>' +
              '</div></div>';
            continue;
          }

          // Human message
          const isMe = msg.senderId === state.myUserId;
          const isHost = msg.senderId === room.hostUserId;
          const replied = msg.replyToId ? msgMap[msg.replyToId] : null;

          html += '<div class="msg-human ' + (isMe ? 'me' : '') + '">';
          if (!isMe) {
            html +=
              '<div class="msg-meta"><strong>' +
              esc(msg.senderName) +
              '</strong>' +
              (isHost ? '<span>host</span>' : '') +
              '<span>' +
              shortTime(msg.createdAt) +
              '</span></div>';
          }
          html += '<div class="bubble">';
          if (replied) {
            html +=
              '<div class="reply-quote"><strong>' +
              esc(replied.senderName) +
              ':</strong> ' +
              esc(replied.content.slice(0, 75)) +
              '</div>';
          }
          html += renderMarkdown(msg.content);
          if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
            html += '<div class="msg-attachments">';
            for (const att of msg.attachments) {
              if (att.kind === 'image' && att.dataBase64) {
                const src = 'data:' + esc(att.mimeType) + ';base64,' + att.dataBase64;
                html += '<img class="msg-img" src="' + src + '" alt="' + esc(att.name || 'image') + '" data-action="zoom-img" />';
              }
            }
            html += '</div>';
          }
          html += '</div>';
          html += reactHtml;
          html +=
            '<div class="msg-actions">' +
            '<button class="act-btn" data-action="react-msg" data-id="' + esc(msg.id) + '" data-emoji="👍">👍</button>' +
            '<button class="act-btn" data-action="react-msg" data-id="' + esc(msg.id) + '" data-emoji="🚀">🚀</button>' +
            '<button class="act-btn" data-action="reply-msg" data-id="' + esc(msg.id) + '">Reply</button>' +
            '<button class="act-btn" data-action="pin-msg" data-id="' + esc(msg.id) + '">' + (msg.pinned ? 'Unpin' : 'Pin') + '</button>' +
            '<button class="act-btn" data-action="handoff-agy" data-id="' + esc(msg.id) + '" title="Send prompt to Antigravity Panel">→ AGY</button>' +
            (isMe ? '<span>' + shortTime(msg.createdAt) + '</span>' : '') +
            '</div></div>';
        }

        // Pending Approvals (Host OR Target Peer on their own machine!)
        for (const appr of approvals) {
          const canApprove = appr.targetUserId === state.myUserId;
          html +=
            '<div class="approval-card">' +
            '<div><strong>' + esc(appr.modelLabel) + '</strong> wants to run <code class="inline-code">' + esc(appr.toolName) + '</code> <span class="muted">(requested by ' + esc(appr.triggeredByName) + ')</span></div>' +
            (appr.previewDiff
              ? '<div class="code-wrap" style="margin-top:6px;"><pre class="code-body" style="max-height:150px;"><code>' +
                highlightCodeHtml(appr.previewDiff, 'diff') +
                '</code></pre></div>'
              : '') +
            '<div class="row" style="margin-top:7px;">' +
            (canApprove
              ? '<button class="btn-primary" data-action="decide-approval" data-id="' + esc(appr.id) + '" data-dec="approved">Approve</button>' +
                '<button class="btn-sec" data-action="preview-approval-diff" data-id="' + esc(appr.id) + '">VS Code Diff</button>' +
                '<button class="btn-sec" data-action="decide-approval" data-id="' + esc(appr.id) + '" data-dec="denied">Deny</button>'
              : '<span class="muted">Waiting for Host (' + esc(appr.targetName) + ') to approve...</span>') +
            '</div></div>';
        }
      }
      // Smooth live streaming placeholder (patched directly via DOM on streamDelta!)
      html += '<div id="live-stream-slot">';
      if (state.streaming && state.streaming.channelId === activeCh && state.streaming.text) {
        html +=
          '<div class="stream-card"><div class="ai-header">' +
          AGY_ICON_SVG + ' <span>' + esc(state.streaming.senderName) + ' · streaming...</span></div>' +
          '<div id="live-stream-body">' + renderMarkdown(state.streaming.text) + '<span class="stream-cursor"></span></div></div>';
      }
      html += '</div>';
      html += '</div>';

      // Status strip
      if (status.state !== 'idle') {
        html += '<div class="status-line"><span>⟳ ' + esc(status.detail || 'Working...') + '</span></div>';
      }

      // Composer
      if (room) {
        const acItems = getAutocompleteItems();
        html += '<div class="composer-outer"><div class="composer-box">';

        if (acItems.length > 0) {
          html += '<div class="popup-menu">';
          acItems.forEach((it, idx) => {
            html +=
              '<button class="popup-item ' +
              (idx === state.popupIdx ? 'sel' : '') +
              '" data-action="pick-ac" data-kind="' +
              esc(it.kind) +
              '" data-val="' +
              esc(it.value) +
              '"><span>' +
              esc(it.label) +
              '</span><span class="muted mono">' +
              esc(it.right) +
              '</span></button>';
          });
          html += '</div>';
        }

        if (state.replyTo) {
          html +=
            '<div class="reply-quote" style="display:flex;justify-content:space-between;align-items:center;">' +
            '<span>Replying to <strong>' + esc(state.replyTo.senderName) + '</strong></span>' +
            '<button class="act-btn" data-action="cancel-reply">✕</button></div>';
        }

        if (state.pendingAttachments.length > 0) {
          html += '<div class="att-strip">';
          state.pendingAttachments.forEach((att, idx) => {
            const src = 'data:' + esc(att.mimeType) + ';base64,' + att.dataBase64;
            html +=
              '<div class="att-thumb-wrap"><img src="' + src + '" alt="' + esc(att.name) + '" />' +
              '<button class="att-rm" data-action="rm-att" data-idx="' + idx + '" title="Remove">×</button></div>';
          });
          html += '</div>';
        }

        html +=
          '<input id="file-input" type="file" accept="image/*" multiple style="display:none" />' +
          '<textarea id="composer-textarea" class="composer-input" rows="1" placeholder="Ask teammates, paste image (Ctrl+V), @ to mention AI, / for actions">' +
          esc(state.draft) +
          '</textarea>';

        html += '<div class="composer-foot"><div class="chip-row">';
        html +=
          '<button class="model-chip" data-action="pick-image" title="Attach screenshot or image (or paste with Ctrl+V)">📎 Image</button>' +
          '<button class="model-chip" data-action="attach-selection" title="Insert active VS Code editor selection">+ Selection</button>';
        for (const m of room.aiModels || []) {
          html +=
            '<button class="model-chip" data-action="insert-mention" data-mention="' +
            esc(m.mention) +
            '"><span class="dot"></span>' +
            esc(m.label) +
            '</button>';
        }
        html += '</div>';

        html +=
          '<button class="send-circle" data-action="send-msg" ' +
          ((state.draft.trim() || state.pendingAttachments.length > 0) ? '' : 'disabled') +
          ' title="Send">↑</button>';
        html += '</div></div></div>';
      }

      if (state.lightboxSrc) {
        html +=
          '<div class="lightbox" data-action="close-lightbox"><img src="' +
          esc(state.lightboxSrc) +
          '" alt="Preview" /></div>';
      }

      root.innerHTML = html;

      const stream = document.getElementById('msg-stream');
      if (stream) stream.scrollTop = stream.scrollHeight;

      const nextInput = document.getElementById('composer-textarea');
      if (nextInput && hadFocus) {
        nextInput.focus();
        nextInput.setSelectionRange(selStart, selStart);
      }
    }

    function applyAcSelection(kind, val) {
      if (kind === 'mention') {
        state.draft = state.draft.replace(/(?:^|\\s)@[a-zA-Z0-9_-]*$/, (m) => (m.startsWith(' ') ? ' ' : '') + val + ' ');
        state.popupIdx = 0;
        render();
        document.getElementById('composer-textarea')?.focus();
      } else if (kind === 'slash') {
        state.draft = '';
        state.popupIdx = 0;
        if (val === '/invite') state.drawer = 'invite';
        else if (val === '/models') state.drawer = 'models';
        else if (val === '/new') state.drawer = 'new';
        else if (val === '/join') state.drawer = 'join';
        else if (val === '/folder') vscode.postMessage({ type: 'bindFolder' });
        render();
      }
    }

    function sendCurrentDraft() {
      const text = state.draft.trim();
      const atts = state.pendingAttachments.slice();
      if (!text && atts.length === 0) return;
      const slash = SLASH_LIST.find((s) => s.cmd === text.toLowerCase());
      if (slash && atts.length === 0) {
        applyAcSelection('slash', slash.cmd);
        return;
      }
      vscode.postMessage({
        type: 'sendMessage',
        channelId: state.activeChannelId || 'general',
        content: text,
        attachments: atts,
        replyToId: state.replyTo ? state.replyTo.id : null,
      });
      state.draft = '';
      state.pendingAttachments = [];
      state.replyTo = null;
      render();
    }

    document.addEventListener('change', (e) => {
      if (e.target && e.target.id === 'room-switcher') {
        vscode.postMessage({ type: 'selectRoom', roomKey: e.target.value });
      } else if (e.target && e.target.id === 'tunnel-provider-select') {
        state.tunnelProvider = e.target.value;
        if (state.tunnel?.status === 'running') {
          vscode.postMessage({ type: 'setTunnelProvider', provider: state.tunnelProvider });
        }
      } else if (e.target && e.target.id === 'file-input') {
        addImageFiles(e.target.files);
        e.target.value = '';
      }
    });

    document.addEventListener('paste', (e) => {
      const items = e.clipboardData && e.clipboardData.items ? Array.from(e.clipboardData.items) : [];
      const imgFiles = items
        .filter((it) => it.type && /^image\//i.test(it.type))
        .map((it) => it.getAsFile())
        .filter(Boolean);
      if (imgFiles.length > 0) {
        e.preventDefault();
        addImageFiles(imgFiles);
      }
    });

    document.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        document.getElementById('app')?.classList.add('drop-active');
      }
    });
    document.addEventListener('dragleave', (e) => {
      if (!e.relatedTarget) document.getElementById('app')?.classList.remove('drop-active');
    });
    document.addEventListener('drop', (e) => {
      document.getElementById('app')?.classList.remove('drop-active');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        e.preventDefault();
        addImageFiles(e.dataTransfer.files);
      }
    });

    document.addEventListener('input', (e) => {
      if (e.target && e.target.id === 'composer-textarea') {
        state.draft = e.target.value;
        state.popupIdx = 0;
        const sendBtn = document.querySelector('[data-action="send-msg"]');
        if (sendBtn) sendBtn.disabled = !state.draft.trim();
        // Only full re-render if autocomplete state toggles
        if (/(?:^|\\s)@[a-zA-Z0-9_-]*$/.test(state.draft) || /^\\/[a-z]*$/i.test(state.draft)) {
          render();
        }
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.target && e.target.id === 'composer-textarea') {
        const items = getAutocompleteItems();
        if (items.length > 0) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            state.popupIdx = (state.popupIdx + 1) % items.length;
            render();
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            state.popupIdx = (state.popupIdx - 1 + items.length) % items.length;
            render();
            return;
          }
          if (e.key === 'Tab' || e.key === 'Enter') {
            e.preventDefault();
            const picked = items[state.popupIdx] || items[0];
            applyAcSelection(picked.kind, picked.value);
            return;
          }
        }
        const shouldSend = state.sendWithEnter
          ? e.key === 'Enter' && !e.shiftKey
          : e.key === 'Enter' && (e.ctrlKey || e.metaKey);
        if (shouldSend) {
          e.preventDefault();
          sendCurrentDraft();
        }
      }
    });

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const act = btn.dataset.action;

      if (act === 'toggle-drawer') {
        const target = btn.dataset.drawer;
        state.drawer = state.drawer === target ? null : target;
        if (state.drawer === 'models') vscode.postMessage({ type: 'refreshModels' });
        render();
      } else if (act === 'close-drawer') {
        state.drawer = null;
        render();
      } else if (act === 'select-channel') {
        state.activeChannelId = btn.dataset.cid || 'general';
        vscode.postMessage({ type: 'selectChannel', channelId: state.activeChannelId });
        render();
      } else if (act === 'submit-new-channel') {
        const name = document.getElementById('new-ch-name')?.value || '';
        const memberIds = Array.from(document.querySelectorAll('.new-ch-member:checked')).map((el) => el.value);
        if (name.trim()) {
          vscode.postMessage({ type: 'createChannel', name: name.trim(), memberIds });
          state.drawer = null;
        }
      } else if (act === 'submit-new-room') {
        const name = document.getElementById('new-room-name')?.value || '';
        const bindCurrent = Boolean(document.getElementById('new-room-bind')?.checked);
        if (name.trim()) {
          vscode.postMessage({ type: 'createRoom', name: name.trim(), bindCurrent });
          state.drawer = null;
        }
      } else if (act === 'submit-join-room') {
        const tok = document.getElementById('join-token-input')?.value || '';
        if (tok.trim()) {
          vscode.postMessage({ type: 'joinRoom', token: tok.trim() });
          state.drawer = null;
        }
      } else if (act === 'copy-invite') {
        vscode.postMessage({ type: 'copyInvite' });
      } else if (act === 'rotate-invite') {
        vscode.postMessage({ type: 'rotateInvite' });
      } else if (act === 'toggle-tunnel') {
        vscode.postMessage({ type: 'toggleTunnel', provider: state.tunnelProvider || 'auto' });
      } else if (act === 'setup-agy') {
        vscode.postMessage({ type: 'installOrLoginAgy' });
      } else if (act === 'refresh-quota') {
        vscode.postMessage({ type: 'refreshQuota' });
      } else if (act === 'reset-usage') {
        vscode.postMessage({ type: 'resetTokenUsage' });
      } else if (act === 'pick-image') {
        document.getElementById('file-input')?.click();
      } else if (act === 'rm-att') {
        const idx = Number(btn.dataset.idx);
        state.pendingAttachments.splice(idx, 1);
        render();
      } else if (act === 'zoom-img') {
        state.lightboxSrc = btn.getAttribute('src') || '';
        render();
      } else if (act === 'close-lightbox') {
        state.lightboxSrc = '';
        render();
      } else if (act === 'bind-folder') {
        vscode.postMessage({ type: 'bindFolder' });
      } else if (act === 'kick-member') {
        vscode.postMessage({ type: 'kickMember', userId: btn.dataset.uid });
      } else if (act === 'save-profile') {
        const name = document.getElementById('profile-name-input')?.value || '';
        if (name.trim()) vscode.postMessage({ type: 'updateProfileName', name: name.trim() });
      } else if (act === 'google-signin') {
        vscode.postMessage({ type: 'googleSignIn' });
      } else if (act === 'github-signin') {
        vscode.postMessage({ type: 'githubSignIn' });
      } else if (act === 'set-gemini-key') {
        vscode.postMessage({ type: 'promptApiKey', provider: 'gemini' });
      } else if (act === 'set-provider-key') {
        vscode.postMessage({ type: 'promptApiKey', provider: btn.dataset.prov });
      } else if (act === 'add-ai') {
        const catchUp = Boolean(document.getElementById('catchup-check')?.checked);
        vscode.postMessage({ type: 'addAi', modelId: btn.dataset.mid, catchUp });
      } else if (act === 'remove-ai') {
        vscode.postMessage({ type: 'removeAi', modelId: btn.dataset.mid });
      } else if (act === 'send-msg') {
        sendCurrentDraft();
      } else if (act === 'insert-mention') {
        const m = btn.dataset.mention;
        state.draft = state.draft ? m + ' ' + state.draft : m + ' ';
        render();
        document.getElementById('composer-textarea')?.focus();
      } else if (act === 'attach-selection') {
        vscode.postMessage({ type: 'requestEditorSelection' });
      } else if (act === 'pick-ac') {
        applyAcSelection(btn.dataset.kind, btn.dataset.val);
      } else if (act === 'react-msg') {
        vscode.postMessage({ type: 'toggleReaction', messageId: btn.dataset.id, emoji: btn.dataset.emoji });
      } else if (act === 'pin-msg') {
        vscode.postMessage({ type: 'togglePin', messageId: btn.dataset.id });
      } else if (act === 'toggle-pins') {
        state.showPins = !state.showPins;
        render();
      } else if (act === 'reply-msg') {
        const msg = (state.bundle?.messages || []).find((m) => m.id === btn.dataset.id);
        if (msg) {
          state.replyTo = msg;
          render();
          document.getElementById('composer-textarea')?.focus();
        }
      } else if (act === 'cancel-reply') {
        state.replyTo = null;
        render();
      } else if (act === 'copy-msg') {
        const msg = (state.bundle?.messages || []).find((m) => m.id === btn.dataset.id);
        if (msg) vscode.postMessage({ type: 'copyText', text: msg.content });
      } else if (act === 'copy-code') {
        vscode.postMessage({ type: 'copyText', text: decodeURIComponent(btn.dataset.code || '') });
      } else if (act === 'insert-code') {
        vscode.postMessage({ type: 'insertIntoEditor', text: decodeURIComponent(btn.dataset.code || '') });
      } else if (act === 'toggle-tools') {
        const id = btn.dataset.id;
        state.expandedTools[id] = !state.expandedTools[id];
        render();
      } else if (act === 'open-artifact') {
        vscode.postMessage({ type: 'openArtifactInVsCode', artifactId: btn.dataset.art });
      } else if (act === 'decide-approval') {
        vscode.postMessage({ type: 'decideApproval', approvalId: btn.dataset.id, decision: btn.dataset.dec });
      } else if (act === 'preview-approval-diff') {
        vscode.postMessage({ type: 'previewApprovalDiff', approvalId: btn.dataset.id });
      } else if (act === 'handoff-agy') {
        const msg = (state.bundle?.messages || []).find((m) => m.id === btn.dataset.id);
        if (msg) vscode.postMessage({ type: 'handoffToAntigravity', text: msg.content });
      }
    });

    window.addEventListener('message', (event) => {
      const msg = event.data;
      if (!msg) return;
      if (msg.type === 'theme') {
        applyResolvedTheme(msg.theme);
      } else if (msg.type === 'state') {
        state = { ...state, ...msg.payload, toast: '' };
        render();
      } else if (msg.type === 'streamDelta') {
        const p = msg.payload || {};
        if (p.done) {
          state.streaming = null;
          const slot = document.getElementById('live-stream-slot');
          if (slot) slot.innerHTML = '';
        } else if ((p.channelId || 'general') === (state.activeChannelId || 'general')) {
          state.streaming = { streamId: p.streamId, senderName: p.senderName || 'AI', text: p.text || '', channelId: p.channelId || 'general' };
          const slot = document.getElementById('live-stream-slot');
          if (slot) {
            slot.innerHTML =
              '<div class="stream-card"><div class="ai-header">' +
              AGY_ICON_SVG + ' <span>' + esc(state.streaming.senderName) + ' · streaming...</span></div>' +
              '<div id="live-stream-body">' + renderMarkdown(state.streaming.text) + '<span class="stream-cursor"></span></div></div>';
            const stream = document.getElementById('msg-stream');
            if (stream) stream.scrollTop = stream.scrollHeight;
          }
        }
      } else if (msg.type === 'appendDraft') {
        state.draft = state.draft ? state.draft + '\\n' + msg.text : msg.text;
        render();
        document.getElementById('composer-textarea')?.focus();
      } else if (msg.type === 'toast') {
        state.toast = msg.message || '';
        render();
        setTimeout(() => {
          if (state.toast === msg.message) {
            state.toast = '';
            render();
          }
        }, 4500);
      }
    });

    vscode.postMessage({ type: 'ready' });
  </script>
</body>
</html>`;
}
