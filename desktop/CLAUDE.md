# HoverDeck desktop

A standalone Electron application, built the way VS Code builds its browser: browser tabs
are `WebContentsView`s laid over the window and driven over CDP through
`webContents.debugger`. The plan and its status are in [PLAN.md](PLAN.md). Everything in the
root [CLAUDE.md](../CLAUDE.md) about the VS Code extension applies to this folder only where
it says so; the conventions (English, record every quirk below) apply in full.

It is a separate project: its own `package.json` and `node_modules`, never part of the
extension's VSIX (`desktop/**` is in the root `.vscodeignore`), and the root `npm test`,
`typecheck` and `compile` do not look at it.

## Commands

```
npm run dev        electron-vite dev: Vite dev server for the renderer, the app on top
npm run build      production build into out/ (main, preload, renderer)
npm run typecheck  tsconfig.node.json (main, preload) and tsconfig.web.json (renderer)
npm run smoke      start the built app, print renderer logs and tab titles, save a screenshot
npm run bundle:dev build, then dist/HoverDeck Dev.app (macOS): a bundle that can be the default browser
npm run check:browser   scripted checks of browser tabs against a loopback test server
npm run check:extras    permissions, other-application links, find, zoom, downloads, hangs, crashes
npm run check:devtools  DevTools docked in a tab: opening, geometry, the splitter, docking right, closing
npm run check:overlays  menus and notifications over pages: what is covered, keyboard, split groups
npm run check:terminal  a real shell in a tab: typing, size, a flood, paste cleaning, copy, links, exit, close
npm run check:workspace a folder reopened at start, the Explorer and its watch, Go to File, the palette, restore after a restart, confinement
npm run check:editor    Monaco: colours, save, changes on disk, conflicts, compare, encodings, unsaved on close
npm run check:viewers   the file protocol, images, PDF, audio and video, CSV and XLSX, Markdown, JSON, restore
npm run check:sidebar   spaces and the tab sidebar: the store in main, the card, bookmarks, favorites, folders, drag, the mini window, a restart
npm run check:chat      the HoverDeck chat beside the content: its frame, texts and diffs it opens, its QuickPicks, Git, the title bar's buttons, the browser tools over MCP, two projects open and their workbenches kept, the toggle and ⌥⌘B, the chat on the left, a restart
npm run check:fullscreen the window's full screen (the workbench kept, Esc left to the page) and a page's own (the whole window, the hint, the keyboard kept, Esc, a refusing page, a mini window, a closed tab)
npm run check           build, then all eleven
npm test                the pure modules (`src/**/*.test.ts`) under node --test, no Electron
```

The checks run the app with a profile of its own (`HOVERDECK_USER_DATA`, a temporary
folder), so they neither meet a running copy's single-instance lock nor touch the real
profile, and with the main process's inspector open (`mainEval` in `scripts/cdp.mjs`):
menu commands cannot be pressed over CDP, so a check sends the same `app:command` the menu
sends. Downloads go to a temporary folder (`app.setPath('downloads')`).

Both run against `out/`, so `npm run build` first. They print one line per check; a
screenshot of the application renderer **does not show the pages**: each page is a native
view over the window, outside the renderer's own picture. Capture the page's target instead.

`npm run smoke -- path/to/shot.png --wait=3000` after `npm run build`.

## Layout

| Path | Runs in | Holds |
|---|---|---|
| `src/main/` | main process (Node) | windows, the `hoverdeck:` protocol, security rules, browser tabs (`browserTabs.ts`), what an address means (`address.ts`), questions to the user (`prompts.ts`), permissions, downloads, the page context menu, the application menu |
| `src/preload/` | the application renderer, sandboxed | the `window.hoverdeck` bridge |
| `src/renderer/` | the application renderer | the workbench: dockview and the panels |
| `src/shared/` | types only | what main, preload and renderer agree on |

## Security rules

- Every window and view: `contextIsolation`, `sandbox`, no `nodeIntegration`. Set once for all
  WebContents in `hardenWebContents` (`src/main/security.ts`): no `<webview>`, no window opened
  by a page of the application, the application window never navigates off the application.
- **A page in a browser tab never gets a preload with the application's IPC.** Browser tabs
  (step 2) get their own session partition and their own navigation rules.
- The application renderer asks for no permissions; the default session denies all.
- IPC handlers must check `event.senderFrame` is the application's own frame.

## Special cases and non-obvious decisions

- **`ELECTRON_RUN_AS_NODE=1` in the environment makes Electron plain Node.** A shell started
  from an Electron app's extension host — Claude Code or Codex run from VS Code, this
  extension's chat — inherits it, and the main script then fails at
  `protocol.registerSchemesAsPrivileged` with `protocol` undefined (`require('electron')`
  answers the binary's path). `scripts/smoke.mjs` deletes it; run `npm run dev` there as
  `env -u ELECTRON_RUN_AS_NODE npm run dev`. The chat's own terminal tabs scrub it already.
- **The packaged renderer is served from `hoverdeck://app/`, not `file://`.** Like VS Code's
  `vscode-file:`: the protocol handler sets the CSP and `nosniff` headers itself (a `file:`
  load gets no headers), and refuses any path outside `out/renderer`. The scheme is registered
  privileged (standard, secure, fetch) before `ready`, or module scripts and relative URLs do
  not resolve.
- **Two CSPs, one style rule.** Both builds allow inline styles (`style-src 'self'
  'unsafe-inline'`), as VS Code's own workbench does: xterm writes `<style>` elements and
  `style` attributes, and Vite injects styles in development. Scripts stay `'self'` only, and
  nothing in this renderer parses markup it did not write. The extension's chat needed a
  nonce shim for xterm (`terminalCsp.ts`) because a webview's CSP is not its own to loosen;
  this one is. Development adds `connect-src ws://<host>` for Vite's socket, through
  `webRequest.onHeadersReceived`. Both come from `rendererCsp`.
- **dockview-core 8 ships no CSS file.** Its stylesheet exists only inside the UMD bundle
  (`dist/dockview-core.js`), injected as an inline `<style>` at load; the ESM build has none.
  `scripts/vendor-dockview-css.mjs` (run by `predev` / `prebuild`) takes it out of that bundle
  into `src/renderer/src/vendor/dockview.css`, which is gitignored. It fails loudly if the
  bundle's shape changes, rather than shipping an unstyled workbench.
- **The preload is CommonJS (`index.cjs`) with nothing external**: a sandboxed preload can
  require `electron` and nothing else, so `externalizeDeps` is off for it.
- **Electron 45 downloads its binary on first use**, not in an install script: the first
  `require('electron')` or `electron-vite dev` fetches it into `node_modules/electron/dist`.
  `allowScripts` therefore needs no entry for it (`fsevents` is denied; it is optional).
- **`new URL('hoverdeck://app/x').origin` is `"null"` in the main process.** Node's URL does
  not know the scheme was registered as standard in Chromium, so an origin comparison failed
  every IPC call with "Not allowed." `isAppUrl` compares protocol and host instead.
- **The application window is locked to the application by name (`lockToApp`), never by
  `getType()`.** A page's `window.open` makes a WebContents of type `'window'` too, and a
  global rule keyed on the type cancelled every popup's navigation: it stayed on
  `about:blank` for good.
- **A popup keeps `window.opener`.** `setWindowOpenHandler` answers `allow` with
  `createWindow`, which puts the page's own new WebContents (`options.webContents`, not in
  the typings) into a `WebContentsView` and hands it to the renderer as a tab. Denying and
  opening the URL in a fresh tab would break every OAuth popup that posts back to its opener.
- **Menu accelerators carry Cmd+T / Cmd+W / Cmd+L / Cmd+R.** Keys typed while a page has the
  focus go to that page's WebContents, never to the application renderer; the application
  menu sees them first. The renderer decides which panel a command acts on. `editMenu` is
  what makes Cmd+C / Cmd+V work in the address bar on macOS.
- **The renderer owns the layout, main owns the pages.** Each browser panel measures its
  `.browser-stage` once per frame after a ResizeObserver, visibility or dockview layout
  change, and sends the rectangle only when it moved; `null` hides the view (a tab behind
  another in its group, an error drawn in HTML, a panel not in the DOM). Moving a panel to
  another group does not dispose it (dockview passes `skipDispose`), so `dispose` is a close.
- **While a tab or group is dragged, every view is frozen**: main captures each visible page,
  hides the views, and the panels show the pictures. Drag events over a native view go to the
  page, so dockview's drop targets would never see them. `dragend` / `drop` thaw.
- **The user agent drops `Electron/…` and the application's token, except on Google's
  sign-in pages, where it must keep them.** Some sites refuse "Electron". Google does the
  opposite: it refuses a browser that *claims* Chrome while its engine is plainly not Google
  Chrome (client hints list only `Chromium`, `window.chrome` is empty). Measured on live
  Google (2026-11-24):
  - the cleaned agent went to `/v3/signin/rejected` ("This browser or app may not be secure"),
    4 out of 4;
  - Electron's own agent went on to Google's `WebLiteSignIn` flow, 5 out of 5. That includes a
    real account reaching its passkey step.

  A spoofed Google Chrome agent with Chrome's client hints is refused too, and a Firefox agent
  only sometimes passes (Orca, stablyai/orca#36519). **Do not "fix" this by spoofing harder.**
  `isSignInPage` (`accounts.google.com`, `accounts.youtube.com`) gets the honest agent in two
  places, so the two always agree:
  - the request headers, through `onBeforeSendHeaders` on the tab session — this covers the
    first navigation and the page's own fetches;
  - the tab's `navigator.userAgent`, set at `did-start-navigation`.

  A Google sign-in frame inside another site's page gets the header only. Re-measure with
  `node scripts/probe-google-signin.mjs`. It uses live Google and an invented address unless
  `EMAIL` is set, never types a password, and is not part of `npm run check`.
  **`session.setUserAgent` does not reach a WebContents already created**: an existing tab
  keeps its agent until `webContents.setUserAgent`.
- **dockview activates a tab on `pointerdown`, not `click`.** A scripted `.click()` on a tab
  does nothing; the checks send real mouse events (`Input.dispatchMouseEvent`).
- **A single word in the address bar is a search** (`address.ts`): `normalizeAddress` from the
  extension (`src/core/webUrl.ts`, imported across projects, a leaf with no imports) answers
  `https://hello` for `hello`, right for a programmatic caller and wrong for someone typing.
- **Everything a tab asks is a bar inside its panel** (`prompts.ts`, `.browser-prompts`),
  between the address bar and the page: permissions, a link for another application, a page
  that stopped answering. Nothing HTML can be drawn over a page's view (step 4 is about
  that), and a bar beside the page needs nothing over it. Questions are kept by the renderer
  outside the panel, so one that arrives before its panel exists is not lost; a tab with an
  open question is marked on its tab. A prompt's text is written by main and drawn as text.
- **Questions go when another page commits (`did-navigate`), not when a navigation
  starts.** A link to a file starts as a navigation and turns into a download, leaving the
  page and its question where they were; dropping at `did-start-navigation` took the
  question away and refused the permission under it. Checked by `check:extras`.
- **Permissions** (`permissions.ts`): decided per requesting origin and top-level origin,
  media per kind (allowing the camera does not allow the microphone), remembered until the
  application quits. Granted without asking: fullscreen, writing to the clipboard, pointer
  lock, keeping the screen on. Refused without asking: anything with no words in `askable`
  (USB, serial, HID need a device chooser this application has not got), and any request
  from an opaque origin.
- **Geolocation never asks on macOS in development.** Chromium asks the system first, and
  an application without `NSLocationWhenInUseUsageDescription` in its Info.plist (the stock
  Electron.app) never hears back: the page's request stays pending and our handler is never
  called. The packaged app (step 9) needs that key, and the camera and microphone ones.
- **A link for another application asks first** (`isExternal`): `mailto:`, `slack:`,
  `zoommtg:` are offered in a bar with the full address; `file:`, script schemes and the
  browser's own never are. A page cannot open another application by itself.
- **Downloads** go straight into the Downloads folder under a name that overwrites nothing
  (`report (1).txt`), like Chrome. "Open" on a file that would run (`.app`, `.command`,
  `.sh`, `.pkg`, `.exe`, …) shows it in its folder instead, so a click on a download a page
  pushed is never the click that runs it.
- **"Reload" on a hung page ends its renderer first and reloads once it has gone**
  (`restarting`). A page stuck in a script cannot reload itself, and a `reload()` sent right
  after `forcefullyCrashRenderer()` lands on the dying renderer and is lost.
- **Chromium's hang detector did not fire in the checks.** A page in an endless loop, the
  window in front, mouse and key events sent with `sendInputEvent` for 40 s: no
  `unresponsive`. The check emits the event from main and tests the application's half;
  Chromium's half is untested.
- **Zoom is the page's, never the workbench's**: the menu sends commands instead of using the
  zoom roles, which would zoom the application renderer. Chromium zooms per host, so every tab
  on that host follows. A window behind others repaints late, so a page's `innerWidth` lags
  the zoom it already has; the check reads `getZoomFactor()` from main.
- **The page context menu is native** (`contextMenu.ts`): a native menu is drawn above every
  view, an HTML one could not reach over the page. "Open Link in New Tab" opens through the
  renderer (`onOpenUrl`), so the address goes through `resolveInput` like typed input.
- **A page's DevTools are docked in its panel**, below or to the right of the page, as a
  second `WebContentsView` per tab: `setDevToolsWebContents(view.webContents)` and then
  `openDevTools({ mode: 'detach', activate: false })`. Three things about that are not
  obvious:
  - **Each opening needs a fresh WebContents that has never navigated.**
    `setDevToolsWebContents` refuses one that has, so closing drops the view
    (`dropDevtools`) and opening makes a new one.
  - **`isDevToolsOpened()` answers `false`** for DevTools shown in a WebContents of our own.
    Ask whether `devToolsWebContents` exists and shows a `devtools://` page.
  - **The DevTools frontend's own close button** fires `devtools-closed` on the page; that
    drops the view too, so the panel never keeps an empty pane.
  The renderer lays both out: `layout(id, pageRect, devtoolsRect)`, the DevTools shown only
  beside a page that is shown. Where they dock and how much room they take is one setting
  for every tab (`localStorage` `hoverdeck.devtools.dock`, share 15–85 %). The splitter
  freezes the views while it is dragged, for the same reason a tab drag does: the pointer
  would go to whichever page it crosses. Context menu → Inspect Element opens them docked
  first, then `inspectElement(x, y)`; Cmd+Alt+I toggles them for the panel in front.
- **HTML over a page hides that page behind a picture of it** (`overlays.ts`), VS Code's
  answer, and only the pages it actually covers: a menu over the left group leaves the page
  in the right one running. Menus (`menu.ts`) and notifications (`toasts.ts`) register their
  element with `trackOverlay`; once a frame after any overlay or layout change the renderer
  works out which tabs' areas (page and DevTools) intersect an overlay and sends the whole set
  to main (`obscure(ids)`), one request at a time. Main captures the newly covered tabs
  *before* hiding them and answers the pictures; the renderer keeps them until the tab is
  uncovered. A transparent overlay view was the other candidate and was not taken: a view
  takes every pointer event in its rectangle, transparent or not, so it would need one view
  per overlay, sized to it, with the menu living in another renderer.
- **A covered page is not running for the user**, so a notification must not cover one for a
  confirmation: "Address copied" is a line under the address bar (`say`), a notification is
  for a refusal or a failure (#10 of the root CLAUDE.md, the same rule). After 1.2 s a covered
  page says it is paused, at the top (notifications sit bottom right); a click on its picture
  closes what covers it and gives the page back. That click is not the page's.
- **`capturePage()` fails while the window is behind another one** (`UnknownVizError`, or an
  empty image) and succeeds a moment later, even for a hidden view. `shoot` tries three times,
  80 ms apart. Without it a check run with the terminal in front left a covered page blank.
- **`document.visibilityState` is no evidence of what a tab shows**: on macOS it follows the
  window's own occlusion, so behind another application every page reads `hidden`, the one
  shown included. The checks ask main which views are visible (`getVisible()`).
- **An anchored menu at the end of a toolbar opens towards the start** (`align: 'end'`), as
  Chrome's does: the "…" of a left group's tab sits at the group's right edge, and a menu
  opened rightwards from it covered the right group's page too.
- **Enter on a button over CDP needs its character** (`text: '\r'` in `Input.dispatchKeyEvent`):
  a button is pressed by the keypress, and a `rawKeyDown` alone does nothing.
- **Terminal tabs run the extension's own PTY layer** (`src/terminal/terminalHost.ts`,
  imported across projects like `webUrl.ts`): output batched and counted in UTF-16 units,
  the shell paused above 1 MB not yet drawn, the environment scrubbed, the shell chosen as
  the editor chooses it (`$SHELL -l` on macOS). The renderer acknowledges what xterm has
  drawn (`write`'s callback), in batches. Key, paste and link rules are the extension's
  webview leaves (`preview-src/terminalKeys.ts`, `terminalPaste.ts`, `terminalLinks.ts`),
  which is why `server.fs.allow` in `electron.vite.config.ts` names `../preview-src`: the dev
  server serves nothing outside its allow list, and the packaged build does not care.
- **`TerminalHost` is given the loader explicitly** (`defaultLoader`). With no loader it
  first checks for node-pty staged into the extension's `out/terminal/vendor`, finds none and
  refuses; the loader itself falls back to `require('node-pty')`, which resolves from
  `desktop/node_modules`. No host-side screen model (`false`): nothing reads a screen yet.
- **node-pty's macOS `spawn-helper` comes out of the npm tarball without its execute bit**,
  and every spawn then fails with `posix_spawnp failed`. `scripts/prepare-node-pty.mjs`
  (`predev`, `prebuild`) sets it. node-pty is N-API, so the same prebuild loads in Electron
  45 with no rebuild; `allowScripts` lets its install script build one where none ships.
- **Copy and paste in a terminal go through main** (`window.hoverdeck.clipboard`): the
  application renderer's session grants no clipboard access. The key handler does them and
  stops the event, so the Edit menu's own copy or paste does not run as well; a paste that
  arrives as a paste event (the Edit menu with the mouse) is caught on the way in. Every paste
  is cleaned of control characters (`sanitizePaste`): an `ESC[201~` in the clipboard would end
  the shell's bracketed paste and run the rest as typed commands.
- **A terminal's PTY is told the size xterm settled on, even if it changed while the shell
  started** (`terminalPanel.ts`: `size` is what the PTY has, recorded at `create` and at each
  resize sent, and `start` fits again once the shell runs). A resize that came while `create` was
  on its way used to be recorded as sent and skipped, so the PTY kept a wider size than xterm, and
  zsh's end-of-line mark (`%`, `PROMPT_SP`) with its padding wrapped onto a line of its own at
  every prompt. `check:terminal` changes the width while a shell starts and compares `stty size`.
- **A link in a terminal opens with ⌘-click (Ctrl-click) in a browser tab of this
  application**, http and https only (`linkableUrl`), never in another program.
- **A shell that ends leaves its tab** with the exit code; Enter starts a new one. Closing the
  tab hangs up the shell's process group, so its background jobs go with it (checked with a
  `sleep` the check then looks for). A renderer that reloads or crashes takes every shell of
  its window with it (`closeAll`): their tabs are gone.
- **A terminal takes the focus on the frame after it is activated**, not in dockview's
  `onDidActiveChange`: dockview activates on `pointerdown`, before the panel is shown and
  before the mouse's own default focus change. `check:terminal`'s "the end of the shell is
  said" failed now and then on typing after a switch back to the terminal tab; with the
  focus moved it passed 10 runs out of 10, though one series of six failures came in between
  with the same build, so treat a failure there as a reason to rerun before a reason to dig.
- **xterm.css paints `.xterm-viewport` black** whatever the theme; the panel paints it with
  `--terminal-background`. The extension met the same.
- **The open folder belongs to the window and lives in main** (`workspace.ts`). The renderer
  names files by paths relative to it and never sees another: every `list`, `readText`,
  `reveal` and `absolute` resolves the path, takes its **real** path and refuses anything not
  inside the folder's real path — `..` and a symlink that leads out alike (checked). The
  renderer may reopen only a folder that is already in the recent list
  (`userData/workspaces.json`, ten at most); any other folder is chosen in the system dialog,
  in main. The last folder opened reopens at start.
- **One recursive `fs.watch` per folder** sends `fs:changed` with the folders whose listing
  changed, gathered for 150 ms; `.git` is ignored (a `git status` writes its index). The
  Explorer reloads only the folders it has open; an open file reads itself again when its own
  folder is named. macOS and Windows watch recursively natively; Linux needs Node 20+, which
  Electron 45 has.
- **Go to File reads the extension's `listWorkdir`** (`src/chat/workdir.ts`), the same walk
  the chat uses: `.gitignore` honoured, links not followed, bounded in count, depth and time.
  Its answer is cached 30 s and dropped by any change under the folder.
- **The layout is saved per folder**, in `localStorage` `hoverdeck.layout:<folder>`
  (`api.toJSON()`, 400 ms after a change and on `beforeunload`), and restored with
  `api.fromJSON` when that folder opens; a layout that does not load falls back to the
  welcome tab. Panel params are stored, not live state: a browser tab comes back at its
  address, a terminal as a new shell in its folder, a file at its path. Quit through
  `app.quit()` in the checks, never by killing the process, or `beforeunload` never runs.
- **The sidebar is not a dockview group**: a fixed `<aside>` beside the workbench with a sash,
  width and visibility in `localStorage` `hoverdeck.sidebar`. Dockview's groups are for tabs;
  an Explorer as a group could be closed, dragged into a split or dropped onto. The sash
  freezes the views while dragged, as a tab drag does, and a `ResizeObserver` on the
  workbench relayouts the pages after it.
- **Go to File creates files** (`createFile` in `workspace.ts`, `WorkspaceApi.createFile`): Enter
  with nothing typed makes `Untitled` (then `Untitled-2`, …) in the folder's root, with no
  extension, as asked; a name no file has is offered as "New File: <name>", its folders made on the
  way (`docs/today.md`), and opened. The item comes first when nothing matches, or when what is
  typed looks like a file (a dot or a `/`) and no file in the folder has that name; otherwise last,
  so Enter on `app` still opens `app.ts` and on `b.md` opens `docs/b.md` (`check:workspace` caught
  the first version putting "New File: b.md" above it). A name that exists anywhere as typed is
  not offered. Main checks every segment (no `.`, `..`, control or reserved characters), makes
  folders only below the deepest one `inside()` accepts, writes with `wx`, and checks the result
  with `inside()` again; "No matching files." stays shown beside the item.
- **⌘T and New Tab open the New Tab box** (`launcher.ts`), not a tab: a large address field in the
  middle of the window, an overlay like the palette, with suggestions ranked by the leaf
  `shared/launcherSuggest.ts` (`npm test`) — open tabs ("Switch to Tab"), bookmarks and favorites
  of the space, and history — and the address completed inline, Chrome's way: only while typing
  forward at the end, the host first (`git` → `github.com`), the whole address once a `/` is typed,
  the rest selected; Tab takes it. The first row is what was typed (Open, or Search for "…"). With
  nothing typed the history visited last is listed and nothing is chosen, so Enter gives an empty
  tab as ⌘T always did; Escape or a click outside opens nothing. The tab is made in the group that
  was in front when the box opened. Programmatic opens (links, the chat, the sidebar's own inputs)
  call `openBrowserTab` directly. **History** is `history.ts`: `localStorage` `hoverdeck.history`,
  http and https only, the newest 1000, a visit counted when a tab arrives at an address it was not
  on (`BrowserPanel.applyState`); "Browser: Clear Browsing History" in the palette. The checks that
  typed into a new tab's address bar accept the box's field (`launcher-input`) as well; a value set
  by a script is read as typed on the next key.
- **The palette is an overlay** (`trackOverlay`), so the pages it covers are pictures while it
  is open, and a click on one closes it. A leading `>` asks for commands, recent ones first.
- **Editor tabs are Monaco with shiki's TextMate grammars for colour** (`src/renderer/src/editor/`).
  Monaco is a separate chunk, loaded the first time a file opens (`loadMonaco`); the
  workbench's own bundle stays the size it was. Monaco keeps its JSON, CSS, HTML and
  TypeScript workers; TypeScript's semantic checks are off, since without a project every
  import would be an error. The grammar of a language is loaded before its model is made,
  so the first paint is already in its colours.
- **The tokens provider is our own, modelled on `@shikijs/monaco`** (MIT, not a
  dependency): that adapter registers the languages loaded when it is called and wraps
  `monaco.editor.setTheme`, while grammars here load one at a time and the theme follows the
  system. A token is named after its colour and font style (`hd-ce9178-1`), and each theme
  carries one rule per colour of its colour map and per style; **switching theme
  re-registers every provider**, since the colour map is per theme. State equality uses the
  grammar's own `StateStack.equals`, so Monaco stops re-tokenizing below an edit once the
  grammar agrees again.
- **Bracket pair colouring and matching are Monaco's own** (the same incremental algorithm as
  VS Code's), and they need two things from us, each missed once:
  - **the token type in the token's name.** Monaco tells strings, comments and regexes from
    the name alone (`\b(comment|string|regex|regexp)\b`, `toStandardTokenType`) and leaves
    their brackets out of the pairs. Named after the first theme rule of its colour, a string
    could carry a rule name without `string`, and `foo(bar("(("))` paired the string's
    brackets with the call's. The provider appends the grammar's own type
    (`EncodedTokenMetadata.getTokenType`) as `.comment` / `.string` / `.regex`; no rule has
    such a child under `hd-…`, so the colour is unchanged.
  - **a language configuration.** Monaco's own languages bring one; the languages added
    with a grammar only (`extraLanguages`) had none, so a `.toml` or `.vue` file had no
    brackets at all. `languageConfiguration` gives them brackets, auto-closing and comments;
    a diff gets no brackets, since its lines are other files' code.

  `check:editor` reads the `bracket-highlighting-N` classes for both.
- **shiki runs its JavaScript regex engine, not Oniguruma**: WebAssembly would need
  `'wasm-unsafe-eval'` in the CSP. `forgiving` skips a pattern it cannot translate.
- **TypeScript and JavaScript are highlighted with the TSX and JSX grammars.** Monaco runs
  `.tsx` as `typescript` (its language service needs that) and a tokens provider cannot tell
  two files apart; a `<T>value` cast in a `.ts` file reads as a tag, which was judged the
  smaller cost.
- **Monaco is handed its workers** (`MonacoEnvironment.getWorker`, Vite `?worker`), and the
  CSP has `worker-src 'self'`. Without `getWorker`, Monaco 0.58 builds a `blob:` bootstrap
  for its editor worker, which would need `blob:` there. Its own `new Worker(new URL(…))`
  references still get bundled, as 250-byte stubs.
- **Monaco brings its own codicon font under the same family name** and loads it after
  ours, so `@vscode/codicons` is kept at the latest release, whose code points match. And
  its `.codicon[class*='codicon-']` rule ties with ours on specificity and wins by coming
  later: a rule of ours that must hold (the tab's dirty dot) adds `.codicon` to outrank it.
- **One model per file, shared by every editor and comparison** (`documents.ts`), held by
  a count and disposed with the last holder. A document remembers the `mtime` it read or
  wrote; a save sends it, and main refuses with `conflict` when the file on disk has
  another one. The question that follows is native: Overwrite, Compare, Cancel.
- **A clean document follows the file on disk; one with edits of its own keeps them** and
  says so in its bar (Compare, Use the Disk Version, Keep Mine). Taking the disk version is
  one edit (`pushEditOperations`), so it can be undone.
- **Changes on disk are checked on the event, again 600 ms later, and when the window comes
  to the front.** macOS coalesces quick writes to one file into one event, and a check run on
  that event can still read our own save; measured: the second write was missed about one
  run in three without the later look.
- **A file is written in place, not renamed over**, as VS Code does by default: it keeps its
  inode, mode, owner and extended attributes, and a link keeps pointing where it did. A file
  that is gone is written anew only if its folder is inside the open one; a dangling link is
  refused.
- **Encodings** (`src/main/documents.ts`): the byte order mark decides; otherwise UTF-8 when
  the bytes are valid UTF-8, else a guess of Windows-1252, or ISO-8859-1 where 1252 would
  lose a byte (0x81, 0x8D, 0x8F and 0x90 are undefined in it). Either way a guessed file
  saves back byte for byte. `lossy` says a save would change bytes nobody edited (an
  encoding that cannot hold them, a mark dropped), and saving asks first. Encoding is done
  with iconv-lite in main; the renderer only ever sees text. Line endings are Monaco's: the
  model keeps the file's, `pushEOL` changes them.
- **A NUL in the first 8 KB is a binary file**; past 50 MB a file does not open in the editor;
  past 5 MB it opens as plain text (no grammar, no minimap). A binary file with a viewer opens
  there; any other shows a message with Reveal in its editor tab, and the Explorer's menu has
  Open with Default Application.
- **Unsaved changes are asked about wherever they could be lost**: a tab's ×, middle click,
  ⌘W and the tab menu go through `requestClose` (asking only when the tab is the last holder
  of that document); a folder change through `leaveFolder`; the window's close in main
  (`guardUnsaved`), which knows the dirty count the renderer reports. Save All there sends
  the renderer `saveAll` and waits for the count to reach 0; a quit it held up goes on.
  **Open Recent in the menu goes through the renderer** (`onOpenRequest`) for this reason.
- **Native questions have a seam for the checks**: with `globalThis.__hoverdeckAnswers` set
  in main (through the inspector), `Workspace.ask` answers from it and records what it was
  asked. A native dialog cannot be pressed over CDP, and one left up holds the process: the
  harness's `close()` follows its SIGTERM with SIGKILL after 2 s for that reason.
- **The checks set `HOVERDECK_CHECK=1`**, which turns off Chromium's backgrounding of an
  occluded window. A check window sits behind the developer's own, and Chromium then stops
  drawing it: Monaco's model had the new text while its DOM still showed the old, and a
  check reading the DOM failed only when the window was covered.
- **The main process inspector can answer an empty list while it starts.** The harness's
  `mainEval` used to retry with no pause on such an answer, gave up within milliseconds and
  failed with `Cannot read properties of undefined (reading 'webSocketDebuggerUrl')`; it now
  waits 100 ms every round, up to 15 s, and names the port when it gives up.
- **Keys reach the application renderer before the menu**: Monaco's own Cmd+Z, Cmd+F,
  Cmd+L, Cmd+[ and Cmd+K chords work, and the menu's accelerators fire only for keys nobody
  in the page took. The menu's Find, Zoom In/Out and Actual Size act on the editor in front
  (Monaco's find and font zoom). Text inserted over CDP arrives a word at a time, each word
  its own undo step.
- **Monaco's context menu is an overlay** (`trackMonacoOverlays`): a fixed `.context-view`
  that can reach over a page in the next group. Not covered by a check yet.
- **Editor view state** (cursor, scroll, folds) is kept per folder and file in
  `localStorage` `hoverdeck.editor.viewState`, the newest 200.
- **The PDF viewer is enabled** (`plugins: true`): Chromium's PDF viewer is the only plugin.
- **Viewers read files through `hoverdeck-file://<token>/<path>`** (`fileProtocol.ts`), never
  `file:`. The token is random, minted when a folder opens and retired when it closes, so an
  address from another folder or an earlier run answers 404; every path goes through
  `Workspace.inside()`, the same real-path confinement as the rest of main. The scheme is
  registered privileged (standard, secure, fetch, **stream**, CORS) before `ready`: without
  `stream` a `<video>` cannot seek, and Range requests are answered (206, 416 past the end).
  **It is handled on the default session only**, so a browser tab (`persist:browser`) cannot
  load it at all — checked by asking a page to fetch one. GET and HEAD only; CORS answers the
  application renderer's origin alone; `nosniff` and `no-store` on everything.
- **A file that could run script if framed (HTML, SVG, XML) is served with
  `sandbox` in its CSP**, and a picture is shown through `<img>`, where an SVG's script never
  runs in the first place. A PDF is sent without that header (not
  measured whether `sandbox` would break Chromium's viewer; it is an extension page).
- **Chromium's PDF viewer works inside an `<iframe>`** of the renderer (its frame is
  `chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai`), with `plugins: true` and
  `frame-src hoverdeck-file:` in the CSP. Tested first as a `data:` frame, which Chromium
  refuses across schemes; a same-scheme frame is what works.
- **Which kind opens where**: a picture, PDF, audio, video, CSV/TSV and spreadsheet open in
  their viewer; Markdown, JSON and SVG open in the editor, with Open Preview (⇧⌘V, or the
  status bar item) beside it, and Open in Editor back. A viewer tab is `view:<path>` and is
  restored after a restart like an editor tab.
- **The Markdown preview and the JSON tree hold the editor's document** (`openDoc`), so they
  follow what is typed, not only what is saved, and **count as holders for the unsaved-close
  question**: closing the editor while the preview stays open does not ask, the document is
  still held.
- **Markdown is rendered by markdown-it with `html: true`, then DOMPurify** without scripts,
  frames, forms, `svg`, `math`, `style` attributes or `srcset`. A link never navigates the
  renderer: it becomes `data-href` and a click opens a browser tab (http/https), the file
  (relative) or scrolls (`#`); any other scheme does nothing. A relative picture resolves
  against the file and is served through `hoverdeck-file:`, an https one loads as is.
- **Every inert HTML parser reports a CSP violation for an `on*` attribute it reads**:
  DOMParser, `createHTMLDocument` and `<template>` alike log "Executing inline event handler
  violates…" while parsing a README with `onerror=` in it, though nothing runs (the check
  confirms the handler never fired). DOMPurify parses that way. `check-viewers` filters that
  one message from "no renderer errors", for that reason.
- **CSV and spreadsheets are parsed in a module worker** (`tableWorker.ts`), at most 2 000 000
  rows, and drawn by `grid.ts`, virtual in both directions: only the cells in view are in the
  DOM, redrawn once a frame on scroll. The delimiter is guessed from the extension and the
  first lines and can be changed; whether the first row is a header is remembered per file
  (`localStorage` `hoverdeck.table.headerRow`).
- **SheetJS is installed from its own CDN tarball** (`https://cdn.sheetjs.com/xlsx-0.20.3/…`):
  the npm registry's `xlsx` stopped at 0.18.5, which has known vulnerabilities. `npm update`
  will not move it; change the URL.
- **Counts are written in the system locale** (`toLocaleString`), so a check reads "300 000"
  with any separator (`/300\D?000/`).
- **A file that changes on disk reloads its viewer** (250 ms after the folder's change event),
  each fetch carrying `?v=` so nothing cached answers.
- **Spaces live in main, in `userData/spaces.json`**, not in localStorage: bookmarks are the
  user's data. The rules are one leaf, `src/shared/spaces.ts` (no imports, under `npm test`):
  every operation answers a new state or `undefined` for a refusal, and `readSpaces` is what
  both sides read with — the renderer sends the whole state, main reads it again, stores only
  what passes and answers that, so a refused entry vanishes for the renderer too. A folder
  lives among the pinned bookmarks only, never inside itself and at most 8 deep; a web item
  keeps http, https and `about:blank` only; a file item is a path relative to its `root` that
  cannot lead out. A tab pinned keeps the page it showed as its `home`; unpinned, it forgets it.
- **`spaces.json` is written to a temporary file and renamed over**, one write at a time, so a
  crash leaves the last whole file. A file that does not parse, or one a newer build wrote
  (another `version`), is renamed `spaces.json.unreadable-<time>` before the first write, never
  written over: a downgrade loses nothing.
- **The sidebar is the list of tabs, and dockview's tab strips are hidden** (`body:not(.tab-bars)`;
  "View: Toggle Tab Bars Above the Content" in the palette, `localStorage` `hoverdeck.tabBars`, brings them back). The
  page's own address bar is hidden too while the sidebar shows tabs: its address is the card at
  the top (`tabsSidebar.ts`), and ⌘L focuses the card (⌘T opens the New Tab box) (`setAddressFocus`, which falls back to
  the page's bar when the sidebar is hidden or on the Explorer). Splits stay dockview's.
- **Files mode is the same sidebar** (⇧⌘E, its icon in the activity bar): the Explorer replaces the tabs
  and the pages get their bars back, since nothing else then shows an address.
- **The activity bar stands left of the sidebar** (`TabsSidebar.activity`, placed in `#activity` by
  main.ts), as VS Code's: the zone icons (Tabs, with a badge counting today's rows, the loose ones
  included; Explorer), then the active page's back, forward and reload, which used to be the
  sidebar's own toolbar; at its foot the commands (⇧⌘P) — the chat's toggle is in the title bar's
  top right corner. Pressing the zone
  shown hides the sidebar, any other shows it on that zone; the bar itself stays, so the sidebar
  always has a way back. The zone buttons keep the `side-mode` class the older checks click. The
  sidebar sash measures the width from the sidebar's own left edge, not the window's.
- **A sidebar item and a dockview panel share an id** for web and terminal tabs; a file item
  (`i-…`) is matched to its editor or viewer panel by root and path. A panel no item stands for
  (a comparison, the welcome tab) is a "loose" row after today's tabs, with `data-panel` and no
  `data-zone` — the check counts only `[data-zone]` rows for that reason.
- **The sidebar pauses while a layout is restored** (`pause()` / `resume()` around `fromJSON`),
  or every panel the restore adds would make a today item and every panel it removes would drop
  one. `resume` then drops today items whose panel did not come back.
- **The New Tab row carries the other two kinds of tab** as icons at its end: a terminal
  (`side-newtab-terminal`, in the project's folder) and a file (`side-newtab-file`, Go to File,
  which also creates).
  Their clicks stop at the button, and the row's Enter / Space acts only when the row itself has
  the focus, or a key on a button would also open a browser tab.
- **The space heading carries the space's actions, as Arc's does**: under the pointer (or with
  the focus inside) a New Folder button and a "…" button appear at its right (`side-space-folder`,
  `side-space-more`); "…" and a right-click on the sidebar's empty area open one menu
  (`spaceMenu`): New Folder | Change Space Icon… (one emoji, the first grapheme kept), Rename
  Space…, Edit Theme Color… (a second menu of `spaceColors`) | the spaces to switch to (with more
  than one), New Space, Delete Space…. Delete is a native question and is enabled only with
  another space left. A new folder goes among the pinned bookmarks and is named in place. A
  double-click on the space's name renames it. Arc's Set Profile, Live Folders, Share, Export and
  Manage Spaces have nothing here to act on yet.
- **Closing a pinned bookmark keeps it, unloaded**; a pinned web item whose tab navigated away
  from its `home` shows ↺. Closing a today tab removes its item.
- **Rows and tiles are keyed and reused, never rebuilt**, the rule #365 of the root CLAUDE.md:
  a press and release that straddle a redraw would otherwise lose the click.
- **Today's tabs belong to the space, but the layout belongs to the folder**: opening another
  folder restores that folder's layout, and today items whose panels it does not hold are
  dropped. Spaces with their own folder (stage 4) are what ends this.
- **The checks written before the tab sidebar start in the classic layout** (`launch({ layout })`
  in `scripts/cdp.mjs`, `HOVERDECK_LAYOUT=classic` → `#layout=classic` on the renderer's address):
  with nothing stored, the tab strips are shown and the sidebar is on the Explorer. `check:sidebar`
  starts with `layout: 'sidebar'`, as a user gets it. A stored choice wins either way.
- **`npm test` needs erasable TypeScript only** (Node strips types; no `enum`, no parameter
  properties) and explicit `./x.ts` imports, which is why `tsconfig.node.json` has
  `allowImportingTsExtensions` and `tsconfig.web.json` leaves `*.test.ts` out (it has no Node
  types). A test glob that matches nothing passes with `tests 0`: check the count.
- **The HoverDeck chat on the right is the extension's own code, run in main.** `main/chat/host.ts`
  imports `../src/chat/chatView.ts` and `../src/browser/browserController.ts` as they are; the
  build aliases the module `vscode` to a shim, `main/chat/vscode.ts` (`resolve.alias` in
  `electron.vite.config.ts`), so nothing in the extension changes for it. The shim holds only
  what the chat uses; a member it lacks reads `undefined` and fails where it is used, which is
  how the next one is found. Its state is the extension's, kept here: mementos in
  `userData/chat/globalState.json` and `chat/workspaces/<folder>.json`, secrets encrypted with
  `safeStorage` in `chat/secrets.json`, settings (`hoverdeck.*`) in `userData/settings.json` with
  the defaults read from the root `package.json`'s `contributes.configuration`. The chat's modules
  are loaded with a dynamic `import()` only once the shim's host is set, since they read the
  workspace as they start, and only when the panel is first shown.
- **`tsconfig.node.json` includes the root's `vscode.proposed.*.d.ts`**: type checking main follows
  the import into the extension's sources and checks them against `@types/vscode` (found in the
  root's `node_modules`), which has no `BrowserTab` without the proposals.
- **The chat's page is a frame of its own origin, `hoverdeck-chat://view/`** (a privileged scheme
  registered before `ready`, `frame-src hoverdeck-chat:` in the renderer's CSP), as a VS Code
  webview is. The provider's HTML is served at `/index.html` with two things put first in its
  `<head>`, both with the page's own nonce: the theme (the `--vscode-*` variables of
  `media/appearance.css`'s dark and light blocks, by `prefers-color-scheme`, plus VS Code's font
  variables, which that file does not carry — without them the chat is drawn in a serif face), and
  `window.aiBrowserChatHost`, which `preview-src/chatHost.ts` takes instead of
  `acquireVsCodeApi`. **`trustedWebviewMessage` cannot be used here**: it requires the sender to
  share the frame's origin, which VS Code's host frame does and the application renderer does not;
  the bootstrap captures `window.parent` first and accepts only its messages from the renderer's
  origin. Resources are `/r/<absolute path>`, served only inside the webview's
  `localResourceRoots`. The webview state is the frame's `localStorage`.
- **Messages go frame → renderer → main and back**, the renderer checking `event.source` and the
  frame's origin; it draws nothing of what passes. The frame is sandboxed with
  `allow-scripts allow-same-origin` (its own storage), which Chromium warns "can escape its
  sandboxing" — it cannot reach this page anyway, its origin being another; the sandbox is kept
  for what it still blocks (top navigation, popups).
- **What the chat asks of the window** (`ShimHost`): a notification is a toast with its items as
  buttons, answered on a click or `undefined` when it closes; a modal is a native dialog;
  `setStatusBarMessage` is a line at the chat's foot that goes by (a toast would cover a page);
  `vscode.open` on a file of the open folder opens its tab, an http address a browser tab.
  Not there yet: `createQuickPick` (it hides at once), VS Code terminals and chat
  windows (they refuse), the file icon theme, video recording, a GitHub sign-in for Git.
- **Git is a stand-in for VS Code's Git extension** (`chat/gitShim.ts`, `getExtension('vscode.git')`):
  `toGitUri` and its `git:` documents (`git show <ref>:<path>`, `''` the index; a file absent there
  is an empty side), and a repository's `push` / `fetch` for Publish, Push and Pull. It runs the
  system's git (`gitBinary`) with `core.fsmonitor=false`, `GIT_TERMINAL_PROMPT=0` and no askpass,
  so credentials are the user's helper or ssh agent and a remote that needs a password fails with
  git's words, mapped to the `gitErrorCode`s the chat names.
- **The chat's view-title buttons are in the window's title bar** (`titleActions.ts`): New Chat,
  History, All Agents, Keep Awake (lit from the chat's `keepAwakeActive` context key, the only key
  `ShimHost.context` passes on) and Chat Settings, each showing the chat and then running the
  provider's command (`ChatApi.command`, an allowlist in main, waiting for a chat still starting).
  They go while the chat is hidden. After a separator, in the window's top right corner, the chat's
  toggle (`layout-sidebar-right`, `aria-pressed`, ⌥⌘B) stays.
- **A browser tab the chat opens with `preserveFocus` is shown, not opened behind**: VS Code's
  `preserveFocus` means "in front without taking the keyboard". The bridge passes only an explicit
  `background` as a background tab; reading `preserveFocus` as one left the next tool on the old tab.
- **Texts the chat opens are tabs of their own** (`editor/chatTextPanel.ts`): a tool's input or
  output, an attachment's text, a diff card's two sides. The shim keeps the chat's
  `registerTextDocumentContentProvider` providers by scheme; `openTextDocument` on such a URI asks
  the provider, `showTextDocument` of a non-file document and `vscode.diff` send the text(s) to the
  renderer (`ChatAction` `openText`), which keeps them in memory by key (the newest 50) and opens a
  read-only Monaco editor, or the diff editor for two. A saved layout holds only the keys, so after
  a restart such a tab says its text is gone. Both sides of a diff are read when it is asked for.
  The language is guessed from the name the chat gives (`….txt`: plain text, on purpose — the
  extension opens these as plain text so `[x](command:…)` in a page's words is never a link).
- **The browser tools are the extension's own `BrowserController`**, given this window's tabs:
  `browserBridge.ts` is `window.browserTabs` / `activeBrowserTab` / `openBrowserTab` and the four
  events, one object per tab for its whole life (the controller keys its tab ids on that
  identity). `openBrowserTab` goes through the renderer (`ChatAction` `openBrowser` with a request
  id, answered by `ChatOpened` with the tab's id, 10 s at most), so a tab the chat opens is made
  like any other. Which tab is active is what dockview has in front (`browser:active`).
- **`startCDPSession` is a proxy over the page's `webContents.debugger`** (`cdpProxy.ts`), shaped
  as VS Code's: browser-level, scoped to the tab. Each client gets real sessions of its own with
  `Target.attachToTarget` on the page's own target (measured, Electron 45: allowed from the page
  session), so two clients' `Runtime.enable` and bindings never meet. `Target.getTargets` is
  answered by the proxy, not Chromium: from a page session it lists every target of the
  application, the application window included. Frames in other processes come from our own
  `Target.setAutoAttach` (flatten) and are listed; a client's attach is announced the same way, so
  a target already known is a client's, not a discovery. `setDiscoverTargets` / `setAutoAttach`
  from a client are answered and ignored; anything else browser-level is "not found".
- **The MCP server is the extension's `McpLifecycle`, run in main**, with the window's tabs. It
  walks its ports like the extension, so beside a running VS Code it takes the next free one
  (43111+). Every agent of the chat gets it at start, as in VS Code.
- **Several projects are open at once, chosen in the title bar** (`projectBar.ts`, left of the
  title, after the macOS window buttons): one chip per folder, the one in front lit, the chat's
  marks on each (at work, unread, waiting, failed — computed in main from every state the provider
  posts, `groupStrip` over its tabs), a colour slot of the chat's palette (`projectColors`, chosen
  and kept in main's `workspaces.json`), × or a middle click to close, "+" for Open Folder. Main
  keeps the list (`Workspace.projects`, `open` / `active` in the store, at most 20) and the first
  window brings it back; Close Folder closes the project in front and its neighbour comes forward.
  The centred title hides while there are projects.
- **Each open project keeps its own workbench, and a switch only shows another** (`showWorkbench`
  in main.ts): one dockview per project, made the first time the project comes to the front
  (lazily, its saved tabs put back then) and kept, stacked under the one in front, until the
  project closes. Nothing is torn down on a switch: terminals keep running, pages stay loaded,
  editors keep their place, and switching asks nothing about unsaved files. Rules that hold it:
  - The workbench behind is `visibility: hidden`, never `display: none`: its panels keep their
    size, so an editor or a terminal is not laid out again (xterm would resize the shell to
    nothing). Its pages leave the window because `measure` / `areas` in browserPanel.ts answer
    nothing for an element inside `.workbench-hidden`; it is `inert` and the keyboard is taken out
    of it first.
  - `api` is the front workbench's dockview; every listener a workbench gets is gated on it being
    in front (the sidebar's `bind`, the active panel reported to main). A page's popup opens in the
    workbench of the page that asked (`workbenchOf`).
  - Documents are kept per project (`setDocumentScope` in documents.ts): two projects' `README.md`
    are two documents, two Monaco models (the project hashed into the model URI's authority). A
    document remembers its folder and names it to main when it is not the one in front
    (`DocumentsApi` `root`, accepted only for an open project), so Save All and quitting save each
    to its own folder. Coming to the front, a project's documents are checked against disk: its
    folder was not watched meanwhile.
  - Each open project keeps its `hoverdeck-file:` token while it is open (`Workspace.tokens`), so a
    picture or a PDF in a workbench behind still loads; closing the project retires it.
  - Closing a project settles its own unsaved files (`dirtyDocsOf`), then its workbench is saved and
    disposed — its terminals end and its pages close then, not before.
- **The chat follows the project in front and never starts over** (`switchProject` in
  `chat/host.ts`): one surface, one MCP server and one `workspaceState` for the window
  (`workspaces/app.json`, taken over once from the per-folder file of an earlier build), and a
  fixed `workspaceFile` so `chatProjectId` — which decides which open tabs come back — names the
  window, not a folder. The shim's folder is the chat's own (`chatFolder`), moved only after every
  conversation that followed the window's folder (`chat.folder` unset) is pinned to the one it was
  in; then the conversation last in front in the new project comes forward, or a new one starts —
  and is given back to the window's folder, since `newChat('here')` copies the folder of the tab
  it opens beside. The other way round, a conversation of another project brought forward in the
  chat (history, the tab list) has the window open that project (`followProject` →
  `WorkspaceOpenRequest`, so unsaved editors are settled first); only a change of the front counts,
  and not while a switch is bringing its own tab forward, or the two would chase each other. A
  separate copy is not followed: its folder is in storage. The chat's page is told
  `projectsInTitle` and draws no project bar or headings; it shows only the tabs of the project of
  the conversation in front, at any width. One memento instance per file for the process's life
  (`mementoAt`).
- **A browser tab can be moved into a mini window** (`main/miniWindow.ts`; "Open in Mini Window" in
  a tab's context menu, the sidebar's included): a window of its own, centred at 70% of the
  screen's free area, with a bar that is its drag handle — back, forward, reload or stop, the
  address (⌘L), and "Open as Tab" at the right. The page is the tab's own `WebContentsView`,
  moved, so nothing reloads; the tab stays one of `BrowserTabs`' (`Tab.mini`: placed by its window,
  skipped by freeze, obscure and DevTools) and the agents still see it. The renderer marks the
  panel detached before closing it, or its dispose would close the tab. "Open as Tab" moves the
  view back and sends `browser:opened` so the renderer adopts it as a tab; closing the window
  closes the tab. The bar is `mini.html` with a preload of its own (`preload/mini.ts`) offering
  only `hoverdeckMini`; it imports nothing of the application's but types, since a second preload
  sharing a value with the first is split into a chunk a sandboxed preload cannot load. The bar
  asks for the page's state again when it has loaded (`refresh`), or it starts empty.
- **HoverDeck can be the system's default browser** (`main/defaultBrowser.ts`): a link clicked in
  another application opens in a mini window, the main window left as it is; "Open as Tab" moves
  it into the main window. The rules, each a reason:
  - **macOS lists an application as a browser only if its bundle declares the `http` and `https`
    URL schemes** (`CFBundleURLTypes`, role Viewer). Electron's own bundle declares none, so
    `npm run dev` and the checks cannot be chosen: the menu item says "(needs the HoverDeck app
    bundle)", disabled, rather than vanishing. `npm run bundle:dev` makes
    `dist/HoverDeck Dev.app`: Electron's bundle copied with `ditto`, its Info.plist given another
    id and name, the schemes and the camera, microphone and location reasons, `default_app.asar`
    removed and `Contents/Resources/app` a link to this folder (it runs `out/`), signed ad hoc
    again since the plist edit breaks the seal; `--register` runs `lsregister -f`. Not a release:
    step 9 packages the real thing with the same keys.
  - **Becoming the default is the user's click**: HoverDeck → Set as Default Browser… (File on
    Windows and Linux) calls `setAsDefaultProtocolClient` for both schemes; macOS asks to confirm,
    and answers before the user has, so the menu looks again 5 s later and whenever a window gains
    focus (only rebuilt when the answer changed). From a checkout the call names the app's folder
    too (`process.defaultApp`), Electron's documented form for Windows.
  - **`open-url` is registered before `ready`** (`listenForLinks`, only in the instance that holds
    the single-instance lock), or the link that launched the application is lost; links that come
    before the windows exist wait (`waitingLinks`, `openLinksWith`). Windows and Linux pass a link
    on the command line: the first instance's `process.argv`, then `second-instance`'s argv, which
    then does not bring the main window forward. Only http and https are opened (`isWebLink`).
  - **Launched by a link, the main window is made but not shown** (`createWindow(restore, hidden)`):
    it loads, restores its projects, and owns the link's tab; only the mini window appears, on the
    screen the pointer is on (the owner is not visible). Open as Tab shows it. Closing the last
    mini window with the main window never shown quits on Windows and Linux (nothing would be left
    on screen to quit from); on macOS the hidden window stays and a click on the Dock shows it
    (`activate`).
  - **Open as Tab waits for the workbench to listen**: the renderer says `app:ready` at the end of
    `start()` and again after any reload (main forgets it at `did-start-navigation`); a tab handed
    over with `browser:opened` before then would be lost, so `popIn` keeps it until then
    (`setRendererReady`).
  - **The menu's keys act on a mini window in front** (`miniCommand`): ⌘W closes it, ⌘R reloads,
    ⌘[ / ⌘] go back and forward, ⌘L takes its address (`mini:focus-address`); the rest are not a
    mini window's and do nothing. Sent as `app:command` they reached the bar, which listens to
    none.
  - **Files (`.html`) are not handled**: the bundle declares no document types and there is no
    `open-file`; only links.
  - **Windows needs more than the call**: to appear among Default apps an application registers
    `Capabilities` in the registry (the installer's job, step 9), and the user chooses it in
    Settings; Linux needs a `.desktop` file with `x-scheme-handler/http(s)` and `xdg-settings`.
    Neither is built.
- **Full screen: the window's own changes nothing, a page's own takes the whole window**
  (`main/fullScreen.ts`, `BrowserTabs`). The rules, each a reason:
  - **The window's own full screen (the green button, ⌃⌘F, "View: Toggle Full Screen") keeps the
    whole workbench** — title bar, activity bar, sidebar, chat, tab strips, address bars, the
    split as it is. Asked for after a content-only layout was built (Arc's way: everything hidden,
    the sidebar from the screen's left edge, ⌘B / ⌘L bringing parts back, the group in front
    maximized) and turned down: "the window must stay visible; only a page's own `requestFullscreen`
    expands". It went with its pieces — `contentMode.ts`, the `content-*` body classes, the
    pointer watch at the edge (`window:screenEdge`), and the Esc that left the window's full
    screen (`pageKeepsEscape`). Do not bring it back. The renderer only gets
    `window-full-screen` on `body`, which takes the traffic lights' room out of the title bar
    (`--titlebar-inset`: macOS hides them there). Esc is the page's and the workbench's, as in any
    macOS application; the window leaves full screen as it entered it. A mini window keeps its bar
    too.
  - **A page's own full screen (`requestFullscreen`, a video's button) takes the whole window.**
    Electron makes the window full screen and leaves the view where its panel was (measured,
    Electron 45). `BrowserTabs` follows `enter-` / `leave-html-full-screen`: the view gets the
    window's whole content area, above every other view, shown whatever is frozen or obscured, its
    DevTools hidden; in a mini window the bar is left out too. `isFullScreen` answers false while a
    page has the screen (the page covers everything then).
  - **"<site> is now full screen · Press Esc to exit"** for 3.5 s at the top, once the window has
    finished going full screen, as Chrome says it, so a page cannot pass itself off as the
    application. A view of its own (`FullScreenHint`), a `data:` page with JavaScript off in the
    default session. Esc in a page in its own full screen is Chromium's: it works for real keys
    (`sendInputEvent`), not for CDP's `Input.dispatchKeyEvent`, which goes around that path.
  - **The page keeps the keyboard in its own full screen, and that has to be done on purpose.**
    On macOS a view added to the window takes the keyboard, and re-adding one (as the page's view
    is, to be put above the others) loses it: measured, the hint's page was the focused contents
    while it showed, and nothing was once it went. A real Esc then reached no page, so a short
    press did nothing and only Chromium's press-and-hold on the window ended the full screen —
    reported as "only a long Esc works". `sendInputEvent` names its page, so the checks never saw
    it. So the page is focused again after its view is re-added, the hint hands the keyboard back
    whenever it gets it and when it goes, and `check:fullscreen` asks
    `webContents.getFocusedWebContents()` under the hint and after it. Any new view laid over a
    page (a bubble, a toast) needs the same.
  - **Leaving the window's full screen ends a page's own**, which Electron does not do (measured: the
    page went on with `document.fullscreenElement` set). It runs `document.exitFullscreen()` in an
    isolated world (`exitPageFullScreen`), so a page that replaced the method cannot stay over the
    application, and the view goes back to its panel whatever the page says. Another tab brought
    forward ends it too (Chrome's rule; it would hide the tab now in front), and so do moving the
    tab to a mini window and back. Closing the tab takes the window out — ours to do, not Electron's: it did so once and then
    not reliably, the page being gone before it could (`close` in browserTabs.ts, also for a page
    that gave the screen up under 3 s before its tab closed, since closing brings another tab
    forward and that ends it). And macOS may still be taking the window full screen when the tab
    closes: `leaveOnEnterUntil` sends it straight back out on arrival. A window that was full screen before the page is
    left full screen.
  - **A page leaving its own full screen puts the window back as it was** — Esc, its own button,
    `document.exitFullscreen()`. Full screen because of the page (`windowWasFull === false`), the
    window leaves with it: Electron does that itself, and `leave-html-full-screen` asks again,
    since it did not always. Full screen before the page (the user's ⌃⌘F), it stays full screen.
    Not when the application ended the page's (a tab switch, the window leaving), which clears
    `fullscreen` first.
  - **`check:fullscreen` really goes full screen**, so on macOS it takes the screen to a Space of its
    own several times. macOS can refuse to take a window of an application that is not in front
    (the checks run behind the developer's): `enterFull` brings it forward and asks up to four
    times. When the window cannot get the focus at all (`isFocused()` stays false after
    `app.focus({ steal: true })`, seen while another application held a full-screen Space), every
    attempt fails and the check fails at its first step: run it again with the screen free.
- **The chat's own terminals need the desktop's node-pty handed to them**
  (`setTerminalHostDefaults` in `main/terminals.ts`). The extension's `new TerminalHost()` and
  `terminalAvailability()` look for node-pty staged at `__dirname/vendor/node-pty`, which in this
  bundle is `out/main/vendor` and does not exist: the terminal read as unavailable and the
  composer's Terminal tab (a conversation's own terminal) and the strip's New terminal were hidden.
  Given `defaultLoader` they use `node_modules`, as the workbench's terminal tabs do; the screen
  model the agents read through (`createScreenModel`) needs `@xterm/headless`, installed at
  `@xterm/xterm`'s exact version. `check:chat` opens the tab and runs a command in it.
- **`media/chat.js` is the extension's build, not the desktop's**: after touching
  `preview-src/chat.ts`, run `npm run build-webview` at the repository root, or the frame still runs
  the old page.
- **The chat's QuickPicks and input boxes are drawn where the palette is** (`askQuestion` in
  `palette.ts`, `ChatAction` `ask`): the branch switch's "Commit All & Switch", a local branch
  name, the stash to restore, Chrome pairing, Exchange. A pick is answered by the indices chosen
  (main keeps only a short list of non-negative integers, the shim only indices it offered); an
  input box by its text. `validateInput` runs in main: a refusal asks again with the value and the
  reason; an Info or Warning result does not refuse (VS Code's rule). One question at a time; one
  that arrives with the palette open closes it. Escape, a click outside, or a covered page's
  picture answers nothing. It is an overlay, so the pages under it are pictures meanwhile.
- **The tab in front is offered to the chat's message** (the extension's `_suggestions`, unchanged):
  the renderer reports every active panel's id (`browser:active`, not only a browser tab's), main
  keeps it (`BrowserTabs.panel`) and `frontOf` in `chat/host.ts` turns it into the shim's
  `tabGroups.activeTabGroup.activeTab`: `file:` / `view:` / `diff:disk:` / a comparison's right
  side as a `TabInputText` / `TabInputCustom` of the file's absolute path (a path leading out of the
  folder is nothing), a browser tab as a tab with no `input` (VS Code's browser editor has none),
  anything else as a terminal-like input that names no file. Every change fires `onDidChangeTabs`,
  which makes the chat post again. A file, a picture, a PDF or a recording is attached as its path
  (the agent reads it), a page as a page that follows its tab.
- **Text selected in an editor is offered in place of its file**, as in VS Code: each editor panel
  reports its cursors and the text each selects (`ChatApi.selection`, 120 ms after a change, at most
  100 cursors and ~1.1 MB of text, `[]` when it closes); main keeps them per file and the shim makes
  `window.activeTextEditor` for the file in front (`setEditorSelections`), one object per report,
  since the chat compares editors by identity. Its document reads the file from disk (5 MB at most)
  for `lineAt` and `lineCount`, while a selection's own text is what the editor sent, unsaved edits
  included. The same editor serves the MCP `editor_context`. Over CDP on macOS, ⌘A selects in Monaco
  only after a real click into it: a scripted `focus()` leaves the keys with the chat's frame.
- **The shim's host is global**: one window's chat at a time. A second window would take it over.
- **The chat is shown at first and hidden by ⌥⌘B** (`localStorage` `hoverdeck.chat`, width 280–900);
  the classic layout of the older checks starts with it hidden, so they spawn no agent CLI.
- **The chat stands on the content's right or on its left** (`ChatPanel.setSide`, kept in
  `hoverdeck.chat` as `side` with the width; right by default). Left means after the sidebar and
  before the workbench — activity bar, sidebar, chat, content — so the tab list stays at the
  window's edge. It is chosen from the toggle's context menu in the title bar ("Chat on the
  Left / Right") or the palette ("View: Move Chat to the Left / Right of the Content"); the
  toggle's icon follows (`layout-sidebar-left` / `-right`). Only CSS `order` changes
  (`body.chat-left`); the DOM stays, so the frame is not reloaded and the conversation goes on.
  The sash is on the chat's edge towards the content, so on the left it measures from the chat's
  own left edge, not the window's. Choosing a side shows the chat. The title bar's chat buttons
  stay in the top right corner either way. `check:chat` moves it, drags the sash, checks the
  pages moved with the content, and that the side survives a restart.
- **The UI is plain TypeScript and DOM**, like `preview-src/chat.ts`, so modules from the
  extension's webview can be reused without a framework in between.

## Capabilities checked and not used yet

- **Touch ID is available to main, with nothing to install.** `systemPreferences.canPromptTouchID()`
  answered `true` on Electron 45.4.1 (macOS, 2026-11-24); `promptTouchID(reason)` shows the
  system sheet with our reason and resolves on success. It is a gate in our own code, not a
  protection of data: anything running as the user can read the profile directly. A secret
  that must not be read without the finger belongs in a Keychain item with
  `kSecAccessControlUserPresence`, which takes a native module and a signed app (step 9).
  Windows Hello has no Electron API (WinRT `UserConsentVerifier`, through a native module or
  PowerShell); Linux has nothing common (polkit asks for a password, fprintd only if set up).
  Pages get no Touch ID authenticator from Electron; a virtual authenticator over CDP with
  `promptTouchID` as its confirmation would give passkeys an honest `isUserVerified`.
