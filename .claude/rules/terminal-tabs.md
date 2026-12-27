---
paths:
  - "src/terminal/**"
  - "src/chat/terminal*.ts"
  - "src/chat/remoteTerminal*.ts"
  - "src/mcp/terminal*.ts"
  - "preview-src/terminal*.ts"
  - "preview-src/remoteTerminal*.ts"
  - "scripts/stage-terminal.mjs"
  - "scripts/test-terminal.mjs"
---

# HoverDeck reference: Terminal tabs

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Terminal tabs: a real shell in the chat

Asked for: a terminal inside the chat, beside the conversations, that the chat's own agents can
read and — with the user's approval — type into. A terminal tab runs a real shell (or the Claude
Code / Codex CLI itself) in a pseudo-terminal on this machine, drawn with xterm.js. It is **not**
VS Code's integrated terminal: no `createTerminal`, no proposed terminal API, nothing the editor's
terminal panel knows about. It is built in four layers, each with its own leaf modules under test:
the PTY in the extension host (`src/terminal/terminalHost.ts`), a headless screen model beside it
(`src/terminal/screenModel.ts`), the tab and its set (`src/chat/terminalTab.ts`), and the xterm
view (`preview-src/terminalView.ts`). Everything below was built in this order and reviewed twice;
the review's confirmed findings are breaks-silently #526 onwards.

#### The data model and the strip

- **Terminal tabs are not conversations.** `ChatViewProvider._terminals` (a `TerminalSet`) holds
  them and the front terminal id; `_tabs`, `_active`, `state.tabs` and `state.activeTab` stay
  conversations only. `aiBrowser.chat.tabLimit` never counts terminals; `aiBrowser.chat.terminalLimit`
  (8, 1–20, `application`) does, and starts still in flight are counted (`_terminalsStarting`), so
  two quick presses cannot pass it.
- **In the strip they come after the conversations** (`StripTab` in `preview-src/terminalTabs.ts`),
  with a mark for running, exited (muted), unread output (`unreadQuietMs`, 2 s of quiet while not in
  front), pinned, and the agent typing. `frontStripId(state)` replaces `activeTab` for the active
  mark, the drawer and the tab-switch animation. Draggable like a conversation tab, within the terminals only (`placeTerminal`, `TerminalSet.place`; dropped on a conversation it goes before the first terminal, since the strip lists conversations first), in the strip and from the overflow dropdown, never across surfaces (no token, no draft); no Move rows; double-click or F2
  renames; the context menu has Rename, Restart, Ask agent, Send to chat, Allow remote access and
  Close. Closing a running terminal asks inline ("Stop and close").
- **Leaving a terminal for a conversation goes through `_leaveTerminal`, and the composer's focus
  through `_focusInput`**, which posts `focusInput` only after the state that removes the terminal
  from the front (`terminalFocus.test.ts` guards both). `terminalFront` is cleared explicitly by the
  paths that bring a conversation forward and never through the `_active` setter; closing a
  background conversation does not take the front.
- **Tab context menus are grouped with dividers** (`MenuItem.separator`, `.menu-separator`): a terminal's is Rename / Restart, then the agent rows (Ask agent, pause, send to chat, website access), then Close terminal; a chat's is the pinned terminals, the Move rows, then **Continue in VS Code terminal** (named so it is not read as the strip's own terminal tabs) and **Continue in terminal tab**, then Close chat, Close other chats and Close all chats (asked for; Close chat is always listed). The terminal toolbar no longer repeats the tab's name; the folder is its tooltip.
- **Close other / all chats** close conversations only, never terminal tabs. With nothing among them that `asksBeforeClose` (working, queued, skill runs, pinned), they close at once; otherwise one question in the close popover under the tab the menu was opened on (`closingMany` beside `closingTab`, `closeManyFromStrip`): "Close N chats?", naming how many are working and how many pinned. The view then posts one `closeTab` per tab, the tab in front last (`closeChats`); no protocol change. Closing the last one leaves a fresh tab, as a single close does.
- **Continue in terminal tab** (`resumeInTerminal` with `where: 'tab'`, also in the "/" palette; offered only while `terminalSupport.available`) is Continue in VS Code terminal with the agent's CLI in one of this surface's own terminal tabs: the same resume arguments, the same Codex release and wait for the chat's process to exit (`JsonLineProcess.stopped()`), the chat tab closed first. `_resumeInTerminalTab` checks terminal support, that agent among `support.agents`, and the terminal limit before anything closes. The tab's process comes from `_terminalStarter(cwd, agent, { args, chatId })`, which adds the held-back flags, the browser server and **that conversation's** browser tab (`_browserCliLaunch(agent, chatId)`), so Restart on the terminal resumes the same conversation again. The history panel's terminal button still opens a VS Code editor terminal. Not run inside VS Code yet.
- **A terminal can move between surfaces** (asked for): its tab menu has *Move to a new window*, *Move to a new tab*, *Return to main window* (only in a panel; the side bar surface is flagged `ChatSurface.main`) and a row per other open surface. `TerminalSet.release` takes the tab out without ending it and `adopt` puts it in another set (`TerminalTab.rehome` re-points its post, change and front callbacks); the PTY, the screen model, pins (held by conversation tabs, found across surfaces) and the website-sharing mark all stay. The moved tab's view is detached first, so what was in flight is given back and the new view's `terminalAttach` gets a replay. A new tab or window is a panel with a fresh conversation (`_detachTerminal`); a panel left with no conversation and no terminals closes (`closesEmptyPanel`). Chrome and the website do not get these (`moveTerminalTo`/`moveTerminalToNew` are `editor()` in `commands.ts`).
- **Each surface owns its terminals** — the side bar and every chat panel — and kills them in its
  own `dispose()`. A panel that still has terminals is not closed by moving its last conversation
  away (`closesEmptyPanel`), since disposing it kills their shells (#533). **Terminals survive a restart of the editor** (asked for), not as processes — a PTY dies with its
  extension host — but as tabs: `_saveTerminals` keeps each one's name, folder, agent, shared mark and the last
  150 000 units of its screen in `workspaceState` (`<tabs key>.terminals`, its own key, not `openTabs`), every
  15 s while any exists, 4 s after a change and at dispose. `_restoreTerminals`, on the view's first `ready`
  (after detection, so agents are known), starts a fresh shell or agent CLI in the saved folder (the window's, then
  home, when it is gone) with the saved screen as `history`: `TerminalTab` shows it above the new process's
  output on every attach and remote replay, followed by a dim "restored after restart" line, and a leading
  `ESC[?1049l` so a full-screen program that was open does not strand the screen. The shell's own history
  (zsh/bash `HISTFILE`) is what an up-arrow brings back; an agent CLI starts a new conversation. **A save never
  runs before the restore finished** (`_terminalsRestored`), or a window that never opened the chat would write an
  empty list over the saved one.
- **Where to start**: the first existing folder of the front conversation's `cwd`, the window's
  folder, home (`chooseTerminalCwd`). The palette has **AI Browser: New Terminal**
  (`aiBrowser.chat.newTerminal`, optional `'claude'` / `'codex'`), and the strip's "+" and New Chat
  menus offer a shell and each agent found.
- **An agent terminal** is offered for every agent the registry found with a binary (`_terminalAgents`, so a
  future agent appears with no change there); Gemini was added on request. It starts the agent's own CLI. Claude Code and Codex get the browser MCP server injected by `_browserCliLaunch`, the
  code the terminal hand-over uses (#517): Claude a `0600` `--mcp-config` file removed when the tab
  exits, closes or restarts; Codex `-c` overrides with the token in `AI_BROWSER_MCP_AUTH`, never
  argv. A folder held back gets `--setting-sources=user --strict-mcp-config` (#443). OpenCode and Pi get it too, through
  the environment and a server-only Pi extension (see [OpenCode and Pi's wiring](chat-agent-clis.md#wiring-of-opencode-and-pi)). **Gemini
  gets no injection** — it reads MCP servers from settings files only, so its terminal has the browser tools only after
  Connect Gemini CLI, which HoverDeck does not have (the menu row says which); a held-back folder
  gets `GEMINI_CLI_TRUST_WORKSPACE=false`, as the chat's own Gemini does. The three remote command readers accept `gemini` too.

#### Something is running in it: the tab's name flows

Asked for: a terminal with something running shows it on its tab. `TerminalTabSummary.working` (set from
`ActivityTracker` in `terminalControl.ts`, under test) puts the class `terminal-working` — a highlight flowing along
the name — on the composer's **Terminal** tab (the front conversation's own terminal), the strip's terminal tabs and
the tab list; the collapsed strip pulses its icon instead. Tooltips say "Running a command" / "Working".

- **A shell is asked, not guessed at**: `TerminalSession.foregroundBusy` compares the terminal's foreground process
  group with the shell's pid (`ps -o tpgid=` on macOS, `/proc/<pid>/stat` on Linux; Node has no `tcgetpgrp`).
  Measured on zsh (`-l`, `-f`), bash and sh: equal at the prompt and with a `&` job, different during `sleep` and
  `cat`. So a silent command counts, a dev server and an open vim count for as long as they run, and **a background
  job does not**. The process *name* was turned down: a script run by the same shell, or an `exec fish` in a
  profile, reads wrong.
- **No timer at an idle prompt**: a look comes 250 ms after an Enter or output (at most one a second), and every
  5 s while a command runs. The first yes is confirmed by a second look, or every `ls` would flash the tab.
  A look that fails on a shell that has answered before changes nothing and is repeated a second later; the third in
  a row (`activityMissLimit`) gives the shell over to the output rule below.
- **An agent's own CLI (`agent` set) is judged by its output**, since it has the terminal for as long as it lives:
  0.7 s of continuing output that is not the echo of typing starts it, 2 s of quiet ends it. Windows, where nobody
  can be asked, uses the same rule for shells. A `claude` typed into a plain shell is a command, so its tab flows until it exits.
- **The class must not be called `working`**: `.working` is the thread's working line (a flex row with a gap) and
  pulled "T erminal" apart. `background-clip: text` sits on the element with the text (#360).
- Chrome and the website get `working` too (`remoteTerminalView`); the Workspaces panel leaves it out of its signature.
  Reduced motion: a dotted underline, no movement.
- Checked: `scripts/test-terminal.mjs` (real zsh), `terminalWorkingSmoke.ts` in headless Chrome
  (`node scripts/test-visualizations-browser.mjs --brokers`). **Not run inside VS Code or on Windows yet.**

#### The host: node-pty, the shell, flow control

- **node-pty is staged, not installed**: `scripts/stage-terminal.mjs` copies `lib/` and the four
  darwin/win32 prebuilds (no `.pdb`, tests, maps or `.d.ts`; 5.1 MB of 62) into
  `out/terminal/vendor/node-pty`, `chmod`s each `spawn-helper` to `0755` (a zip does not promise the
  bit, and without it every macOS spawn fails with `posix_spawnp failed`), and exits 1 if the package
  is missing — see [Build](build.md#build). `terminalHost` loads it from there, relative to `__dirname`.
- **Availability is decided without a spawn** (`terminalAvailability`, cached): darwin and win32 on
  arm64/x64 need their prebuild files by name, then one load. **Linux has no terminal**: node-pty
  1.1.0 ships no Linux prebuild, so it is reported unavailable with that reason, unless a local
  node-gyp `build/Release` was staged. `state.terminalSupport` carries the answer, after
  `_blocked()` — below 1.106, Restricted Mode and a remote window refuse first, since a shell in an
  untrusted folder or on the wrong machine is the hazard #208 and #225 describe.
- **The shell comes from the user's own profile only.** `terminal.integrated.defaultProfile.<os>`
  and `profiles.<os>` are read with `inspect()`, and only the user's values and the defaults count
  — a workspace's never, unlike VS Code, which ignores them only in an untrusted workspace (#528).
  `resolveShell` takes `path` as a string or a list, `${env:…}`, bare names on `PATH`; fallback is
  macOS `$SHELL -l` → `/bin/zsh` → `/bin/sh`, Linux `$SHELL` → `/bin/sh`, Windows `%COMSPEC%` →
  `powershell.exe`.
- **The environment is scrubbed** (`scrubEnv`): `VSCODE_*`, `ELECTRON_*` (`ELECTRON_RUN_AS_NODE`
  above all), `NODE_OPTIONS`, `AI_BROWSER_MCP_*`, `CLAUDECODE` (#333) and `TERM_PROGRAM*` go;
  `TERM=xterm-256color`, `COLORTERM=truecolor`, `TERM_PROGRAM=ai-browser` and, with no locale set
  (an editor started from the Dock), `LANG=en_US.UTF-8` come; an agent terminal's own variables go
  back on last, on purpose.
- **Flow control in UTF-16 units**, the only unit the view can count: `seq` is the cumulative end
  offset of what was delivered, the view acknowledges `data.length` after xterm has parsed it. The
  PTY pauses above 1 MB un-acknowledged and resumes at 256 KB. `TerminalTab` drops (and acknowledges
  at once) output while no view is attached, counts what it posted (`_inflight`) and gives it back on
  attach, detach, restart and exit, so a reloaded view can never leave the shell paused (#529).
  The emulator's backlog is part of the same rule (below).
- **Replay**: on every `terminalAttach` the host posts `terminalSettings` then a `terminalReplay` —
  the delivered tail, at most ~256K units, cut by `safeTailStart` outside surrogate pairs and
  CSI/OSC/DCS sequences — and the view drops `terminalData` with `seq <=` the replay's. Restart
  replays `\x1bc`. Colours and alternate-screen state are not reconstructed, so vim or htop after a
  reload draws a best-effort screen. **Replay is never acknowledged** (#530).
- **Output goes through `_postTerminal`**, straight to a ready view, never `_postMessage`, which
  queues for a view that has not said `ready` and is diverted during a remote command (#531).
- **Kill**: SIGHUP to the shell's process group (node-pty makes it a session leader), SIGKILL after
  3 s; Windows `pty.kill()`. A write over 1 MiB is dropped by the session, which is why every path
  in front of it is capped below (#532).

#### The screen model: what an agent reads

An agent reads a terminal as a **screen**, not as bytes. Every PTY batch is also fed into a
headless xterm.js (`@xterm/headless` 6.0.0, pinned **exactly** to `@xterm/xterm`'s version so
host and view parse alike; the stage script refuses to run when they differ). Measured: the raw tail
stacks every repaint of an Ink UI (Claude Code, Codex), glues positioned rows and mixes the
alternate screen in; the emulator gives the last frame. The stage step copies the one minified
`lib-headless/xterm-headless.js` (183 KB, no map) to `out/terminal/vendor/xterm-headless` with
`@xterm/xterm`'s `LICENSE` (the headless package ships none). `terminalHost.ts` takes the model
through an injected factory, since a module `npm test` loads may not import it as a value.

- **Read**: the viewport by default; `scrollback: true` the retained buffer (newest 500 lines);
  `since: <cursor>` the lines from that checkpoint's row on, so a progress bar is re-sent whole and
  never duplicated. A cursor is `<generation>.<seq>` with a random generation per model, so one from
  another terminal or a restarted shell is refused, not misread. Caps: 12 000 characters by default,
  40 000 hard, 2 000 per line. In the alternate screen the viewport is always the answer.
- **Wait**: `idle` (the screen's signature unchanged for `quietMs`, 800 by default — a spinner never
  goes idle, a silent compile does), `text` (a literal match, which the typed command's own echo
  also satisfies — the tool's description says so), `command` (an OSC 133/633 `D` mark after a `C`
  or an Enter, then 60 ms of quiet; without shell integration it falls back to idle). Exit ends every
  wait; 120 s at most. A read settles the emulator first (bounded 250 ms), or it would see nothing
  just written.
- **OSC 133/633 and OSC 7 are parsed when a shell emits them; none is injected** — no shell
  integration scripts are installed.
- **Degraded mode**: no emulator (a load failure, a backlog that overflowed) reads the raw tail
  through `plainText` and says `degraded: true`.
- **Never subscribe to the headless terminal's `onData`** (#534), and **its write queue is flow
  control** (#535).
- About 7 MB per terminal at the 3 000-line scrollback; 20 terminals is ~140 MB.

#### The webview: xterm under the chat's CSP

- **Loaded lazily** (`import('./terminalView')`) the first time a state names a terminal, behind
  `__TERMINAL__` — see [esbuild](build.md#esbuild); xterm's stylesheet is `media/xterm.css`, linked before
  `chat.css`.
- **xterm 6 writes inline `<style>` elements and `style` attributes**, both refused by a `style-src`
  without `unsafe-inline`. `terminalCsp.ts` installs, before the first terminal, a `createElement`
  wrapper giving every `<style>` the script's nonce (read from `document.currentScript.nonce` in
  `chat.ts`'s first statements — it is `null` later) and a `setAttribute('style', …)` shim writing
  `style.cssText`; the host adds `'nonce-…'` to `style-src`. Measured under the exact policy: three
  sheets applied, truecolor right, no violations. **Re-measure on every xterm upgrade.**
- **The nonce makes any string xterm puts in a `<style>` CSS on the chat page**, so the font family
  (`terminal.integrated.fontFamily`, `editor.fontFamily`, `--vscode-editor-font-family`) must pass
  `safeFontFamily` — bare or quoted names, none of `; { } < > \ ( ) / : @ !` — or becomes
  `monospace`. Written twice, `terminalLogic.ts` and `terminalTheme.ts` (#526).
- **Layout**: `.terminal-main` beside `.chat-main`, the one not in front `visibility: hidden` and
  absolutely placed — **never `display: none`**, which resets the thread's scroll and zeroes the
  size `FitAddon` measures (#474's class). `open()` waits for a non-zero size; one rAF-debounced
  `ResizeObserver` per terminal; attach after the first fit, resize only when cols or rows change.
  Banners that live in `.chat-main` (the Chrome pairing Allow/Deny, refusal lines) are kept visible
  over a terminal (#538).
- **Keys** (`terminalKeys.ts`): mac Cmd+C/V/A copy, paste and select all, Cmd+←/→/Backspace send
  line-start/end/kill, other Cmd chords go to the workbench; elsewhere Ctrl+Shift+letter goes to the
  workbench except C/V, Ctrl+C copies only with a selection (else it is SIGINT), Ctrl+V and
  Shift+Insert paste; F1, Ctrl+Tab, Ctrl+PageUp/Down pass everywhere. Escape inside a terminal is the
  terminal's. **OSC 52 is swallowed**: a program cannot write the clipboard.
- **Clipboard is host-mediated**: copy through the host, paste by `terminalPasteRequest` →
  `env.clipboard` → `terminalPaste`. **Every paste is sanitised** (`sanitizePaste`: no ESC, C0 but
  tab/CR/LF, DEL, C1) — xterm's own paste event included — because an `ESC[201~` inside the text ends
  a shell's bracketed paste early and the rest runs as typed (#527). Paste over 990 000 characters is
  refused aloud; input goes out in 64 KiB slices (`splitInput`, never halving a pair) (#532).
- **Theme**: the editor's `terminal.*` colours, `--terminal-background` over xterm.css's black
  `.xterm-viewport`. Settings arrive as `terminalSettings` (range-checked; out of range left out).
- **Links**: http/https only, by a link provider of our own (`terminalLinks.ts`, double-width aware);
  Cmd/Ctrl-click opens externally, a click opens in the built-in browser.

#### The toolbar, and the key bar for phones

One toolbar, a single row at the very bottom of the terminal (`nowrap`, `overflow: hidden`), in three zones — state, lease and the icon-only Insert, Browser and Messages on the left; Ask agent and Send to chat in the middle; the icon-only Clear and Scroll to bottom at the right — built once and changed in place (#365), the labels hidden below a 520 px terminal. **It is compact** (asked for: at least a quarter lower): 24 px buttons (`--terminal-tool-h`) and 2 px padding make a 28 px row where it was 37 px, and an icon-only button is a 24 px square with 7 px corners (asked for: a 26 px row left them rectangles); a coarse pointer keeps 40 px buttons. **Its details, asked for as "the best UX you can"**: tooltips are drawn by the chat's `hoverTip` (`data-tip`, the toolbar's `tooltip` option; each button carries an empty `title` so the row's folder tooltip does not show under it); the row is one tab stop and ←/→/Home/End move inside it (`rovingIndex`, the ARIA toolbar pattern); a press has a firmer background and half a pixel of travel (none under reduced motion); Ask agent's spark is in the accent colour as the row's main action; **Scroll to bottom follows the scroll** (`trackScroll` in `terminalView.ts`, from xterm's `onScroll`, `onWriteParsed` and a wheel): dimmed at the end, plain when scrolled up, accent with a dot when output arrived below (`ScrollState`, `scrollTip`); the ended state is a pill, red for a non-zero exit code; the messages toggle shows a selected background while the conversation is shown. A vertical panel at the terminal's right was built for the same request and turned down — the request was a lower row, not a side panel. What it carries: name and state,
**Ask agent**, **Send to chat** (the selection, or the last lines, as a `selection` chip — fenced,
control characters out, at most 200 000 characters), **Insert** (+) and **Browser** (a globe beside it: the chat's own globe menu, VS Code browser or Chrome), Clear, Scroll to bottom, and
**Show / Hide messages** (an eye when the conversation is shown, a comment when it is not; its state is keyed on
`data-messages-state`, since the toolbar creates it already labelled "Show messages"). Pause agent input lives in the
tab's context menu only. Its buttons prevent default on
pointer and mouse down, so the terminal keeps the keyboard. Below the terminal, on a coarse
pointer (or forced per device), the **key bar**: Esc, Tab, sticky Ctrl/Alt, arrows honouring DECCKM
(`ESC O A` in application mode — vim, less, tmux), Home/End, a Ctrl+letter strip and a drawer.
Every byte from xterm, the key bar, the touch proxy textarea and paste goes through one funnel
(`sendInput` → `splitInput` → `terminalInput`). On touch, resizes are debounced 150 ms while the
soft keyboard animates, and only an explicit focus opens the keyboard. Per-device preferences (key
bar, keyboard type, pinch font size) live in `localStorage`, since on the website the phone is not
the editor's machine.

#### Pins, Ask agent, watch-only, the typing gate

- **A pin gives one conversation's agent a terminal** (`src/chat/terminalPins.ts`): one owner per
  terminal, several terminals per conversation, held by the conversation **tab** — Clear and "Close
  this chat, start …" keep it, a chat from the history drops it, a move between surfaces keeps it.
  In memory only. Pinning to another tab moves it, with a notice in both conversations.
- **The agent is told by its next message** (`pinAnnouncement`, re-sent when `pinSignature`
  changes): tool names by suffix (#144), the name through `plainInPrompt`, terminal output declared
  data, never any output itself. A send that did not reach the agent clears the "told" mark, so it is
  told again (#540).
- **Ask agent** (toolbar or tab menu) pins the terminal to a new conversation or an open one, with
  the selection as the question — the terminal stays in front and that conversation docks under it (messages shown,
  its message box focused: `focusInput` with `dock`), with no switch to the chat tab; **"+" → Terminal…** in the composer pins an existing terminal, or a
  new one, to this conversation (opened on `setTimeout(0)`, or the same click closes it). A row past
  the tab limit is disabled with its reason. Its menu is grouped under headings (asked for), through
  `menuGroups` like the "+" and Insert menus: **New chat with** (one row per agent, labelled with the agent's
  name alone, since the heading says "new chat"; or one disabled "No agent available") and **Open chats**. On the
  website the new chats are hidden by the form rule and their heading goes with them.
- **Send to chat** (toolbar, tab menu, the touch bubble's Chat) asks which open conversation gets the text (asked for:
  it went to the one in front, often not the one meant): a menu of every open chat, the one in front first and
  checked (`chatTargetRows`, `sendToChatMenu`). The text is taken when the button is pressed, before the menu takes
  focus off xterm; `terminalToChat` carries `tabId`, the host checks it and brings that conversation forward. No
  `tabId` (an older view) still means the one in front.
- **Watch only** (`mode: 'watch'`): the agent may read, never type (`watchRefusal`). It is set **after** the pin,
  never before (asked for): a switch in the terminal toolbar right of Ask agent and Send to chat
  (`terminal-tool-watch`, `role="switch"`), shown only while a conversation holds the terminal, which re-pins it to
  that conversation with the other mode; the pin chip's menu has the same row. The Ask agent and "+" → Terminal…
  menus no longer carry a pre-pin Watch only toggle, so every new pin starts in control mode. The refusal
  comes after the CLI's approval card, so an approved card can still end refused.
- **The typing gate** (`AgentTypingGate`, `terminalControl.ts`): agent input is refused for
  1.5 s after the user typed in that terminal, with `retryAfterMs`; **Pause agent input** is the
  emergency stop — every agent input refused until resumed, reading still allowed. Only the user's
  input feeds the gate. The agent's own input draws the "typing" mark for 3 s.

#### The composer's Terminal tab: one terminal per conversation

Asked for: a **Terminal** composer tab (Alt+T) beside Chat, Workflows, Activity and the rest, holding a real
terminal that belongs to the conversation — **just the terminal, no toolbar, no key bar buttons** — which the
user can attach to the chat so its agent writes into it through the `terminal_*` MCP tools.

- **It is an ordinary terminal tab with a mark**: `TerminalTabSummary.composerOf` names the conversation tab
  that owns it, and the host keeps the pair in `_composerTerminals` (tab id → terminal id). Same PTY, screen
  model, flow control, pins and one-shot grants as every terminal; nothing about the MCP path is new.
- **Named "Own terminal"** (asked for; it was "Chat terminal N"): `nextTerminalName` with `bare`, so the first is plain "Own terminal" and another conversation's gets "Own terminal 2".
- **Started on first opening**: the view posts `openComposerTerminal { tabId }` (once per tab, editor-only in
  `commands.ts`); `_openComposerTerminal` creates it in the conversation's folder and **pins it to that tab**
  in control mode. A right-click on the Terminal tab button detaches or re-attaches it, toggles Watch only
  and restarts it — the same `pinTerminal` messages the strip uses.
- **It is never in the strip**: `chat.ts`'s `splitComposerTerminals` takes composer terminals out of
  `state.terminals` before anything renders, and `routeTerminalMessage` sends their output to a second,
  `embedded` `createTerminalView` (no toolbar, no `terminal-front` class) inside `.composer-terminal-panel`.
  The host refuses `selectTerminal` for one, so it can never be put in front of the chat.
- **It does not count and is not kept**: the terminal limit, `closesEmptyPanel` and the restore guards use
  `_stripTerminalCount()` (size minus composer terminals); `_saveTerminals` leaves it out — it is restarted
  fresh when the tab is opened again. It closes with its conversation tab (`_removeTab`) and moves with it
  between surfaces (`_moveTabInto`).
- **Editor only**: `remoteTerminalView` drops it, the tab is hidden on Chrome and the website, and `exchangeTerminals` / `_remoteTerminalCommand` refuse it by id (`_composerOf`) even if it is marked shared.
- A pinned-terminal chip of a composer terminal opens the Terminal tab instead of the strip.
- **Attached while open, offered while not** (asked for): opening the Terminal tab attaches the conversation's terminal (`_autoPinComposer`, every opening, not only the first); leaving the tab posts `leaveComposerTerminal` and the host detaches it again — **unless the chat's agent has typed into it since** (`TerminalTab.agentWrites` compared with the count recorded at the attach, `_composerAutoPins`), then it stays attached until the user detaches it. A manual attach or detach (`pinTerminal`) drops the record, so a tab switch never undoes the user's own choice. While it is not attached, a dashed suggestion chip (`detachedComposerTerminal`, `composerTerminalSuggestion` in `chat.ts`) offers it **on every composer tab**, so it can be attached without opening the Terminal tab. The record is per surface: a conversation moved to another surface keeps its terminal attached.
- Sandbox tests that lift `_moveTabInto` and the terminal methods need `_composerTerminals` and
  `_stripTerminalCount` on their fakes (#521). **Not run inside VS Code yet.**

#### The message box under a pinned terminal

Asked for: a terminal pinned to a conversation shows that conversation's message box at its foot, so the user writes
to the agent that drives it without leaving the terminal. **Nothing is built twice**: `renderTerminalDock` in `chat.ts`
moves the existing `footer` node (message box, chips, skills tabs, question dock, Git footer) from `.chat-main` into
`.terminal-main` while the terminal in front has `pinnedBy.tabId === state.activeTab`, and puts it back otherwise; the
draft, attachments, send and menus are the conversation's own. The host keeps the two in step: `_syncTerminalOwner`
makes the pinning tab the active one on `selectTerminal` and after a pin, without clearing the terminal front (so the
conversation shown after leaving the terminal is the owner). The Alt+letter and Option+W handlers now exclude only
`.terminal-host`, not the whole `.terminal-main`, or the dock's box would lose them. Not run inside VS Code yet.

**In that column the footer shrinks, and only its panel gives way.** A composer tab's panel (Skills, Activity, Prompts, Bash, GitHub, Files) is sized against the whole view — 33vh, or the user's dragged height — while here it shares the column with the terminal and the docked messages, so opening one with the messages shown pushed the bottom of the message box past the column's foot. `.terminal-main > .footer` is a shrinkable flex column there, every part of it keeps its height except the composer, and inside the composer only `.composer-list` / `.skill-bar` shrink (to 68 px, then they scroll); the terminal stage keeps its 84 px and the docked thread shrinks with the panel. Checked in headless Chrome with `media/chat.css` at a 520 px column.

**Moving the thread keeps it at the end.** Re-parenting a scroll container resets its `scrollTop` to 0, and the thread is shown in two places of different height, so switching chat ↔ terminal tab used to land the reader several messages up (`renderThread` then read "not at the end" from the reset). `moveThread` in `chat.ts` moves it, and a thread that was following the end (`threadFollowsEnd`, set from real scroll events only, ignored while `threadMoving`) is put back at the end at once and again on the next frame, after layout settles. Each placement (chat column, terminal column) keeps its own record per chat (`threadScrollByPlace`: at the end, or the offset), saved when the thread leaves it and restored when it comes back; a placement never visited, or one left at the end, shows the bottom. A single shared offset (the first fix) put a reader who had scrolled up at the top. Not run inside VS Code yet.

The conversation can be shown above the box as well (asked for): an icon-only **Show / Hide messages** button in the terminal toolbar's left group (`.terminal-tool-messages` in `terminalToolbar.ts`; hidden until chat.ts shows it while the terminal is docked, and it asks for the toggle with a bubbling `terminal-messages-toggle` event, state per device in `localStorage` `aiBrowser.terminal.messages`) moves the same `thread` node into `.terminal-main`, and `renderThread` runs while a terminal is in front only in that state (it measures geometry). Its height is the user's: a handle above it (`.terminal-chat-resize`, pointer drag, double-click resets to 45%, clamped 80 px–70% of the column, `localStorage` `aiBrowser.terminal.messagesHeight`) sets `--terminal-chat-h` on `.terminal-main`. The handle takes no height: a transparent grab area (`::before`, 9 px) straddles the thread's top border and the hover line (`::after`, 2 px) is drawn solid over it — a translucent fill over the overlap let the sticky prompt and the thread's side padding show through, which read as two stubs at its ends (asked for). **The toolbar has no agent mark and no Pause button any more** (asked for); Pause agent stays in the tab's context menu, and one terminal is pinned to one conversation at a time. Column order by CSS `order`: the stage, key bar, toolbar, handle, messages, message box. `renderTerminalDock` puts the thread back before `blocked` when it is not shown. Not run inside VS Code yet.

#### The `terminal_*` MCP tools

`src/mcp/terminalTools.ts`: `terminal_list`, `terminal_read`, `terminal_wait`, `terminal_send`
(a line, optional Enter), `terminal_key` (named keys and chords); the two that type wait up to
`waitMs` (default 1 500) and answer the screen.

- **Capability-only**: they require `X-AI-Browser-Chat` (`chatCapability.ts`), `terminal_list`
  included; `tools/list` hides them from any other caller (`Tool.visibleTo`) and a hidden tool
  called anyway still refuses. A toolbar skill's background run has no chat id and is refused.
- **Pinned-only**: a conversation reaches only the terminals pinned to its tab.
- **Classification fails closed** (`ourToolClass` in `agentProtocol.ts`): every `browser_*`,
  `editor_*` and chat-read tool is listed by name, anything else of ours is Other tools; a test reads
  the four tool files and fails on an unclassified tool (#536). `terminal_send` / `terminal_key` are
  **Terminal** ("Type into a terminal?" / "Press keys in a terminal?"), the exact text shown with
  control characters made visible and Enter as ⏎; the three reads need no card (the pin is the
  consent), but Terminal on Deny refuses all five.
- **Claude Code is started with `ask` rules for `terminal_send` and `terminal_key`** beside the
  chat-control ones, since an `ask` outranks a user's `allow` for `mcp__ai-browser`.
- **Approval is enforced server-side by a one-shot grant** (`src/mcp/terminalGrants.ts`): minted by
  the click, Always or Auto before the CLI is told yes, keyed by `[terminal, text, enter]` or
  `[terminal, keys]`, 120 s, used once; an unreadable argument (a Gemini title that is not JSON)
  mints a 60 s wildcard used only when nothing exact matches. Without a grant the tool refuses, so a
  user allow rule, a hook or a CLI's config cannot skip the card (#537). A refusal raised before
  anything was typed (the user typing, paused, exited) refunds the grant.
- Arrow keys from `terminal_key` are always CSI, DECCKM not consulted host-side.

#### Insert into terminal

For a terminal running an AI agent's CLI: the toolbar's **Insert** menu puts a page address, an
element, a screenshot, a file, the editor's selection, a video file or the page's annotations into
the terminal's **input** (`terminalInsert.ts`, `_insertIntoTerminal`). Text goes as text; images and
files are written exclusively, `0600`, into `projectTempDirectory(cwd, 'captures' | 'files')`,
tracked for the cleanup panel, and their quoted path is inserted with a trailing space — both CLIs
take a path in their prompt. It is sanitised and wrapped in `ESC[200~ … ESC[201~` only while the
program has bracketed paste on (DECSET 2004, read from the screen model); otherwise line breaks fold
to spaces, since each would be an Enter. **Never followed by Enter**, and no card: it is the user's
input, and it feeds the typing gate. Files dropped on or pasted into the terminal go the same way.

#### Remote terminals on the Exchange website and in Chrome

Off by default: `aiBrowser.chat.remoteTerminal` (`application`, read with `inspect().globalValue`
at every decision). The Chrome side panel has the same terminals since 2026-10-27 (asked for),
with the same gates except encryption — its bridge is loopback, authenticated by the pairing token.
What a remote surface is told is one leaf for both, [src/chat/remoteTerminalView.ts](../../src/chat/remoteTerminalView.ts)
(`remoteTerminalView` / `remoteTerminalReason`, under test). Every gate, all of which must hold:

- the setting on, `_blocked()` false — both checked again on every hot frame
  (`ChatViewProvider.exchangeTerminals`);
- **an encrypted connection only, for the website** (a plaintext `terminal.*` frame would make the
  relay close the agent with 4400, so nothing is sent or routed without a cipher);
- **consent once per connection** (per Chrome bridge), a modal on the first attach or lifecycle
  command, kept in memory (`terminalConsentDetail`, and its Chrome twin in `chromeChatSetup.ts`: it
  can watch terminals marked "Allow remote access", **open new
  shells or agent CLIs, shared from the start**, and type once it takes control — the first wording
  left the second part out, #539);
- **only terminals marked shared** (`setTerminalRemote`, editor-only; editor terminals start
  unshared, ones opened from Chrome or the website shared). The projection carries shared terminals
  only, `cwd` cut to its last folder; the sharing row (`TerminalSupport.website`) never leaves.

**Opening is two more settings, one per kind** (`aiBrowser.chat.remoteTerminalShell`, `remoteTerminalAgent`, both `application`, default off, read with `inspect().globalValue` by `remoteTerminalOpenSetting`): a plain shell and an agent's CLI are different powers, so each has its own box. They narrow `remoteTerminal`, never widen it. `remoteTerminalView` passes `openShell` / `openAgent`: agent off empties `terminalSupport.agents`, shell off sets `shell: false` (the menu drops its "New terminal" row), neither turns the entry off with both hints (`remoteOpenHint`) while the already shared terminals stay watchable and closable. `_remoteTerminalCommand` checks them again on every `newTerminal`, so a crafted command cannot skip the menu. Both builds read them on every snapshot and on every configuration change.

Both New terminal buttons (the remote header and the tab strip) keep the menu when only one agent is offered with shells off. A one-item menu is not necessarily a shell: bypassing it with a plain `newTerminal` request loses the agent and the host correctly refuses it.

**The three switches are checkboxes in Chat Settings → Remote terminals** (editor only: `remoteTerminalSettings: editor(…)` in `commands.ts`, so no remote surface can widen its own access). One `ViewToHost` message with `action` `load` or `set` (key `remoteTerminal`, `remoteTerminalShell` or `remoteTerminalAgent`), answered by a `HostToView` `remoteTerminalSettings` carrying the stored values; each box applies at once, there is no Save, and the shell and agent boxes are disabled while the master is off. The host writes at `ConfigurationTarget.Global` (`_remoteTerminalSettings`). The same three stay in VS Code's Settings. `featureSettings.test.ts` stubs `createRemoteTerminalSettings` like the other sections.

**Where a gate is closed, "New terminal" is disabled with the reason, never hidden.** This was the
website bug: its only entry was the strip's "New terminal" button, shown only while a terminal could
be started, and the New Chat menu that carries the disabled row is reached from the editor's title
bar alone — so with the setting off (the default) the website had no entry at all and nothing said
why. Now `remoteBar` (the shell header's buttons in `chat.ts`) has a **New terminal** button on both
remote surfaces whenever the state carries `terminalSupport`: enabled, it opens the shell/agent menu;
disabled, its tooltip and a click say exactly what to do — the setting by its title and its id
(`remoteTerminalSettingHint`), a declined consent, the encryption, the limit. The lifecycle controls
are `off` with that reason in the surface's control map.

**Chrome's transport** reuses the website's frames and shim (`preview-src/remoteTerminal.ts`) over
the bridge rather than a socket: `POST /terminal` carries `{ frames }` (at most 64, each checked by
`RemoteTerminalHub.receive`; the first `terminal.attach` asks for consent), and `GET
/terminal?after=<cursor>` long-polls agent frames (held up to `X-AI-Browser-Wait`, at most
`chromeChatMaxWaitMs`; the bridge keeps the last 2048 frames / 4 MB). The hub's epoch is the
bridge's own `_epoch`, sent as `terminalEpoch` in the snapshot. The panel's side is
[preview-src/chromeTerminalLink.ts](../../preview-src/chromeTerminalLink.ts) (leaf, under test): one POST
in flight so `n` stays ordered, a refused batch drops the queue, the poll loop follows the cursor.
Lifecycle commands go through `/command` (`readChromeChatCommand` accepts the four;
`commandChromeSource` routes them to `_remoteTerminalCommand`), and the bridge asks for consent before
forwarding. The panel stopping its snapshot polls (presence) drops every consumer and lease. No new
capability is negotiated: an older editor's snapshot carries no `terminalSupport`, so the entry is
simply absent there.

The wire (`src/chat/remoteTerminalProtocol.ts`, leaf, with the hub `RemoteTerminalHub`): viewer →
agent `terminal.attach | detach | input | resize | ack | lease{claim|renew|release}`, each with the
snapshot's epoch `e`, a viewer id `v` (8–64 of `[A-Za-z0-9_-]`) and a strictly increasing `n`;
agent → viewer `terminal.replay | data | exit | lease | error`, addressed to `v` because agent →
viewers is a broadcast. They bypass `chat.command`. Caps: input frames 4 096 units at 64 KB/s
(128 KB burst), data frames 32 KB, a 512 KB window, at most 8 consumers (4 per terminal, 2 per
viewer).

- **A viewer watches by default**; input needs the **lease** (Take control), idle after 30 s; the
  editor's own typing takes it back. A watcher's keys are refused with one notice, xterm's automatic
  query replies dropped silently. Only the holder's size reaches the PTY; while a lease is held the
  editor's resizes are kept aside and applied when it ends (`setRemoteControl`).
  Ownership is shared across all `RemoteTerminalHub` instances by the target terminal object:
  Chrome and Exchange must displace each other's leases, notify watchers on both transports,
  and use distinct consumer keys even when their viewer IDs match.
- **Fan-out with the slowest consumer holding the PTY** (`_owed` minus the largest outstanding of the
  editor view and every remote consumer), and **a consumer at its window for 5 s is dropped**, giving
  its debt back — one stalled phone must not pause the shell for everyone.
- **The epoch**: the agent numbers every snapshot (`epoch`, `rev`) whether or not the relay carries
  patches; an epoch change re-attaches everything.
- **Audit**: consent, attach/detach, lease claim/release/expiry, slow drops, refusals and lifecycle
  commands go to the output channel **AI Browser: Remote Terminals**.
- The website and Chrome side is `preview-src/remoteTerminal.ts` (a shim turning renderer messages into frames
  and back; paste from `navigator.clipboard`); `web-chat.css` carries VS Code's default ANSI palettes,
  `100dvh` and `interactive-widget=resizes-content`. The strip in the editor shows a globe on a shared
  terminal, orange while the website is in control. Encryption does not protect against an operator
  who changes the website itself; the setting's description says so.

#### Verified, and not

Verified: `npm test` over every leaf named above; `scripts/test-terminal.mjs`, the compiled host
against the real staged node-pty (zsh `-f` and bash `--norc`, a command, its screen, exit code 3
still readable after exit, a 6 MB flood to a non-acknowledging view stopping under 2 MB and
finishing with nothing lost, 100 MB through the emulator with the shell paused around the cap) on
macOS arm64; the view in headless Chrome against a fake host (CSP, keys, DECCKM, links, layout,
the key bar at a 500 px "keyboard"); the remote path end to end over an encrypted fake relay
(`exchangeTerminal.test.ts`) and the website shim joined to the hub (`remoteTerminalEnds.test.ts`).
**Not verified**: inside a real VS Code window (workbench key forwarding, the real clipboard, the
element pick and image paste of Insert, detached panels, forks); on a real phone (iOS Safari,
Android with Gboard, an iPad keyboard, VoiceOver/TalkBack); Windows (conpty and the Windows branches
of the smoke test have never run); fish/pwsh native OSC 133; Codex's and Gemini's live argument
shapes for the new tools.
