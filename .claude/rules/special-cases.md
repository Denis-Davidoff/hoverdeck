---
paths:
  - "src/**"
  - "preview-src/**"
---

# HoverDeck reference: Special cases and non-obvious decisions

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Special cases and non-obvious decisions

### The plan card, and the plan pinned above the message box

A `kind: 'plan'` entry (`PlanEntry`) comes from four places: `chat_update_plan`, Claude Code's `TodoWrite`
(`agentProtocol.ts`, id `claude-plan`, title "Plan"), Codex's `turn/plan/updated`, and ACP's `plan` session update from
Gemini CLI and OpenCode (`entries` of `{ content, priority, status: pending|in_progress|completed }`, the whole plan
each time). `acpPlan` reads the last — written twice, in `agentProtocol.ts` and the leaf `opencodeProtocol.ts` — as one
plan per conversation (id `acp-plan`), at most one step under way (a second `in_progress` reads as pending), an empty
plan ignored; **not measured against either CLI yet**, the shape is ACP's spec. Pi and OpenRouter send none. It is updated **in place**
(`chatTab.ts`, same id), so it stays where it first appeared and scrolls away as the agent works. Asked for:
make it readable and keep it in sight.

- **The card** (`planHeader` / `planSteps` in `richViews.ts`): a checklist icon, the title, "done/total" (cancelled
  steps left out of the total) and a thin green bar; a codicon per status — the step under way tinted and pulsing
  (still under reduced motion), done greyed, cancelled struck through. The raw status word (`inProgress`) is gone
  from the screen and kept for screen readers. No timeline dot: it overlapped the title.
- **The pinned plan** (`planDock.ts`, in the footer after the question form): one line — title, the step under way,
  "done/total", the bar — that unfolds into the list; ↑ scrolls to the card, × hides that plan until the next one.
  **The next plan is told by its steps, not its id** (`isNextPlan` in `planState.ts`): Claude Code (`claude-plan`),
  Gemini CLI and OpenCode (`acp-plan`) keep one id for the whole conversation and write each new list into it, so a
  dismissal keyed by the id alone hid every later plan of the conversation. A list sharing none of the hidden one's
  steps shows again; the same plan updated in place stays hidden.
  Which plan: `pinnedPlanIndex` in the leaf `planState.ts` (under test) — the most recently updated plan with steps
  still open, while the tab runs or when it was updated after the latest message (a plan left half done turns ago is
  not pinned). **Shown only on the Chat composer tab** (asked for) **and only while the card is not on screen**: an
  `IntersectionObserver` on the thread watches the card (half of it, or 160 px of a tall one, counts as on screen).
- Built once and refilled, never rebuilt on a post (#365). Not run inside VS Code yet; checked in headless Chrome.

### A bare `<input>` or `<button>` in a chat card is unstyled

`chat.css` resets `button` to nothing (no border, no background) and styles no `input` globally,
so a card that creates either without a class shows a white system search field and buttons that
read as plain text — the JSON card (`jsonView`) and the table card (`tableView`) both did. Use the
shared pieces: `searchField()` ([preview-src/searchField.ts](../../preview-src/searchField.ts) — magnifier,
themed input, a clear button while it holds text, Escape clears without leaving the card) and the
`.soft-button` class for a secondary action (`.rich-link` for a link, `.ghost` for a toolbar icon).
The JSON tree colours values by type from `debugTokenExpression.*`, the way the debugger shows
them, and its per-line Copy value appears on hover or keyboard focus (always where there is no
hover). `artifactSmoke.ts` reads the table's count through `.artifact-table-count`: the pager
buttons hold `<span>`s now.

### Chats created by agents keep their own history budget

`_save` keeps the user's own chats (50, `historyLimit`) and chats created through `chat_create` (`managed`, 100, `workerHistoryLimit`) apart: one shared cap let workers, saved as newest on every task, push the user's conversations out of the history in silence. Deleting a chat deletes the workers it (and they) created and every link naming any of them, serialised through `_chatLinkWrites`; nothing else ever removed them.

### Bash composer tab and native shell task tracking

The former History composer tab, then Conversation, is labelled **Prompts** (renamed on
request, 2026-11-09: "Review" was turned down as reading like code review); its stored `history`
identifier is retained so device ordering, visibility and draft state survive the renames.
Alt+P opens Prompts (Alt+O and Alt+H remain aliases); Alt+C still opens Chat. **Bash**
(Alt+B) lists every reported `command` tool call, newest first, with a Running section
above All calls. Clicking a call reveals its existing tool card and output, including
inside a collapsed Minimal turn. Earlier calls use the same history pagination.

`runningShells` carries active command summaries without output/blocks from the full
conversation to editor, Chrome and Exchange, so an old task stays visible after its
turn leaves the loaded history window. The renderer deduplicates these with loaded
entries. Clicking an off-window running task loads earlier turns to reveal its card.

Claude `local_bash` task starts retain task id and background state on `ToolEntry.shell`.
Task updates and notifications affect that command's lifecycle without adding agent
fields, counting it as an agent, or replacing captured output with a task summary.
A background launch result and its initiating turn ending do not complete the task;
the task notification does. Session disposal settles the tracked rows. This is native
CLI event monitoring, with no new MCP tools or process discovery. Each Bash row's
output menu offers its existing chat card or a read-only VS Code pseudoterminal
(`showShellOutput`, editor only). It replays the captured output, follows subsequent
CLI updates, and reports completion without rerunning the command or writing to
its stdin. Closing this output viewer leaves the command alone. Reopening the same
call reuses its viewer. A shrinking/replaced output buffer redraws instead of
appending the full clipped tail repeatedly. There is no interactive attach:
a detached process without lifecycle events cannot be inferred from command text.

Codex unified-exec commands, including nested `tools.exec_command` calls inside
`functions.exec`, arrive as native `commandExecution` items. Do not infer them
by searching JavaScript text or relabelling all dynamic tools as shell calls.
Retain `processId` on command rows. A native command still running at `turnEnd`
is marked background and remains Running until its own completed/failed event.
An `inProgress` item or a `unifiedExecInteraction` read with no exit code does
not complete the underlying process. `terminalInteraction` binds the native
process id; `CodexShells` aliases interaction items to their original command,
scoped by thread within the owning chat session, and avoids appending a streamed interaction's output twice.
A completion received without its start creates the missing command row first;
replayed starts do not duplicate or resurrect completed rows. Child-agent shell
events reach Bash separately from their agent-call summaries. Provider-process
exit settles outstanding shells even when the parent turn is idle. The shared
backend routes only the owner thread and its bound child threads into each
chat; unrelated chats, user terminals and OS processes are not enumerated. Closing a
read-only output terminal never closes the underlying process.

**Observed processes have a "…" menu: Inspect in VS Code terminal, Copy PID, Stop**
(`inspectAgentProcess`, editor-only; a double-click on the row inspects too).
Inspect is a look, never an attach (`src/chat/processInspect.ts`, leaf, under test):
`AgentProcessMonitor.inspect` revalidates chat and birth identity as `stop` does and
lists up to 50 descendants from a fresh table; then the OS is asked for the command
line, folder, CPU, memory and where stdout/stderr go — `ps` + `lsof -F ftn` on macOS,
`ps` + `/proc/<pid>/fd` on Linux, PowerShell CIM on Windows. **Only output written to
a regular file is followed** (`FileFollower`, `tail -f` as an ordinary reader, last
32 KB then appends, re-read on truncation). A pipe, a socket or a terminal is named and
left alone: a pipe has one reader, and reading it would take the data from the program
it feeds; a tty belongs to its terminal. Windows exposes no other process's handle
targets without native code, so there it is details only. Measured on macOS: Claude
Code's background tasks write their output to `…/tasks/<id>.output`, so Inspect follows
them live. The command line may carry credentials, so it goes into that local terminal
only, never into a chat state. File text keeps SGR colours and drops every other escape
(`terminalSafe`: an OSC 52 in a log must not set the user's clipboard). Input to the
terminal is ignored. When the monitor stops listing the process, a final read is made
and "[The process has exited.]" is printed. **The monitor now runs on Windows too**
(`parseWindowsProcessTable`, CIM with an ISO creation time as the birth identity),
attributing by ancestry from the CLI the chat started — another process's environment
is not readable there, so markers never match. Not run on Windows or Linux yet.

**The monitor is cheap unless someone looks** (`samplePace`, `nextSampleDelay`):

| | macOS / Linux | Windows |
|---|---|---|
| Bash tab on screen, or an Inspect terminal open (`watch()`) | every 2 s | every 5 s |
| otherwise, while a chat CLI runs or something is tracked | 5 s, doubling on each sample that changed nothing, up to 60 s | 15 s → 120 s |
| no CLI, nothing tracked | no timer | no timer |

A sample that changed the list, a Stop, or a command starting or ending
(`startsOrEndsWork`: a tool call or its result, a task's start or end, a turn's end — on
every protocol) brings the wait back to the base, and never below a floor (2 s; 5 s on
Windows). **Do not wake it on every CLI line**: it used to run on each `assistant` message
and every `item/started`, which read the whole process table about once a second for as
long as a reply streamed — continuous PowerShell on Windows. The view says the Bash tab is
open with `watchAgentProcesses` (editor-only, sent once per change, off when the page is
hidden); the host counts it only while its view is visible. Measured on macOS: one sample
is about 10 ms (`ps -x` over 416 processes, plus `ps eww` for at most 64 new pids). On
Windows each sample is a PowerShell start, hence the slower figures. The badge on the Bash
tab is as fresh as the pace: up to a minute behind while nobody looks.

### File history and terminal connection fixes

`diffSides` consumes the before/after line counts in numbered unified hunks before
recognizing another file's `---`/`+++` headers. Otherwise a multi-file Codex tool
card shows the second filename as an edit; treating every header-like pair as
metadata would instead hide real removed/added lines that begin with dashes.

Gemini diff items retain structured per-file status and counts on both tool
starts and updates. `oldText: null` or `_meta.kind: add` identifies creation;
an empty string can describe an existing empty file. The same-path diff headers
alone cannot distinguish these cases. Delete updates must retain deletion status.

The OpenCode connection terminal uses a workspace directory only for `file:`
URIs. Virtual workspace paths are not local directories, so it falls back to the
home directory, as the Gemini terminal launcher does.

### Trusted local Chrome and connection permissions

The user explicitly treats the paired Chrome extension on the same computer as
a trusted UI. Its implemented chat lifecycle, queues, agent controls, exports,
result viewing and power controls are enabled by default. Chrome requests run in
the selected conversation's async scope, preserve the editor's front tab, and
follow the new/reused conversation through the bridge's existing reply route.
Only `location: here` is accepted for remote chat creation; opening editor
windows remains a local editor action.

Chat Settings → Connections & permissions stores optional per-surface restrictions
in the application-scoped `aiBrowser.chat.connectionPermissions` user setting.
Each connection is a settings card: a header row (`settings-card-head`: Chrome or Exchange, with an
"N of 11 allowed" count) and one switch row per action (`settingsRow`, icons in
`connectionPermissionIcons`). Project files and the Chrome and Exchange terminal switches below it are
cards too; a terminal row whose switch is disabled (access off) is dimmed with `.muted`.
`remoteFileSettings.test.ts` lifts `settingsRow`, `settingsCard` and the icon map into its sandbox.
The host reads it for every command; snapshots expose matching disabled controls.
Stop remains usable. Attachment-bearing sends are also checked after grants are
revoked. Writes are serialized, and remote clients cannot modify their own grants.
The `origin` parameter on the shared send controller preserves Exchange's grants
when its send delegates into the Chrome controller.

Chrome uses separate `chromeTerminalAccess`, `chromeTerminalShell` and
`chromeTerminalAgent` switches, all defaulting on. The initial pairing is the
local trust decision, so there is no extra Chrome terminal consent modal. Chrome
can reach AI Browser terminal tabs regardless of the Exchange share flag.
Exchange retains its original opt-in, encryption, per-connection consent and
explicit share gates. These permissions cover AI Browser connections, not other
VS Code extensions, provider tool approvals or workspace trust.

### Session host migration bridge

`src/chat/core/sessionHost.ts` owns immutable **published projections**, sequence
numbers and bounded replay independently of the editor UI. `ChatViewProvider`
feeds all shared views into it at the existing coalesced publication interval
only while observed (first-observer attachment bootstraps current state);
moving a tab preserves the conversation ID. `ChatTab` still owns mutable runtime
state, processes and approvals. Last-view disposal still stops the agents and
disposes this in-process host. Do not claim UI-independent execution yet.

`core/ahpPrototype.ts` is a transport-free, private-profile experiment, **not** a
conformant AHP host or a VS Code Agents endpoint. Its channels/actions/commands
use `x-ai-browser` names and initialization advertises the private profile.
No port, transport or production control adapter is added. Any future embedding
must bind authorization to its authenticated peer, recheck access on recovery
and live events, and preserve existing Exchange encryption and scoped grants.
Replies and live actions share one synchronous `send` callback and outgoing FIFO.
Clients install snapshot/replay bases there, not after awaiting `receive()`;
initialization/subscription/recovery must not yield before sending that base.
This also prevents a reentrant publication during response delivery from reaching
a reducer before its base and causing the host to remove the subscriber.
See [the design, limitations and runnable demo](../../docs/session-host.md).

### Inline HTML visualizations

`chat_present_html` publishes a completed HTML file for the caller's own conversation; the
standalone OpenAI `visualize` marker is a compatibility adapter into the same snapshot store.
Every provider's prompt names its dedicated `.ai-browser/visualizations/<scope>` directory.
Only direct regular HTML children are accepted; linked components, hard links and files over
1 MB are refused. History stores content hashes, with HTML archived separately in global
storage. The active view carries up to eight recent revisions within a 2 MB total budget,
including remote Chrome/Exchange snapshots. See [the implementation guide](../../docs/chat-visualizations.md)
and [the original research](../../docs/chat-html-visualizations-research.md).

**A file outside the visualization directory asks on its own card** (asked for). The store refuses it with `OutsideDirectoryError`, which carries the resolved path. The tab then turns it into a card reference with `blockedPath`: the card shows "Not shown" with the full path, plus **Show file** and **Don't show** (`syncFileAccess` in `artifactViews.ts`, for HTML, image and artifact cards). A tool call (`presentVisualization`) answers `displayed: false` and tells the agent not to publish again. A marker in a reply gets the same card. Rules:
- **The approval menu's "Files outside the project" decides first** (`ChatTab._allowed`): on **Auto** an outside file is shown at once with no card, and switching it to Auto publishes the cards already asking (`approvalModesChanged`); **Ask** and **Deny** both show the card as before. A file the user refused on its card stays refused under Auto — the card's answer outranks the menu. The category covers every file outside the visualization directory, a project file included.
- **Otherwise only the user decides, in VS Code.** `presentationAccess` is `editor()` in `commands.ts`. Chrome and the website show "Allow it in VS Code." with no buttons.
- **The host accepts a decision only for a path a card of that conversation is asking about** (`ChatTab.decideFileAccess`). A crafted message cannot allow an arbitrary file.
- **The decision is per conversation and per resolved path.** It is kept in `StoredChat.fileAccess` (`allow`/`deny`, at most 200). Allow republishes the card; deny turns it into "you chose not to show …". A denied file is refused again without asking.
- **Allowing a path never lets a link stand in for it.** `readAllowed` reads with `O_NOFOLLOW`, refuses hard links, and requires the real path to be the same before and after the read. Parent links such as `/tmp` → `/private/tmp` are fine.

Verified with typecheck, unit and integration tests, and the card in headless Chrome. **Not run inside VS Code yet.**

The renderer is a packaged `media/visualization.html` in an opaque-origin `allow-scripts`
iframe, containing a second sandboxed `srcdoc` view. **Do not loosen the main chat's nonce
script policy**: every local-scheme frame under it inherits that policy. **The VS Code build is
the one exception to "no `srcdoc` under the main chat"**: the wrapper goes in as a `srcdoc`
(`ai-browser-visualization-srcdoc` meta) and every script and style of the generated HTML is
stamped with the chat's own nonce (`ai-browser-visualization-nonce`), with `frame-src about:`
added to the chat's CSP. It has to: a `data:` frame inherits the policy too (measured in Chrome:
its inline script did not run), and the editor smoke test is built on the `srcdoc` path. The
cost, accepted knowingly: model-written code can read that nonce (`document.currentScript.nonce`).
It runs in an opaque-origin sandbox with `connect-src 'none'` and only a `MessagePort` to the
viewer, so it has no channel to send it anywhere; the nonce is regenerated on every page load.
A further HTML injection into the chat itself would be the second half of any attack. The packaged wrapper
has its own CSP, and its `frame-src about:` allows the inner `srcdoc` while blocking even
same-origin document navigation. `connect-src 'none'` alone does not stop that navigation.
Generated scripts have a narrower inline-only policy, so they cannot import the wrapper's
own-origin resources. Chrome declares the wrapper as a manifest sandbox page; all three
builds must ship both `visualization.html` and `visualization.js`.

**Cmd/Ctrl+C inside a visualization is bridged, not native.** The selection lives two frames down, so the key never reaches the chat's `installChatSelectionCopy`, and the frames carry `clipboard-write 'none'`, so they cannot copy themselves: nothing happened. The runtime takes the key in the capture phase and sends `{ type: 'copy', text }` up; the wrapper forwards it on the port (at most 1 000 000 characters); the chat writes it through the host's `copy` only while the card's frame is `document.activeElement` and at most every 300 ms, since the request comes from model-written code. Not run inside VS Code yet.

Trusted chat delivery uses `ChatHost.onMessage`, not ambient synthetic `window.message`
events: Chrome and Exchange call private subscribers, and VS Code checks its immediate
parent and origin. **VS Code's injected API shadows `window.parent` and `window.top` with
the content window itself.** Comparing `event.source` with `window.parent` therefore drops
every real host snapshot and leaves a partially drawn, empty chat. `trustedWebviewMessage`
checks `window.origin` and verifies that the sender's indexed child frames include the
receiving window. Descendants and synthetic events cannot satisfy that relationship. The
browser probe loads the complete chat bundle under this parent-hiding preload, checks the
first and subsequent host snapshots, and rejects a forged child-frame snapshot.
Artifact traffic has its own instance-bound `MessagePort`; never forward
it into `HostToView` or expose host actions. Assistant rows and frames survive text deltas;
only an explicitly changed content hash replaces the inner execution context. Snapshot
state uses a bounded `window.openai.setWidgetState` compatibility shim. This is not full MCP
Apps or a full OpenAI runtime. The browser smoke check is
`node scripts/test-visualizations-browser.mjs` (isolated temporary Chrome profile and loopback
server; set `CHROME_BIN` for another local Chromium binary).

### Uploading files into a page: `browser_upload_file`

Asked for: an agent picks a file and puts it into a form, asking first or following what the
permissions already allow. `browser_upload_file` (selector, `paths` — one path or up to 20,
`frameId`) in `mcpServer.ts`, `BrowserController.uploadFiles`, the page half
`NativeActions.setFiles`, the rules in the leaf [src/browser/fileUpload.ts](../../src/browser/fileUpload.ts)
(under test). Decisions:

- **`DOM.setFileInputFiles` on the pinned element, never the OS file dialog**: no dialog opens,
  a hidden input (the usual case, behind a styled button) works, and the page gets a trusted
  `change`. The target must be an enabled `input[type=file]`, `multiple` for more than one file;
  anything else is refused with a sentence pointing at `browser_snapshot` / `browser_html`.
  `>>>` shadow selectors and `frameId` work as for the other native actions. Measured in Chrome
  (`nativeActions.browser.test.ts`). **Not measured through VS Code's CDP proxy** — page-session
  commands are said to pass unfiltered; check on a real form after changing this.
- **Paths are the host's to resolve**: `~` expanded, a relative path taken from the chat's
  project, else the first local workspace folder; real path; a regular file only; at most
  100 MB each. "Outside" is `outsideProject` (symlink-safe, the approval menu's own rule).
- **Who decides** (`uploadVerdict`): a chat agent follows the approval menu — "Files in the
  project" for files inside, "Files outside the project" for the rest, the stricter for a mix.
  Deny refuses (whatever the guard says), Ask asks, Auto uploads. An agent outside the chat
  (`uploadPolicy` answers `undefined`: Claude Code or Codex in a terminal) has no menu and is always
  asked. **A file that looks like a secret** (`isSensitiveFile`: `.env*` but not `.env.example`,
  keys, `.npmrc`, credentials, anything under `.ssh`, `.aws`, `.gnupg`…) **is asked about even
  under Auto.** The guard `hoverdeck.security.confirmUploads` (default on, `application`) off
  removes every question; Deny still holds.
- **The question is the extension's own modal** ("Let <agent> upload 2 files to <site>?", each
  path with its size and a mark for a secret or a file outside the project, button **Upload**),
  one at a time (`_uploadQuestion`) — no CLI rule, hook or Auto mode answers it, as with
  cookies. A decline goes to the status bar and tells the model not to ask again unless the user
  says so. **After the answer the tab and its host are read again**, and a change refuses: the
  answer was about that site.
- **With `frameId`, the site asked about is the frame's** (`uploadSite`): its origin, else its
  address, with the page beside it when the two differ ("pay.example (a frame inside shop.example)").
  The file goes to the frame, so naming the top page had the user approve a recipient they never saw.
  The same string is read again before `setFiles`, so the frame navigating elsewhere refuses too; a
  frame no longer listed is refused with the `browser_frames` sentence.
- The chat side is `ChatViewProvider.uploadPolicy(chatId)`, wired in `extension.ts`
  (`browser.uploadPolicy`), so `browserController.ts` imports nothing of the chat but the leaf
  `outsideProject`.
- Not in Chat Settings → MCP's feature groups (it is a browser tool); not in the toolbar's
  Insert. **Not run inside VS Code yet.**

### Downloading files from a page: `browser_download`

Asked for (2026-12-13): "VS Code asks for a folder; give a rule forbidden / ask / allowed and a fixed
folder — or even a temporary one". `browser_download` in `mcpServer.ts` (`longRunning`),
`BrowserController.download` with `_clickDownload` / `_fetchDownload`, the rules in the leaf
[src/browser/fileDownload.ts](../../src/browser/fileDownload.ts) (under test). Decisions:

- **Why there was a dialog**: the integrated browser's view has no `will-download` handler at all
  (the only one in VS Code 1.150's `mainImpl.js` is the web page loader's), so Electron's default
  runs — a save dialog for every download.
- **`Page.setDownloadBehavior`, set for one download and put back.** `allowAndName` into a staging
  folder (`.hoverdeck-download-*`) made inside the destination, so the final move is a link in the
  same file system. `Browser.setDownloadBehavior` is swallowed by the proxy (breaks-silently #624);
  the `Page.` one is forwarded to Electron's debugger. **The behaviour belongs to the browser
  profile**, so it is reset to `default` in a `finally` (#625), and one download runs at a time
  (`_downloadBusy`). A download the user starts in another tab during those seconds lands in staging
  too; staging is removed only when empty, so it is never lost.
- **Two ways in.** `selector`: a native click (`pointerAction`, `>>>` and `frameId` as for every
  action), then the first `Page.downloadWillBegin` of the tab's session, then `downloadProgress`
  `completed`. A download that only shows up as a file (a `target=_blank` link downloads from a new
  tab whose events go to that tab's target) is adopted from the staging folder, its name unknown —
  the result says so. A click that commits a document (`Page.frameNavigated` of the main frame —
  a download never commits one) fails after 1.5 s instead of 15. `url`: fetched by the extension host
  with the cookies the tab holds for it (`Network.getCookies`), the page's user agent and the page as
  referrer, streamed, at most 2 GB. **It goes through `_confirmSite` first**, as `browser_navigate`
  does: an address the agent writes is the same exfiltration route either way.
- **Disk completion is a fallback only for a download with no progress event at all**: a stalled
  transfer looks finished on disk, so once an event has come only `completed` counts; the fallback
  needs no `.crdownload` and the same size over four polls (2 s).
- **The rule** is `hoverdeck.downloads.agentDownloads` (`deny` / `ask` / `allow`, default `ask`), the
  **folder** `hoverdeck.downloads.folder` (absolute or `~`, created if missing; empty = a temporary
  folder, `projectTempDirectory(project, 'downloads')` under `~/.ai-browser`, listed in Chat Settings →
  Temporary files and swept by nothing automatically — an agent may read it later). Both are
  `application`-scoped and read with `inspect().globalValue`: a cloned repository must choose neither
  where a page's files land nor whether agents may download. Deny refuses (status bar `refuse`), Ask
  is our own modal naming the site, the address or the clicked selector, and the folder, with
  **Download** and **Allow in This Conversation** (`_downloadApprovals` by `callerKey`, in memory).
- **The agent never names a path**: `filename` is reduced to one segment (`safeFileName`:
  separators and control/bidi characters out, no leading dot, Windows device names prefixed, 180
  characters with the extension kept), a name without an extension takes the download's, and
  `placeDownload` never replaces a file (`link` then `copyFile(COPYFILE_EXCL)`, `name (n).ext`).
  The file is never opened.
- Not in Chat Settings → MCP's groups (a browser tool, like uploads); in `browserServerTools`.
- **Measured** in headless Chrome 153 with the compiled `_clickDownload` / `_fetchDownload`: a link,
  a slow 1 MB download (1.5 s), a `target=_blank` link, a timeout (partial file removed), a click that
  navigates (refused in 1.8 s), `url` with the tab's cookie and a 403. **A `blob:` download built by a
  script** left a `.crdownload` that never finished in headless Chrome, with no event in either
  domain — the timeout message says a held download never finishes. **Not run inside VS Code yet**:
  check on a real download (and a blob one) that Electron honours `Page.setDownloadBehavior` with no
  dialog.

### Native page actions inspired by Stagehand

`src/browser/nativeActions.ts` independently implements the useful deterministic parts of
Stagehand's locator/input approach, without adding a production dependency, Chrome extension,
LLM client, or second agent. `TabSession` owns one `NativeActions`; `BrowserController` still
resolves the caller's allowed tab through `_withSession`. MCP exposes:

- `browser_click`: unique selector, native mouse events, optional `button`, `clickCount: 2`,
  `smooth` and `humanize`. Unlike the previous `el.click()`, covered/disabled/ambiguous targets fail.
- `browser_hover`: native pointer movement for hover menus; optional `smooth` and `humanize`.
- `browser_focus`: move keyboard focus to a unique focusable element without typing, for menus and
  tooltips that open on focus (`:focus-within`, `focusin`). `visible` (default true) then sends a
  bare Shift `rawKeyDown`/`keyUp` — no text, no default action — **to the element just focused**: a
  key press on the focused element makes Chromium match `:focus-visible`, as after Tab, where a
  script focus after mouse input does not on a non-field (measured, both ways). The press comes
  after the focus, so a refused focus sends no key to whatever had focus before. The result reports
  `focusVisible`. A non-focusable element is refused with the "could not receive focus" sentence.
  No `refuseProtectedField`: nothing is typed.
- **An action scrolls its target only when the target is not wholly on screen** (`prepareSource`,
  `reachableFunction`): inside its document's viewport and what `elementFromPoint` finds at its
  centre means no scroll; anything else — partly off screen, clipped by a scrolling panel, covered —
  is centred as before. It used to `scrollIntoView({block:'center'})` on every call, so clicking an
  item of a menu opened with `browser_hover` moved the page, the trigger left the pointer and the
  menu closed under the click (breaks-silently #609). **Inside a frame that test sees only the
  frame's own viewport**, so a button 1700 px down a 2000 px tall frame read as on screen while the
  page showed none of it, and the click failed with "outside its parent viewport" (#610). So
  `owners()` records, after every owner is prepared (an inner owner's scroll can move an outer one),
  whether each frame owner is wholly on screen and uncovered at its centre and four inset corners
  (`ownerShownSource`); a pointer action or drag in a frame forces the old centring scroll unless
  every owner is. The keyboard paths and `browser_focus` force it for any `frameId`, as before.
  The tool descriptions say exactly this rule; keep them in step.
- `browser_press`: focus a unique selector and send a key or shortcut (`Enter`, `Shift+Tab`,
  `Control+a`, `Meta+a`). Platform editing shortcuts include explicit CDP editing commands:
  on macOS, sending the modifier and key alone did not perform Select All in headless Chrome.
- `browser_type`: insert text at the caret/selection using `Input.insertText`; does not replace
  the whole value. Optional `humanize` sends native per-grapheme key events with varied pauses
  (up to 400 graphemes per call). Results never echo editable values. Chromium accepts at most
  four UTF-16 units in a keyboard event's text buffer, so longer graphemes such as joined emoji
  are inserted atomically with `Input.insertText` between their key-down/up events. No character
  is split into surrogate halves. Before each character, verify the same element still has focus;
  never refocus automatically after a page handler moved it somewhere else.
- `browser_drag`: native left-button drag between two selectors in the same frame, with smooth
  movement by default. Both endpoints must fit in its viewport. It does not synthesize HTML5
  DataTransfer payloads or auto-scroll while dragging; callers must check the resulting state.

The snapshot and action resolver support explicit `host >>> inner-selector` chains through
open and closed author shadow roots. `browser_fill` uses the same pinned-element resolver.
For each shadow boundary, `DOM.describeNode` supplies its backend root id and `DOM.resolveNode`
exposes that root in the selected frame's execution context; no attachShadow monkey-patch or
persistent page registry is needed. Browser-owned user-agent shadow roots are excluded.
Snapshot discovery describes only the selected document and does not recurse into iframe
documents; its internal DOM data is never returned directly. Resolved root objects are released
after metadata extraction. Ordinary CSS remains ordinary CSS;
`>>>` inside a quoted attribute or CSS function is not a shadow boundary. Snapshot traversal
is bounded at 150 entries, 200 roots and 20000 visited elements, with a `truncated` flag.
Editable content and field values are never used as snapshot labels, except button captions.

Pointer coordinates are computed in each frame's viewport and projected through the content
quad from `DOM.getBoxModel`, using an invertible projective transform. This handles scale,
rotation, skew, CSS zoom and perspective in nested and site-isolated frames. CDP quads already
include same-renderer ancestors, so apply a session's transform only when crossing into another
renderer; adding every frame offset again is wrong. Map back into each parent's local viewport
for hit-testing. Singular/edge-on transforms fail before mouse input.

An OOPIF's DOM geometry can update before the compositor routes input using its new transform.
Before pressing, verify a trusted native pointer move actually reached the pinned target with
a transient pointermove probe, retrying only movement (up to five attempts). Remove the probe
and release its object on every exit; never replay a press. An explicit sandbox without
allow-scripts cannot run that callback, so sample stable geometry from the host after a short
settling interval instead. This keeps native links usable in script-disabled frames without
waiting on sandboxed page timers. Same-renderer actions need no compositor probe.

Native actions serialize per tab session and use the existing scroll/screenshot gate. Each
operation has a 15-second budget (humanized typing scales up to 55 seconds), and each
CDP/readiness wait a 2.5-second bound. Remote element
objects are pinned for an action and released afterwards, so a rerender cannot silently
redirect input to a replacement node. Cancellation/errors release held keys or mouse buttons.
An issued mutation is never retried automatically; inspect the page before retrying after a
timeout. `smooth` interpolates pointer events over a bounded route; `humanize` uses a curved
route, varied movement timing and brief click/drag pauses. Humanized typing pauses longer at
word/punctuation boundaries. Both are optional, and neither adds deliberate typing mistakes,
moves the OS cursor, installs a visible cursor overlay, or guarantees human indistinguishability.

`nativeActions.test.ts` checks protocol sequences, cancellation, selector parsing and queueing.
The opt-in `nativeActions.browser.test.ts` launches a disposable headless Chrome with CDP pipes
and tests trusted events, transformed nested/site-isolated frames, open/closed shadow DOM,
Unicode editing, script-disabled frames and dragging:

```sh
AI_BROWSER_TEST_CHROME='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node --test src/browser/nativeActions.browser.test.ts
```

The browser test uses a temporary profile; its cross-origin fixture listens only on loopback.
It does not touch the user's Chrome profile or expose a network debugging port.

### Brokers: saved Postgres and SSH connections shared with a chat

The composer's **Brokers** tab (Alt+R) and Chat Settings → **Brokers**. Code: `src/brokers/` (store, connections,
`brokerSetup.ts` — a leaf under test), `src/mcp/brokerTools.ts`, `renderBrokers` / `showBrokerForm` in `chat.ts`.

- **The tab is a composer list, the settings page is settings cards** (asked for: "a proper design"). The tab uses
  `cl-row`, `cl-icon`, `cl-chip`, `cl-action` like GitHub and MCP: a segmented Postgres/SSH switch with counts, a gear
  for the settings, rows with Share / Stop sharing, a green edge and "Shared until …" on a shared row, and Recent
  activity as a compact log (last 20). The settings rows carry icon-only Check and Remove (`brokerIconButton`, tooltip
  through `hoverTip`); the check result is a line under the row's text, so the name keeps its width.
- **The snapshot carries `endpoint`** (`BrokerView`: `user@host:port/db`), shown in both places so two connections of
  one name can be told apart. Never a password, key or command. `broker_list` still returns the bare summary.
- **Check answers per connection** (`checked: { id, ok }` on the `brokers` message), so two checks running at once each
  land on their own row; it used to be one global "Connection verified." line.
- **`setupBroker` returns the reason it refuses** (a string) and the host passes it to the form: "Check the
  connection fields" said nothing about which. A fingerprint's trailing `=` padding is dropped (`normalizeFingerprint`).
  A refused save says so inside its form and asks for the password or key again — they are cleared when sent.
- **The Postgres field is "User"**, not "read-only role" (asked for: the user may have write rights), with a note
  under it: the agent can do no more than that user may.
- **"Allow changes" per Postgres connection, off by default** (asked for). Off: `BEGIN READ ONLY`, never committed.
  On (`writes: true` on the connection and in `broker_list`): `BEGIN READ WRITE`, then the cursor's portal is closed
  and `COMMIT` sent — **without the COMMIT every change is rolled back when `client.end()` runs**, and a COMMIT cannot
  go while the cursor's portal is open. A statement that fails is never committed. The tab and the settings mark such
  a connection "Writes" / "Read and write SQL" in orange; `broker_postgres_query` is hinted `act`, not read-only.
  Measured against Postgres 18 (Postgres.app,
  TLS with a private CA): read-only refused an INSERT; with writes an INSERT … RETURNING, an UPDATE of no rows and a
  CREATE TABLE were committed and visible to `psql` afterwards; a duplicate key failed and committed nothing.
- **A saved connection can be edited** (asked for: "freely edit the connection data"): a pencil (`edit:<id>`) between
  Check and Remove on each settings row. `editBroker` posts `details` and the form opens only when the host answers
  (`BrokerDetails`, `brokerEditWanted` — a reply for an earlier press is dropped); `showBrokerForm(kind, chatId, edit)`
  is the add form filled, titled "Edit … connection", saving with `update`. **The secrets never go back to the view**:
  `details` says only `hasCa` / `hasPassphrase`, and an empty password, key or certificate keeps the saved one
  (`setupBroker(form, existing)`, under test). With a saved certificate a checkbox removes it (`removeCa`). A new key
  brings its own passphrase (empty is none); the kept key keeps its passphrase unless one is typed. The type cannot
  change. `details` carries the SSH command, which the snapshot never does: the view asks for it, editor-only
  (`brokers` is `editor` in `commands.ts`, and `_brokers` refuses inside a Chrome or website command's scope).
  `BrokerStore.update` builds the new connection inside the write chain from the stored one and **stops every chat's
  share of it** (the agent was given the connection as it was; an edit can point it elsewhere or allow writes) — the
  feedback says so when one was stopped. **Another window's shares are not in this store**, so each share keeps
  the `revision` (a digest) of the connection it was given for: `run`, `list`, `snapshot` and `grant` drop one whose
  connection has changed or gone (breaks-silently #628, `brokerStore.test.ts`). The row's Check result is cleared after
  a saved edit, and a Check carries a `requestId`, so an answer asked for before the edit is dropped. A refused save
  names every secret the form cleared, the passphrase included.
- **"Use SSL/TLS" per Postgres connection, on by default** (asked for: a box to connect without SSL, ticked unless
  cleared). On: `ssl: { rejectUnauthorized: true, ca }` as before. Off (`noTls: true` on the connection, only ever set
  when the box was cleared, so every older connection keeps TLS): `ssl: false`, the certificate field hidden and not
  sent, a saved certificate kept for when TLS comes back. The form warns in red that the password and rows travel
  unencrypted; both lists mark such a connection "No SSL". `broker_list` carries `noTls: true` too (asked for), and its
  description says what it means. Measured against Postgres 18 (Postgres.app, SSL off): off connected with
  `pg_stat_ssl.ssl = false`; on was refused with pg's "The server does not support SSL connections", which Check now
  turns into "turn off Use SSL/TLS" instead of the generic failure.
- **A bare `<input type=file>` is never shown**: it is the label's control, visually hidden, behind a "Choose file…"
  button and the chosen name (`.broker-file`). Inputs get `form-input broker-input`; `.feature-settings-content` styles
  their size only, not their colours.
- **`.feature-settings button.ghost:not(.round)` borders every ghost button in settings**; the icon buttons override it
  with the same selector plus `.broker-icon-button`.
- **Any chat agent can be given a connection** (asked for: Claude Code, Codex and the rest, not only OpenRouter). The
  three `broker_*` tools are on this window's HTTP MCP server, beside the browser tools (`_tools` in `mcpServer.ts`),
  and every chat agent already reaches that server with its conversation's `X-AI-Browser-Chat` capability
  (`chatCapability.ts`). `visibleTo` lists them only to a caller whose capability names a chat open in some surface
  (`tabOf`), so a `claude` started in a terminal from `.mcp.json`, or another window's agent, sees none; every call
  still needs that chat's own grant (`BrokerStore.run`). They are the "Other tools" approval category for every agent;
  Claude Code is started with `ask` rules for the two that act (`brokerActionTools`), or a user's `allow` for the
  whole server would run them past it.
  Until 1.2.5 they were dispatched in process for OpenRouter alone (`McpServer.dispatchBroker`, removed) and sharing
  was refused on any other agent; OpenRouter now goes over HTTP like every other tool. **Sharing needs the MCP server
  running** (`grant` refuses with `hoverdeck.mcp.enabled` named while `_browserServer()` is empty). A share stays with
  its chat whatever the agent: picking another agent in a tab no longer revokes it (`_revokeBrokersOffOpenRouter` went).
  Every agent of a tab with a share is told, with each message, to call the tool whose name **ends in** `broker_list`
  (`_pinnedMcpContext`; #144 — each CLI prefixes MCP tool names its own way). **The capability is not a boundary
  against the user's own processes**: it sits in a running Claude Code's `0600` `--mcp-config` file beside the token,
  so a process of the same user that reads both can call a shared connection during its hour, as it could the
  `chat_*` tools — the share is still per chat, explicit and bounded. Checked: the compiled tools listed to a chat's
  Claude / Codex caller and to no other, an unshared call refused, `scripts/test-openrouter.mjs` (the broker call over
  HTTP with the capability), the headless smoke sharing from a Claude Code chat. **Not run against the real Claude
  Code and Codex CLIs yet.**
- **Read-only refuses a user that a read-only transaction cannot hold** (`privilegedRoleQuery`,
  `BrokerRefusal`): a superuser, or a member of `pg_execute_server_program`, `pg_read_server_files`,
  `pg_write_server_files` or `pg_signal_backend`. Measured on Postgres 18: inside `BEGIN READ ONLY`,
  `COPY (SELECT 1) TO PROGRAM 'touch …'` created its file and `pg_read_file('/etc/hosts')` returned it.
  Checked on every query (and Check), since roles change on the server. With "Allow changes" on, the user's
  own rights decide, and the form's warning says a superuser can then run programs on the server. A
  `BrokerRefusal`'s words reach the agent and the Check row; any other driver error stays generic.
- **With writes, a statement cut off at the row limit is read to the end before `COMMIT`** (rows past the
  limit unkept): a `SELECT add_note(i) FROM generate_series(1, 1000)` returned 100 rows and committed 101
  inserts before; now all 1000, measured.
- **The store's change listener leaves any Chrome or website command's scope** (`_chromeCommand.exit`):
  a broker call in a turn started from Chrome ("Send now" on a queued card) announced the change inside that
  `AsyncLocalStorage` scope, and `_postMessage` then answered the remote command with every connection's
  endpoint. `brokerShares.test.ts` lifts `_brokers` and fails without the `exit`.
- **The lists are rebuilt whole, so two guards keep them usable**: a rebuild while a pointer is down in
  either list waits for the release (`brokerPressed`, #365 — every broker call by the agent posts a
  snapshot), and the focused control is focused again after a rebuild through its `data-broker-focus` key
  (Share, Stop sharing, Check, Remove, Add, the gear, the segments). Check is `aria-disabled` while it runs,
  not `disabled`, or it could not take the focus back.
- **The fingerprint `pattern` escapes its `/`**: an `<input pattern>` is compiled with the `v` flag, where an
  unescaped `/` in a class is a syntax error and Chrome drops the whole pattern without a word.

Checked in headless Chrome against the built `chat.js` (`node scripts/test-visualizations-browser.mjs --brokers`),
including the focus, the chip's accessible name and the pattern; each new check was seen to fail against
the old behaviour. **Not run inside VS Code yet.**

### Chat Settings' tabs are reordered by drag

Asked for: the tabs down the left of Chat Settings can be dragged into the order wanted.
`wireSettingsTabOrder` in `chat.ts` (called from `openFeatureSettings`), the rules in the leaf
[preview-src/settingsTabOrder.ts](../../preview-src/settingsTabOrder.ts) (under test).

- **Per device, in the webview**: `localStorage` `hoverdeck.chat.settingsTabOrder`, a list of tab
  keys (`ai`, `video`, `temporary`, `appearance`, `openrouter`, `remote`, `security`, `logins`,
  `brokers`, `favorites`, `sound`, `mcp`, `server`). Nothing goes to the host, so Chrome and the
  website keep their own order. A tab's key is its name in this list, not its id: keep the list
  in `openFeatureSettings` in step when a tab is added.
- **Tabs come and go, so an order is merged, never applied as it stands** (`mergeOrder`): a tab
  gated off on one surface keeps its place in the stored order for a surface that shows it
  (`savedOrder`), and a tab a new release adds goes after the tab that precedes it by default
  (`shownOrder`), not to the end.
- **Native drag inside the list**, a line in the 2 px gap marking where it lands
  (`drop-before` / `drop-after` on `::after` — `::before` is the selected tab's accent bar). The
  drag carries a type of its own (`application/x-hoverdeck-settings-tab`), not `text/plain`, which
  the message box would take if the drop missed. **Alt+↑ / Alt+↓** on a focused tab moves it, as on
  a queued card. Plain ↑ / ↓ / Home / End read the order from the DOM on every key, and skip a
  hidden tab (the old fixed list included Temporary files even where it was hidden).
- `featureSettings.test.ts` lifts `openFeatureSettings` into a fake DOM and stubs
  `wireSettingsTabOrder` and `settingsTabsShown`; the drag itself is checked in headless Chrome
  (`settingsTabOrderSmoke.ts`, run by `node scripts/test-visualizations-browser.mjs --brokers`).
  **Not run inside VS Code yet.**

### Other special cases

- **Surface coordination after review:** all providers share one `GitAccess`; busy-folder
  checks enumerate every provider, so moving a running agent cannot bypass worktree locks.
  Project command discovery takes the requesting cwd/settings explicitly and caches lists and
  throttles by agent plus cwd; Codex skill items use the session's own project list. Transfers
  use replacement `setTabDraft`, prune departed background drafts and restart queue draining
  in the recipient (including the debounce between turns).
- **Hidden editors reserve ownership before deserialization.** `ChatPanelCatalog` persists
  panel identities and draft snapshots (its stored `highWater` is no longer used to number
  panels). The sidebar
  eagerly creates pending providers from it, without starting sessions or rendering webviews;
  serializers bind to those existing providers instead of reopening their conversations.
  A pending owner can supply its draft for Move here before it becomes visible. Show existing
  materializes its editor with public APIs in the old tab's group and closes the unrevived
  placeholder. Normal panel close removes its catalog entry; extension shutdown preserves it.
  Drafts are mirrored to the host as typed and flushed at shutdown, in addition to webview state.

- **A terminal tab is dragged between chat surfaces like a conversation** (`chatTerminalDragType`
  in `preview-src/tabDrag.ts`, `{ source, id, token }` as a conversation's, `acceptTerminalDrop`
  moving it with `_moveTerminalInto` once the token is the source surface's), and its drag start
  is said (`beginTerminalDrag`, nothing kept): the desktop app freezes its pages on it, as on
  `beginTabDrag`. **Every tab or terminal drag's end is said too** (`endTabDrag` with `dropped`,
  read from `dropEffect` in a capture `dragend` on the document; nothing kept here): the desktop
  app gets no drop from this frame on its own page (Chromium delivers a drag only to frames of
  the process it began in), so an untaken end is how it learns the drag was let go of over its
  left panel or workbench.
- **Two hooks the desktop app's windows need** (`desktop/src/main/chat/host.ts`): `_keepWhenEmpty`
  keeps `closesEmptyPanel` from disposing a panel provider whose last tab moved out (a desktop window
  stays open with its chat), and `_restorePendingPanels` skips a saved panel whose identity is
  already live, or a main surface made again while the others stayed would restore their tabs a
  second time. Neither changes anything in VS Code, where the first is never set and the second
  cannot meet a live identity at startup.
- **Panel persistence and single ownership:** `aiBrowser.chat.window` has an explicit activation
  event and a `WebviewPanelSerializer`. The webview persists a stable panel UUID/number with
  every draft write; host tab snapshots use `openTabsKey + '.panel.' + UUID`, never the sidebar
  key. Restored panels keep their `AI Browser #N` name; VS Code restores their editor placement.
  Fresh chat ids, names, folders, order and selection come back from the snapshot, started
  conversations from history, and drafts from webview state. Requests interrupted by shutdown
  resume only on the next user message. The sidebar restores first; each subsequent restore
  skips conversations already owned by another provider (and repeated ids in its own snapshot).
  History opened in the main sidebar offers **Move here** or **Show in AI Browser #N** for a
  conversation already open elsewhere. Moving here first requests the source webview's draft,
  then rechecks ownership before moving the existing tab. Other history requests focus the
  existing owner rather than creating a second session. Explicitly closing the last source
  panel after a successful transfer leaves the moved session in its destination; the sidebar
  instead keeps a fresh tab. Panel disposal lets VS Code close an empty auxiliary window.

- **Chat surfaces are identified inside one extension host, not across full VS Code windows.**
  `ChatViewProvider._surfaces` lists live sidebar/panel views. Panels receive a stable creation
  number and a title such as `AI Browser #2`, also used for the actual editor/window title.
  **#1 is always the side bar, and a new panel takes the lowest free number from #2** (asked
  for: no counting upwards). `_freeSurfaceNumber` → `ChatPanelCatalog.freeNumber` treats a
  number as taken while a live panel or a saved one (kept for restore at shutdown) holds it, so
  a closed panel's number goes back into use; a restored panel keeps the number it had.
  State exposes those names, tab counts and folders for the tab context menu's move destinations.
  All surfaces in the host share agent and toolbar services, permitting a live `ChatTab` to move
  into an existing surface without disposing its backend. The target selects the moved tab and
  sends that state before restoring its draft; posting a draft first loses it in a ready view
  still showing another chat. The tab limit and duplicate-chat checks run before any mutation.
  Cross-webview drags carry only surface/tab ids and an opaque token; the source retains the
  draft and original chat id for up to two minutes. Accepted drops consume that pending drag.
  Independent full VS Code windows run other extension hosts and are not enumerated here.

- **Dragging chat tabs uses native drag events, without publishing a file or command URI.**
  Dropping over a tab reorders the existing `ChatTab` objects and persists that order.
  Releasing outside the chat never creates an editor or window. The main sidebar tab context
  menu offers Move to a new window and Move to a new tab before existing chat destinations.
  The editor opens in the active editor group; the extension does not select a group from
  the OS drag destination. Drafts and attached/live-page chips move with the tab. `moveTo`
  changes its host without closing its agent session. Providers sharing a moved session
  share reference-counted agent/toolbar services: closing the old surface must not dispose
  another surface's backend. The sidebar owns all panels' extension lifetime, not their
  immediately preceding surface. Pending launches, Git mutations and microphone recordings
  must settle before moving. Closing a moved tab still stops only that tab's work.

- **Popup placement must account for top-of-chat anchors.** `openAbove` flips below
  when there is insufficient room above and more below, and constrains tall menus
  to the available space. Always clear its previous inline height limit before measuring.
  Otherwise the New Chat menu above the tab strip is clipped by `#app`, leaving only a shadow.

- **The title-bar New Chat command offers Here in chat, In a new tab and In a new window.**
  The plus in the chat tab strip creates a local chat immediately beside the active tab.

- **Independent chat tabs are webview editors; chat-only windows use the same editors moved with `workbench.action.moveEditorToNewWindow`.**
  Check command availability before creating a panel. Each gets its own `ChatViewProvider`,
  fresh conversation and inherited working folder/repository context; it shares saved history
  but must not restore or overwrite the sidebar's `openTabsKey`. Attachment document schemes
  are unique per provider, and attachment actions focus their own panel. The panel retains its
  context while hidden; closing it disposes its provider, agents and any child chat windows.
  Detached providers do not control the sidebar's keep-awake context key. Video recording is
  unavailable there because the extension's recording destination/encoder belongs to the sidebar.
  These panels contain our chat UI, never the legacy browser iframe.

- **The liquid loader is generated, and it is an SVG inside the CSS.** `media/liquid-loader.css`
  is written by `node ./scripts/build-liquid-loader.mjs` — edit the script, never the file. The
  shape (a 40 s loop: circle at 0 s, a fluid six-rayed form, a rounded hexagon for core and shell
  at 16.8 s, held at neither, then the core shrinking into a 2 px dot — a non-scaling round-capped
  stroke, so twice the shell's line at every size — held 4 s, and growing back into the circle, which holds still for about 5 s around 0 s and has a smiley face drawn on it — the left eye pops in, then the right, then the smile is drawn left to right (`stroke-dashoffset` over `pathLength="1"`); it blinks once, then turns round the centre the way the shell turns, faster and faster, and fades out while it turns (an `animateTransform` on the face's group, put back to 0 while it is hidden). A keyframe segment that crosses the loop's end is split there with its interpolated value, or the dash would jump at 40 s; the core-only image and the reduced-motion frame have no face) cannot be drawn with `border-radius`, so it is a SMIL-animated SVG
  set as a `data:` background through `--liquid-loader-image` (core and shell) and
  `--liquid-core-image` (core alone, for the small status dots in `chat.css`). A `data:` URL keeps
  every surface on its plain `<span class="liquid-loader">` — the chat, the Chrome side panel and
  the Exchange website copy only the CSS — and is allowed by each CSP (`img-src data:`). SMIL
  rather than CSS `d:` animation because Safari, on the website, animates no CSS `d`. Reduced
  motion swaps both variables to the first frame, a still circle.
- **In a remote window this extension runs on the local machine, and the MCP features are
  refused there.** `extensionKind` is `["ui", "workspace"]`, inherited from upstream
  simple-browser, so a Remote-SSH, WSL or Dev Container window runs it in the local extension
  host — where the built-in browser is. Claude Code and Codex declare no `extensionKind` and run
  next to the workspace, on the remote, so the MCP server's `127.0.0.1` is unreachable for them.
  `hostIsRemote` / `workspaceIsRemoteFromHost` in [src/setup/proposedApi.ts](../../src/setup/proposedApi.ts) decide
  from `extension.extensionKind`, recorded at activation; Connect refuses with an explanation and
  Check Connection says why. Moving the extension to the remote (`workspace` first) would put the
  server beside the assistants, but whether the `browser` proposal and CDP work from a remote
  extension host is unmeasured — decide that on a real remote before changing the order.

- **A commit id is 40 or 64 hex digits** (`isCommitId` in `githubStatus.ts`). SHA-256 repositories
  (`git init --object-format=sha256`, GitHub public preview since 2026-12-03, VS Code 1.150) have
  64-digit ids. A `{40}` check rejected them in silence: the merged-PR check and the Actions runs
  under a pull request did nothing there. Every other Git path here passes ids through `rev-parse`
  and never parses their length; keep it that way. Checked against a real SHA-256 repository (git 2.54).

The running log of quirks. **Append to this section whenever something turns out to be
non-obvious** — see [Conventions](../../CLAUDE.md#conventions). One entry per item: what it is, and why it is
that way, so nobody "cleans it up" and breaks it.

Several such decisions already have a natural home elsewhere in these rule files and are not repeated
here: the mandatory `iife` format and `.ttf → dataurl` loader are under
[esbuild](build.md#esbuild), the CSP consequences under [Panel CSP](panel-csp.md#panel-csp--the-main-constraint-when-extending),
the `preLaunchTask` choice under [Debugging (F5)](build.md#debugging-f5), and the tsconfig `types`/`include`
interaction under [TypeScript configuration](build.md#typescript-configuration).

- **`extension.ts` declares its own minimal `URL` class.** [src/extension.ts](../../src/extension.ts)
  has a local `declare class URL { … hostname: string }` instead of using a global. The base
  config's `lib` is `ES2022` only, with no `DOM`, so there is no ambient DOM `URL`. It is only
  used for `.hostname`, hence the two-member declaration. Removing it will not obviously fail
  in an editor that happens to resolve `URL` from `@types/node`, but it is load-bearing for the
  configured `lib`.

- **The IPv6 comment in `canOpenExternalUri` does not match the code.** The comment says "We
  have to replace the IPv6 hosts with IPv4 because URL can't handle IPv6", but nothing is
  replaced. What actually happens: `enabledHosts` contains the *bracketed* IPv6 forms
  (`[::1]`, `[::]`, …) because that is what `URL.hostname` returns for an IPv6 authority. The
  comment is stale; the bracket forms in the set are the real mechanism. Do not "simplify" them
  to bare `::1`.

- **`restore()` falls back to an empty URL.** `AIBrowserManager.restore()` does
  `state?.url ?? ''`, so a panel restored without serialized state navigates the iframe to an
  empty string. It is not a crash, but it looks like a blank browser rather than an error.

- **Text-grepping for a dependency name gives false negatives.**
  `@vscode/codicons` is referenced as `path.join(rootDir, 'node_modules', '@vscode', 'codicons', …)`
  in [esbuild.webview.mts](../../esbuild.webview.mts), so a `grep '@vscode/codicons'` finds nothing
  and the package looks unused. To audit dependencies, temporarily move the package out of
  `node_modules` and run `npm run compile && npm run typecheck` instead of trusting grep.

- **Node executes the build script directly.** `npm run build-webview` is plain
  `node ./esbuild.webview.mts` — Node 24 strips the types natively, so there is no transpile
  step and no build tooling for the build tooling. The consequence is that only erasable
  TypeScript syntax is allowed in that file: no `enum`, no `namespace`, and type-only imports
  must be written as `import type`.

- **`shouldUseIntegratedBrowser` defaults to the built-in browser.** All three entry points call
  `shouldUseIntegratedBrowser`, which originally returned `true` whenever the command
  `workbench.action.browser.open` existed. That command exists in every recent VS Code, so our
  own panel never opened at all and every change to it was invisible. It is now gated on
  `aiBrowser.useIntegratedBrowser`, which now defaults to **`true`** — the built-in browser is
  where features get built (see [the main approach](../../CLAUDE.md#how-we-build-features--the-main-approach)),
  and it is what the element picker attaches to. Setting it to `false` brings the panel back.
  It also requires `isBrowserApiGranted()`. The open command can exist on a host that
  never ships the `browser` proposal (Cursor logs `proposal DOES NOT EXIST` and still activates).
  Delegating in that case opens a tab the extension cannot attach to.

- **`registerExternalUriOpener` aborts `activate` if the proposal is not granted.** Unlike
  `browser`, which is dropped with a log line, calling `registerExternalUriOpener` without
  `--enable-proposed-api` throws `CANNOT use API proposal: externalUriOpener` and the whole
  extension fails to load. The call is wrapped in try/catch so the panel and commands still
  register. The opener is then simply absent.

- **`preview-src/browserSearch.ts` is copied from microsoft/vscode** (MIT), from
  `src/vs/workbench/contrib/browserView/common/browserSearch.ts` at `1.134.0-1325-gaa7291eba7d`.
  It classifies address bar input as `url`/`query`/`unknown`/`empty` and builds search URLs.
  Three deliberate deviations from upstream, all recorded in the file header: `localize()` calls
  inlined as plain strings (no `vscode.l10n` inside the webview), `enum BrowserSearchEngineId`
  turned into a const object plus type alias, and an added exported `hasKnownScheme`.
  `preview-src/browserSearch.test.ts` is the upstream suite and, per upstream's own instruction
  in the header, *is the specification* — do not "fix" the parser to match Chromium more
  closely without updating it.

- **The copied enum had to go, because Node runs the tests.** `npm test` runs
  `node --test` over every `*.test.ts`, relying on Node 24's native type stripping — the same
  mechanism as `esbuild.webview.mts`. It only accepts erasable TypeScript, so an `enum` fails at
  runtime with `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`. Anything reachable from a `*.test.ts` is
  under the same restriction as the build script: no `enum`, no `namespace`, `import type` for
  type-only imports.

- **The test spells out `./browserSearch.ts` in its import.** Node's type stripping resolves
  neither a `.js` specifier nor an extensionless one to a `.ts` file. Hence
  `allowImportingTsExtensions` in `preview-src/tsconfig.json`: without it `tsc --noEmit` rejects
  the exact import Node requires. Same reason the test uses
  `import * as assert from 'node:assert'` — a default import would need `esModuleInterop`,
  which the base config does not enable.

- **A scheme-less address gets `http` for localhost and `https` for everything else.**
  `addDefaultScheme` in `preview-src/index.ts` mirrors browser behaviour: a dev server on
  `localhost:3000` does not speak https, and localhost is what this extension mostly opens.
  Related trap — deciding "does this already have a scheme?" with a `^[a-z][a-z0-9+.-]*:`
  regex is wrong, because it also matches the host in `localhost:3000`. Use `hasKnownScheme`,
  which checks the prefix against the schemes the parser actually recognizes.
