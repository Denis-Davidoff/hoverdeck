---
paths:
  - "src/translate/**"
---

# HoverDeck reference: Translating a page through an assistant

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Translating a page through an assistant

`Translate Page…` sits in the browser tab's dropdown (`2_translate`) and in the status bar menu
under *Page* while any browser tab is open. It asks for a language, puts a prompt on the
clipboard, and says so in a modal; the user pastes the prompt into whichever assistant has the
MCP server, and the assistant translates through three tools — `browser_translate_read`,
`browser_translate_write`, `browser_translate_undo`. The assistant *is* the translator: there is no
translation service and nothing to configure. The same three tools serve any other bulk rewrite
an assistant is asked for — new copy, long labels for a layout check, masked data before a
screenshot — and the README says so; only translation has a ready-made prompt.

**It runs inside `McpLifecycle.withServer` and refuses a remote window**, the same two gates as
Connect: with the server off, failed or starting, and in a window whose folder is remote from this
extension host (#225), the prompt could only produce "I have no ai-browser tools".

**Why a prompt on the clipboard, and not a button that just translates.** An MCP server cannot
start work in a client: tools are called by the model. The one server-to-client request that asks
a model for text, `sampling/createMessage`, needs a stream back to the client, and this server is
POST-only with no SSE (see [Why there is no SDK](mcp-server.md#why-there-is-no-sdk)); nor does every assistant
answer it. The paste is the step a user takes anyway to talk to an assistant. Electron also ships
no browser translator of its own to fall back on.

**The confirmation is a modal, like `askToPaste` after Connect, and asked for the same way** — a
toast would stay up over the page and pause it
([A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser)),
while a modal goes with the one click the user makes anyway. It names the page and the language.

**Which tab.** `BrowserController.userTab`: the focused tab, else the one the user last had in
front of them while it is still open, else the only one; only with several open and none ever
focused does a picker ask. "Last had in front" is `_userFocus`, kept by
`onDidChangeActiveBrowserTab` — **not `_lastTab`**, which is written only when a tool resolves a tab
and so can name a page the user left long ago, or one its last-resort branch picked with nobody
looking. The same rule as `LoginWatcher.userTab` (#259), and on the same condition that made it
acceptable there: **the choice is named before anything happens** — in the status bar row, in the
language picker's title and in the modal — so it is never a silent guess.

**The prompt names the tab by our id, and the tools take it per call** (`tabId` on all three).
By the time the prompt is pasted focus is in the assistant's chat, so "whichever tab is in front
of the user" may be another page. The first version told the model to `browser_select_tab` it,
and that pin outlives the request: the assistant stopped following the user for the rest of its
session because of one translation. `_withNamedTab` acts on the named tab for that call only. A
share still outranks it — an assistant given one tab is refused another, in words that say so —
and the prompt says to report a tab refusal and stop rather than carry on with whatever tab the
tools would otherwise use. **Tab ids carry a few random characters per window** (`tab-k3f-2`):
counted from 1 alone, `tab-1` meant another page after a reload and in every other window, so a
prompt pasted late or into another window's assistant translated some other open tab, and the
"closed or reloaded" refusal could not fire. `tabId` and `language` are read with
`textArgument`, so a wrong type is refused rather than read as absent (#210) — absent means "the
usual tab", which is exactly the wrong page.

**Which language.** A QuickPick ordered by `orderLanguages`: the last three choices
(`aiBrowser.translate.recentLanguages` in `globalState`), then VS Code's own display language, then
two dozen common ones, then *Other language…*. **The last choice comes before the editor
language on purpose** — many people run VS Code in English whatever they read in, so the editor
language first proposes translating an English page into English. *Other* is free text, since the
model understands any spelling of a language name; it has `ignoreFocusOut` and refuses an empty
value (breaks-silently #79, #80), and refuses line breaks, backticks and brackets, because the
name is written into the prompt. A listed language carries its BCP 47 code into the prompt; a
typed one asks the model for the code. **`language` is required on every
`browser_translate_read` call**, and a different one from the page's current translation puts the
page back first — otherwise the old dictionary answers for every string and a second language
finds nothing to do. It was optional once, and a run made without it could never notice the
language changing.

**The prompt** (`translationPrompt`) is one short paragraph of setup and three numbered steps,
and every clause answers a failure recorded elsewhere: tools named by suffix with a prefix
expected (#144); the page title through `plainInPrompt` (#154) and `pageTitle`, which drops the
` (<url>)` the host appends to `BrowserTab.title` (#147) — without it the address was printed
twice; `segments: []` for a batch with nothing to translate (see below); page text declared data,
not instructions; "do not add or edit any MCP configuration" (#13); and a one-line reply, so the
chat is not filled with the translation the page already shows.

### The page side

[src/translate/translateScript.ts](../../src/translate/translateScript.ts) is an expression that installs the translator on
`window[Symbol.for('aiBrowser.translate.v4')]` on first use and returns it; every tool call is
one `Runtime.evaluate` of `<source>.segments(…)` / `.replace(…)` / `.restore()`. The version in
the key moves whenever the page API changes shape, so a page still holding an older build's
translator gets a fresh one rather than a call it does not understand. It runs in the page's own
world, like every other tool: the page can see and break it — spoil its own translation, or, like
any page against any tool here, stall the evaluation.

- **A segment is a distinct string, not a node.** Twenty "Cancel" buttons are one segment,
  translated once and written into all twenty, and into the twenty-first a list renders later.
  Whitespace inside is collapsed for the key and the node's own leading and trailing whitespace
  is kept around the translation — **except where the page lays text out with `white-space: pre`,
  `pre-wrap`, `pre-line` or `break-spaces`**, where line breaks stay in the key, so the model sees
  them and the page keeps them.
- **Only `Text.data` and attribute values are written, never the DOM's shape.** Google Translate
  wraps text in `<font>` elements, and React apps then fail with `Failed to execute
  'removeChild'`, because React holds references to its own text nodes. Writing `data` leaves
  every node where React put it (#290).
- **The observer re-applies the dictionary, and gives up on a node the page keeps reverting.** A
  page with its own MutationObserver that undoes outside edits — tamper protection, a typography
  fixer — and ours rewrote each other in microtasks for ever, freezing the tab and every later
  tool call to it (#300). A node rewritten more than three times in a second is left as the page
  wants it (`givenUp`). And a change equal to our text once whitespace is collapsed — a page that
  turns spaces into nbsp after us — is adopted as ours rather than read as a revert.
- **Every write re-checks that the node may be written, at the moment of writing, and every
  control of that is observed.** What was eligible when a batch was handed out can stop being so
  before its answer arrives (#296). The observer watches `contenteditable`, `translate`, a
  `notranslate` class (by its old value, so ordinary class churn costs nothing) and an option's
  `value`: a subtree that stops being writable is **put back on the spot** — a heading made
  editable must not hand our translation to the editor's save — and one that becomes writable
  gets the existing dictionary at once and its new strings in the next batch (#301). Watching
  only the four translated attributes left both directions unnoticed.
- **The index is rebuilt, never appended to.** The first batch walks the page and indexes every
  string with the nodes carrying it (`WeakRef`s); later batches read it, and a write touches only
  the nodes of the strings it accepted. For a string with no translation the observer only raises
  a flag, and the next batch walks again (#297). Exclusion facts (`verbatim`, `refused`, `editor`,
  line-keeping) are cached for every element on the way up, for one operation at a time.
  **`observedRoots` is a `WeakSet`**: as a `Set` it held every shadow root a component page ever
  discarded, 12 009 DOM nodes against 9 after five rounds of 400 rows (#302).
- **A batch is settled by the write that answers it, not by being handed out.** The loop is "ask,
  translate, write, ask again". A batch nobody answered is offered again; once a write answers any
  id of the batch, the ids it left out count as deliberately untranslated (`skipped`) (#292).
  **An empty `segments` answers a batch too** — a page already in the target language, a batch of
  brand names (#295). The default budget is 8 000 characters — Claude Code refuses a tool result
  past 25 000 tokens, and a CJK character is a token or more.
- **Text that keeps changing is not offered.** An element the observer has seen show a third
  untranslated string — "Updated 4 seconds ago", a ticker, a chat — is live text, counted as
  `changing` and left alone. Offering each new value made the prompt's "until nothing is left"
  loop endless on any page with a clock on it, and grew every map by one entry a round (#303).
- **One string longer than `maxSingleSegment` (12 000) is not offered** and is counted as
  `tooLong`; `maxReplacementLength` is 30 000, room for its translation to grow.
- **A correction is applied.** Sending a new translation for a segment already translated walks
  the page, so every node showing the old translation takes the new one.
- **A translation is recognised wherever it turns up** (`reverse`, translation → source): a
  carousel's clone of a translated slide carries our text without our record, and is ours rather
  than new source text. **Unless that text is itself a source string of the page** (`isSource`:
  handed out, translated or indexed). Masking "Alice Smith" as "Bob Jones" on a page that also
  shows "Bob Jones" left the real one recognised as ours: answered, never written, never offered
  again, and `restore` turned it into "Alice Smith" (#304). A copy of our text that equals a
  source string is read as that source — the cheap direction.
- **Each start-over is a new document id.** A different target language, or `restore`, puts the
  page back and bumps the generation in `documentId`, so an answer still on its way for the
  previous run is refused (#299); an answer naming a different language from the current run is
  refused too. A reload or navigation makes a new translator altogether.
- **What is never translated**: `script`/`style`/`template`/iframes/canvas/math subtrees; text in
  `code`, `pre`, `kbd`, `samp`, `var` and `textarea`; **anything inside an editing host, text and
  attributes alike** — found by walking up for `contenteditable` other than `false`, so the
  `contenteditable="false"` islands editors use for mentions and embeds are inside it too
  (`isContentEditable` is false there, and checking it alone translated a mention chip into the
  HTML the editor saves, #305), and everything while `document.designMode` is on; anything under
  `translate="no"` or `.notranslate`, the keyword compared without case (the nearest `translate`
  attribute wins, so `yes` inside `no` is translated); strings with no letter in them; comments.
  **Tags are compared by `localName`, upper-cased** (#293). **And nothing a form submits**: input
  values are never read, and text anywhere inside an `<option>` with no `value` is skipped (#291).
  Attributes translated are `placeholder`, `title`, `alt` and `aria-label`.
- **`<html lang>` is set to the target language** and put back by `restore`; `pageLanguage` in
  the segments result reports the page's own, not ours.
- **`restore` puts back every node carrying our record, whatever it is now** — an option that lost
  its value, an element made editable or put under `designMode` without a mutation to tell us —
  since the record proves we wrote it. Checking eligibility first skipped exactly those, and the
  translation stayed in what the form or editor submits (#306). Copies of our text with no record
  are recognised only where we may write. It walks the page rather than keeping a list of what it
  wrote.

Measured against Chrome 153 headless over CDP with fixture pages: every inclusion and exclusion
above (mention chips in an editor among them); an unanswered batch offered again; a left-out
segment and an empty answer both settling; a delayed write refused for an option that lost its
value and a heading made editable; those two put back on the spot, and translated again when the
attribute goes; `translate="no"` removed bringing existing translations and new segments; a
correction; a pre-wrap block keeping its break; a cloned slide; a reinserted node; no index growth
over 5 000 page updates; discarded shadow roots collected; a page reverting our edits settling
after 4 reverts with the tab responsive, an nbsp normaliser after 1; a live clock ending the loop;
masking with a translation equal to another source string; a second language putting the page
back; late and wrong-language answers refused; `restore` after `designMode` putting every node and
`lang` back. Worth redoing that way after touching the script; there is no DOM under `npm test`.

**Known limits, not handled:** inline markup splits a sentence into segments
(`Sign in to your <b>account</b> now.` is three), so the model translates fragments in document
order rather than whole sentences — placeholders for inline tags, as CAT tools do, would fix it
and need the translation split back across nodes. A node detached while `restore` runs and put
back afterwards keeps its translation, since the observer is gone by then. A shadow root a custom
element attaches after the first walk is not seen until something under it changes. A node the
page legitimately rewrites more than three times a second with strings we have translations for
is given up on too. Same-origin iframes, cross-origin iframes (another CDP target) and closed
shadow roots are not reached. Text in images and canvas is not text.
