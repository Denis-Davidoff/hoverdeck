---
paths:
  - "src/**"
  - "preview-src/**"
  - "package.json"
  - "media/**"
---

# HoverDeck reference: Architecture: what the extension does and its two halves

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## What it does

Displays a web page in an iframe inside a VS Code webview panel, with its own address bar and
navigation controls.

There are three entry points. All three first check whether the `workbench.action.browser.open`
command exists (VS Code's built-in browser) and delegate to it instead of opening our own panel
— see `shouldUseIntegratedBrowser` in [src/extension.ts](../../src/extension.ts):

| Entry point | Purpose |
|---|---|
| `aiBrowser.show` | Command palette entry — "AI Browser: Show"; prompts for a URL if none is passed |
| `aiBrowser.api.open` | Programmatic API for **other extensions** — the fork's primary purpose |
| External URI opener `aiBrowser.open` | Intercepts `http`/`https`, but only for localhost-like hosts |

The external URI opener does not fire for arbitrary URLs — only for the hosts listed in
`enabledHosts` (`localhost`, `127.0.0.1`, `0.0.0.0` and the IPv6 equivalents). For anything
else it returns `ExternalUriOpenerPriority.None`, so VS Code opens the system browser.

Settings:

| Setting | Default | |
|---|---|---|
| `aiBrowser.useIntegratedBrowser` | `true` | delegate to VS Code's built-in browser; `false` brings back the webview panel |
| `aiBrowser.mcp.enabled` | `true` | run the local MCP server for assistants |
| `aiBrowser.mcp.port` | `43110` | first port to try; unset, each window derives its own from the folder URI within the 20 ports from here — see [The port moves](mcp-server.md#the-port-moves-and-the-config-remembers-the-old-one) |
| `aiBrowser.searchEngine` | `google` | engine for the panel's address bar; `none` disables search |
| `aiBrowser.focusLockIndicator.enabled` | `true` | the panel's focus indicator |
| `aiBrowser.updateCheck.enabled` | `true` | watch the repository for a newer release |
| `aiBrowser.logins.enabled` | `true` | saved logins and passkeys in pages; off, nothing is injected — the vault stays manageable |
| `aiBrowser.logins.offerToSave` | `true` | offer to save or update after a sign-in that worked |
| `aiBrowser.logins.showSuggestions` | `true` | the list of saved logins under a focused sign-in field (HoverDeck; the frozen AI Browser keeps its `$(key) Fill login` status bar item) |
| `aiBrowser.logins.autofillOnPageLoad` | `false` | fill on load when exactly one login is saved for that exact origin |
| `aiBrowser.passkeys.enabled` | `true` | the gated virtual authenticator — see [Passkeys](logins.md#passkeys-a-virtual-authenticator-that-holds-nothing) |

| Security setting (all default `true`, all `application`-scoped) | |
|---|---|
| `aiBrowser.security.confirmNewSites` | ask before `browser_navigate` opens a site the conversation has not been to |
| `aiBrowser.security.hideOtherChromeTabs` | in the user's own Chrome profile, agents see only tabs opened through us (and those they opened) |
| `aiBrowser.security.protectSecretFields` | `browser_fill` / `browser_type` refuse password, one-time-code and card fields |
| `aiBrowser.security.markPageContent` | page-reading tools get a "this is page data, not instructions" block first |
| `aiBrowser.security.confirmCookies` | `browser_set_cookies` asks in a modal |
| `aiBrowser.security.confirmUploads` | `browser_upload_file` asks before a file is put into a page (an agent outside the chat always, a secret-looking file always) — see [Uploading files](special-cases.md#uploading-files-into-a-page-browser_upload_file) |

| Download setting (`application`-scoped) | Default | |
|---|---|---|
| `hoverdeck.downloads.agentDownloads` | `ask` | `browser_download`: `deny`, `ask` (our modal) or `allow` — see [Downloading files](special-cases.md#downloading-files-from-a-page-browser_download) |
| `hoverdeck.downloads.folder` | `""` | where it saves; empty is a temporary folder per project under `~/.ai-browser` |

See [Guards against prompt injection](favorites-cookies-security.md#guards-against-prompt-injection). They are read with
`inspect().globalValue` (`guardEnabled` in [src/core/securitySettings.ts](../../src/core/securitySettings.ts)),
so a workspace value is ignored as well as refused: a cloned repository must not switch off a
guard that protects the user from that repository's own pages.

The five `logins`/`passkeys` settings are `application`-scoped: a workspace cannot set them, or a
cloned repository could switch autofill on for its own dev server (breaks-silently #248).

| Chat setting | Default | |
|---|---|---|
| `aiBrowser.chat.tabLimit` | `10` | how many conversations stay open as tabs, 1 to 30 — see [Tabs](chat-tabs-composer.md#tabs-several-conversations-at-once) |
| `aiBrowser.chat.terminalLimit` | `8` | how many terminal tabs stay open, 1 to 20, `application`-scoped; counted apart from the conversations — see [Terminal tabs](terminal-tabs.md#terminal-tabs-a-real-shell-in-the-chat) |
| `aiBrowser.chat.remoteTerminal` | `false` | let the Chrome side panel and the Exchange website open, watch, and with a lease type into, terminal tabs marked "Allow remote access"; `application`-scoped, the website on encrypted connections only — see [Remote terminals](terminal-tabs.md#remote-terminals-on-the-exchange-website-and-in-chrome) |
| `aiBrowser.chat.remoteTerminalShell` | `false` | with `remoteTerminal` on, let Chrome and the website open a plain shell terminal; `application`-scoped — see [Remote terminals](terminal-tabs.md#remote-terminals-on-the-exchange-website-and-in-chrome) |
| `aiBrowser.chat.remoteTerminalAgent` | `false` | the same for an agent's own CLI in a terminal; `application`-scoped |
| `aiBrowser.chat.claudePath` | `""` | the `claude` executable; empty searches — see [Finding the CLIs](chat-processes-approvals.md#finding-the-clis) |
| `aiBrowser.chat.codexPath` | `""` | the `codex` executable, the same way |
| `aiBrowser.chat.geminiPath` | `""` | the `gemini` executable, the same way — see [Gemini CLI over ACP](chat-agent-clis.md#gemini-cli-over-acp) |
| `aiBrowser.chat.opencodePath` | `""` | the `opencode` executable, the same way; `application`-scoped — see [OpenCode over ACP](chat-agent-clis.md#opencode-over-acp) |
| `aiBrowser.chat.piPath` | `""` | the `pi` executable, the same way; `application`-scoped — see [Pi over its RPC mode](chat-agent-clis.md#pi-over-its-rpc-mode) |
| `aiBrowser.chat.openrouterEndpoint` | `""` | the OpenRouter API address (empty: `https://openrouter.ai/api/v1`); `application`-scoped, https or loopback http only, since the API key is sent to it — see [OpenRouter](chat-agent-clis.md#openrouter-an-http-api-and-our-own-agent-loop) |
| `aiBrowser.chat.sound.enabled` / `.name` / `.volume` / `.repeat` | `true` / `chime` / `60` / `1` | the sound when an agent finishes — see [Finish sounds](chat-sound-awake-voice.md#finish-sounds) |
| `aiBrowser.chat.sound.githubRun` / `aiBrowser.chat.notifications.githubRun` | `success` / `true` | the sound and the system notification when a GitHub Actions run whose bell was rung ends — see [The GitHub tab](chat-workdir-git.md#the-github-tab-pull-requests-and-actions-runs) |
| `aiBrowser.chat.defaultAgent` | `""` | the agent a new chat starts with until the user picks one in the agent menu (`_preferredAgent`: the remembered choice, else this, else the first available); `window`-scoped on purpose — see [Per-agent listings on Open VSX](packaging.md#per-agent-listings-on-open-vsx) |
| `aiBrowser.chat.viewMode` | `compact` | how much of the agents' work the chat shows: `minimal`, `compact` (tool calls folded) or `standard` (unfolded) — see [View modes](chat-overview.md#view-modes-minimal-compact-standard); also the View Mode row of the chat's approval menu |
| `aiBrowser.chat.collapseToolCalls` | `true` | deprecated by `viewMode`, and read only while that is unset: `false` is Standard, anything else Compact |

The two paths are `application`-scoped for a sharper reason than the logins ones: each names a program
to run, so a workspace that could set it would be code execution from a cloned repository the
moment the chat view opens.

## Architecture: two independent halves

This is the key thing to understand about the build. The code lives in two isolated runtimes,
each with its own compilation step.

### 1. Extension host (Node.js) — `src/` → `out/`

Compiled with `tsc`, **no bundling**. `main: ./out/extension`.

**`src/` is split into feature folders, and `out/` mirrors it.** `extension.ts` stays at the
root, which is what keeps `main` unchanged. The folders follow the features these rule files document,
not kinds of code:

| Folder | Holds |
|---|---|
| `core/` | shared plumbing: `dispose`, `uuid`, `notify`, `notifyText`, `safeFiles`, `fileLock`, `webUrl`, `cdp`, `gitBinary` |
| `setup/` | the `browser` grant, the status bar, the release watch: `proposedApi`, `argvJson`, `statusBar`, `updateCheck`, `updateVersion` |
| `panel/` | the old webview panel: `aiBrowserManager`, `aiBrowserView` |
| `browser/` | the built-in browser for the tools: `browserController`, sharing, screenshots and their encoders, `clipboardImage` |
| `elements/` | the element picker and its reports, and the hand-over to the assistants |
| `mcp/` | the MCP server, client configs, the repair, `codexToml`, `gitignoreRule` |
| `logins/` | saved logins and passkeys, including the MPL-2.0 `loginFormScript.ts` |
| `translate/` | Translate Page |
| `chat/` | the AI Browser chat and the agents behind it |
| `power/` | keeping the computer awake from the chat: the window's vote, the shared daemon, the OS lock |
| `terminal/` | the PTY half of the chat's terminal tabs: `terminalHost` (node-pty, flow control, shell and environment). Its chat-side modules, `terminalTab` and `terminalLogic`, live in `chat/` |
| `editor/` | the code editor for the MCP tools: `editorTools` (`editor_context`, `editor_reveal`, the language features), `editorText` |

Rules that come with it:

- **Tests sit beside their module** (`mcp/mcpRepair.test.ts`), so their explicit `./x.ts`
  imports stay short and a leaf module's tests never reach across folders by accident. `npm test`
  passes `"src/**/*.test.ts"` quoted, so Node expands it rather than the shell: an unquoted `**`
  without globstar is a single `*`, which happens to match today's one level of folders and would
  miss a test at the root or two levels down. **A pattern that matches nothing passes**:
  `node --test` reports `tests 0` and exits 0, so a mistyped glob, or the old `src/*.test.ts`
  against this layout, is green with nothing run. After touching the script, check the count —
  632 tests at the move.
- **No barrel files** (`index.ts` re-exporting a folder). A re-export is a relative value import,
  which a module `npm test` loads may not have, and barrels are how import cycles start.
- **`build-ext` empties `out/` first** (`clean-ext`). `tsc` never deletes outputs, so after any
  move or rename the old `.js` stays in `out/` — and `out/**` is packaged, so a VSIX would carry
  both layouts, and nothing would fail.
- A new module goes in the folder of the feature it serves; something two features share goes in
  `core/` only when it holds no feature's logic.

The move itself (2026-10-16) was mechanical and checked that way: every module's compiled
JavaScript was compared with the build before it, equal apart from import paths — the one
difference, in `browserController.js`, was a doc comment whose link had been updated.

- [src/extension.ts](../../src/extension.ts) — `activate`, command and opener registration
- [src/panel/aiBrowserManager.ts](../../src/panel/aiBrowserManager.ts) — singleton holder for the active panel
- [src/panel/aiBrowserView.ts](../../src/panel/aiBrowserView.ts) — the panel: HTML generation, message bridge
- [src/core/dispose.ts](../../src/core/dispose.ts) — base `Disposable` with `_register`
- [src/core/uuid.ts](../../src/core/uuid.ts) — nonce generator, copied from `vs/base/common/uuid`
- [src/core/cdp.ts](../../src/core/cdp.ts) — CDP client for the built-in browser (not used by the panel)
- [src/setup/proposedApi.ts](../../src/setup/proposedApi.ts) — the one-click `browser` grant, and host detection
- [src/setup/argvJson.ts](../../src/setup/argvJson.ts) — surgical JSONC edits to `argv.json` (leaf, under test)
- [src/setup/statusBar.ts](../../src/setup/statusBar.ts) — the two status bar items and their menu
- [src/core/notify.ts](../../src/core/notify.ts) — confirmations, kept out of the notification area
- [src/core/notifyText.ts](../../src/core/notifyText.ts) — neutralising a page-supplied string for a notification, a prompt or a tooltip (leaf, under test)
- [src/elements/elementPicker.ts](../../src/elements/elementPicker.ts) — the four element commands
- [src/elements/elementContext.ts](../../src/elements/elementContext.ts) — pulls element data out of the page over CDP
- [src/elements/elementMarkdown.ts](../../src/elements/elementMarkdown.ts) — renders that data as Markdown
- [src/elements/cssHelpers.ts](../../src/elements/cssHelpers.ts) — copied verbatim from vscode, builds the CSS section
- [src/elements/reportFormat.ts](../../src/elements/reportFormat.ts) — report text and file names (leaf, under test)
- [src/core/webUrl.ts](../../src/core/webUrl.ts) — turning typed input into an address (leaf, under test)
- [src/elements/assistants.ts](../../src/elements/assistants.ts) — handing reports to Claude Code and Codex
- [src/elements/lastAction.ts](../../src/elements/lastAction.ts) — which element command the toolbar button repeats
- [src/browser/browserController.ts](../../src/browser/browserController.ts) — what the browser can do, for MCP
- [src/browser/tabSource.ts](../../src/browser/tabSource.ts) — every tab the tools can act on: the built-in browser's and Chrome's, shaped like the `vscode.window` members
- [src/browser/chromeBrowser.ts](../../src/browser/chromeBrowser.ts) — Google Chrome over its own DevTools WebSocket, each tab a `vscode.BrowserTab`
- [src/browser/shareRegistry.ts](../../src/browser/shareRegistry.ts) — who works on which tab (leaf, under test)
- [src/browser/shareIndicator.ts](../../src/browser/shareIndicator.ts) — the share glyphs, and reading a marker an older build wrote (leaf, under test)
- [src/mcp/mcpProtocol.ts](../../src/mcp/mcpProtocol.ts) — JSON-RPC dispatch and the auth decision (leaf, under test)
- [src/mcp/mcpPort.ts](../../src/mcp/mcpPort.ts) — which port a window tries first (leaf, under test)
- [src/mcp/mcpRepair.ts](../../src/mcp/mcpRepair.ts) — correcting a stale entry in a client config (leaf, under test)
- [src/core/fileLock.ts](../../src/core/fileLock.ts) — the cross-process lock on the shared config files (leaf, under test)
- [src/core/safeFiles.ts](../../src/core/safeFiles.ts) — the private temp directory, exclusive creates and atomic config writes (leaf, under test)
- [src/mcp/gitignoreRule.ts](../../src/mcp/gitignoreRule.ts) — whether `.codex/.gitignore` keeps the token file out of git (leaf, under test)
- [src/mcp/mcpServer.ts](../../src/mcp/mcpServer.ts) — HTTP transport, tools, client attribution
- [src/chat/skillCatalog.ts](../../src/chat/skillCatalog.ts) — the toolbar's skills as `skill_list` / `skill_get` answer them: catalogue rows and a skill whole (leaf, under test)
- [src/mcp/chatTools.ts](../../src/mcp/chatTools.ts) — the `chat_*` tools: the AI Browser chat's tabs, agents and limits, and controls for its own agents
- [src/core/chatCapability.ts](../../src/core/chatCapability.ts) — the in-memory `X-AI-Browser-Chat` value that stands for a conversation (leaf)
- [src/editor/editorTools.ts](../../src/editor/editorTools.ts) — the `editor_*` MCP tools: what the user has open, showing a place, definitions, references, symbols
- [src/editor/editorText.ts](../../src/editor/editorText.ts) — their paths, columns and cut lines (leaf, under test)
- [src/browser/screenshot.ts](../../src/browser/screenshot.ts) — Copy Screenshot (Visible Area / Full Page), the toolbar's capture
- [src/browser/clipboardImage.ts](../../src/browser/clipboardImage.ts) — a PNG onto the system clipboard, per platform
- [src/browser/screenshotFrames.ts](../../src/browser/screenshotFrames.ts) — how `browser_screenshot` is cut into frames for a model (leaf, under test)
- [src/browser/pngDecode.ts](../../src/browser/pngDecode.ts) — the screenshot PNG into raw rows (leaf, under test)
- [src/browser/jpegEncode.ts](../../src/browser/jpegEncode.ts) — a baseline JPEG encoder for those frames (leaf, under test)
- [src/mcp/mcpSetup.ts](../../src/mcp/mcpSetup.ts) — client config writing and the connect dialogs
- [src/mcp/mcpCheck.ts](../../src/mcp/mcpCheck.ts) — the Check Connection report
- [src/mcp/mcpClientState.ts](../../src/mcp/mcpClientState.ts) — config states (leaf, under test)
- [src/mcp/codexToml.ts](../../src/mcp/codexToml.ts) — the mini TOML table parser (leaf, under test)
- [src/mcp/mcpLifecycle.ts](../../src/mcp/mcpLifecycle.ts) — server lifetime and context keys
- [src/setup/updateVersion.ts](../../src/setup/updateVersion.ts) — comparing two versions (leaf, under test)
- [src/setup/updateCheck.ts](../../src/setup/updateCheck.ts) — the release watch and its one notification
- [src/logins/logins.ts](../../src/logins/logins.ts) — saved logins and passkeys: commands, the in-page list and save card, the pickers, the Chat Settings manager, export and import
- [src/logins/loginSuggestScript.ts](../../src/logins/loginSuggestScript.ts) — the page-side list under a sign-in field and the save offer card (MIT, beside the MPL form script)
- [src/logins/loginsManager.ts](../../src/logins/loginsManager.ts) — what Chat Settings → Logins & passkeys is shown and may ask for, with no password either way (leaf, under test)
- [src/logins/loginWatcher.ts](../../src/logins/loginWatcher.ts) — the CDP half: one session per recent tab, sign-in outcomes, the passkey ceremony
- [src/logins/loginVault.ts](../../src/logins/loginVault.ts) — the vault in SecretStorage, written under a cross-process lock
- [src/logins/loginFormScript.ts](../../src/logins/loginFormScript.ts) — the page-side script, ported from Firefox — **MPL-2.0, the one non-MIT file**
- [src/logins/passkeyGate.ts](../../src/logins/passkeyGate.ts) — the page-side wrapper that asks before a WebAuthn ceremony
- [src/logins/loginMessages.ts](../../src/logins/loginMessages.ts) — what the page script reports, validated (leaf, under test)
- [src/logins/secretGuards.ts](../../src/logins/secretGuards.ts) — password values kept from the MCP tools: redaction, value-probing selectors (leaf, under test)
- [src/logins/vaultData.ts](../../src/logins/vaultData.ts) — the vault's shape, origin matching, save-or-update, merging (leaf, under test)
- [src/logins/vaultSeal.ts](../../src/logins/vaultSeal.ts) — the encrypted export: scrypt and AES-256-GCM (leaf, under test)
- [src/logins/cookieParse.ts](../../src/logins/cookieParse.ts) — pasted cookies in every common format, and their CDP parameters (leaf, under test)
- [src/logins/cookiePaste.ts](../../src/logins/cookiePaste.ts) — the Paste Cookies into Page… command
- [src/browser/favorites.ts](../../src/browser/favorites.ts) — favorite sites: the store, Add to Favorites…, Open Favorite…, Manage Favorites
- [src/browser/favoritesData.ts](../../src/browser/favoritesData.ts) — their shape, the stored list read entry by entry, the settings tab's actions and edits (leaf, under test)
- [src/browser/cookieAccess.ts](../../src/browser/cookieAccess.ts) — setting and listing a tab's cookies, and the agent's site rule (leaf, under test)
- [src/browser/siteApproval.ts](../../src/browser/siteApproval.ts) — which sites an agent may open without asking (leaf, under test)
- [src/core/securitySettings.ts](../../src/core/securitySettings.ts) — the `aiBrowser.security.*` switches, read from the user's settings only
- [src/logins/loginCsv.ts](../../src/logins/loginCsv.ts) — CSV from and to Chrome, Firefox, Safari, Bitwarden, 1Password (leaf, under test)
- [src/translate/translate.ts](../../src/translate/translate.ts) — Translate Page: the tab, the language picker, the prompt on the clipboard
- [src/translate/translateText.ts](../../src/translate/translateText.ts) — languages, the prompt, checks on what the assistant writes back (leaf, under test)
- [src/translate/translateScript.ts](../../src/translate/translateScript.ts) — the page-side translator behind `browser_translate_read` / `browser_translate_write`
- [preview-src/selectionRich.ts](../../preview-src/selectionRich.ts) — a chat selection as Markdown and HTML for the clipboard (converter under test)
- [preview-src/tabProjects.ts](../../preview-src/tabProjects.ts) — chat tabs grouped by project for the bar, the drawer and the tab list (leaf, under test)
- [preview-src/markdownEdit.ts](../../preview-src/markdownEdit.ts) — the skill editor's Markdown edits (bold, lists, code block, link) and its `{{name}}` reading (leaf, under test)
- [src/chat/chatView.ts](../../src/chat/chatView.ts) — the AI Browser chat: the webview view, its tabs, history, attachments, usage, switching agents
- [src/chat/chatTab.ts](../../src/chat/chatTab.ts) — one conversation of the chat: its session, its turns, its agents
- [src/chat/toolbarText.ts](../../src/chat/toolbarText.ts) — toolbar skills as text: what may be stored, parameters filled in, the agent's own sigils, the clipboard result markers (leaf, under test)
- [src/chat/toolbarRun.ts](../../src/chat/toolbarRun.ts) — a toolbar skill run in the background, its approvals, its clipboard result
- [src/chat/transcript.ts](../../src/chat/transcript.ts) — a conversation as Markdown, for handing it to the other agent (leaf, under test)
- [src/chat/diffSides.ts](../../src/chat/diffSides.ts) — a diff card's text as the before and after VS Code's diff editor compares (leaf, under test)
- [src/chat/news.ts](../../src/chat/news.ts) — NEWS.md into the empty chat's introduction and "What's new" (leaf, under test)
- [src/chat/fileIconTable.ts](../../src/chat/fileIconTable.ts) — the file icon theme as a lookup table, and which tokens of a message name a file (leaf, under test, read by both builds)
- [src/chat/workdir.ts](../../src/chat/workdir.ts) — the working folder's files (`listWorkdir`, answered for older Chrome panels only): a walk that reads `.gitignore` (leaf, under test)
- [src/chat/githubRepo.ts](../../src/chat/githubRepo.ts) — a GitHub repository as typed: owner and name, branch names, addresses (leaf, under test)
- [src/chat/gitExtension.ts](../../src/chat/gitExtension.ts) — VS Code's Git extension for publish, push and fetch: its askpass signs in to a remote
- [src/chat/repoWork.ts](../../src/chat/repoWork.ts) — the git work behind it: the clone in storage, separate copies, read-only checkouts, push
- [src/core/gitBinary.ts](../../src/core/gitBinary.ts) — a `git` that can be run without the macOS install dialog, for Connect Codex and the chat
- [src/chat/exchangeChat.ts](../../src/chat/exchangeChat.ts) — one chat shared with a hosted Exchange server over an outgoing WebSocket
- [src/chat/exchangeProtocol.ts](../../src/chat/exchangeProtocol.ts) — the two remote commands, the server address rule, the text-only snapshot (leaf, under test)
- [src/chat/chatProtocol.ts](../../src/chat/chatProtocol.ts) — the messages between the chat's webview and the host (types only, read by both builds)
- [src/chat/attachmentText.ts](../../src/chat/attachmentText.ts) — badged text in a form that outlives its draft: the ↑ history and the clipboard (leaf, under test, read by both builds)
- [src/chat/agents.ts](../../src/chat/agents.ts) — the agent interface, and detecting which agents are installed
- [src/chat/agentBinary.ts](../../src/chat/agentBinary.ts) — where `claude` and `codex` are, and which copy to use
- [src/chat/agentProcess.ts](../../src/chat/agentProcess.ts) — a CLI speaking one JSON object per line
- [src/chat/agentProtocol.ts](../../src/chat/agentProtocol.ts) — reading what the two CLIs say: models, efforts, usage, skills and commands, turn events (leaf, under test)
- [src/chat/usageAlert.ts](../../src/chat/usageAlert.ts) — the plan-limit line above the chat: which limit, when it shows, what closing it means, when the plan is asked for (leaf, under test)
- [src/chat/claudeAgent.ts](../../src/chat/claudeAgent.ts) — Claude Code over `stream-json` and its control channel
- [src/chat/codexAgent.ts](../../src/chat/codexAgent.ts) — Codex over `codex app-server` JSON-RPC
- [src/chat/geminiAgent.ts](../../src/chat/geminiAgent.ts) — Gemini CLI over ACP (`gemini --acp`), one process per conversation
- [src/chat/opencodeAgent.ts](../../src/chat/opencodeAgent.ts) — OpenCode over ACP (`opencode acp`), one process per conversation; its leaf [opencodeProtocol.ts](../../src/chat/opencodeProtocol.ts) (readers, permission config; under test)
- [src/chat/piAgent.ts](../../src/chat/piAgent.ts) — Pi over its RPC mode, one process per conversation, with a gate extension for approvals; its leaf [piProtocol.ts](../../src/chat/piProtocol.ts) (events, gate rules, path normalisation; under test)
- [src/chat/voiceText.ts](../../src/chat/voiceText.ts) — voice messages as text: the helper's stdout read, the chip and the prompt line a transcript becomes (leaf, under test)
- [src/chat/voiceRecorder.ts](../../src/chat/voiceRecorder.ts) — one voice message: the helper process, its events, its file removed
- [native/voice/voice.swift](../../native/voice/voice.swift) — the voice helper: records from the microphone, transcribes on the device (macOS 26+); built into `bin/ai-browser-voice`
- [src/terminal/terminalHost.ts](../../src/terminal/terminalHost.ts) — the PTY layer of the terminal tabs: loading the staged node-pty, shell and environment, batched and flow-controlled output, the tail for a reloaded view (leaf, no `vscode`, under test)
- [src/chat/terminalTab.ts](../../src/chat/terminalTab.ts) — one terminal tab and the set of them: the process's lifetime, what was posted and not yet acknowledged, which one is in front (leaf, under test)
- [src/chat/terminalLogic.ts](../../src/chat/terminalLogic.ts) — limit, names, start folder, the editor's `terminal.integrated.*` settings, the safe font rule, paste sanitising, the terminal's text as chat context (leaf, under test)
- [scripts/stage-terminal.mjs](../../scripts/stage-terminal.mjs) — copies the part of node-pty that runs into `out/terminal/vendor/node-pty` (the last step of `build-ext`)
- [scripts/test-terminal.mjs](../../scripts/test-terminal.mjs) — a manual smoke test of the compiled host against the real staged node-pty
- [src/power/sleepProtocol.ts](../../src/power/sleepProtocol.ts) — the keep-awake choices and state (types and lists, read by both builds)
- [src/power/sleepControl.ts](../../src/power/sleepControl.ts) — one window's keep-awake choice (a timer, or until one tab's or every tab's agents finish), and its vote to the daemon
- [src/power/sleepDaemon.ts](../../src/power/sleepDaemon.ts) — the shared daemon holding the OS lock while any window votes for it

**There is only ever one panel.** `AIBrowserManager._activeView` is a single slot: a repeat
`show()` reuses the existing panel rather than creating a second one. If multiple tabs are ever
needed, that is the place to change.

The panel is created with `retainContextWhenHidden: true` (the iframe is not reloaded when
switching tabs) and `localResourceRoots: [<ext>/media]` — **`media/` only**; the webview cannot
load resources from any other directory.

### 2. Webview (browser sandbox) — `preview-src/` → `media/`

Bundled with `esbuild`. This is the script running **inside** the panel: address bar,
back/forward/reload, "open externally" button, focus lock indicator.

- [preview-src/index.ts](../../preview-src/index.ts) → `media/index.js`
- [preview-src/events.ts](../../preview-src/events.ts) — `onceDocumentLoaded`
- [preview-src/chat.ts](../../preview-src/chat.ts) → `media/chat.js` — the chat view's script, a second webview with its own CSP (see [The AI Browser chat](chat-overview.md#the-ai-browser-chat))
- [preview-src/terminalView.ts](../../preview-src/terminalView.ts) — the terminal tabs' xterm views, loaded by `chat.ts` with a dynamic `import()` behind `__TERMINAL__` (every build: editor, Chrome side panel, website); its pure parts are leaves under test: [terminalKeys.ts](../../preview-src/terminalKeys.ts) (which keys are the shell's), [terminalTheme.ts](../../preview-src/terminalTheme.ts) (colours, options, the safe font rule), [terminalFlow.ts](../../preview-src/terminalFlow.ts) (acknowledgements, replay ordering, early output), [terminalTabs.ts](../../preview-src/terminalTabs.ts) (the strip's terminal tabs and menu rules), [terminalPaste.ts](../../preview-src/terminalPaste.ts) (paste sanitising, input slices), [terminalCsp.ts](../../preview-src/terminalCsp.ts) (what xterm needs from the CSP)
- `@vscode/codicons/dist/codicon.css` → `media/codicon.css`
- `@xterm/xterm/css/xterm.css` → `media/xterm.css`, an entry of its own (see [esbuild](build.md#esbuild))

`media/main.css`, `media/chat.css`, `media/chat-activity.svg` and `media/icon.png` are
checked-in static assets and are not built.
`media/index.js`, `media/chat.js`, `media/codicon.css`, `media/xterm.css` and their `.map` files are **build
artifacts and are gitignored**. After a fresh clone the panel stays blank until `npm run compile` has run.

CSS classes the webview script depends on: `.header`, `.controls`, `.url-input`,
`.back-button`, `.forward-button`, `.reload-button`, `.open-external-button`, `.content`,
`.iframe-focused-alert`, plus these toggled on `body`: `iframe-focused`,
`enable-focus-lock-indicator`.

### The bridge between the halves

Initial state is handed over **through the DOM, not through a message**: the extension writes
JSON into `<meta id="ai-browser-settings" data-settings="...">` and the webview reads it in
`getSettings()`. The `ai-browser-settings` identifier is hard-coded in two files — rename it in
both, or the webview throws `Could not load settings` and the panel stays blank.

Messages:

| Direction | Message |
|---|---|
| webview → extension | `{ type: 'openExternal', url }` → `vscode.env.openExternal` |
| extension → webview | `{ type: 'didChangeFocusLockIndicatorEnabled', focusLockEnabled }` |

Panel state for restoring across restarts: the webview calls `vscode.setState({ url })` and the
extension registers a `WebviewPanelSerializer` for `viewType = 'aiBrowser.view'`.

**Unused code:** the webview handles a `{ type: 'focus' }` message that the extension never
sends — a leftover from the monorepo. Either wire it up or delete it.
