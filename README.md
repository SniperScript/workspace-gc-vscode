# Workspace for VS Code (`workspace-gc`)

[![Official Website](https://img.shields.io/badge/Website-workspacecoding.vercel.app-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://workspacecoding.vercel.app/)
[![Latest Release](https://img.shields.io/github/v/release/SniperScript/workspace-gc-vscode?style=for-the-badge&color=34d399)](https://github.com/SniperScript/workspace-gc-vscode/releases/latest)
[![License: MIT](https://img.shields.io/badge/License-MIT-a78bfa?style=for-the-badge)](https://opensource.org/licenses/MIT)

**Official Website & Live Interactive Preview:** **[https://workspacecoding.vercel.app/](https://workspacecoding.vercel.app/)**

Cyberproof **multiuser coding** group chats and **Shared Local AI** built natively inside **VS Code** — seamlessly aligned 1:1 with your active VS Code `.json` color theme, `settings.json` overrides, and editor typography.

---

## Key Capabilities

- **Shared Local AI & Antigravity Models:**
  - Host a room and share your running **Local AI** server (Ollama, LM Studio, `llama-server`, or OpenAI-compatible endpoints) with teammates at **$0 token cost** using real NDJSON streaming and automatic HTTP 400 fallback.
  - Combine shared Local AI with personal **Antigravity** (inline model & reasoning effort picker + live quota ring), Google Gemini, Claude, and `vscode.lm` models, plus 1-hop `@model` delegation and private zero-log **`#solo`** AI mode.
- **Host-Offline Continuity & Automatic Co-Host Failover:**
  - Joined rooms persist permanently across VS Code restarts with atomic `.bak` crash recovery.
  - When the Host closes VS Code or goes offline, online members deterministically elect an active **Co-Host** so live chat, AI models, and file sync continue uninterrupted — queuing offline messages and edits for zero-duplicate reconciliation via `clientMsgId`.
- **Smart 3-Way File Merge & Conflict Guard:**
  - Non-overlapping concurrent edits auto-merge cleanly via line-level LCS diffing (with UTF-8 BOM normalization).
  - True line clashes never overwrite your local disk copy — Workspace preserves your file and opens VS Code's native diff resolver (`Keep Mine` / `Accept Team`).
- **1-Click AI Checkpoints & Shared `/run` Terminal Cards:**
  - Every AI file edit automatically captures a compact pre-state snapshot under `.workspace-checkpoints/` with 1-click **View Diff** and byte-for-byte **Rollback** across all connected peers.
  - Stream live `/run` build and test output directly into chat with 1-click **Ask AI to Fix** on non-zero exits.
- **Live Collaborator Gutter Cursors, Follow Mode & `Ctrl+Shift+G`:**
  - 6-color teammate line highlights directly in your editor gutter and 1-click **Follow Teammate** across files.
  - Press `Ctrl+Shift+G` or `Ctrl+Shift+E` to send selected code ranges and compiler diagnostics to chat with **Jump / Diff / Apply** actions.
- **WhatsApp-Style Sub-Groups, Mission Board, Polls & `/recap`:**
  - Spin up `#sub-groups`, assign **Shared Mission Board** tasks to teammates or AI agents, run live **Team Polls**, track unread notifications, and run `/recap` (or `/recap ai`) for a private catch-up digest.
- **Native Secondary Side Bar + 1:1 Theme Sync:**
  - Lives natively in VS Code's **Secondary Side Bar** alongside a **`GROUP CHATS`** Explorer tree and dedicated Editor Tab pop-out, reading your active VS Code `.json` theme for seamless visual integration.
- **Cyberproof Security & Built-In Auto-Updater:**
  - 256-bit `wsvs1:...` capability invites verified with `crypto.timingSafeEqual`, room-scoped `HMAC-SHA256` tokens (HTTP 403 cross-room isolation), instant invite rotation & member kick, and `fs.realpathSync` symlink-escape-proof workspace jail blocking `.env` and private keys.
  - 1-click **Go Live** verified HTTPS tunnels (`cloudflared`, `serveo`, `localhost.run`) and built-in GitHub Releases auto-updater.

---

## Quick Install (60 Seconds)

Download the latest `.vsix` from the **[Official Website](https://workspacecoding.vercel.app/)** or **[GitHub Releases](https://github.com/SniperScript/workspace-gc-vscode/releases/latest)**, or run a one-liner:

### Windows (PowerShell)
```powershell
Invoke-WebRequest -Uri "https://github.com/SniperScript/workspace-gc-vscode/releases/download/v1.0.2/workspace-gc-1.0.2.vsix" -OutFile "$env:TEMP\workspace-gc.vsix"; code --install-extension "$env:TEMP\workspace-gc.vsix" --force
```

### macOS / Linux
```bash
curl -fSL "https://github.com/SniperScript/workspace-gc-vscode/releases/download/v1.0.2/workspace-gc-1.0.2.vsix" -o /tmp/workspace-gc.vsix && code --install-extension /tmp/workspace-gc.vsix --force
```

---

## Build & Test From Source

```bash
npm install
npm run typecheck
npm test
npm run package
code --install-extension workspace-gc-1.0.2.vsix --force
```

---

## Links

- **Official Website:** [https://workspacecoding.vercel.app/](https://workspacecoding.vercel.app/)
- **Releases & Changelog:** [https://github.com/SniperScript/workspace-gc-vscode/releases](https://github.com/SniperScript/workspace-gc-vscode/releases)
- **Website Repository:** [https://github.com/BlulightningXD/workspace-gc-website](https://github.com/BlulightningXD/workspace-gc-website)
