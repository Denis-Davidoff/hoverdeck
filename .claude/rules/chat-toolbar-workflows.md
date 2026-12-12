---
paths:
  - "src/chat/toolbar*.ts"
  - "src/chat/shellStep.ts"
  - "src/chat/workflow*.ts"
  - "src/chat/skillCatalog.ts"
  - "preview-src/markdownEdit.ts"
---

# HoverDeck reference: The toolbar of skills and workflows

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The toolbar of skills

Asked for: skills of the chat's own, as buttons above the message box (`.skill-bar`). A toolbar
skill is a **name** (one word, lower case, no spaces, as the CLIs' skills are — asked for; the
editor lowers capitals as they are typed, and a stored name with capitals is read back lowered,
not refused), a **prompt** that may name the
agents' skills (the editor's prompt has the same `/` / `$` palette as the box) and take
parameters as `{{name}}`, **where it is offered** (every agent, Claude Code or Codex), **what
becomes of the result** — in the chat, to the clipboard, silently, or in a notification — and
**whether its end is told**, an **icon** from the codicon set, an optional **colour**, **label** and **tooltip**,
and **parameters** — name, type (text, number or a choice of values), maximum length, preset;
each is required. Kept in `globalState` (`aiBrowser.chat.toolbar`), so every project has the same
toolbar; at most 30, prompts up to 20 000 characters.

- **The tab is labelled Workflows** (renamed from Skills, 2026-11-17; the id stays `skills`, so
  saved order and visibility survive). Its key is **Alt+K** — Alt+W closes a tab — with Alt+S
  kept as an alias; `composerTabLabel(text, key)` underlines that letter and the tooltip reads it.
- **A workflow is a toolbar skill whose steps can be shell commands** (asked for, 2026-11-17;
  all four phases: shell steps, routes, decisions, a read-only graph). "Workflow" names our feature; "skill" stays the CLIs' own.
  - **Storage**: `ToolbarSkill.workflow` — one `{ shell?: true, name?: string }` per step, index 0
    the first prompt, `i + 1` `followUps[i]` — under its own key `hoverdeck.chat.toolbarWorkflow`
    (#424's rule). Validated by `validWorkflow` in `toolbarText.ts`: a shell workflow cannot put its
    result in the chat (it runs in the background), a step after a shell step has no check (its exit
    code decides: non-zero stops the run, failed), step names are `[a-z0-9_]`, unique, never `prev`.
  - **Every step is a new session** (`ToolbarRuns`): an AI step a fresh agent session, a shell step a
    `ShellStepSession` ([src/chat/shellStep.ts](../../src/chat/shellStep.ts)) — `spawn(shell: true)` in the
    chat's folder, `scrubEnv`'s environment, a process group of its own, 10 minutes at most, SIGTERM
    then SIGKILL after 3 s, the stream tails (1 MB) kept for later steps.
  - **Variables** ([src/chat/workflowVars.ts](../../src/chat/workflowVars.ts), leaf, under test): a prompt
    reads `{{steps.<name|number|prev>.<field>}}` and `{{params.<name>}}` (`fillVars`; plain `{{name}}`
    is still `fillPrompt`'s); fields are `stdout`, `stderr`, `exitCode`, `output` for a command and
    `reply`, `output` for an agent. **A command is never filled in**: values reach it only as
    environment variables (`shellEnv`: `PARAM_<NAME>`, `STEP_<N|NAME|PREV>_<FIELD>`, each cut to 16k,
    tail kept), which the command quotes itself (`"$STEP_TEST_STDOUT"`). Filling text into a command
    would make a model's reply or a page's words shell syntax.
  - **The editor** (`openSkillEditor`): each step has a kind (AI task / Shell command) and an optional
    name; the Markdown bar's `{}` button lists every parameter and every field of each step *above*
    the one being edited, written the way that step reads it (`{{…}}` in a prompt, `"$…"` in a
    command); under each step its own outputs are chips that copy their `{{steps.…}}` token.
  - **Shell output reaches the Bash tab and Activity**: the runner's rows (`shellRows`/`shellRow`)
    join `runningShells` and `_showShellOutput`, marked `shell.workflow` with the run's row id, and a
    click on such a Bash row opens the run's agent card. Stopping or disposing the run stops its
    command (`_end`).
  - **Chrome and the website** may run or save a workflow with a shell step only with
    `hoverdeck.chat.remoteWorkflowShell` on (`application`, `inspect().globalValue`, default off):
    `_refuseRemoteShellWorkflow` at the top of `_receiveChromeFooter`, which both surfaces reach. Like
    every toolbar run, it is refused where `_blocked()` is (Restricted Mode, a remote window).
  - **Routes between steps** (phase 2; `ToolbarWorkflowStep.onSuccess` / `onFailure`, a
    `ToolbarRoute`): next (the default on success), done, fail (the default on failure), or a step.
    A step's failure is a command's non-zero exit or an AI turn's error — **never the user's Stop**,
    which ends the run. **A route back** (to the same step or an earlier one) carries `times`, 1 to 3
    (`workflowMaxBack`), and `whenSpent` (`fail`, the default, or `next`), so every workflow ends:
    `executionBound` in [src/chat/workflowGraph.ts](../../src/chat/workflowGraph.ts) (leaf, under test)
    is the most steps a run can take, and the runner refuses a step past it. `nextStep` decides; a
    route's counter is per run. The rules are written twice, `validRoute` in `toolbarText.ts` and the
    graph module (leaves may not import each other). The editor keeps its own positions (0 = the
    first prompt) and maps them past empty steps on save; the host maps raw positions again
    A decide step's `onFailure` (a reply with no valid choice) is one of its routes in `routesOf`, so a
    route back there needs its times and counts towards the bound like a choice's.
    (`indexes.indexOf`) and refuses a route into an empty step, a back route without 1–3 times, and
    routes on a skill whose result is the chat. A check between two AI steps applies only when the
    run reaches the next step in order. The result markers go on every step whose success can end
    the run (`ends`). The editor draws "Done / Exit 0 → …" and "Error / Exit ≠ 0 → …" under each step,
    with the times and "then …" selects on a route back and the bound in orange under the steps.
  - **Decision steps** (phase 3; `ToolbarWorkflowStep.choices`, 2–5 `{ label, route }`): an AI step
    whose agent picks one of the user's options. `withChoices` appends the numbered options to its
    prompt and asks for a last line `<<<CHOICE:n>>>`; `chosenOption` reads the last such line
    (backticks and emphasis stripped, range-checked). Each choice routes like a success route (back
    routes with times and "then" included); a reply with no valid choice is a **failure** and takes
    `onFailure`, and a decide step has no `onSuccess`. Labels are one line, at most 40 characters,
    no `<` or `>`, unique without case (`validChoices`). A shell step cannot decide, a step after a
    decide step has no check, and a decide workflow cannot put its result in the chat. The choice
    is a variable: `{{steps.<x>.choice}}` in a prompt, `STEP_<X>_CHOICE` for a command
    (`decideFields`); the agents list's row says which option was taken. The editor's kind select
    has *AI decision*, with an option row per choice (label, route, ×) and *Add option*.
  - **A step's check is asked only of a step whose success leads to the next step in order**
    (`successLeads`, which peeks without counting), and the gate is read only from that step
    (`askedCheck`); result markers go on a step whose success route can end the run
    (`routeCanEnd`). Every step's output is recorded and every prompt filled with `fillVars`, so
    `{{steps.N.reply}}` works in a plain background skill too; a skill whose result is the chat
    fills nothing, so its editor offers no step outputs.
  - **The graph** (phase 4): a collapsible "Graph" section under Next steps, shown from two steps on,
    redrawn on every change of a step's kind, name, route or choice (`paintRouteHint`). Read-only: it
    is edited through the selects above it. The layout is the leaf
    [src/chat/workflowLayout.ts](../../src/chat/workflowLayout.ts) (under test): steps in one column, the
    main flow (success or a choice going to the next step) a straight line, routes back in lanes on
    the left (dashed, with their ×times), skips forward and error→next in lanes on the right, a lane
    per overlapping span, shortest spans innermost; ports spread over a node's side so a route back to
    the step itself has two ends. An end the user chose ("No → finish", "exit 0 → stop") is written
    inside the step; the default ends (the last step finishing, an error stopping) are not drawn.
    `workflowGraphSvg` in `chat.ts` draws it, **styled by classes only** (`.wf-*` in `chat.css`) —
    the chat's CSP refuses `style` attributes. Not checked inside VS Code yet.
  - **Known and left**: an older build reads `toolbar` and `toolbarSteps` without `toolbarWorkflow`,
    so it would send a shell step's command to an agent as a prompt (the agent then asks before
    running it). Not run inside VS Code yet.
- **The bar lives in the Skills tab above the composer** (asked for): `composerTabs` — **Chat**
  (the message box, no skills) and **Skills** (every skill, wrapped, in the box's place; the
  composer's agent/model toolbar stays under both, since a skill runs on them). The skill bar is
  a child of `.composer`, shown by `.skills-mode`; the choice is `composerTab` in the webview's
  `setState`, so every `vscode.setState` call must carry it (a test sandbox defines it too).
- **A thread at its end stays at its end when the composer tab changes** (asked for): the other tabs make the composer taller and the thread shorter, so `setComposerTab` measures "at the end" (under 60 px, the thread's own rule) before the switch and, if so, keeps `scrollTop` at the bottom for the length of the height animation (`pinThreadToEnd`, 320 ms; a wheel, press or touch on the thread ends it). A thread scrolled up is left where it was.
- **The message box stays under every composer tab, whole** (asked for): Skills, Activity, Prompts, Bash, GitHub and Files are panels above the full composer — chips, suggestions and every button, as on the Chat tab. It used to be cut to one line there, chips hidden.
- **A tab switch slides the new panel in from the side its tab is on** (asked for; `slideComposerPanel` in `chat.ts`): the direction comes from where the two tab buttons stand (the row can be reordered), and only `transform` and `opacity` move, through `element.animate`, so the compositor runs it with no layout per frame; a newer switch cancels the running one. The outgoing panel is not animated (it would need to overlay the incoming one during the height animation). While it runs the composer gets `panel-sliding` (`overflow-x: clip`) — never a permanent `overflow` on `.composer`, since the inline palette and popups hang out of it. Switching to Chat slides nothing (Chat has no panel); reduced motion and `save = false` skip it.
- **The message part is darker than the composer tabs' panels** (asked for): `.input-area` is the surface with 18 % black mixed in, `.composer` (so Skills, Activity and the other panels, and `.cl-head`) 8 %, the button row (`.toolbar`) none. On the Chat tab the input area is the composer's top and takes its rounded corners; under a panel it is square.
- **Scrolling down over the composer tab row does nothing** — it used to switch to Chat, and was removed on request after it kept firing inside sideways swipes; the row is `overflow-y: hidden`, or the active underline's 1 px overflow made it jump on a wheel. **The row has no bottom border** (removed on request): only the active tab's underline, drawn at `bottom: 2px` (raised 2 px off the row's foot, on request) so the row's `overflow-y: hidden` does not clip it. **A sideways swipe over it, over the composer below it, or over the conversation (`thread`) walks the tabs** (asked for): **inverted on request (2026-11-17)** — fingers moving left (with natural scrolling a positive `deltaX`) go to the tab on the right, as a horizontal list scrolls, in the row's own order, stopping at the first or last. **Content that scrolls sideways comes first** (`sidewaysScroller`: a long code line, a table, a diff): while it can still scroll that way the whole gesture is its own (its momentum tail included, so reaching its end never flips the tab); a gesture that starts with it already at its edge goes to the tabs with **resistance** (`feed(…, resist)`): no flick step, a slow drag needs three times the distance (`resistFactor`, 132 px), and the gesture moves one tab at most. A gesture whose first events carry no sideways delta is decided again on its first sideways one (`composerSwipeUndecided`), since the content's direction is not known before. The decisions are a leaf under test, [preview-src/composerSwipe.ts](../../preview-src/composerSwipe.ts); a gesture ends after 200 ms without events (`swipeGapMs`). **A fast flick moves exactly one tab** (asked for): a delta of 24 px or more, or 0.6 px/ms over the last 80 ms, steps at 28 px and then swallows the rest of the gesture and its momentum tail (a lockout of 350 ms, extended while events keep coming, covers a tail that resumes after a short gap) — the first version (one event's size, counted per gesture) either stepped twice or never. **But the lock must not outlive the tail**, which the second version did: extended by every event, it held as long as wheel events kept coming, so a second flick made before the tail went quiet was swallowed whole, and slow mode never came back. A tail only fades, so inside the lock a delta of 24 px or more that is over twice the previous one, or that turns the other way, is a new flick (120 ms after the step at the earliest) and steps again; and once the tail falls to 2 px the lock ends, so a slow drag can follow at once. **For 1.5 s after a consumed swipe event the next gesture is claimed wherever the pointer is** (`composerSwipedAt`): a step changes the composer's height and leaves the pointer over the thread, and the next flick then went nowhere until the pointer was moved back. Only a sideways gesture is consumed, so a vertical scroll of the thread still scrolls. **A slow drag works like a magnet** (asked for): the one underline (`composerIndicator`, below) stretches towards the next tab elastically — its leading edge runs ahead (up to 72% of the way at the threshold) while the trailing edge lags (28%), painted once per frame with the newest pull and a 70 ms follow (`.following`), so it tracks the fingers instead of trailing them on the .12s ease the first version had (reworked on request, 2026-11-17) — the tab snaps at 44 px with a slight overshoot on the position (`.snapping`, set in `composerSwipeStep`), and holds 220 ms before the next step can arm, so a slow drag walks on tab by tab without skipping. **At the end of the row the bar answers without moving tabs**: a slow drag on into the end is held there (`ComposerSwipe.blocked(step)` sets a wall, the pull stays at its maximum and nothing steps again until the drag turns back or ends) and drawn as a rubber band — the leading edge out by up to 8 px; a flick into the end bounces the bar out and back (`bounceComposerIndicator`). It used to zero the pull and re-step, so the bar jittered against the end. **The axis is decided on the first 6 px of movement**, sideways only if |dx| ≥ |dy| summed over them, never from one event: a vertical scroll drifting sideways does not walk the tabs, and a diagonal start of a sideways swipe no longer reads as "scroll down". **The gesture is claimed where it starts and followed on `document`** (capture listener): a step animates the composer's height, so the rest of the gesture landed on the thread and was lost. It takes the default (`preventDefault`), and the new tab is scrolled into view. Wheel only — a touch drag still scrolls the row.
- **Which composer tabs are shown is a per-device choice** (Chat Settings → Appearance → Composer tabs, `localStorage` `aiBrowser.chat.composerTabsHidden`, all shown by default): Skills, Activity, Prompts, Bash, Files and GitHub can be switched off; Chat cannot be hidden. With every other tab off the whole tab row goes, Chat's title with it. Hiding the open tab returns to Chat, and its Alt+letter key does nothing. **A right-click anywhere on the tab row**, the empty space to its right included, opens the same choice as a menu (`openComposerTabsMenu`): every tab in the row's order with a check, Chat disabled ("Always shown"); a row toggles through `setComposerTabShown` and **stays open, its check redrawn in place** (`MenuItem.toggle`), so several can be changed in a row — closing and reopening it made it blink. It opens **at the pointer**, hung from a fixed zero-size `pointerAnchor` placed at the click, so it neither sits at the row's left edge nor moves when the row changes width. With every other tab hidden the row is gone, and only Chat Settings brings them back.
- **Activity and Prompts are composer tabs too** (asked for): Activity is one scrolling list in the
  box's place (`.composer-list`) with two sections, Agents then Access (`.cl-section`); Prompts lists
  this chat's own messages, newest first (`renderComposerHistory`, from `state.entries`); a click
  scrolls the thread to that turn and flashes its prompt (`scrollToPrompt`). **The composer tabs other than Chat can be reordered by dragging one onto another** (asked for); Chat stays first and is neither dragged nor a drop target. The order is per device (`localStorage` `hoverdeck.chat.composerTabOrder`, Chat never stored), a tab a later build adds going at the end. **The drag is pointer-driven, not native** (`composerDrag`, `endComposerDrag`): each tab's `mousedown` is prevented so a press keeps the focus in the message box, and a prevented `mousedown` never starts a native drag in Chromium — the first version used `draggable` and simply never started. A drag begins after 5 px, marks the drop side with `drop-before` / `drop-after`, swallows the click its release makes, and Escape puts the tab back, and the release that follows does not open the tab still held (`composerDragReleasePending`, cleared by that release, or by the next press or key should the release never arrive); mouse and pen only, so a touch tap still switches. Checked by `preview-src/composerTabDragSmoke.ts` in the bootstrap smoke. Each message with a reply has an **Answer** button at its right (`answerStart` → `scrollToEntry`): it scrolls to the start of the turn's last run of reply text, the tools and thinking between two reply blocks not splitting the run. An agent row opens the Agents panel on that agent's card; Access lists every tab with Take / Make free. History asks the host with
  `listHistory` (editor-only in `commands.ts`) each time its tab opens. One resize handle serves
  both lists. **Its height is the user's**:
  a handle above it (`.cl-resize`, pointer drag, double-click resets to the 33vh default) sets
  `overviewHeight` in the webview state, clamped to 80 px–80 % of the view, so every
  `vscode.setState` carries it beside `composerTab`. **The Full height button at the end of the
  tab row** (`composerMaximize`) sets the height that makes the whole footer three quarters of
  the view (`overviewMaximized`, `maximizedShare`), not the drag's 80 % ceiling (asked for: the
  end of the conversation stays in sight); a drag past it still counts as maximized, and a second
  press restores the height from before. A saved `agents` / `access` tab from before
  the merge opens as Activity. Lists are rebuilt only when their rows change (#365); the
  look is the `cl-*` set in `chat.css`.
- **Made in an editor drawn over the chat** (`openSkillEditor`, a `history-panel`), opened from
  the "/" palette's *Toolbar* group — Add skill to toolbar…, Edit toolbar skill…, Delete toolbar
  skill… — or from a button's right-click menu, which also moves it left or right. The editor is
  built once per opening and never on a state post, so typing in it is never rebuilt away. The
  host checks what it saves (`validToolbarSkill` in `toolbarText.ts`) and answers `toolbarSaved`
  (the editor closes) or `toolbarError` (it stays, with the reason): a name taken by another
  toolbar skill, a malformed parameter, a preset that does not fit its type.
- **The editor's layout** (asked for, 2026-11-06): a live preview of the button at the top, then
  Name and Available in side by side, the prompt, and sections — Parameters, Next prompts, Result
  (four cards), Appearance — with Cancel / Save in a footer that stays put while the form scrolls;
  ⌘Enter (Ctrl+Enter) saves, and a refusal focuses and scrolls to the field it is about.
- **The prompt grows with its text up to the whole height of the editor** (`fitField`): its
  height follows `scrollHeight`, capped by the `.skill-form`'s visible height less the Markdown
  bar, and only then scrolls inside itself; a next prompt grows to a third of it
  (`data-grow`). A `ResizeObserver` on the form refits on resize. Typing keeps the caret in view
  and the form's own scroll where it was. The expand button forces the full height.
- **Markdown in every prompt** (`markdownEditor`): a toolbar (bold, italic, inline code, link,
  heading, bullet / numbered / task list, quote, code block, insert a parameter), ⌘B / ⌘I / ⌘E /
  ⌘K, list continuation on Enter and Tab (`composerListEdit`), and a Write / Preview pair; the
  preview is `renderMarkdown` with `{{name}}` marked, orange where no parameter has that name.
  The edits are [preview-src/markdownEdit.ts](../../preview-src/markdownEdit.ts) (leaf, under test),
  applied with `execCommand('insertText')` so ⌘Z undoes them. The prompt goes to the agent as
  typed — Markdown is only how it is written. **The placeholder pattern is written twice**, there
  and in `fillPrompt` (`toolbarText.ts`); change both. A `{{name}}` with no parameter is listed
  under the prompt with a one-click Add.
- **A key the editor takes is stopped, not only prevented** (`stopPropagation` beside
  `preventDefault`, for ⌘B / ⌘I / ⌘E / ⌘K and ⌘Enter): VS Code's webview wrapper listens for
  `keydown` on the window and forwards every key to the workbench without looking at
  `defaultPrevented` (`handleInnerKeydown` in the shipped `webview/browser/pre/index.html`), so ⌘B
  bolded the text *and* toggled the side bar, and ⌘K started a chord. The terminal's keys follow
  the same rule.
- **`applyFieldEdit` writes only into a field that took the focus.** `execCommand` acts on
  whatever is focused, and a field whose editor shows the preview is hidden and cannot take it: the
  parameter row's insert button (which keeps the focus where it was) typed `{{name}}` into the
  parameter's own name box. The field's editor (`fieldEditors`) is put back to writing first, and
  a field that still did not take the focus is edited with `setRangeText`.
- **The bar's tools wrap, they never scroll**: a hidden horizontal scroll put the last tools out of
  sight in a side bar. And `.md-field[hidden]` needs its own `display: none`, since the field's
  `display: block` outranks the attribute — Preview showed the text and the rendering together.
- **The editor outlives the view losing focus.** A blur of the webview (a click into a file,
  Cmd+Tab, the editor's own native colour picker) or the view being hidden closes menus and
  questions, never a form holding unsaved input: the skill editor, the Chat Settings panel, and
  the parameters popover while it holds the GitHub form or a skill's parameters
  (`formHoldingInput`, `paramsFormAnchor`). Reopening any of them rebuilds it from stored state,
  so closing it there threw the text away (#464's class). The anchor keeps its `active` mark, so
  a second press still closes the form; Escape, its own buttons and a press elsewhere in the view
  close it as before.
- **The icon list is the font's own**: `@vscode/codicons/dist/codicon.csv` bundled as text
  (esbuild's `text` loader), searchable, so nothing offered fails to draw.
- **Three colours** (asked for, one at first, then one each for the label, the border and the
  icon — `colors: { text, border, icon }`), each the theme's own, one of the theme's chart
  colours by name (`red`, `orange`, `yellow`, `green`, `blue`, `purple` →
  `var(--vscode-charts-<name>)`, so every theme has them), or any `#rrggbb` from a native colour
  input. A run's status colour (waiting, done, failed, and running's border) wins over each: the
  status rules come after the tint rules and reset the label and icon with a selector at least
  as specific. The host keeps nothing else (`toolbarColors` and a hex pattern), so no stored
  string reaches CSS but those; a skill saved with the one `color` of the first version is read
  as its label and icon colour. **Each colour row is built once and only marked afterwards**
  (`colorChoice`): rebuilding it on the colour input's `input` event took that input out of the
  page, which closes its picker in the middle of a drag.
- **The palette works on two fields.** `paletteTarget` is the box or the editor's prompt; only the
  box offers the chat's own commands and the toolbar skills, the editor lists the skills of the
  agent the skill is for (the tab's when it is for all). Over the editor it is drawn under the
  field when there is no room above (`z-index` 50, above the panel's 40), and a click inside the
  editor closes only the palette, never the editor.
- **The button's background is hover and press only** (`:hover`, `:active`), asked for after it
  stayed shaded once a right-click menu or a popover had opened from it: `openAbove` marks its
  anchor `active` so a second press closes what the first opened, and that mark is not drawn on a
  skill button (`closePopups` clears it as well). Focus after a click is not drawn either; only
  `:focus-visible` is.
- **The right-click menu runs it two ways** (asked for): **Run**, a press, and **Run after this
  turn** (⌘/Ctrl+click on the button does the same), which holds the skill in the tab's queue
  until the agent has finished, as ⌘Enter holds a message — then Edit, Delete and the moves. Each
  row shows its gesture (`MenuItem.shortcut`). With nothing running a queued skill starts at once
  (after the drain's half second). How it waits depends on where the result goes:
  - **into the chat**, its prompts go into the queue (`ChatTab.enqueue`), one prompt as well as
    several, so it is the multi-prompt path; the queue row reads "/name — sent when this turn ends";
  - **clipboard, silent or in a notification**, a `QueuedRun` waits in the queue ("runs in the background when this
    turn ends") and the drain starts the background run when its turn comes, through
    `_runToolbarSkill` again — so the agent, model and checks are the tab's at that moment, not at
    the press. The item after it waits for it to be started, not to finish;
  - either is taken out with the queue row's ×, dropped (not given back to the box) when the tab
    lets go of its queue, and counted by the close's question;
  - **not refused as "still running"** and not asked "run it again?": another run later is what
    was chosen.
- **Pressing a button**: with parameters, a popover asks for them (the type rules again in the
  view for the form, `valueProblem`; the host checks again in `fillPrompt`), Enter runs. A skill
  also runs from the palette's *Toolbar* group, and **a message sent as `/name args` or
  `$name args` naming a toolbar skill runs it instead of being sent**: one parameter takes all
  the arguments, several take a word each and the last the rest, and what is missing or invalid
  is asked for. It takes precedence over a CLI command of the same name. Toolbar skill names are
  marked in the text like the agents' commands. **The tab it runs for is taken at the press**
  (`requestSkill`), not when a popover's Run or "run again" Yes is clicked: New Chat in the title
  bar is a click outside the view, so nothing closes the popover, and Run then went to the new tab
  (#413). A tab closed in between is refused through the status bar, not dropped in silence. **A
  toolbar write that fails says so** — the editor stays open with the reason — where it used to
  close as if the skill were saved (#255's rule).
- **Where it runs.** The skill runs on the agent of the tab it was pressed in, and the bar shows
  only the skills that agent is offered. Before it is sent, every skill it names is written the
  way that agent reads one (`adaptSigils`: `/name` for Claude Code, `$name` for Codex), so a skill
  for every agent works on either.
  - **In the chat**: sent to that tab as a message, through `_send` with its own empty attachment
    list, so it does not take the chips in the box.
  - **To the clipboard / silently / in a notification**: a background run (`ToolbarRuns`), a session
    of its own on the tab's agent, model and effort, never shown in a tab, let go when its turn ends.
    A clipboard run's prompt gets `withResultMarkers` (a notification run's too, worded for where
    its result goes): put the result, and nothing else, between `<<<RESULT`
    and `RESULT>>>`, each on a line of its own, no fence inside. **The instruction stands before
    the prompt and again after it**: once, at the end, it lost to the prompt's own wording — a
    skill the prompt names brings its own output format — and the model wrote no markers, so a
    generated commit message reached the clipboard with the reply's preamble and closing remarks
    around it. **Markers, not a code fence or JSON**: a fence closes on any code block inside the
    result, and JSON makes the model escape every line break and quote of a multi-line text,
    where one slip leaves nothing to copy. `extractResult` takes the **last** pair (a model quoting
    the instruction writes them twice), **each marker a line of its own** — a commit message
    about this very feature named `<<<RESULT / RESULT>>>` in a sentence, and searching the text
    for the markers started the copy there, the preamble's last words with it (#414); a pair
    written inline is still read when no line is a marker — and drops a fence wrapping all of it; failing markers, the
    reply's **last fenced block** (a shorter fence inside a longer one is content); failing both,
    the whole reply — the button saying which. Measured on Claude Code: "explain why the sky is
    blue, then give the letters in 'browser'" copied `7`, and a commit message asked for *with* an
    introduction, a code block and a closing remark copied the message alone.
- **A background run's questions** are answered by the approval menu like a tab's; one the menu
  leaves to the user stops the run and turns the button to *waiting* (warning colour), and a click
  shows the question with Allow / Deny / Stop — there is no conversation to show a card in.
  Measured on Claude Code: a `touch` asked, Allow created the file, the run ended done. A button
  of a run shows running (accent, breathing), waiting, done (green, a flash, 2.5 s) and failed
  (red, 8 s, the reason in its tooltip). **A run keeps every open question, oldest first**
  (`Running.asked`, a list): a turn that runs tools side by side asks several at once, and one
  slot let the second hide the first — unanswerable while the CLI waited on it, the button back
  to "running" for good (#405). The button shows the oldest; each answer or withdrawal shows the
  next. **A change in the approval menu answers them** as it does a tab's cards
  (`ToolbarRuns.approvalModesChanged`, #407). Deleting a skill stops its runs; **closing the view
  ends them all** (`viewClosed`, failed, "The chat view was closed."), as it ends the tabs'
  turns — it did not, and a run went on unseen, or sat on a question nobody could answer (#406).
  The view is kept while hidden, so this is a real close. **A Refresh that replaces the agent's backend ends its runs too** (`backendReplaced`,
  failed, "run it again"): the replacement disposes every session, and a disposed session reports
  no end of its turn, so the button read "running" for good (#403). A Stop that lands while a
  clipboard result is being written stays "Stopped.".
- **A background run is a row of the agents list** of the chat it was pressed in — asked for:
  pressed, a clipboard or silent skill showed nothing but its button, and a run is an agent
  working in the background. `ToolbarRuns.rows(chatId)` gives each run a `ToolEntry` with
  `tool: 'agent'`, published as `state.skillAgents` and merged into `agentRows` by start time,
  so the composer's agents button, "N agents running" under a finished turn, the tab's agent
  count, the list, the card and its Stop all take it with nothing of their own. The row carries
  the skill's own prompt (not the result-marker instruction around it), its tool calls, tokens and
  the tool it is on; the reply becomes the report **when the run ends**, never while it streams,
  or the list rebuilt on every chunk (#365). Its card says "Started from the toolbar"
  (`AgentInfo.origin`). Stop on the row (`toolbar-run-<n>`) goes to `stopRow`, not to the tab.
  Ended rows stay, 20 per chat and 200 in all, for the life of the window: they are not part of
  the chat and are not saved with it. The report and the prompt are cut at 20 000 characters (the
  ended rows go out with every state post; the clipboard has the result whole), and a call Codex
  reports twice is counted once.
  - **A run stops when its tab lets go of the chat it was pressed in** — closed, cleared, another
    chat from the history or the other agent in its place, the chat deleted (asked for: "надо
    стопать"). `ChatTab.close` and `discard` call `TabHost.released(chatId)`, which runs
    `ToolbarRuns.stopChat`; every such path goes through one of the two. Left running, the run
    dropped out of every list while it went on spending the plan, and the close and switch
    warnings, which count it, promised a stop that did not come (#416). So the warnings are true
    now: `ChatTabSummary.skillRuns` is sent beside `agents`, the tab's badge and "Closing it
    stops … N agents" add them up, the close and Clear ask first while any run, and a chat from the
    history opens into a new tab rather than into one running a skill.
  - **A run stopped on a question says so in the list** — "Waiting for your answer" — and its card
    shows the question with Allow / Deny (`AgentInfo.waiting`, answered by `toolbarApprove` under
    `AgentInfo.skill`), as the button's popover does.
- **A skill already running asks before it runs again** (`openAgainPopup`, asked for): "… is still
  running. Run it again?" with Stop, Yes and **No — the default**: focused and drawn as the
  primary button, so Enter answers No, as do Escape and a click elsewhere. Every way of starting
  a skill goes through `requestSkill` — its button, the palette, `/name` typed — and a run stopped
  on a question shows that question instead. Yes sends `runToolbarSkill` with `again: true`; the
  host refuses a second run without it ("still running"), so two quick clicks inside one state
  post do not count as a yes. **A skill may therefore run several times at once**: `ToolbarRuns`
  keys runs by a number of its own, and the button shows the one that most needs the user —
  waiting, else running (with `count` when more than one), else the newest to end, a tie in the
  same millisecond going to the newer run, or Stop read "Done." from the run before it. **An
  answer names the question shown** (`toolbarApprove` carries `approvalId`), and reaches only the
  run asking it — with two runs waiting, the skill's id alone answered the first found while the
  popup showed the newer one's question, approving a command nobody had seen (#402). Stop stops
  every run of the skill. **A skill sent into the
  chat counts as running too**, while the tab it was sent to is busy (`_chatSkillTabs`,
  `inChat`), and from the start of the send — detection can hold it for seconds before the tab is
  busy, and a post in between would otherwise have dropped it. Its Stop is that tab's own Stop.
- **Its result in a notification, and its end told** — asked for. "In a notification"
  (`result: 'toast'`) is a background run like the clipboard's: the last prompt carries the result
  markers (`withResultMarkers(…, 'notification')`, which says where the result goes) and the marked
  result is shown in an information notification with **Copy** (the whole result) and **Open** (the
  whole result in a read-only plain-text tab, `_openText`). "Notify when it ends" (`notify`) is
  none, `auto` — "… is done.", "…: Copied to the clipboard.", "… failed: <reason>" — or the user's
  own text, where `notificationText` fills in `{{skill}}`, `{{status}}` (done or failed),
  `{{message}}` (what the button says), `{{result}}` and the parameters by name. It works for every
  result, chat included. Details that matter:
  - **Told only for an end the user did not cause.** Done, failed, or stopped by its check is told;
    the skill's own Stop, the tab's Stop, a closed tab, a tab cleared or given another conversation
    ("Close this chat, start …"), a deleted skill and a closed view are not — the last ends every
    run at once (`_end`'s `stopped` and `quiet`). `ToolbarRuns` hands each end to its host
    (`ToolbarRunHost.ended`), and a skill sent into the chat is told once its work in the tab is
    over (`_toolbarRunsState`), failed when the tab's mark is `failed`. Each press of a chat skill
    is a `ChatSkillRun` of its own, remembering the conversation it went into: one record per skill
    let a second run overwrite the first, whose end was then never told, and only the tab's Stop
    marked a run as the user's end, so Clear, a replaced conversation and a closed view each
    announced "… is done." for work the user had just ended (review finding).
  - **One notification for a notification result.** With its own text, the result is added after
    it unless the text names `{{result}}`; a notification result that ended with nothing to show
    says why even with no notify chosen — it was asked to show something.
  - **Everything shown goes through `plainInNotification`**, a cap of 1 000 characters included: a
    result is a model's text, a page's words can be in it, and a notification body opens
    `[x](command:…)` as a one-click command (#124, #132). Copy and Open carry the result as it is.
  - **A notification pauses a browser tab on screen** until it is dismissed
    ([why](notifications.md#a-notification-pauses-the-built-in-browser)); this one is opted into per skill, and the
    editor says so under both choices, "In a notification" and "Notify when it ends".
  - **Stored where an older build cannot undo it**, #424's rule: `toast` and `notify` live in
    `aiBrowser.chat.toolbarExtras` by skill id, and the skill itself is stored with `silent` for a
    `toast` result — what an older build then does — since an older build reads an unknown
    `result` as `chat` and writes it back so. On reading, `toast` is restored only over that
    `silent`: a skill an older build changed to another result since keeps that one. **A stored
    `notify` this build cannot take is dropped on reading, not the skill** — a longer text a newer
    build allowed, a hand edit: `validToolbarSkill` refuses it, and a refused skill vanished from
    the list and was deleted, next prompts and all, by the next save (review finding). It is
    refused only from the editor.
  - Verified with the compiled `ToolbarRuns` and `ChatViewProvider` against a stubbed `vscode`: each
    result and notify combination, Copy and Open, no notification after a Stop or a closed view,
    the storage round trip and an older build's edit; the editor in headless Chrome.
- **A skill can send several prompts, one after another** — asked for: the first prompt, then
  **next prompts** (`ToolbarSkill.followUps`, up to 9), each sent once the agent has finished the
  one before it, as messages queued with ⌘Enter are. Between two prompts there is either nothing —
  the next one always goes — or a **check** in the user's words (`ToolbarStep.check`, asked for
  in those terms: "a check prompt between them, or not"). The check is made by the agent at the
  end of the step before: that step's prompt is sent with `withNextDecision` appended — judge the
  check, end with a line `<<<NEXT:YES>>>` or `<<<NEXT:NO>>>` — and `stepGate` reads the last such
  line of that step's reply. No yes, no next prompt: a no, no marker at all, or a step that ended
  in an error (it judged nothing) all stop the skill there, with a line saying which. The
  parameters fill the checks as they fill the prompts (`fillPrompt` returns `steps`).
  - **Into the chat, every prompt goes into the tab's own queue** (`ChatTab.enqueue` with a
    `SkillStep`), the first included, and `_drainQueues` sends them. Sent straight out while a turn
    ran, the first would be steered into that turn and its check read from somebody else's reply.
    The queue shows them as "/name, prompt 2 of 3 — sent if: …". The gate runs at the end of the
    step's turn (`_gateNextStep`), the pending entry carrying its `SkillStep`; the instruction is
    added to what is sent and not to the prompt shown.
  - **A checked prompt goes out only once its check has passed** — `_gateNextStep` puts its queue id
    in `_cleared`, and `dequeue` drops the skill's remaining prompts, with a line, when it meets a
    checked prompt that is not there. "Not gated" is not "passed": a step whose send failed, or
    that `_send` returned on before `tab.send` (blocked, no agent), has no turn and so no gate, and
    the next prompt then went out unchecked (review finding; `stepNotSent` now also stops the
    skill there). **Which check a step asks is decided when it is sent**, from what is queued then
    (`asked` on the pending entry), and the gate accepts the answer only for that same check: a
    prompt taken out of the queue with its × made the step before answer one check while the gate
    read it as another's, and removing the first prompt sent the second with no check at all.
  - **The next prompts are stored under a key of their own**, `aiBrowser.chat.toolbarSteps` (skill
    id → steps), and `aiBrowser.chat.toolbar` holds the skills without them. An older build reads
    the toolbar through its own `validToolbarSkill` and writes the whole list back on any edit, so
    a window not yet reloaded after the update stripped every skill's next prompts. It never
    touches the second key; `_toolbar` merges the two on every read and `_storeToolbar` writes both.
  - **A second run of the same skill adds its chain** (`_chatSkillTabs.chains`), and the skill's
    Stop drops every chain of it — a single slot let Stop, pressed between two prompts, miss the
    first run's.
  - **A background run does not count Claude Code's own turns as steps** (`ownTurns`, from
    `autoTurn`): a step that started a background agent gets a turn of the CLI's own when the agent
    finishes, and its end would have sent the next prompt on the wrong reply. **A skill's queued prompts are dropped, not
    given back to the box**, when the tab lets go of its queue (Stop, Clear, another agent in its
    place) — they are the skill's, not something typed — and the skill's own Stop drops them even
    with the tab idle between two of them. The button reads running while any are queued
    (`_chatSkillTabs.chain`), or it read "done" in the half second between two prompts.
  - **In the background, one session runs them all** (`ToolbarRuns.start` takes the filled steps):
    each next prompt is sent on the step's `turnEnd`, the check of the step after is appended to a
    step's prompt, and the clipboard markers go on the last prompt only — the result is read from
    the last step's reply alone (`stepReply`). A skill stopped by its check ends **done**, saying
    after which prompt and why, and copies nothing. The button's tooltip and the agents list say
    which prompt is running ("prompt 2 of 3", `ToolbarRun.step` / `steps`); the report keeps every
    step's reply, separated by a rule.
  - Measured on Claude Code 2.1.301 (Haiku) through the compiled `ToolbarRuns`: a three-prompt
    clipboard skill whose third prompt checked "7 is even" answered `<<<NEXT:NO>>>` and stopped
    after prompt 2; checking "7 is odd" ran all three and copied the third reply's result. The chat
    path was checked against a fake session: a yes ran all three, a no and a missing marker each
    stopped after prompt 2 with their line.
- **The buttons are kept and updated in place** (`skillButtons`), #365's rule: a run's state
  changes them often.
- **Their tooltip is drawn by the view** (`hoverTip`, reading `data-tip`), not a native `title`:
  reported as no tooltip at all on these buttons in VS Code, while the DOM checked out in
  Chrome — the button under the pointer, its `title` set. The cause was not pinned down; the
  drawn one appears after 450 ms, above the button inside `#app`, goes on leave, press and
  scroll, and is redrawn in place when a run changes its text.
