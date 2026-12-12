---
paths:
  - "src/chat/**"
  - "preview-src/**"
  - "media/chat.css"
---

# HoverDeck reference: The chat: layout, design and view modes

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## The AI Browser chat

The 0.7 headline: a chat of our own, beside Claude Code's and Codex's, **in the secondary (right)
side bar and only there** — container `aiBrowserChat` under `viewsContainers.secondarySidebar`,
view `aiBrowser.chat`.

**That contribution point exists only from VS Code 1.106**, and below it there is no chat at
all — but not because the host ignores the contribution. **A view whose container the host does
not know is moved into Explorer** ("View container '…' does not exist and all views registered
to it will be added to 'Explorer'"), so without a guard an older VS Code showed the chat on the
left after all. The view therefore carries `when: !aiBrowser.chatUnsupported`, set at activation
below 1.106 (`supportsSecondarySidebar` in `chatView.ts`), and the same key hides the chat's nine
commands from the palette (New Chat, Chat History, Refresh Agents and the six "Add … to AI
Browser Chat") and Chat Settings and Record Page to AI Browser Chat as well, since `aiBrowser.chat.focus` does not exist there. A key is set at
activation and the view can resolve first, so `_blocked()` refuses below 1.106 as well — no CLI
starts there whichever lands first. Both assistants'
own extensions add a left activity bar copy for those versions, gated on a context key of the
same kind (`claude-code:doesNotSupportSecondarySidebar`, `chatgpt.doesNotSupportSecondarySidebar`,
both set below 1.106). That fallback was built here and **removed on request — the chat is
right-hand only.** The first version had the opposite
mistake, an activity bar container only, reported as "the chat did not appear in the right
panel": that is where people look, because that is where the other two are. It does **not** reimplement an agent — it
drives the user's own installed Claude Code and Codex CLIs, the way their VS Code extensions do,
so it runs on the user's existing subscription and sign-in, and the model list, the efforts and
the usage are whatever that CLI reports.

What is built, and what is not yet:

- **Built:** agent detection; agent / model / effort selectors from the CLIs themselves; a
  streaming conversation with stop; messages sent during a turn; the `+` menu (screenshot of the
  page, element from the page, page address, file); the `U` usage popup (plan limits per agent,
  plus this chat's tokens and cost), the button coloured by the nearest limit and a line above
  the chat from 90 %; history with resume; new chat; refresh; several
  conversations at once, as tabs; the agents an agent starts, listed, each stoppable on its own;
  approvals asked in the chat, with an Auto / Ask / Deny menu by category; questions with choices
  answered in a form while the turn waits; messages added to a
  running turn or queued for after it; the browser tools, handed to both agents
  at every start whether or not Connect was ever pressed — see
  [Approvals and the browser tools](chat-processes-approvals.md#approvals-and-the-browser-tools).
- **Not built yet:** browser tools given to the agent *in process*, with no MCP server, port or
  token — Codex's `dynamicTools` (see below) and the equivalent for Claude. Today the chat hands
  each CLI this window's own MCP server instead, which needs the server running.

### The layout, as asked for

Bottom to top: a toolbar row — `+`, the browser button, the agent pill, the model pill, the effort
slider (fixed width, no visible effort text; an immediate hover/focus tooltip names the current
level and a soft silver-grey/sky-blue/pale-violet thumb indicates increasing effort, with yellow for Max and
peach-orange for Ultra/Super/Extreme), the approval button ([approvals](chat-processes-approvals.md#approvals-and-the-browser-tools)) and, pushed right, the agents button (only while the chat has agents — see
[Agents the agent starts](chat-agents-and-surfaces.md#agents-the-agent-starts)), the context pie ([below](chat-usage-and-palette.md#the-context-pie-and-compacting)), `U` (coloured by how much of the plan is used, [below](chat-usage-and-palette.md#the-plan-limit-line-and-the-colour-of-u)) — then the message box with, in a column at its right, Send / Stop, the microphone under it ([voice messages](chat-sound-awake-voice.md#voice-messages)) and the queue button while a turn runs, then the conversation, and above it, under the tabs, the plan-limit line while a limit is 90 % used or credits are spent. The
browser button (icon only, a globe — `codicon-globe`, the same mark as the extension's own
status bar item and toolbar dropdown; `codicon-browser` reads as a window) opens a new browser
tab and does nothing else: it runs
`aiBrowser.newTab`, the dropdown's own "Open New Browser Tab", so the integrated browser or the
panel is chosen by the same rule as everywhere else.

**The "/" button**, right of the globe — a square with a slash, both drawn in CSS, 15 px with its
border (17 px before; made smaller on request, so it no longer matches the `U` and the pie): the slash is a
line from the box's centre (`.slash-mark::before`), since a font's "/" has side bearings and sits
on the baseline, and so was never in the middle of the square — opens **the palette**: a search
box at the top, focused at once so typing filters straight away (asked for, after Claude Code's
own "/"), over the chat's own commands and the agent's skills. See
[Skills and commands](chat-usage-and-palette.md#skills-and-commands-the--palette).

The chat's own two are first, under *Chat*: **Clear conversation** starts the tab over with the
same agent, the old conversation staying in the history (what Claude Code's `/clear` does), asking
first in the same place when the tab is working; **Export conversation** asks where to — the
clipboard, or **Save to file…**, which opens the transcript (`chatTranscript`, the one handed to
the other agent) as a new editor tab named `chat-<title>-<time>.md` and runs Save As, so the user
picks the place. **That editor is plain text** although the name ends in `.md`: a reply or a
page's words in a Markdown editor make `[x](command:…)` a link that runs a command on Cmd+click
(#371).

**The folder button**, right of "/" (`codicon-folder`), sets where the tab's agent works and
opens a GitHub repository — see [The working folder](chat-workdir-git.md#the-working-folder).

**Every visible button of the bottom bar has a tooltip** saying what it does, and its key where it
has one — asked for: Attach, the browser, "/", the agent and model pills, effort, approvals,
usage, queue (⌘/Ctrl+Enter) and Send / Stop (Enter, Shift+Enter for a new line). The Agents panel
also has a **Close** button centred at its foot (`panelFooter`), asked for: the X at the top is
far once the list is scrolled.

**↑ / ↓ in the message box walk through the messages sent before**, as in a terminal: ↑ older,
↓ newer, and past the newest the text typed before walking comes back. **↑ starts a walk only
from an empty box or with the caret at the very start**; once a recalled message is on show, ↑
goes on from its first line and ↓ from its last. "No line break before the caret" was the first
rule and it was wrong in the narrow side bar: a long paragraph wraps onto several lines there, ↑
means the line above, and it swapped the draft for the last message — and typing into that then
lost the draft for good (#364). The draft from before a walk is kept while an edited recalled
message is walked away from. A recalled message is entered at its end. Kept per workspace in
`workspaceState` (`aiBrowser.chat.inputHistory`, the last 100, a repeat of the newest not stored
twice, nothing over 20 000 characters — a pasted log is not worth recalling, and the list is
rewritten and posted on every send) — per
workspace like the chat history, since a prompt is usually about its project. A message is
remembered before the agent check, so one refused for want of an agent is the first thing ↑
brings back.

**An empty chat's title carries the installed version** in small grey type beside the product name, absolutely placed off the name's right edge so the name stays centred (`ChatViewState.productVersion`, read once from the extension's own `packageJSON`, checked against a version shape; `shared`, so Chrome and the website show the editor's version).

**An empty chat shows NEWS.md.** The root `NEWS.md` holds an introduction — the paragraph before
the first entry — and entries, each a `## <version> — <date>` heading over a bullet list, newest
first. The welcome shows the introduction under the title, centred in the panel, then **the
features worth trying** (asked for) — bullets placed between the introduction and the first entry,
each written exactly `- $(codicon) **Name** — one line`, drawn as icon, bold name, dash and text
above "Show changelog"; a bullet of any other shape there is skipped. **An announcement that must not be missed is a `> ` quote there instead** (`> $(codicon) **Name** — text`, `notices` in `ChatNews`), drawn above the features as a yellow-edged card (`.welcome-notice`); inside an entry a `> ` line is a highlight, listed first and marked in the changelog (`highlights`, `.news-highlight`). The AI Browser build uses it for the split into AI Browser and HoverDeck, and an icon name that is not
a plain codicon id draws `star` — and the newest six entries in small print as "What's new". The file is read once from the installed
extension (`extensionUri`), not from a workspace, so it always describes the build that is
running; it ships in the VSIX like README.md, and a change reaches users with the next release.
[src/chat/news.ts](../../src/chat/news.ts) reads it (leaf, under test, including a test that the shipped
file parses), forgivingly: comments are skipped, entries without items are dropped, and a file
that cannot be read leaves the welcome its own one-line text. **Each build has its own file**: HoverDeck reads `NEWS.hoverdeck.md` (falling back to `NEWS.md` if it is missing), AI Browser `NEWS.md` (`_readNews` in `chatView.ts`); both ship in both VSIXs. HoverDeck's must not announce the AI Browser-only commands (Connect …, Add … to Claude Code / Codex, Copy Recording Prompt) — `news.test.ts` checks it. **Add an entry with every release
that ships something a user would notice**, in each file it concerns; the authoring notes are in the file's own comment.
**And [CHANGELOG.md](../../CHANGELOG.md) with it**, one short paragraph per version, newest first: the
README's own *Changelog* section fell four releases behind (0.7.0–0.7.3) while NEWS.md kept up, and
moved to that file when the README was cut back; the README links to it under *More*. Keep the
two saying the same things for each release.

**"Hide changelog" folds "What's new" away, and "Show changelog" brings it back** — links in the
small print, asked for. The choice is kept in `globalState` (`aiBrowser.chat.newsHiddenAt`), so it
holds in every window, and it is stored as **the newest entry's title at the moment of hiding**:
when a release adds an entry, the list shows itself again. Hiding the changelog once must not mean
never hearing of a new feature, which a plain boolean would have made permanent. The title bar carries
icon buttons: New Chat, Chat History (`view/title`, `navigation@1..2`); Refresh Agents was removed from it on request and stays in the palette. The agents
button, `U` and Send are one group with `margin-left: auto`, so a narrow side bar wraps them
*together* onto the next line at the right. Where it wraps depends on the font: measured at
420 px / 380 px in VS Code before the agents button existed, and at 440 px in headless Chrome
with and without it — the button did not move the wrap point there.

### The design, and where each part came from

Asked for as "look at the Claude Code and Codex panels and do something similar". Both were read
from their shipped webviews — Claude Code 2.1.301 (`webview/index.css`, CSS modules), Codex
26.1007 (`webview/assets/*.css`, Tailwind v4) — and the parts were taken, not the code:

| Part | From | What it is here |
|---|---|---|
| tokens | Codex | borders and soft surfaces are `--vscode-foreground` at 5–14 % (`color-mix`), so every theme works with no light/dark branches |
| bottom anchoring | Codex (`flex-col-reverse`) | a `flex: 1 0 0` spacer above the first turn — a short chat sits by the composer |
| sticky prompt | Claude Code (`.message.stickyHeader`) | each turn's prompt is `position: sticky; top: 0` **inside its turn**, so the prompt being answered stays on top and the next one pushes it away; a gradient lets rows fade under it |
| timeline | Claude Code (`.timelineMessage`) | a dot per row and a 1 px line between rows; green done, red failed, warning-coloured stopped, blinking accent running |
| activity rows | Codex | "Ran `cmd`", "Read a.txt", "Edited app.ts +3 −1", chevron on hover |
| terminal card | Codex shell block | `$ command`, its first three lines, then the output's last three, no scroll down (asked for); footer "✓ Success" / "Exit code N" / "Running…", copy buttons on hover |
| diff card | Codex | file header with +N −N, then the first three removed and the first three added lines on `diffEditor.inserted/removedLineBackground` and how many more — no context, no hunks, no scroll down (asked for); a click opens the whole change in the diff editor |
| thinking | both | "Thinking" with a shimmer while it streams, "Thought for 4s" after; collapsed, body at most 140 px |
| working line | Claude Code's spinner row, Codex's shimmer | a star changing shape every 120 ms (`· ✢ ✳ ✶ ✻ ✽` and back, in the accent colour, still under reduced motion), then "Browsing… 12s"; when the turn ends a small square takes the star's slot, so the line does not shift, before "Browsed for 42s" and, right-aligned, the turn's tokens "↑ 35k ↓ 812" — all asked for |
| composer | Codex surface, Claude Code focus ring | 12 px radius, soft shadow, accent ring on focus, round send button in the foreground colour |
| pills and menus | both | agent and model are ghost pills opening in-view menus (label, description, check), not native `<select>`s |
| code blocks | both | header with the language — in the chart yellow, bold (asked for) — and a copy button; the code a little brighter than the prose, mixed towards white on a dark theme and towards black on a light one (`body.vscode-dark` / `vscode-light`; high contrast keeps its own) |
| quotes | asked for | `6px 14px` inside, a 3 px left border in the chart yellow, text at 88 % of the foreground; consecutive `>` lines are **one** blockquote, a bare `>` a paragraph break — each line used to be a blockquote of its own, which padding turned into a stack of boxes; a quote with no text (a lone `>` while a reply streams) draws nothing; a copy button at its bottom right on hover (`corner-copy`, asked for) copies the quote's text (paragraphs, not the `>`), and the edge rules use `p:first-of-type` / `p:last-of-type` so the button is not their last child (#392) |
| running a shell block | asked for | a code block fenced as `bash`, `sh`, `zsh`, `shell`, `console`, `fish`, `powershell`, `cmd` … gets a terminal button left of Copy on hover (`runInTerminalButton`, `shellLangs`); a menu asks where — **VS Code Terminal** — the active one (a new one in the conversation's folder if none) —, **Chat's terminal** — the conversation's terminal in the composer's Terminal tab (target `own` with `tabId`; the view switches to the tab, the host starts the terminal if needed via `_openComposerTerminal`, waits out a start already under way, and types after 400 ms for a fresh shell; offered only while the Terminal tab is shown) —, a running terminal tab, or **New terminal tab** — and `_runInTerminal` types the block with Enter (lines as `\r` in a tab, `sendText` in VS Code's). The click is the consent, no card; refused where `_blocked()` is; `runInTerminal` is editor-only in `commands.ts` |
| copying a message | asked for | a copy button at the bottom right of every prompt and reply, on hover (`.message-copy`); a reply copies as its Markdown; the prompt's copy does not fold the prompt |
| spacing | asked for | rows `--row-pad` (10px) apart above and below — 6px at first, widened on request twice; the timeline's dot and line are placed from the same variable, so change only it — and 20px between turns — none after a turn that holds only its prompt, so messages added during a turn sit 22px apart rather than 42 (asked for); in a reply, paragraphs, lists, quotes, code blocks and tables 0.9em apart |
| lists | asked for | a bullet is an em dash (`list-style-type: "— "`) in the theme's chart yellow, items 0.4em apart; numbered items 0.7em apart, their number bold in the same yellow; headings (`#`…`######`, h5 and h6 sized as h4) bold (700), a little larger by level — 1.3, 1.2, 1.12 and 1.05em — and coloured from that yellow at h6 to white at h1, a fifth more white each level up (`level-N`, `--heading-yellow`); on a light theme the top is the foreground, since white would not read |
| sending | asked for | the message's text lifts out of the box and flies to its prompt in the thread (`launchFlight` / `landFlight`): the prompt's text is hidden until the flight lands, so the words are on screen once; the target is the first new prompt **with this text** (two sends inside one post round trip put both prompts in at once, and "the last prompt" was the wrong one), hidden again if it is rebuilt in flight; a chat switch stops the flight; a send with no prompt appearing within 1.5 s (still waiting for detection, refused) fades in place; nothing flies under reduced motion. **After a send the thread follows its end for 4 s** (`followAfterSend`, `sentFollowMs`), whatever it showed: the prompt arrives a post later and a long one used to leave the reader at its top while the thinking started below; every render of that chat re-pins to the end, and a wheel, press or touch on the thread ends it. **Past those 4 s a thread at its end stays there while it grows** (`followThreadEnd`): a `MutationObserver` on the thread, a `ResizeObserver` and image `load` re-pin once a frame while `threadFollowsEnd` holds — one post could add more than `renderThread`'s 60 px (a thinking block, a tool's output), which left the reader behind the reply for good. A wheel up clears the flag at once, the scroll event otherwise; nothing moves while a pointer is held on the thread (#365); `renderThread` sets the flag itself after placing the scroll, or the queued frame would pull a restored position to the end |

**The Markdown reader** handles what replies use: fenced code, headings, quotes, rules, tables
(outer pipes optional, one column allowed, a `|` inside inline code or escaped `\|` kept as text),
bullet and numbered lists — **an indented item is a list of its own inside the item above**, and a
list starts at the number the model wrote — and inline code, bold, italics and links, formatted
recursively so `` **`npm test`** `` shows no backticks. A line over 4 000 characters is shown as
plain text: the inline pattern backtracks on long runs of backticks or `[` (0.5–0.9 s for 40 000
of them), and a streaming reply is re-rendered every 40 ms.

**A ` ```paste ` block is text for the user to paste elsewhere** (asked for: a ticket comment
inside a long reply had to be selected by hand). `pasteBlock` in `chat.ts` draws a fence whose
language is `paste` or `clipboard` as rendered Markdown in a green frame, the rest of the fence
line as its title, with a Copy button that is always shown. Copy puts the block's Markdown
source on `text/plain` and its rendered HTML (`selectionTree` → `treeHtml`) on `text/html`
through `copyRich` (`chatSelection.ts`): a one-off capture-phase `copy` listener filled by
`execCommand('copy')`, stopped so the selection handler does not overwrite it, falling back to
the host's text-only `copy`. Agents are told with every message (`pasteBlockInstruction` in
`chatTab.ts`, sent beside the visualization instruction, so only where that one is), including
to use four backticks when the content holds a code fence — a three-backtick fence inside would
close the block. **Models do not always follow that**, so a paste block reads its content as
Markdown with nesting (`fenceEnd(…, nested)`): a fence with an info string inside it (` ```text `)
opens an inner block, and the next bare fence closes that one, not the paste block. Only a bare
inner block of the same length still ends the paste block early. **Not run inside VS Code yet.**

**Links open, and a click chooses where** (asked for): a click opens the address in the built-in
browser through `aiBrowser.show` — so `useIntegratedBrowser` and the grant decide as everywhere
else, the panel included — and ⌘-click (Ctrl-click elsewhere) in the system browser through
`env.openExternal`. A right-click opens a menu in the view (`linkMenu`): both browsers, with the
gesture shown at the right of each row (`MenuItem.shortcut`), Copy Link and Copy Link Text. Both
`[text](https://…)` and a bare `https://…` are links; sentence punctuation after a bare address
is not part of it. Details that matter:

- **Never an `<a href>`**: a click in a webview navigates the view itself. The node is a span the
  host is asked to open (`openLink`).
- **The host takes only `http` and `https`** (`_openLink`), whatever the view sends: the address
  is the model's, and `command:`, `file:` or `vscode:` would make a click run something.
- **On a Mac only ⌘ means "system browser"**: Ctrl-click there is the right click, which opens the
  menu.
- **A click that ends a selection opens nothing**, and the link's click does not reach the row
  around it, which may fold on a click.
- **The menu opens below a link with no room above it**: `#app` clips what overflows, and a link
  near the top of the thread lost the menu's upper rows. `openAbove` resets `top` for that reason.
- **A ⌘-click on a localhost address can still land in this extension**: `openExternal` goes
  through the external URI openers, and ours claims localhost-like hosts.
- **A link inside a panel keeps the panel open under its menu** — an agent's report in the Agents
  panel holds links too. `openMenu`'s `keep` leaves that panel open, the menu is drawn above it
  (`.over-panel`, z-index 45 over the panel's 40), and choosing a row, a press elsewhere or the
  first Escape closes only the menu (`closeMenuOverPanel`). Closing the panel, as every other menu
  does, hid the link and put the menu in the view's top-left corner (#428).

**The file a Read or an edit row names opens on a click** (asked for): `fileLink` marks the name,
and the host's `openFile` opens it with `vscode.open` as a preview tab of the active group — so
text gets the text editor, an image the image preview, anything else whatever VS Code picks; a
folder is revealed in the Explorer. The path is the agent's: absolute as both CLIs give it, `~/…`
expanded as Claude Code itself does, a relative one taken from the agents' working directory. A
file that is gone is refused in the status bar. Two details:

- **The row's head is a button, and a disabled button passes no clicks to what is inside it.** A
  Read row has nothing to unfold and used to be disabled, so its head is now enabled while it
  names a file (`no-body` keeps the plain cursor), and the click is sorted in `toolNode`: on the
  name it opens the file, elsewhere it folds the row if there is anything to fold.
- **A click that ends a selection of the name opens nothing** — and only a selection touching
  the name counts (`containsNode`). A press on a button does not collapse a selection elsewhere,
  so testing for any selection left the name dead while some text in a reply was selected (#429).

Codex reads through commands (`cat`, `sed`), whose rows are commands; only its `View image` is a
Read row.

**File names in the conversation carry the Explorer's icon** — asked for, for the agents'
replies, the user's messages and the composer's chips (not the folder list): the file of a Read or
an edit row, a local file link in a reply, inline code that names a file (`chat.ts` — any name
with an extension the theme or a language knows), in a sent prompt its file chips
(`UserEntry.attachmentFiles`, from `AttachmentChip.iconName`, set only where the chip is one file:
a file, a folder, a pasted file, a selection) and path-like words in its text, and the same chips
and the suggestions in the composer (`chipIcon`, falling back to the kind's codicon; a screenshot
keeps its thumbnail). How it holds together:

- **The webview cannot reach the workbench's icons**, so the host reads the theme
  `workbench.iconTheme` selects (`loadFileIconTable` in `fileIconTheme.ts`, the same loader as the
  Git list's), merges its `light` / `highContrast` section for the colour theme's kind, resolves
  every definition to a webview resource, adds the languages by name and extension from the
  extensions' contributions and the plain-name and `*.ext` entries of `files.associations`, and
  posts the table (`fileIcons`). The view looks names up itself (`resolveFileIcon`): a reply can
  name any file, so they cannot be resolved one path at a time as the Git list's are. VS Code's
  order: file name, extensions longest first, language, the theme's default. No theme, or none for
  the name (a folder in Seti), draws nothing.
- **Sent on `ready` and on every change of the icon theme, `files.associations`, the colour
  theme or the installed extensions**, only to a live view, the newest request winning. A table
  that differs from the one shown bumps `fileIconsSignature`, which is in every row's signature,
  so the rows on screen are drawn again with it — the whole conversation, so an equal table
  changes nothing (most of those events change nothing about icons). The host keeps the last
  table and posts it before the first state on `ready`, so an opened chat is drawn once with its
  icons rather than drawn and then drawn again.
- **The table carries only what the colour theme's kind reaches, and each font once**
  (`fonts`, an icon naming it by index): measured on Seti, 96 KB with every definition and the
  font address repeated per icon, 29 KB this way. A lookup is ~0.25 µs; reading the theme ~1 ms.
- **The icon is one line tall and centred on it** (`height: 1lh`, `vertical-align: top`, the
  glyph's 150% on `::before` only, through `--icon-size`), as the Explorer centres icons in its
  rows. A box 1em tall with the size on the box left the glyph riding above the text.
- **In a chip the glyph's box is 12px, not 16px, with no margin**: Seti's glyph at 19.5px has
  about 3.7px of empty bearing on each side, so a 16px box plus the chip's own 5px `gap` left the
  icon far from "@1 image.png". An SVG icon keeps 16px — it has no bearings.
- **The view is created with the theme's folder among its resource roots** (`chatResourceRoots`,
  used by `resolveWebviewView` and every theme read). A change of `localResourceRoots` makes VS
  Code send the page again (`contentOptions` → `doUpdateContent`, read in the 1.137 bundle): the
  script starts over and every message posted until its next `ready` is lost. Created with
  `media/` alone, the first theme read on `ready` reloaded the chat on every opening — in any
  window, once the table was read regardless of Git. Switching to a theme from another extension
  still reloads it once; nothing else can add that folder.
- **In prose a word needs a `/` to count** (`namesFile`): an icon before "Node.js" would be wrong;
  a name the theme knows on its own (`package.json`) is the exception. In inline code a known
  extension is enough. Prompt words are found greedily and their trailing `.` / `:` taken off in a
  loop (`withFileIcons`): a lazy token with a lookahead for that punctuation was quadratic on a
  long run of dots (200 ms for 20 000, measured), and so is `/[.:]+$/` on the same input.
- **The glyph is `::before { content: attr(data-char) }`**, not text: copying a reply or a prompt
  takes no private-use character. The font is loaded with the `FontFace` API (`font-src` allows
  `cspSource`), an SVG icon is a background image set through the CSSOM — no `<style>`, which the
  CSP refuses.

Verified: the leaf under `npm test`; the compiled loader against the real Seti theme of the installed VS Code
with a stubbed `vscode` (dark and light colours, `package.json`, `Dockerfile`, a language-only
match, a folder with no icon); the glyphs in headless Chrome. **Not run inside VS Code yet.**

**The phrase is one of fifty pairs** ("Browsing…" / "Browsed for"). While a turn runs a random
one is shown and replaced every 8 s; the past form is picked from the turn's start time, so it
does not change on a re-render or after a reload. **The working line, "N agents running" under a
finished turn and the "Worked for …" line a turn leaves behind are all the chat text's own size**
(asked for) — the body's font size set outright rather than in `em`, so no parent scales them; the
star is 17px and the square 10px, and the token counts stay in the small print (`.worked-tokens`,
0.92em). **All three have the same space above them, 8px** (`margin-top`, asked for: twice the 4px
it was, and one value for the three), and the working line 2px inside, as "agents running" has.

**Beside the tokens, when the turn ran** (asked for): `turnSpan` in [preview-src/turnTime.ts](../../preview-src/turnTime.ts)
(leaf, under test) writes the prompt's `at` to `at + workedMs` the way people say it — `12:20–12:40 · 15 min ago`
today within twelve hours, `today 09:05–09:40`, `yesterday 12:20–12:40`, a weekday within the week, then `Nov 3`
(and the year when it differs); a turn across midnight names both days. Local time, 24-hour clock; the tooltip has the
full dates. `.worked-when` carries `data-start` / `data-end` and `tickTurnTimes` refills it in place every 30 s, so
"15 min ago" moves on without rebuilding the row (#365). The end is approximate for a message that waited in a queue
(`workedMs` counts from the turn's own start). The `.worked` line wraps in a narrow side bar, time and tokens staying
on the right.

**A turn's tokens are the difference in the chat's totals across the turn**, shown only when the
agent reported any. That one rule is right for both agents although they report differently —
Claude Code's `result.usage` is per turn and is added up, Codex's `tokenUsage.total` is the
thread's running total and replaces the figure — measured: two short Codex turns read 17 811 and
17 828, not 17 811 and 35 639. "Sent" includes cached input, which the tooltip breaks out.

- **Turns waiting are a queue (`_pending`), not one baseline**, and a Claude message sent
  mid-turn is not in it. Measured on 2.1.301, Claude Code does one of two things with such a
  message: **taken into the running turn** at the next tool boundary when it arrives while a tool
  runs — the final reply answers both, and there is one `result`; or **answered by a turn of its
  own** when it arrives during the final text — a second `result`, announced by `status:
  requesting` milliseconds after the first. Only the CLI knows which, and it says so only by
  starting that turn. So a mid-turn message waits in `ChatTab._waiting`, `ClaudeSession` counts
  only an idle send as a turn, and an `autoTurn` within two seconds of a turn's end takes the
  waiting prompt as its own (with its baseline and start time); a later one is an agent's.
  Counting every message as a turn was the first design, from a measurement of the second case
  only: after a merged message the count stayed at one, and the tab read as working for good —
  Stop up, the close asking for confirmation (#384). A Codex message sent mid-turn steers the
  running turn and is not queued.
- **Codex's running total survives a restart.** Measured: a thread resumed in a new app-server
  reported 39 496 after its second turn, the first having ended at 19 740. A total that ever
  comes back *lower* than what is counted is a counter that started again, and is added on top
  (`_tokenOffset`) instead of taking the chat's totals backwards. An *equal* total is a repeat,
  not a reset, or one duplicated event would double the count.

**Every tool call starts folded** — View Mode Compact, the default (asked for); in Standard a call with something to show — a
command, an edit, an MCP tool's IN / OUT — opens by default. Reads never have a body. **A folded
row still says what the call does** (asked for): a line under its title (`toolSummary`) — a
command's own description (Claude Code's Bash `description`, Codex's parsed actions), an MCP
tool's arguments as `key: value · …` (read line by line from the pretty-printed JSON when the
input was cut and no longer parses — a long argument, or a body cut for the history) — cut to one
line with an ellipsis, the whole in its tooltip,
and a click on it unfolds the row. Nothing is added where the title already says it: a read, an
edit, a search, a fetch, an agent, a tool whose detail is in its title, an MCP call with no
arguments. **A click on an IN or OUT block, or on a command or its output, opens that text in an
editor tab** (`openText`): read-only, plain text under the `ai-browser-attachment:` scheme, as a
chip's text is (#371 — a command's output or a page's markup can hold `[x](command:…)`), a
preview so the next one reuses the tab, cut at 2 000 000 characters with a line saying so. **A
diff card shows the change's counts and its first three removed and first three added lines,
nothing more** (`diffCard`, `ioLines`, asked for): no context lines, no hunk headers, each line cut
at 1 000 characters, and "5 more removed · 9 more added" under them, outside the part that scrolls
sideways. The card is as tall as those lines — **no scroll down inside it**, only sideways for a
long line of code (`.diff .card-body`). **A click on it opens the whole change in VS Code's diff
editor** (`openDiff` → `vscode.diff`, asked for):
the two sides are built from the card's own text by `diffSides` (leaf, under test) — `-` lines
before, `+` lines after, context in both, a `⋯` line in both where one hunk ends and the next
begins — and opened like `openText`'s, read-only plain text. Not the file on disk: it may have
changed since, and the card is what the agent did. `---` / `+++` count as a file header only as a
pair outside a hunk: Claude Code's Edit has no hunk, and a removed SQL comment `-- x` arrives as
`--- x`. **Neither opens on a click that ends a selection, on the copy button, or on the first
click of a double or triple click** (`onPlainClick`): that click arrives before the word or line
is selected, so testing the selection then opened a tab — taking focus — under someone selecting
a word to copy (#408). The open waits 300 ms and is dropped if another click or a selection comes.
Those blocks are darker than a
code block, the IN / OUT label in a column of its own, after Claude Code's panel. What the user opened or closed is remembered
per row until the chat changes (#346). Clicking a prompt folds or unfolds it — but not a click
that ends a text selection, and the prompt is not rebuilt for it, or the next post (every 40 ms
while a reply streams) took the selection away.

**Rendering is keyed.** Each entry's DOM is rebuilt only when its JSON (or its open state)
changes; a streaming reply rewrites one row many times a second, and rebuilding the thread each
time lost the reader's selection and scroll position. Rows belong to turns, a turn being a user
entry and what follows it; entries before the first prompt (a notice) form a turn of their own.
**A row a pointer is pressed in is not rebuilt until the press ends** (`pressedRow`): a running
command's row changes with every chunk of output, and a rebuild between press and release lost
the click — 0 of 10 landed at a post every 40 ms (#410). It keeps its old signature, so it is
rebuilt right after the click (`pressEnded`). **The signature carries "Fold Tool Calls" too**, or
the rows already on screen kept the old setting until another chat was shown (#411).

**An MCP call's IN and OUT show three lines and nothing more** (asked for — "if they need it they
click and look in the file"): `ioLines` in `chat.ts` and `--io-lines` in `chat.css`, which must
say the same. Only those lines are put in the page, each cut at 1 000 characters (`capLine`) —
a tool's output can run to megabytes — and the block is that tall with no scroll; a cut block
fades at its foot and says "N more lines" (`cutHint`, `.io-more`), and a click opens the whole
text in a tab, as copying copies it. Two details cost a measurement: the `pre` is `content-box`,
so the height is three lines *without* the padding (with it, almost a fourth line showed), and it
is cut with `overflow: clip` at the content box, or the next wrapped line peeked into the bottom
padding. **A command card shows three lines of each half too** (asked for, after it went on
showing the whole of both): the command's first three, cut and faded the same way, with "N more
lines"; the output's **last** three — its newest, where a run's result is — one line each,
scrolled sideways rather than wrapped, since a wrapped last line would be the part cut off, with
"N earlier lines" at its top right and a fade at its top (`.cut-above`). A click opens either
whole in a tab, as before.

**Copy goes through the host** (`{ type: 'copy' }` → `env.clipboard`): `navigator.clipboard` in
a webview depends on the host granting it.

**A selection copied from the chat carries its formatting** (asked for): Markdown on
`text/plain`, HTML on `text/html`, sent attachment badges as their `[att:…|label]` tag in the
Markdown (so a paste into the composer brings the attachment back) and `<code>label</code>` in the
HTML. [preview-src/selectionRich.ts](../../preview-src/selectionRich.ts) reads the live range into a
small tree — clipped to the range, hidden rows (Minimal mode), buttons, icon glyphs and a badge's
hidden `@N` left out — and `treeMarkdown` / `treeHtml` (no DOM, under test) write it. A selection
inside code is the code alone; part of one paragraph, item or cell is inline formatting only;
plain text with no markup is copied as `selection.toString()`, as before. Links carry
`data-href` for this (`linkNode`); the HTML keeps only http/https/file links. The clipboard write
is `document.execCommand('copy')` from the Cmd/Ctrl+C handler, so our own `copy` handler can set
both formats — the host's `env.clipboard` is text-only and is used only when no copy event with a
clipboard arrives (`chatSelection.ts`). **Do not post to the host after filling the event**: its
`writeText` lands later and replaces the HTML with plain text. Checked in headless Chrome against
a rendered DOM; **not run inside VS Code yet** (whether the webview passes `text/html` through).

**Testing the look in headless Chrome has two traps**, both of which look exactly like real bugs:
it will not make a window narrower than 500 px (`--window-size` silently crops the screenshot, so
set `html { width: 340px }` instead), and **`--virtual-time-budget` freezes CSS transitions and
animations** at their first frame — the Stop button rendered as a blank light disc and the model
menu at half opacity until `* { transition: none !important; animation: none !important }` was
added to the harness. Measure with `getComputedStyle` before believing a colour.

**History, usage and the menus are drawn inside the view**, never as a QuickPick or a modal:
anything that overlays the workbench can pause a browser tab
([A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser)).
The file picker is the one exception — a native OS dialog, which the overlay manager does not
see. Popups are positioned relative to `#app`, not the window. A panel drawn over the chat (History, Agents, Agent
apps) has a back arrow before its title and a close button at the right, both closing it
(`panelHead`) — asked for, since a back arrow at the top left is where a side bar is expected to
have one. An agent's card keeps its own arrow, which goes back to the list.

**Nothing from a model or a page is parsed as HTML.** `preview-src/chat.ts` has its own small
Markdown reader (fences, headings, lists, quotes, tables, rules, paragraphs, inline code, bold,
italics, links) that builds nodes and sets `textContent`. Links are spans the host is asked to
open, never `<a href>` — a click in a webview would navigate the view itself; see the Markdown
reader above. The CSP is the panel's
minus `frame-src`, plus `img-src data:` for screenshot thumbnails, and `'nonce-…'` in `style-src`
for xterm's own `<style>` elements (see [Terminal tabs](terminal-tabs.md#the-webview-xterm-under-the-chats-csp)).

**The host owns the state; the webview renders it.** Every change posts a whole
`ChatViewState`, coalesced to one post per 40 ms while text streams. **A post sent before the
webview's script says `ready` is lost**, not queued by VS Code, so `_postMessage` holds
non-state messages until then — a title-bar command reveals a view that was never opened and
posts in the same breath.

### View modes: Minimal, Compact, Standard

Asked for, replacing the Compact switch: **View Mode** in the approval menu's foot, the setting
`aiBrowser.chat.viewMode` (`ChatViewMode` in the protocol). **Standard** is what Compact off was —
every tool call unfolded; **Compact** what Compact on was — every call folded, the default;
**Minimal** shows only the prompts and the replies.

- **Minimal folds a turn's work under one line below its prompt** (`renderSummary`): "2 tool
  calls · 1 agent · 3 thoughts · 1 approval · ↑ 35k ↓ 812", a chevron before it. A click opens
  that turn as Compact shows it and another folds it back (`turn:<prompt index>` in `toggled`, so
  per chat, as a row's own choice is). The work is tool calls, agents, thinking and **answered**
  approvals (`isBackground`); replies, notices, errors and a question still waiting stay in view —
  a pending card must be answerable. A turn with no work has no line.
- **While the turn runs, a second line names the latest piece of work** — the way its own row
  would title it ("Running `npm run lint`", "Thinking", "Read README.md") — and the next replaces
  it; it goes when the turn ends or the turn is opened. **Plain colour, never the shimmer**:
  `background-clip: text` drew nothing inside the line's ellipsis-clipping parent, so only the
  icon showed (#360's trap, met again in harness). **A click on the line opens what that call's
  unfolded row would** (asked for; `openToolDetails`, `onPlainClick`'s rules): an edit's change in
  the diff editor, a read's file, an agent's card, a command or a tool's input and output as a
  plain-text tab. The line is one target — its file name is not a separate link — and the entry
  it opens is read at click time (`summaryLatest`), since the line is rebuilt only when its title
  changes, not on every chunk of output (#410).
- **The rows are still rendered and hidden by class** (`.turn.minimal-folded .row.background`),
  so opening a turn is instant and keyed rendering is untouched; the timeline's connecting line
  is switched off in a folded turn, where hidden rows left it running to nothing. The summary's
  button is built once and its text set in place (#365).
- **The setting is read with `inspect`** (`readViewMode`): `get` answers the declared default and
  would hide the older `aiBrowser.chat.collapseToolCalls`, which is still read while View Mode is
  unset — `false` as Standard, anything else Compact — so nobody's choice changed. A value outside
  the three is not a choice. The menu writes `viewMode` (`setViewMode` → `_setViewMode`) where it
  is in force: the workspace when a workspace value of either setting would shadow a user one.
