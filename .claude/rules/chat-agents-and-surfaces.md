---
paths:
  - "src/chat/core/**"
  - "src/chat/exchange*.ts"
  - "src/chat/chromeChat*.ts"
  - "preview-src/sidepanel*.ts"
  - "exchange-server/**"
---

# HoverDeck reference: Sub-agents, the three surfaces, Exchange and history windows

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Agents the agent starts

The composer's `$(hubot) N` button counts the sub-agents running in this chat, and only those
(asked for): with none running it stays, muted and **without a number** — not a 0, and not the
total it used to show, which read as agents at work — so the list and the reports can still be
opened once they finish; with no agents at all it is hidden. It opens a list over the
chat — status dot, the agent's description, "Running · Grep · 3m 28s · 230k tokens" — and a row
opens its card: status · type · model · background, "Spawned by the main agent", time, tokens and
tool uses, the agent's report as Markdown, then its prompt and its tool calls folded. The layout
follows the Claude Code panel's own agent map, as asked for; it is **in the chat, not a file**,
which was the first idea and was changed on request. Everything is read from the chat's own
rows: nothing is asked of the CLI, and a chat reopened from the history shows its agents too.

**The composer's agents button is gone; agents live in two places** (asked for): the Activity composer tab lists this chat's agents at work now (with "View all agents (N)" opening this chat's Agents panel), and the title bar's **All Agents** (`aiBrowser.chat.allAgents`, `$(hubot)` beside the cup) lists every agent and workflow of every chat open in the extension host, grouped by chat (`showAllAgents` → `allAgents`, refreshed every second by `listAllAgents` while open, editor-only). A row of this surface selects its chat and opens the agent's card (`pendingAgentCard`); a row of another surface is shown, not clickable. The Activity tab carries two counters: agents running in this chat, and this chat's access (own browser tabs, remote viewers, pinned terminals).

**Once the turn has ended and agents are still running, the foot of the chat says so** — asked
for: "✱ 2 agents running · 3m 12s" under the last turn's "Worked for …" (`agentsRunningLine`, in that
turn's tail), the working star in front and turning on the same timer, the text shimmering.
Only then: while the turn runs, the working line is the one at the bottom, and once no agent is
`running` the line goes. It counts the chat's running agent rows, whichever turn started them —
a background agent from an earlier turn included, and the toolbar skills running in the
background. **The time is since the first of them started** — how long the background work has
gone on, asked for with the choice left to us; a sum of the agents' times would run ahead of the
clock. It is rewritten in place every second, and the line rebuilt only when the count or that
start changes. A click opens the agents list
(`openAgentsPanel`, shared with the button). The tail is rebuilt only when the count changes,
#365's rule, or a click straddling a post would be lost; checked in headless Chrome against the
bundle — same element across a post with the same count, gone when the last agent ends.

**Claude Code, measured on 2.1.301** (the samples are in `agentProtocol.test.ts`):

| event | what it means here |
|---|---|
| `tool_use` `Agent` (`description`, `prompt`, `subagent_type`, `run_in_background`) | the row, with its prompt as `input` |
| `system` `task_started` (`tool_use_id`, `is_backgrounded`) | type and background |
| `user` `tool_result` with `tool_use_result.status: 'async_launched'` | a background agent has *started* — the row stays running; `resolvedModel` is its model |
| messages with `parent_tool_use_id` | the agent's own work: its `tool_use` blocks become the card's tool calls, never rows of the chat (capped at 100) |
| `system` `task_progress` | `usage.total_tokens` / `tool_uses` / `duration_ms`, `last_tool_name` |
| `system` `task_notification` | the end: `status` (`completed` → done; `killed`, `stopped`, … → stopped; anything else failed), `summary` as the report |
| `system` `status: 'requesting'` | the CLI starting a turn **of its own** |

**A background agent outlives the turn that started it**, and that is the shape everything
follows from. The main turn's `result` arrives while the agent is still working, so the turn-end
sweep that marks every running tool as done — right for every other tool, which will never be
told otherwise — must pass over a background agent row (`agent.background`), or it reads
"Finished" while the agent works on. The agent ends on its own `task_notification`, and then
**the CLI answers it unprompted**: a fresh turn with text and a second `result`. With no prompt
waiting, `_pendingTurns` was 0, so that turn ran with the chat showing nothing at work and its
`result` went to a prompt queue that was empty. `status: 'requesting'` is the signal — emitted
for the main agent only, and only with `--include-partial-messages` — and `autoTurn` sets
`_pendingTurns` to 1 (ignored while a user turn is already counted) and breaks the text, so the
reply is a block of its own.

**Two more consequences, both in `claudeAgent.ts`.** The process is not restarted for a model or
effort change while a background agent runs (`_agents`), since a restart ends it. And when the
process exits or is stopped, every agent it still had is reported `stopped` (`_endAgents`), since
no notification will ever come; the chat's own `_endTurnHere` does the same for a closed tab and the
rest — and with no turn in progress, only agents in the background, it ends them without a
"Stopped." notice, since no turn was stopped.

**A model or effort change waits for the background agents, and says so** — once, as a notice:
"The new model or effort applies once the background agents have finished." Skipping the restart
in silence left the pill showing a model the next message did not use.

**The automatic turn takes a place in the chat's queue** (`_pending`, an entry with no prompt).
Without it a message sent while that turn ran was queued behind nothing: the automatic turn's
`result` was written onto that message, and the message's own turn found no prompt — #345 again,
from a new direction (#362).

**Not every task is an agent.** `task_started` is sent for every task type, and a background shell
or a Bash call running past two seconds is one (`task_type: local_bash`): read as an agent, a Bash
row took agent fields, had its output replaced by the task's summary, reopened as `stopped`, and
a dev server that never ends would have held the model for good. Shell tasks now retain separate `shell` metadata for the Bash tab; the chat applies
their lifecycle reports to command rows without creating agent fields, and `_agents` counts only calls that are agents (`_agentTools`) — including one asked
for in the background, from the call itself, so a process that goes before the launch is
confirmed still reports it ended (#363).

**A foreground agent moved to the background** arrives as `task_updated` with
`patch.is_backgrounded` — the CLI's own schema says so; an earlier comment here claimed
`task_updated` carried nothing useful. It names the task, not the call, so `claudeEvents` is given
a map from `task_started` (task id → call id) to find the row. Without it such an agent read
"Finished" at the end of the turn while it worked on.

**The panel is rebuilt only when what it shows changes** (`agentsShape`); time, tokens, the tool an
agent is on and the tool-use count are rewritten in place (`data-live`), and every second while
the panel is open. Rebuilt on every state post, as the first version was, it swallowed clicks
whose press and release straddled a post — rows, Back, Close, the folds — cleared any selection in
the report and threw focus to the body (#365). A rebuild that is due waits while a button is held
or a selection lies in the panel. A panel left open across New Chat closes. An agent's report is
cut for the history like any tool body; it was stored whole beside a cut copy in `output`.

**Codex, measured on codex-cli 0.162.0-alpha.17.2** (the copy the Codex extension ships, with
`multi_agent` on, as it is by default). The first version followed the app-server schema —
`collabAgentToolCall` with `tool: 'spawnAgent'` as the row, `agentsStates` to end it — and showed
nothing at all, reported as "Codex shows no agents": a live turn that starts a sub-agent sends
**no** `spawnAgent` item, and the `wait` item it does send carries an empty `agentsStates`. What
arrives instead:

| event | what it means here |
|---|---|
| `subAgentActivity` on the parent's thread, `kind: started` | the row, keyed by `agentThreadId`; `agentPath` (`/root/read_a`, a name the model chose) is its title and its type |
| `kind: completed` / `interrupted` | the row ends done / stopped; `interacted` changes nothing |
| every notification under the agent's **own** `threadId` | its work: tool items become the card's calls, `thread/tokenUsage/updated.total.totalTokens` its tokens, its last `agentMessage` its report |

Each `subAgentActivity` arrives twice, as `item/started` and `item/completed`, so only the first is
read; a second `started` for the same agent (Codex giving it more work) runs the existing row
again rather than adding one. **The agent's thread has no session of its own**, so its
notifications were dropped by the routing that sends each `threadId` to its conversation:
`CodexSession._watchAgent` binds that thread to the conversation whose turn started it
(`CodexBackend.bindAgent`), and `notifyAgent` reads it with `codexAgentThreadEvents` — never as the
reply. An approval request from an agent's thread is asked in the conversation the agent belongs
to, like the conversation's own: a card in that tab, which then shows the waiting mark. An
agent an agent starts is bound the same way and gets a row of its own; its card says which agent
started it, read from the path. **The prompt is not sent anywhere**, so a Codex card has no Prompt
section. The `spawnAgent` / `agentsStates` reading stays, for a Codex that does send them
(`multi_agent_v2` is off here).

**A Codex agent is `background`**, and that reverses an earlier decision on purpose. It used not
to be: the parent `wait`s inside its turn (measured), so `completed` arrives before the turn ends,
and the turn's end settled anything left like any other row — a row blinking for ever being the
worse error. That holds for the turn that waits, and not for a thread given more work later, or
an agent an agent started, whose parent's turn is not this conversation's; the end-of-turn sweep
marked those done while they worked on, and "until agents finish" (keep-awake) let the computer
sleep under them. So the rows survive the turn, and **every way an agent can be left without its
own report ends it from our side instead**:

- **Stop** (`CodexSession.stop`) interrupts every agent turn of the conversation and ends every
  agent row as stopped, a Stop pressed with only agents left working included — whether Codex
  interrupts an agent's thread with its parent's turn is not measured, so it is not relied on.
- **The app-server exiting** ends them as failed (`processEnded`, `_backgroundAgents`).
- **Closing the tab** interrupts their turns and the tab ends the rows (`_endTurnHere`).
- **A parent agent stopped or failed** ends the agents it started (`parentId`, below).

**An agent an agent started names its parent** (`AgentInfo.parentId`): Codex's from the thread
the `subAgentActivity` arrived on, Claude Code's from the `parent_tool_use_id` of the message
holding the `Agent` call (`nestedAgents` in `claudeEvents` lets its result through, which a
sub-agent's results otherwise are not). `ChatTab._endOrphanedAgents` ends such a row, after every
event, once its parent is stopped or failed — grandchildren too. Its own report may never come:
Claude Code's interrupt and `stop_task` are not measured to report the agents inside, and the row
is background, so nothing else would end it. A parent that *finished* is not followed, since its
children report their own end and a Codex thread may outlive its parent. **A nested Claude agent
is not one of `ClaudeSession._agents`**: it lives inside its parent, which is what holds a model
change back and what a process exit ends.

**Each running agent can be stopped on its own**, from the agents panel — a Stop button on its
row and in its card — while the turn and the other agents go on:

- **Claude Code**: the `stop_task` control request with the task id (`task_started` gave it beside
  the call's id; `ClaudeSession._tasks`). Measured on 2.1.301 with an agent in a loop of `sleep`s:
  answered at once with success, then `task_updated` (`status: killed`) and `task_notification`
  `status: stopped`, which ends the row; the CLI then answers the stop in a turn of its own (an
  automatic turn, as above). That notification's `summary` is only the task's description ("Run
  timed step loop"), so it is not shown as a report. (A standalone `sleep 40` is refused by Claude
  Code itself, which ends the agent before any stop — worth knowing when measuring this again.)
- **Codex**: `turn/interrupt` on the agent's own thread, with the turn its `turn/started` named
  (`CodexSession._agentTurns`); an interrupted turn on that thread ends the row as stopped, as
  `subAgentActivity` `interrupted` does. Read from the protocol and the code path above, not
  measured with a real stop.

A row reopened from the history has no live session, and is shown stopped already. The button
says "Stopping…" until the row ends, or until the host answers that the stop was refused
(`agentStopFailed`) — Codex between two of an agent's turns, an agent Claude Code has not reported
as a task yet — when it comes back, with the reason in the chat. It used to stay "Stopping…" and
disabled for good. **Closing a Codex tab interrupts its agents' turns as well** as its own: their
threads live in the app-server the other tabs share, and once the session is gone nothing would
show or stop them. An agent's `turn/started` that arrives before the parent's `subAgentActivity`
binds its thread is kept (`_unclaimedTurns`, bounded) and handed over at the binding, or that
agent could not be stopped.

**A Claude Code workflow is listed with the agents.** The `Workflow` tool's call is an agent
row (`agent.type: 'workflow'`, background), named by its `name` or the script's `meta.name`, its
description as the prompt; its task arrives as `task_type: 'local_workflow'` (read in the 2.1.309
binary beside `local_agent`) with the same `task_started` / `task_progress` / `task_notification`,
so it counts, shows time and tokens, and stops like an agent. The row carries a
`type-hierarchy-sub` icon. **Not measured yet:** whether the workflow's own agents and phases
reach stream-json; until then the card shows the workflow alone.

**`stopped` is a fourth tool status**, drawn in the warning colour. The turn-end sweep uses it for
a turn that ended with `Stopped.` too, where it used to say `failed`.

Verified with a fake Claude CLI behind the compiled `chatView.js`: a foreground agent finishing in
its turn, a background one surviving the turn's `result` and ended by its notification, the
automatic turn showing as its own reply with no prompt waiting, and closing the tab stopping an
agent still running; after the review, a message sent during the automatic turn keeping its own time
and tokens. The panel was checked in headless Chrome: hidden with no agents, a click and a fold
landing with a state post between press and release, a 3 006-character selection and the scroll
surviving posts, ↑ in a wrapped draft moving the caret.

### One command table for the three surfaces

[src/chat/core/commands.ts](../../src/chat/core/commands.ts) (leaf, under test) has a row for every
`ViewToHost` type saying what the Chrome side panel and the Exchange website do with it: `host`
(forwarded and carried out), `local` (answered by the surface's own shim), `mixed` (some forms
local or refused by the host), or `{ no }` with the reason. `satisfies Record<ViewToHost['type'], …>`
fails the typecheck until a new type has its row, and a type with no row is refused remotely.

- **The Chrome side panel forwards `forwardedTypes('chrome')`**, and `commandChromeSource` now
  checks the same column on the host — before, the host had no allowlist for Chrome's `chat`
  feature, and only the panel's own list stood between a crafted command and `_receive`.
- **`exchangeRefusal` reads the website's column** (it replaced the `exchangeForbidden` denylist,
  under which a new type was allowed by default). The website's own `history` request is not a
  `ViewToHost` and passes.
- **`commands.test.ts` freezes both forwarded sets** as reviewed literals: changing a row that
  widens or narrows what a remote surface may do changes that diff, on purpose. It also checks
  that the website reader can still produce every forwarded type and that each row's feature is
  the one Chrome negotiates (`chromeChatCommandFeature`).
- **The renderer shows the same table before anything is clicked.** Chrome's and the website's
  states carry `surface` and `controls` (`surfaceControls`, only what is not on): a `{ no }` row is
  a disabled control with the reason as its title, a `{ no, hide }` row (the microphone, recording)
  is hidden — policy and destructive actions are disabled, what cannot work away from the
  editor's machine is hidden. `post()` in `chat.ts` refuses a message whose control is not on and
  shows the reason in a line above the thread (`controlRefusal`), so a refused action never reaches
  a shim or the host. Menu rows take `command` (gated in `openMenu`), buttons `gateButton`. A form
  of a `mixed` command is a control id of its own (`openBrowser.chrome`); this replaced the
  renderer's reading of `remoteWorkspace`. The editor's own state has no map: everything is on.
- **What leaves the editor is a classified list** (`viewFields` / `projectView` in
  `chromeChatProtocol.ts`): every `ChatViewState` field is `shared`, `editor` or `override`, the
  `satisfies` fails on a new field until it is classified, and an unclassified field is not
  copied. The snapshot used to be `...state` with known fields blanked, so a new field holding a
  path went to Chrome and the website by default.
- **The last `workdirGit` per folder rides in every remote state** (`snapshotEvents`, kept by
  `ChatStateSurfaces.broadcast`) and both shims hand it to the renderer once per change
  (`preview-src/snapshotEvents.ts`, shared). Before, Chrome — which takes no pushed events —
  never saw a Git change made in the editor, and a website viewer that connected after one saw
  none until the next. The relay cannot cache events itself (encrypted envelopes are opaque).
- **PR creation completion reaches the renderer even after switching remote chats.** Both
  shims use `isBackgroundCompletion` for `githubStatus.created` / `createError`: the renderer
  clears the originating folder's pending flag before deciding whether to redraw that folder.
  Dropping an off-screen completion consumed Chrome's event cursor and left Create disabled.
- **The new-message capsule counts messages before history windowing.** `ChatViewState.messageCount`
  carries the total user/assistant count through every projection and patch. `entriesOffset`
  counts all entries, including tools, and must never be added to a message count: advancing a
  window could otherwise turn one new message into several, and loading history changed it again.
- **Settings kept for the whole window reach every chat surface at once**: approval modes answer
  the waiting cards of every surface's tabs and redraw every menu, `newsHidden` redraws every
  surface; each used to redraw only the surface it was changed in.
- **Delays**: the website's extra coalescing is 16 ms (was 150 on top of the host's 40).
- **Chrome long-polls the snapshot.** The panel sends `X-AI-Browser-Wait: 1000` with its ETag; the
  bridge holds an unchanged request until a new revision, a delivered event or the bridge closing
  (`_waiters` / `_wake`), at most `chromeChatMaxWaitMs`, and answers the header back. A panel that
  sees it polls again at once; against an editor without it, every 250 ms (was 750). The loop also
  carries the annotation sync and the footer events, which is why the hold is about a second and
  not the 25 s a pure long-poll would use. **Listen for `close` on the response, not the
  request**: a GET request emits `close` as soon as its body is read, which took every held
  request off the wait list unanswered.
- **A snapshot older than the one on screen is dropped in Chrome** (`shownRevision`): a command's
  reply now carries the bridge's `revision`, a poll its ETag, and the two can land in either order
  once a poll is held. The pin of another conversation and a new connection reset it.
- **Chrome picks its conversation in the renderer's own tab strip**, not in a `<select>` of the
  shell: `selectTab` is `local` for Chrome, and the side panel answers it with the pin
  (`pinConversation`), so clicking a tab in Chrome changes what Chrome shows and leaves the editor's
  tab in front alone. The strip reads the control map: the close button (`closeTab`), dragging
  (`placeTab`), renaming (`renameTab`), "+" (`newTab`) and the move rows (`moveTabTo` /
  `moveTabToNew`) disappear where they are not on. The old `<select>` is kept in the markup and
  hidden. **The website does the same** (`pinConversation` in `serverChatHost.ts`, `chat.pin`):
  its `selectTab` is `mixed` — the shim pins, and the host still accepts one naming the shared tab.
- **"Open in Google Chrome" on a tab counts Chrome's bridges only** (`ChatStateSurface.kind`,
  `chatIds(front, 'chrome')`). The Exchange website's surface is `active` while its relay socket is up,
  viewers or not, so with it counted a tab stayed marked as shared in Chrome after Chrome was closed.
- **The Chrome side panel offers the Chrome tab in front as a dashed suggestion**, as the editor offers
  its browser tab (`pageSuggestion` in `sidepanel.ts`; `acceptSuggestion` is `local` for Chrome). The +
  attaches it as a `sharedPage` that follows the tab; it is not offered while the draft holds that tab.
  The page chip's text (`chromePageText`) says the page is in Google Chrome and names the `browser_*`
  tools: told only "check browser_tabs", the agent did not see that "open the page" meant those tools.
- **The website can open Google Chrome** (`openBrowser` with `where: 'chrome'` runs `aiBrowser.openInChrome`
  on the editor's machine), and the Browser panel's tab list names each tab's browser: `remoteTabs` carries
  `kind: 'chrome' | 'vscode'` (`tabSource.isChrome`), the relay's `browser.state` schema accepts it as optional,
  and the select reads "Chrome · …" / "VS Code · …".
- **The website offers the page its Browser panel streams as a dashed suggestion too**, built by the
  host (`exchangePageSuggestion` in `exchangeChat.ts`): the shim cannot see which tab is selected, the
  stream socket can (`ExchangeBrowser.selectedPage`, from its last listing, only while a viewer watches;
  `onPage` republishes the snapshot when it changes). The shim answers `acceptSuggestion` itself with the
  existing `attach` of kind `page`, which the host builds from that same tab, MCP note included; it is not
  offered while the draft already holds a page.
- **The view title's buttons are the renderer's on Chrome and the website** (`remoteBar` in
  `chat.ts`, shown whenever `state.surface` names a remote surface): New chat (`newTab`), History
  (`history`, the website's own request, hidden for Chrome by a form rule), Keep awake (`setSleep`)
  and Chat settings (`saveFeatureAi`), each gated by the control map. The website's header kept
  only its connection status; its four buttons and their wiring in `serverChatHost.ts` are gone.
  **The bar sits in the shell's own header** when the page has a `#remote-actions` slot (both shells do), so it takes no row of its own, beside the connection status. The served copy is `apps/web/public/remote-chat/`, written by `exchange-server/scripts/build-chat.mjs` — edit `chat-assets/` and rebuild, or the page keeps the old header.
  **Both shells used to hide the renderer's tab strip** (`#app .tab-strip { display: none }` in
  `sidepanel.css` and `web-chat.css`) in favour of their `<select>`; those rules are removed, or
  hiding the select would have left no way to switch conversations.
- **Patches instead of whole states** ([src/chat/core/sync.ts](../../src/chat/core/sync.ts), leaf, under
  test): `diffState` names the top-level fields that changed or went and the entries as a tail
  from the first that differs; `applyPatch(prev, diffState(prev, next))` is `next`, checked on
  3 000 random pairs. Computed **per surface, after projection** — `_state` and its side effects
  (`seen()`, the `@N` references) are untouched, and no `editor` field can leave through a patch.
  - **Chrome**: the panel names what it shows in `X-AI-Browser-Base: <epoch>:<rev>`; the bridge
    keeps copies of its last four snapshots (`_published`) and answers `{ patch, top }` — the view
    diffed, the snapshot's other fields whole, `entries` not twice — when that is under half the
    snapshot, else the whole snapshot. A patch that does not apply empties the panel's base and it
    polls again at once for the whole one. The epoch is per bridge, sent in the same header.
  - **Exchange**: the relay announces `features: ['patch']` in its `ready`
    (`RELAY_FEATURES` in `packages/protocol`); only then does the agent number its snapshots
    (`epoch`, `rev`) and send `chat.patch` between them. A whole snapshot still goes at least every
    2 s (`fullEveryMs`), **2 s after the last patch** (`trailing` — the relay caches whole snapshots only, so a burst ending in a patch left a viewer joining later, or a page from before the relay's upgrade that drops patches, on half a reply still "Working"), on `ready`, on the encrypted socket's sync and on `chat.resync` — what the
    website sends when a patch does not fit (at most once a second; a request inside that second is deferred to its end, never dropped). The relay broadcasts patches
    and never caches them, so a late viewer starts from the cached snapshot and converges at the
    next whole one. A snapshot cut to fit 5 MB is never a base. An older relay announces nothing
    and gets whole snapshots, as before; relay and web assets ship together, so an old website
    never meets a patch. **`chat.resync` is answered by the agent itself** with `command.result`,
    before the conversation checks.
- **Both remote entry points start at one door**, `remoteScope` in
  [src/chat/core/remoteScope.ts](../../src/chat/core/remoteScope.ts) (leaf, under test): the surface's
  conversation (or `remoteGone`, worded per surface), then the chat's own `_blocked()`, then the
  table's refusal — one order for `commandChromeSource` and `commandExchangeSource`, which keep
  only what differs (Chrome's send and attachments; the website's browser, folder and annotation
  forms, and `exchangeRefusal`'s check that an inner id names the shared conversation). The
  surface's members are private, so the scope takes callbacks rather than a shape. Tests that lift
  those methods out of `chatView.ts` are given `remoteScope` beside `remoteRefusal`.

### Sharing a chat with Exchange

`exchange-server/` is a separate hosted application (Next.js, NestJS, PostgreSQL; its own
[README](../../exchange-server/README.md) is the reference for running it and for protocol v1). The
extension's half is **AI Browser: Connect Chat to Exchange**: one chat of one surface, observed
as a `ChatStateSurface` like Chrome's, published as a text-only snapshot over a WebSocket the
extension opens, and driven back by exactly two commands, `chat.send` and `chat.stop`, through
`ChatViewProvider.commandChromeSource`. `exchange-server/**` is in `.vscodeignore`.

- **A website message is an editor message.** It goes through `_send`, so every approval
  category on Auto answers yes without a card: a website session can run commands in the
  workspace. Approvals themselves are never answered remotely; the snapshot says one waits.
- **The website's `chat.command` is the chat's own UI, narrowed by `exchangeRefusal`** in
  `chatView.ts`. It refuses `setApprovalMode` (a remote Auto for every category would run
  commands with no card, and the choice is stored per workspace), `deleteChat`, `openChat`,
  `temporaryStorage`, `resumeInTerminal`, `setAgentBinary`, `openAgentSetting` and `openFile`,
  and an inner tab or chat id that is not the shared conversation's. `ExchangeSurface` checks
  only the outer `chatId`, so a new message type with an `id` must be added there too.
- **The Chrome extension never copies through the page's DOM.** Its annotation Copy tries
  `navigator.clipboard` in the page and otherwise a field in the side panel's own document
  (`copyInPanel`, which `clipboardWrite` lets copy without focus): a `<textarea>` appended to
  the page let its `MutationObserver` read the note and its `copy` listener rewrite it.
- **A pick started from the website is answered by the website's click, by coordinates**
  (`src/browser/remotePick.ts`, a leaf registry). Element and annotation picks register for
  their tab; `remoteInput` hands a left click on that tab to them instead of dispatching it:
  `DOM.getNodeForLocation` on the picker's own session for an element, the page script's
  `pickAt(x, y)` (`elementsFromPoint`, our overlay skipped) for an annotation. Waiting for input
  on the page left the pick to be finished in the local VS Code browser, where the shared tab is
  usually a hidden tab behind the website itself. In headless Chrome a CDP click does finish an
  inspect pick, so the cause in the editor is not pinned down; the coordinate path does not depend
  on it. A handler that declines (no annotation pick under way) lets the click reach the page.
  **The website sends pointer moves** (`action: 'move'`, a mouse only, at most every 120 ms and
  never with more than two commands in flight), dispatched as `mouseMoved`: the inspect overlay
  and the annotation picker highlight from it, and the page gets its own hover.
- **Git state reaches the website on its own** (`ChatStateSurface.event`, `broadcast` in
  `chatSurface.ts`): every `workdirGit` the editor posts — after a commit, a branch switch, an
  editor event — is also sent as a `chat.event` for the pinned chat. It used to go only to the
  editor's view, so the website saw Git only as the reply to its own refresh. An active remote
  surface also counts as a viewer for `_gitEventRefresh` / `_refreshWorkdirGit`, so the read runs
  with the editor's chat view hidden; Restricted Mode still refuses it (#208).
- **Close from the website** (`action: 'close'`, the × button) closes the shared tab: the
  built-in browser's with `tab.close()` (`remoteInput`), and for a Chrome source the stream is
  stopped and the selection cleared (`exchangeBrowser.ts`). There is no DevTools action: one was
  built and removed, and the protocol refuses `devtools` (`remoteBrowserProtocol.test.ts`).
- **The stream relay refuses the way the chat relay does** (`Refused` in `stream-relay.ts`):
  4001 on `/ws/stream-agent` and 1008 on `/ws/stream-browser` for evidence, 1011 for a check
  that failed. It closed 4001 on any error, so one database hiccup stopped streaming for good.
- **Remote terminals need the snapshot's epoch**, so the agent numbers every snapshot (`epoch`,
  `rev`) whether or not the relay carries patches; the website refuses to attach without one. The
  viewer id must match `viewerPattern` (8–64 of `[A-Za-z0-9_-]`): `exchangeViewerId`'s `legacy`
  fallback does not, so the website then uses a page-lifetime id for terminals. While a viewer holds
  the control lease (`TerminalTab.setRemoteControl`) the editor view's resizes are kept aside and
  applied when it ends; the strip shows a globe on a shared terminal, orange while the website is
  in control. `src/chat/exchangeTerminal.test.ts` drives it end to end over an encrypted fake relay;
  `preview-src/remoteTerminalEnds.test.ts` joins the website shim to the hub.
- **Refused in an untrusted workspace**; plaintext only to loopback (`exchangeServerUrl`); the
  key in SecretStorage, the address and point ID in workspaceState; nothing reconnects after a
  window reload.
- **Only close code 4001 stops the client for good** (refused key, revoked or deleted point,
  connection replaced). Every other close reconnects with backoff. It was 1008 for all of them,
  and the relay also sent 1008 for a snapshot it could not parse and for a queue overflow, so a
  slow database read as "your key was revoked" and disconnected for good. A failure *while*
  checking the key (the database, the session store) is 1011, not 4001: only evidence refuses
  (`Refused` in `relay.ts`). The relay keeps 1008 for a refused `/ws/browser`.
- **The client's frame limit is the relay's `maxPayload` (8 MB for chat, 2.1 MB for the stream relay), in bytes.** The protocol limits
  `text` in UTF-16 units (64 000), and 64 000 Cyrillic characters are 128 000+ UTF-8 bytes: a
  128 000-byte limit closed the socket on a valid command, the relay timed out after 30 s, and a
  retry did the same. Compare frames in bytes against the relay's own limit.

Not run inside VS Code against a live server yet beyond the README's manual steps; the smoke test
(`npm run test:smoke` in `exchange-server/`) covers the relay with a fake agent.

### Only the last turns are loaded

Asked for: a remote connection was slow because every message of a chat was sent, and the editor's
view kept every message in its DOM. Now every view — VS Code, the Chrome side panel, the website — is
sent the last **turns** of the conversation: a turn is the user's message with everything after it
(replies, tool calls, thinking), so a window never starts in the middle of an answer. Counting only
the user's messages would let one turn with hundreds of tool calls fill the view, so the window is
also capped at 20 entries per turn on average (`windowEntries` in
[src/chat/core/entryWindow.ts](../../src/chat/core/entryWindow.ts), leaf, under test), moved back to start at a prompt.

- **How many**: `aiBrowser.chat.visibleTurns`, 20 by default (5–200), read in `extension.ts` into
  `setVisibleTurns` so the Chrome bridge and the website's connection — which load no `vscode` — read
  the same value. Each "Show earlier messages" adds that many again.
- **Where the cut is made**: per surface, after `_state()` — `_postMessage` for the editor's view
  (`_windowed`; `typeof` because tests lift `_postMessage` alone), `chromeChatSnapshot`'s `prompts`
  for Chrome and the website. `_state()` itself stays whole, since the other surfaces cut their own.
  The view is told `entriesOffset` (an `override` field), the index of the first entry sent.
- **Loading more**: `{ type: 'loadEarlier', chatId, reset? }` — the button at the top of the thread,
  scrolling to the top, or the composer's History tab. The editor answers it in `_receive`; Chrome's
  bridge (`readLoadEarlier`) and the website's connection answer it before their command readers, with a
  whole snapshot. A window belongs to one conversation and goes back to the default on another.
- **Dropping again**: once more was loaded and the view has sat at the end of the thread for a minute
  (`earlierIdleMs`), it sends `reset`, and the earlier turns leave the DOM and the state.
- **Indices**: the view's entry indices are local to the window; the two messages that carry one to the
  host (`secondOpinion`, `openAttachment`'s `entry`) add `entriesOffset`, and the opened/closed rows are
  keyed by the place in the whole chat (`keyOf`, `turnKey` add `renderedOffset`).
- **A window that moves forward is not a rebuild.** Each new message in a chat longer than the window
  pushes the oldest turn out; the view drops the leading turns' nodes (`turnFirst`) and keeps the rest.
  Rebuilding there redrew the thread and lost clicks on every send (#365). Only a backward move (earlier
  turns loaded) rebuilds, keeping the distance from the bottom.
- **The window always starts at a prompt**, the current turn's own when that turn alone is over the
  entry cap. Starting at "total minus the cap" put the start mid-turn and moved it with every new entry,
  which rebuilt the thread on every post of a long agent turn.
- **The website's 5 MB trim adds what it cut to `entriesOffset`**, or the indices above point at other messages.
- The host keeps the whole conversation in memory; only what the views hold is cut.
- **The Prompts and Bash tabs show their newest 100 rows** (`composerListStep` in `chat.ts`), with a
  "Show 100 more" row at the foot. It bounds the DOM only: the state keeps everything the window holds. The
  running commands are always listed. The counts reset when another chat is shown. Measured on the editor's
  webview only; the Chrome panel and the website run the same `chat.js`, so they get it on rebuild.
- **Running commands and observed processes show their elapsed time** ("1m 52s", `duration()`, the same format as
  "Worked for"). `elapsedSpan` marks the value with `data-since` and `tickBashElapsed` rewrites it every second, so
  the rows are not rebuilt while a press is held (#365). **A process's time counts from its birth** (`ps lstart`, the
  Windows creation time), not from when the monitor first saw it: that lags by the 5 s listing delay plus the sampling
  pace, up to two minutes. A birth that does not parse, or lies after the first sighting, falls back to the sighting.
- **The Agents panel lists its newest 100 agents**, with the same "Show 100 more" row. The Activity tab does not need
  the cap: it lists only agents at work now (running or waiting on the user), and its "View all agents" link opens the panel.
