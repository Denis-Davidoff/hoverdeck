---
paths:
  - "src/**/*nnotation*"
  - "src/browser/pageAnnotations*"
---

# HoverDeck reference: Page annotations

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Page annotations

**Add Annotation Marker** (`aiBrowser.annotatePage`, in the extension dropdown, and the toolbar's
repeat button once it is the last action) starts a one-element picker in the user's browser tab; Escape cancels. There is no
toolbar inside the page. Notes collapse to numbered circles. Their compact header contains
number, tag, copy (the whole annotation: note, element, selector and page —
`annotationClipboardText`; it copied the bare selector, which read as doing nothing), delete and add-marker ("+", starts picking another element; the note
collapses) icons, followed only by a text area. There is no collapse button: Escape and focus
leaving the note collapse it. Clicking the
number opens a ten-color palette; the stored color applies to the marker and card border.
Deletion from the icon requires a native VS Code confirmation; cancellation leaves host and page
unchanged. A note that is empty once trimmed is deleted without the question (asked for). MCP removal is a separate explicit tool action and does not open this user dialog.
Copy goes through the host clipboard; renderer requests must identify a stored annotation, not arbitrary
clipboard text. Creation requires trusted input events; no page text is used as HTML.

`PageAnnotations` owns a dedicated CDP channel per annotated tab. It uses a named isolated world
and filters binding events by session and execution context. `annotationScript.ts` draws a closed
Shadow DOM overlay, tracks scroll/layout, and excludes editable/form/script text from element
snippets. `annotationData.ts` bounds and validates renderer data (50 notes per URL, 2000 characters
per note). Host records are keyed by exact URL within a tab and restored after reload/SPA return;
they last until the tab or extension window closes, without disk persistence in this first version.
Numbers increase per tab and never shift when another note is removed. A live element reference
is retained while connected; only unique strong locators with matching tag/text may reattach.
After a reload a strong locator reattaches when it finds one element of the recorded tag; a
positional path also needs the same text (#509). What still does not resolve stays explicitly
unresolved (amber markers, stacked at the top right).

MCP tools `browser_annotations_add` (a CSS selector, a note, a colour name; checked by
`refuseValueProbe` like every selector tool), `browser_annotations_list` (offset/limit, maximum 10 notes per page),
`browser_annotations_get` (stable IDs, any URL of the tab), `browser_annotations_remove` (stable IDs), and `browser_annotations_clear` operate on the current
URL, through the existing named-tab/caller-sharing restrictions. Saved element context is marked
as untrusted page data and kept separate from note text. Inner iframe/shadow-root element picking
is not supported in this version. Reload initialization, closing during setup, invalid bindings,
clipboard isolation, editing, numbering, and removal have focused tests.

**A new annotation is attached to the AI Browser chat tab in front and bound to it** (asked for).
`PageAnnotations.onDidChange` reports each store change with the ids `created` and `removed`
(plain listeners, not an `EventEmitter`, so `pageAnnotations.test.ts` needs no vscode runtime);
`ChatViewProvider._onAnnotations` attaches a `kind: 'annotation'` chip (`comment` icon) to
`_active` for every created id and records the binding in `_annotationLinks`. Details:

- **The chip follows the note**: the page sends `change` on every keystroke, and the chip's label
  and text are rebuilt in place, keeping its `@N` (`preserveAttachmentReference`), as live page
  chips are. A click opens the whole text — note, element, ID — as a plain-text tab (#371).
- **Closing the chat tab deletes its annotations** (`_dropAnnotationsOf`, run from `_removeTab`:
  the × on the tab and deleting a chat from the history). The binding outlives the chip:
  removing it with × does not unbind it.
- **Sending a message deletes the annotations attached to it** (asked for:
  `_removeSentAnnotations`, after `ChatTab.send` reports the agent took it). `AgentSession.send`
  resolves whether the message reached the agent: both backends give a message up *without
  throwing* when the session is disposed or stopped before any turn begins — a Stop, Clear or
  the view closing during a cold Codex start — and reading only "did it throw" deleted the notes
  of a message no agent ever saw, the chat keeping just their 120-character labels (review
  finding). A failed or abandoned send keeps the markers. `browser_annotations_get`'s description
  says the same, rather than telling an agent to fetch a chat-attached annotation by its ID. The message carries the
  note and the element, so the marker has done its job; the store's `removed` then takes the
  chips other chat tabs hold and drops the links. The chip's prompt text says so and no longer
  points at `browser_annotations_get`, which would find nothing for an annotation already gone. `removeEverywhere` takes them off
  the overlay when on the page in front and out of the store for pages the tab has left.
- **An annotation deleted on the page, by MCP, or with its browser tab removes the chip**
  (`removed`; `close(tab)` reports every stored record as removed).
- Only ids *new to the store* are attached — a hydrate after navigation sends no `change`, and a
  `change` that merely edits never re-attaches. Nothing is attached while the chat is blocked.
- **The chat's "+" has *Add annotation…*** (`kind: 'annotation'` in `_makeAttachment`): it
  refuses a page not on screen, attaches every note already stored for the page in front to the
  chat tab it was pressed in (`annotationsOf` → `_attachAnnotation`, one chip per tab, skipped
  where that tab has one), then starts the picker; the new note arrives through `_onAnnotations`.
  An annotation can therefore have chips in several chat tabs (`chipIds`); only the first tab to
  take it binds it, and only closing that tab deletes it — or sending any message that carries one
  of its chips, from whichever tab (see the sending bullet above).
- **Add Annotation Marker is a repeatable action of the toolbar's primary button**: `annotate` in
  `ElementActionId`, the seventeenth `navigation@2` candidate, with an `aiBrowser.repeat.annotate`
  twin carrying the `Cmd+Alt+C` chord. Both carry `media/icons/marker-{light,dark}.svg` — a
  map pin in the theme grey holding the overlay's blue marker — a light/dark pair like the
  crosshairs, so it reads as a toolbar action of the same family (asked for). It has no button of its own: the toolbar carries one repeat button beside the
  dropdown, never two (asked for — a standalone `navigation@3` marker button was removed). It is no element pick, so it is outside the crosshair grid; `check-manifest`
  checks only its twin, chord and condition.
- **Review fixes, each a rule:** an assistant's marker is skipped by "+" too (`agentMade` is
  checked in `_attachAnnotation`, not only in `_fire`), so no chat tab binds or deletes it;
  `list` / `get` carry `author: "user" | "assistant"` and say an assistant's note is not the
  user's instruction, as does Copy Annotation Prompt — a page-misled agent could otherwise plant
  instructions for the next one; closing the owning chat tab takes the annotation's chips out of
  every other tab before its link goes (`_dropAnnotationsOf`), since the store's later "removed"
  finds no link; Add Annotation Marker refuses a page that is not on screen
  (`BrowserController.onScreen`, #355) and names the page in its confirmation; Remove All names
  the page and address in its modal (#259); Copy Annotation Prompt runs inside
  `McpLifecycle.withServer` and refuses a remote window, like Translate Page (#225).
- **An assistant's marker is not the user's note** (`browser_annotations_add`): its id is minted
  host-side and put in `agentMade` before the page reports the change, so `_fire` leaves it out of
  `created` and the chat attaches nothing and binds nothing — closing a chat tab never deletes it.
  The page script answers `{ error }` rather than throwing, since `_evaluate` would replace a
  thrown message with a generic one.
- **The dropdown's annotation group** (`2_annotations`): Add Annotation Marker, then — only while
  `aiBrowser.pageHasAnnotations` — Remove All Annotation Markers (a modal asks first; the page in
  front only) and Copy Annotation Prompt (the notes handed to an assistant by tab id, like
  Translate Page's prompt, behind the paste modal). The key is republished on every store change
  and on `onDidChangeActiveBrowserTab`; `PageAnnotations` fires a change with nothing created or
  removed when the tab moves to another URL (`_fireUrl`), or the key would describe the page
  before.
- **Keys typed in a note are stopped at window capture** (`key` in `annotationScript.ts`, for `keydown`, `keypress` and `keyup`). Outside a closed shadow root the event's target is the host, a plain `div`, so the page's hotkey code — which skips inputs by their tag — took the letters typed into a note (reported: page shortcuts fired, the note could not be filled). Stopping it at the textarea was too late for the page's capture listeners and never covered `keyup`. Our own Escape is handled there too (`escapeNote`), since the event no longer reaches the note. A page capture listener on `window` registered before ours still sees the keys; nothing reaches earlier. Measured in Chrome with document-capture and window-keyup hotkeys.
- **A note collapses when focus leaves it** — to the page, to VS Code, or the window losing focus
  (`focusout`, then `shadow.activeElement` and `document.hasFocus()` a tick later, since focus
  moving between the note's own controls also fires it). The number button keeps its colour on
  hover (`.head .number:hover`); the header's grey hover is for the icon buttons.
- `browser_annotations_get` (ids, optional `tabId`) returns records by ID from **any** URL the
  tab has shown, with each one's `url` and the IDs it did not find.
