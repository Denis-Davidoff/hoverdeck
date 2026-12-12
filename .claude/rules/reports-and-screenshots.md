---
paths:
  - "src/elements/**"
  - "src/browser/screenshot*.ts"
  - "src/browser/pngDecode.ts"
  - "src/browser/jpegEncode.ts"
  - "src/browser/clipboardImage.ts"
  - "src/core/safeFiles.ts"
---

# HoverDeck reference: Handing reports to Claude Code and Codex; screenshots

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Handing reports to Claude Code and Codex

Six dropdown entries — element / CSS path / XPath, to each assistant — write a Markdown report
and hand it over. [src/elements/assistants.ts](../../src/elements/assistants.ts) owns the mechanics,
[src/elements/reportFormat.ts](../../src/elements/reportFormat.ts) the text (leaf module, under test).

**Neither extension has an API.** Both are driven through commands they register, and the two
are shaped differently enough that there is no shared path:

| | Claude Code | Codex |
|---|---|---|
| command | `claude-vscode.insertAtMention` | `chatgpt.addFileToThread` |
| arguments | **none** — it builds `@<path relative to the workspace>` from the *active editor* | the URI, directly |
| reports live in | `<folder>/.ai-browser/` | the temp directory |
| needs a folder | yes, with a `file` scheme | no |

Because Claude Code's command takes no arguments, the sequence is: write the file → open it →
`showTextDocument({ preview: true, preserveFocus: false })` → run the command → **close the tab
by URI**. By URI and not `closeActiveEditor`, because inserting the mention reveals the chat, so
the active tab at that moment is quite likely the chat itself.

A file in both cases, never text: `addFileToThread` discards anything whose scheme is not
`file`, and the agent reads the path from disk later, so a virtual document is no use. Even a
one-line selector travels as a file.

Every command id above is an implementation detail of somebody else's extension, not a
contract, so availability is checked as `getExtension(id)` **and**
`getCommands(true).includes(command)` — an older version may not register it — and every
refusal falls back to the clipboard with a message saying why. The same facts are published as
`aiBrowser.claudeInstalled` / `aiBrowser.codexInstalled` context keys, so the menu hides
entries that could not work; they are re-published on `vscode.extensions.onDidChange`.

**In a remote window the hand-over is refused before anything is written** (`'remote'`, through
`workspaceIsRemoteFromHost()`), and the report goes to the clipboard with a message saying why.
This extension runs on the local machine there and both assistants on the remote (see
[Special cases](special-cases.md#special-cases-and-non-obvious-decisions)), so a report file is on the wrong
machine either way. The availability check cannot see that — `getExtension` and `getCommands`
answer for every host — and Codex's `chatgpt.addFileToThread` resolves without a word for a URI
that does not arrive as `file:`, so the user read "Sent to Codex" while nothing arrived and the
clipboard fallback never ran (breaks-silently #313). **The Add entries are hidden there too**:
`aiBrowser.<id>Installed` is published from `canHandOver`, which is false in such a window, so the
menu drops them and the repeat button falls back to its Copy twin (#223). The refusal itself goes
to the status bar — it would otherwise be a toast after every pick (#323). **Claude Code's are
hidden with no local folder open as well** (`canHandOver`, re-published on
`onDidChangeWorkspaceFolders`): its reports live in `<folder>/.ai-browser/`, so without one every
pick ended in the clipboard fallback (#458). **A press of the Copy twin standing in for such an
action records nothing** (`LastElementAction.record`'s `repeat`): the memento is global, and
recording `xpath` over `claude:xpath` from a folderless window took the Add button away from every
project window (#468).

`.ai-browser/` gets a `.gitignore` of `*` on first creation — these are drafts for one
conversation. Reports are swept after 5 hours, at most hourly **per directory** from the write
path plus once on activation — one shared timestamp let a Codex report's sweep of the temp
directory skip the next Claude report's sweep of `.ai-browser/`, so alternating left page content
there well past five hours (breaks-silently #220). **The sweep only touches a real directory and only our own file names**
(`element-*.md` and `chat-*.md`, regular files, `lstat`): the directory is inside somebody else's repository,
which can commit it as a symlink, and following one deleted files outside the workspace
(breaks-silently #174).

**Reports and screenshots are written exclusively, into a directory only this user can enter**
([src/core/safeFiles.ts](../../src/core/safeFiles.ts)). Two things were wrong with a plain `writeFile` into
`os.tmpdir()/ai-browser/…`, and both were reproduced:

- **`/tmp` is shared on Linux.** Another local user could create that predictable tree first and
  plant a symlink under an expected name, so the write followed it and overwrote any file the
  victim could write; and under `umask 022` each capture of a logged-in page was `0644`, readable
  by everybody. The private root is now **`~/.ai-browser`** (`privateRoot` in `safeFiles.ts`),
  created `0700` and accepted only as a real directory owned by this user with no group or other
  bits — otherwise a `mkdtemp` directory in the OS temp directory is used rather than a directory
  somebody else may own, **made once per process**: a fresh one per call put every file in a
  directory of its own, so the sweep never found anything to retire. The activation sweep looks
  the directory up with `existingPrivateTempDirectory`, which creates nothing and cannot reject —
  `cleanUpReports` is not awaited, and a throw from it was an unhandled rejection (#93).
- **Inside the root, files are grouped by project** (`projectTempDirectory`):
  `projects/<hash of the folder's full path>/{captures,reports,files}`, and `shared/…` for no
  project — screenshots, videos and voice captures in `captures`, reports in `reports`, pasted
  files in `files`, the Claude `--mcp-config` files in `shared/runtime/chat`, the isolated title,
  branch-name and commit-message requests in `shared/runtime`, and the cleanup panel's ownership
  records in `inventory`. The full table, and what is protected from cleanup, is in
  [docs/temporary-files.md](../../docs/temporary-files.md). The previous root, `ai-browser-<uid>` in
  the OS temp directory, is still read (`legacyPrivateTempDirectory`) so its old files can be
  swept and cleaned; nothing new is written there, and nothing is moved, so links already handed
  out stay valid.
- **Names carry `HHMMSS` and nothing finer**, so two reports on one element in the same second
  shared a path and the second replaced the file an assistant had already been handed.
  `writeExclusive` keeps the readable name and adds `-2`, `-3`, … on a collision; its `wx` open
  also refuses to follow a symlink at the name, and the file is `0600`.

The workspace `.ai-browser/` keeps its location — it is the user's own folder — but gets the
exclusive create for the collision half.

**Page content is always fenced with a fence longer than the longest backtick run inside it**
(`fenced` in `reportFormat.ts`). A page routinely contains backticks — a template literal in an
inline script, Markdown in a CMS preview — and a plain three-backtick fence closes early, after
which the rest of the report is read as Markdown.

### Copy Screenshot

Two dropdown entries — visible area and full page — in a group of their own (`2_shot`), which
is what puts a separator around them. Group names sort alphabetically, so the numeric prefixes
(`0_start`, `1_copy`, `2_annotations`, `2_recording`, `2_shot`, `2_translate`, `3_assistant`, `3_logins`, `4_share` at the
top level, `1_add`, `2_mcp` and `2_recording` inside each assistant's submenu, `1_add`, `2_page` and
`2_recording` inside the AI Browser Chat one) are the running order of the menu — see
[the dropdown](browser-toolbar.md#the-dropdown-on-the-browser-tab) for the whole tree.

Capturing is one CDP call, but two arguments matter:

- **`captureBeyondViewport`** is stated, never left to the default, which has moved between
  Chromium versions. `false` is the visible area.
- For a full page an explicit **`clip`** is passed, sized from `Page.getLayoutMetrics`
  (`cssContentSize`). `captureBeyondViewport: true` on its own is what produces the familiar
  half-captured screenshot — the capture stays bounded by the viewport unless the region is
  spelled out.

The clip is capped at **16384 device pixels** a side: past roughly that Chromium cannot allocate
the texture and returns a wrong image rather than an error, so the capture is truthfully clipped
and the confirmation says so. **Device pixels, not DIP** — the output is the clip times the
device scale factor, since `scale` is 1. The cap was applied in DIP, so on a retina screen every
page taller than 8192 CSS px came back with each row past 16384 repeating the *top of the page*,
`clipped: false`, and "copied" in the status bar; measured in Chrome 153 with GPU compositing.
Width is capped the same way (breaks-silently #215).

**The clipboard is the hard half.** `vscode.env.clipboard` is text only; there is no image
clipboard in the extension API. [src/browser/clipboardImage.ts](../../src/browser/clipboardImage.ts) shells out, and
the PNG is written to a temp file first — every platform tool wants a path, and the file is what
remains when the clipboard cannot be reached:

| Platform | Tool |
|---|---|
| macOS | `osascript -e 'set the clipboard to (read (POSIX file "…") as «class PNGf»)'` |
| Windows | PowerShell `-STA`, `[System.Windows.Forms.Clipboard]::SetImage` |
| Linux | `xclip -t image/png -i <file>`, then `wl-copy` from **stdin** on Wayland |

The macOS `«class PNGf»` coercion is not optional: without it the bytes land as generic data and
nothing pastes them as a picture. Verified on this machine — afterwards `clipboard info` lists
`«class PNGf»`, with TIFF/JPEG/GIF conversions offered for free.

`execFile` with an argument array, never `exec`, so no shell is involved — **and the path is
never spliced into script text either**, because `osascript` and `powershell` are interpreters
of their own. It used to be pasted into a string literal of each, so a temp directory under a
Windows user called `O'Brien` made every copy a PowerShell parse error. AppleScript now receives
it as `argv` through `on run`, PowerShell as `$env:AI_BROWSER_PNG`; escaping is not a fix for
PowerShell, which also treats `‘` `’` as string delimiters. Verified on macOS with a path holding
both `'` and `"`. Breaks-silently #158. In a remote
or web window the attempt is skipped: the extension host's clipboard belongs to another machine.
Screenshots are swept after 24 hours. Where they are written, and why it is not the shared
`/tmp/ai-browser/`, is under [Handing reports to Claude Code and Codex](#handing-reports-to-claude-code-and-codex).

**`browser_screenshot` is *not* the same capture, and returning it as one was a real bug.** The
MCP tool used to hand over this PNG as `{ mimeType, base64 }` inside a **text** block, because
`dispatch` serialised every result that way. Claude Code counts a text result as tokens and
refuses anything past 25 000 (`MAX_MCP_OUTPUT_TOKENS`), so every full page and most retina
viewports failed with `result (2,454,717 characters across 4 lines) exceeds maximum allowed
tokens` — the four lines being our own pretty-printed JSON. And when one did fit, the model read
a string of base64, not a picture. So for the model it is three changes:

- **An `image` content block.** A tool returns `toolContent([...])` from
  [src/mcp/mcpProtocol.ts](../../src/mcp/mcpProtocol.ts) and `dispatch` hands the blocks over as they are;
  everything else still becomes one text block. Images are counted by the client in pixels,
  not by the length of their base64.
- **JPEG at quality 100, sized to what the model takes in unchanged**: about 1568 px on the long
  edge and 1.15 megapixels ([src/browser/screenshotFrames.ts](../../src/browser/screenshotFrames.ts), leaf module,
  under test). Tokens follow pixels (≈ w×h/750), so the quality only decides bytes and the
  5 MB per-image ceiling — measured at 1440×798 on 14 px text, 100 is about 750 KB a frame
  against 480 KB at 90. **100 was chosen knowingly, and the cost is the conversation, not the
  call:** every image stays in the history and the Messages API refuses a request over 32 MB, so
  at about 4.5 MB of base64 per full page, roughly seven full-page captures in one conversation
  stop it sending (about ten at 90). Lower `modelJpegQuality` or `maxFrames` if that bites.
- **Two coordinate conversions, both measured in Chrome, and both silent when wrong.** The clip
  is in **DIP**, not CSS pixels (`Page.Viewport` in the protocol), and DIP is CSS ×
  `cssVisualViewport.zoom` — so at 200% browser zoom a CSS rectangle passed as it is covered half
  the area at half the offset, and a scrolled viewport came back as the wrong part of the page.
  And `clip.scale` **multiplies with the device scale factor**: a 1280×800 clip at scale 1 is
  2560×1600 on a retina screen, and a capture with no `clip` at all comes back at device
  resolution. Output is CSS × scale × (DSF × zoom), so the scale is the wanted factor divided by
  that product.
- **That product is read from `Page.getLayoutMetrics`, never from `window.devicePixelRatio`**
  (`pixelRatios`). The page owns that property: a getter answering 0.001 asked for frames a
  thousand times too large, and one returning a promise that never settles held the capture —
  and its session hold — for good. The deprecated `visualViewport` is in device pixels and
  `cssVisualViewport` in CSS pixels, so their widths give it with no page script involved;
  without the deprecated half the DSF is taken as 1, which on a HiDPI screen makes a frame
  *larger* than planned — not smaller, as this note used to say — so it is a fallback to watch,
  unreached while Chrome reports both halves.
- **A full page is cut into frames from the top**, at most six (about 9 000 tokens), each as
  tall as the pixel budget allows at the page's width — 798 px for a 1440 px page. One image of
  the whole page would arrive as a strip the API scaled down too far to read, and past 8000 px a
  side the API refuses it outright. A trailing text block gives each frame's `y` and height in
  CSS pixels and `clipped: true` when the page goes on past the last frame.
- **It is captured once and cut here, not captured frame by frame**, and the first version did
  the latter. Every `captureBeyondViewport` capture makes the page lay itself out again —
  measured as one `resize` event per frame, seven for six frames — so a page that moves between
  captures came back as frames from different moments: reported as a slideshow whose canvas
  (drawn on `requestAnimationFrame`, which the editor all but stops while its window is in the
  background) still showed the previous slide under the next slide's text. One capture is one
  `resize` and one moment. The capture is PNG because PNG is the only format that can be
  decoded without a dependency — `zlib` is in Node — so [src/browser/pngDecode.ts](../../src/browser/pngDecode.ts)
  decodes it, each band is a slice of its rows (`rowsOf`, no copy), and
  [src/browser/jpegEncode.ts](../../src/browser/jpegEncode.ts) encodes each one. Both are leaf modules under test.
- **The JPEG encoder is written out, and matches Chromium's on purpose.** Handed on as PNG the
  frames were tiny for an interface and enormous for photographs (about 3.2 MB a frame on noise,
  25 MB of base64 for one full page), so they have to be JPEG. A first encoder with 4:4:4 and the
  Annex K example Huffman tables came out 1.4–2.7 times the size of Chromium's own JPEG at the
  same quality; the one that stayed does what libjpeg-turbo does — **4:2:0 chroma** and
  **Huffman tables built for each image** in a second pass (`jpeg_gen_optimal_table`). Measured
  against Chromium's JPEG 100 of the same frame: 494 vs 496 KB on text, 720 vs 733 KB on a
  photograph, 1353 vs 1355 KB on noise. Its pixels were checked by having Chrome decode every
  frame and comparing with the source PNG (PSNR 38–52 dB, 20 on noise, where 4:2:0 costs the
  same as it does in Chrome's own encoder). There is no decoder under `npm test`, so the unit
  tests pin the container — markers, byte stuffing, determinism — and the pixels are an end-to-end
  check: redo it after touching the encoder. Encoding is synchronous, tens of milliseconds a
  frame, so the controller yields between frames.
- **The page is scrolled to the top for the capture and back afterwards** (`_atTopOfPage`), for
  this tool and for the toolbar's Copy Screenshot (Full Page) alike. `captureBeyondViewport`
  renders the document from where it is scrolled to: measured on a page scrolled to 2500 px, a
  `position: sticky` header came back 2500 px down the image and a `position: fixed` badge at the
  bottom of that view — over the footer, in the case that was reported. From the top both sit
  where the page puts them when it opens. Each part of how it does that was a review finding:
  - **Serialised per tab** (`_scrollGates`). Two overlapping captures — an assistant's and a
    toolbar press — each read the scroll, and whichever restored first moved the page under the
    other's capture, or the second took the top for "where the user was" and left them there.
    Sessions and holds order nothing here. The wait for a previous capture is bounded
    (`scrollGateWaitMs`), so a page that stopped answering cannot queue every later capture.
    **A visible-area capture takes the gate too** (`_onScrollGate`): run during a full-page one
    it read the metrics with the page at the top, and returned the top of the page as "what the
    user sees" (breaks-silently #214).
  - **The scroll is read in the coordinates `scrollTo` takes** (`scrollPosition`).
    `cssLayoutViewport.pageX` counts from the document's left edge, while `scrollTo` counts from
    the scroll origin — the *right* edge on a right-to-left page, negative going left. So an RTL
    page wider than the window read as scrolled when it was at its start, every full-page capture
    carried a false "could not be scrolled to the top" note, and a user at `scrollX -1000` was put
    back at 0. `cssVisualViewport.pageX` minus its pinch-zoom `offsetX` is in scroll-origin
    coordinates; measured in Chrome 153 for both directions (breaks-silently #214).
  - **The scroll is checked, not assumed.** It goes through `evaluate`, which reads
    `exceptionDetails` (breaks-silently #48), and is bounded, since `send` has no timeout. A
    replaced `window.scrollTo` falls back to `Element.prototype.scrollTo` on the document
    scroller; whether the page is at the top is then read from the layout metrics, and if it is
    not the capture goes ahead with a `note` saying sticky elements may be misplaced.
  - **`behavior: 'instant'`**, or a page with `scroll-behavior: smooth` animates and the
    capture lands mid-scroll.
  - **Put back as soon as the PNG is in hand**, before decoding and encoding, which take longer
    than the capture: measured, the restore lands about 140 ms before the tool answers.
  - **Put back only on the same document** — the main frame's `loaderId`, read before and
    after. A navigation that raced the capture should open at its own top. **Known and not
    handled:** a page that loads content *above* when scrolled to the top (a chat history) is
    restored to the same offset, which is then a different place.
  - A page already at the top is not touched, and the metrics read to find that out are the ones
    the capture uses.
  Verified against the compiled controller driving a real Chrome over CDP, with a stubbed
  `vscode`: concurrent agent and toolbar captures both had the header at the top and the page
  ended at 2500; a page whose `window.scrollTo` throws was captured from the top too.
- **The visible area's clip starts where the document says, not where `scrollTo` would**
  (`visibleOrigin`). The clip is in document coordinates; `cssVisualViewport.pageX` is in
  scroll-origin coordinates, which is right for `scrollTo` and wrong here. On a right-to-left page
  wider than the window, opened at its start, visual `pageX` reads 0 and layout `pageX` 2720
  (Chrome 153, 4000 px page), and a clip at 0 came back white — handed to the model as the visible
  area. Layout `pageX` plus the pinch-zoom `offsetX` is the document position in both directions,
  and equals visual `pageX` left to right; checked with striped pages in both. Breaks-silently
  #310.
- **The bands are laid onto the image Chromium returned, not onto the plan** (`fitBands`).
  Under a fractional zoom or device ratio its output can round a pixel the other way, which made
  a band drift, report a width the JPEG did not have, or ask for rows past the end. **A band
  that rounds to no rows is folded into the one before**: a 1920 × 898 page scales into frames of
  897 CSS px and the 898th rounds to nothing, which failed the whole screenshot.
- **Decoding yields.** `inflate` runs on the threadpool and unfiltering hands the extension host
  back every 4 MB, so a capture tens of megabytes deep does not stall every other tool call and
  extension in that host. Encoding yields between frames.
- **No page size, no full page**: where the metrics carry no `cssContentSize` the tool returns
  the visible area with a `note`, rather than failing; the toolbar capture keeps its old
  `contentSize` fallback.
- **The single capture is not bound by the 16 384 px texture ceiling** the toolbar capture
  below is clipped at: a 9 408 px tall capture at DSF 3 — 28 000 device pixels — came back with
  the right content in every band, checked by colour bands that encode the offset. The output is
  at most six frames tall, and its scale is already the model's, not the device's.
- **The page is measured again after the capture**, because scrolling to the top can make a
  lazily built page load more. A change is reported as a `note`, and `clipped` is judged against
  the larger height.

Measured end to end on a 1440 × 14 060 page at DSF 2: the old full-page PNG was 10 million
base64 characters; now one capture of ~290 ms and six frames encoded in ~200 ms, text at about
500 KB a frame. The toolbar's Copy Screenshot keeps the full-resolution PNG in one piece —
`capture` for the user, `captureFrames` for the model, which goes through `_withSession` like
every other tool. The toolbar capture's clip had the zoom bug too (#202) and now multiplies by
`cssVisualViewport.zoom` as well.

**Not decided here: what the page shows in the background.** A canvas animated on
`requestAnimationFrame` paints next to nothing while the editor window is behind another one, so
the capture shows whatever it painted last; text driven by timers moves on regardless. One
capture keeps the frames consistent with *each other*, not with a page that is not drawing.
Bringing the tab to the front (`Page.bringToFront`) would take focus from the user, so it is not
done.

**Not part of the repeat button.** The seventeen `navigation@2` candidates are element actions and Add Annotation Marker; a
screenshot picks nothing, so folding it in would mean a button with no crosshair and a hole in
the icon grid `check-manifest` enforces.
