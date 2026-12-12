---
paths:
  - "src/**"
  - "preview-src/**"
---

# HoverDeck reference: A notification pauses the built-in browser

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### A notification pauses the built-in browser

The single worst bug this extension has shipped, and the mechanism is worth knowing before
adding any UI: **the browser editor is a native view laid over the workbench, so anything that
has to paint on top of it takes the live page away.**

`_refreshOverlayObscured` in the browser editor:

```js
const overlapping = this._overlayManager.getOverlappingOverlays(this._container);
const anyOverlay = overlapping.length > 0;
const isNotification = overlapping.some(o => o.type === OverlayType.Notification);
this._overlayPauseEl.classList.toggle('show-message', isNotification);
if (anyOverlay !== this._overlayObscured) { this._overlayObscured = anyOverlay; this._refresh(); }
```

`_refresh()` then swaps the running page for a screenshot, and when one of the overlapping
overlays is a notification toast the user additionally gets an overlay reading **"Paused due to
Notification — Dismiss the notification to continue using the browser."** (`nls` messages 8112
and 8113; they are indexed, so grepping the workbench bundle for the text finds nothing — search
`out/nls.messages.json` instead).

**What we were doing wrong:** element picking ran inside
`withProgress({ location: ProgressLocation.Notification, cancellable: true })`. That toast is up
for the *entire* pick — which is the one moment the user is looking at the page and clicking in
it. So every pick froze the page behind a "Paused" overlay that had to be dismissed before the
click could land. It read as a broken picker; it was our own progress notification.

**The rule now: a notification is for a refusal or a decision, never a confirmation.** Successes
go through `confirm()` in [src/core/notify.ts](../../src/core/notify.ts), which is
`window.setStatusBarMessage`. The status bar is part of the workbench layout rather than an
overlay, so none of the above applies to it.

- **Progress belongs in `ProgressLocation.Window`** — the status bar. It renders `$(icon)`
  syntax, which `Notification` does not, so the pick label carries `$(inspect)`.
- **`Window` has no cancel button** (`cancellable` is honoured for `Notification` only, per the
  `.d.ts`), and cancelling a pick is load-bearing. So the cancel affordance is a status bar
  button, `$(stop-circle) Cancel pick`, shown only while a pick runs. It drives `pendingPick`,
  the same token a superseding pick cancels — one cancellation path, already proven, rather than
  a second one to keep in step.
- **`aiBrowser.cancelElementPick` is deliberately not in `contributes.commands`.** It exists for
  that button; contributing it would put a palette entry there that is inert whenever no pick is
  running.
- **The pick has to be cancelled when its tab closes, and nothing does that for us.** A pick is a
  wait for `Overlay.inspectNodeRequested` on that tab's CDP session, and closing a browser editor
  does not close the session: `MainThreadBrowsers` disposes the editor input, which fires
  `$onDidCloseBrowserTab` and leaves `_cdpSessions` alone — the session group is only destroyed by
  `$closeCDPSession` or by the group service, so `BrowserCDPSession.onDidClose` never fires on this
  path. Read from the outside that is a `Cancel pick` button that stays in the status bar for the
  rest of the session with nothing behind it, and the `withProgress` title beside it. So
  `watchTabClose` in [src/elements/elementPicker.ts](../../src/elements/elementPicker.ts) cancels the token on
  `onDidCloseBrowserTab`, and on `onDidChangeActiveBrowserTab` re-checks membership of
  `browserTabs` — the same lazy detector `browserController` keeps for a host that does not fire
  the close event, and the picked tab is by construction the active one, so closing it changes
  which tab is active. The catch in `pickAndDeliver` tests `cts.token.isCancellationRequested` as
  well as `CancellationError`, or a pick cancelled part-way through its setup reports whatever the
  step it was in threw, as an error toast, about a page the user has just closed.
- **The startup nudge is gone.** A warning toast at activation could pause a browser tab that was
  restored with the window, and the pulsing status bar item says the same thing without ever
  painting over the page. Do not bring the notification back.

**What is still allowed to be a notification, and why.** Three paths keep theirs, knowingly:
the pick failing with an error, and the two assistant fall-backs ("Claude Code is not available,
so the report went to the clipboard"). Each reports that the thing the user asked for did **not**
happen, and each is rare; a paused page is an acceptable price for not losing that. The refusal
in a **remote** window is not among them: there it is every press, so it goes through `refuse()`,
and the Add entries are hidden in the first place (`canHandOver`). The modal in
`enableBrowserApi` is the same call — it asks a question, and blocking is the point. **And a
toolbar skill's own notifications**, its result shown "In a notification" or its "Notify when it
ends": asked for, per skill, and the editor says beside both choices that a notification pauses a
browser tab on screen — see [The toolbar of skills](chat-toolbar-workflows.md#the-toolbar-of-skills).

**The paste modal after Connect is a success that interrupts, and it is modal on purpose.** Translate
Page's "the prompt is on your clipboard" is the other, for the same reason, and "Copy Recording
Prompt for Claude Code / Codex" the third — it was a toast, which paused the tab it was pressed on.
Asked for explicitly: once the file is written and the prompt copied, the paste is the one step
left, and a status bar line was too easy to miss — the setup looked finished with nothing
checked. `askToPaste` in [src/mcp/mcpSetup.ts](../../src/mcp/mcpSetup.ts) shows "Paste into the Claude Code /
Codex chat to finish connecting to the browser." as `{ modal: true }`. A toast would stay up,
and keep the page behind it paused, until someone found and dismissed it; the modal goes with
the one click the user is making anyway. Keep it short: the details (the share, a leftover
duplicate, the Codex trust clause) stay in the status bar confirmation that goes up beside it.

**"Browser API not enabled" is not among them.** It was, and it kept the bug alive after the
progress notification was fixed: press an element command in an editor without the grant and the
refusal toast paused the very tab you were looking at. It now goes through `refuse()` to the
status bar, because in exactly that state the `Enable Browser API` button is already sitting
there — the toast added nothing but the pause. The lesson generalises: a refusal that the status
bar already offers a fix for does not need a notification at all.

**Nor are "No integrated browser tab is active" and the screenshot fall-backs.** The first is
reached with a browser tab visible in a split beside a focused file — `activeBrowserTab` is
`undefined` there, and the pause is geometric — so the toast paused the very page it told the
user to focus. The screenshot's "saved, but could not reach the clipboard" is not rare at all:
every press on a Linux box without `xclip`/`wl-copy` lands on it. Both go through `refuse()`, and
the screenshot's lost "Open" button is replaced by putting the file's path on the (text)
clipboard and in the message, since the text clipboard works when the image one does not.

**Except in a remote or web window, where the path is worse than nothing.** The file is on the
remote host and the text clipboard is the user's local one, so the path overwrote whatever they
had copied with something no local program can open — and that is the case that *always* falls
back. There the image is opened beside the page (`ViewColumn.Beside`, `preserveFocus`) through
the remote file system, which is what the old button did, and the clipboard is left alone.
Breaks-silently #169.

**And whatever does reach a notification body must not have been written by a page.** A body is
rendered as *linked text* and its links are opened with `allowCommands: true` — the mechanism
recorded under item 124 — so `[label](command:…)` anywhere in it is a button that runs a command
on one click. `versionShape` guards that sink for a value with a *shape*; a page title has none,
because the page chooses it outright, so `plainInNotification`
([src/core/notifyText.ts](../../src/core/notifyText.ts), leaf module, under test) neutralises it instead. It
drops `[` and `]` — without a label there is no link, whatever follows, so the rule does not
depend on which target schemes the renderer happens to accept — and caps the length, which is not
security but the fact that a notification is one line and a title can be thousands of characters.
It is applied in `scopeNote`, which names the shared page in four refusals; the label beside it is
ours (`targetName`) and is left alone, so the boundary stays visible. **`stripMarker` is not a
sanitiser** — it removes a 🔗/🤖 suffix an older build of this extension wrote into the page title
and nothing else, and reading it as one is how the page's title reached the toast in the first
place.
