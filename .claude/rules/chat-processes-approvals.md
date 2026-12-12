---
paths:
  - "src/chat/agentBinary.ts"
  - "src/chat/agentProcess.ts"
  - "src/chat/agentProtocol.ts"
  - "src/chat/chatTab.ts"
  - "src/chat/claudeAgent.ts"
  - "src/chat/codexAgent.ts"
---

# HoverDeck reference: Finding the CLIs, processes, approvals and stored state

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Finding the CLIs

`listAgentBinaries` ([src/chat/agentBinary.ts](../../src/chat/agentBinary.ts)) collects every copy it can find —
`PATH`, then `~/.local/bin`, `~/.claude/local`, `/opt/homebrew/bin`, `/usr/local/bin`, then **the
copy the assistant's own VS Code extension ships**, `anthropic.claude-code/resources/native-binary/claude`
and `openai.chatgpt/bin/<platform>/codex` — asks each one `--version`, and `chooseAgentBinary`
**uses the newest** unless the project picked another (below).
The setting, when set, overrides all of it. A tie keeps the search order, so `PATH` wins between
equal versions. The agent dropdown's tooltip names the version, the source and the path.

**A project can pick the copy by hand.** The gear at the right of the agent menu's "Agent"
heading opens *Agent apps*, drawn in the view: a select per agent with **Auto — newest** (naming
the copy Auto is using) and every copy found by version and origin — with the folder too where two
copies would read alike, since a native select shows no tooltip — the copy in use under it, and a
link to VS Code's own `aiBrowser.chat.<agent>Path` setting. Asked for, so that a project needing
an older CLI can keep it while Auto stays the default. How it holds together:

- The choice is kept per project in `workspaceState` (`aiBrowser.chat.agentBinaries`; absent is
  Auto) and **honoured only while it matches a copy found** (`chooseAgentBinary`); the host refuses
  a path the view sends that detection did not find. It picks among what was discovered and never
  names a program of its own — the copy found is what runs, not the stored text.
- **Matched by the file, not the spelling**: one file reached through two `PATH` entries is listed
  once, under whichever came first, and a `PATH` reordered between windows used to read the pick as
  gone. **The copy bundled with the assistant's extension is stored as `bundled`**, not by path:
  its path carries the extension's version, so a pick of it went missing on every update.
- A pick that is gone falls back to the newest; the select shows it as "Not found: …" so that
  choosing Auto is a change and clears it — shown as Auto, it could never be cleared.
- **The setting still overrides it**: the select is disabled with a note naming the setting, and
  the link opens it. The setting stays `application`-scoped for the reason below.
- A pick re-detects **that agent only** (`AgentRegistry.redetect`), after any detection already
  running — re-detecting both could replace the other agent's backend and end a reply nobody
  touched. It does not keep the copy in use: the "keep the current copy unless another is proven
  newer" rule is for a Refresh, and applied to a pick it left Auto beside a copy of unknown
  version for good. The backend is replaced when the copy differs, so a reply running on the old
  copy ends and each tab resumes on the new one at its next message, by its `ref`. A Refresh
  pressed meanwhile waits for it and then runs in full.
- The select keeps the pick while its detection runs (`pendingPicks`) — falling back to the old
  value for that second read as a refusal — and the panel says why an agent does not work, a
  setting that names no executable or a picked copy that is signed out included.
- The panel is rebuilt only when what it shows changes: a native `<select>` whose element is
  replaced closes under the pointer, and state posts arrive every 40 ms while a reply streams.
- A menu opened from a pill near a narrow side bar's right edge is moved left to stay inside the
  view: `#app` clips what overflows, and at 300 px the gear — the one way into this panel — was
  cut off.

Measured with this machine's copies: Auto took Codex 0.162.0-alpha.17.2 from the Codex extension
(GPT-6.1-Sol, GPT-6-Astra, GPT-6-Sol), picking 0.145.0 by hand switched to it and its older list
(GPT-5.6-Sol …), and Auto brought 0.162 back.

**Newest, not first, and the reason is visible in the model list.** The first version took the
first match on `PATH`. On the machine it was written on that was a standalone `codex` 0.145.0
left in `~/.local/bin`, while the Codex extension carried 0.162.0-alpha.17.2 — and `model/list`
is the server's answer *to the client's version*: the old binary was offered only GPT-5.6-Sol /
Terra / Luna, each described as "Older generation…", while the extension's copy got GPT-6.1-Sol
(default), GPT-6-Astra, GPT-6-Sol and GPT-6-Luna. Reported as "Codex shows old models". A
pre-release therefore counts as newer than any lower release (`compareCliVersions`, under test):
the alpha *is* what the user chats with in Codex. Claude Code had the same exposure and simply
did not show it, the `PATH` copy and the extension's being the same 2.1.301.

The extension's copy is still why someone with only an assistant's VS Code extension, and no CLI
on `PATH`, gets a working chat. `getExtension` gives the active version's directory, so an
extension update moves the path and the next detection follows it.

**Only absolute `PATH` entries are searched.** A relative one (`.`, `node_modules/.bin`) is
probed against the extension host's working directory and spawned against the workspace's — two
different files, and the second is one a repository can plant. **And the copy already in use is
kept when a Refresh cannot prove another newer**: its `--version` timed out on a busy machine, or
the versions are equal. Switching replaces the backend, which ends a running conversation for
nothing.

On Windows only `.exe` is accepted. An npm-installed CLI is a `.cmd` shim, which Node refuses to
spawn without a shell since the CVE-2024-27980 fix, and a shell would put the arguments through
`cmd.exe` quoting.

**Detection is a real call, not a file check**: a binary that is present but signed out, or too
old to answer `initialize` / `model/list`, is listed as unavailable with the reason. Codex says
so outright (`account/read` → no account, `requiresOpenaiAuth: true`). It runs when the view's
webview first says `ready`, when trust is granted to a folder the view was refusing, and on
Refresh Agents, which reveals the view first — **no CLI starts before the chat is opened**.
Claude's probe exits once it has answered — kept at most `usageProbeWaitMs` (8 s) more for the
plan's usage, read on the same process ([the plan-limit line](chat-usage-and-palette.md#the-plan-limit-line-and-the-colour-of-u)).
Codex's answer comes from the app-server
itself, which then shuts down 30 s after nothing needs it (see below) — it used to stay up for
the rest of the window, a signed-out Codex included, for a user who might only ever chat with
Claude. A path set in `aiBrowser.chat.<id>Path` that is not an executable says so, rather than
"not found, set the path".

**A Refresh that finds another copy replaces the backend, and the chat follows.** Replacing it
disposes every session it held, the open chat's included; `AgentRegistry.onDidReplace` makes the
chat end a turn it was running, drop that session, and say so — "replaced by another installed
copy", or "no longer installed" when Refresh found none, so the next message opens a session
on the new copy and resumes the same conversation by its `ref`. Before, Claude ignored every later
message in silence and Codex answered each with "Closed.". **A message sent while detection is
still running waits for it** instead of being refused: the webview clears its draft on send, so a
refusal lost the text and told the user to install an agent that was there. Once detection has
found nothing, the send button is disabled and the draft stays in the box.

### Processes

[src/chat/agentProcess.ts](../../src/chat/agentProcess.ts) is the one piece both share. `spawn` with an argument
array and no shell; an `error` listener on `stdin` (#24); stderr's tail kept, since it is the only
place an early exit says why; and **`CLAUDECODE` removed from the environment** — VS Code started
from a Claude Code terminal inherits it, and the CLI then refuses to start, taking itself for a
nested session. A kill of ours is never reported as a failure, whatever exit code the platform
gives it.

Lifetimes: a Claude process lives as long as its conversation's tab (closing the tab, replacing
it with another agent ends it; a chat from the history only ever goes into a tab with nothing
running) — so five Claude
tabs are five `claude` processes. **A tab quiet for an hour lets its CLI go** (asked for: an idle `claude` is
~200 MB): a sweep every 5 minutes in the provider calls `ChatTab.releaseIfIdle`, which drops the
session an hour after **all** activity ended — the last message, the last event from the agent,
and the last sweep that still found work: a turn, retry, waiting prompt, queue, open question, a
tool row still `running` (a background agent or shell lives inside the CLI), a toolbar skill run
of that chat, or a chat it created (`managed.ownerChatId`) still busy. Each of those restarts the
hour rather than merely blocking the release, so the count starts when the last of them stops.
**A timer the agent set itself counts as work too** (`_scheduledUntil`): Claude Code's
`ScheduleWakeup` and `CronCreate` are timers inside the `claude` process, and their tool rows end
at once, so nothing reads as running while ending the process loses the schedule. A wake-up holds
the tab until it fires (the latest call wins, `stop: true` cancels it); a cron holds it until a
`CronDelete` names its id (matched against the create's answer, else the oldest goes), for at most
the 7 days Claude Code keeps a session cron. Only timers set since the tab's session opened count
(`_sessionOpenedAt`): one from an earlier process — a window reload, a release, or a model, effort or Ultracode change, which restarts the CLI inside the same session and announces it with a `processStarted` event — went with it. A `sleep` in Bash needs none of this: it is a running
command row. The next message opens a
session and resumes by `ref`, as after a model change. OpenRouter is left alone: it holds no
process, and its rebuilt history has no tool results. A sweep, not a timer per tab: the tests
count a tab's timers as retries. The Codex app-server lives while a Codex conversation
holds a session, or a detection, a usage read or a skills listing is under way, and **shuts down 30 s after the last
of them lets go** (`idleShutdownMs`); it is restarted on demand, and a thread loaded in an earlier
app-server is resumed with `thread/resume` (`CodexSession._loadedIn` against
`CodexBackend.generation`). An app-server whose `initialize` fails or times out is ended there
and then — clearing only the handshake promise left it running, and each retry added another
process that lived until the extension host exited. Everything is disposed with the view
provider, and **a disposed view lets go of its conversation too**: nothing can show what the CLI
does once the view is gone, so the turn is ended, the chat saved and the session dropped rather
than left working unseen on the user's quota. A kill is SIGTERM, then SIGKILL after 3 s for a
process that is still there — a CLI busy in a tool call, or one that traps the signal.
**With the chat open, the extension does start processes** — the user's own CLIs, and
only while a conversation needs them — and, once keep-awake is switched on in some window, one
detached daemon and the OS's own lock under it; see
[Keeping the computer awake](chat-sound-awake-voice.md#keeping-the-computer-awake) — and a shell (or an agent's CLI) for each
[terminal tab](terminal-tabs.md#terminal-tabs-a-real-shell-in-the-chat) the user opens, killed with its tab. Nothing
else in the extension does.

**Every path that lets go of a session mid-turn ends the turn in the chat first** (`_endTurnHere`,
in `ChatTab`): closing a tab, the other agent taking a tab's place ("Close this chat, start …"), a
replaced backend, the view or the window closing. Deleting a chat a tab holds lets the session go
without saving (`discard`). New Chat and a chat from the history no longer end anything: they open
a tab, or use one with nothing running. The session being disposed reports nothing, so without it the chat was saved
with its tool rows "Running…" and its thinking shimmering, and showed them so for good when
reopened. The turn's state is read from the chat (`_pending`), not from the session, whose
`running` a dispose may already have cleared — which is exactly what happened when the registry
disposed a Claude backend *before* announcing it; it now announces first. A chat opened from the
history is `settled` as well, so one saved mid-turn by an earlier build opens with nothing
running. And a send that settles after its chat was **deleted** does not save it back: the send can
take seconds on a cold app-server, and the save wrote the deleted prompt into the history again.

**Stop is bounded, and shown at once.** The button reads "Stopping…" (pulsing) from the click
until the state says the turn ended (`requestStop` in `chat.ts`; a state post for another tab
in front clears it). "Ended" is `turnsEnded` moving (`ChatTab.turnsEnded`, counted on every
`turnEnd`), not `running` going false: a message sent during the stopped turn starts its own
turn within milliseconds, the 40 ms coalesced post then never carries `running: false`, and the
follow-up turn read "Stopping…" for its whole length. `ClaudeSession.stop` ends the process when an acknowledged interrupt
has not ended the turn `stopGraceMs` (4 s) later — `--resume` brings the conversation back.
Reported as "Stop works, with a delay", and not reproduced: the real CLI ended the turn 6–400 ms
after the interrupt while thinking, compacting, with Ultracode and resuming a 167 MB session, and
a VSCodium carrying the user's 12 MB history stopped 60–70 ms after the click. The two guards
make a slow end visible and finite whatever its cause. Checked against a fake CLI that answers
the interrupt and never ends the turn: "Stopped." 4.0 s after Stop.

**Stop applies to the turn it was pressed during, not to the queue behind it.** Measured on
Claude Code: the interrupt is acknowledged at once, the interrupted turn ends
`error_during_execution`, and a message queued behind it still runs and ends `success` — which the
flag, carried on, reported as "Stopped.". The fallback for an interrupt that is never acknowledged
ends the process only if it is still the same process with a turn pending; the rejection can come
20 s later, or from a model change closing the channel, by when a new process is running. On
Codex a message sent after Stop waits for the stopped turn to end and starts its own turn, since
steering it into the turn being interrupted is refused; and a `turn/completed` naming another turn
than the running one is ignored.

**A Codex session's sends run one at a time** (`CodexSession._queue`). Two at once started a
second thread: a message sent before the first turn had an id took the start branch again, and
before the thread existed it called `thread/start` a second time — two turns streaming into one
chat, Stop reaching one of them, only one thread saved. Queued behind the first, the second finds
the turn and steers it. **And every await of a start is a point where the chat may have moved
on**: closing the tab and the other agent taking its place dispose the session, and
Stop can arrive before the turn has an id. Each step checks, nothing starts after that, and a
turn that began while its request was on its way is interrupted rather than left to run to the
end, unseen, on the user's quota. A send's failure is reported only into the chat it came from.

Requests the CLIs send *us* must be answered or the turn waits for ever. **A permission
question is held until the user answers it** — Claude's `can_use_tool`, Codex's approval
requests — and is closed on every path that lets the session go; see
[Approvals and the browser tools](#approvals-and-the-browser-tools). Everything else is answered
at once: Claude's other `control_request`s (SDK MCP calls, hooks) get an error response, an MCP
server's own form (`mcpServer/elicitation/request` that is not a tool approval) is declined, and
any other Codex server request gets a JSON-RPC `-32601`. Do not "fix" a waiting approval with a
timeout or a refusal: the wait is the user deciding.

### Approvals and the browser tools

Asked for after a chat message "fill in the email field" came back with "I have no permission
for the built-in browser's tools": the first version started both CLIs so that every tool needing
a yes was refused, the browser tools included, and the chat needed Connect to have been pressed
to have those tools at all. **The chat has the browser tools from its first message, and every
question an agent asks is answered in the chat** — asked for in those words: "access one way or
another, even if by asking".

**The browser tools are handed to each CLI at its start**, from this window's own MCP server
(`BrowserServer`, read from `McpLifecycle.state` at every start, since the port moves with a
setting change; nothing while the server is not running):

- **Claude**: `--mcp-config <file>`, a JSON file naming `ai-browser` with its URL and bearer
  token, in the private directory (`~/.ai-browser/shared/runtime/chat/mcp-<host pid>-<uuid>.json`,
  `0600`). **One file
  per CLI process**, written as it starts and removed when it exits. The first version wrote one
  per session, cached it, and swept files a day old — so a tab open for more than a day had its
  file removed by another window's sweep, and the next process it started (a model change, a
  crash, Stop's fallback) was handed a missing file: the CLI exits with "MCP config file not
  found", and since the path was cached, so did every message after it (measured). The sweep
  (`sweepBrowserConfigs`) now removes only files whose extension host pid no longer runs —
  never by age. **A file, not the JSON as an argument** — `--mcp-config` takes either, and an
  argument puts the token in the process list, which every local user can read. The directory is
  resolved once and the file written synchronously in `_start`, so the send awaits nothing that
  a Stop or a second send could land behind.
- **Codex**: the `config` override of `thread/start` / `thread/resume`,
  `{ mcp_servers: { 'ai-browser': { url, http_headers } } }`.
- **Under the bare `ai-browser` name the injected server replaces a project config's entry of the
  same name rather than adding a second** — measured on both: Claude lists one `ai-browser` with
  `source: dynamic`, Codex one `ai-browser`, ready. A per-project `ai-browser-<slug>-<hash>`
  entry left in `~/.codex/config.toml` is not replaced and would list the tools twice; Connect
  removes that entry, and the repair renames it, so it is not chased here.
- **"Our server" is `ai-browser` or exactly that per-project shape** (`isBrowserServer`, a
  six-hex suffix). Any `ai-browser-…` let a server somebody else named so be answered by the Auto
  toggle as the browser.
- **The server must be running**: with `aiBrowser.mcp.enabled: false`, or a server that failed
  to start, the chat's agents have no browser tools.
- **A share applies to the chat's agents too.** They call the server as `claude` / `codex`
  (their `clientInfo` name), so a tab given to "Claude Code" binds the chat's Claude as well, and
  its calls count as that assignment picking the tab up (🔗 → 🤖).

**The questions come over each CLI's own channel**, and the answers go back the same way.
Measured live (Claude Code 2.1.301, codex-cli 0.162.0-alpha.17.2); the readers are
`claudeApproval` / `codexApproval` and the answers `claudeApprovalAnswer` /
`codexApprovalAnswer` in [src/chat/agentProtocol.ts](../../src/chat/agentProtocol.ts), under test on the
recorded requests:

| | Claude Code | Codex |
|---|---|---|
| launch | `--permission-prompt-tool stdio` (with `--permission-mode default`) | threads with `approvalPolicy: 'untrusted'`, `approvalsReviewer: 'user'`, `sandbox: 'workspace-write'` (`read-only` with no folder open) |
| question | `control_request` `can_use_tool` (`tool_name`, `input`, `description`, `tool_use_id`) | `item/commandExecution/requestApproval`, `item/fileChange/requestApproval` (measured: it names only its `itemId`; the paths are on the `fileChange` item started just before, which the session keeps — `filesOf`), and for an MCP tool `mcpServer/elicitation/request` with `_meta.codex_approval_kind: 'mcp_tool_call'` |
| yes | `{ behavior: 'allow', updatedInput: <input as it came> }` | `{ decision: 'accept' }`; an MCP tool `{ action: 'accept', content: null }` |
| no | `{ behavior: 'deny', message }` — the model reads it as the tool's error and carries on | `{ decision: 'decline' }`, or `cancel` where the request lists its decisions without `decline`; an MCP tool `{ action: 'decline' }` |
| withdrawn | `control_cancel_request` (a Stop: measured, the interrupt withdraws the open question at once) | `serverRequest/resolved` (arrives after the stopped turn's `turn/completed`) |

Each of the Codex settings was found by its absence:

- **`approvalsReviewer: 'user'`**, or the question never reaches us: with it left to the user's
  configuration, Codex's own auto-review approved an MCP tool call by itself ("Automatic approval
  review approved (risk: low)") and no request was sent.
- **`untrusted`, not `on-request`**: under `on-request` the model decides whether to ask, and it
  ran `touch` inside the read-only sandbox without asking, to "Operation not permitted".
  `untrusted` asks before any command Codex does not know to be read-only — what Claude Code's
  default mode asks about too.
- **`workspace-write`, not `read-only`**: an approved command that writes otherwise still fails.
  Edits still ask under it — measured: an `apply_patch` creating a file sent
  `item/fileChange/requestApproval` first. **But with no project the working directory is the
  home directory** — no folder open (`_windowCwd`), or the home directory picked with the
  folder button (`ChatTab.projectRoot`, #447) — and there `workspace-write` would make all of it
  writable, `~/.ssh` and the shell's rc files included; such a thread is `read-only`
  (`threadSettings`).

**How the chat answers** ([src/chat/chatTab.ts](../../src/chat/chatTab.ts)): a question is an
`ApprovalEntry` in the conversation — a card with what it is for ("Go to the internet?", "Use the
browser?", "Run this command?", "Change this file?", "Use a file outside the project?", "Use this
tool?"), the command or tool, its arguments, and Allow / Deny, plus **Always allow** and **Always
deny**, which also set the card's category in the approval menu.
**The card shows exactly what Allow runs**: a command whole, line breaks kept, arguments one per
line, in a scrolling box. The first version folded the command onto one line and cut it at 500
characters — `echo done` and `rm -rf build` on the next line read as one harmless `echo`, and a
long command ran a tail nobody saw — while Allow sent the original. Text past 100 000 characters
is cut with a sentence saying so.
Never a modal or a QuickPick: either would pause the browser tab the agent is about to use. A
tab waiting on one shows the waiting mark. Each answered card says how it went: Allowed, Denied,
Allowed automatically, Denied automatically, No longer needed.

**The approval menu** — asked for, replacing an on/off toggle that covered terminal and browser
only. The composer's button opens it, drawn in the view; each category has **Auto · Ask · Deny**,
and **All** on top sets every one at once (and shows no choice while they differ). The button
reads "Ask", "Auto", "Deny", or what differs — "Auto 2 · Deny 1" — with every category's mode in
its tooltip. Categories, as `agentProtocol.ts` sorts the questions (`claudeApproval`,
`codexApproval`, under test):

| Category | Claude Code | Codex |
|---|---|---|
| Internet (`web`) | `WebFetch`, `WebSearch` | network access for a command (`networkApprovalContext`) |
| AI Browser (`browser`) | `mcp__ai-browser__*` | the `ai-browser` server's tools |
| Chat control (`chat`) | `mcp__ai-browser__chat_keep_awake` / `_hold_queue` / `_release_queue` / `_stop_agent`, and the linked-chat tools `_create` / `_configure` / `_reset_context` / `_send_task` / `_stop_task` (`chatControlTools`; also an `ask` rule at launch) | the same nine of that server; one whose name cannot be read |
| Terminal (`command`) | `Bash` | a command, and input to a running one (`writeStdin`) |
| Files in the project (`edit`) | `Edit` / `Write` / `MultiEdit` / `NotebookEdit` inside the folder | a patch whose files are all inside |
| Files outside the project (`outside`) | any file tool on a path outside the folder, or whose `blocked_path` is; an absolute or `~` `Glob` / `Grep` pattern; an edit tool naming no file | a patch writing outside — its files or where a move takes one (`move_path`) —, with a `grantRoot`, or naming no file at all |
| MCP · *server* (`mcp:<server>`) | `mcp__<server>__*` | another server's tool |
| Other tools (`other`) | the rest | the rest |

- **"Outside the project" is decided by `outsideProject`, and every way out counts**, since Auto
  for "Files in the project" lets an edit through without a card. Each of these was a review
  finding where an edit outside went through as inside:
  - **No local folder open** is no project: the CLIs then work in the home directory, and taking
    that for the project made `~/.ssh/authorized_keys` an edit "in the project". The tab hands
    the sessions a separate `projectRoot()`, undefined then, and everything is outside.
  - **`~`** is expanded to the home directory — as Claude Code does itself; `path.resolve` read
    `~/.zshrc` as a folder named `~` inside the project. Any other `~name` is outside.
  - **Symlinks** are followed: real paths are compared (the longest existing part of the path,
    resolved), so `<project>/homelink/.zshrc` is outside when `homelink` leads to `~`.
  - **A Codex patch's move destination** (`move_path`, in either shape) is a path it writes, and a
    patch whose paths are not known is outside — the card names every path.
  - **A dangling symlink is followed too.** `realpath` fails on a link whose target does not
    exist yet, and taking the name as written read `<project>/dangling -> ../outside/x` as
    inside, so a Write through it created the file outside with no card. `realish` resolves a
    path that does not fully resolve one component at a time, as the kernel does: each link,
    a dangling one included, is followed from the link's real folder; a name that does not
    exist ends the walk with the rest as written (a new file is normal); a loop, more than 40
    links, a file used as a folder or any other error counts as outside.
- **Every Claude Code tool that runs a command is Terminal's, not only `Bash`.** 2.1.301 also
  has `PowerShell` (its permission rule reads `command`) and `Monitor`. Filed under Other tools,
  they escaped Terminal's Deny and Ask, ran unasked under Other tools' Auto, and on Ask the card
  showed the model's description instead of the command. `claudeApproval` reads any non-MCP tool
  whose input has a string `command` as a command, the card titled with the whole command.
  `SandboxNetworkAccess` (`{ host }`) is Internet's, "Network access: <host>", as Codex's
  `networkApprovalContext` is. Whatever still falls to Other tools shows its arguments, with the
  model's description above them, never in their place.
- **A server gets its row the first time an agent asks about one of its tools** (`noteServer`,
  at most 30, kept per workspace), since the servers are each CLI's own configuration and nothing
  lists them up front. Its name is the key, so a name over 80 characters is not listed rather
  than cut.
- **Auto** answers yes and leaves no card — the tool's own row says what ran; **Deny** answers no
  and leaves one short "Denied automatically" line (`.approval.quiet`: what it was for and the
  path or command, no details), so a refusal the agent then works around is
  not a mystery; **Ask** shows the card. A mode changed while cards wait answers them at once
  (`approvalModesChanged`).
- **Kept per workspace** (`aiBrowser.chat.approvalPolicy`), a key not set asks. The old toggle's
  "on" (`aiBrowser.chat.autoApprove`) reads as Terminal and AI Browser on Auto, so nobody's
  choice changed when the menu came — except that a Codex `writeStdin` is now Terminal's, so it is
  answered too. The host refuses a key it does not know and a mode that is not one of the three; a
  server's key is honoured whether or not the menu lists it (the list stops at 30), or a card's
  "Always" would do nothing for it.
- **A choice changes the menu's buttons in place** — rebuilt each time, the clicked button was
  replaced and keyboard focus fell to the page (#365); it is rebuilt only when its rows change,
  and focus then goes back to the same button.
- **The menu's foot carries View Mode** (asked for, replacing an Off · On Compact switch):
  Minimal · Compact · Standard, see [View modes](chat-overview.md#view-modes-minimal-compact-standard). Its
  segments share `.mode-seg`'s look and are kept out of the mode loop (`:not(.view-seg)`), which
  otherwise unmarked them for having no category key; its label does not shrink and the choices
  wrap under it in a narrow menu (`.view-row`) — beside three choices it was cut to "View …".
- A Codex `item/permissions/requestApproval` (a broader sandbox profile) is still refused with
  `-32601`: answering it means building a granted profile, not a yes.

**A question nobody can answer any more is closed, on every path.** The CLI withdrawing it, the
tab closing, the other agent taking the tab's place, a replaced backend, the process exiting
(Claude: `_withdrawAll`; Codex: the backend's `_withdraw`, which also *refuses* the open
questions of a session going away, or Codex would wait on them until the interrupt landed), and a
chat reopened from the history (`settled`). A card left "pending" would ask for a click that
reaches nothing. An answer to a card that is no longer pending is ignored, and so is a second
click.

**What still decides before the chat is asked:** each CLI's own rules. Both start in the
conversation's working folder and load the user's and the project's settings — Claude Code's
`permissions.allow` rules and hooks, Codex's own rules — so a tool those rules pre-allow runs
without a question, exactly as in the CLI, and one they deny is refused without one. A folder
fetched from GitHub and not trusted yet loads the user's alone (see
[The working folder](chat-workdir-git.md#the-working-folder)).

**What the chat sets over the user's configuration**, stated because it is a grant: Claude's
`--permission-mode default` (over a `defaultMode` in settings), and for Codex the sandbox, the
approval policy and the reviewer — so a `sandbox_mode = "read-only"` in `config.toml` does not
hold in the chat's threads, which are `workspace-write` inside an open folder (`read-only` with
none). Plus every category the approval menu has on **Auto** — any of the internet, the browser,
the terminal, files inside or outside the project, an MCP server, or everything else — which
answers yes without a card. Workspace trust gates the whole chat for that reason.

Verified against the real CLIs through the compiled backends: on both, a `touch` and
`browser_state` each asked once, an Allow ran them (the file created, the tool answered), a Deny
reached the model, and a Stop with a question open withdrew it; the cards and the approval menu
against a fake session and in headless Chrome.

### Questions with choices: the turn waits on a form

Asked for: when an agent asks "this or that?", the chat shows a form, the turn waits, and the
answer lets it go on. Both CLIs ask through a channel that blocks the turn, so it is built as one
more kind of approval card (`what: 'question'`, `ApprovalEntry.questions`) and inherits every way
an approval is withdrawn or closed (#376) — a Stop, the process ending, the tab or view closing, a
replaced backend. Measured on Claude Code 2.1.301 and codex-cli 0.162.0-alpha.17.2; readers and
answers in `agentProtocol.ts` (`claudeQuestions`, `codexQuestions`, `validAnswers`, under test on
the recorded requests):

| | Claude Code | Codex |
|---|---|---|
| asked as | `can_use_tool` for `AskUserQuestion`, `requires_user_interaction: true`; `input.questions[]` of `{ question, header, options: [{ label, description }], multiSelect }` | server request `item/tool/requestUserInput`: `questions[]` of `{ id, header, question, options \| null, isOther, isSecret }` |
| answered | `allow` with `updatedInput: { ...input, answers: { <question text>: "<label>" } }`, several choices joined with ", " — the model reads "Your questions have been answered: …" | `{ answers: { <id>: { answers: ["<label>"] } } }` |
| skipped | `deny` with `questionSkipped` — "go on with your best judgement and say which choice you made" | `{ answers: {} }` |
| withdrawn | `control_cancel_request` | `serverRequest/resolved` |

- **Codex offers the tool in its default mode only with a feature flag**:
  `features.default_mode_request_user_input`, set in every thread's `config` (`threadConfig`).
  Without it the model either said it had no such tool or wrote the question as text
  (`agentMessage` with `questions` and `delivery: "async"`) and then slept waiting for a reply —
  measured both ways. Plan mode has the tool without the flag; the chat does not use plan mode.
  0.145 starts a thread with the flag set. No `experimentalApi` capability is needed.
- **Codex says `isBlocking: false` in the default mode, and waits anyway**: an answer sent 45 s
  later was taken and the turn went on.
- **The approval menu has no say.** A question is never answered by Auto or Deny, is not a
  category in the menu, and `approvalModesChanged` passes over it: only the user can choose.
- **The form is a window above the message box, not a card in the thread** (asked for):
  `questionDock`, first in the footer and as wide as the composer, built by `questionForm` for the
  oldest card of the chat in front that still waits (`renderQuestionDock`). The thread keeps one row
  for the card — the questions' names and "Waiting for your answer — in the form above the message
  box" — which becomes the answers once it is answered. The form is built once per card and never
  on a state post (#365); what has been picked lives in `questionDrafts` and the open tab in
  `questionTabs`, so switching chats and back finds both again.
- **A tab per question** (with more than one), named by its header, with a green check once it has
  an answer, and "N of M answered" in the form's head. Each question shows its options as rows (one,
  or several where `multiSelect`; number keys pick one in the open tab) and — where the user's own
  words are taken — a text row (Claude Code always takes them, as its own picker does; Codex when
  `isOther` or there are no options; masked when `isSecret`). **Answer is enabled only once every
  question has an answer**; before that it is dimmed and marked `aria-disabled`, never `disabled` —
  a disabled button gets no pointer events, so the tooltip saying "Answer every question first"
  would never show — and a press opens the open question if it still needs its answer, else the
  next that does. Skip sends none. Picking an option of a one-choice question moves on to the next
  question still unanswered, and with none left focuses Answer; Enter in a text row answers, or
  moves on the same way. **Answer is lit by a `ready` class once every question has an answer**, not
  by the focus: an own answer keeps the focus in its text row, and Answer then looked unlit while it
  would send (reported). **The focus goes with the open question** (`show`): hiding the block that
  held it dropped it to the body, where the number keys and Enter reach nothing, so a second `1`
  did nothing (review finding). The tabs wrap onto a second row rather than scroll: a strip with
  no scrollbar left the open tab past the edge of a narrow side bar.
  **Answer sends exactly what the form shows chosen**: on a one-choice question, taking the own-words
  row unmarks the options, so an empty row is no answer rather than the option picked before it —
  which used to go out unseen (#430).
- **The host keeps only answers that fit** (`validAnswers`): a known question, one value unless
  several may be chosen, an option's label unless own words are taken. Nothing that fits is a skip.
- **A secret answer is not kept**: the chat stores `••••` for it, the CLI gets the text.
- **While a card waits, the working line says "Waiting for your answer"** instead of a phrase,
  and the tab shows the waiting mark, as for any approval.
- **`AskUserQuestion` gets no tool row** — the card is the question and shows the answer, and the
  tool's result finds no row to update. Codex sends no item for it.
- **A toolbar skill's background run skips a question**: there is no conversation to show it in,
  and the skip tells the agent to choose and say so.

Verified end to end through the compiled backends against both real CLIs (asked, answered "Blue",
the reply named blue; skipped, the reply said no answer was given), and the card in headless
Chrome (two questions, single and multiple choice, own words replacing an option, the draft
surviving a rebuild, the answer posted). The form above the message box was checked there too:
three questions, a pick moving to the next tab, a state post leaving the form as it was, Answer
disabled until the third was answered, the answers posted, the form gone and the row showing them.

### Where it refuses to run

- **Restricted Mode.** Both CLIs load the project's own configuration, and Claude Code runs
  `.claude/settings.json` hooks, which are shell commands — starting one in an untrusted folder
  runs that folder's code. Same reasoning as Connect Codex and git (breaks-silently #208).
- **A remote window.** This extension runs locally there (`extensionKind` puts `ui` first) while
  the project and the CLIs are on the remote — see
  [Special cases](special-cases.md#special-cases-and-non-obvious-decisions).

### State that is kept

- **History**: `workspaceState` `aiBrowser.chat.history`, at most 50 chats, 400 entries each, long
  texts cut at 20 000 characters and tool bodies at 4 000 (the whole history is rewritten on every
  save, and full bodies made that tens of megabytes). **The latest prompt is kept even when the
  400-entry window would drop it**, and a chat records that it is owned (`owned`, and its `ref`),
  because a long turn could otherwise push every prompt out — and a chat reopened that way read as
  unstarted, took the globally remembered agent and handed it the other agent's session id. A chat stores what resumes it (`ref`: Claude's session id,
  Codex's thread id), so opening it from the history continues the real conversation — measured
  for both. Images are not stored; the user entry keeps the attachment labels. Codex threads are
  not `ephemeral`, so they also appear in Codex's own history.
- **The approval menu**: `workspaceState` `aiBrowser.chat.approvalPolicy` (a mode per category)
  and `aiBrowser.chat.approvalServers` (the MCP servers seen) — per workspace, since a project is
  what a user trusts with commands; one menu for every tab.
- **The toolbar's skills**: `globalState` `aiBrowser.chat.toolbar`, in order, each checked again
  on every read (`validToolbarSkill`); their next prompts in `aiBrowser.chat.toolbarSteps`, and a
  notification result and how their end is told in `aiBrowser.chat.toolbarExtras`, by skill id —
  apart, so an older build cannot strip them (see
  [The toolbar of skills](chat-toolbar-workflows.md#the-toolbar-of-skills)).
- **The working folder**: on the chat (`StoredChat.folder`), and for a tab nothing was sent from
  in `aiBrowser.chat.openTabs` (`folders`); the folders picked lately in `globalState`
  `aiBrowser.chat.recentFolders`; a separate copy and the references of a tab nothing was sent
  from in `openTabs` (`repos`), of a started one on the chat; the repositories opened lately in
  `globalState` `aiBrowser.chat.recentRepos`; their clones in the extension's global storage.
- **The plan-limit lines closed**: `globalState` `aiBrowser.chat.usageAlertsClosed` — per agent,
  each limit's percentage when closed and whether credits were; see
  [The plan-limit line](chat-usage-and-palette.md#the-plan-limit-line-and-the-colour-of-u).
- **Selection**: `globalState` `aiBrowser.chat.selection` — the last agent, a model per agent and
  an effort per `<agent>:<model>`, made valid against what was detected on every read.
- **Open tabs**: `workspaceState` `aiBrowser.chat.openTabs` — every tab's chat id in order, which
  of them have not started (`fresh`), the one in front, and the names of fresh tabs the user
  renamed (`names`), written when they change. A started tab comes back from the history, its
  name with it; a fresh one comes back empty **with the same chat id**, which is what its draft is
  kept under — without it a first message being written was lost on reload.
- **The drafts**, one per open conversation by chat id, in the webview's `setState`; a draft from
  before tabs is read once into the first conversation shown.

A conversation belongs to one agent: another agent picked in a started chat is a question, not a
switch — see [Tabs](chat-tabs-composer.md#tabs-several-conversations-at-once). "Started" means *the user has sent
something* (`started`), not "has entries" — a notice is an entry too, and counting it made the new
chat belong to the agent just switched away from (#335).

The round checkbox next to effort controls Claude Ultracode separately from effort. Its thin
ring contains a translucent grey ✦ when off and a yellow ✦ when on; the tooltip highlights
UltraCode in bold yellow. It is
shown for Claude models advertising `xhigh` support, requires Claude Code 2.1.284 or later,
and stores its value per conversation, including fresh tabs restored after reload. The last
explicit toggle is also the global default inherited once by new tabs; changing it in one
tab never changes existing tabs. New tabs in another surface read the current global default. The session launch merges `ultracode` into
its existing `--settings` JSON, preserving the mandatory Chat control approval rules;
`--effort` still receives the chosen reasoning level. Like effort, a change restarts an
idle process with `--resume`, never interrupts current work or background agents, and is
preserved when automatically continuing after a temporary error. No settings files change.

### Verified how

`out/chat/agents.js` and `out/chat/chatView.js` loaded against a stubbed `vscode` with the real CLIs behind
them: detection (about 0.8 s for both), models and efforts, usage for both, a two-turn
conversation on each agent, the Claude restart on a model change keeping the conversation,
switching agents, the history, reopening a chat and continuing it, and Stop mid-reply on both.
Rendering checked in headless Chrome as described above. Worth redoing both after touching these
files; the protocol halves have unit tests, the process halves do not.
