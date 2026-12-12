---
paths:
  - "src/chat/chatView.ts"
  - "src/chat/chatTab.ts"
  - "src/chat/chatProtocol.ts"
  - "preview-src/chat.ts"
  - "media/chat.css"
  - "src/chat/workspacesTree.ts"
  - "src/chat/attachmentText.ts"
  - "preview-src/tabProjects.ts"
  - "preview-src/composer*.ts"
  - "preview-src/sendSchedule.ts"
  - "preview-src/attachment*.ts"
---

# HoverDeck reference: Chat tabs, projects, the composer, queues and attachments

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Tabs: several conversations at once

At webview widths of 1000 CSS pixels and above, the same tab strip becomes a 252 px left
sidebar with a vertical, scrollable list. Its header toggle collapses it to a 52 px rail
that keeps the tabs as 36 px tiles. A tab keeps its own number and border colour for its
node lifetime, even after reordering. The center shows a chat icon before work starts,
the activity spinner while working, a waiting ring for approvals, a check when finished,
or an error icon — unless the tab has a label (its one emoji), which takes the icon's place
(asked for), and the status moves to the tile's border: a 2 px ring (`.labelled::after`, over the
tab's own border) in green pulsing slowly while working, warning colour pulsing faster
while an approval waits, steady blue for unread and orange for failed, none when read or new.
The pulse runs the border between the colour with a glow and a dimmer shade of it with less glow, never fading out (`tile-status-pulse`), not
its opacity: a fading ring vanished into the active tile's accent-tinted background (asked for);
reduced motion keeps the colour and stops the pulse; a corner badge counts agents and background skill runs (capped at 99+).
The active tile has a tinted background and a stronger frame. Titles/statuses remain in
tooltips and accessible labels. Double-click to rename expands the drawer; the compact
context menu also offers Close chat, expanding it for any required stop confirmation.
`ViewState.chatDrawerCollapsed` retains that preference alongside drafts across reloads.
A footer button moves the sidebar left or right; `ViewState.chatDrawerSide` retains
its side (left by default). The drawer has no title: Collapse stands alone in its header, toward the conversation (right in
the left sidebar, left in the right sidebar), centred in the collapsed rail. A "Chats" title was removed on request; a
dangling `.chat-drawer-title,` selector left by an earlier edit had swallowed the media block's closing brace, which is
what showed the title and pushed the toggle out of the panel. Move left/right stays at the bottom. Both controls remain available
in the collapsed rail. Move left/right uses an arrow icon; Collapse/Expand uses a chevron pointing toward the window edge to collapse and toward
the conversation to expand. Both have a
tooltip and an accessible label describing the current action.
The conversation and the entire footer share a 696 px outer column with 12 px side padding
(672 px of content), centered in the remaining space. Below 1000 px the strip returns to
the top and the chat fills the surface. Existing tab nodes are reused; reordering follows
the list's vertical or horizontal axis, and horizontal width animations run only below
the breakpoint. Overlays stay attached to `#app`, outside `.chat-main`.

Asked for: "сразу в 2-3-4-5 окнах". The view holds up to `aiBrowser.chat.tabLimit` (10 unless
set) conversations as tabs in a strip above the thread; one is in front and **the others go on
working** — a reply streams, a background agent finishes, in a tab nobody is looking at. A tab
shows a mark of how it is doing (below) and the number of its agents still working. Each tab is a `ChatTab`
([src/chat/chatTab.ts](../../src/chat/chatTab.ts)) with everything a conversation had before tabs — its
chat, its CLI session, `_pending`, the token offset, `_endTurnHere` — moved there unchanged; the
provider holds what all tabs share: the view, the agents, the selection, the limits, the history.
The default is ten — it was five, raised on request — and there is a ceiling at all because each
Claude tab is a `claude` process and tabs working at once spend the plan's limits at once; the
setting goes up to 30, asked for. One past the limit is refused
through the status bar, and the strip's "+" is **not shown at all** — asked for; a disabled
button read as broken. `tabLimit()` reads the setting every time and takes anything that is not
a whole number from 1 up as the default, and 30 for anything above it (#184's rule: a bad value
must not take the view down). **Lowering it closes nothing**: the open tabs stay, "+" comes back
once enough are closed, and only a window restore is cut to the new limit.

**In the narrow strip, a tab-list dropdown is always at the right end of the row** (asked for, so every
tab's whole name can be read at any moment): the `chevron-down` button sits after "+" and New terminal
(`margin-left: auto`) and lists **every** tab, the one in front marked `current` and focused first, names
wrapping instead of being cut. A row of a tab already in front only slides the strip to it; opened from
the list, any tab's own menu gets Rename and Close. It is hidden beside the wide drawer, which shows titles
whole.

**The narrow strip holds every tab, in strict order, and scrolls sideways** (asked for, 2026-11-17,
replacing the earlier "tabs that do not fit go into the dropdown"): the dropdown is the list of them all,
the strip is all of them laid out horizontally. `layoutTabOverflow` in `chat.ts` measures the tabs at the
scrolling widths (157 px, 211 px for the one in front; terminal tabs 112 / 151 px, `.tab-row.measuring`) in one frame, before the switch
animation measures; when they do not fit beside the buttons the row gets `.scrolling`, keeps those widths
and scrolls (`overflow-x: auto`, no scrollbar). A trackpad's sideways swipe over the strip scrolls it
natively; a mouse wheel's vertical turn over it is turned into a sideways scroll. **"+", New terminal and the
`chevron-down +N` button have their own area** (asked for): `.tab-tail`, a non-scrolling container beside the
row inside `.tab-lane`, so the row scrolls and takes hover only left of them and no tab ever passes under a
button. (They were first sticky inside the row, and a tab under them showed through on hover.) The row's
edges fade (`more-left` / `more-right`, a CSS mask) where more tabs lie beyond. In the wide drawer
`.tab-lane` is `display: contents`, the tail is hidden and `renderTabs` puts the add buttons back at the end
of the list — it picks the container by `wideChat`, and the media query's `change` re-renders. **"+N" counts the tabs scrolled out of view** — less than two thirds on show
(`updateTabsOutOfView`, on the row's `scroll` in a frame and after each layout; such a tab gets
`out-of-view`, which `tabOffStrip` reads, so its menus hang from the `+N` button); its list shows each tab
with its mark, agent count or terminal icon. **Choosing a tab anywhere slides the strip to it**
(`revealStripTab`, smooth unless reduced motion, 340 ms after a front change so the width has settled).
Rename from a menu scrolls the tab into view first. Nodes are never hidden or removed (keyed, #365/#383).
A sideways swipe that reaches the strip's end does not run on into the composer tabs: the strip is
excluded from the composer swipe's "recent swipe" path. A row selects its tab; a right-click, the
context-menu key or its `⋯` opens the tab's own context menu (`TabNode.openMenu`) over the list, which
stays open under it (`keep`). A busy tab's close confirmation is placed under the `+N` button; a
`ResizeObserver` on the strip re-runs the layout. **In the narrow strip the DOM is `.tab-lane` > (tabs row, `.tab-tail` > adds, overflow button). Hovering the `+N` button opens the list at once (hover-capable pointers only, focus stays where it was); it closes 250 ms after the pointer has left both the button and the list, unless a tab's own menu is open over it.** The wide drawer is untouched: there everything is shown and the button hidden. **A conversation row in the dropdown can be dragged onto the strip** (terminals too, with their own local `draggedTerminal` path): it sets the same `draggedChatTab` and `beginTabDrag` a strip tab does, and the visible tabs' own `dragover`/`drop` post `placeTab`, so dropping on the left half of the first tab puts it at the very start. The panel is hidden from a `setTimeout(0)` after `dragstart`, never during it, and only hidden (its nodes stay), or the source node goes and `dragend` never fires.

**The dropdown reorders in place as well** (asked for). A row dragged within the list drops before or after another row of the same kind (a conversation among conversations, a terminal among terminals), with a line marking the place. The list stays open while a row is held, is not rebuilt during that drag (the row's `dragend` would never arrive), and dims (`drag-away`) while the pointer is outside it, so the strip under it still takes a drop; a drop outside closes it as before. Found by the capture-phase `dragover` on `document`: the strip's tab handlers stop propagation, so a bubbling listener misses the pointer.

**The mark on each tab** (`ChatTab.status`, `ChatTabStatus` in the protocol), all asked for:

| Mark | When |
|---|---|
| a chat bubble blinking in the warning colour (a pulsing ring in the collapsed rail) | an approval in the tab waits for an answer — it outranks working, since the agent is stopped on the user and the tab may not be the one in front |
| a chat bubble pulsing green (the liquid loader in the collapsed rail; the tab list shows the bubble, never a spinner — asked for) | a turn or an agent of the tab runs (`busy`); stays still under reduced motion |
| a blue check | the work ended while nobody was looking at the tab |
| an orange error icon | the work ended in an error: an error entry or a failed agent since the last message, or the backend replaced under a running turn |
| a plain chat bubble | finished and read, or nothing has been sent from the tab (`tabKindMark`, which the tab list draws too, in the same slot as its terminal icon) |

- **The end of the work is a change between two posts**, busy then idle, so `ChatTab._post`
  compares the two on every change rather than any one path marking it — a turn's end, a send
  that failed before a turn began, the last background agent finishing all arrive that way.
- **"Read" is decided by the provider**: `_state()` calls `seen()` on the tab in front whenever
  the view is visible, and `onDidChangeVisibility` posts, so a tab is read the moment the view
  shows it — not at its next change. A collapsed view, or the side bar showing another container,
  is not looking.
- **The orange mark outlives being looked at** and goes with the next message: an error is not
  over because it was seen, and losing its mark would say the work had finished.
- **Stopping is not failing.** "Stopped." from the user's Stop is a finish like any other; so is
  closing the tab or the view, which ends the turn and leaves nothing to read (`close()` clears
  the unread mark). A tab reopened from the history has no mark, or the orange one when its last
  entry is an error.

- **The tab in front is wider than the others** (106–264 px against 78–196 px; raised 40% on request, terminal tabs keep 76–189 / 56–140 through `.terminal-tab`), and the width
  changes with a transition — asked for. **The tab left and the tab chosen move together**, one
  linear animation each, started in the same frame (asked for, after a `calc-size()` version
  that kept their sum exact was turned down as more than wanted): `animateTabSwitch` measures
  both tabs before and after the class change, holds each at its old width with the CSS limits
  lifted — `min-width` / `max-width` do not transition and would clamp the width at once — and
  lets both go to the new width under `.resizing` (`width .25s linear`). The inline styles are
  removed on `transitionend` or after 400 ms, and a switch made during another ends the first
  (`tabResizeEnds`) after measuring where it had got to. Transitioning the limits themselves was
  the first version: each tab met its own title's width at a different moment, so the two moved
  out of step. Both now start and end on the same frame (measured in headless Chrome); their sum
  still changes when the two titles differ in length. That needs the element to survive the
  switch, so the
  strip is **keyed**: one element per open tab, updated in place, its label refilled only when
  what it shows changes, and moved only when out of order (re-inserting ends a transition). It
  used to be rebuilt whenever anything in it changed, which also lost clicks (#365) and keyboard
  focus on a tab.
- **A clicked conversation tab spins until its chat is drawn** (asked for), **but only after 1.2 s**
  (`tabLoadingDelayMs`, asked for: a spinner flashing on every quick switch was noise): `markTabLoading` adds
  `loading` to the tab's root, which hides its mark and shows a `codicon-loading` spinner
  (`.tab-loading`, present in every label, hidden otherwise); the first state naming it as
  `activeTab` (or without it) clears it, and 10 s at most. A class, not a rebuild (#365).
- **Double-click a tab (or F2) to rename it** — asked for: Enter or a click elsewhere keeps the
  name, Escape keeps the old one (and goes no further, so it does not also close a popup), an
  empty name changes nothing. The name is one line, 80 characters at most, and sets
  `StoredChat.named`, so the first message no longer replaces it with its own text. A state post
  while the field is open leaves it alone, and so does the host's `focusInput`. Details that
  each were a defect first:
  - **After a click elsewhere, focus stays where the click put it** — only Enter and Escape give
    it back to the tab. It used to go back on every ending, so clicking into the message box to
    type lost what was typed.
  - **The double-click belongs to the tab its first click was on.** That click selects the tab,
    the widths move, and the second click can land on a neighbour — which was then both selected
    and renamed. The second click is ignored and the rename goes to the first click's tab.
  - **Enter and Escape inside an IME composition** pick or drop a candidate, not the name.
  - **A name is shown at once** and held until the host's state carries it, so a post built
    before the rename does not flick the old name back.
  - **A named tab is not "empty"**: a chat from the history opens in a new tab instead of over it,
    and "Close this chat, start …" keeps the name on the tab it reuses.
- **A click on the conversation tab already in front pins it** (asked for) — in the strip or the
  drawer (`pinOnClick`, which posts `pinTab` only where the control is on, so Chrome and the website
  see no refusal line). **A click that selects another tab only selects it**: pinning on every
  click turned each tab the user switched to yellow. "In front" is `frontStripId`, never
  `activeTab`, which still names the conversation behind a terminal in front — a click to go back
  to it is a selection. The pin waits out `doubleClickMs` (600 ms, the strip's own double-click
  window — `multiClickMs`, 300, let a slower double-click pin and then rename) and a
  double-click cancels it (`pinTimer`), since a double-click renames; the `+N` list never pins, the
  tab menu's Pin row does. At that moment, and only then, the host moves it to just after the last
  pinned tab, never further from the start than it was (`_pinTab`); dragging it later is free. A
  pinned tab's underline is the theme's chart yellow, faint behind, full in front (`.tab.pinned`,
  last in `chat.css` so it wins the drawer's and rail's border ties). **Closing a pinned tab asks
  first**, in the same popover as a busy tab ("… is pinned. Are you sure you want to close it?",
  `asksBeforeClose`), Cmd+W included; the tab menu has Pin / Unpin. The flag lives on the
  `ChatTab`, not the chat — kept in `openTabs` (`pinned`), not in the history — so it moves with
  the tab between surfaces and a chat reopened from the history starts unpinned. Not to be
  confused with terminals pinned to a conversation (`ChatTabSummary.terminals`). Editor-only
  (`pinTab` in `commands.ts`). **Not run inside VS Code yet.**
- **A tab can carry a label, one emoji** (right-click → Add label…, a grid of emoji; Change / Remove label): `StoredChat.mark`, put in front of the title (`ChatTab.setMark`, `_marked` on rename, the first message and a generated title), so every place that shows the title shows it. A fresh tab with a label reads "🔥 New chat"; its label is not kept across a reload until something is sent. Editor-only (`setTabMark` in `commands.ts`); the host takes only a pictograph with its modifiers.
- **Closing a tab stops what it runs** — its turn and its agents — and keeps the chat in the
  history. A tab that is working asks first, in a popover under the tab (`placeTabConfirm`,
  flipped above when there is no room; a press outside or Escape cancels) — "… is still working.
  Closing it stops its reply and 1 agent." — never in a modal. It was a band across the strip,
  which took a row for as long as the question stood (asked for: a tooltip with buttons).
  **It also asks for a tab with scheduled messages or with Ultracode on** (asked for):
  `ChatTabSummary.scheduled` (of `queued`, those with a send time — the question names them apart
  from messages waiting for the turn, `closingQueueNote`) and `ultracode` (a started Claude
  conversation whose selection has Ultracode on; an empty tab never asks, or a global Ultracode
  default would make every fresh tab ask). Both feed `asksBeforeClose`, so Close other / all chats
  count them too.
- **Cmd+W (Ctrl+W), or Option+W (Alt+W), with focus in the chat closes the chat tab in front, not an editor** (asked
  for: in the side bar it closed an editor the user was not even looking at). A contributed
  keybinding, `aiBrowser.chat.closeTab`, on `aiBrowser.chatFocused` — so it is listed in Keyboard
  Shortcuts and can be rebound or removed — not a key caught in `chat.ts`. The key is our own:
  the webview posts `chatFocus` on its window's `focus` / `blur` (`_focusedSurface`, editor only),
  and the command acts on that surface, a chat panel as well as the side bar. `focusedView` was
  not relied on: unmeasured for a webview view. **Option+W is the exception, caught in `chat.ts`**
  (the composer-tab Alt+letter handler, by `e.code`): a keybinding cannot stop the textarea typing
  "∑", so the view takes the key itself; inside a terminal tab it stays the shell's. The view closes the front tab through its × (`closeFrontTab`), so a
  working tab asks first; a lone empty conversation is left alone. Inside a terminal tab it works
  on macOS (Cmd chords pass to the workbench); elsewhere xterm takes Ctrl+W as the shell's
  delete-word and it never reaches the keybinding. **The key is cleared when the view goes too**
  (`onDidDispose`, `dispose()`): a webview torn down while focused sends no blur, and the stale key
  kept Cmd+W from closing editors anywhere. **Chrome and the website drop `chatFocus` and
  `watchAgentProcesses`** in their shims (`passive`, `serverChatHost`): the renderer sends them
  before its first state says where it runs, and a refusal showed as a notice in the conversation.
  **Not run inside VS Code yet.**
- **The view closing ends each tab's work with `close('view')`, which does not mark the tab
  closed.** The same `ChatTab` objects are shown again when the view is resolved again, and
  `_closed` is reset only by `start()`, so a tab the view let go of came back closed for good: a
  generated title was dropped and a first send that failed was never saved (#459's survival, in
  every path but the restart it was fixed for). A chat deleted while the view is closed is still
  never written back: deleting discards the tab.
- **New Chat** (title bar, and the strip's "+") asks in an inline menu: open a tab here, an independent editor tab, or a chat in a separate window.
- **A chat from the history** is brought to the front if a tab has it, shown in the tab in front
  if that one is empty, and otherwise opened in a new tab — opening one must not end a
  conversation that is working.
- **Deleting a chat** that a tab holds closes the tab without saving, or the tab writes the
  deleted chat back (`ChatTab._discarded`; #348's rule again).
- **Open tabs come back with the window**, their sessions opened on the next message and resumed
  by `ref`, as a chat from the history always was. The tab ids are minted per extension host, so
  the webview keeps drafts by **chat id** — and carries a draft across when the tab in front gets
  another chat (one opened into it from the history, the other agent taking its place), which is
  why "Close this chat, start …" keeps the tab (`ChatTab.start`) rather than making a new one. A
  draft is saved as the text from before a ↑ walk, never as the message recalled.
- **Each tab keeps its scroll position and its opened rows**; a tab that was following its end
  comes back following it — a reply streaming there is not left behind the previous tab's scroll.
- **A message is sent to the tab it was typed in** (`send` carries `tabId`: the state post that
  shows a newly chosen tab is up to 40 ms behind the click), and **only if that tab still holds the
  chat it was typed for** once detection, which can take seconds, has ended. Otherwise it is kept
  as a "Not sent" notice: going ahead put a fresh chat's message into an old conversation from the
  history, or started a CLI for a tab that had closed, which nothing could show or stop (#368).
- **A closed tab's send still on its way saves its chat only if the history still has it**
  (`_closed`): close, delete from the history, and the late save wrote the chat back.
- **A send that fails before any turn begins gives its place in the queue back**, or the tab read
  as working — a confirmation to close it, a switch card warning of a reply to stop, a "Stopped."
  written on the way out.
- Escape answers the innermost question first: a close being confirmed, then the switch card, then
  any popup.
- **A message belongs to the tab it was typed in**: `_send` takes the tab before it waits for
  detection, so moving to another tab meanwhile does not send it there.
- The strip is never rebuilt (keyed, see above); the switch card is rebuilt only when what it
  shows changes, the rule #365 set for the agents panel. The empty close-confirm row is
  `display: none` while hidden — `.tab-confirm`'s own `display: flex` kept its padding on screen,
  a blank band under the tabs.

**Another agent for a conversation that has started is a question**, asked in a card above the
composer (`switchTo` in the state; the remembered agent waits for the answer):

| choice | what happens |
|---|---|
| New tab with Codex | a new tab; this one stays open and keeps working, agents included |
| Continue in Codex | this conversation is written out as Markdown (`chatTranscript`) to `.ai-browser/chat-<title>-<time>.md` — the report directory, ignored by git, refused through a symlink — and attached to the new tab's first message, telling the agent to read it and carry on. **With no local folder it goes in the message itself**, its newest 60 000 characters: the agents then work in the home directory, a temp file is outside it, and Claude Code asks before reading there — a question the chat answers no. This tab stays open. |
| Close this chat, start Codex | this tab closes, its turn and its agents stopped, and a new one takes its place; the card says what will be stopped |
| Cancel | nothing changes; the pill shows this tab's agent again |

It used to open a new chat silently, with a notice; that hid that the old conversation's agents
were still working, or had just been stopped. The transcript carries what the next agent needs
and nothing it can find itself: prompts, replies, and one line per tool — the command and its
exit code, the file read or edited, an agent with its report fenced. Thinking and notices stay
out. The two options that open a tab are disabled at the limit. The files are swept with the
reports (`chat-*.md` is in the sweep's name pattern); by then the agent has read the file.

### Tabs grouped by project

Asked for: tabs of several projects open at once read as one long list. Each conversation's
summary carries `project: { id, name }` (`tabProject` in [src/chat/chatProject.ts](../../src/chat/chatProject.ts)):
the tab's working folder, or for a separate copy its GitHub repository, so every copy of one
repository is one project; the home directory is `home`. **The id is a hash, never the path** —
`tabs` is a `shared` field and goes to Chrome and the website. The view groups them
([preview-src/tabProjects.ts](../../preview-src/tabProjects.ts), leaf, under test): projects in the order
their first tab appears, tabs in their strip order inside, terminals after; two folders of one
name are numbered. Nothing changes while only one project is open.

- **Narrow strip: a thin project bar above the tabs** (`projectBar`, `renderProjectBar`): All, then
  each project — folder icon, name, tab count, how many tabs are thinking (`status: 'working'`)
  as a blue number and how many are unread as a green one, a dot for waiting / failed (asked for:
  numbers, not a loader). Names are shown whole while the bar has room and shrink only when it runs
  out, longest first, down to four letters; the chosen chip never shrinks. A project out of view with unread
  results or a question glows (`.calls`). Choosing one shows only its tabs (`.project-hidden`,
  outside the strip's layout and the `+N` count) and, if the tab in front is elsewhere, brings forward its
  waiting, then unread, then failed, then last-used tab (`tabForProject`). `projectHold` keeps the
  choice for 2 s while that selection travels.
- **The tab in front is always on show**: a tab brought forward from another project (history,
  the list, a new chat in another folder) moves the filter to its project. The choice and the
  folded headings are per device (`localStorage` `aiBrowser.chat.projectFilter` /
  `aiBrowser.chat.foldedProjects`); a project that closes resets the bar to All.
- **Wide drawer: a sticky heading per project** that folds its tabs (the tab in front stays); in
  the collapsed rail it is a divider with the folder and a dot when something calls. The heading is
  small (10px, uppercase) and sits 4px left of the row's edge; the tabs under it are indented 14px
  (`.tab-row.grouped`) with a faint guide line on their left (`::after`, not on a
  `.chrome-mirrored` tab, whose `::after` is the Chrome mark; `::before` is the drop mark).
  **Each heading sits in the DOM just before its group's first tab**, so Tab walks heading, tabs,
  next heading in the order they are drawn; every child of `.tab-row` also gets a CSS `order`
  (`renderProjectHeads`). `renderTabs` counts positions with `rowItems()`, the row's children
  **without** the headings — `tabRow.children[i]` would be shifted by them. Headings appended at the
  end were the first version, and keyboard focus then visited every tab before any heading. A
  heading is moved, never a tab, so no width transition is cut short. The tabs are in grouped
  order (`grouped.ordered`), so each group is contiguous.
- **The tab list (`+N`) groups by project** too, with the same marks on each heading; tabs of a
  project not on show are listed plainly (`.other-project`).
- **Each project's folder icon has a colour of its own, and only the folder icon** (asked for):
  `projectColors` (leaf) gives each open project a slot of twelve hues (`.pc-0` … `.pc-11` in
  `chat.css`, lighter on dark themes, darker on light). The first choice is a hash of the id, so
  it reads as random; a slot another open project holds moves to the next free one, so no two
  open projects share a colour while there are twelve or fewer. The answer is kept per device
  (`localStorage` `aiBrowser.chat.projectColors`, closed projects too, up to 64), so a project
  keeps its colour while others open and close; a remembered slot wins over the hash while it
  is free. Bar chip, wide heading, collapsed-rail divider and tab-list heading all use it.
- **Up to five empty chats** (asked for; `maxEmptyTabs` in `chatView.ts`): New Chat "here" and
  the strip's "+" open a new tab while fewer than five tabs of the surface have nothing sent from
  them. At five, the newest empty tab in the project of the tab beside which the new one would open
  (`_tabProjectId`, the same `tabProject` the strip groups by) is brought forward and flashed; with
  none in that project the press is refused through the status bar. A request for one agent
  (`newChat('here', agent)`: Connect, Open Chrome for an agent) still goes to that agent's empty
  chat in the project first, below the limit too. It was one empty chat per
  project before, and one for the whole view before that.
- **A host that switches projects itself sets `ChatHost.projectsInTitle`** (the HoverDeck desktop
  app, whose title bar holds the open projects): the chat then draws no project bar and no
  headings, and shows only the tabs of the project of the conversation in front, at any width.
  VS Code, Chrome and the website leave it unset, and nothing changes there.
- **Dragging a tab onto another project's tab** reorders it in the host's list, and it stays shown
  under its own project: the order is within a project.

Verified: the leaves under `npm test`, typecheck, and the bar, the list and the drawer in headless
Chrome against the built `chat.js`. **Not run inside VS Code yet.**

### The Workspaces panel: the chat's tabs by project, in the primary side bar

Asked for: a panel on the left listing the projects of the chat's tabs, filtering the chat on the
right. A tree view, `hoverdeck.chatWorkspaces`, in an activity bar container of its own
(`hoverdeckWorkspaces`, `media/workspaces-activity.svg`); the chat's title bar has a `$(list-tree)`
button (`hoverdeck.chat.showWorkspaces`, `navigation@0`) that opens it. Code:
[src/chat/workspacesTree.ts](../../src/chat/workspacesTree.ts) and the *Workspaces panel* methods of
`ChatViewProvider`. Decisions:

- **The container and the view are both titled "Workspaces"** (asked for). With one view in a
  container, VS Code titles the side bar `<container>: <view>` unless the two are equal, when it
  shows the word once; "HoverDeck Workspaces" read as "HOVERDECK WORKSPACES: WORKSPACES". Keep
  `viewsContainer.workspaces.title` and `view.workspaces.name` the same string.

- **A native `TreeView`, not a second webview**: hover buttons (`view/item/context`, `inline`),
  selection, keyboard and theming are VS Code's, and nothing is drawn over a browser tab (#10).
- **It shows the side bar chat's tabs only** (the provider registered in `extension.ts`); chat
  panels and windows are not listed.
- **The rows are the strip's own summaries** (`ChatTabSummary`), recorded in `_post`'s timer by
  `_noteWorkspaces` and fired to the tree only when they change (the `signal` left out) — a
  streaming reply posts every 40 ms and changes none of it. `requestWorkspaces` posts once when the
  panel is shown before the chat has posted anything.
- **All workspaces, then the projects beside it, then their chats** (two levels: an "All
  workspaces" row first, asked for in place of a "Workspaces" folder holding the projects).
  Choosing All workspaces clears the filter, a project sets it, a chat
  brings it forward (`hoverdeck.chat.workspaces.open`). The filter is the strip's own `projectFilter`:
  the host posts `projectFilter`, the view runs `chooseProject` and reports back with
  `projectFilterChanged` (editor-only in `commands.ts`, sent only where the control is on) whatever it
  ends at, so the panel's "Shown" mark is what the strip shows. **The filter now holds in the wide
  drawer too** (headings of other projects hidden), and the project bar shows there while a filter
  is on, so it can be undone from the chat.
- **+ on a project** (`newChatInProject`): a chat beside a tab of that project, taking its folder,
  copy and references; an empty chat of the project is brought forward instead, and the
  `maxEmptyTabs` limit refuses in the status bar. **× on a chat** posts `closeTabAsk`: the view
  closes it through the tab's own × (`closeFromStrip`), so a working, queued or pinned tab asks in
  its popover. **Asking never changes the tab in front** (`revealForQuestion`): choosing the tab's
  project selected one of its tabs and cleared its unread mark. In the narrow strip a tab hidden by
  the filter is off the strip and the question hangs from the +N button; in the wide drawer the
  filter is lifted (that selects nothing) and a folded group opened, or the question stood at the
  drawer's top left. **The title bar's + and the "All workspaces" row's + are
  `hoverdeck.chat.workspaces.newChatHere`, titled "New Chat"**: one command title is every
  surface's, and "New Chat in This Project" there named a project that was not there.
- **The panel's activity bar icon carries a badge: how many chats are thinking now** (asked for),
  `status: 'working'` summed over the side bar and every chat panel (`ChatViewProvider.thinkingChats`,
  recorded per surface in `_noteWorkspaces`, `onDidChangeThinking` static, a disposed surface drops out).
  It is the tree view's `badge`, which VS Code shows on the container's icon; waiting chats are not counted.
  Each surface counts at its own post, so a panel whose view is gone counts what it last posted.
  Not run inside VS Code yet.
- **A pinned chat's title is drawn in the chart yellow, with 📌 first in its description** (asked for). A tree label
  can only be coloured by a file decoration, so each chat row carries a `hoverdeck-workspaces:/tab/<id>` `resourceUri`
  and `registerFileDecorationProvider` answers `charts.yellow` for a pinned one, re-asked on every change.
- **The strip's terminals are listed** (asked for): one pinned to a chat of this surface under that chat (the chat
  row then expands), the rest in a "Terminals" group after the projects (`WorkspaceTabs.terminals`, composer
  terminals left out). A click brings it to the front (`selectTerminalById`); its × (`closeTerminal`) closes it,
  asking in a modal while it runs — a decision, so a modal and not the strip's inline question.
- **The chat (or terminal) in front is selected in the panel, a new one included** (asked for): `tabNode` builds
  the node from the summaries when the tree has not drawn the row yet, and a `reveal` that fails is tried again.
- **Collapse All / Expand All is one toggle in the title bar** (asked for), in place of the tree's built-in Collapse All,
  which can only collapse. Two commands (`hoverdeck.chat.workspaces.collapseAll` / `expandAll`) swapped by the
  `hoverdeck.workspacesCollapsed` context key. A tree item's expansion is kept by VS Code under its `id`, so the toggle
  gives every id a new generation suffix (`_id`, `#<n>`) and the expandable rows come back in the state asked for; rows
  added later open the same way. Not run inside VS Code yet.
- **With one project the "All workspaces" row is left out** (asked for): it would show the same
  chats as the folder below it.
- **Close All Chats in a project's context menu** (`hoverdeck.chat.workspaces.closeProject`, asked
  for) posts `closeTabsAsk` with that project's tabs; the view closes them as the strip's Close all
  chats does (`closeChats`), asking once under the first of them (`closingMany`) while any works,
  holds a queue or is pinned — its project put on show first when a filter hides it.
- **A row says what the chat does**: the icon (`loading~spin` green while thinking, a yellow bell
  while it waits for an answer, blue check unread, orange error, violet clock / amber hourglass for
  scheduled / queued messages) and the description ("2 agents · 1 scheduled"; `●` marks
  the chat in front, which is also revealed and selected while the panel is visible). **No word
  "Thinking" in the panel** (asked for: the spinner says it); the chat row's tooltip keeps it. The tooltip
  is a plain string: a title is the user's or a model's words.
- **A project row shows where it lives after its name** (asked for): `ChatViewProvider.projectPath`
  — the folder of a tab in it, `~`-shortened, or the GitHub repository of a separate copy. Read in
  the editor only; `ChatTabSummary.project` stays a hash, since the summary goes to Chrome and the website.
- **The strip marks queued and scheduled messages too** (asked for, for a tab not in front):
  `tabQueueBadge` — an amber hourglass with the count while messages wait for the turn's end, a
  violet clock once one is scheduled (the colours of their cards), in the tab, the tab list and the
  collapsed rail; `tabShown` carries `queued` and `scheduled`. The chat's own icon (`tabKindMark(status, t)`) turns
  into that clock or hourglass, in the same colour, while the tab is not working, waiting or
  failed — those statuses keep their icon, the badge still counts. `tabDrag.test.ts` lifts the two
  helpers with `fillTab` (#521).
- **Not run inside VS Code yet.**

### Asking another agent: a second opinion in a new tab

Asked for: a user who does not trust one agent's answer — a bug, the wrong design, a weak
review — asks another. A button beside every reply's copy button (`opinionButton`,
`comment-discussion`) opens a menu of every available agent and model; picking one
(`secondOpinion` → `_secondOpinion`) opens a **new tab** beside the conversation, in its folder,
with that agent and model, and sends it the question the reply answers. **One agent per press,
asked for**: another opinion is another press, another tab. Decisions, each with its reason:

- **A tab, not a background run** (asked which, and chosen): a second opinion is a conversation
  the user wants to continue — "why not B?", "go ahead" — and a tab has its own approvals,
  model, Stop and history. A toolbar-style background run would show only a report.
- **What is sent is the question, never the first answer**: the user entry above the reply
  (`at`, walked back from `index`), as the new tab's own message. The conversation *before* it
  goes along like "Continue in …" (`chatTranscript` of `entries.slice(0, at)`, written to
  `.ai-browser/` or inline without a folder); the first agent's answer does not — an opinion that
  has read the answer it is meant to check is not a second one. So the button works under every
  reply, a running turn's included. The prompt's own attachments are named, not carried (a sent
  chip keeps only its label).
- **The framing is an attachment** (`secondOpinionText`, leaf, tested): independent answer, the
  folder may already hold the first agent's edits, and **no file changes** — say what to change,
  and the user says "go ahead" in that tab. Two agents writing one folder at once is the failure
  it avoids.
- **The model is set the way the pills set it** (`_select` after `_addTab`): a fresh tab sends
  with the remembered agent and its model, so picking a model here also makes it that agent's
  remembered model — the same effect as choosing it in the model pill.
- The conversation's own agent and model are listed but disabled ("This conversation"). The tab
  is named `<agent>: <title>` so the opinions can be told apart in the strip. The tab limit
  refuses in the status bar, like New Chat.

Verified: the framing under `npm test`, the build and typecheck. **Not run inside VS Code yet.**
**Not built:** a council — several agents at once and a synthesis of their answers (designed in
conversation: review merged and verified, plans compared with their disagreements shown, a judge
not among the participants). This is its first, manual step.

### Sending during a turn: added to it, or queued after it

Asked for: Enter while an agent works adds the message to the running turn; **⌘Enter**
(Ctrl+Enter elsewhere), or the queue button beside Send — there only while a turn runs and the
box has something — holds it until the turn ends and sends it as a turn of its own. With nothing
running, both just send.

**Added to the turn.** Codex takes it at once (`turn/steer`), and its prompt goes into the
conversation then. Claude Code decides for itself (measured, see the turn queue under
[The design](chat-overview.md#the-design-and-where-each-part-came-from)): taken in at the next tool boundary, or
answered by a turn of its own after this one. So a Claude message is **shown below the
conversation as waiting** ("Waiting for the agent to take it in") and placed where it went in:
before the output that follows a tool's result, or at the start of its own turn (`autoTurn`), or,
failing both, where the conversation stands two seconds after the turn ended. Pushing it at once,
as the first version did, put the prompt in the middle of a reply still streaming, which then went
on below it. Measured with the real CLI in both shapes: after the first tool's result in one,
and the story whole, then the prompt, then its answer in the other.

**A waiting Claude message has an × too, and it withdraws rather than hides.** It is sent with
its own `uuid` (the `_waiting` id), and the × asks Claude Code to drop it from its command queue
(`cancel_async_message` with `message_uuid`, `ClaudeSession.withdraw`; the `unqueue` message,
so Chrome and the website get it unchanged). Measured on 2.1.312: withdrawn while a tool ran it
answered `cancelled: true` and never reached the model, and no turn of its own followed. Only on
`true` does it leave the chat; `false` means the running turn already has it — a notice says so
and it is placed as usual. **The × appears only once the running process has said it can**
(`ClaudeSession.canWithdraw`): each process is sent `cancel_async_message` for a fresh uuid as it
starts, and a supported subtype answers `success` with `cancelled: false` while an older CLI answers
`error: "Unsupported control request subtype: …"` (both measured on 2.1.312) — a capability asked of
the process, never guessed from its version. **Gemini, OpenCode and OpenRouter** hold a mid-turn message in their
own session queue (`_queue`), so their `withdraw` takes it out of it and resolves its send `false`
— certain, nothing is asked of the CLI. **Codex and Pi have none**: both put the message into the
running turn at once (`turn/steer`, Pi's `steer`); Codex 0.164's app-server has no request that
takes a steer back, and Pi's `clear_queue` clears every queued message, not one. Known, Claude only:
its send has already resolved delivered, so annotations attached to the withdrawn message are gone.

**The queue button is Send's own round button, in the theme's accent colour** (asked for:
`--vscode-button-background`), so the two read as one pair — Send adds the message to the turn,
the accent one holds it until the turn ends. It used to be a ghost button with a list icon.

**Queued.** Held in the tab (`ChatTab._queued`) with the attachments in the box at the time, shown
below the conversation ("Sent when this turn ends", with an × inside the message's own box, at its right and centred — `.pending-body` / `.pending-remove`, asked for: it used to sit small at the end of the note under the box), and sent by the
provider (`_drainQueues`) one at a time **half a second after** the tab is idle — no turn running,
none pending, no prompt waiting, no approval waiting. Not at the instant the turn ends: Claude Code
may start a turn of its own milliseconds later, and a send then would be taken into it. A queued
message carries only its own attachments (`_send`'s `only`), not what the box holds for the next.
**Stop is for everything the tab was going to do**: the queue does not go out after it, it comes
back into the message box (`restoreDraft`), attachments with it.

Both kinds are built like prompts, so a sent message's flight lands on its row.

**A queue belongs to the conversation it was typed for**, and each of these was a message sent
into the wrong one, or with nobody watching:
- **A tab letting go of its conversation gives the queue back to the box** (`_giveBackQueue`) —
  "Close this chat, start …", Clear conversation, Stop — rather than sending it into what the tab
  holds next: a message queued for Claude went out as the first message of the Codex chat that
  replaced it. Closing the tab drops it, and the close asks first, naming how many.
- **The drain checks the tab still holds the chat it was scheduled for**, and does nothing while
  there is no view — the view going stopped the tab's work, and a send then started a CLI nobody
  saw — resuming when the view says `ready`. Its timers are cleared on dispose.
- **A tab stays draining until its send has gone through**, and the queued message carries its own
  attachments (`_send`'s `given`): dequeued before a send that waited on detection, the next one
  went out right behind it, with the first one's chips.
- **⌘Enter is passed through and the host decides** whether there is anything to queue behind:
  for a moment after a turn ends the queue is still waiting to go out, and the webview, reading
  "not running", sent the new message straight past it.
- **A waiting Claude prompt goes into the chat before it is saved** on every way of letting go —
  closing the tab, the view, a replaced backend: the save came first, and the history lacked a
  message the resumed session had.

**A notice card (`.row.rich-notice`) is padded `7px 12px`**, less above and below than at the sides (asked for): the text's line height adds the rest, so the space reads even. Its time is drawn **outside** the card, under its bottom-right corner (`.rich-notice-time`, absolutely placed against the row, which keeps 22px of margin below for it; asked for). `preview-src/richSmoke.ts` checks both. A copy button at the card's bottom right, on hover (`corner-copy` in `richViews.ts`, asked for), copies the notice's text and reason only — not its time or its action buttons.

**Paste is a badge at the end of the chip row under the message box** (asked for; it used to take Send's place while the box was empty, and Send is plain Send/Stop again). `pasteChip` in `chat.ts`, `_composerClipboard` in `chatView.ts`, the reading in the leaf [src/chat/clipboardProbe.ts](../../src/chat/clipboardProbe.ts) (under test): a `chip chip-paste` with the clipboard-and-page SVG (`pasteGlyph`; codicons has no paste mark), drawn like a suggestion — dashed border, no fill (asked for) — after the suggestions, linked chats, pinned browser tabs, terminals and MCP pins. **It says what it would paste** (asked for): Paste text, Paste link, Paste image, Paste file / folder / N files / N items, set in place (`pasteChipLabel`). Shown whatever the box holds and whether or not a turn runs — so typing does not make it come and go and move the box; not while a file paste is being attached. Built once and moved to the row's end on each rebuild (#365); its `mousedown` is prevented so the caret stays in the box.
- **What it is** (`summarizeClipboard`): files copied from disk first — a Finder copy also carries the name as text and the icon as an image —, then an image when there is no text or the text is only its address (a browser's Copy image), then a single http(s) address as a link, then text. Text beside an image (spreadsheet cells and a picture of them) is text. **Formats nothing here can paste (a design tool's own) show no badge**: a button that does nothing is worse than none.
- **How the clipboard is read without load**: the text through `env.clipboard` (in process, every look); everything else through one short OS helper that only lists the formats and the file paths and asks `NSImage.canInitWithPasteboard` — nothing decoded (macOS JXA, ~45 ms; Windows PowerShell with Windows Forms, `-STA`; Linux `wl-paste --list-types` / xclip `TARGETS`). `ClipboardProber` (one for every chat surface) asks it again only when the text changed, the view asked for a fresh look (window or box focus, a copy or cut: `fresh`, at most every 1 s, 3 s on Windows), or the last answer is 8 s old (30 s on Windows); one question at a time. The view still peeks every 2.5 s while it has focus, which is a text read when nothing changed. Folders among the first eight paths are told by `stat`, **once per OS answer** (`clipboardFolders`, a `WeakMap` on the prober's answer, each `stat` bounded at 1.5 s): asked on every 2.5 s peek, a stalled mount held the badge. On Linux an image is offered only when `image/png` is: that is the one type `readClipboardImage` reads there. A paste of files takes the tab before the OS is asked and checks it still holds the chat after (`pasteClipboardAsLinks(chatId)`), or they landed in whichever tab was in front by then. Text pasted from the badge goes in through `insertIntoInput`, so ⌘Z takes it back (#588).
- **The hover card** asks `preview` on each opening (a fresh key `clipboard:N`): the first 600 code points of text, the file names (eight, then "… and N more"), or the image scaled to a longer side of 360 px as a PNG `data:` URL with its size beside it (`readClipboardImage(360)`; on Linux the PNG as it is, refused past 4 MB, and the card then says the image has no preview — it said "nothing on the clipboard can be pasted" beside a badge whose click pasted it).
- **A click** acts on what the clipboard holds then: text and links go in at the caret through `pasteAttachmentTokens` (so `[att:…]` markers become chips) or as plain text, refused past 1 000 000 characters; files are attached by path (`pasteClipboardAsLinks`, as Paste as Link to File); an image is read whole as PNG and attached like an image pasted into the box (`_attachPastedBytes`, shared with `_pasteFile`: saved under the project's `files`, sent as an image block), named `clipboard-<time>.png`. The press carries `chatId`, and the host acts only for the tab in front still holding it.
- Editor only (`machine` row in `commands.ts`): Chrome and the website have no badge. Measured on macOS against a named pasteboard (an image, two paths); **the Windows and Linux helpers have not run, and the badge has not been run inside VS Code yet.**

**The message box grows with its text up to half the chat's height, then scrolls** (asked for; it stopped at 200 px). `naturalInputMax` in `chat.ts`: the footer at most half the column, never under 120 px; `autosize` measures it before collapsing the box and sets `--input-max` on `.input-area`, which both CSS caps read (the pins' 32 px margin is already taken off, since it is part of the footer). The column's own height changing runs `autosize` again (`expandResize`, which ignores the footer growing with the text).

**An expand button at the end of the composer tab row stretches the message box further** (asked for; it was under the mic). The button is `expandInputButton`, after `composerMaximize`, with its look.
- **When it shows:** on the Chat tab, once the draft is three lines or more (`inputLines`, counted as visual lines, wraps included), or while stretched (`renderExpandInput`). Another composer tab hides it and shrinks the box back.
- **What it does:** the footer takes at most three quarters of the column (`expandedInputHeight`, `expandedShare`), so the end of the conversation stays in view. Both CSS caps are lifted (`.input-area.expanded`).
- **Typing while stretched does not re-measure the box** (`autosize`'s early branch). Collapsing it to `height: auto` on every keystroke let the thread take the room back for a moment, and the background (the thread, the pinned plan) flickered with each key.
- **What brings it back:** the same button, a send, or another conversation in front (`setInputExpanded(false)` in `send` and the draft switch).
- **Animation:** the box's height animates both ways over a quarter second (`animateInputHeight`, `.height-animating`, which also lifts `max-height`; none under reduced motion). While it runs, `autosize` and the `ResizeObserver` leave the height alone, and its end measures again.
- **The thread's scroll:** saved before the stretch and held at every frame while the thread grows back — but only when the button shrinks it. A send leaves the thread to `followAfterSend`, and a switch to another conversation shrinks the box at once, after the new draft is in, and leaves the thread to `renderThread` (`thread: 'leave'`): held to the old position, the new chat's thread took the old chat's scroll, and a send flickered between the old place and the end.
- **The shrink starts from the height on screen**: `from` is read before `.expanded` comes off, or
  the old `--input-max` clamps the box at once and it jumps before it animates.
- **`thread: 'leave'` lets go of a shrink still holding the thread** (`threadHoldGeneration`), even when
  the box is already shrunk: a switch to another chat within the quarter second otherwise showed the new
  chat at the old one's scroll, and saved that.
- **Known, left:** a draft typed under another composer tab is measured with that panel open, so back on
  Chat the box stays at 120 px until the next keystroke.
- **Tests:** `checkExpandInput` in `composerControlsSmoke.ts` checks it in headless Chrome (headless does not always advance a transition in its first frames, so it checks that the animation started, not its progress). Not run inside VS Code yet.

**The send-options chevron beside Send shows only where there is no hover** (`@media (hover: none)`,
`.ghost.round.send-options`): a pointer opens the send menu by hovering Send (or ↑/↓ on it), and
the chevron there pushed Send left in a 58 px slot — reported as a bug. A touch screen (the
Exchange website on a phone) cannot hover, so it keeps the chevron.

The composer tabs' underline is **one element**, `composerIndicator`, moved by `paintIndicator` in `preview-src/chat.ts` (asked for, so it slides instead of each tab fading its own). Three rules keep it honest: a switch passes `animate` so it animates from wherever it is now; a slow drag paints it part of the way to the neighbour with a short .12s transition (`setComposerPull`), and a step must **not** repaint the pull first, or the animation starts from the wrong place (`composerSwipeStep` takes it from the drag); and every change of tab order or visibility repaints it, since the tab's offset is what it is placed by. `.composer-tabs` has `position: relative` for that reason. Its shape is a capsule, 2px tall with both ends rounded (`border-radius: 999px`, asked for — a cap rounded on top only read as pointed at the foot; 3px was then asked to be a pixel thinner). The `ResizeObserver` on the row and its buttons repaints **animated**, never instantly: the active tab turns bold, which resizes the buttons right after a click or Alt+letter, and a snapping repaint there cancelled the slide `setComposerTab` had just started.

**A held slow pull is not reset by a pause** (asked for: pull it through): a trackpad sends no wheel events while the fingers rest, so the 200 ms gesture gap and the view's reset timer used to drop the pull mid-drag. A pull with something gathered keeps its axis and distance for `holdMs` (350 ms) of quiet, short on purpose so a released swipe puts the underline back under the active tab at once (asked for; a lifted finger and a resting one are both silence, so 350 ms is the compromise), and the view's repaint-to-rest timer waits `holdMs + 40`; only a longer silence, a flick's lockout, or a reversal lets go.

### Deferred messages 2.0: coloured cards, reordering, a send time

Asked for: the messages waiting for the agent should be easier to see, each kind with its own
colour and a cancel button, reorderable by drag and drop; a toolbar skill's first message should
choose Send now or Send later (later by default); and a message can be sent at a chosen time.

- **The waiting messages are cards** (`renderPendingSends` in `chat.ts`, `.prompt.pending-send`
  in `chat.css`), one colour per kind: **Send now** (`steer`, a message added to the running
  turn) `--pending-now` = `charts.blue`, **Send later** (`queue`) `--pending-later` =
  `charts.yellow`, **scheduled** (a queued message with `PendingSend.at`) `--pending-scheduled`
  = `charts.purple`. Each card has a badge naming its kind, a status line, and × to cancel
  (`unqueue`, or the withdraw of the section above for a Claude steer). The kind and status are
  `pendingKind` / `pendingStatus`. The card has no outline of its own (asked for): a faint tint
  of its colour, the badge in the colour. The grip is added only while two or more cards
  can be moved (asked for): a lone card, a steer or a skill's chained prompt starts its badge at
  the card's edge, with no empty slot.
- **Queued and scheduled cards can be reordered**: a grip and native drag, or Alt+↑ / Alt+↓ on a
  focused card (`wirePendingDrag`, `queueAction` `move` with `before`). Only `queue` items move
  — a steer is already the agent's, and a skill's chained prompts keep their order
  (`pendingMovable`). The box is not rebuilt while a card is dragged (#365's rule).
- **The send menu's Send later is offered whenever ⌘Enter would queue** (`queueBehind`): a turn
  running, a paused queue, or an unscheduled message still waiting. It used to ask `running` alone,
  so between two queued messages (the drain's half second, or a queue held by a turn that ended)
  the row was disabled while ⌘Enter, which the host decides, queued fine (reported). **It is the
  host's `_queue` test field for field**: the tab in front `busy` (a prompt not yet taken in,
  background agents still at work — the turn may have ended), any unscheduled pending send (a steer
  included, not only `queue`), or a paused queue. Asking `running` missed the turn that ended with
  agents still working, and the row stayed disabled while ⌘Enter queued (reported a second time).
- **Send now on a queued card** (`queueAction` `sendNow`) moves it into the running turn as a
  steer, or sends it at once when the tab is idle. A background toolbar run waiting in the queue
  can be sent now but not scheduled.
- **A send time.** The send menu has **Schedule…**, and a queued card has a clock: both open the
  view's own picker (`openSchedulePicker`) — presets (in 15 / 30 minutes, 1 / 2 hours, this
  evening while it is at least 2½ h ahead, tomorrow morning, Monday morning from a Friday or a
  weekend; `schedulePresets` in the leaf `preview-src/sendSchedule.ts`), a `datetime-local` field,
  and on a scheduled card "Send when this turn ends instead" (`unschedule`). A time in the past,
  more than a year ahead, or an impossible date (`parseLocalInput` refuses 31 Feb) is refused in
  the view, and a preset's time is counted again at the click (a picker left open does not make
  "In 15 minutes" mean "now"). The host only bounds it (`validSendTime` in
  `chromeChatProtocol.ts`: a whole number of epoch ms, under a year ahead); a time that has
  passed by the time it arrives is due and goes as a queued message does — the same as a
  message whose time passed during a reload. A background toolbar run is refused a time by
  the host too (`scheduleQueued`), since it is not saved with the open tabs.
- **When the limit frees up** (asked for: "send when the short limit resets, or the long one, or
  when 90 % is free", simply). A section of the same picker (`limitSection` in `chat.ts`), first
  when any limit is 80 % used or more, else after the times: a row per plan limit still to reset
  ("When the 5-hour limit resets · 97% used · 14:41", `limitResets`) and "When [90]% of the
  limit is free" with the number typed in (kept per device, `hoverdeck.chat.freePercent`;
  `whenFree`). **Both are times, not conditions polled**: a limit's use only drops at its reset,
  so "N % free" is the latest reset among the limits used past `100 − N`, and "free now" just
  queues it for the turn's end. A minute's margin is added (`limitMarginMs`, written twice — in
  `sendSchedule.ts` and `usageAlert.ts`) so the provider has turned over first. It goes to the
  host as an ordinary schedule plus `until` (`SendUntil`: `{ reset: label }` or `{ free: N }`,
  checked by `readSendUntil`, saved with the open tabs), which the card and the Prompts tab show
  ("When the weekly limit resets · Mon 09:01 · in 3 days"). **When it comes due, a `free` wait is
  asked again** (`ChatTab._settleLimitWaits` → `TabHost.limitWait` → `limitWaitUntil` over the
  agent's current limits): a limit that filled up meanwhile moves it to that limit's reset. The
  agent is the tab's selection (`limitWait(tab, …)` → `_selection(tab).agent`), never `chat.agent`,
  which in a tab nothing was sent from is still the agent it was created with — the pill may say
  Codex while the re-check read Claude's limits. A
  `reset` wait is not asked again — past its time the figures are the next period's, and waiting
  for their reset would wait a whole period. The limits are the tab in front's agent's
  (`state.usage.windows`); with none known yet the section says to open `U`. A limit that names
  no reset time cannot be waited for and the row says so. **A reason that does not read is dropped,
  never the message**: `readChromeChatCommand` keeps the send or the schedule and leaves `until` out
  (a limit name is the CLI's — a Codex `limitName` or a model's display name — so its length is
  bounded at 200 only to keep the card readable); it used to refuse the whole Chrome or website send.
  The percent box steps from `min="0"` (the browser counts `step` from `min`; from 1 the arrows went
  91, 96 and never reached 100), and a limit row whose reset passed while the picker stood open
  disables itself and says so instead of ignoring the click. **Not run inside VS Code yet.**
- **The picker is drawn like the keep-awake popup** (asked for: "borrow from keep awake"):
  `paramsPopup` gets the `sched-form` class (`openAbove`'s `form`, cleared by `closePopups` like
  `repo-form`), 320 px, no padding. A sticky hero (`.sched-hero`: an icon in a ring, "Send later /
  Choose when", or for a card "Scheduled / 03:26 / in 1 h 30 min" in the scheduled purple, and the
  **Unschedule** pill — `.sched-clear`, keep-awake's "Turn off" shape); "In a while" as four chips
  (number, unit, the time under them); "Later" (evening, tomorrow, Monday) and the limits as
  grouped cards with tinted icons (`schedCard`; a limit's tone by its use, the chosen `until` marked
  `selected`), the `%` typed inside the free card's label; a date of one's own folded behind
  **Pick a date and time** (`schedCustomOpen` keeps it between openings, open at once for a card
  with a plain time). Purple (`--sched-tone`) is the accent because it is the scheduled card's
  colour. Every time choice keeps the `sched-preset` class the smoke test counts. There is no
  global `.primary` style, so the two Schedule buttons are styled here (`.sched-set`,
  `.sched-free-go`) — the old picker's were plain text. Checked in headless Chrome with a dark
  theme stub; the bootstrap smoke itself fails before the picker on two older checks (composer
  height with pins, the send menu's row count), on HEAD as well.
- **How a scheduled message goes**: it is a queue item with `at`. `ChatTab._due` treats it as not
  ready until its time; `_armSchedule` sets one timer at the nearest time (capped at 6 h and
  re-armed, since `setTimeout` takes at most 2^31-1 ms) that only posts, and the provider's drain
  then sends it like any queued message — at its time if the tab is idle, else when the turn then
  running ends. Undue items are passed over, so a scheduled message never blocks a Send later
  behind it. VS Code has to be open: nothing sends while the extension host is gone, and the
  computer awake — keep-awake's "until the agents finish" (this tab or all tabs) and automatic
  mode hold it while a scheduled message waits (`holdsAwake`, see
  [Keeping the computer awake](chat-sound-awake-voice.md#keeping-the-computer-awake)); a timer hold does not.
- **Scheduled messages survive Stop and a reload.** `_giveBackQueue(tab, keepScheduled)` gives
  back only the unscheduled ones on Stop; the scheduled are saved with the open tabs
  (`openTabs.scheduled`, by chat id) and read back by `scheduledOf`, which checks every field.
  Attachment text and file paths are kept; image bytes are not, so a screenshot chip comes back
  as its label only.
- **Prompts lists them** under **Waiting to send** above the conversation's prompts, with the
  same colours; a click scrolls to the card.
- **A toolbar skill's first message** (`ToolbarSkill.firstSend`: `'now'`, or absent for the
  default, Send later) is a select in the skill editor, offered only when the result goes into the
  chat. Stored in `aiBrowser.chat.toolbarExtras` beside `toast` and `notify`, not on the skill:
  an older build rewrites the list without fields it does not know (#424). The right-click menu's
  **Run now** / **Run after this turn** still override it per press.
- **The Chrome side panel and the website** get the cards and the commands (`queueAction` is in
  the command table like `unqueue`).

Verified: the leaf under `npm test`, the cards, the drag and the picker in headless Chrome
against the built `chat.js` (`composerControlsSmoke.ts`). **Not run inside VS Code yet.**

### Drafts: a message put aside

Asked for: save the message in the box as a draft instead of sending it. **Save as draft** is the send menu's fourth row (hover Send) and **⌘/Ctrl+Shift+Enter** in the box; the Prompts tab has a **Drafts** section above "Waiting to send" with a *Save current message* button (disabled while the box is empty). A draft row takes the message into the box at the caret to edit (the draft leaves the list), **Send** (shown only while the box is empty and no turn runs) takes it in and sends it, 🗑 deletes it.

- **Webview-only, per device**: `localStorage` `hoverdeck.chat.drafts`, at most 50, read entry by entry (`readAttachmentText`; a bad entry is dropped). Shared by every chat of that device, not saved with a conversation, so the host, the protocol and the command table are untouched (Chrome and the website get it with the same `chat.js`).
- **Badges survive** the way the ↑ history's do: a draft is `AttachmentText` (`portableAttachmentText`), saving asks the host to retain the attachments (`rememberAttachments`), taking one back goes through `enterBadgedText` like a paste. A draft whose attachments the host no longer holds comes back as the badge's name.
- **Send waits for the badges** (`sendWhenReady`) as a recalled message does. Not run inside VS Code yet.

### Lists and links while composing

`preview-src/composerFormatting.ts` keeps list edits and link detection independent of the DOM. Enter continues `-`, `*`, `+`, `1.`, `1)` and letter (`a.`, `A)`, up to z) items. A marker needs its `.` or `)`: a bare `1 ` or `a ` is plain text and starts nothing (`composerFormatting.test.ts`). **Mandatory rule: an ordered list starts only at `1` or `a`/`A`, never at `2`, `3`, `b`, `c` …** (asked for; do not relax it — `composerListContinues`): `3. x` or `b) y` with no list above is a sentence — Enter sends it and a sent message shows it as text, not as an `<ol start=3>`; such an item counts only while it continues the same kind of list (number or letter case, and delimiter) at the same indent, blank lines and deeper items between skipped. Tab/Shift+Tab indent/outdent selected list lines and renumber a moved ordered item (`composerNumberAt`: a new nested list restarts at 1/a, an outdented item continues its parent list), empty items leave the list or return to their parent marker, and fenced code is left untouched. Enter outside a list keeps sending; the Send button and modified Enter remain available inside lists. Shift+Enter inserts a plain line break. User prompts render nested lists through `renderPromptText`, keeping inline attachment badges and link actions.

The input mirror highlights HTTP(S) and `www.` links through `markComposerText` without changing the underlying text or its widths. Link hit testing runs through the textarea: a click opens internally, ⌘/Ctrl+click opens externally, and right-click offers both browsers and Copy Link through `linkMenu`. Selecting or dragging text does not open it. A single-slash scheme such as `https:/google.com` is normalized only for navigation/copy; the typed text stays intact. The host's existing `openLink` scheme validation still owns navigation.

**Markdown is marked as it is typed, and drawn as Markdown once sent** (asked for).
[preview-src/markdownMarks.ts](../../preview-src/markdownMarks.ts) (leaf, under test) cuts the text into
segments carrying `md-*` classes and never changes a character: ATX headings `#`–`######`, `>`
quotes, ``` / ~~~ fences, inline code (a backtick run closed by one of the same length), `**`/`__`
bold, `*`/`_` italic (`_` only at word edges), `~~` strikethrough, with the syntax itself as
`md-mark`. Code takes no link or command marks. `markComposerText` takes the whole text's segments
and the piece's offset (`markAttachmentTokens` passes it), since a heading or a fence is a question
about the line, not about the piece between two badges.

- **In the box only what keeps every glyph's width**: colour, a tint behind code, a 0.35 px text
  shadow for weight, line-through, the syntax at 45 % — never a font size, weight, family, style,
  padding or margin, or the mirror leaves the textarea's caret (#601). Measured in headless Chrome:
  117 characters marked and plain, at most 0.1 px apart (the text-item rounding #601 names), no line
  breaking differently. Headings can therefore not be larger *in the box*.
- **In a sent prompt** (`renderPromptText`, per line, `fenced` for a line inside a fence) headings
  are sized and coloured as in a reply, code is mono on a tint, quotes carry the yellow edge, fences
  are mono blocks with their fence lines dimmed. A list's markers (`1.`, `-`, `a.`) are the replies' yellow, not bold. The syntax stays in the DOM, hidden
  (`.prompt-formatted .md-mark`), so `textContent` is the text sent — the send's flight matches a
  prompt by it — while a selection copied from the prompt leaves it out.
- Inline marks only on lines up to 4 000 characters and in at most 40 000 characters of one text
  (the box is read again on every keystroke). The emphasis pairing finds each closer by a binary
  search over positions found once (a scan per opener was quadratic: 20 lines of `*a ` took 1.5 s,
  now 40 take 32 ms). A web address keeps its `_` and `*` (emphasis cut out of one broke the link).
- **One fence rule** (`fenceOpen` / `fenceCloses`, and `quoteMarker`, exported from the leaf):
  `renderPromptText` had its own, looser one, so ```` ```js``` inline ```` opened a code block in the
  sent prompt that the box drew as inline code, and the rest of the message turned to code.
- **A quote or a code line of a sent prompt is wrapped whole** (`md-line md-line-quote` /
  `md-line-fence`) and the block style is on that wrapper. On the segment spans it stacked one
  full-width box per span — every quote with a word in bold was three boxes.
- **`withFileIcons` reaches into the marks** (not into the syntax spans), by the code rule inside
  inline code, or a path in a heading or a quote lost its icon.
- **Text in quotation marks is marked too** (`md-quoted`, asked for, not Markdown): `"…"`, `«…»`,
  `“…”`, `„…“`, and `'…'` / `‘…’` only at word edges, so `don't` opens nothing. The marks stay
  visible and inside the range; yellow on a pale yellow tint, darker on a light theme. Pairing is the
  emphasis's binary search, never inside code or a web address.
- **A heading in the box** is its level's colour, a 0.5 px faux bold and a faint band of its own
  colour: it still cannot be larger there.
- **A list item in the box shows that Enter continues the list** (asked for): its marker (`1.`, `-`,
  `a)`) takes the list colour, and nothing else — a gutter bar and a faux bold were tried and taken
  out on request; real padding is impossible, the textarea's caret would leave the mirror (#601).
  Which lines are items is the composer's own Enter rule (`composerListItem`,
  `composerListChecker`), passed in as `ListLine` (`composerListLine` in `chat.ts`), since the leaf
  may not import it; a marker counts once something follows it, or a bare `-` would already be a
  list.
- **Formatting keys in the box** (asked for): ⌘B bold, ⌘I italic, ⌘E code, ⌘K link (Ctrl
  elsewhere) — the skill editor's own edits from `markdownEdit.ts`, applied with `applyInputEdit`
  (`replaceInputUndoably`, so ⌘Z takes them back in one step). Prevented **and stopped**: the webview
  hands every key on to the workbench, where ⌘B toggles the side bar and ⌘K starts a chord — the same
  rule as the skill editor. And **a mark typed over a selection wraps it** (`wrapSelection`): `` ` ``,
  `*`, `_`, `~`, `"`, `«`, `(`, `[`, the selection kept so `*` twice makes it bold, a backtick over
  several lines making a fenced block. Nothing selected, Ctrl/⌘, Alt outside macOS (AltGr), or an IME
  composition (including its first key, `keyCode` 229, which reports `isComposing` false): the key is
  typed as usual. ⌘I uses `*` beside a letter or digit — `foo_bar_baz` is not emphasis — and `_`
  elsewhere. The listener sits before the palette's and after the badge
  keys', and steps aside for anything already prevented.

### Attachments

**A draft attachment is a token in the message text, `[@N label]`** (asked for, replacing the chip row above the box). `syncAttachmentTokens` in `chat.ts` inserts it at the caret, follows label changes, and removes the attachment when its token is deleted. The mirror and sent prompts share `markAttachmentTokens`, file/folder/type icons and capsule styling; invisible character slots reserve spacing so the textarea caret stays aligned. The icon is anchored at the end of its reserved prefix with a fixed 3 px gap before the label, even for multi-digit references; sent badges omit the unused remove-control space. Sent inline tokens replace duplicate attachment rows. Click opens the saved content; context menus copy, cut/delete drafts, or attach sent snapshots again. A badge naming a file or folder (`filePath`) also has **Reveal in Finder** (Reveal in File Explorer on Windows, Open Containing Folder elsewhere — `revealInOsLabel`, the Files tab's wording) in both menus: `openFile` with `reveal: true`, which runs `revealFileInOS`. The Chrome side panel has it too
(`openFile` is forwarded from Chrome, on the editor's machine), so `readChromeChatCommand` carries
`reveal` — dropped, the row opened the file in VS Code instead. The website refuses `openFile`.

**Every space inside a token is a no-break space** (`attachmentToken`): a plain space let the textarea break a line inside a badge, so the line's last badge lost its × to the next line. The parsers accept either, so drafts and history from before still read. A token goes in with a space before it only when it would touch the word before, and one after only when a word follows (`spacedToken`, also at the edges of a paste). A click on a sent badge opens it — a click is told from the end of a drag-selection by how far the pointer moved, never by the selection, since the badge is `user-select: all` and a plain press already selects it with the selection's ends in the prompt around it (testing "is the selection inside the badge" read every click as the reader selecting text, and nothing opened); a right press is `preventDefault`ed so it selects no word beside the badge, and a selection holding the badge is dropped (`dropSelectionOf`); its menu's **Insert into message** puts it at the caret. A token acts as one character for selection and editing. The textarea owns mouse dragging of whole badges, with a lightweight preview, Escape/outside-drop cancellation, and no dependence on native textarea drag initiation. Sent badges use native drag with the same rich payload; the textarea accepts it at the drop position. The remove control is hit-tested through the mirror and highlights on hover. **The box's badges are laid out by `layoutComposerBadges`** (after every `paintInput` and on the mirror's resize), and every change it makes is a net zero in the line's width, so the textarea's caret and wrapping stay where the mirror draws them: the capsule covers its own transparent `[` and `]` (a negative margin and the same padding on each side), so two badges, or a badge and a word, are one space apart — the first version left the `]` and the label's pull *outside* the capsule, a 5–17 px gap after each badge that varied with the reference — and a badge that opens a line starts at the line's left edge, the same 12 px as the pinned chips under it (asked for). The icon sits 5 px into the capsule (`left: calc(5px - var(--att-lead))`) and the label 21 px in (`badgeLabelOffset`): the transparent `@N` and the space after it are the textarea's own glyphs, so `@7` and `@25` reserve different widths; the label is drawn back by that difference with `position: relative` (`left`), which moves no glyph in the flow — never with a margin before it (#601). **The label's end is 22 px from the capsule's (`badgeCloseRoom`: a 5 px gap, the 14 px ×, 3 px)**: the room the drawn-back label leaves is taken in the flow before the × (`.att-token-close` `margin-left`, never positive) as far as that room needs, and given back after the badge (`.att-token-wrap` `margin-right`); short of it (text glued after the badge) the × is drawn smaller (`.compact`) — about a pixel for `@1`–`@9`, a digit's width for `@10` on. Giving all of it back before the × (the first version) left a 7–14 px hole between the label and the × (reported). **The × is drawn on the closing `]` (`.att-token-x`), not on the reserved slot before it**: a badge longer than the line is broken by the textarea wherever it overflows, often inside that slot, and an absolutely placed × in a split inline span landed on the wrong line, leaving an empty stub capsule on the next. The one-glyph `]` is never split; a badge split across lines is drawn as one capsule cut at the line edges (`.split`, `box-decoration-break: slice`), and `attachmentHit` tests the 18 px at its end. **A token is `[@N label···]`: one no-break space after the reference, three for the ×** (it was two and six, then one and five — `syncAttachmentTokens` rewrites an older draft's token to the new one, since it rewrites any token that differs from `attachmentToken(chip)`). **Outside the box a badge is one unbreakable `inline-flex` piece** exactly one line tall (`calc(1em * var(--line) - 2px)` plus 1 px margins) with `vertical-align: top`: as a plain inline span it split between its icon and its label across two lines, and any other alignment either lifted the line box or put its text off the words around it. A label longer than the line ends in an ellipsis. **Text written right against a badge gets a 3 px gap taken out of that side's transparent bracket** (`edgeGap`, `badgeEdgeGap`): the capsule's margin and padding on that side are shifted by the same amount, so they still sum to zero, and the × moves in with it (`--att-trail-gap`, which `attachmentHit` subtracts). Without it a word typed straight after `]`, or two badges together, touched the capsule and the × covered part of the next letter (reported). A badge that opens a line gets none on its left. **Outside the box a badge has 1 px of margin on each side**: its border is a `box-shadow`, outside its box, so a folded prompt's `overflow: hidden` cut the left border off every badge at a line's start, and two badges written together touched (reported). Sent badges keep the fixed 21 px slot (`.att-token-prefix` outside `.input-mirror`), whose `@N` is hidden with a negative `text-indent` — and the icon inside it resets that to 0, since `text-indent` is inherited and threw the icon out of the badge.

**Every attachment badge has one hover card** ([preview-src/attachmentHover.ts](../../preview-src/attachmentHover.ts), `attachmentHoverInfo` in `chat.ts`), asked for: the composer's badges (found through the textarea's own `mousemove` and `attachmentHit`, since the mirror takes no pointer), a sent or queued message's (`wireSentAttachment`), and the chips under the box (suggestions, the browser tab and terminals pinned to the chat, through `chipCard`). It replaces the native `title`, which a VS Code webview often does not show there (#365's sibling, met on the skill buttons) and which could hold no picture: the kind and its icon, the label whole, the path or address, a preview, and what a click, a drag and a right-click do. The ×'s own tip is `hoverTip`, "Remove …". **The preview** is the chip's `thumbnail` when it has one (a screenshot), else asked of the host once per attachment — `attachmentPreview` with `id` (and `entry` for a sent badge), answered straight to a ready view, never queued: a screenshot's or a pasted image's bytes, an image file read from disk (≤ 4 MB, as a `data:` URL; an SVG only ever goes into an `<img>`, where its scripts do not run), or the first 1 200 characters of a text — an element, a page, a selection, a text file (≤ 512 KB, refused when its first 8 KB hold a NUL). `_findAttachment` is the same lookup `_openAttachment` uses. **Editor-only** (`attachmentPreview: editor(…)`): Chrome and the website show the card with the thumbnail the chip carries and never post the request (`gate`). The view keeps the latest 40 previews. **Not run inside VS Code yet** — checked in headless Chrome against the built `chat.js` with a stub host. Browser/editor attachment suggestions live in toolbar menus; the row retains persistent terminal pins.

Copy/cut writes a portable `text/plain` marker (`[att:encoded-id|label]`) plus `application/x-ai-browser-attachments`, and asks the host to retain copied snapshots (`rememberAttachments`, editor-only, bounded to the 100 most recently copied items). Thus cut or sending the source does not destroy screenshot/page/selection clipboard content. The `att:` marker uses the stable attachment ID instead of a per-draft `@N`; it survives a text-only round trip through another application. `attachmentMarkers.ts` decodes these markers into the existing pending-reference flow. Sent-badge context copy and fully selected badges use the same format; Copy path remains a separate action. The host can also resolve IDs against saved attachments in currently loaded conversations when no clipboard snapshot remains. Copied annotations carry their saved text/image snapshot; live page bindings remain with the original chat and are stripped from copies. Paste reserves unused temporary references before input synchronization, then resolves them by request and chat ID; new chips wait for remapping even when state arrives first. Pending pastes disable Send. Replies for inactive chats do not edit the current draft. The host copies retained/live attachments or reconstructs a file/folder from its path; failures leave readable text.

**Badged text that leaves its draft travels as `AttachmentText`, and comes back through one door** ([src/chat/attachmentText.ts](../../src/chat/attachmentText.ts), leaf, under test). A token's `@N` means something only beside the draft it was written in, so the ↑ history used to store a sent message as plain text and a recalled badge was dead text that opened nothing (#567). Now:

- **Out**: `portableAttachmentText(text, chipOf)` keeps the text and, per token, the attachment it stood for (`PastedAttachment`: id, kind, label, path, icon), at most 50. The host's `_rememberInput` stores sent messages that way (`aiBrowser.chat.inputHistory` entries are strings for older ones, `AttachmentText` now; `inputHistory` posts carry `entries` beside the plain `items`), and Copy uses the same function for its rich clipboard data.
- **In**: `enterBadgedText(data, { request?, recall?, alsoUsed? })` in `chat.ts` is the only way badged text goes into the box — paste and ↑ both. `prepareAttachmentText` renumbers each token to a reference the box does not use (counting down from `@999999`), and a token with no attachment reads as its path or label. Each prepared badge is drawn at once as a **preview chip** (`previewChips`, keyed by chat and reference) built from the saved attachment, so it is live — icon, click, menu — before the host has made its copy; `chipOfToken` falls back to it, and `_openAttachment` finds the source by id through `_attachmentFinder` (clipboard snapshots, every surface's drafts, open chats' sent attachments, then the stored history). Previews go once the real chip arrives (`pastedAttachments`) or the token leaves the box.
- **↑ only shows; the first edit makes** (`recallShown`, `settleRecall`). Walking the history must not touch the draft, so while a recalled message is on show `syncAttachmentTokens` does nothing: the draft's chips stay, nothing is asked of the host, and ↓ gives the draft back exactly. The first edit, paste, transcript or Send settles it: the recalled badges are requested (`pasteAttachments`), and the draft from before the walk has its own tokens turned into `[att:id|label]` markers (with `rememberAttachments`), so the sync that follows can remove those chips without losing them — ↓ later brings them back as badges. Before this, sending a recalled message also sent every chip of the draft the walk started from. Send waits for the recalled badges to be made (`sendWhenReady`, then `sendWhenSettled` after each sync); another chat in front, a restored queue or a tab draft ends the recall (`endRecall`).

From the `+` menu, all held in the host until the message is sent: **Screenshot** is
`BrowserController.capture(false, userTab)` (the visible area, as the toolbar's Copy Screenshot
takes it) and goes to the agent as an image block — base64 for Claude, a `data:` URL for Codex;
**Element** is the Copy Element Markdown, through `pickElementContext`, which hands the picker
the tab explicitly; **Page address** is the URL and title (`pageTitle` + `plainInPrompt`, since
the title is page-chosen text going into a prompt), plus one line naming the tab by our id (`tabIdOf`) and how the `ai-browser` tools reach it — tools named by suffix (#144), a `browser_state` check before acting because caller pins and sharing override focus, `browser_select_tab` when needed (or a user assignment when sharing prevents selection), and a plain "the server is off" when it is not running (`_tabNote`); **Share page** starts with the same URL, title and MCP note but follows the selected browser tab while it remains in the draft; **the globe button attaches the tab it opens as a page address, and the chip follows it too** — the first `onDidOpenBrowserTab` within 15 s of the press goes to the chat tab it was pressed in (`_awaitOpenedPage`), and tracked attachments have their address, title and active-or-not rebuilt under the same chip id on `onDidChangeBrowserTabState` / `onDidChangeActiveBrowserTab` until the message is sent or the chip removed (`_livePages`, `_refreshLivePages`); `preserveAttachmentReference` carries the existing `@N` to each refreshed chip; closing the browser tab removes its tracked page chips from all chat drafts and refreshes the chat, and the panel opens no tab, so attaches nothing; **File…** and **Folder…** take several at once (the system dialog, `canSelectMany`; `_pickPaths`) and attach paths only, since both agents
read files themselves — a folder chip is a `file` chip whose label ends in `/`. The browser list — open tabs to take, Google Chrome, VS Code Browser — is the globe button's only (`browserMenuItems`), not repeated in "+" (asked for). Folder… is editor-only (`editorOnly` in `attachItems`): Chrome and the website upload files and cannot name a folder on the editor's machine; Chrome's File picker takes several files too. The terminal's Insert has the same Folder… row (`TerminalInsertKind` `folder`). **Both menus are grouped, in one order** (asked for; `menuGroups`): what is open now (the suggested file or selection; Insert's "Editor"), Files, Browser page — cheapest first: address, pinned tab, screenshot, element, recording —, Annotations, then Chats and terminals ("+" only). A group with nothing in it is left out, and `openMenu` moves a group heading off a row the surface hides onto the next one shown.

**What is open is offered, not attached** (asked for): the file in front whatever editor shows it — the text editor
(`activeTextEditor`, `file` scheme), else the active group's active tab (`frontTabFile`: a custom
editor such as an image or PDF preview, a notebook, a diff's modified side; asked for; when that
tab is a webview — the chat opened as an editor tab — the other groups' active tabs) — and the browser tab in front — only while the active editor
group's active tab *is* a browser editor (`tabGroups.activeTabGroup.activeTab` with no `input`,
which stays put while focus is in the chat), as a Share page; `userTab` alone kept offering a page
after the user had switched to a file appear as **suggestions** (`_suggestions`, `state.suggestions`).
**Each is a dashed chip with "+" in the row under the message box** (`suggestionNode`, `.chip.suggested`):
a click on "+" or the name posts `acceptSuggestion`. The toolbar says it too: the page lights the globe
green with "Pin current browser" first in its menu, and the file or selection lights the "+" green
(`has-suggestion`) with a green "Attach current file / selection" row in its menu (`suggested`).
The 0.9.9 inline badges moved suggestions into the toolbar menus only, and an open file then read as
"not offered at all" (asked for, twice): toolbar hints alone are not enough, the chip is the signal.
**Lines selected in that editor are offered instead of the file** (asked for): a `selection` chip
named `<file> · lines N–M` (`line N`, or `N selections` for several), built by `selectionAttachment`
— the same snapshot "Attach Selection to AI Browser Chat" takes, and the same label. Attached, it
carries `selectionKey` (the document and its ranges), so the same selection is not suggested
again. `onDidChangeTextEditorSelection` fires on every cursor move, so it posts the state only
when that key changes.
The **+** posts `acceptSuggestion`, and the host attaches what is open *now*, not what the chip
showed: a file through `fileAttachment` (the Explorer entry's text), a page through
`_makeAttachment('sharedPage')`, which follows its tab. A suggestion is left out while the tab in
front already holds it — the same file, or a live page chip on the same browser tab — so an
attached chip's **X** turns it back into a suggestion. **Every attached chip's X now leads**, where
the suggestion's + is, so the two read as one on/off control. The state is re-posted on
`onDidChangeActiveTextEditor`, `onDidChangeBrowserTabState` and `tabGroups.onDidChangeTabs` /
`onDidChangeTabGroups`; nothing is suggested where the chat
is blocked. A browser editor in front clears the file suggestion (`activeTextEditor` is `undefined`
there), and a focus in the chat view keeps it (the editor stays active).

VS Code Explorer's file/folder context menu and a file editor tab's context menu have **Attach to AI Browser Chat**
(`aiBrowser.chat.attachExplorerResources`). It accepts the Explorer's whole multi-selection,
deduplicates local file URIs, attaches files or folders to the active draft with an absolute path
and, when applicable, their path inside the conversation's project, then reveals and focuses the
chat. Missing entries are reported and skipped (`ChatViewProvider.attachExplorerResources`).
An editor selection has its own context entry, **Attach Selection to AI Browser Chat**
(`aiBrowser.chat.attachEditorSelection`), shown only for a non-empty selection. It snapshots all
non-empty cursors' selections with the document name and line ranges, JSON-quotes their text so it
stays data in the prompt, refuses more than 1 MB, attaches one `selection` chip, and reveals the chat.

**Files pasted into the message box are attached too** (`paste` in `chat.ts`,
`clipboardFiles.ts`; `_pasteFile` in `chatView.ts`, rules in `pastedFiles.ts`, leaf). A paste
that carries files is taken over: its plain text, if any, still goes into the box, and each file
is read in the view and posted as base64 with the tab and chat it was pasted into. Details that
matter:

- **The host checks everything the view sends**: the tab and chat must still match (a paste
  answered after the tab moved on is refused, #368's rule), the base64 must be canonical and
  decode to at most 64 MB (`pastedFileLimit`, checked in the view before reading too), and the
  name is reduced to a leaf with no control or reserved characters (`pastedFileName`, cut by
  code point, not by UTF-16 unit — #373 — and to 200 UTF-8 bytes, since the host adds a 37-byte
  UUID and a name is at most 255 bytes: 180 CJK characters failed with `ENAMETOOLONG`).
- **The file is written to `projects/<id>/files`** under the private root, exclusively, with a
  UUID prefix, and recorded for the cleanup panel. **Nothing sweeps these automatically**: the
  path is handed to the agent and may be read long after; they go with the panel's Clean
  project / Delete all, which protects the current draft's attachments. **Those are matched
  through `comparablePath`** (`temporaryFiles.ts`): on Windows `Uri.fsPath` lowercases the drive
  letter while paths built from `os.homedir()` keep it upper case, so a plain `===` never matched
  and the cleanup deleted the draft's own files. The file system there ignores case, so the
  whole path is folded, not only the drive letter.
- **The badge names the file and its size** (`pastedFileLabel`: `report.pdf · 4.3 KB`), for a
  copy, a link and Paste as Link to File alike (not a folder). It is part of the label, so of the
  token's text: a badge keeps 120 characters, and a longer name is shortened in the middle, its
  extension kept, so the cut never takes the size off.
- **PNG, JPEG, GIF and WebP go to the agent as an image block** as well as a path; any other
  type — SVG included — is a file the agent reads itself.
- Sending is held while a paste is still being attached, so a message cannot go out without
  the file it was written around.
- **Known and left:** an office application (Excel, Word, Numbers) copies a picture of the
  selection beside its text, and both are attached; a file over 64 MB *with no place on disk* is
  refused with a line above the box.

**A pasted file copied from disk can be attached as a link to it instead of a copy** (asked for: a
large file should not be read whole and stored twice). The webview's paste carries the bytes and
never the path, so the host reads the OS clipboard's own file paths
([src/chat/clipboardFilePaths.ts](../../src/chat/clipboardFilePaths.ts), leaf, under test): macOS JXA over
`NSPasteboard` (`readObjectsForClassesOptions` with `NSURL`, file URLs only, ~40 ms), Windows
`Clipboard.GetFileDropList()` in an STA PowerShell, Linux `wl-paste` / `xclip` `text/uri-list`.
Rules:

- **Every paste with files asks the host first** (`pastedFileLinks`, names and sizes only); the host
  matches each to a clipboard path **by name and size, each path once, and only when exactly one
  fits** (`matchPastedFiles`), and answers a token per match plus the mode. **Names are compared in
  NFC**: macOS returns paths decomposed (`e` + U+0301), and a plain comparison missed every accented
  name (caught by the test). The view never names a path: `attachPastedLink` hands back a token
  (ten minutes, at most 100), and the host re-stats the file before `fileAttachment` — the same chip
  and `Attached file: <path>` text as Explorer's Attach, its path in the badge's hover card.
- **`hoverdeck.chat.pastedFiles`** (`application`): `ask` (default) asks above the box for files
  over 1 MB (`pastedLinkThreshold`) — **Link to file** focused, Enter takes it, **Attach copy**,
  Escape or × leaves them out; smaller ones are copied as before. `link` links every file that has
  a place on disk, `copy` never asks. A file over 64 MB with a place on disk is linked without a
  question (a copy is refused anyway). A file with no place on disk (a screenshot, an image copied
  from a page) is always a copy.
- **"Paste as Link to File"** (`hoverdeck.chat.pasteAsLink`) is in VS Code's own context menu over
  the message box — `webview/context`, `when: webviewSection == 'hoverdeckComposer'`, from the
  textarea's `data-vscode-context`, so the native Cut/Copy/Paste stay beside it — and in the palette
  while a chat has focus. It attaches every file **and folder** on the clipboard by path to the tab
  in front of the focused chat surface, whatever the size and the setting.
- Editor only (`machine` rows in `commands.ts`, `canPasteHere()` in the view): on Chrome and the
  website the clipboard is another machine's, and a paste goes on as copies.
- **The question has an element of its own** (`pasteChoice`), never the status line: every paste
  rewrites that line at once, and a second paste while the question was up took its buttons away
  with the paste queue waiting on the answer — Send stayed disabled until the view reloaded. The
  focus moves to the question only if nothing was typed since the paste (the answer from the host
  can take a while, and Space or Enter would have chosen for the user).
- **A file in a folder macOS keeps VS Code out of** (Documents, Desktop, Downloads until allowed in
  Privacy & Security → Files and Folders) — reported as "a line with the file's name above the box,
  no badge". Three things answer it: a copy that cannot be read, or is over 64 MB, **becomes a link
  when the file has a place on disk** (the host never reads it); `localCandidates` keeps a path the
  OS refuses to `stat` (`EPERM`/`EACCES`) **without a size, matched by name alone**, and the link's
  attachment text tells the agent the file may be unreadable to it too; and a paste that arrives as
  **text that is nothing but file names** (`linkPastedFileNames`: no `/`, an extension, at most 50
  lines) asks the host with `namesOnly` and size -1 — if every name is a file on the OS clipboard,
  the names just pasted are taken out again (only if still where they landed) and become link
  badges, whatever the setting, since no copy is possible. Otherwise the error line names the
  folder, the privacy setting and Paste as Link to File.
- **Not run inside VS Code yet**, and Windows and Linux readers never run. Which of the two shapes
  a protected file takes in VS Code's webview (an unreadable `File`, or a name as text) is not
  measured; both are handled.

**Clicking a chip opens what it attaches**, as a tab of the active editor group, among the other
editors, and as a preview so the next chip reuses it — asked for. It opened `Beside` at first,
which split the editor area into a new group and read as a separate window:

- a file — the file itself; a conversation handed over to the other agent — its Markdown file;
- a screenshot — the PNG, written once per chip beside the screenshots (`savePng`, the private
  directory swept after a day) and opened in VS Code's image preview;
- an element, a page address, a conversation handed over without a folder — the text, as a
  **read-only, plain-text** document under the `ai-browser-attachment:` scheme (a content provider
  keyed by the chip's id; the label, made file-safe, is its name). An untitled document would ask
  to be saved when closed, for something that was only shown. **Plain text, not Markdown**: the
  text is page-written, and a Markdown editor turns `[x](command:…)` in an element's id into a
  link that runs a command on Cmd+click — the sink of #124 and #132, reached through an editor
  (#371). A restored editor whose chip is gone says so rather than opening empty, and a screenshot
  whose file the day's sweep removed is written again.

Chips in sent messages are labels only — the content is not kept — and do not open. **A voice
chip is the exception that is not one**: its transcript goes into the message's own text
(`Attachment.spoken`), so the chat and the history keep it — see
[Voice messages](chat-sound-awake-voice.md#voice-messages). Clicking a voice chip in the box opens the text the agent will
be given, as plain text, like an element's.

**Without the `browser` grant the page entries say so** — "Browser API not enabled — use Enable
Browser API in the status bar" — rather than "open a page first", which is what they said while
`userTab` and `hasOpenTabs`, both empty without the grant, were the only test: Recipe step 3's two
guards with two messages, for a state that is every fresh install's.

**A screenshot or an element pick needs the page on screen.** `userTab` can name a tab a file
has since covered (it remembers the last one focused), and acting on a page the user cannot see
is a pick waiting for a click they cannot make. The test is `LoginWatcher.tabInFront`'s: the
focused tab, or a browser editor visible in some group (`window.tabGroups` models no browser
input, so a visible tab with `input: undefined`), erring towards "visible". The page is named
before anything happens, in the pick's status bar title and in the screenshot's chip — #259's
condition for using `userTab` at all. The page address is attached from any tab, named on its chip.

**The tab is `browser.userTab`, never `activeBrowserTab`** — focus is in the chat view when `+` is
pressed, which is exactly the state where `activeBrowserTab` is `undefined` (#259, #334). That is
why `pickAndDeliver` grew a `preferred` tab.
