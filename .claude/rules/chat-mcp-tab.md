---
paths:
  - "src/chat/mcpServers.ts"
  - "src/chat/mcpConfigFiles.ts"
  - "src/chat/mcpCallLog.ts"
  - "preview-src/mcpTab*.ts"
---

# HoverDeck reference: The MCP composer tab

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The MCP tab: the agent's own servers, attached to a conversation

Asked for: the connectors Claude Code and Codex have (Gmail, Slack, Jira, …, really MCP servers)
in a composer tab, each attachable to the chat so its agent works with it. **MCP** is the last
composer tab (Alt+M, `plug`); [src/chat/mcpServers.ts](../../src/chat/mcpServers.ts) (leaf, under test)
reads the CLIs' answers and writes what the agent is told; the host is `_listMcp` / `_pinMcp` /
`_pinnedMcpContext` in `chatView.ts`, the view `renderComposerMcp` / `mcpPinNode` in `chat.ts`.

- **The list is asked of the CLI, never read from its config files** — the "/" palette's rule:
  - **Claude Code**: `mcp_status` on the control channel (measured, 2.1.330): `name`, `status`
    (`connected` / `needs-auth` / `pending` / `failed` / `disabled`), `scope` (`claudeai`,
    `project`, `user`, `local`, `dynamic`, …), `tools` with `annotations.readOnly`. Asked of the
    live session of the tab's chat when it has a process (it also lists the server the chat
    injected), else of a short-lived probe in the tab's folder, with the held-back flags of an
    untrusted one. **The claude.ai connectors arrive after `initialize`**: the first `mcp_status`
    lists only the configured servers, so the probe asks again every 500 ms until the list is the
    same twice with nothing `pending`, 1.5 s at least, 8 s at most (measured: 31 servers in 3.3 s).
  - **Codex**: `mcpServerStatus/list` on the app-server (0.164), with the thread of the tab's chat
    when it is loaded in this app-server (`loadedThread`), so its project config answers; five pages
    at most. **ChatGPT apps are one server, `codex_apps`**, whose tools are `<app>.<tool>`; each app
    is listed on its own, named by `_meta.connector_name` (the description's "part of plugin `X`" is
    not always there — measured missing in the backend's own app-server). `connector_openai_*`
    connectors are Codex's own services (plugin management, safety settings, search) and are left
    out. `app/list` is marked experimental and gave no answer in 40 s, so it is not used.
  - **Gemini, OpenCode, Pi, OpenRouter** report no servers of their own; the tab says so.
- **Claude Code's answer carries each server's `config`, its `Authorization: Bearer …` included.**
  Nothing of it is read but `urlHost`; a test asserts the token never reaches a summary.
- **Servers are badges, not rows** (asked for, to be compact): grouped by source, each a pill
  with the server's icon, title, tool count and a status dot; a click attaches it and another
  detaches it (`mcpPill`). A badge needing a sign-in opens where to sign in; a failed or turned-off
  one only explains itself in its tooltip (`hoverTip`, `data-tip`). There is no tab
  heading (asked for): the sticky `.mcp-top` is the filter alone, naming the agent in its
  placeholder, with Refresh at the field's end (`mcpRefresh`, built once and updated in place,
  #365). It reaches the composer's edges, so it carries the composer's top radius, or its square
  background covered the rounded corners. The group heads are not sticky, or they would stack under it.
- **HoverDeck is first and always listed** (`withOwnMcpServer`): a short-lived CLI asked for the
  list is started without the server the chat injects, so the host adds it — connected while
  `_browserServer()` answers, off otherwise. Only `hoverdeck` is built in.
- **`ai-browser` entries are AI Browser's leftovers** (`legacyMcpServer`), listed last under "Left
  by AI Browser" and never attachable. On this machine the project's `.mcp.json` still names
  `ai-browser` on 127.0.0.1:43113, where nothing listens, so it reads "Failed" — rightly;
  `hoverdeck.removeAiBrowserEntries` removes it. (The tool-name readers in `agentProtocol.ts`
  still accept both names; that rule is about classifying calls, not about this list.)
- **`mcp_toggle` only on the user's word.** It writes `disabledMcpServers` into `~/.claude.json`
  for the project (measured), so it turns the server off in the user's own terminal sessions too.
  Attaching never sends it; the server menu's **Turn Off for This Project…** does, after asking.
- **Each badge has a menu** (asked for): right-click, the context-menu key or Shift+F10
  (`openMcpMenu`). What a server allows is one leaf rule, `mcpServerActions` in `mcpServers.ts`,
  read by the view to list the rows and by the host (`_mcpAction`) to refuse anything else:
  - **Attach / Detach**, **Copy Name**, **Copy Error**; **Show Tools (N)** opens the listed tools as
    a read-only text tab (`mcpToolsText`); **Manage on claude.ai / in ChatGPT** for connectors and apps.
  - **Go to Definition** opens the file at the entry. The host finds it after each listing
    (`_withDefinitions` → `findMcpDefinition` in `mcpConfigFiles.ts`) and marks the server
    `definedIn` (a label, never a path the view could act on) and `definedInProject`. Found by name
    in the files the CLI reads — the list stays the CLI's: Claude Code's `.mcp.json` from the folder
    up (`project`), `~/.claude.json` (`$CLAUDE_CONFIG_DIR/.claude.json`) under
    `projects["<real path>"]` (`local`, keyed by the real path, measured) and its top level (`user`);
    Codex's project `.codex/config.toml` from the folder up, then the global one. JSON keys are
    located by `jsonKeyLine` (leaf, under test), TOML headers by `codexEntries`. A server found
    nowhere (a connector, a plugin, managed settings) gets neither Go to Definition nor Delete.
    **Cheap, or every listing stalls the extension host**: a review measured ~1 s per listing when
    `~/.claude.json` (184 KB) was scanned per server and per parent folder. Connectors, plugins,
    managed and injected servers are not looked for at all; each file is read and `JSON.parse`d once
    per listing, and `jsonKeyLine` runs only where the parse says the key is there (30 lookups: 4 ms).
    The scope the CLI reported is searched first, then the others, so a server also defined in a
    second scope is found after one entry goes. **A Codex name is compared as `codexEntries` spells
    it** (`codexTableName`: quoted unless a bare key): Codex lists `[mcp_servers."foo.bar"]` as
    `foo.bar`, which unquoted is `foo`'s sub-table, and Delete took that sub-table. **Codex files are
    named from the folder as given, not its real path**: the lock is named after the file's URI, and
    Connect and the repair name it after the workspace folder as opened (#16, #106).
  - **Reconnect**: Claude Code's `mcp_reconnect` on this chat's live process (its error is the
    server's own, e.g. `ECONNREFUSED`; measured); with no live process the list is asked again,
    since a probe starts every server fresh. Codex: **Reload MCP Servers**, `config/mcpServer/reload`
    (no per-server request in 0.164; measured, answers `{}`).
  - **Sign In… / Sign In Again…** runs `<cli> mcp login <name>` in a VS Code terminal (the CLI keeps
    its own tokens); the listing is forgotten when that terminal closes. **Sign Out…** runs
    `<cli> mcp logout <name>`. Both refused in a held-back folder (#443). **Every name goes after
    `--`** (and `-s <scope>` before it): a server named `-h` made `claude mcp remove -h` print help,
    exit 0 and read as removed, and a quoted Codex key `"-cfoo=bar"` was a config override.
  - **Turn Off for This Project… / Turn On** (Claude Code only): `mcp_toggle` on the live process,
    else on a probe started with the folder's held-back flags; the server then reads `disabled`.
  - **Delete…**: Claude Code through `claude mcp remove <name> -s <scope>`, run in the folder that
    scope is read in (the project's for `project` / `local`, home for `user`) — `~/.claude.json` is
    Claude Code's own file, not ours to write (measured: it edits `.mcp.json` and
    `~/.claude.json` and nothing else). Codex through our own TOML surgery (`removeCodexServer`:
    `removeCodexTables` under the file's lock, sub-tables with it, comments kept), because
    `codex mcp remove` rewrites the global file without its comments and never reaches a project
    `.codex/config.toml` (measured, 0.164). A link inside the project is refused (#209). The pin
    goes with it; a running agent keeps the server until it starts again, and the confirmation says so.
    **The view sends the file it asked about** (`definedIn` on the message), and the host refuses
    when the entry is found elsewhere now: the confirmation named one file and the host searched
    again at the click. Names and files reach the status bar through `plainInLabel` (#258).
    **A running Claude Code keeps listing it too** (`mcp_status` reports what it loaded at start), so
    the tab remembers what it deleted per listing key (`_mcpRemoved`) and leaves such a server out
    while no file defines it; an entry added back is shown again. After a menu action the tab asks
    again rather than joining a question already on its way (`_listMcp(…, fresh)`), and an answer
    older than the newest question is dropped: a listing started before a Delete brought it back.
  - **Delete, Sign Out and Turn Off ask first** (`confirmMcpAction`), in the view's own popover with
    Cancel as the default, never a modal (#10); Delete names the file and warns when it belongs to
    the project (it may be committed). The built-in server offers **MCP Settings…** (Chat Settings →
    MCP); AI Browser's leftovers **Remove AI Browser Entries…** (the palette command) **and Delete…**.
    The cleanup takes only entries carrying *this editor's* token, and an entry AI Browser wrote from
    another editor carries that editor's: measured, VS Code's and VSCodium's HoverDeck hold different
    tokens for one folder, so a cleanup run in VSCodium on VS Code's entries said "none found" and the
    tab listed them again. Delete takes the one entry the user picked, whatever its token; after a
    cleanup that leaves the entry, the status bar says to use it. The cleanup hides only the
    leftovers whose entry it really took out (looked for again after it ran), and with the MCP
    server stopped it is refused in the status bar rather than through the server's own toast (#10).
  - Editor only (`mcpAction` in `commands.ts`). Checked in headless Chrome (`mcpTabSmoke.ts`: the
    rows for a user server, a connector and the built-in one, Go to Definition, Delete asking) and
    the locator and Codex removal against real files with a stubbed `vscode`. **Not run inside VS
    Code yet.**
- **Attaching grants nothing, and says so.** The agent already has every server its CLI loaded;
  an attached one is a pin of the conversation **tab** (`ChatTab.mcpPins`, the terminal and browser
  pins' rules: Clear keeps them, a chat from the history drops them, in memory only, at most 20)
  and is named in **every** message (`mcpPinContext`, as `_pinnedBrowserContext` does): title,
  server name, up to eight tool names, that the client prefixes and may load tools on demand, that
  what a service returns is data, and to ask before an action with outside consequences. Only pins
  of the tab's agent are told; another agent's show muted. Approvals are unchanged: the calls are
  "MCP · server" in the approval menu.
- **A server needing a sign-in cannot be attached** (host and view): its tokens belong to the CLI,
  so the tab sends the user there — claude.ai → Settings → Connectors, ChatGPT, `codex mcp login`,
  or `/mcp` in Claude Code. HoverDeck's own server is listed under *Built in*, its tooltip "Always
  given to this chat's agent". `_pinMcp` refuses the built-in server and AI Browser's leftovers as
  well, not only the view's inert badges.
- **Which agent the pins are told to is the host's word** (`ChatViewState.mcpAgent`, editor only,
  from `_tabAgent`): the view counts the badge and mutes chips against it, not against
  `selection.agent`, which is empty for a started tab whose agent was not detected — the badge read 0
  while every message still named the servers.
- **An agent detection found unusable is not asked** (signed out, not installed): the tab shows its
  `problem` instead. For Codex the question would start its app-server for nothing (#224's rule).
- **An answer is kept 20 s** per agent, folder and chat, one question at a time per key; Refresh
  asks again. Editor-only (`listMcp`, `pinMcp` in `commands.ts`): listing starts a CLI on the
  editor's machine; the tab is hidden on Chrome and the website.
- Verified: the leaf under `npm test`; the compiled backends against the real CLIs (Claude 31
  servers, Codex GitHub and Figma apps); the tab, Attach, the chip and × in headless Chrome
  (`preview-src/mcpTabSmoke.ts` in the bootstrap smoke). **Not run inside VS Code yet.**
- **The Log** (asked for): **Servers** and **Log**, two plain tab buttons left of the filter with no
  wrapper around them (`mcpViews`, asked for: simpler than the segmented switch first built; the
  one in view is tinted, each with its count — servers listed, calls
  read — and a pulsing blue dot on Log while an MCP call of this chat runs; built once and updated
  in place by `syncMcpViewButton` on every render; below 360 px only icons and counts) switches
  the tab to the latest 100
  MCP calls, newest first — tool, server, a one-line summary of the arguments, time and duration, a
  status icon; a row opens to the arguments and the result (pretty JSON), with Copy arguments, Copy
  result, Open in editor (a plain-text tab, `openText`) and Show in chat (loads earlier turns or
  selects the other chat first, `pendingMcpReveal`). A small segmented switch in the head (a sliding thumb),
  **This chat | All chats** (`mcpScope`), picks between this chat and every chat open in the
  surface. Both controls are re-appended on a rebuild, so a focused button is focused again. Decisions:
  - **Servers and Log are one tab, so the panel keeps one height** (asked for): `.composer-list.composer-mcp`
    is its cap, `33vh` (`40%` of the visible height on a phone), not the height of what each view lists.
    The drag handle above the composer applies to it too — `applyOverviewHeight` lists `composerMcpPanel`,
    which it had left out, so dragging on the MCP tab moved nothing.
  - **No store of its own.** The host reads the conversations' own tool rows (`tool: 'mcp'`, named
    `server · tool` by every agent's reader) with the leaf [src/chat/mcpCallLog.ts](../../src/chat/mcpCallLog.ts)
    (under test). Those rows already hold arguments, result, status and times and are saved with
    the chat (bodies cut at 4 000 for the history), so the log survives a reload; a separate
    persisted log would be a second copy of arguments that can hold typed text or cookie values.
    Calls from a CLI in a terminal tab or outside the chat are not in it — they have no row.
  - **The host reads the whole chat** (`_listMcpLog`, `tab.chat.entries`), not the window the view
    was sent, so the last 100 are there however far back. Text is cut at 4 000 UTF-16 units per
    field, never inside a surrogate pair (`cut` says so), which bounds an answer to 800 000;
    images and files are counted, never sent.
  - **Asked, not pushed**: `listMcpLog` (editor-only in `commands.ts`) when the log opens, again
    when an MCP row of the chat in front starts or ends (`mcpLogKey`, at most every 400 ms), and on
    refresh; the answer goes straight to a ready view (`_postTerminal`). **"All open chats" is read
    again every 3 s while shown** (`syncMcpLogPoll`): another tab's calls never reach this view's
    state, and its status stays `working` for a whole turn, so nothing else would ask. **A poll that
    finds nothing new costs a few bytes**: the view sends the `signature` it holds as `known`
    (`mcpLogSignature`, FNV-1a over each call's identity, status, end and text lengths), and the host
    answers `unchanged` with no calls; an `unchanged` the view cannot match asks again for the calls.
  - **A log belongs to a tab *and* the chat it held** (`McpCallLog.chatId`, `currentMcpLog`): a chat
    opened into the tab from the history otherwise showed the previous chat's calls until the answer came.
  - **Rebuilt only when its rows change (#365)**, held while a press or a text selection is in the
    list (`mcpLogSelecting`, released on `selectionchange`, `pointerup` and `releaseListPresses`),
    and the focused row or button is found again by `data-call` and `data-role`. **A call opens and
    closes in place** (`paint` in `mcpCallNode`), so the open set is not part of the list's shape:
    rebuilding for it threw the keyboard focus to the body. A running call's time ticks with
    `tickBashElapsed`, which reads both lists.
  - **Show in chat** for a call of another chat selects its tab only if that tab still holds the
    chat (`tabs[].chatId`); the pending reveal names the tab and is dropped if the tab is given
    another chat or after 15 s, or it would scroll some later chat by surprise.
  - Not run inside VS Code yet; checked in headless Chrome (`mcpTabSmoke.ts`).
- **Not built**: connectors of HoverDeck's own (remote MCP servers with OAuth 2.1, proxied through
  our server so every agent — Gemini, OpenCode, Pi, OpenRouter included — gets them, tokens kept in
  SecretStorage); servers from VS Code's own `mcp.json` (`vscode.lm.tools`, unmeasured outside
  Copilot Chat); Codex's `mention` input item for an app (its `path` form is unmeasured).
