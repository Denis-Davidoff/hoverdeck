# HoverDeck — baseline working version

**Status: this version works. It builds from scratch with zero errors and is a good starting
point.** New functionality gets built on top of it. When changing anything, preserve the
invariants listed under [Things that break silently](.claude/rules/breaks-silently.md#things-that-break-silently) — those are
the ones that produce no compile error and only show up at runtime as a blank panel or missing
icons.

The extension is a fork of `simple-browser` from the microsoft/vscode monorepo, extracted into
a standalone project and renamed. Every tie to the monorepo (gulp, shared esbuild helpers,
`../../node_modules`) has been removed.

Published as `DenysDavydov.hoverdeck` (package `name` `hoverdeck`), on Open VSX only — the VS
Code Marketplace cannot carry it, because of the API proposals. Every contributed id and every
setting is `hoverdeck.*`. Parts of this reference still say "AI Browser" for the product and name
`aiBrowser.*` ids from before the split: read them as HoverDeck and `hoverdeck.*`.

## HoverDeck, split from AI Browser

**Split on 2026-11-14.** This repository (`github.com/Denis-Davidoff/hoverdeck`) builds
**HoverDeck alone**. AI Browser (`DenysDavydov.tab-browser-ultimate`), the build it grew out of,
is frozen at commit 238fc22 in `github.com/Denis-Davidoff/vs-code-tab-browser-ultimate`; a
backup of the tree as it was with both builds is
`../vscode-ai-browser-pre-split-2026-11-14.tar.gz`. AI Browser copies installed before the move
poll that old repository for updates and see no later release.

- **Gone with the split**: the flavor machinery (`scripts/flavor.mjs`, `package-flavor.mjs`,
  `package.hoverdeck.json`, `src/core/contributionIds.ts`, `setFlavor`), and the features for
  agents outside our chat — Connect Claude Code / Codex / Gemini / OpenCode, Check Connection,
  Add … to Claude Code / Codex, Share Tab with one agent, Copy Recording Prompt, their submenus
  and repeat buttons. They are no longer in the manifest; some of their code is still registered
  in `extension.ts` and is unreachable (no menu, no palette entry). Every agent works in our chat
  and its terminal tabs, and nothing is written into the user's repository.
- **[src/core/flavor.ts](src/core/flavor.ts)** keeps the names the code reads (`productName()`
  is `HoverDeck`, `mcpServerName()` is `hoverdeck`, `hasExternalAgents()` is `false`,
  `contributionId` is the identity). The leaf readers of tool names (`isBrowserServer` ×2, the
  Gemini name regex) still accept **both** `ai-browser` and `hoverdeck`: a migrated chat or an
  old config may say either. Do not narrow them.
- **Kept on purpose under the old spelling**: the `X-AI-Browser-*` HTTP headers, the
  `ai-browser-cup` icon ids, page globals (`__aiBrowser*`, `aiBrowserLogins`, `Symbol.for`
  keys), the private root `~/.ai-browser`, and the `panel/aiBrowser*.ts` file names. None is
  shared with another extension.
- **Migration ([src/setup/migration.ts](src/setup/migration.ts)), run first in `activate`:**
  - **Settings**: every `hoverdeck.<x>` the manifest declares is filled from `aiBrowser.<x>` in
    the user's, the workspace's and each folder's `settings.json`, only where unset, once
    globally (`hoverdeck.migration.settings`) and once per workspace. The old values stay: AI
    Browser may still be installed and reading them.
  - **HoverDeck's own pre-split keys** (`aiBrowser.*` in its own `globalState`,
    `workspaceState` and `SecretStorage`) are copied to `hoverdeck.*` where absent.
  - **AI Browser's state** (chat history, toolbar skills, saved logins, MCP tokens) belongs to
    AI Browser's extension id and can only be handed over by AI Browser itself, through an
    `exportState` on its `activate` result. **No released AI Browser has one** (1.0.0, the
    last, does not), so today only settings move. The reader is kept for a release that adds it.
  - **Webview `localStorage`** (`aiBrowser.chat.*`, `aiBrowser.terminal.*`, per device) is
    copied to `hoverdeck.*` where unset in the first statements of `preview-src/chat.ts`.
- **With AI Browser installed beside it** both run: two toolbar dropdowns (HoverDeck's has its
  own icon), AI Browser's status items (HoverDeck has none), two MCP servers (the port walk falls
  through), and of the two `Cmd+Alt+C` bindings only one fires.
  `hoverdeck.removeAiBrowserEntries` (palette only) takes AI Browser's Connect entries out of
  `.mcp.json` / `.codex/config.toml`, or agents started from them see the browser tools twice.
  See [HoverDeck beside AI Browser](.claude/rules/logins.md#hoverdeck-beside-ai-browser-one-toolbar-button-no-status-bar-at-all-a-manager-in-chat-settings).
- **`npm run package`** writes `hoverdeck.vsix`; `npm run publish:ovsx` packages and publishes
  it; `check-manifest` also fails on any `aiBrowser.` id left in the manifest. The per-agent
  listings (`npm run package:listings`) are unchanged. `vscode-marketplace/` is **HoverDeck's**
  Marketplace stub since 2026-11-23 — see
  [The Marketplace build](.claude/rules/packaging.md#the-marketplace-build-is-a-second-stubbed-extension-in-vscode-marketplace).
  AI Browser's stub (`DenysDavydov.tab-browser-ultimate-promo`, published 0.5.25) moved to the
  frozen repository (`~/dev/vs-code-tab-browser-ultimate/vscode-marketplace`, identical files) and
  is published from there only; its links point at that repository. The split had rewritten them
  to `hoverdeck` once, which broke its download and made its fallback read HoverDeck's version
  as AI Browser's.

**What differs from upstream `simple-browser`**, in one list, because the README used to carry it
and nothing else here states the delta as a whole:

- **Identifiers renamed** so this installs beside the built-in one — `simpleBrowser.*` →
  `aiBrowser.*` for commands, the webview view type and the settings. See
  [Naming conventions](#naming-conventions).
- **Built around the editor's own browser** rather than the panel: all three entry points
  delegate to `workbench.action.browser.open` unless `aiBrowser.useIntegratedBrowser` is off, and
  the element picker, the screenshots and the MCP tools drive it over CDP.
- **Build replaced** — `tsc` for the extension host, a self-contained `esbuild.webview.mts` for
  the webview. See [Build](.claude/rules/build.md#build).
- **Removed:** `aiKey`, `@vscode/extension-telemetry`, the web-worker entry point and the
  `isWeb`-only palette gate — see
  [Removed on purpose](.claude/rules/removed-on-purpose.md#removed-on-purpose--do-not-reintroduce). There are no runtime
  dependencies at all: `node-pty`, xterm and the broker drivers (`pg`, `pg-cursor`, `ssh2`) are build-time
  inputs, bundled or staged into the package — see [Build](.claude/rules/build.md#build).
- **Added on top:** the element picker and its reports, the screenshots, the hand-over to Claude
  Code and Codex, the MCP server, saved logins and passkeys, and the toolbar menu they live in —
  and, from 0.7, [a chat of our own](.claude/rules/chat-overview.md#the-ai-browser-chat) driving the Claude Code and Codex CLIs
  — which also holds [terminal tabs](.claude/rules/terminal-tabs.md#terminal-tabs-a-real-shell-in-the-chat) (a real shell, or an
  agent's own CLI, drawn with xterm.js).

**The README is deliberately short and this file, with `.claude/rules/`, is the reference.** It was cut back to the
pitch, the editor-support table and the toolbar, plus `api.open`, installing and the licence;
everything it used to duplicate — what each command writes, the MCP server and its tools,
sharing a tab, the settings and command reference, the `argv.json` grant, the build — lives here
and only here. That is on purpose: the two drifted, and a README section that restates a rule is
a second place for that rule to go stale. **Do not grow the README back**; add to the reference and
link to it. Note that the README *is* packaged into the VSIX as `extension/readme.md`, so it is
the extension's page inside VS Code — keep it accurate, just not exhaustive.

## How we build features — the main approach

**New browser functionality is built against VS Code's built-in browser, through the `browser`
API proposal and CDP. This is the default and it is settled** — the recipe is in
[The `browser` proposed API](.claude/rules/browser-toolbar.md#the-browser-proposed-api--the-main-way-to-add-features). It is
proven, not theoretical: the element picker ([src/elements/elementPicker.ts](src/elements/elementPicker.ts))
works this way end to end.

**Do not add features to the webview panel.** It remains available
(`aiBrowser.useIntegratedBrowser: false`) and bug fixes there are fine, but new work does not
go there. The panel is a webview hosting a cross-origin iframe, and that costs it — by
construction, with no workaround — clipboard and undo shortcuts inside the page, every
keyboard shortcut while the page has focus, find in page, site permissions, storage control,
real per-page DevTools, page zoom, and any history beyond what was typed in the address bar.
Each of those is a CDP call away in the built-in browser.

This was worked out the long way. **Do not re-derive these ruled-out approaches:**

- Extensions cannot contribute to the built-in browser's toolbar or its "..." overflow menu.
  The `contributes.menus` allowlist has 96 keys and not one maps to a `Browser*` `MenuId`, and
  no API proposal covers it. `editor/title` does work — that is where the element picker's
  button lives.
- **Nor to the page's right-click menu.** It is a native Electron `Menu` built by hand in the
  main process (`webContents.on("context-menu")` in `mainImpl.js`, VS Code 1.141): link and
  image rows, spelling, edit roles, Back/Forward/Reload, then "Add Element to Chat" and "Add
  Comment…" (both the workbench's own chat), then Inspect. No `MenuId`, no command lookup, no
  hook — nothing an extension can add a row to. The only route is a menu of our own drawn in
  the page (a `contextmenu` listener in an isolated world; `preventDefault` there should suppress
  the native menu, as it does in Chromium — not measured in VS Code), which would replace it, not
  extend it. **"Add Element to Chat" cannot be intercepted either**: the main process's frame
  inspector extracts the node itself and fires `onDidSelectElement` over IPC to the browser
  editor, whose `_attachElementDataToChat` puts it into `chatWidgetService.revealWidget()` /
  `lastFocusedWidget` — the workbench's own chat — with `attachmentModel.addContext`. No command,
  no event an extension sees, and our CDP session does not see the inspector's commands. The one
  door is a chat participant: sent to `@<participant>` from that chat, the element arrives in
  `request.references` (id `element-…`, value the Markdown context).
- Nothing can forward keyboard input out of a cross-origin iframe. VS Code's own answer is a
  preload script plus main-process IPC; extensions have neither.
- A page can hand its keys back by including a snippet we provide, and that does work, but it
  only ever applies to pages you control, so it is not a general answer.

## Conventions

**All documentation, code comments, README, and commit messages are written in English.**

**The reference is split into feature files under [.claude/rules/](.claude/rules/).** This file
holds what applies to every task: the product, the split from AI Browser, the main approach, these
conventions, the naming, and the [index](#index-of-the-rule-files) below. Each rule file
carries a `paths` list in its frontmatter and is loaded when a matching file is read; when a task
touches a feature whose code you have not opened yet, read its rule file from the index first.
Section headings and their anchors were kept as they were, so "see CLAUDE.md, <section>" in a code
comment is found through the index.

**Every quirk, special case, unusual decision, and piece of "this is how it has to be done for
it to work" knowledge must be written down** — in the rule file of the feature it belongs to, or,
when it has no feature of its own, under
[Special cases and non-obvious decisions](.claude/rules/special-cases.md#special-cases-and-non-obvious-decisions).
That applies to anything that cost time to figure out, anything that looks wrong but is
deliberate, and anything a reasonable change would break. If it was surprising once, it will be
surprising again — record it instead of rediscovering it. Runtime failure modes with no compile
error go under [Things that break silently](.claude/rules/breaks-silently.md#things-that-break-silently)
instead, numbered on from the last item (they are cited by number in the code); deliberate
removals go under [Removed on purpose](.claude/rules/removed-on-purpose.md#removed-on-purpose--do-not-reintroduce).

**Keeping the rule files in order:**

- A new feature section goes into the rule file of its area; a new area gets a new file with a
  `paths` list naming the code it governs, and a row in the index below.
- A section that moves keeps its heading, so its anchor stays the same; update links to it
  (`file.md#anchor` between rule files, `../../CLAUDE.md#anchor` to this file, `../../<path>` to
  repository files — links in a rule file are relative to `.claude/rules/`).
- `paths` decides when a file is loaded and costs nothing otherwise, so keep each list to the code
  the file actually describes. A rule file without `paths` is loaded in every session.

## Naming conventions

The `Simple Browser` → `AI Browser` rename follows these cases:

| Case | Used for |
|---|---|
| `AIBrowser` | Classes and types (`AIBrowserView`, `AIBrowserManager`, `AIBrowserSettings`) |
| `aiBrowser` | Command ids, settings section, `viewType`, activation events |
| `ai-browser` | Package `name`, DOM element id |
| `AI Browser` | User-visible strings (`displayName`, `category`, panel title) |

## Index of the rule files

Every section below the conventions lives in a rule file. The order is the order the sections
had in this file.

### [Architecture: what the extension does and its two halves](.claude/rules/architecture.md)

The settings, the three entry points, the module map of `src/` and `preview-src/`, and the bridge between them. Loaded with: `src/**`, `preview-src/**`, `package.json`, `media/**`.

- [What it does](.claude/rules/architecture.md#what-it-does)
- [Architecture: two independent halves](.claude/rules/architecture.md#architecture-two-independent-halves)
- [1. Extension host (Node.js) — `src/` → `out/`](.claude/rules/architecture.md#1-extension-host-nodejs--src--out)
- [2. Webview (browser sandbox) — `preview-src/` → `media/`](.claude/rules/architecture.md#2-webview-browser-sandbox--preview-src--media)
- [The bridge between the halves](.claude/rules/architecture.md#the-bridge-between-the-halves)

### [The webview panel and its CSP](.claude/rules/panel-csp.md)

The old webview panel: its Content-Security-Policy and what it forbids. Loaded with: `src/panel/**`, `preview-src/index.ts`, `preview-src/events.ts`, `preview-src/browserSearch*.ts`, `media/main.css`.

- [Panel CSP — the main constraint when extending](.claude/rules/panel-csp.md#panel-csp--the-main-constraint-when-extending)

### [Build, TypeScript and esbuild](.claude/rules/build.md)

npm scripts, the two tsconfig projects, the esbuild options that are mandatory, the `engines` floor, F5. Loaded with: `package.json`, `tsconfig*.json`, `preview-src/tsconfig.json`, `esbuild.webview.mts`, `scripts/**`, `.vscode/**`, `exchange-server/scripts/build-chat.mjs`.

- [Build](.claude/rules/build.md#build)
- [TypeScript configuration](.claude/rules/build.md#typescript-configuration)
- [esbuild](.claude/rules/build.md#esbuild)
- [Why `engines.vscode` is 1.85](.claude/rules/build.md#why-enginesvscode-is-185)
- [Debugging (F5)](.claude/rules/build.md#debugging-f5)

### [The proposed APIs, forks of VS Code and the one-click grant](.claude/rules/proposed-api.md)

`enabledApiProposals`, the fork audit, `argv.json` editing, and why `in` lies about the grant. Loaded with: `src/setup/**`, `src/extension.ts`, `package.json`, `vscode.proposed.*.ts`.

- [Proposed API](.claude/rules/proposed-api.md#proposed-api)
- [Forks of VS Code — measured, 2026-09-09](.claude/rules/proposed-api.md#forks-of-vs-code--measured-2026-09-09)
- [Enabling the grant in one click](.claude/rules/proposed-api.md#enabling-the-grant-in-one-click)
- [Presence is not permission: `in` lies about the grant](.claude/rules/proposed-api.md#presence-is-not-permission-in-lies-about-the-grant)
- [`argv.json` is not always under the home directory](.claude/rules/proposed-api.md#argvjson-is-not-always-under-the-home-directory)
- [Editing `enable-proposed-api` — two ways it went wrong](.claude/rules/proposed-api.md#editing-enable-proposed-api--two-ways-it-went-wrong)

### [The status bar (AI Browser) and address normalisation](.claude/rules/status-bar.md)

The permanent item and its menu, the grant item, `normalizeAddress`. Loaded with: `src/setup/statusBar.ts`, `src/core/webUrl.ts`, `src/extension.ts`.

- [The status bar: one permanent button, one that hides itself](.claude/rules/status-bar.md#the-status-bar-one-permanent-button-one-that-hides-itself)

### [A notification pauses the built-in browser](.claude/rules/notifications.md)

Why a toast freezes a browser tab, and what may still be a notification. Loaded with: `src/**`, `preview-src/**`.

- [A notification pauses the built-in browser](.claude/rules/notifications.md#a-notification-pauses-the-built-in-browser)

### [The `browser` API, the dropdown on the browser tab and the element commands](.claude/rules/browser-toolbar.md)

The toolbar dropdown, the repeat button and chord, the four element kinds, the picker, the recipe for a new feature. Loaded with: `src/elements/**`, `src/browser/**`, `src/extension.ts`, `package.json`, `scripts/check-manifest.mjs`, `media/icons/**`.

- [The `browser` proposed API — the main way to add features](.claude/rules/browser-toolbar.md#the-browser-proposed-api--the-main-way-to-add-features)
- [The dropdown on the browser tab](.claude/rules/browser-toolbar.md#the-dropdown-on-the-browser-tab)
- [The four element commands](.claude/rules/browser-toolbar.md#the-four-element-commands)
- [`CSS Path + Location`, and why the separator is ` → `](.claude/rules/browser-toolbar.md#css-path--location-and-why-the-separator-is---)
- [Element picker](.claude/rules/browser-toolbar.md#element-picker)
- [Recipe for the next feature](.claude/rules/browser-toolbar.md#recipe-for-the-next-feature)

### [The MCP server, client configs and their repair](.claude/rules/mcp-server.md)

Security model, protocol details, Claude Code / Codex / Gemini configs, the TOML parser, the port repair, pruning, lifecycle, what is not built. Loaded with: `src/mcp/**`, `src/core/fileLock.ts`, `src/core/safeFiles.ts`, `src/core/chatCapability.ts`, `src/core/gitBinary.ts`.

- [MCP: the browser exposed to Claude Code, Codex and VS Code chat](.claude/rules/mcp-server.md#mcp-the-browser-exposed-to-claude-code-codex-and-vs-code-chat)
- [Layers](.claude/rules/mcp-server.md#layers)
- [Why there is no SDK](.claude/rules/mcp-server.md#why-there-is-no-sdk)
- [The security model — four rules, and none works alone](.claude/rules/mcp-server.md#the-security-model--four-rules-and-none-works-alone)
- [Protocol details that bite](.claude/rules/mcp-server.md#protocol-details-that-bite)
- [Three clients, three places to configure](.claude/rules/mcp-server.md#three-clients-three-places-to-configure)
- [Nothing is named `browser_`, and the prompt said it was](.claude/rules/mcp-server.md#nothing-is-named-browser_-and-the-prompt-said-it-was)
- [The mini TOML parser](.claude/rules/mcp-server.md#the-mini-toml-parser)
- [Checking](.claude/rules/mcp-server.md#checking)
- [The port moves, and the config remembers the old one](.claude/rules/mcp-server.md#the-port-moves-and-the-config-remembers-the-old-one)
- [Pruning the entries of projects that no longer exist](.claude/rules/mcp-server.md#pruning-the-entries-of-projects-that-no-longer-exist)
- [Lifecycle](.claude/rules/mcp-server.md#lifecycle)
- [Not built yet](.claude/rules/mcp-server.md#not-built-yet)

### [The tools: which tab they act on, sharing, frames, editor and chat tools](.claude/rules/browser-tools.md)

Tab resolution, chat-owned tabs, sharing a tab with an assistant, frames, `editor_*`, `chat_*`, prompts and guides. Loaded with: `src/browser/**`, `src/mcp/**`, `src/editor/**`.

- [The server is per window; the tools act on one tab, chosen per call](.claude/rules/browser-tools.md#the-server-is-per-window-the-tools-act-on-one-tab-chosen-per-call)
- [A chat owns the tabs its agent opens](.claude/rules/browser-tools.md#a-chat-owns-the-tabs-its-agent-opens)
- [Giving a tab to an assistant](.claude/rules/browser-tools.md#giving-a-tab-to-an-assistant)
- [Where a share is visible](.claude/rules/browser-tools.md#where-a-share-is-visible)
- [Frames: reading inside an iframe](.claude/rules/browser-tools.md#frames-reading-inside-an-iframe)
- [The editor tools: `editor_*`](.claude/rules/browser-tools.md#the-editor-tools-editor_)
- [The chat tools: `chat_*`](.claude/rules/browser-tools.md#the-chat-tools-chat_)
- [Prompts, guides, structured results and version gating](.claude/rules/browser-tools.md#prompts-guides-structured-results-and-version-gating)
- [Tool names say what the user asked for](.claude/rules/browser-tools.md#tool-names-say-what-the-user-asked-for)
- [Browser tools added with them](.claude/rules/browser-tools.md#browser-tools-added-with-them)

### [Handing reports to Claude Code and Codex; screenshots](.claude/rules/reports-and-screenshots.md)

Report files and their sweep, Copy Screenshot and `browser_screenshot`. Loaded with: `src/elements/**`, `src/browser/screenshot*.ts`, `src/browser/pngDecode.ts`, `src/browser/jpegEncode.ts`, `src/browser/clipboardImage.ts`, `src/core/safeFiles.ts`.

- [Handing reports to Claude Code and Codex](.claude/rules/reports-and-screenshots.md#handing-reports-to-claude-code-and-codex)
- [Copy Screenshot](.claude/rules/reports-and-screenshots.md#copy-screenshot)

### [Google Chrome and browser video recording](.claude/rules/chrome-and-recording.md)

Driving Chrome over its DevTools socket, and the screencast recorder. Loaded with: `src/browser/chromeBrowser.ts`, `src/browser/tabSource.ts`, `src/browser/recording*.ts`.

- [Google Chrome, with no extension](.claude/rules/chrome-and-recording.md#google-chrome-with-no-extension)
- [Browser video recording](.claude/rules/chrome-and-recording.md#browser-video-recording)

### [Page annotations](.claude/rules/annotations.md)

Annotation markers on a page, their MCP tools and their chat chips. Loaded with: `src/**/*nnotation*`, `src/browser/pageAnnotations*`.

- [Page annotations](.claude/rules/annotations.md#page-annotations)

### [Translating a page through an assistant](.claude/rules/translate.md)

Translate Page, the prompt, the page-side translator. Loaded with: `src/translate/**`.

- [Translating a page through an assistant](.claude/rules/translate.md#translating-a-page-through-an-assistant)
- [The page side](.claude/rules/translate.md#the-page-side)

### [Saved logins and passkeys](.claude/rules/logins.md)

Capturing a sign-in, filling, passkeys, the vault, export/import, keeping passwords from agents, saved logins for agents. Loaded with: `src/logins/**`, `src/core/securitySettings.ts`.

- [Saved logins and passkeys](.claude/rules/logins.md#saved-logins-and-passkeys)
- [HoverDeck beside AI Browser: one toolbar button, no status bar at all, a manager in Chat Settings](.claude/rules/logins.md#hoverdeck-beside-ai-browser-one-toolbar-button-no-status-bar-at-all-a-manager-in-chat-settings)
- [Where the code came from, and the one MPL file](.claude/rules/logins.md#where-the-code-came-from-and-the-one-mpl-file)
- [Measured facts the design rests on](.claude/rules/logins.md#measured-facts-the-design-rests-on)
- [Capturing a sign-in, and deciding it worked](.claude/rules/logins.md#capturing-a-sign-in-and-deciding-it-worked)
- [Filling](.claude/rules/logins.md#filling)
- [Installing into the page](.claude/rules/logins.md#installing-into-the-page)
- [Passkeys: a virtual authenticator that holds nothing](.claude/rules/logins.md#passkeys-a-virtual-authenticator-that-holds-nothing)
- [Storage, export, import](.claude/rules/logins.md#storage-export-import)
- [Keeping password values from the assistants](.claude/rules/logins.md#keeping-password-values-from-the-assistants)
- [Saved logins for agents: they see an account and ask for a sign-in, never a password](.claude/rules/logins.md#saved-logins-for-agents-they-see-an-account-and-ask-for-a-sign-in-never-a-password)
- [Not built](.claude/rules/logins.md#not-built)

### [Favorite sites, pasted cookies and the prompt-injection guards](.claude/rules/favorites-cookies-security.md)

Favorites, Paste Cookies and the cookie tools, the `security.*` guards. Loaded with: `src/browser/favorites*.ts`, `src/browser/cookieAccess.ts`, `src/browser/siteApproval.ts`, `src/logins/cookie*.ts`, `src/core/securitySettings.ts`, `src/browser/browserController.ts`.

- [Favorite sites](.claude/rules/favorites-cookies-security.md#favorite-sites)
- [Cookies pasted into a page](.claude/rules/favorites-cookies-security.md#cookies-pasted-into-a-page)
- [Guards against prompt injection](.claude/rules/favorites-cookies-security.md#guards-against-prompt-injection)

### [The chat: layout, design and view modes](.claude/rules/chat-overview.md)

What the chat is, its layout, the design sources, Markdown, links, file icons, view modes. Loaded with: `src/chat/**`, `preview-src/**`, `media/chat.css`.

- [The AI Browser chat](.claude/rules/chat-overview.md#the-ai-browser-chat)
- [The layout, as asked for](.claude/rules/chat-overview.md#the-layout-as-asked-for)
- [The design, and where each part came from](.claude/rules/chat-overview.md#the-design-and-where-each-part-came-from)
- [View modes: Minimal, Compact, Standard](.claude/rules/chat-overview.md#view-modes-minimal-compact-standard)

### [The agents behind the chat: protocols and CLIs](.claude/rules/chat-agent-clis.md)

Claude Code and Codex protocols, Gemini over ACP, OpenRouter and local models, OpenCode, Pi. Loaded with: `src/chat/*Agent.ts`, `src/chat/*Protocol.ts`, `src/chat/agent*.ts`, `src/chat/agents.ts`, `src/chat/openrouter*.ts`, `src/chat/acp*.ts`, `scripts/test-*.mjs`.

- [The two protocols — measured, not documented](.claude/rules/chat-agent-clis.md#the-two-protocols--measured-not-documented)
- [Gemini CLI over ACP](.claude/rules/chat-agent-clis.md#gemini-cli-over-acp)
- [OpenRouter: an HTTP API and our own agent loop](.claude/rules/chat-agent-clis.md#openrouter-an-http-api-and-our-own-agent-loop)
- [OpenCode over ACP](.claude/rules/chat-agent-clis.md#opencode-over-acp)
- [Pi over its RPC mode](.claude/rules/chat-agent-clis.md#pi-over-its-rpc-mode)
- [Wiring of OpenCode and Pi](.claude/rules/chat-agent-clis.md#wiring-of-opencode-and-pi)

### [Titles, the context pie, plan limits and the "/" palette](.claude/rules/chat-usage-and-palette.md)

Chat titles, compacting, the plan-limit line and `U`, skills and commands. Loaded with: `src/chat/usageAlert.ts`, `src/chat/featureAi.ts`, `src/chat/agentProtocol.ts`, `src/chat/chatView.ts`, `preview-src/chat.ts`.

- [The chat title is written again as the conversation moves on](.claude/rules/chat-usage-and-palette.md#the-chat-title-is-written-again-as-the-conversation-moves-on)
- [The context pie and compacting](.claude/rules/chat-usage-and-palette.md#the-context-pie-and-compacting)
- [The plan-limit line, and the colour of `U`](.claude/rules/chat-usage-and-palette.md#the-plan-limit-line-and-the-colour-of-u)
- [Skills and commands: the "/" palette](.claude/rules/chat-usage-and-palette.md#skills-and-commands-the--palette)

### [The working folder, repositories, Git and GitHub](.claude/rules/chat-workdir-git.md)

Working folder, nested repositories, extra folders, GitHub copies and clones, the Files and GitHub tabs. Loaded with: `src/chat/workdir.ts`, `src/chat/repoWork.ts`, `src/chat/git*.ts`, `src/chat/github*.ts`, `src/chat/nestedRepos.ts`, `src/chat/fileExplorer.ts`, `src/chat/commitMessage.ts`, `src/chat/chatView.ts`, `preview-src/chat.ts`.

- [The working folder](.claude/rules/chat-workdir-git.md#the-working-folder)

### [The MCP composer tab](.claude/rules/chat-mcp-tab.md)

The agents' own MCP servers listed, attached, managed; the MCP call log. Loaded with: `src/chat/mcpServers.ts`, `src/chat/mcpConfigFiles.ts`, `src/chat/mcpCallLog.ts`, `preview-src/mcpTab*.ts`.

- [The MCP tab: the agent's own servers, attached to a conversation](.claude/rules/chat-mcp-tab.md#the-mcp-tab-the-agents-own-servers-attached-to-a-conversation)

### [The toolbar of skills and workflows](.claude/rules/chat-toolbar-workflows.md)

Toolbar skills, background runs, next prompts and checks, workflows with shell steps and routes. Loaded with: `src/chat/toolbar*.ts`, `src/chat/shellStep.ts`, `src/chat/workflow*.ts`, `src/chat/skillCatalog.ts`, `preview-src/markdownEdit.ts`.

- [The toolbar of skills](.claude/rules/chat-toolbar-workflows.md#the-toolbar-of-skills)

### [Finding the CLIs, processes, approvals and stored state](.claude/rules/chat-processes-approvals.md)

Binary discovery, process lifetimes, approvals and the approval menu, questions, refusals, what is kept. Loaded with: `src/chat/agentBinary.ts`, `src/chat/agentProcess.ts`, `src/chat/agentProtocol.ts`, `src/chat/chatTab.ts`, `src/chat/claudeAgent.ts`, `src/chat/codexAgent.ts`.

- [Finding the CLIs](.claude/rules/chat-processes-approvals.md#finding-the-clis)
- [Processes](.claude/rules/chat-processes-approvals.md#processes)
- [Approvals and the browser tools](.claude/rules/chat-processes-approvals.md#approvals-and-the-browser-tools)
- [Questions with choices: the turn waits on a form](.claude/rules/chat-processes-approvals.md#questions-with-choices-the-turn-waits-on-a-form)
- [Where it refuses to run](.claude/rules/chat-processes-approvals.md#where-it-refuses-to-run)
- [State that is kept](.claude/rules/chat-processes-approvals.md#state-that-is-kept)
- [Verified how](.claude/rules/chat-processes-approvals.md#verified-how)

### [Chat tabs, projects, the composer, queues and attachments](.claude/rules/chat-tabs-composer.md)

Tabs, project grouping, Workspaces panel, second opinions, sending during a turn, deferred messages, drafts, lists, attachments. Loaded with: `src/chat/chatView.ts`, `src/chat/chatTab.ts`, `src/chat/chatProtocol.ts`, `preview-src/chat.ts`, `media/chat.css`, `src/chat/workspacesTree.ts`, `src/chat/attachmentText.ts`, `preview-src/tabProjects.ts`, `preview-src/composer*.ts`, `preview-src/sendSchedule.ts`, `preview-src/attachment*.ts`.

- [Tabs: several conversations at once](.claude/rules/chat-tabs-composer.md#tabs-several-conversations-at-once)
- [Tabs grouped by project](.claude/rules/chat-tabs-composer.md#tabs-grouped-by-project)
- [The Workspaces panel: the chat's tabs by project, in the primary side bar](.claude/rules/chat-tabs-composer.md#the-workspaces-panel-the-chats-tabs-by-project-in-the-primary-side-bar)
- [Asking another agent: a second opinion in a new tab](.claude/rules/chat-tabs-composer.md#asking-another-agent-a-second-opinion-in-a-new-tab)
- [Sending during a turn: added to it, or queued after it](.claude/rules/chat-tabs-composer.md#sending-during-a-turn-added-to-it-or-queued-after-it)
- [Deferred messages 2.0: coloured cards, reordering, a send time](.claude/rules/chat-tabs-composer.md#deferred-messages-20-coloured-cards-reordering-a-send-time)
- [Drafts: a message put aside](.claude/rules/chat-tabs-composer.md#drafts-a-message-put-aside)
- [Lists and links while composing](.claude/rules/chat-tabs-composer.md#lists-and-links-while-composing)
- [Attachments](.claude/rules/chat-tabs-composer.md#attachments)

### [Sub-agents, the three surfaces, Exchange and history windows](.claude/rules/chat-agents-and-surfaces.md)

Agents the agent starts, the command table, Exchange sharing, loading only the last turns. Loaded with: `src/chat/core/**`, `src/chat/exchange*.ts`, `src/chat/chromeChat*.ts`, `preview-src/sidepanel*.ts`, `exchange-server/**`.

- [Agents the agent starts](.claude/rules/chat-agents-and-surfaces.md#agents-the-agent-starts)
- [One command table for the three surfaces](.claude/rules/chat-agents-and-surfaces.md#one-command-table-for-the-three-surfaces)
- [Sharing a chat with Exchange](.claude/rules/chat-agents-and-surfaces.md#sharing-a-chat-with-exchange)
- [Only the last turns are loaded](.claude/rules/chat-agents-and-surfaces.md#only-the-last-turns-are-loaded)

### [Finish sounds, keep-awake and voice messages](.claude/rules/chat-sound-awake-voice.md)

Sounds and system notifications, keeping the computer awake, the voice helper. Loaded with: `src/power/**`, `preview-src/chatSound.ts`, `src/chat/voice*.ts`, `native/voice/**`, `scripts/build-icon-font.mjs`, `scripts/build-voice-helper.mjs`.

- [Finish sounds](.claude/rules/chat-sound-awake-voice.md#finish-sounds)
- [Keeping the computer awake](.claude/rules/chat-sound-awake-voice.md#keeping-the-computer-awake)
- [Voice messages](.claude/rules/chat-sound-awake-voice.md#voice-messages)

### [Terminal tabs](.claude/rules/terminal-tabs.md)

node-pty, the screen model, xterm under the CSP, pins, the `terminal_*` tools, remote terminals. Loaded with: `src/terminal/**`, `src/chat/terminal*.ts`, `src/chat/remoteTerminal*.ts`, `src/mcp/terminal*.ts`, `preview-src/terminal*.ts`, `preview-src/remoteTerminal*.ts`, `scripts/stage-terminal.mjs`, `scripts/test-terminal.mjs`.

- [Terminal tabs: a real shell in the chat](.claude/rules/terminal-tabs.md#terminal-tabs-a-real-shell-in-the-chat)

### [Things that break silently](.claude/rules/breaks-silently.md)

The numbered list of runtime failures with no compile error. Cited across the code as "breaks-silently #N". Loaded with: `src/**`, `preview-src/**`, `scripts/**`, `package.json`, `media/**`.

- [Things that break silently](.claude/rules/breaks-silently.md#things-that-break-silently)

### [Special cases and non-obvious decisions](.claude/rules/special-cases.md)

The running log of quirks that have no feature section of their own. Loaded with: `src/**`, `preview-src/**`.

- [Special cases and non-obvious decisions](.claude/rules/special-cases.md#special-cases-and-non-obvious-decisions)
- [The plan card, and the plan pinned above the message box](.claude/rules/special-cases.md#the-plan-card-and-the-plan-pinned-above-the-message-box)
- [A bare `<input>` or `<button>` in a chat card is unstyled](.claude/rules/special-cases.md#a-bare-input-or-button-in-a-chat-card-is-unstyled)
- [Chats created by agents keep their own history budget](.claude/rules/special-cases.md#chats-created-by-agents-keep-their-own-history-budget)
- [Bash composer tab and native shell task tracking](.claude/rules/special-cases.md#bash-composer-tab-and-native-shell-task-tracking)
- [File history and terminal connection fixes](.claude/rules/special-cases.md#file-history-and-terminal-connection-fixes)
- [Trusted local Chrome and connection permissions](.claude/rules/special-cases.md#trusted-local-chrome-and-connection-permissions)
- [Session host migration bridge](.claude/rules/special-cases.md#session-host-migration-bridge)
- [Inline HTML visualizations](.claude/rules/special-cases.md#inline-html-visualizations)
- [Uploading files into a page: `browser_upload_file`](.claude/rules/special-cases.md#uploading-files-into-a-page-browser_upload_file)
- [Downloading files from a page: `browser_download`](.claude/rules/special-cases.md#downloading-files-from-a-page-browser_download)
- [Native page actions inspired by Stagehand](.claude/rules/special-cases.md#native-page-actions-inspired-by-stagehand)

### [Removed on purpose: do not reintroduce](.claude/rules/removed-on-purpose.md)

Features and code taken out deliberately, and why. Loaded with: `src/**`, `preview-src/**`, `package.json`.

- [Removed on purpose — do not reintroduce](.claude/rules/removed-on-purpose.md#removed-on-purpose--do-not-reintroduce)

### [Packaging, publishing and the release watch](.claude/rules/packaging.md)

The VSIX, Open VSX, per-agent listings, the Marketplace stub, update checks, the gitignored config files. Loaded with: `package.json`, `.vscodeignore`, `PUBLISHING.md`, `vscode-marketplace/**`, `listings/**`, `scripts/**`, `src/setup/update*.ts`, `src/mcp/gitignoreRule.ts`.

- [Packaging a VSIX](.claude/rules/packaging.md#packaging-a-vsix)
- [Open VSX is the only registry, and that is the whole distribution story](.claude/rules/packaging.md#open-vsx-is-the-only-registry-and-that-is-the-whole-distribution-story)
- [Per-agent listings on Open VSX](.claude/rules/packaging.md#per-agent-listings-on-open-vsx)
- [The Marketplace build is a second, stubbed extension in `vscode-marketplace/`](.claude/rules/packaging.md#the-marketplace-build-is-a-second-stubbed-extension-in-vscode-marketplace)
- [The real build watches for releases too](.claude/rules/packaging.md#the-real-build-watches-for-releases-too)
- [Both project config files are gitignored **in this repository**, and that is not a contradiction](.claude/rules/packaging.md#both-project-config-files-are-gitignored-in-this-repository-and-that-is-not-a-contradiction)

### [Known issues, not yet fixed](.claude/rules/known-issues.md)

Open defects that are understood and not fixed. Loaded with: `src/**`, `preview-src/**`.

- [Known issues, not yet fixed](.claude/rules/known-issues.md#known-issues-not-yet-fixed)
