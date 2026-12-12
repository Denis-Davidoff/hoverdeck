---
paths:
  - "src/elements/**"
  - "src/browser/**"
  - "src/extension.ts"
  - "package.json"
  - "scripts/check-manifest.mjs"
  - "media/icons/**"
---

# HoverDeck reference: The `browser` API, the dropdown on the browser tab and the element commands

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## The `browser` proposed API — the main way to add features

`aiBrowser.useIntegratedBrowser` defaults to **true**: URLs open in VS Code's built-in browser,
and the webview panel is the opt-in path. The built-in browser is reachable from an extension
through the `browser` API proposal
([vscode.proposed.browser.d.ts](../../vscode.proposed.browser.d.ts), microsoft/vscode#300319):

- `window.browserTabs`, `window.activeBrowserTab`, `window.openBrowserTab(url)`, plus open /
  close / active-change / state-change events;
- `BrowserTab.startCDPSession()` — a full Chrome DevTools Protocol channel.

CDP is the important half. Reading the DOM, finding text, screenshots, evaluating script in
the page, element inspection — all of it is a CDP call, because that is exactly how the
built-in browser implements its own features.

Two things to know before writing against it, both handled by
[src/core/cdp.ts](../../src/core/cdp.ts):

- **The channel is browser-level**, the same shape as attaching to Chrome's browser websocket.
  Commands aimed at the page do nothing until you `Target.attachToTarget` (`flatten: true`)
  and pass the resulting `sessionId` on every message — `CDPClient.attachToPage()`.
- **`sendMessage` is fire-and-forget**, and every reply for every in-flight command arrives on
  one `onDidReceiveMessage`, so correlating by `id` is on us.

We declare two proposals now (`externalUriOpener`, `browser`). That does not change the
distribution story, which was already VSIX-only, but proposed APIs break without notice: if
the extension stops activating after a VS Code update, run `npm run download-api` and check
both `.d.ts` files.

### The dropdown on the browser tab

One toolbar button on the browser tab opens a dropdown holding **everything the extension
does**. It is two levels: what acts on the page stays at the top, and everything belonging to
one assistant is folded into that assistant's own submenu.

```
Open New Browser Tab                                            0_start@1
Connect Claude Code                                             0_start@2
Connect Codex                                                   0_start@3
─────
Copy Element / CSS Path / CSS Path + Location / Element XPath   1_copy@1..4
─────
Record Video ▸                                                  2_recording@1   when !recordingActive
    Balanced · 1080p / High · 1440p / Maximum · 4K (* default)  1_quality@1..3
─────
Copy Screenshot (Visible Area) / (Full Page)                    2_shot@1..2
─────
Translate Page…                                                 2_translate@1
─────
Add Annotation Marker                                           2_annotations@1
Remove All Annotation Markers                                   2_annotations@2  when pageHasAnnotations
Copy Annotation Prompt                                          2_annotations@3  when pageHasAnnotations
─────
Claude Code ▸                                                   3_assistant@1
    Add Element / CSS Path / CSS Path + Location / XPath        1_add@1..4   when <a>Installed
    ─────
    Connect Claude Code                                         2_mcp@1
    Share Tab with Claude Code                                  2_mcp@2
    ─────
    Copy Recording Prompt for Claude Code                       2_recording
Codex ▸                                                         3_assistant@2
Gemini CLI ▸                                                    3_assistant@2.5
    Connect Gemini CLI / Share Tab with Gemini CLI              2_mcp@1..2
AI Browser Chat ▸                                               3_assistant@3   when !chatUnsupported && !chatBlocked
    Add Element / CSS Path / CSS Path + Location / XPath        1_add@1..4
    ─────
    Add Screenshot / Add Page Address                           2_page@1..2
    ─────
    Record Page to AI Browser Chat                              2_recording     when !recordingActive
Check Connection                                                3_assistant@4
─────
Logins and Passkeys ▸                                           3_logins@1
    Fill Saved Login (Cmd+Shift+L) / Save Login from Page        1_page@1..2
    ─────
    Manage Saved Logins and Passkeys / Import / Export          2_vault@1..3
─────
Share Tab with All Assistants                                   4_share@1
Stop Sharing Tab                                                4_share@2   when tabShared
```

That is twenty-one rows — eighteen before the annotation group. Beside the dropdown there is
exactly **one** more button, the repeat button of the last action — an element copy or Add
Annotation Marker. A standalone marker button (`navigation@3`) stood beside it for a while and
was removed on request: with a copy action remembered, the toolbar showed two extra buttons. While a recording runs, Pause / Resume
(`navigation@0`) and Stop (`navigation@0.1`) stand before the dropdown (`navigation@1`); see
[Browser video recording](chrome-and-recording.md#browser-video-recording). The menu had eighteen before the submenus, and a flat one would have
had twenty-one once the fourth element kind was added. The `group` prefixes put the
separators in; ordering comes from the `@n` suffix, not from the position in the
`contributes.menus` array —
the array is kept in the same order anyway, because a file that reads in a different order than
the menu renders is a trap for the next edit. `Stop Sharing Tab` is gated on the
`aiBrowser.tabShared` context key, republished from `extension.ts` on every share change, so it
is only there while there is something to stop.

**The `0_start` group duplicates the two Connect entries on purpose** — asked for, so that
connecting is one click from the tab rather than two levels deep. A command may sit in several
menus; the submenu copies stay because each submenu is the complete list for its assistant.
The dropdown only renders on a browser tab, so with the grant in place Connect from here always
shares that tab with the assistant being connected; without it `focusedTab` is `undefined`, the
connect goes ahead sharing nothing, and its confirmation says so — see
[Giving a tab to an assistant](browser-tools.md#giving-a-tab-to-an-assistant).

**`Open New Browser Tab` is its own command (`aiBrowser.newTab`), not `aiBrowser.show` in the
menu.** An `editor/title` entry is handed the editor's resource as its first argument, so `show`
would receive the current page's Uri and open a second copy of it. `newTab` drops the argument
and runs `workbench.action.browser.open` with no URL — an empty tab with the browser's own address bar, the same thing its built-in
`workbench.action.browser.newTab` does.

**It asks for the open command and the setting, not for the grant**, and that is the one
deliberate departure from `shouldUseIntegratedBrowser()`. The entry is only reachable from a
built-in browser tab, so the browser is there by construction, and an empty tab needs no API.
Going through `aiBrowser.show` — which does require the grant — sent every fresh install, the
ungranted default, to a URL prompt and the webview panel from a row that says "New Browser Tab".
`aiBrowser.useIntegratedBrowser: false` is still honoured: whoever chose the panel gets the
panel. For the same reason the command is **hidden from the palette** (`commandPalette`,
`when: false`): on a panel host such as Cursor a palette title promising a new browser tab would
load the address into the one existing panel instead (breaks-silently #74). The status bar
menu's `Open URL in VS Code Tab…` is the palette-independent route to a page.

**Nesting is possible, and the rule that permits it is worth knowing before adding a third
level.** `menusExtensionPoint` looks the target menu up in the built-in table first and falls
back to the extension's own declared submenus, synthesizing `{ key, id, description }` for
them — with **no `supportsSubmenus` property at all**. The guard below it reads
`if (n.supportsSubmenus === false)`, a strict comparison, so `undefined` sails past: a submenu
an extension declares always accepts submenus. Rendering recurses through
`new MenuInfo(item.submenu, …).createActionGroups()`, so depth is unbounded — and **nothing
detects a cycle**, in the validator or the renderer, so a submenu that reaches itself hangs the
menu on open.

Two behaviours fall out of that code and are relied on here:

- **An empty submenu is not rendered at all** — the join of its groups is checked with
  `m.length > 0` before the `SubmenuItemAction` is pushed. So a submenu whose every item is
  hidden by a `when` clause disappears rather than showing a missing row with an empty flyout.
- **The same submenu cannot be added twice to one parent** (a warning, and the second is
  dropped).

**"AI Browser Chat ▸" adds to our own chat** what the two assistant submenus hand to theirs —
asked for: the element, its CSS path, CSS path + location or XPath (the same report text the Add
entries write, `pickForChat` / `pathReportOf` in `elementPicker.ts`, shared with them), plus a
screenshot and the page address, as the chat's "+" menu attaches them. The pick runs on the tab
whose menu it was, **then** the chat is revealed and the chip lands in the chat tab in front, so
the page stays where the click is wanted. The submenu, its repeat buttons and the chord are gated
on `!aiBrowser.chatUnsupported && !aiBrowser.chatBlocked` — the second set wherever `chatBlocked()`
refuses (Restricted Mode, a remote window), cleared when the folder is trusted — and the button
falls back to its Copy twin there: a remembered chat action otherwise refused on every press
(#372, #223's shape). A path pick from the palette refuses a page that is not on screen, as the
element and screenshot entries do. **Its four
element entries are repeat-button actions like the assistants' Add entries**, a fourth
destination (asked for, after they first shipped without), drawn with the kind's crosshair: each records itself,
and `aiBrowser.repeat.chat.*` twins carry the primary button and the chord. Wherever the chat
cannot run the context key falls back to the Copy twin, as it does for an assistant that is not
installed. Screenshot and page address are not
repeat actions (see "Not part of the repeat button").

**Only the Add entries are gated on `aiBrowser.<assistant>Installed`; the submenu itself is
not.** That key means "the assistant's *VS Code extension* is installed", and Connect / Share
are exactly what the terminal-driven setup needs — gating the container on it would hide the
feature from the setup it targets, which is breaks-silently #71 one level up. It also has a
mechanical consequence worth stating: because Connect and Share are never gated, neither
submenu can ever be empty, so the disappearing-submenu rule above never fires on them.

**A command's title is one string for every surface, so the entries inside the submenus repeat
their assistant's name** — "Add Element to Claude Code" under a heading that already says
"Claude Code". A menu item cannot override a title (`menusExtensionPoint` builds it as
`{ command, alt, group, order, when }`, taking the title from the command), and shortening the
command title itself would break the command palette, where the bare "Add Element" says
nothing. Same rule as breaks-silently #74.

**The assignments sit at the end of every menu, and that was asked for rather than derived.**
Connecting is done once per project; an assignment is what changes from page to page, and it
reads better at the foot of a list than at the head of one. The status bar menu is ordered in
code (`showMenu`) and the dropdown by that group prefix, so moving one means moving both — they
are the same list to a user. **Anything added later goes above them**, which is why the logins
submenu is `3_logins` and its status bar section sits before *Shared tabs*: it first went in
after them, as `5_logins`, in both menus at once — consistent with each other and against this
rule (breaks-silently #273).

The activity bar container that held these commands is gone. It was a `TreeDataProvider` in
`src/toolsView.ts`, and it went away when the same commands landed in this dropdown;
`media/activity-icon.svg` went with it. (The chat's container, `aiBrowserChat`, is in the *secondary* side bar and holds the chat
and nothing else — see [The AI Browser chat](chat-overview.md#the-ai-browser-chat). Do not move these commands
into it.) One consequence worth knowing: the dropdown is gated on
`activeEditor == 'workbench.editor.browser'`, so from here **Connect Claude Code / Connect Codex
/ Check Connection are only reachable from a browser tab**. They are also in the command
palette, where every command still appears, and in the status bar menu — which is the surface
that exists because of this gap, see
[The status bar](status-bar.md#the-status-bar-one-permanent-button-one-that-hides-itself).

It is a `contributes.submenus` entry (`aiBrowser.elementMenu`) placed into `editor/title`, with
`aiBrowser.claudeMenu` and `aiBrowser.codexMenu` nested inside it;
`editor/title` allows submenus because `menusExtensionPoint.ts` leaves `supportsSubmenus` at
its default of `true`. **The `icon` on the submenu declaration is what makes it a toolbar
button** — without one it collapses into the tab's overflow menu. The two nested submenus
therefore carry **no** icon: there is no toolbar slot for them, and inside a dropdown the field
does nothing.

That icon is a plain globe, `media/icons/globe-{light,dark}.svg`, filling the box (`r=6.9` in a
16×16 viewport). It is "white" in the sense that matters: literally `#FFFFFF` on dark themes and
near-black on light ones, since a literal white in both would be invisible on a light theme.

**Removed on request:** per-assistant dots in the corners (orange for Claude Code, teal for
Codex). Do not reintroduce them without being asked. They needed one submenu declaration per
combination — a submenu's icon is static in `contributes`, so nothing can be recoloured at
runtime — which meant the twelve-item list appeared four times in `contributes.menus`, all
copies obliged to stay identical.

What survived from that work, because it is useful on its own: the server attributes calls to an
assistant. Only `initialize` carries `clientInfo.name` (`classifyClient` matches it) and every
later `tools/call` is anonymous, so the server mints an `Mcp-Session-Id` at initialize, returns
it in the response header, and maps it to the client kind; clients echo the header. `Check
Connection` reports who has called in the last 10 minutes, which answers "is anything actually
using this?" — a question the config states cannot. Freshness is computed on read, so there is
no timer.

**The element icons are custom SVGs, not codicons, and they have to be.** A codicon is a font
glyph that VS Code recolours, so any colour baked into one is lost. A custom SVG is drawn as a
`background-image` and keeps its own fills — but by the same token it cannot inherit
`currentColor`, which is why everything here ships as a light/dark pair.

**One crosshair per element kind, whatever the destination** —
`media/icons/crosshair-<dot>-<theme>.svg`, eight files:

| kind → dot |
|---|
| element: red `#E03131` |
| CSS path: blue `#1971C2` |
| CSS path + location: grape `#AE3EC9` |
| XPath: green `#2F9E44` |

Copy, Claude Code, Codex and the AI Browser chat share the kind's icon (asked for: the grid of
sixteen, with a ring colour per destination, was more variety than it was worth). The dot is
what tells the four kinds apart, so **no two kinds share a dot**, which `check-manifest`
asserts, together with every destination using its kind's icon. The trade-off, accepted: the
repeat button no longer shows *where* it sends — its tooltip, the command's title, does.

**`npm run check-manifest` guards all of this**, because none of it produces a compile error:
a menu item pointing at a missing command, a command with no activation event, an icon path
with a typo, an icon file nobody references, two primary buttons sharing a `lastElementAction`,
two kinds sharing a centre dot, a destination with an icon of its own, and a command with no `category` — a
command that only makes sense in a menu is hidden with `commandPalette` / `when: false` instead,
or the palette lists bare rows such as "Balanced · 1080p *". Run it after touching `package.json`
or `media/icons`.

**The primary button is a faked split button.** VS Code has the real thing —
`isSplitButton: { togglePrimaryAction: true }` on a submenu item, rendered by
`DropdownWithDefaultActionViewItem`, which even persists the last action under
`${submenu.id}_lastActionId` — and the built-in browser uses it for its own "Add to Chat"
button. Extensions cannot: `menusExtensionPoint.ts` builds an extension's submenu item as
`{ submenu, icon, title, group, order, when }` and never sets that flag, and the manifest
schema accepts only `submenu` / `when` / `group`.

So instead: **seventeen** primary buttons in `navigation@2` — the four copies plus the same four
for each assistant and for the AI Browser chat, and Add Annotation Marker ([Page annotations](annotations.md#page-annotations)) — each with a `when` on the `aiBrowser.lastElementAction` context key, so
exactly one is ever visible. The dropdown sits *before* them in `navigation@1`. The Add buttons
carry the extra condition `aiBrowser.claudeInstalled` / `codexInstalled`, so a button never runs
into an assistant that is not there — **and the context key falls back to the Copy twin** while
the remembered action's assistant is absent (`claude:xpath` → `xpath`). The condition alone was
half of it: a remembered Add action with its assistant uninstalled, disabled, or simply not on
this machine (the memento is global) matched no button at all, so the toolbar showed a lone
chevron and the chord did nothing. The memento keeps the real choice, so reinstalling brings the
Add button back; `LastElementAction.refresh` runs on `extensions.onDidChange` (breaks-silently
#223).

The seventeen action ids (`element`, `cssPath`, `cssLocation`, `xpath`, `<destination>:<kind>` with the destination `claude`, `codex` or `chat`, and `annotate`)
are compared
verbatim in `when` clauses, which makes them **part of the manifest's contract** — renaming one
in `lastAction.ts` alone silently removes a button. Add commands use the crosshair of the
matching Copy command, so the button looks the same whichever destination it repeats. [src/elements/lastAction.ts](../../src/elements/lastAction.ts)
keeps the context key and a memento in step — the memento because a context key does not
survive a restart. Each command records itself before running, in `extension.ts`.

`onStartupFinished` is in `activationEvents` **for this to work at all**: `when` clauses are
evaluated before activation, so without it the context key is unset on a fresh window and the
toolbar shows a lone chevron with no primary button. Two visually adjacent buttons is as close
as an extension gets — they are not fused into one control the way Run/Debug is.

**One chord drives whichever tool is active:** `Ctrl+Alt+C` / `Cmd+Alt+C`. Since the seventeen
`when` conditions are mutually exclusive, exactly one binding can match, so the key always runs
what the right-hand icon shows.

**The chord sits on seventeen `repeat.*` delegate commands, not on the commands in the
dropdown**, and that split is not decorative. VS Code prints a command's keybinding beside
**every** menu item that invokes it, with no way to opt out — so binding the dropdown commands
directly put `Cmd+Alt+C` on every row of the menu. Each delegate shares its twin's icon and
title, is the one contributed to `editor/title`, and is hidden from the command palette with
`commandPalette` + `when: false` so the same seventeen actions do not appear twice there.

`check-manifest` holds this together: one chord across the seventeen, conditions matching the
buttons exactly, no dropdown command carrying *that* chord, no other command taking it on any
platform (compared per platform, not as a `key|mac` pair — #257), and every delegate mirroring its
twin's icon. The chord rules are scoped to the `repeat.*` bindings —
`Fill Saved Login` has a chord of its own (`Cmd+Shift+L`), and *wants* it printed beside its menu
row, since that is where people learn it. A drifted `when` would otherwise leave the key firing nothing, or two tools at
once — verified by temporarily adding a bad binding and watching it fail.

Why this chord, after checking the VS Code sources for what is actually taken: `Cmd+Shift+C` is
out because one of its holders is scoped `TerminalContextKeys.notFocus`, which is true in a
browser tab, so it would collide with "Open New External Terminal" exactly where we need it.
`Cmd+Alt+X` is the only mnemonic-adjacent chord with *zero* occurrences in the whole repository,
but X means nothing here. `Cmd+Alt+C` is mnemonic (the whole feature copies things), and its
existing holders are scoped to comments, chat, search and editor focus — none of which apply in
a browser editor. Every binding is also scoped to `activeEditor == 'workbench.editor.browser'`,
so it is inert everywhere else.

**The `when` clause is the easy thing to get wrong.** It must be
`activeEditor == 'workbench.editor.browser'`. The `activeEditor` context key holds the *editor
(pane)* id — `BrowserEditorInput.EDITOR_ID`, i.e. `BrowserViewEditorId` from
`browserView.ts` — and **not** `workbench.editorinputs.browser`, which is
`BrowserEditorInput.ID`, the *input type* id. They sit two lines apart in
`browserEditorInput.ts`, and picking the wrong one produces a button that simply never appears,
with no error anywhere.

### The four element commands

All in [src/elements/elementPicker.ts](../../src/elements/elementPicker.ts), all sharing `withPickedElement`:

| Command | Output |
|---|---|
| `aiBrowser.copyElement` | the full Markdown context, matching the built-in browser's "Add Element to Chat" |
| `aiBrowser.copyElementCssPath` | `#main > div > li:nth-of-type(2)` |
| `aiBrowser.copyElementCssLocation` | the page in front of the same selector, wrapped as inline code: `http://localhost:3000/a/b → #main > div > li:nth-of-type(2)` |
| `aiBrowser.copyElementXPath` | `//*[@id="main"]/span` or `/html/body/ul/li[2]` |

The CSS path deliberately leaves classes out. Utility-class frameworks produce long, unstable
class lists, and a selector built from them reads worse and breaks sooner than a positional
one; the full class list is in "Copy Element" for anyone who wants it.

**Both path builders anchor on a unique `id`** — `cssPathFunctionDeclaration` short-circuits its
walk exactly as `xpathFunctionDeclaration` does, and has since it was written. Worth stating
because the *documentation* did not, and a reader planning this feature concluded from the
`#main > …` examples and the paragraph above that only XPath anchored, and nearly rebuilt
something that was already there. A page with no id anywhere above the element is what produces
the long `html > body > div:nth-of-type(2) > …` chain, and that is the page's doing, not the
builder's.

**Copy Element goes to the clipboard as text, and stays that way.** An attach-as-file route
was built and removed on request: it wrote the Markdown to `globalStorageUri` and passed the URI
to `workbench.action.chat.attachFile`. Do not rebuild it without being asked. Worth keeping from
that detour: **`vscode.env.clipboard` is text-only** — there is no API for putting a *file* on
the system clipboard, so "paste attaches a file" is unreachable without shelling out to the OS,
and `attachFile` accepts only `file` / `vscode-remote` / `untitled` URIs.

### `CSS Path + Location`, and why the separator is ` → `

The problem it solves is that a selector alone is ambiguous the moment more than one page is in
play: an assistant handed `#main > li:nth-of-type(2)` cannot tell which route it belongs to,
and guesses. The joined form answers both questions in one line that is still short enough to
paste into a sentence.

**The page comes first**, because that is the order the pair is *used* in — navigate, then find
— and because the two halves are not interchangeable, so the string has to say which way it
reads. Everything before the separator is an argument for `browser_navigate`, everything after
it an argument for `document.querySelector`.

**The separator went through three forms, and each was eliminated by a different rule**
(`locationSeparator` in [src/elements/reportFormat.ts](../../src/elements/reportFormat.ts)):

- It must not be legal inside either half, or the string cannot be split back apart. That stopped
  the bracketed suffix this started as — `… > input [page: http://localhost/a/b]` is *valid CSS
  attribute-selector syntax* at that position, so the tail reads as part of the chain to a
  person, to a model, and to anything that pastes the whole string into `querySelector`. It also
  stopped `>>` (Playwright's own chaining operator) and `page=… css=…`, where the key order
  becomes part of the contract because the selector contains spaces and so has to come last.
- It must carry **direction**. ` @ ` was the form before this one and it only works with the
  selector first — "input @ that page" — so putting the page first while keeping `@` would have
  said the opposite of what is meant. An arrow reads the same way the pair is consumed.
- **The spaces are part of the separator, and they keep it out of the *page* half only.** A URL
  carries no raw space, so the first ` → ` always falls between the two halves. They do **not**
  keep it out of the selector half, which this note claimed until review measured otherwise:
  `CSS.escape` writes a hex escape followed by a literal space — `\31 ` for a leading digit,
  `\a ` for a line break — and emits code points at or above U+0080 unchanged, so an id `1→`
  yields `#\31 →`, an arrow with a space on each side. The pair is split at the **first**
  separator, and the report's `Format:` line now says so; a split at the last one, or into more
  than two parts, is wrong. Tested in `reportFormat.test.ts`.

The cost, stated plainly: `→` is not ASCII, so it is not typeable on a plain keyboard and a
shell splitting on it needs the literal. That was judged acceptable because the consumer is a
chat message read by a model, not a pipeline — but ` -> ` is the same design in ASCII if that
ever stops being true.

Five consequences in the code:

- **The report is fenced as `text`, never as `css`** (`fenceLanguage`). The body is a selector
  *and* a URL, so calling it CSS invites a highlighter or a model to parse it as a rule and
  fail on the tail.
- **The report spells the format out** — a `Format:` line naming `<page url> → <css selector>`.
  Its reader is usually a model, and without the line the combined string invites a paste of
  the whole thing — separator and address included — into `querySelector`.
- **The clipboard copy is wrapped as Markdown inline code, and the report's is not.** This one
  is pasted into a chat message, where both the separator and the `>` of the selector are
  significant and an unwrapped string gets reflowed; the report's copy already sits inside a
  fenced block, so wrapping it again would only add noise. `inlineCode` grows its delimiter past
  any backtick run in the value and pads a value that begins or ends with one, for the reason
  `fenced` next door exists — a backtick is legal in a URL query string, and a single-backtick
  wrapper around one closes early, leaving the tail of the address as prose.
- **The selector half carries its line-breaking characters as CSS escapes** (`withLocation`).
  `CSS.escape` leaves U+0080–U+009F, U+2028 and U+2029 as they are, and `inlineCode`'s `oneLine`
  then wrote them as the text `\uXXXX`, which CSS reads as a plain `u` — the copied pair stopped
  resolving. `\2028 ` is the same character to `querySelector` and leaves `oneLine` nothing to
  change (breaks-silently #316).
- **`tab.url` is read when the element is delivered, not when the pick starts.** A page can
  navigate while the user is choosing, and the address that belongs with the selector is the one
  the element was actually picked on.

**The address comes from the element's own document, not from `tab.url`, and that is a
correctness fix rather than a refinement.** Both path builders walk `parentElement` and stop at
the `<html>` of the node's *own* document — they even test id uniqueness with
`el.ownerDocument` — so an element inside an iframe yields a selector rooted in the **frame's**
document. One `querySelector` call cannot cross a document boundary, so pairing that selector
with the tab's URL produced a locator that reads as precise and is wrong: navigate there, run
the selector, get `null` or a different element. `documentLocationFunctionDeclaration` reads
`ownerDocument.defaultView.location.href` in the page, so the two halves always describe one
document.

This follows the rule already written down for `browser_snapshot` — never hand out a selector
that does not resolve with the call its consumer will make. It applies to the plain CSS path and
XPath reports too, which embed a URL in their prose and had the same mismatch.

Three details: comparing `win === win.top` is legal across origins because it reads no property
of the other document; a document we cannot read at all leaves `known` false and falls back to
`tab.url`, which is the best available; and the *frame* case adds a line to the report naming
the top page, while the one-liner stays a pair — it has no room, and the pair resolves on its
own.

**The `Format:` line is emitted from the body, not from the kind.** `withLocation` yields the
bare selector when the tab has no URL to give, and a `Format:` line promising
`<url> → <selector>` above a fenced block holding only a selector misdescribes the one thing the
report exists to carry.

**Every page-side source in `elementPicker.ts` is a template literal, so it may not contain a
backtick** — including inside its comments, where one silently closes the string and the
compiler then reports a cascade of syntax errors several lines away. `xpathFunctionDeclaration`
escapes its backticks; `documentLocationFunctionDeclaration` simply has none.

**A locator it cannot promise is refused, not emitted.** Two shapes break the "navigate, then
find" contract silently, and both read as precise:

- **An element inside a shadow root.** The builder walks `parentElement`, which is `null` at the
  boundary, so it returns a path rooted *inside* the shadow tree with nothing marking that — and
  `document.querySelector` cannot cross into one. The page-side function reports
  `getRootNode() !== ownerDocument` for this.
- **A frame with no address of its own.** A `srcdoc` frame reports `about:srcdoc` and a frame a
  script filled in reports `about:blank`; both name a document that exists only inside the page
  that built it (`isNavigable`).

`locatorRefusal` turns either into a refusal through `refuse()` — the status bar, never a toast,
since a notification would pause the very tab being picked in. Only `cssLocation` refuses an
address-less frame: `css` and `xpath` travel with prose that does not claim their URL is a
navigation target. This is the rule already written down for `browser_snapshot` — never hand out
a selector that does not resolve with the call its consumer will make.

**The heading of a path report is labelled from `DOM.describeNode` alone** (`elementDescriptor`).
It came from `extractElementData`, which also asks for the box model and throws for an element
without one, such as an image-map `<area>` — so an Add whose path was already built and checked
failed with an error toast over the page, while its Copy twin worked. A failed read falls back
to `element`: a label is never worth losing the path over.

**And all three kinds refuse a path that does not resolve back to the element**, because the
builders now check it in the page — `querySelector` for CSS, `document.evaluate` for XPath — and
answer empty when neither the short path nor a strict positional one comes back to the picked
element; `buildPath` turns the empty answer into a refusal. The check is what caught three shapes
that went out wrong while reading as precise (breaks-silently #218):

- **Inline SVG and MathML.** An unprefixed XPath name test matches HTML elements only in an HTML
  document, so a step written `svg` or `path` matched nothing — every icon inside a button. Steps
  outside the XHTML namespace are written `*[local-name()=… and namespace-uri()=…]`; the CSS
  builder emits `CSS.escape(localName)`, which keeps the case a type selector compares against
  outside HTML (`foreignObject`) and escapes a dot in a custom element name (`my-el.v2`).
- **Shadow DOM with a colliding id.** Uniqueness was tested against the document, which a shadow
  tree is not part of, so a shadow `<input id="input">` got `#input` — and that selected the
  *light-DOM* input of the same id. "Resolves to nothing" was the accepted trade-off; "resolves to
  something else" is #21. A shadow element now gets no path at all, for every kind.
- **Quirks mode.** `#foo` is case-insensitive there and `[id="foo"]` is not, so the uniqueness
  test passed for an id that `#foo` shared with an earlier `id="Foo"`. Uniqueness is tested with
  the selector that is emitted.

**The page-side sources run in the page's own JavaScript world**, so a page that replaces
`JSON.stringify` chooses what they return. The document URL is therefore accepted only when it
serialises to itself and holds no control character (`isPlainAddress`); anything else falls back
to `tab.url`. An isolated world (`Page.createIsolatedWorld`) would close the forgery itself and
is not built: a page forging its own locator only misleads about itself.

The kind is `cssLocation` in `PathKind` and in `ElementActionId`, camelCase because it is
compared verbatim in `when` clauses. File names go through `fileToken`, which hyphenates it to
`css-location` — otherwise it would be the one mixed-case name in `.ai-browser/`.


**The pick slot is claimed before the cancel button appears, and that order is the fix.**
`beginPick()` / `endPick()` own `pendingPick`, and `pickAndDeliver` calls them around the button
rather than letting `withPickedElement` assign the slot on its way past
`await tab.startCDPSession()`. It used to: for as long as that await took, `Cancel pick` was on
screen calling `cancel()` on `undefined` — or on the *previous* pick's token — so the button did
nothing on exactly the slow sessions where someone would reach for it. The same move fixed a
leak: a rejection from `startCDPSession` escaped past the cleanup, leaving the slot pointing at a
retired token until the next pick reclaimed it. The client is now constructed inside the `try`.

**Element picking is single-flight, and has to be.** Each pick opens its own CDP session and
turns on inspect mode. Two at once means a single click delivers
`Overlay.inspectNodeRequested` to *both* sessions, both commands run to completion, and the
later one overwrites the clipboard — which the user sees as "sometimes it copies an action I did
not choose". `pendingPick` in [src/elements/elementPicker.ts](../../src/elements/elementPicker.ts) cancels any pick
already in flight, so the latest choice wins. Related: clearing inspect mode belongs in
`finally`, because on cancellation the `await` throws and a statement placed after it never
runs — leaving the page stranded in picking state.

**The Markdown format is a port, not an invention.** `renderElementMarkdown` follows
`createElementContextValue` / `formatElementPath` from `browserEditorChatFeatures.ts`, and
`extractElementData` follows `extractNodeData` from `browserViewFrameInspector.ts`. The CSS
section — matched rules, `/* Inherited */`, `/* Resolved values */`, `/* CSS variables */`, the
`/*UA*/` marker — is produced by [src/elements/cssHelpers.ts](../../src/elements/cssHelpers.ts), which is upstream code
copied **verbatim** (616 lines, zero imports). That is what keeps our output identical to the
built-in browser's. Its upstream test suite came along as `src/elements/cssHelpers.test.ts` and is its
specification; re-sync the two together rather than editing either in place.

The element itself is the **last** entry of `ancestors`, which is why `Element:` and the tail of
`HTML Path:` are always the same string.

### Element picker

`aiBrowser.copyElementXPath` ([src/elements/elementPicker.ts](../../src/elements/elementPicker.ts)) turns on
`Overlay.setInspectMode` — the same mechanism behind the built-in "Add Element to Chat", so
hover highlighting comes free — waits for `Overlay.inspectNodeRequested`, resolves the backend
node, and runs an XPath builder through `Runtime.callFunctionOn`. Inspect mode is switched off
before anything that can throw, or the page is left stuck in picking state.

The XPath builder prefers a **unique** `id` as its anchor and walks up only that far, and adds
a positional predicate only when a tag actually repeats among its siblings. Duplicate ids are
detected and rejected as anchors — anchoring on one would produce a path pointing at the wrong
element.

### Recipe for the next feature

1. Add the command to `contributes.commands` **and a matching `onCommand:` to
   `activationEvents`** — see the entry in
   [Things that break silently](breaks-silently.md#things-that-break-silently).
2. For a button on the browser tab, put it in the `aiBrowser.elementMenu` submenu (see
   [The dropdown on the browser tab](#the-dropdown-on-the-browser-tab)) rather than adding
   another `editor/title` entry — one dropdown beats a row of icons.
3. Guard twice, with different messages: `isBrowserApiGranted()` from
   [src/setup/proposedApi.ts](../../src/setup/proposedApi.ts) (proposal missing, or launched without the flag)
   and `vscode.window.activeBrowserTab` (nothing open). The fixes are unrelated, so one message
   would send people the wrong way. **Never test the API with `in`** —
   [presence is not permission](proposed-api.md#presence-is-not-permission-in-lies-about-the-grant).
4. `new CDPClient(await tab.startCDPSession())` → `attachToPage()` → `client.send(method,
   params, sessionId)`. Enable the domains you use (`DOM.enable`, `Overlay.enable`, …) first.
5. Undo anything that changes page state before any step that can throw, and
   `client.dispose()` in a `finally`.
6. Long interactions get `withProgress({ location: ProgressLocation.Window })` — **never
   `Notification`**, which pauses the browser
   ([why](notifications.md#a-notification-pauses-the-built-in-browser)). `Window` has no cancel button, so
   anything cancellable needs its own affordance; the element pick uses a status bar button
   driving `pendingPick`. Pass the token to `client.once(...)` so cancelling actually unblocks.

Pure logic is worth testing outside VS Code — `npm test` needs no VS Code instance — but that
imposes a real constraint, learned the hard way:

**A module that `npm test` loads directly must have no relative *value* imports.** Node's type
stripping resolves neither an extensionless specifier nor a `.js` one to a `.ts` file, and the
`.ts` specifier that Node *does* accept is rejected by an emitting tsconfig. So test files use
explicit `.ts` imports and live in their own no-emit project
([tsconfig.test.json](../../tsconfig.test.json)); `tsconfig.json` excludes `**/*.test.ts` so they
never reach `out/` and never ship in the VSIX. This is why `elementMarkdown.ts` was split out
of `elementContext.ts` — the renderer is testable precisely because it imports nothing.
`import type` is fine anywhere; it is erased.
