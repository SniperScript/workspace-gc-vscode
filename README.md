# Workspace Group Chat (`workspace-gc`)

Cyberproof multiplayer coding Group Chats directly inside **VS Code** — seamlessly aligned with your active VS Code `.json` color theme, `settings.json` overrides, and editor typography.

## Key Capabilities

- **Native Secondary Side Bar + Left Explorer Integration:**
  - Sits right alongside **Antigravity** in VS Code's **Secondary Side Bar** (`Group Chat` tab).
  - Includes a **`GROUP CHATS`** tree in the left **Explorer** view and supports popping out any Group Chat into its own dedicated Editor Tab (`Group Chat: Open in Dedicated Editor Tab`) for side-by-side multi-room workflows.
- **Direct `.json` Theme & Token Color Blending:**
  - Reads your active VS Code theme `.json` file on disk plus `workbench.colorCustomizations` and `editor.tokenColorCustomizations` (including `[Theme Name]` TextMate rules and `material-code.primaryColor`) so UI chrome and syntax-highlighted chat code/diffs match your editor 1:1.
- **Seamless Friend Onboarding (LAN & Non-LAN):**
  - 1-click **`wsvs1:...` Secure Invite Token** copy.
  - Built-in **Go Live (Public Internet Tunnel)** with automatic `/api/health` verification across `localtunnel`, `cloudflared`, and `localhost.run`.
- **Multiple Isolated Group Chats (`FederationManager`):**
  - Host multiple project-isolated Group Chats locally (each jailed to its own project directory and async queue) while staying connected simultaneously to friends' remote Group Chats.
- **AI Models & Google Sign-In:**
  - **Google Gemini & Antigravity** (`@gemini`, `@gemini-pro`, `@antigravity` via Google OAuth 2.0 PKCE Sign-In, Google Cloud ADC, Google AI Studio API Key in OS Keyring, or `agy` CLI + 1-click handoff to the Antigravity panel).
  - **Zero-Config Local LLMs** (auto-discovers local Ollama `:11434`, LM Studio `:1234/v1`, `llama.cpp` `:8080/v1`, and custom OpenAI-compatible servers).
  - **VS Code Built-in Language Models** (`vscode.lm`).
  - Strict `@mention`-only triggering and completed-task anti-repeat ledger.
- **Cyberproof Architecture:**
  - 256-bit per-room capability secrets + room-scoped HMAC-SHA256 `memberToken`s (`crypto.timingSafeEqual`).
  - Zero room enumeration, instant invite rotation & member kick, unspoofable message authorship, in-process Host-only approval gate for `write_file` / `run_command`, and `fs.realpathSync` symlink-escape-proof workspace jail + sensitive dotfile guard.

## Local Build, Test & Install

```bash
npm install
npm run typecheck
npm test
npm run package
code --install-extension workspace-gc-0.9.2.vsix --force
```
