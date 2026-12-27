---
paths:
  - "src/browser/**"
  - "src/mcp/**"
  - "src/editor/**"
---

# HoverDeck reference: The tools: which tab they act on, sharing, frames, editor and chat tools

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The server is per window; the tools act on one tab, chosen per call

The token and port belong to the **workspace**, so "connecting" attaches an assistant to this
VS Code window rather than to a browser tab. Which tab a tool then drives is decided per call by
`BrowserController._resolveTab()`: **the tab selected by id, else the active browser tab, else
the one last used, else the most recently opened.**

**`browser_tabs` and `browser_select_tab` are what make more than one tab workable**, and the
first thing to know is that **the ids are ours.** `BrowserTab` in the proposal carries `url`,
`title`, `icon`, `startCDPSession()` and `close()` — no identity at all, and the extension host
keeps its own id private. So `_tabIds` mints `tab-<rnd>-1`, `tab-<rnd>-2`, … (a few random
characters per window, see #298; examples below drop them) keyed on the tab *object*,
which works only because that object is stable for the life of the tab (the host builds `value`
once and `update()` mutates fields in place). They are per window and per session, hence the
tool description telling a model to list before it selects: an id from an earlier conversation
means nothing.

A selection **outranks the focused editor**, which is the whole point — "work on this one" has
to survive the user reading a different page — and that is exactly why the user's own commands
do not go through `_resolveTab()`. `copyScreenshot` passes `browser.focusedTab`, so a toolbar
button always captures the tab in front of the person who pressed it, whatever an agent has
selected. `capture()` takes the tab as an argument for that reason, and returns the URL it
captured so the file name comes from the page in the image rather than from a second lookup that
could resolve differently. Keep any future user-facing command on the same side of that line.

A selection is dropped when its tab closes — falling back beats refusing every call until
something selects again — and `selection` in `browser_state` / `browser_tabs` is what reports
which of the two is in force.

`navigate` with `newTab` **selects** the tab it just opened, whether or not anything was
selected before, or the next tool would go back to the page the caller chose to leave. It has
to be explicit: the tab is opened with `preserveFocus`, so the *old* tab stays active and wins
the focused-tab branch, which sits above `_lastTab`. This was once guarded on a selection
already existing, and the symptom of that is worth recognising — the call reports `tab-2` and
every following tool acts on `tab-1`. The other way into the same branch, "no tab was open at
all", deliberately does *not* select: nothing was chosen, so the user's focus should still lead.

**`browser_fill` goes through the prototype's `value` setter, and a plain assignment is not
equivalent.** React replaces `value` on each controlled input with a setter that also updates its
own tracker of the last value; `el.value = x` goes through that, so the `input` event that
follows compares equal, `onChange` never runs, the next render restores the old value — and the
tool answered `filled input`. `HTMLInputElement.prototype`'s setter (and the `textarea` /
`select` ones) is the browser's own and leaves the tracker behind. Measured against React 19.2 in
the integrated browser: the old script left the state `[]` while reporting success, the new one
set it. The same change made the other shapes honest: a `select` with no such option and a
checkbox or radio (whose `value` is not whether it is ticked — `browser_click` is) are refused,
a contenteditable is filled with `insertText` so editors built on `beforeinput` see it, and a
value the field did not keep (`maxlength`, a `number` input) is reported rather than claimed.

**"Did not keep" means *unchanged*, not *different*.** The first version of that read-back
compared strictly and threw on any difference — after the events had fired — so a field that
*reshapes* its input (a phone mask turning `5551234` into `(555) 123-4`, an email input trimming
spaces, a colour input lowercasing) was reported as a failure on a form that was already filled,
and a model retrying it fired the handlers twice. It now fails only when the value is still what
it was before; a reshaped value is a success that says what the field now reads. And a
form-associated **custom element** (`sl-input`, `ion-input`, `md-outlined-text-field`) goes
through its own `value` setter, which is its contract: refusing anything that was not a native
field made those forms unfillable, since their inner input sits in a shadow root no selector can
reach. Both measured in the integrated browser, including a React-controlled masked input.
Breaks-silently #170.

**A field that emptied itself did not reshape anything.** A `number` input given `abc`, or a
`date` input given `12/31/2024`, sanitises its value to `''` — and when it had held something,
`''` was not "unchanged", so the tool answered "the field reformatted it and now reads "" over a
value the user had lost. A non-empty value that leaves the field empty is now a refusal that
names the format the input takes, and what the field held before is put back through the same
setter, with `input` and `change`. **Only for the types the browser sanitises to `''`** —
`number`, `date`, `datetime-local`, `month`, `week`, `time`. A text box that empties itself has
usually *taken* the value (a tag input turning `tag1,` into a chip), and refusing there put the
old text back over a fill the page had accepted. Measured in Chrome 153 (breaks-silently #312).

**Only a custom element takes the custom-element branch** — a tag with a hyphen. The branch
used to admit anything with a `value` property, and `<button>`, `<li>`, `<option>`, `<meter>`,
`<progress>`, `<data>` and `<output>` all have one, so a selector that missed the field by one
element answered "filled button" with nothing changed on screen. Measured in Chromium
(breaks-silently #210). And a **password** is never read back in the result or the refusal: the
field's value is the user's, not the page's.

One trap when testing it by hand: once anything has assigned through React's setter, its tracker
holds that value, so a correct fill of the *same* value afterwards reads as no change. Test on a
fresh page.

**`browser_snapshot` only ever hands out a selector that resolves back to the element it
describes**, checked in the page with the same `document.querySelector` call that `click` and
`fill` will make. Without that check the builder fell back to the bare tag name, so two
buttons with no `id` and no `name` were both reported as `button` — and since `querySelector`
returns the first match, an agent told to press Delete pressed Save, successfully and
silently. The order is unique `id`, then `tag[name=…]`, then a positional `:nth-of-type` path;
an element that cannot be addressed from `document` at all, such as one inside a shadow root,
is listed with no selector rather than with a wrong one.

**A field's value is never its label.** An input has no `innerText`, so the label chain used to
fall through to `el.value` and hand the model whatever the user had typed — a password included,
right beside `type: "password"`, measured in Chromium. Only a button-like input (`submit`,
`button`, `reset`) shows its value as its caption; any other field is listed with `filled: true`
and nothing of what it holds (breaks-silently #211).

**`vscode.window.activeBrowserTab` alone is not usable for this, and that was a real bug.** The
extension host sets it from `activeEditorPane?.input instanceof BrowserEditorInput` and nothing
else, so it is `undefined` the moment any other editor is focused — a file, a diff, a chat.
That is the normal thing for a user to do while an agent works, and until the fallback existed
every tool answered "No browser tab is open" for as long as a document had focus, while the
page sat there in plain sight. The memory is a plain field, revalidated against
`vscode.window.browserTabs` (tab objects are identity-stable, which `_sessionFor` already
relied on), so a closed tab is never handed out.

Pinning the controller to one tab **at connect time** was the other design, and it is now moot:
the selection is explicit, driven by the model when it needs it, rather than implied by which
tab happened to be focused when a config file was written. Describe the behaviour as "attached
to a VS Code window, acting on the selected browser tab, or on the one in front of the user".

**`browser_navigate` reuses that tab instead of opening one**, which is the whole reason the
resolution above matters. `openBrowserTab` is the only thing the `browser` proposal offers and
it always mints a new editor — `$openBrowserTab` generates a fresh id per call, so VS Code
cannot even collapse the results into one preview slot — and an agent navigating ten times left
ten tabs behind. So `navigate` drives the resolved tab with `Page.navigate` over the session it
already holds, and only calls `openBrowserTab` when there is no tab at all or the caller passes
`newTab: true`. Two things fall out of it, both wanted: the console stays attached across the
load, so the new page is captured from its first line, and the result reports `openedNewTab` so
the model knows which happened.

Three details in that path are load-bearing. The `Page.loadEventFired` listener is registered
**before** `Page.navigate` is sent, or a fast load fires it before anything is listening and the
wait runs to its full 15s for a page that is already there. A rejection carrying
`CDP session closed` is retried exactly once with a fresh session, because the host can drop a
session between two calls — narrow on purpose, so a genuine navigation failure still reports
itself rather than being attempted twice.

And **the wait only happens when `Page.navigate` reports a `loaderId`.** A same-document
navigation — `/docs` to `/docs#intro` — loads nothing and fires no load event, and CDP signals
it by omitting that field ("the previously committed loaderId would not change"). Waiting
unconditionally made every anchor change take the full 15s timeout and then answer correctly,
which is the worst shape a bug can have: right answer, absurd latency, nothing in the logs.
Measured against a stubbed CDP channel: 12 ms for the anchor, ~350 ms for a real load.

**Two other tab sources are not ours and cannot be fixed from here.** `aiBrowser.show` /
`api.open` / the external URI opener go through `workbench.action.browser.open`, which also
opens a new tab per call; it does accept an undocumented `{ url, reuseUrlFilter, openToSide }`
options object (glob-matched on authority and path, scheme compared only when the filter starts
with `scheme:`) that navigates a matching existing tab instead, but it is in no `.d.ts` and no
built-in extension uses it. And a page's own `window.open` / `target="_blank"` becomes a new
editor tab in the main process (`setWindowOpenHandler` → child view with `pinned: true`), which
`browser_click` reaches through `el.click()` like any other click.

### A chat owns the tabs its agent opens

Asked for: a tab an AI Browser chat's agent opens (`browser_navigate` with a new tab, or the
first page when none was open, from a caller with `chatId`) belongs to that chat
(`BrowserController._chatOwners`). Every other caller — another chat, Claude Code or Codex in a
terminal — does not see it in `browser_tabs`, is never resolved onto it (focused, last-used and
last-resort branches skip it), and is refused by `browser_select_tab` and by a `tabId` naming it
(`_ownedRefusal`). A tab the user opened has no owner and is free for everyone. The owning chat
works on its own tab before the one in front (`_resolveTab`), unless it pinned another. A user's
share outranks ownership, and the user's own commands carry no caller and are never refused.
In the browser menu a tab pinned to another chat is drawn orange (`MenuItem.warning`), its tooltip saying that chat's agent uses it too. A page pinned to this chat is offered by `@` in the message box ("Pinned pages", `attachmentItems`): pins are not draft attachments and have no `@N`, so it inserts the tab id the agent is given in the pinned-tabs context. The chat's **Access** composer tab lists every tab with Take / Make free (`tabAccess`, editor
only), who watches the conversation from Chrome or the website (`ChatStateSurfaces.watchers`,
the website's `viewerCount`), and its pinned terminals. Closing a chat tab frees its tabs
(`releaseChatTabs`); ownership is in memory and does not survive a reload. Not run inside VS Code
yet. The website's viewer count reaches the editor's Access tab only with the next state post.

### Giving a tab to an assistant

The user hands **one tab to one assistant**, and several assistants can be on the same tab.
`src/browser/shareRegistry.ts` owns the rules — a leaf with tests, no `vscode`, no CDP — and the
controller above it only resolves CDP sessions and drives the browser.

**The map runs assistant → tab, and the direction is the design.** Keyed the other way it would
be a set per tab, and "which tab does *this* call act on" — the only question a tool ever asks —
would need a scan. This way several assistants pointing at one page falls out for free, while
one assistant is never in two places at once.

Three levels of intent, resolved most specific first:

| level | who sets it | can the model release it |
|---|---|---|
| one conversation (`Mcp-Session-Id`) | the user | **no** |
| one assistant (`claude` / `codex` / `other`) | the user | **no** |
| every assistant with no tab of its own | the user | **no** |
| `_pins` — one per caller | the model, `browser_select_tab` | yes |
| automatic | focused → last used → most recently opened | n/a |

**A conversation is addressable but not identifiable**, which is why the UI assigns by
*assistant* today: `Mcp-Session-Id` is minted per `initialize`, so it changes on every restart,
and MCP carries no name or cwd to tell two Claude conversations apart — only "called 5s ago",
which `Check Connection` already reports. The registry takes session-scoped targets, so the day
that is worth exposing the rules are already in place.

**Who is calling is passed, not parked.** `Tool.run(args, caller)` and `dispatch(request, ctx,
caller)` carry it, and the field it replaced (`beginCall` / `endCall` around a single `_caller`)
could be cleared by a second overlapping call while the first was still running. That was
tolerable while it only decided a *label*; it decides which tab a call acts on now, and a tab is
not a label.

**Everything that was per window had to become per caller, and four things were missed** —
all found by review, all reproduced against a stubbed channel:

- **The model's own selection** (`browser_select_tab`) was a single field. Codex selecting a tab
  redirected *Claude's* next call to it, `browser_state` reported `selection: "selected"` to a
  caller that had selected nothing, and giving a tab to one assistant cleared the field for
  everybody — so an unrelated assistant silently changed page. It is `_pins`, keyed by
  `callerKey`.

  **Which pins an assignment clears is a rule, not a key.** An assignment outranks a selection,
  so a shadowed pin has to go — otherwise it resurrects a stale choice the moment the assignment
  is released. Deriving one key from the target was not the same thing: a Codex *conversation*
  keeps its pin under `session:<id>`, so giving Codex a tab deleted `kind:codex` and left the
  conversation's own pin behind, which it went straight back to as soon as the assignment was
  released — and "share with all assistants" cleared only `kind:other`. So each pin is asked
  where it resolves *now*, and the ones landing on the assignment just written are cleared: one
  rule for a conversation, an assistant and everybody, while a caller with a narrower assignment
  of its own keeps its selection. A pin therefore records the caller it belongs to, not just the
  tab.

  **And the fallback below it had to move with it.** `_lastTab` was written by `selectTab`, by
  `shareTab` and by `navigate`'s new-tab branch — one caller's choice recorded in a field every
  caller reads — so with no browser tab focused, which is the normal thing to do while an agent
  works, an unassigned caller fell through to it and got the page somebody else had chosen. The
  per-caller pin had fixed the level above and left this one window-wide. It now means only
  "the tab the user was last looking at", written where the user's own focus was seen and
  nowhere else. Reproduced both ways.
- **`Mcp-Session-Id` → assistant lived on the server instance** and was cleared on dispose, so
  anything that restarts the server (`aiBrowser.mcp.port`, the enabled setting) made every live
  conversation anonymous: `initialize` had happened against the old instance, the new one saw
  `other`, and an assistant that had been given a tab went back to following the user. The map
  belongs to the window, so `McpLifecycle` owns it and hands it in.
- **A closed tab was only cleaned up if it held an assignment.** Closing an ordinary tab — the
  common case — left its `TabSession` undisposed and still counting against the session limit,
  and kept the element picked on it keyed to a tab that no longer existed.
- **Usage was reported per tab, not per assignment.** Let Claude use a tab, then give the same
  tab to Codex, and Codex was immediately shown as "working" — suppressing the one hint that
  matters, that it has not picked the tab up and may need restarting. `usedByTarget` filters to
  the assignment's own assistant; the everyone assignment still reports everyone.

**Isolation has to hold on every path, and three of them missed it at first** — all found by
review, all reproduced:

- **`browser_screenshot` was calling `capture` with no caller.** With the caller now optional —
  that is how a command the *user* pressed is recognised — a missing argument read as "the user
  pressed this", so an assistant assigned one tab got a picture of whichever tab the person was
  focused on, and a paused one got a picture at all. Reproduced against an unrelated tab.
- **A paused caller was handed the whole tab list.** `browser_tabs` computed its visible set from
  "has an assignment", and a paused caller has none in that sense, so it fell through to every
  open tab — addresses, one-time links, query-string tokens — next to `selection: "paused"`.
  Paused now returns an empty list and withholds the count as well.
- **The picked element was one field for the window.** `browser_picked_element` handed whoever
  asked the context picked on the *other* assistant's page. It is a map keyed by tab now, read
  through the caller's own assignment, which also retires an invalidation that had to be
  remembered on every path that changed tabs.

**An assistant with a tab of its own sees no other.** `browser_tabs` returns that one tab and a
count of the rest, `browser_state` the same, and `browser_select_tab` refuses. Listing every
other tab was defensible while nothing could be selected — "they are context" — but a user who
gives one page to an assistant is bounding what it can see, and every other address in the
window (one-time links, tokens in a query string) is not part of that. An assistant with *no*
assignment still sees everything and follows the user: nothing has been bounded.

`browser_select_tab` was the only way to fix the tools on a tab, and it is called by the *model*
— so the user had no way to state the same thing, and without a selection every call followed
`activeBrowserTab`. Click into another page while an agent works and the agent went with you;
`browser_navigate` then drove the page you had just opened. A share sits above the focused
editor for that reason, and above the model's pin so it cannot be handed back.

**Connecting from a browser tab now shares that tab**, and this was a real report rather than a
refinement: "the agents go into the active tab, not the one I connected them to" — from someone
who had never pressed `Share Tab with Assistants`, because nothing led them to it. The wording is
what did it. "Connect Claude Code" reads as *connect it to what I am looking at*, while the
server has always belonged to the **window**, so without a share the tools followed whichever
tab was active — behaving exactly as designed and looking broken. Two changes, both in
`extension.ts` / `mcpSetup.ts`:

- a connect made while a browser tab is focused shares it, names the page in the confirmation,
  and tells the model in the pasted prompt (stated, not asked for — the paste stays a *check*,
  so it says "for when you do use them" rather than sending the model off to the page);
- a connect made from anywhere else — the setup case, where the config is written long before
  there is a page — shares nothing and says what the alternative is, naming the command.

The share entry in the status bar menu is also offered when it *cannot* act, for the same
reason: it used to be hidden whenever a browser tab was not focused, which is exactly when
somebody goes looking for it. Picking it runs the command, which explains what it needs.

**"Nothing is focused" and "no tab exists" are two different facts, and the menu used only
one.** Everything about giving a tab away was gated on `focusedTab`, so with **no browser tab
open at all** the menu still offered "Give a tab to an assistant" — and the connect rows still
read "Connect Claude Code *and share this tab*", naming a tab that did not exist. Reported as a
plain error, and it is one: a menu that offers to hand over something the window does not have.
So `hasOpenTabs` gates the section, and the connect labels carry the "and share this tab" half
only while something is focused — the command itself already shared whatever was focused and
nothing otherwise, so only the promise was wrong. The same conditional wording is in the
`Check Connection` report, whose buttons run those same commands, and it asks the controller
rather than re-deriving the focus rule: a second copy of `focusedTab` would drift, and drifting
reproduces exactly this mislabelling. The dropdown on the browser tab needs none of this: it
only renders while a browser tab is the active editor.

**A palette title cannot be conditional, so it has to be true in every state** — which is why
`command.connectClaudeCode.title` is plain `Connect Claude Code` again rather than
"… and Share This Tab". The manifest string is one string for every surface, including a window
with no browser tab in it, and a title that promises a share the command will not make is the
same defect one surface along. The sharing is said where it can be conditional: the status bar
label, the report's buttons, and the confirmation the command itself prints.

The trade-off is worth stating: someone who connects with a tab open now has a share they did
not ask for, and if that tab is closed the tools pause. That is visible — 🔗 in the status bar,
the row naming the page in that item's menu, and the confirmation naming `Stop Sharing Tab` — and
the alternative was a feature nobody found.

**A closed tab pauses the assistants that were on it, and nobody else.** A pin reverting to
automatic is right for a choice the model made; doing the same to the user's choice resumes work
on whatever happens to be focused, which is the failure this exists to prevent. So the
assignment moves to `lost` rather than being deleted — "the page you were given is gone" and
"you were never given one" are different answers, and deleting the entry would silently turn the
first into the second. The paused assistant answers `shareLostMessage`, which names *it*, while
every other assignment in the window carries on. **A paused caller does not fall through to a
broader assignment either**: resuming Claude on the page everybody else follows is undoing the
instruction just as thoroughly as resuming it on the focused tab.

**The pause ends when the last browser tab closes.** It exists so an assistant does not drift
onto *another* page nobody chose for it, and with no page open there is nothing to drift onto —
so `_loseTab` calls `releasePaused()` once no tab is left, and the assistant follows whatever
tab is opened next. Without that, closing the only tab after a Connect (which shares it) left
`AI Browser $(debug-pause)` yellow in a window with no browser at all, until somebody found
Stop Sharing Tab. The closing tab is filtered out of `browserTabs` explicitly rather than
trusting the host to have dropped it before the event fires, and the lazy detector in
`_resolveForCaller` asks the registry again after `_loseTab` rather than assuming "paused".
Breaks-silently #173.

**A command the user pressed carries no caller, and that is now the whole of the distinction.**
It used to be a `user` flag threaded through `_resolveTab` and `capture`, and forgetting it in
one branch was enough to answer a toolbar screenshot with "No browser tab is open" while another
tab sat in plain sight. With the rules in the registry there is nothing to forget: a paused
assignment belongs to one assistant, so it cannot spill onto a person who never had one.

**Two refusals, because the alternative is a silent no-op.** Under a share,
`browser_select_tab` cannot take effect and `navigate(newTab: true)` would open a tab that the
next tool ignores — the "reports `tab-2`, acts on `tab-1`" shape recorded above. Both throw and
say who can change it. Navigating *inside* the shared tab stays allowed: the share is on the
tab, not on the URL.

**Use means "this assistant has called something while holding the tab".** `_noteTabUse` runs
from `_requireTab`, and also from `state` and `tabs`, which resolve a tab without handing out a
session.

Those two used to be excluded, on the grounds that they answer without touching a page and a
marker lighting up on them would claim work on a tab nothing had opened. That was right while
the marker was a suffix in the page title, where 🤖 sat beside the site's own name and read as
"something is happening here". It is wrong now that the two states live in the status bar and
its menu ([Where a share is visible](#where-a-share-is-visible)), where the question they answer
is *"has this assistant picked the tools up, or does it need restarting?"* — and a
`browser_state` call settles that as conclusively as a click does. The connect prompt prescribes
exactly that call as the check, so with the old rule a check that **succeeded** still left 🔗 and
a menu row telling the user to restart a session that had just proved it works.

**Every `tools/call` is attributed, `other` when the client cannot be named.** The transport
passes `kind ?? 'other'`, and the fallback is the point: only `initialize` carries
`clientInfo.name`, so a client that does not echo the `Mcp-Session-Id` header back is anonymous
on every call after it. Gating attribution on a *recognised* client left the marker reading 🔗 —
"nobody has picked this up" — while that very client was driving the page, which is the one
thing the marker exists to tell apart.

**Moving a share is a transaction, and tool calls wait for it.** Sharing is several async steps
over the fields the tools read, and a call landing in the middle interfered with it in two ways
at once, both reproduced with a concurrent `browser_snapshot`:

- the call resolved the **new** tab, so `_sessionFor` dropped the session the transition was
  still using. While the marker existed this was the worse half — it stayed on the old tab with
  nothing able to remove it, since `stopSharing` only knows the current one. That half is gone
  with the marker ([Where a share is visible](#where-a-share-is-visible)); the dropped session
  still costs a console buffer;
- the call itself failed with `The browser session was replaced while it was opening` — an
  internal sentence handed to a model.

Three things fix it, and each covers a different part. (A fourth, `_clearIndicator`'s second route
to the page, went with the marker: it existed because a transition had page-side work to undo,
and `ShareIndicator.clear()` returned a boolean rather than covering its failure so that route
could be tried. Both symbols are deleted — do not go looking for them.)

- **`_transact` / `_settle`.** Transitions run in call order (two clicks on "Share this tab
  instead" cannot interleave), and every path that resolves a tab — `_withSession`, `navigate`,
  `capture`, `inspectElement`, `state`, `tabs`, `selectTab` — awaits `_settle()` first. Measured
  against a stubbed CDP channel: a snapshot fired during a switch now opens **no** extra session
  (one per tab) and answers on the new tab.
- **Eviction passes over a tab somebody is *using*, not only an assigned one.** "Least recently
  used" is really "least recently acquired" — `_touch` runs when a session is handed out, not
  while it works — so the longest-running call sat at the front of the queue: a
  `browser_wait_for` on a pinned tab was evicted by another assistant opening tabs and answered
  the model with the internal `CDP client disposed`. A pinned tab is claimed as well as an
  assigned one, and the tab whose session has *just arrived* is never the target: it is both the
  most recent and unassigned, so the spare search chose it and handed the opener a session that
  had already been disposed.
- **A session that arrives unwanted closes itself.** With one session per tab the only reasons
  are that the controller was disposed or the tab closed, both of which `_sessionFor` checks
  when the open lands — the retry, the token and the `_stillWanted` predicate that a single
  cached session needed are gone with the shape that needed them.

**The lazy loss of an assignment must refuse, not act.** Resolution is what *discovers* an
assigned tab that has gone — the only detector on a host that does not fire
`onDidCloseBrowserTab` — so a gate read before it can still be looking at an assignment this
very call is about to end. `navigate` is the one tool that *acts* rather than refusing, and in
that window it opened a brand-new tab at a model-chosen URL and reported `openedNewTab: true`
while every later call refused. It re-checks after resolving, and so does `_requireTab`, which
had been answering the worse refusal of the two: "No browser tab is open … call
`browser_navigate` with a URL first", an instruction to take the one action that bypassed the
pause.

**An assignment is written *before* the tab it moves off is cleaned**, and that order is
load-bearing: while the registry still named the old tab, a concurrent tool resolving it could
send `_sessionFor` down the arm-on-open path and re-mark the very tab being cleaned.

### Where a share is visible

An assistant driving a page in the background looks exactly like an assistant doing nothing, so
a share has to be visible somewhere. Two facts have to come across, and only the second one
means work is happening:

| | |
|---|---|
| 🔗 | given out, nobody has driven it yet |
| 🤖 | an assistant has driven it at least once |

Both live in the **workbench**, in two places that read as one indicator because they use the
same two glyphs:

- `$(globe) AI Browser 🔗` / `… 🤖` on the status bar item, or `… $(debug-pause)` with a warning
  background when a shared tab was closed and the tools are paused — the one share state that is
  waiting on the user. With more than one assignment the item counts them rather than listing
  them: a status bar is peripheral vision.
- the **Shared tabs** section at the foot of that item's menu, which names each assignment, the
  page it holds, and which of the two states it is in. The unused state is the one that needs
  words, and it gets them: *"Has this tab but has not called yet. It does not re-read its MCP
  config, so if it reports no browser tools, restart its session — the config is already
  correct."* That sentence is the entire diagnosis for the most common failure this feature has,
  and since the tab itself no longer says anything, this row is the only place it is stated.

**The tab itself is not marked, and writing into the page must not come back.** The marker used
to be a suffix on `document.title`, installed over CDP with
`Page.addScriptToEvaluateOnNewDocument` plus a `MutationObserver` to re-apply it — the editor
tab of a browser view is labelled from the page title, and nothing in the `browser` proposal
lets an extension decorate that tab. It was removed on request, and the reasons are worth
keeping because they are what a reader would otherwise rediscover as "the obvious place to show
this":

- **It was an edit to somebody else's live document to say something about our own state.** Two
  whole functions existed to undo it on the way out — `stripMarker` for every title the
  extension reports and `stripMarkerFromHtml` for `browser_html`, the one tool a model uses to
  *verify* a page — and every new call site was a fresh chance to miss one. Breaks-silently #30
  was filed twice for exactly that.
- **And the undo could not be made correct**, which is what ended it. `BrowserTab.title` is not
  `document.title`: VS Code composes it as `<title> (<url>)`. Measured on a shared tab, the API
  returned
  `'Picto ERP\u2009🔗🟦 (http://localhost:3000/en/auth/login)'` — our suffix in the **middle** of
  the string, where `stripMarker`, which takes a suffix off the end, cannot see it. So the marker
  reached the connect prompt, the tool results and the status bar tooltip with nothing able to
  remove it. Every fix for that is a second guess at a format the host is free to change.

A floating badge injected into the page was the *other* candidate and was rejected earlier, for
a related reason: it lands in every screenshot the agent takes and shows up in `browser_html` /
`browser_text` as page content that is not the page's. Both rejections are the same rule — the
page is not ours to annotate.

What is left in [src/browser/shareIndicator.ts](../../src/browser/shareIndicator.ts) is the reading half, and each
piece has its own reason to stay:

- `sharedMarker` / `inUseMarker`, because the status bar and the menu still show them;
- `stripMarkerFromHtml`, because `browser_html` serialises the page's own `<title>`, where such
  a suffix really does appear;
- `stripMarker` — but only usefully at the two sites that read `document.title` **in the page**.
  It matches a suffix, and the whole point of #147 is that `BrowserTab.title` carries ` (<url>)`
  *after* our glyphs, so on the nine sites fed that value it is a no-op wherever the host
  composes the string. Do not read its presence as protection for the legacy case;
- `legacyMarkerRemoval`, a one-line expression sent on every `TabSession.open`, which calls the
  old installer's `remove()` and disarms that observer. It is a **migration**: without it the
  last marker this extension ever wrote would be permanent, the code able to reach it being the
  code that was deleted. It needs no `Page.removeScriptToEvaluateOnNewDocument` — the old
  registration belonged to a CDP session that has since closed, and such a registration dies
  with its session. Delete both once no build that installed a marker is plausibly still
  running.

**`ShareRegistry.stateOf` became `isShared`** in the same change. It used to answer a
`TabShareState` — `used`, the assistant-specific owners, whether it was given to everyone —
because the title suffix was composed from exactly those facts. With the suffix gone every
caller asked only whether the result was `undefined`, and the status bar builds its own richer
view from `targetsFor` / `usedByTarget`. Returning a struct nobody destructures is the
`Tool.slowMs` mistake: a field with no consumer reads as a contract and is not one.

**`_transact` / `_settle` stay.** The gate was introduced because a tool call landing in the
middle of a share transition dropped the CDP session the marker cleanup was using, and that half
is gone — but the transition still rewrites the registry, `_pins` and `_sessions`, all of which
every tool reads, so ordering the transitions is still doing work. `bounded` and
`indicatorTimeoutMs` went with the marker: they existed only to keep an unresponsive page from
hanging the gate, and nothing inside a transition talks to a page any more.

**Usage belongs to the assignment, not to the tab.** It was a per-tab `_usedBy` cleared only
when the tab closed, so `stop` followed by a new `share` of the same tab to the same assistant —
typically done *because* its session lost the tools — read 🤖 "working" at once and hid the
restart hint. Each assignment now carries its own set, started empty by `share` and kept only
when the target is re-shared the tab it already holds (the no-op below). `noteUse` takes the
target the call resolved through, so only that assignment is marked. Breaks-silently #159.

**Re-sharing the tab that is already shared is still a no-op.** The toolbar entry sits in the
shared tab's own menu, so it is one click away, and clearing its usage there took the status bar
from 🤖 back to 🔗 and the menu row back to "has not picked it up yet" — advice for a broken
setup — while the assistants carried on working. The context key cannot express "this tab is the
shared one", so the menu keeps the entry (it is also how a share is *moved* from the toolbar)
and the transaction absorbs the repeat.

**`_shareTab` refuses a tab that has closed.** Its body can run after the click that queued it,
so the tab can be gone by its turn — and adopting it left the UI advertising a share on a tab
that no longer existed, with `tab-0` for an id, until some tool happened to resolve a tab. The
command reports the refusal through `refuse()`, never a toast.

**One CDP session per tab, not one per window** — `_sessions`. A single slot was tenable only
while the tools acted on one tab: with Claude on one page and Codex on another it would be
dropped and re-opened on every alternating call, which costs a handshake each time and, worse,
loses the **console** — capture only happens while something is attached, so a buffer thrown
away every other call reports an empty log for everything that mattered. That is the entire
reason a session is cached rather than opened per call, and the harness checks it: two
assistants, two tabs, each reading its own log.

The map also retires machinery rather than adding it. With a session per tab an arriving open is
only ever unwanted because the controller was disposed or the tab closed — never because
somebody asked for a different tab — so `_openToken`, `_stillWanted` and the bounded retry that
guarded "superseded while opening" are **gone**, along with the class of bug they existed for.

It is bounded at four, because a session is a live channel into a page and an agent can open tabs
all day. Eviction passes over a tab somebody is assigned to while any unassigned one remains:
throwing away the page an assistant is working on — and the console buffer that is the whole
reason the session is cached — to make room for a page nobody asked about is the wrong trade
every time.

**Eviction passes over a session that is *being used*, and that is counted rather than
inferred.** "Least recently used" is really "least recently **acquired**" — `_touch` runs when a
session is handed out, not while it works — so the longest-running call sat at the *front* of the
queue and was the first thing dropped when a fourth tab opened a session. The caller was then
answered with the internal `CDP client disposed`, the one error the code singles out as reading
to a model as a broken browser rather than as something to retry. An earlier round added pins to
`claimed` and fixed only the pinned instance: an assistant with **no** share and no selection is
the default state, not an edge case, and it was still evicted mid-call.

So every route to a session takes a hold for the length of the work (`_hold`, counted in
`_inFlight`), and `_withSession` became a **scope** rather than a hand-out —
`_withSession(caller, session => …)` — precisely so a new call site cannot opt out of the rule by
forgetting to release. It is released in a `finally`, so a page-side throw cannot leave a tab
claimed for the life of the window, and the release is idempotent, or a double `finally` would
drive the count negative and pin a tab out of the queue for good. The routes that do not go
through `_withSession` take their own: `_navigateInTab` (the longest hold there is — a load event
is waited for up to 15s), the direct `capture` path, and `_borrowSession`.

**The hold is taken before the open, not after it**, and the difference is a real race rather
than a nicety. `_sessionFor` resolves into a microtask, so another tab's open can run its own
`_evict` between the session being put in `_sessions` and the caller recording that it is using
it — at which point the tab reads as a spare and is dropped under the caller that just asked for
it. Holding first covers the open as well as the work, and a tab with no session yet is simply
never a candidate, so the early claim costs nothing.

**Being used is a hard constraint; being assigned is only a preference**, and collapsing the two
into one predicate was the same bug one step along. With one `claimed` test and a
`?? candidates[0]` fallback, four calls in flight left no spare — so the fallback dropped the
session of the *first* of them and the guard above it did nothing at all. The two differ in what
eviction costs: an assigned but idle tab loses its console buffer and reopens on its next call,
while a tab with work in flight loses the call itself. So the search is ordered — unassigned and
idle, then assigned and idle — and **never** returns a tab that is working.

**When every candidate is working, a new open queues for a slot rather than taking one.**
`_evict` cannot help there — it will not drop a session in use — so without this the count simply
drifted up with concurrency. `_awaitSlot` holds the open until `_hold`'s release frees a session
(`_notifySlots`, run after the sweep so a waiter sees the slot it freed) — and from
`_dropSession`, **whoever** freed it. Waking only from `_hold` and from an open settling missed
every other way capacity comes back: a tab closing, `navigate`'s `CDP session closed` retry, the
stale-cache branch. A queued open then sat there for its whole timeout with a usable slot in
front of it. The one exception is a drop `_tryReserve` itself causes, which is making the slot it
is about to take — `_reserving` suppresses that, or the reserver hands its own slot away and
drops a second session to replace it.

**The slot is *reserved*, not merely checked for, and that distinction is the whole mechanism.**
Asking "is there room?" and then opening was wrong in two ways at once, both reproduced against
the stubbed channel:

- `_notifySlots` wakes every waiter, and resolving a promise does not run its continuations
  before the next waiter is called — so all of them saw the *same* freed session and all of them
  went on to open. One release has to admit exactly one waiter.
- a check against `_sessions` alone is blind to opens already under way, so callers arriving
  together at a cold start all passed while the map was still empty: **six simultaneous calls
  opened six channels against a limit of four.**

`_tryReserve` closes both by counting `_reserved` alongside `_sessions` and taking the permit
synchronously, before anything awaits, so the second caller in the same turn already sees it.
**The permit is given back in the same turn the session lands**, beside `_sessions.set`, never on
a trailing `.finally` — that runs a microtask later, and for that tick the session is counted
twice, once as a reservation and once as itself, so a `_tryReserve` landing in the gap reads the
sum as one over and evicts a session that did not need to go. The `finally` remains only for the
paths that never got that far: the open failed, the tab closed under it, the controller was
disposed. `releaseSlot` is idempotent so the two cannot both fire. It also *makes* the room
rather than promising it — dropping a session the sweep would have given up — so what a caller is
handed is capacity that exists. `_evict` and `_tryReserve` share one `_evictableTab`, or capacity
could be taken under a rule the sweep would not have agreed with.

**The wait is bounded, and that is the half that matters.** A plain queue starves:
`browser_wait_for` takes its timeout from the caller and may hold a session for a minute, so four
of those would block every new tab for as long as they ran — and a tool call that hangs reads to
a model as a dead browser while its client's own timeout fires regardless. So `_slotWaitMs` (5s)
gives up waiting and opens anyway — but only as far as `_sessionOverflow`, one channel, which the
next release reclaims. **Granting unconditionally there was the bound removed exactly where it is
needed**: every waiter owns its own timer, so four busy sessions and N waiting calls opened
`4 + N` channels, and since each new tab is immediately in `_inFlight` nothing could evict them
until their work ended. Past the ceiling a call is refused instead, with something a model can
act on — the calls already running will finish, and a retry then finds a slot. An honest refusal
beats a limit that only holds while nothing is happening. The pathological case degrades to the
previous behaviour rather than to a hang — the same shape as `repairQueueWaitMs` and for the same
reason (item 122). Ordinary calls finish well inside it, so in practice the bound holds exactly.

`dispose` releases the queue (`_notifySlots` under `_disposed`), or a pending waiter's timer
holds the host's event loop for `_slotWaitMs` after the window is done with the controller.

**A one-off read still must not take a session that is in use** — `_borrowSession`. `capture`
with a tab named by the caller (the toolbar passes the one in front of the user) reuses that
tab's session if there is one and otherwise opens a throwaway, the same shape the element picker
uses; `capture` with no named tab is acting on the tools' own subject, so that one is cached —
routing every capture through the throwaway path quietly cost the console its priming.


### Frames: reading inside an iframe

Every page tool used to read **the page document and nothing else**, and the document stops at
each `<iframe>`. The report that led here was Claude Code on a SharePoint page holding a OneNote
notebook: `browser_text` and `browser_snapshot` returned SharePoint's scripts and no interface,
`browser_translate_read` found only the notebook's title, and the assistant concluded — correctly,
for the tools it had — that the content was out of reach. OneNote renders inside a frame from
`*.officeapps.live.com`, loaded by a form POST, so the frame has no address that could be opened
on its own either.

`browser_frames` lists the frames, and `browser_text`, `browser_html`, `browser_snapshot`,
`browser_click`, `browser_fill`, `browser_wait_for` and the new `browser_scroll` take a `frameId`.
**Absent means the page itself**, and a call without it reads exactly what it read before. Two
results do change shape on a page that has frames: `browser_text` (whole page) and
`browser_snapshot` add `frames` and `framesNote`, see below.

**A frame from another site is a target of its own, and the editor serves it.** Site isolation
puts such a frame in its own renderer. Nothing sent to the page's session reaches it, and the
page's `Page.getFrameTree` does not even list it. It shows up in `Target.getTargets` as type
`iframe`, with `parentFrameId` naming its parent. The editor's CDP proxy registers every target
it discovers for a view and answers `Target.getTargets` and `Target.attachToTarget` for them; its
own element picker attaches to `iframe` targets the same way (read in the shipped `mainImpl.js`,
VS Code 1.141). So `TabSession._attachFrame` attaches on the tab's existing channel and enables
Runtime there, and that session's own frame tree supplies the frame and anything nested in it.

**A frame is addressed as a session plus a context, never as a context id alone.** Context ids
are numbered per session: the page and a frame in another process both start at 1 (measured,
Chrome 153). `_frameContexts` maps a frame id to `{ sessionId, contextId }` from
`Runtime.executionContextCreated` (default world only) on every session of the tab. It is
subscribed before `Runtime.enable` for the reason the console is: the enable replays the
contexts that already exist.

**The frame id is CDP's**, and it is the right id to hand out. It stays the same across a frame's
navigations, including a move between processes. Measured: a cross-site frame navigated to the
page's own site kept its id, its target went away, and the next call found it in the page's
tree. A stale context (`Cannot find context with specified id`) is looked up once more before a
call fails. A dead frame session is dropped as well, or `_attachFrame` would keep handing it
back.

**What happens while a frame moves on is where every defect in the first version was.** A
review found five, and four of them sat in this window:

- **Forget the record that failed, never whatever is there now** (`forgetFrame(frameId, stale)`).
  A call sent just before a navigation fails with the old context id. By the time the failure
  arrives, the new document's context has usually been recorded in its place. Deleting by frame
  id threw that one away, and nothing reports an existing context twice. Measured: a click on a
  link inside a frame followed by `browser_wait_for` timed out on a page that had finished
  loading long before.
- **A frame in the tree with no context is between documents, not gone.** `frameScope` waits up
  to `frameContextWaitMs` for the context. Failing that, it says "still loading" in words
  `documentReplaced` recognises, so the wait's retry keeps going. "No frame has the id" is
  reserved for a frame no longer listed at all.
- **An ended frame session settles what was sent to it** (`CDPClient.failSession`, from
  `Target.detachedFromTarget`). The browser drops commands bound for a session that detaches,
  and only the channel closing settled them. Measured: a frame from another site navigating back
  to the page's own site (a 3-D Secure redirect, an OAuth return) left `browser_wait_for`
  waiting out its whole timeout over text that was already there. Every other frame-scoped tool
  has no host-side deadline, so it would have hung with its session hold kept. The editor's
  proxy forwards to Electron's debugger and rejects nothing on detach either.
- **An attach that does not complete is detached** (`_detachFrame`). That covers an enable that
  times out and an attach reply that lands after its own timeout. A busy frame answers the attach
  and not the enable, so each listing attached again: three `browser_frames` calls left three
  live sessions on the frame, each carrying its console.

The editor's proxy answers a send to a frame session it has already dropped with `Session not
found: <id>`, so `frameContextGone` matches that too.

Smaller decisions:

- **The console stays the page's.** An attached frame has Runtime enabled and its messages
  arrive on the same channel, so `TabSession` compares the event's session id (`_fromPage`). An
  embedded widget's chatter would otherwise fill the 200-line buffer. Frames in the page's own
  process were already captured before this change and still are. `CDPClient.on` passes the
  session id for exactly this.
- **Discoverability is half the fix.** `browser_text` (whole page, no selector) and
  `browser_snapshot` without a `frameId` add `frames` and `framesNote` when the page has any.
  `frameHint` makes two calls and attaches to nothing. With no frames the result keeps its old
  shape, a plain string for `browser_text`. The server instructions carry one sentence too.
- **Attaching is bounded:** a listing connects at most `maxFrameSessions` (24) frames from other
  processes per tab, and each CDP step gets `frameAttachTimeoutMs`. A frame that could not be
  reached is still listed, with `readable: false`, and the note names the three reasons: still
  loading, not answering, or past the limit. **A frame named by id is connected even past the
  limit** (`frames(wanted)`). Otherwise the 25th frame of an ad-heavy page was reported as
  removed while `browser_frames` was listing it. So the limit bounds what one *listing* connects
  to, not what a tab holds: a frame named by id stays attached until its target goes. **Every
  listing walks the tree of every attached frame**, not only the ones it reached itself, or a
  frame nested inside a named frame past the limit was readable by an id no listing handed out
  (#332). `readable` is read from the recorded contexts, never assumed.
- **`browser_scroll`'s `by` and `to` are refused when malformed, and so is both at once.**
  Absent means "scroll by the default", so reading `"by": "-500"` or `"to": "end"` as absent
  scrolled *down* and answered success: #210 in a new tool. `numberArgument` (a leaf, tested) does
  for numbers what `textArgument` does for text: a plainly numeric string is converted, anything
  else refused. `scrollEdge` takes only an edge.
- **`browser_scroll` exists because a frame's first screen is all a screenshot shows.** With no
  selector it scrolls the document if the document scrolls, and otherwise the largest scrolling
  element: an application shell keeps its body fixed and scrolls a panel. It runs on
  `_onScrollGate`, or a full-page capture's scroll-to-top-and-back would undo it.
- **Every guard applies inside a frame unchanged:** `refuseValueProbe` on every selector,
  `redactSecretValues` on the markup, the secret-field rules in `browser_fill`. A frame is part
  of the tab the user shared. The rule already written for screenshots holds: sharing a tab is
  sharing what that tab can show.

Verified by loading the compiled controller against a stubbed `vscode` whose tab bridges to
headless Chrome 153, with `Target.getTargets` narrowed to that tab the way the proxy narrows it.
Tested this way: a same-origin `srcdoc` frame, a cross-site frame and a frame nested inside it;
`snapshot`, `click`, `fill` and redacted `html` in the cross-site frame; the value-probe refusal;
`scroll` finding an inner panel and reporting `atBottom`; `waitFor` for text inserted later; the
console without the frame's messages; a frame navigating within its site; and one moving into
the page's process. After the review, also: a click on a link in the frame followed at once by
`browser_wait_for`, which resolved when the slow next page arrived (about 800 ms, three runs); a
wait surviving the frame's move back to the page's site (469 ms, previously the full timeout); a
busy frame listed three times, leaving one live session instead of three; and 26 frames from
another site, 24 connected by the listing and the 25th read by its id. After the second review: a wait in a frame sandboxed without
`allow-scripts` found text its parent wrote in (about 1 s, previously a timeout); the deadline
held at deadline plus grace in a frame whose main thread was blocked; a cancellation ended a
wait in 402 ms; and a frame nested inside the 26th was listed and read once its parent had been
named. **Not measured inside VS Code itself.** The proxy reading above is from the
bundle, so check on a real OneNote or payment-form page after changing this.

**Not built:** `browser_ask_user_to_pick_element` and the Copy/Add Element commands still pick in the
page's own process only (`Overlay.setInspectMode` is per target). The translation tools do not
reach frames either, as their known limits say. There is no way to navigate a frame, on
purpose: `browser_navigate` refuses anything but http/https for the top page, and a frame
navigation would be a second door around that rule.

### The editor tools: `editor_*`

The server's agents work on code as much as on pages, and the editor is right beside the
browser. Five tools in [src/editor/editorTools.ts](../../src/editor/editorTools.ts), one `EditorTools`
per server instance:

| Tool | What it answers |
|---|---|
| `editor_context` | the active text editor — or, while a browser tab or the chat has focus, the one the user had last (`_last`, from `onDidChangeActiveTextEditor`), marked `focused: false` — with its cursor, the line it is on, the selection's text (cut at 20 000 characters), its errors and warnings, and the open files (the browser editor by its label, `tabGroups` having no input for it) |
| `editor_reveal` | opens a workspace file at a line or a range, selected, `preserveFocus` and as a preview |
| `editor_definition` | `vscode.executeDefinitionProvider` — what "Go to Definition" answers |
| `editor_references` | `vscode.executeReferenceProvider`, at most 100, with the total |
| `editor_symbols` | `vscode.executeWorkspaceSymbolProvider`, workspace files only, at most 100 |

Decisions, each with its reason:

- **A symbol is named by its text and its line, not by a column** (`symbolColumn`): a model
  counts columns badly and names reliably. A whole identifier wins over a substring
  (`userTab` in `userTabs`), and `occurrence` picks among repeats on one line. A symbol not on
  the line is refused with the line's text, so the model can correct itself.
- **Language features beat grep where it matters**: imports and re-exports, overloads, methods
  through an interface, two unrelated symbols of one name. `editor_symbols` exists because the
  other two need a starting position, and the model often has only a name.
- **A language that has never answered is asked again while it answers nothing**
  (`warmUpRetryMs`, up to ~25 s, the first call per language only). Measured in a fresh window:
  the TypeScript server answered its first definition request about 15 s after the file opened,
  and before that every provider returns an empty list — which read as "no definition". After a
  language has answered once, an empty answer is taken as it is.
- **Only workspace files**, resolved against each folder's own URI (so a remote window keeps
  its scheme) and, for local files, on real paths — a symlink leading out is refused. An agent's
  arguments can come from a page it read, and putting `~/.ssh/id_rsa` on screen during a screen
  share is a leak even with nothing written. Measured: `/etc/hosts` and `../../../../etc/hosts`
  refused. A definition or reference the language server finds *outside* (a library's `.d.ts`)
  is still reported by path, line and text — that text is public — marked `outsideWorkspace`.
  `editor_context` names an active file outside the workspace and reads nothing of it.
- **`editor_reveal` never covers the page being read.** When the active group shows a browser
  tab (`input === undefined`, the heuristic `browserTabVisible` uses), the file opens in another
  group showing a text editor, else beside. `preserveFocus`, so the user's typing is not taken.
- Every provider call is bounded (`providerTimeoutMs`, 20 s) with a sentence the model can act
  on. In the approval menu these tools are AI Browser's, as `mcp__ai-browser__*` always is.

Verified inside VS Code itself — an isolated instance (`--user-data-dir`, `--extensionTestsPath`
running the compiled module against this repository): the context with a selection, a definition
across files, three references (declaration, import, call), two symbols, a reveal, and the two
refusals above. Redo it that way after touching the module; `npm test` covers only `editorText`.

**Not built:** call hierarchy, hover/type information, rename, code actions. Hover would be the
next one worth having (a type without reading the file); rename and code actions change code,
which the agents already do through their own edit tools with the approval menu in front.

### The chat tools: `chat_*`

Asked for: the chat's state over MCP, and a few controls for its own agents — then, after
review, cut down to what is safe without machinery (asked for: "remove methods or limit what they
pass"). Seven tools in [src/mcp/chatTools.ts](../../src/mcp/chatTools.ts), answered by
`ChatViewProvider.mcpControl()` across every chat surface of the extension host:

| Tool | Who | What |
|---|---|---|
| `chat_state` | anyone with the token | every tab's status, agent, counts (agents, background skills, queued), whether its queue is paused, the keep-awake state; **title and last reply only for the caller's own tab** (`own: true`) |
| `chat_usage` | anyone | plan limits last reported per agent, credits; the caller's own context fill |
| `chat_agents` | the chat's own agents | their own tab's agents, newest first, at most 30, each with the **last paragraph it said, 600 characters at most** — never whole reports |
| `chat_keep_awake` | the chat's own agents | a timer (rounded up to the popup's choices), until the agents finish (`tab` = their own, or `window`), or off — **off for every surface** |
| `chat_hold_queue` / `chat_release_queue` | the chat's own agents | hold or release **their own** tab's queue |
| `chat_stop_agent` | the chat's own agents | one running agent or background skill run **of their own tab** |
| `chat_play_sound` | the chat's own agents | one of the 50 chat sounds (or the user's own), 1–5 times, in **their own** tab's surface |
| `chat_alert` | the chat's own agents | calls the user: a system notification (asked, so even with VS Code focused), a warning card in the conversation and a sound |
| `skill_list` / `skill_get` | anyone with the token | the toolbar's skills and workflows: names and one-line descriptions, then one skill whole (every step, parameters, routes) for the agent to follow itself — see below |

Decisions, each with its reason:

- **No tab id goes in or out.** An agent sees and acts on its own conversation only: stopping
  or pausing the one beside it is not something a card showing an opaque id lets the user
  judge, and other conversations' titles and replies are not the agent's to read.
- **"The chat's own agents" is a value minted in memory** (`src/core/chatCapability.ts`): the
  CLIs send it as `X-AI-Browser-Chat`, the server maps it back to a chat id. It used to be the
  chat id itself, which is in `workspaceState` and outlives the window, so any program could
  write the header. The value reaches a running Claude Code's `--mcp-config` file (0600), so it
  keeps out a caller with a token and no shell and a stale value from an earlier window — **not
  the user's own code with a shell**, which can `kill` a CLI anyway. Recording destinations
  (`caller.chatId`) go through the same mapping.
- **The four that act are their own approval category, "Chat control"** (`chatControlTools` in
  `agentProtocol.ts`, written twice, a test reading `chatTools.ts` holds the copies together),
  Ask unless set. Gemini's fallback recognises `chat_` names by the call id, and a Codex
  question whose tool name cannot be read is filed here too. **Claude Code is started with
  `--settings` holding `ask` rules for them**: its own rules run before it asks us, and a user's
  `allow` for `mcp__ai-browser` would otherwise run them with no card. An `ask` outranks an
  `allow` — measured on 2.1.301 with `--allowedTools`, and with `--setting-sources=user`. The terminal tools that
  type and the broker tools that act are in the same list: **a new acting tool of ours belongs there too**.
- **Pause holds the queue; it stops nothing** (`ChatTab.pause`, `readyForQueued`). A CLI has no
  pause, only Stop, and Stop plus "continue" would cut a turn mid-work. The turn running goes to
  its end; nothing queued — messages, a skill's next prompts, a skill queued for after the turn
  — goes out, and ⌘Enter on an idle paused tab queues rather than sends. The hold is said above
  the queue with a **Resume** button (`queuePaused`, `resumeQueue`); a new conversation in the tab
  clears it. **A paused queue does not hold "until the agents finish"** awake, or it would hold
  the computer for good. Background runs already going are not held.
- **Keep-awake uses the `SleepControl` of the caller's surface**, since `working(tabId)` looks at
  its own tabs; `chat_state` names any other surface holding the computer (`alsoHeldBy`).
- **Text is cut by code point** (`capAt`): a lone surrogate is refused by Codex's JSON reader.
- **Sounds and alerts travel in the tab summary, so they reach every surface showing the tab**
  (asked for: "everywhere possible"). `ChatViewProvider._signal` stores a `ChatTabSignal`
  (`id`, `at`, sound, repeat, alert title and text) under the tab and posts; `tabs` is `shared`,
  so the editor's view, Chrome and the website all see it, and each surface's `tabs` holds only
  its own tabs, so only the owning surface plays. The view (`agentSignals` in `chat.ts`) plays a
  signal it has not seen and that is under 60 s old — the first state only seeds what was seen, so
  a reload replays nothing. The editor's host shows the OS notification itself
  (`osNotify(…, asked = true)`); the website shows a browser `Notification`
  (`requireInteraction`, permission asked on the first press); **Chrome plays nothing**, leaving it
  to VS Code on the same machine, as it does for finish sounds. The alert's card is `chat_notify`'s
  warning card. **At most five a minute per tab**, refused past that with a sentence the model can
  act on. The tool answers whether a surface was there to play it (`played`). Both are on the
  no-card read list in `agentProtocol.ts` — the user's own Sound settings and Chat Settings → MCP
  govern them, not an approval. `chatToolSounds` repeats `chatSounds` (chatTools.ts may not value-
  import the protocol), held equal by `chatToolSounds.test.ts`, which reads the source as text.
- **`skill_list` / `skill_get` give the toolbar's skills to an agent** (asked for, modelled on VS Code Copilot's
  `skill` tool behind `chat.skillTool.enabled`, 1.147: names and descriptions to choose from, then the chosen skill's
  instructions loaded before the task). [src/chat/skillCatalog.ts](../../src/chat/skillCatalog.ts) (leaf, under test) shapes
  both answers; `mcpControl().skills` / `.skill` read `_toolbar()` (one `globalState`, every surface alike). **Read-only
  on purpose**: the agent follows the steps itself, in its conversation, so every command and edit meets its own
  approvals — a tool that *ran* a workflow would run its shell steps with no card. A chat agent sees only the skills
  offered to its agent (`skillOfferedTo`); a caller outside the chat sees them all. An unknown name answers with the
  names there are. Both are reads in `browserServerTools` (no card), and the `skills` group switches them off.
  **They also serve the built-in guides** (`guide-forms`, `guide-login`, `guide-iframes`, `guide-sites`,
  [src/mcp/browserGuides.ts](../../src/mcp/browserGuides.ts), leaf): listed first with `builtIn: true`, and `skill_get`
  looks a `guide-*` name up before the user's skills — see
  [Prompts, guides and structured results](#prompts-guides-structured-results-and-version-gating).
- **Chat Settings → MCP switches parts of the server off** (asked for: "not all, only some, like
  these alerts and sounds"). `src/mcp/mcpFeatures.ts` (leaf, under test) maps ten groups to tools
  — sounds, alerts, cards (`chat_notify`, `chat_progress`, `chat_update_plan`,
  `chat_present_result`, `chat_present_json`, `chat_cite`), keep-awake, chat control, recording,
  annotations, cookies, editor, skills; the browser, terminals and the chat's reads are not offered. The
  choice is `aiBrowser.mcp.disabledFeatures` (`application`, read with `inspect().globalValue`,
  the guards' rule: a workspace must not change what agents are offered), and
  `DispatchContext.toolOff` applies it at every request: `tools/list` leaves the tools out, and a
  call is refused with `featureOffMessage` before `run` — a client lists tools at session start,
  so the refusal is what makes a change take effect at once. The tab (`createMcpFeatureSettings`,
  `mcpFeatures` message with `load`/`set`, `_mcpFeatures` in `chatView.ts`) is editor-only in
  `commands.ts`; each switch writes the user setting at once, and a configuration change reposts
  to a ready view. `McpFeatureId` in `chatProtocol.ts` and the manifest's `enum` repeat the ids;
  `mcpFeatures.test.ts` holds the three equal. Add a group there, not a per-tool switch.

Verified: the category and the Gemini fallback under `npm test`; the compiled tools through
`dispatch` with a stubbed chat (reads and refusals for an outside caller, own-tab arguments, a
stray `tabId` ignored, the capability round trip). **Not run inside VS Code yet**: `mcpControl`
against live tabs, and the Resume row.

### Prompts, guides, structured results and version gating

Asked for, after studying MCPBrowser (github.com/cherchyk/MCPBrowser): everything it does that a
client can use, and nothing that weakens the security model. **Not taken, on purpose**: an
`execute_javascript` tool (a page-chosen instruction away from running anything in the page), an
`el.click()` fallback when the native click fails (#21's rule: a covered or disabled target is a
refusal, not something to click through), grouping tabs by domain, and HTML read with regular
expressions.

- **Protocol features follow the negotiated version** (`protocolFeatures`, `supports`,
  `listedTool` in `mcpProtocol.ts`, under test in `mcpPrompts.test.ts`): `annotations` from
  `2025-03-26` (carrying the tool's `title` there, since a top-level `title` does not exist yet),
  `title`, `outputSchema` and `structuredContent` from `2025-06-18`, `icons` from `2025-11-25`. A
  version that cannot be read counts as `defaultProtocolVersion`, never as the newest: a strict
  client refuses a listing with a field its schema does not have. The session's version is kept
  per `Mcp-Session-Id`.
- **Annotations and icons** come from [src/mcp/toolMeta.ts](../../src/mcp/toolMeta.ts) (leaf): one
  entry per tool, hints by kind (read, web, set, add, act…) and a codicon-style SVG per group as a
  `data:` URI. **Hints decide nothing here** — the approval menu files calls by `ourToolClass`,
  and terminal input needs its grant whatever `readOnlyHint` says. `toolMeta.test.ts` reads the
  tool files as text and fails on a tool with no entry, or an entry for a tool that is gone.
- **`structuredContent` only from a tool that declares `outputSchema`**, only for a client at
  `2025-06-18` or later, and only for a plain-object result; the text block is still sent beside
  it. Declared today: `browser_state`, `browser_tabs`, `chat_state`.
- **MCP prompts** (`prompts/list`, `prompts/get`, capability `prompts: { listChanged: false }`):
  `translate-page` (Translate Page's own prompt, language checked to one line), `fill-form`,
  `log-in`, `page-audit`, and one `skill_<name>` per toolbar skill the caller is offered (read at
  every request; a name outside `[a-z0-9_-]{1,64}` is skipped). [src/mcp/mcpPrompts.ts](../../src/mcp/mcpPrompts.ts)
  is a leaf: everything comes through `PromptPort`. **Page text goes through `plain`**
  (`plainInPrompt`, #154): a title is the page's choice and lands in text handed to an agent with
  shell tools. A prompt runs nothing — it becomes one user message. A test checks that every
  tool a prompt or a guide names is registered in `mcpServer.ts`, `chatTools.ts` or
  `terminalTools.ts`; renaming a tool fails it.
  **The page a prompt names follows the caller's rules** (`BrowserController.promptTab`): the
  tab shared with it (none while paused), a named `tabId` only if `_usableBy` it, else the tab its
  tools would act on. It used to take `userTab` or any named tab, so a prompt handed an assistant
  limited to one tab another tab's title, address and id (breaks-silently #585).
- **Progress over SSE** (`_progressStream` in `mcpServer.ts`): a `tools/call` whose client sent
  `_meta.progressToken` and accepts `text/event-stream` gets its answer as an event stream —
  opened lazily, at the first report, so every other call stays plain JSON. A `longRunning` tool
  (`browser_wait_for_login` and `browser_sign_in`) sends a heartbeat every few seconds; `progress` grows
  with every notification, as the spec asks.
- **Two sentences were added to the server instructions**: say what you are about to do and let the
  user confirm before an action with consequences they did not ask for in so many words (submit,
  buy, send, delete); and read a page again after changing it, since a selector from before may now
  name something else.

### Tool names say what the user asked for

A model picks a tool by matching the user's words against the names in a list of ~200, and reads
the server instructions before any description. Asked for after `browser_sign_in` (see
[Saved logins for agents](logins.md#saved-logins-for-agents-they-see-an-account-and-ask-for-a-sign-in-never-a-password)),
where an agent knew the fill tool existed and still did not call it. So, renamed (asked for,
2026-12-12):

| Was | Now | Why |
|---|---|---|
| `browser_text_segments` / `browser_replace_text` / `browser_restore_text` | `browser_translate_read` / `browser_translate_write` / `browser_translate_undo` | "translate this page" found nothing named translate, and `replace_text` read as a way to edit any page |
| `browser_inspect_element` | `browser_ask_user_to_pick_element` | "inspect the header" called it, and it blocked on a click nobody had been asked for |
| `browser_selected_element` | `browser_picked_element` | its pair |
| `chat_pause` / `chat_resume` | `chat_hold_queue` / `chat_release_queue` | "pause" read as "wait"; it holds the tab's message queue |

**A rename costs a user's approval rules**: a CLI permission naming `mcp__hoverdeck__browser_text_segments`
no longer matches, and the call is asked about again; the release that ships these names has to say
so in NEWS and the CHANGELOG (neither named the old tools before). The server instructions gained three lines: which reader to use
(`browser_snapshot` to act, `browser_text` to read, `browser_forms` for forms, `browser_html` last),
the translate loop, and where the guides are (`skill_get` with `guide-*`, left out while the
`skills` group is off). **`instructions` takes the same `toolOff` as `tools/list`**, and every
line that names a switchable tool follows it: sign-in (`logins`), the guides (`skills`), the
`editor_*` line (`editor`), and the chat line's controls (`chatControls`: keep-awake, the queue,
stopping an agent) — a sentence naming a tool that is not listed sends the agent to a refusal.
`browser_wait_for_login`'s timeout no longer says "do not sign in yourself", which forbade
`browser_sign_in`: an answer that stops an agent has to name the next call.

### Browser tools added with them

- **`browser_close_tab`** — by id, refused for a tab the user shared and for another
  conversation's tab (`_ownedRefusal`); answers with `nextSteps`.
- **`browser_forms` / `browser_fill_form`** — every form's fields with a resolving selector,
  label, type, required, options and `filled` — **never a value** (#211); protected fields
  (`isProtectedField`) are marked for the user. `browser_fill_form` fills in order, each like
  `browser_fill` (same React setter, same secret-field refusal), reports per field, never submits.
- **`browser_wait_for_login`** — waits while the *user* signs in: done when no visible password
  field remains or the named text/selector appears, across redirects and two-step pages;
  120 s by default, 600 s at most, `longRunning`.
- **`browser_wait_for` takes `ready: true`** (`_waitReady`): the element count and body text length
  unchanged for `readyQuietRounds` host-polled rounds (#331's rule — nothing loops in the page); a
  replaced document starts again.
- **`browser_html` takes `clean: true`** — `cleanHtml` in `secretGuards.ts`: comments, scripts,
  styles, `noscript`, `template`, `link`/`meta`, inline SVG insides, event handlers, inline styles
  and `data-*` gone, `data:` URLs shortened, secret values redacted. **It reads the markup with the
  redaction's tokenizer, never a regular expression** (#262, #505, #506): a `<` inside a comment or
  raw text is not a tag, and a quote opens a value only where HTML would read one.
- **`browser_text` takes `format: 'markdown'`** (`markdownFunctionDeclaration`): headings, lists,
  links, tables and code kept; form controls, scripts and hidden elements left out; at most 200 000
  characters. A page-side template literal, so no backticks inside it (the rule under [The four element commands](browser-toolbar.md#the-four-element-commands)).
- **The snapshot carries `scrollAreas`** (at most 10 scrolling elements with selector, label and
  position) **and `mainContent`** (the selector of the one visible `main` / `[role=main]` /
  `article`), in `nativeActions.ts`.
- **`nextSteps`** in results that change something (navigate, close, fill form, login wait): one
  or two sentences naming the tool to call next. Advice only; nothing reads it.
- Site recipes are the `guide-sites` guide, not code.

**Tests that build `chatTools.ts` with their own `require` map** (`linkedChatTools.test.ts`,
`visualizationIntegration.test.ts`) must list `./browserGuides` — #549 again; a missing entry throws
"Unexpected dependency". **Not run inside VS Code yet**: the prompts in Claude Code's slash menu,
SSE progress against a real client, and the four new browser tools on live pages.
