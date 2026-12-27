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
npm run package:mac build, then dist/HoverDeck-Studio.app and dist/HoverDeck-Studio-<version>-<arch>.dmg: self-contained, signed ad hoc
npm run check:browser   scripted checks of browser tabs against a loopback test server
npm run check:extras    permissions, other-application links, find, zoom, downloads, hangs, crashes, the window's own renderer going
npm run check:devtools  DevTools docked in a tab: opening, geometry, the splitter, docking right, closing
npm run check:overlays  menus and notifications over pages: what is covered, keyboard, split groups
npm run check:terminal  a real shell in a tab: typing, size, a flood, paste cleaning, copy, links, exit, close
npm run check:workspace a folder reopened at start, the Explorer and its watch, Go to File, the palette, restore after a restart, confinement
npm run check:editor    Monaco: colours, save, changes on disk, conflicts, compare, encodings, unsaved on close
npm run check:viewers   the file protocol, images, PDF, audio and video, CSV and XLSX, Markdown, JSON, restore
npm run check:sidebar   spaces and the tab sidebar: the store in main, the title bar (the projects' dropdown, the address), bookmarks, favorites, folders, drag, the mini window, a restart
npm run check:chat      the HoverDeck chat beside the content: its frame, texts and diffs it opens, its QuickPicks, Git, the title bar's buttons, the browser tools over MCP, two projects open and their workbenches kept, the toggle and ⌥⌘B, the chat on the left, a restart
npm run check:fullscreen the window's full screen (the workbench kept, Esc left to the page) and a page's own (the whole window, the hint, the keyboard kept, Esc, a refusing page, a mini window, a closed tab)
npm run check:metrics   the Process Explorer: the tree of processes, a busy page measured, sorting, pause, one tab, a restart
npm run check:windows   projects across windows: a row of the projects' dropdown dropped to reorder, Move to New Window from its menu (its page not reloaded, its shell and its conversations along), back to the main window, dragged out over the desktop, every title bar opened to a chip being dragged, dropped between another window's chips and put there, a restart
npm run check:chattabs  chat tabs in the workbench: Move to a new tab (with its draft), back onto the side chat, dragged out of the chat's strip onto the left panel (by the pointer at the drag's end) and back by its row, a chat terminal the same way, a forged drop refused, a restart
npm run check:extensions Chrome Web Store extensions against the live store: the store page's bar, an install, a content script at work, the toolbar button, its badge and popup bubble, the chrome.* APIs HoverDeck provides (tabs, windows, permissions, contextMenus, notifications), a restart, removal, then AdBlock blocking an advertising script and hiding an advertising block (needs the network; not in `check`)
npm run check:dnr        declarativeNetRequest on a local test extension, no network: block, redirect to data: and to the extension's file, request and response headers, allowAllRequests in a frame, a ruleset switched on, a rule switched off, a dynamic rule, all kept after a restart
npm run check:adblock    the built-in ad blocker on a list served on loopback, no network: a script blocked, an exception, site, generic, procedural and :remove() rules (in a frame from another origin too), a tracking parameter removed, a scriptlet before the page's first script, the counts and the shield, a site allowed, the engine back from disk after a restart
npm run check:filters    the user's own page filters, no network: the picker from a real right click (also in an ad's frame, the page zoomed), preview, undo, places, the scan, a host blocked, a scroll lock lifted, a forged message refused, My Filters, a restart
npm run check:translate  Translate Page and Translate Selection, no network (a stand-in for Google on loopback), from the page's own right-click menu: whole sentences, what is left alone, added and redrawn text, a clock, a page that puts its words back, Show Original, the selection's card and its Copy, a refusal, a reload
npm run check           build, then all eighteen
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
- **A field of ours takes the keyboard from the page before it is focused** (`renderer/src/keyboard.ts`,
  `app:take-keyboard`). Reported: "⌘T does not always put the focus in the field". A DOM `focus()`
  in the workbench moves the caret and nothing else while a page's view has the OS focus — and
  worse, the New Tab box is an overlay, so the page under it is hidden and loses the keyboard
  with nothing taking it: measured, `getFocusedWebContents()` answered nothing at all, and every
  key went nowhere. `focusField` asks main to focus the window's own WebContents first; the New
  Tab box, the palette and the chat's questions (`askQuestion`), the address bar and card (⌘L) and
  Find use it, and `runCommand` takes the keyboard for New Terminal, Clear Terminal, the Explorer
  and an editor's Find. **An overlay closed with nothing done gives it back** (`rememberKeyboard`,
  `app:return-keyboard`): main remembers the page it took the keyboard from and focuses it again
  once its view is shown — the overlay hides the page for a frame or two after it closes, and a
  hidden view that takes the keyboard hands it straight back (`giveFocusBack`). It also watches for
  300 ms after: an overlay closed within a frame or two of opening (Escape 15 ms after ⌘T, as a
  check sends it) hides the page only after the page was given the keyboard, which left it with
  nobody (measured). Main decides, not
  the renderer: `document.hasFocus()` lagged the change in a check and read "the workbench had it".
  So ⌘T then Escape leaves the keys with the page, as in Chrome. A mini window's ⌘L focuses its
  bar's WebContents in main before telling it (`miniCommand`). `check:sidebar` gives a page the
  keyboard and checks ⌘T, Escape, ⌘L and ⌘P by `getFocusedWebContents()`; it brings the window to
  the front before each step (another application can take the foreground mid-run, and then
  nothing is focused at all), and says it skipped them when the window cannot get the focus.
- **The renderer owns the layout, main owns the pages.** Each browser panel measures its
  `.browser-stage` once per frame after a ResizeObserver, visibility or dockview layout
  change, and sends the rectangle only when it moved; `null` hides the view (a tab behind
  another in its group, an error drawn in HTML, a panel not in the DOM). Moving a panel to
  another group does not dispose it (dockview passes `skipDispose`), so `dispose` is a close.
- **While a tab or group is dragged, every view is frozen**: main captures each visible page,
  hides the views, and the panels show the pictures. Drag events over a native view go to the
  page, so dockview's drop targets would never see them. `dragend` / `drop` thaw.
- **The user agent is Electron's own, `Electron/…` included, on every site** (`tabSession` sets
  none). It used to drop `Electron/…` and the application's token everywhere but Google's sign-in
  ("some sites refuse Electron" — no such site was ever named or measured). That cleaned agent
  *claims* Chrome while the engine is plainly not Google Chrome (client hints list only
  `Chromium`, `window.chrome` is empty), and bot checks refuse exactly that mismatch:
  - **Google sign-in** (live, 2026-11-24): the cleaned agent went to `/v3/signin/rejected`
    ("This browser or app may not be secure") 4 out of 4; Electron's own agent went on to
    `WebLiteSignIn` 5 out of 5, a real account reaching its passkey step.
  - **Cloudflare's challenge** (Turnstile, rutracker.org's "Один момент…", 2026-11-27, a bare
    Electron 45 window and a fresh session each): Electron's own agent passed, without a click or
    with the user's one, in every run; the cleaned agent stayed on the challenge for 45 s, the
    checkbox ticked or not. VS Code's built-in browser, whose agent names Electron too, passes.
    The swipe preload's `Event.prototype.preventDefault` Proxy (whose `toString` reads
    `function () { [native code] }`, without the name) was tested beside it and changed nothing.

  A spoofed Google Chrome agent with Chrome's client hints is refused by Google too, and a Firefox
  agent only sometimes passes (Orca, stablyai/orca#36519). **Do not "fix" this by spoofing
  harder, and do not bring the cleaned agent back** without naming the site that refuses
  Electron and measuring the two checks above against it. Re-measure Google with
  `node scripts/probe-google-signin.mjs` (live Google, an invented address unless `EMAIL` is
  set, never types a password, not part of `npm run check`).
  **`session.setUserAgent` does not reach a WebContents already created**: an existing tab
  keeps its agent until `webContents.setUserAgent`. And a `cf_clearance` cookie is bound to the
  agent that earned it: changing the agent sends a site back to its challenge.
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
- **The application window's own renderer going reloads the window** (`main/windowWatch.ts`,
  the budget a leaf, `crashBudget.ts`, under test). Reported: after hours idle or a night asleep
  the window was found frozen on its last picture — no click, no scroll, no relayout on a resize —
  while a link opened meanwhile played its sound and showed nowhere. Measured on the running
  HoverDeck-Studio (2026-11-28): the main, GPU, network, audio and video-capture processes alive,
  **not one renderer**; the workbench's had gone and `render-process-gone` only closed the
  window's shells, so nothing drew and nothing laid the pages out (the renderer places every view:
  a new page got no bounds). Why the renderers went was not recorded anywhere — not jetsam
  (runningboardd: "not memory-managed"), no crash report — hence the log below. Now:
  - **gone → reload** after 300 ms. A reload keeps the live pages: the restored layout's panels
    `create` their tab ids, which `BrowserTabs.create` finds alive and adopts (same WebContents,
    not loaded again); terminals end, as on any reload. More than 3 times in a minute, a native
    question (Reload Window / Quit) instead of a loop.
  - **unresponsive for 10 s → a native question** (Wait / Reload Window), withdrawn if it answers
    again (`signal`); Reload ends the renderer first and reloads once it has gone, as for a tab.
  - **`userData/logs/hoverdeck.log`** (`main/diagnosticsLog.ts`, rotated past 1 MB): every
    renderer and child process that goes (`render-process-gone`, `child-process-gone`, reason and
    exit code), sleep, wake, screen lock and unlock, the window's hangs and reloads — a WebContents
    by its kind and id, never an address. Read it first when a frozen window is reported again.
  - **Not covered**: the chat's frame (`hoverdeck-chat:`, another origin, its own process) going on
    its own: Electron reports no event for an out-of-process subframe, and the panel stays blank
    until the window reloads. Nor a tab opened while the window's renderer was gone and never laid
    out: it stays alive and unseen until the application quits.
  `check:extras` ends the window's renderer and checks the reload, the same page shown again, and
  the log lines.
- **A window frozen with its renderers alive.** Reported again after the fix above (2026-11-30):
  the window frozen after idle. The log of the installed build showed every restart by the user
  right after a `power resume`, and nothing else — no renderer or child gone, no `unresponsive`.
  So the processes ran and answered while no frame reached the screen. Two changes:
  - **The GPU and compositor field trials are off** (`index.ts`; see "Chrome's field trials").
  - **A frame watch** (`watchFrames` in `windowWatch.ts`): while the window is focused, every 30 s
    and 1–2 s after focus, show, restore, `resume`, `unlock-screen` and any display change, the
    window's renderer is asked for one `requestAnimationFrame`. **Only a focused window is asked**:
    an occluded one gets no frames by design (in a check run, which keeps occluded windows drawing,
    an unfocused one is asked too). **Nor a window whose page Chromium reports hidden, nor one between
    `lock-screen`/`suspend` and `unlock-screen`/`resume`**: a display that sleeps while the system
    stays awake (the chat's keep-awake holds only system sleep) leaves the window focused and
    visible to `isFocused()`/`isVisible()` while Chromium marks it occluded and draws nothing, and
    the watch then reloaded it every 10 min all night — every terminal ended with it
    (`did-start-navigation` → `shells.closeAll()`), unsaved editor text lost, the GPU process killed
    each time. The probe answers "not due" for `document.visibilityState !== 'visible'` (asked at its start and again at its timeout, since a display can sleep while it waits), and for a
    timer that fired over a second late (the renderer was in a long task, so the frame was not
    missed, only not yet due). Reviewed, not measured on a sleeping display. A window closed during a recovery step ends it quietly: `window.isDestroyed()` is asked before `window.webContents`, whose getter throws on a closed window. None within 2.5 s is a stuck picture, and the window is brought
    back step by step, each step logged and the frame asked again after it: every WebContents
    `invalidate()`d; the GPU process ended (`process.kill` on its pid from `getAppMetrics`, Chromium
    starts a new one; at most once in 10 min for the application, since Chromium falls back to
    software after a few GPU crashes); the window reloaded (once in 10 min). A renderer that does
    not answer the question at all is left to the hang path. Measured with the frame stubbed in a
    check window (`window.requestAnimationFrame = () => 0`): invalidate, GPU restart, reload, and
    frames back; an untouched window over 50 s logged nothing. **Not measured on the real freeze** —
    read `hoverdeck.log` next time: `no frame` lines say which step brought it back, and their
    absence while the window is frozen means the renderer draws and the stuck part is elsewhere
    (the pages' views, which are not probed).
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
- **File and folder icons are the Material Icon Theme's**, in colour (asked for: "a beautiful
  colour icon pack, desktop only"; the extension keeps the editor's own theme). `material-icon-theme`
  5.40.0 is an exact devDependency, MIT, noted in `../THIRD-PARTY-NOTICES.md`. Nothing of it is
  checked in: `scripts/vendor-file-icons.mjs` (in `predev` / `prebuild`) copies the icons its
  manifest uses — 1 185, about 0.9 MB, light variants included — into `src/renderer/public/file-icons/`
  as `<id>.svg` with its `LICENSE`, and writes the maps to `src/renderer/src/vendor/file-icons.json`
  (216 KB); both are gitignored. Rules in `renderer/src/fileIcons.ts`:
  - **Matching is VS Code's**: the whole name, then every extension from the first dot, longest
    first (`a.spec.ts` → `spec.ts`, `ts`), lower case. **A leading dot counts**: `.env` has the
    extension `env` (its icon is `tune`); starting the loop after the first character left it
    generic. A folder is matched by name; open, its id gets `-open` (the script fails the build if
    the manifest ever breaks that). VS Code's `languageIds` are left out (no language detection here).
  - **Copied under the id, not the file name**: a few ids are drawn by a file of another name
    (`sty` by `sty.clone.svg`).
  - **Light variants switch with the system** through `<picture><source media="(prefers-color-scheme:
    light)">`, as the rest of the application follows `prefers-color-scheme`.
  - **A tab's `icon` parameter `file-icon:<id>`** names a file icon instead of a codicon
    (`fileIconParam`); `iconTab.ts` and the tabs sidebar draw it, the sidebar caching it in
    `dataset.shown` (#365) and showing the spinner while busy. The palette's file results carry
    the id in `file`. Codicon tints stay for the palette's commands.
  - Served from `/file-icons/` (Vite's `publicDir`), which the renderer CSP's `img-src 'self'` covers.
  - **The chat draws them too** (Files tab, file names in messages, chips; asked for). The script
    also writes `file-icons/theme.json`, the same mappings as a VS Code file icon theme pointing at
    those SVGs, and `main/chat/fileIconTheme.ts` makes it the chat's selected theme: a stand-in
    extension (`hoverdeck.material-icons`) contributes it, `workbench.iconTheme` defaults to it
    (`setStandInDefault`, since the extension's manifest does not declare that setting), and the
    extension's own `loadFileIconTable` reads it unchanged — the icons reach the page as
    `/r/<path>` through the theme folder added to the resource roots. The file is
    `out/renderer/file-icons/theme.json`, or the public folder under `npm run dev`. The shim's
    `activeColorTheme` follows `nativeTheme` and fires on its `updated`, so the light variants
    apply. In the Files tab the icons stay when "File icons in chat" is off (that switch is about
    messages and attachments), and a big folder in Tiles uses the picture at 36 px rather than the
    codicon (a font glyph still gets the codicon).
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
- **An empty tab shows that same box in its page** (`startPage.ts`, asked for: "one to one as on ⌘T",
  the caret in it), in place of a white `about:blank`. The field, its list and its keys are one module,
  `addressBox.ts`, which the New Tab box (`launcher.ts`) draws too: change them there, never in one of
  the two. What is chosen opens in the same tab. The rules:
  - **Main says which tab is empty** (`BrowserTabState.empty`): blank, no error, no DevTools open, and
    **not opened by a page** (`Tab.popup`) — a popup's `about:blank` is its opener's to write into,
    and the box over it would hide what was written. Its `title` goes out empty, so the tab is
    "New Tab" and not "about:blank".
  - **The box is HTML in `.browser-stage`, so the tab's view is hidden while it shows** (`measure` and
    `areas` answer nothing, as for an error).
  - **The caret goes there** when the tab opens, comes to the front, or Back returns to it (not while
    the user is in another field or the chat). ⌘L still takes the address bar; Escape there comes
    back (`focusPage`, which every "keyboard to the page" of the renderer goes through).
  - **`focus` for a hidden view waits until it is shown** (`Tab.focusUntil`, 1 s): an address typed in
    an empty tab asks for the page's focus before its view is on screen, and a hidden view hands the
    keyboard straight back, so the opened page would not have had it.
  - ⌘T with an empty tab in front focuses its box instead of drawing a second one over it.
  - The box has classes of its own (`start-box`, `start-input`), so a check that waits for `.launcher`
    or `.launcher-input` never takes one for the other. `check:sidebar` covers all of this.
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
  "View: Toggle Tab and Address Bars Above the Content" in the palette, `localStorage`
  `hoverdeck.tabBars`, brings them back). A page's own address bar (`.browser-bar`) goes and comes
  with them, whatever the sidebar shows: the title bar has the address. Splits stay dockview's.
- **The title bar is the window's one row of controls** (asked for: the projects in one dropdown
  over the left panel and as wide, then the address over all the room there is, back, reload and
  forward before it, the ad blocker and the settings after). `renderer/index.html` holds an empty
  `<header class="titlebar">`; `main.ts` puts three blocks in it, a flex row:
  - **`.project-tabs`** (`projectBar.ts`): `--sidebar-width` wide, the macOS window buttons' room
    (`--titlebar-inset`) and the panel's toggle counted in, so its right edge is the panel's. It
    keeps that width with the panel hidden, or the address would jump on every ⌘B.
  - **`.titlebar-page`** (`addressBar.ts`): Back, Reload, Forward, the address, the extensions' bar
    (the shield first), Commands and Settings (⇧⌘P, the sliders icon; the gear among the chat's
    buttons is the chat's settings). One for the window, drawn from the active panel of the project
    in front: a file shows its path, a terminal its folder. The zoom, Copy address and the page's
    "…" menu are inside the field.
  - **`.titlebar-actions`** (`titleActions.ts`): the chat's buttons.

  What holds it together:
  - **⌘L goes to the title bar's address**, and to the page's own bar while those are shown
    (`setTitleAddress` / `ownBarShown` in `browserPanel.ts`; a setter, to avoid an import cycle).
  - **A refusal or "Address copied" is said inside the field** (`say`), at its end: a line under the
    title bar would be over the page, which would stop for it.
  - **Bare title bar is left before the chat's buttons** (20 px): with the address this wide it is,
    beside the macOS buttons, what the window is moved by. Do not close that gap.
  - Under 720 px (the window's least is 640) the commands button goes, so the right corner stays in.
- **Chrome's field trials, switched on by hand** (`index.ts`; asked for: Chrome scored 71 on
  Speedometer 3.1, we 69 at best). What the gap is made of, as far as it could be found:
  - **Not the build any more**: Electron's release builds once used Chrome's PGO profile (useless
    for Electron's own code) and linked without real ThinLTO; both fixed in Electron 42.3.1 and 43
    (PRs #51809, #51812, #51815, #51852), so Electron 45 has them.
  - **Chromium two milestones behind**: Electron 45 is Chromium 156, the Chrome measured was 158.
    Electron 46 (alpha in 2026-11) is the way to close that; nothing else can.
  - **Finch**: Chrome turns features on and tunes V8 through its field trials; Electron has none and
    keeps the code defaults. How the list was read, without touching the user's own profile: start
    Chrome with a fresh `--user-data-dir`, let it fetch the variations seed (~45 s), quit, and read
    `ChromeFeatureState` in that profile (`enable-features`, `disable-features`,
    `force-fieldtrial-params` as Chrome resolved them). 196 enabled; 56 of the names exist in
    Electron's binary (match by substring: the binary's strings are glued together, an exact match
    finds 4). The 17 that touch page speed are passed with `--enable-features` — the display link
    in the GPU process (`CADisplayLinkInGpu`), event dispatch, task scheduling, Graphite, resource
    pools. Left out: the security hardening trials (PartitionAlloc advanced checks and quarantine,
    the UAF detector), which cost speed, and Chrome's own UI and services. Plus the V8 trial
    `V8SqrtAllocationLimits` (a heap-growth heuristic for the garbage collector): its parameters
    in Chrome are V8's defaults, so `--js-flags=--sqrt-allocation-limits` alone matches it.
    **The nine that change how frames are made and shown are off by default since 2026-11-30**
    (`CADisplayLinkInGpu`, `HideDelegatedFrameHostMac`, `ThrottleRepeatedNoDamageFrames`, the
    Graphite and GPU resource-pool ones, `SendGPUChannelEarly`): they went in on 11-27, the window
    was first found frozen after idle on 11-28, and after the renderer-gone fix the freezes went on
    with no process gone and no hang logged — the shape of frames that stop reaching the screen,
    which is exactly what a display link that does not restart after sleep, or a frame host left
    hidden after occlusion, would do. Not proven to be the cause; see
    [A window frozen with its renderers alive](#a-window-frozen-with-its-renderers-alive).
    `HOVERDECK_GPU_TRIALS=1` turns them back on, to measure. The eight kept are event dispatch,
    task scheduling, ICU, heap and network.
    Verified: both reach the renderers and the GPU process (`ps -o command`). Measured by the user
    on Speedometer 3.1 (2026-11-27): with these and the picture fix below the score reached the
    top, on par with Chrome. Their method, worth keeping: the top score comes on the second run,
    after a reload, with the ad blocker off; a locked screen makes any run meaningless. Re-read the list after a Chrome or Electron upgrade:
    a trial that launched becomes a code default, a new one appears.
  - **Ours**: the settled picture for back/forward (`keepPicture`) was taken after every
    `did-stop-loading`, which fires for frame loads too — Speedometer loads a frame per test, so a
    GPU read-back and a JPEG encode could land during measured steps. It now follows the main
    frame's `did-finish-load` only.
- **No tracking** (asked for: "check Electron and Chrome for tracking, switch all of it off").
  - **Electron sends nothing of its own**: no usage statistics, no crash reports (nothing calls
    `crashReporter`), no Safe Browsing, no variations seed, no component or self update. Measured
    with Chromium's net log (`netLog.startLogging`, every process) over a minute idle and one page:
    the only hosts were the ad blocker's list servers and the page itself. Our own code reaches
    out for the filter lists, the Chrome Web Store (an install the user asked for), the search
    engine of the address bar and Google Translate (only when the user presses Translate) — nothing else. Repeat the net-log check after an Electron upgrade.
  - **The Privacy Sandbox ad APIs are switched off** (`index.ts`): Topics, Protected Audience
    (interest groups, ad auctions), Attribution Reporting, Shared Storage, Fenced Frames, Private
    State Tokens were all exposed to pages in Electron's Chromium (measured:
    `document.browsingTopics`, `navigator.joinAdInterestGroup`, `navigator.runAdAuction`,
    `HTMLFencedFrameElement`, `attributionSrc`, `document.hasPrivateToken`). Off in Blink
    (`--disable-blink-features`: the names are Blink's runtime features, `TopicsAPI` not
    `BrowsingTopics`) and in the browser (`--disable-features`). After it all read `undefined`.
  - **No error reports to a site's collector**: Network Error Logging and the Reporting API are
    asked for with `NEL`, `Report-To` and `Reporting-Endpoints` response headers, and the network
    service sends the reports itself, outside `webRequest`, so they cannot be blocked as requests;
    Chromium has no switch either. The tabs' session drops those three headers
    (`setHeadersReceived('no-reporting')`), so no policy is ever taken. Measured: a response
    carrying them reaches the page without them, other headers intact. The cost is one
    headers-received hop per response through the shared hook. CSP `report-uri` reports, which
    go to the site itself, are left.
  - **No hyperlink auditing** (`<a ping>`): the ad blocker's frame preload takes the `ping`
    attribute off a link at the click, before its default action, whether the blocker is on or off
    (`--no-pings` is a Chrome switch, absent from Electron). Measured with a real click: the ping
    POST arrived before, not after. `navigator.sendBeacon` is left — sites use it for their own
    saves too; the blocker's lists take the trackers' ones.
  - **Left as they are, on purpose**: third-party cookies (blocking them breaks embedded sign-ins
    and payments), WebRTC's local addresses, the Battery and Storage Access APIs, FedCM.
- **No priority boost for the page being opened — built and removed** (asked for "the most powerful
  core for ten or twenty seconds", then removed on request: it sped nothing up). It put the
  renderers of hidden tabs in the Darwin background band (`taskpolicy -b -p`) while the tab in front
  loaded, and back afterwards (`-B`). Do not rebuild it without a measurement showing a gain. Two
  things learned on the way: an application cannot pin a process to a core on macOS, and the
  premise was a check-run artefact — check runs add `disable-renderer-backgrounding` (`index.ts`),
  which is why every renderer read priority 47 there; with the production switches Chromium
  backgrounds renderers itself (an occluded window had all of them at 4). Kept: the ad blocker's
  engine build, a utility process started a second after launch, runs in the background band
  (`main/lowPriority.ts`, `lowerPriority`).
- **Two fingers sideways at the edge of a page go back and forward** (macOS, browser tabs only;
  asked for: fingers left to right is back, right to left is forward). Electron has no history
  swipe — Chrome's lives in its Cocoa layer, not in content — so it is a page-side preload
  (`preload/swipe.ts`, registered on the tabs' session by `main/swipeNavigation.ts`, every frame)
  reading trackpad `wheel` events. Rules, each with its reason:
  - **Decided when the gesture starts**, on its first clearly horizontal movement (|x| ≥ 2|y|):
    a history swipe only when nothing under the pointer — the composed path, then the document's
    scroller, `direction: rtl` counted — can still scroll that way. A page that was scrolling and
    reaches its edge mid-gesture does not navigate, as in Safari.
  - **The direction follows the fingers**: natural scrolling (`com.apple.swipescrolldirection`)
    makes a swipe to the right a scroll to the left. Both it and "Swipe between pages"
    (`AppleEnableSwipeNavigateWithScrolls`) are read as strings — a boolean read answers `false`
    for a key never written, and both are on when unset.
  - **A page that handles the gesture itself keeps it** (asked for: "if the page rebinds it, do
    what the page does"). `defaultPrevented` is not enough: Chrome ignores the cancel of a wheel
    listener on `window`, `document` or `body` registered without `passive: false` (its passive
    intervention), so the page believes it took the swipe while nothing says so. A hook in the
    page's own world, run before its first script (`webFrame.executeJavaScript`), wraps
    `Event.prototype.preventDefault` and the `returnValue` setter in a `Proxy` (its `toString` stays
    native) and reports every attempt on a trusted `wheel` / `mousewheel` event with a window
    `CustomEvent` carrying the event's `timeStamp`; one attempt anywhere in a gesture leaves the
    whole gesture to the page. The `timeStamp` is the match because the page's window and document
    listeners run before ours. A listener that only reads the wheel and cancels nothing navigates,
    as in Chrome. ⌃ (pinch), ⇧, an untrusted event and `overscroll-behavior-x` other than `auto` on
    the root leave it alone too.
  - **Our listener is on `<html>`, never on `window`**: Blink calls a target's legacy `mousewheel`
    listeners only when that target has no `wheel` listener, so ours on window switched off every
    page's `window.onmousewheel` (measured: never called). A page's `mousewheel` listener on
    `<html>` itself is the rare case left. Before `<html>` exists a `MutationObserver` waits for it.
  - **An arrow is pulled in from the edge** (a closed shadow root over the page, built from nodes
    since a page requiring Trusted Types refuses `innerHTML`), blue at the threshold (150 px of
    overscroll); crossing it navigates at once, one step per gesture (a gap of 220 ms ends one;
    main ignores a second request within 700 ms, several frames may send it). Released short of
    it, nothing happens.
  - **Three-finger "Swipe between pages" is not handled**: the window's `swipe` event fires
    wherever the pointer is, over the chat as well.
  - Testing it: CDP `Input.dispatchMouseEvent` `mouseWheel` gives trusted events. A test page
    must navigate with `userGesture: true`, or Chromium marks the entry skippable and Back has
    nowhere to go (measured).
- **The spinner and Reload/Stop follow loading with a lag** (`syncLoading` in `browserTabs.ts`;
  asked for: they blinked on pages that load in bursts). `isLoading()` counts every frame's loads,
  so a page that reloads an ad or a widget iframe flips it many times a second. The state sent as
  `loading` (the tab's spinner, the page's and the sidebar card's Reload/Stop, the mini window) is
  smoothed in main, so every consumer agrees: a state shown stays at least 700 ms
  (`loadingDwellMs`), and a load that is not the page's own main-frame navigation must last 500 ms
  (`loadingDelayMs`) before the spinner comes on. A navigation shows it at once. Two traps:
  `did-start-loading` does not fire for a navigation begun while a frame is already loading (the
  state never left "loading"), so the navigation itself calls `syncLoading`; and `syncLoading` posts
  the state when it changes it, or the spinner waited for the next unrelated update (measured: it
  came on only at the commit, 1.5 s late). Measured on a page adding an iframe every 300 ms: before,
  the spinner flipped with every frame; now it stays off, and a slow navigation shows it 4 ms after
  it starts.
- **Back and forward show the page at once, from a picture** (asked for: "very fast back and
  forward"). `main/snapshotStore.ts` (leaf, tested) keeps the pictures; `browserTabs.ts`
  (`keepPicture`, `step`, the cover) takes and shows them. Every route goes through `step`: the
  page's Back/Forward buttons, the context menu, the swipe (`historyStep`).
  - **Chromium's back/forward cache cannot be had**: Electron's `WebContentsDelegate` answers no to
    `IsBackForwardCacheSupported`, so every page reports `BackForwardCacheDisabledForDelegate`
    (CDP `Page.backForwardCacheNotUsed`; `notRestoredReasons` reads `masked`), and
    `--enable-features=BackForwardCache` changes nothing (measured on Electron 45). Going back
    reloads the page; until it draws, the tab shows the picture taken of it.
  - **The cover** is one sandboxed `WebContentsView` per window, a `data:` page holding an `<img>`.
    It is put over the tab with the tab's bounds, the history step is made under it, and it goes
    after the page's `did-finish-load` plus two animation frames (or `did-stop-loading`, a failed
    load, `will-prevent-unload`, a same-document step, at most 3 s). A press, a wheel or a key on it
    takes it down at once: the user wants the page, not the picture. Measured: covered 9–20 ms after
    Back, red `/a` picture on screen while an 800 ms page loads.
  - **The cover is parked, never hidden**: a hidden view's renderer draws no frames, so a picture
    set in it never finished `decode()` (the 250 ms fallback fired every time). It waits as a
    transparent 1×1 view at the window's corner, under the other child views
    (`addChildView(cover, 0)`), and `decode()` then answers in 3–7 ms. Transparent because a
    `BrowserWindow`'s child views sit above its own page: a white pixel would show in full screen,
    where no rounded corner clips it. **Checks that count visible views leave out `data:` views.**
  - **When pictures are taken**: 600 ms after a page stops loading, 700 ms after the last wheel,
    mouse-up or key-up, at a mouse-down (a link about to be followed; at most every 300 ms), and as
    the page is left (`did-start-navigation`, and in `step` while the cover goes up — a capture
    reads the tab's own surface, not the views over it). **The picture on leaving is usually too
    late**: a fast next page commits ~12 ms after the capture is asked, and a frame that late may be
    the next page's, so it is dropped unless the commit came 25 ms or more after the ask. Only a tab
    shown here (not a mini window, not full screen, not behind an overlay) is pictured, and a JPEG at
    78 costs 5–11 ms to encode.
  - **A picture belongs to one history entry**: keyed by tab and index, checked against the
    entry's address. During a back or forward the active index moves before the address does, so a
    picture is taken only when `getEntryAtIndex(index).url` is the page's own address (otherwise the
    page being left was stored under the entry being gone to — measured).
  - **What is dropped** (`prune` on every commit): entries more than 5 steps from the active one,
    entries the history no longer has (a new page after going back), an address that changed,
    pictures over 10 minutes old, and past 96 MB for all tabs the least recently used; all of a tab's
    when it closes.
  - **No cover within one document**: a single-page app's own history (pushState) redraws at once,
    and no load would ever take the cover down. Each entry records the document it was made in
    (`docs`, a counter bumped on every `did-navigate`, kept for `did-navigate-in-page`); a step
    between two entries of one document gets no cover. Measured: SPA Back with no cover, leaving
    the app covered.
  - **Known and left**: the picture shows the scroll position of its last capture, so a scroll
    followed by a click within 700 ms on a fast link brings back the page where the click was only
    if the mouse-down picture landed (it usually does); otherwise the page jumps once it draws.
    Captures fail while the screen is locked ("Current display surface not available") — no picture
    then, a plain reload.
- **The title bar's address and a page's address bar suggest as the New Tab box does**
  (`addressSuggest.ts`, asked for): the site completed inline (Tab or → takes it) and a list
  under the field of matching open tabs, bookmarks and history (`addressCandidates` in `main.ts`,
  the box's own source; handed to `browserPanel.ts` through `setAddressCandidates` and to
  `addressBar.ts` through its host, both to avoid an import cycle). **Nothing in the list is chosen until
  an arrow key picks a row**, so Enter still opens what the field holds and a search stays a
  search (#397's rule in the root file). A chosen open tab is switched to rather than loaded
  again. The keys are taken in the capture phase, ahead of the field's own Enter and Escape; the
  first Escape closes only the list. The list is an overlay (`trackOverlay`): the page under
  it is a picture while it is open.
- **Every suggestion row starts with one 16 px icon slot** (`renderer/src/suggestIcon.ts`, asked
  for: "icons at the start where there are some, otherwise an indent, so the text looks right"):
  the New Tab box, an address field's list, the palette and the chat's questions. A site's icon,
  a file icon or a codicon, or the slot left empty; a site's icon that fails to load gives way to
  its codicon (browser, bookmark, history). In a chat question the slot is reserved only when some
  item has an icon, and that icon is the label's leading `$(name)`, drawn as VS Code draws a
  QuickPick (`shared/quickPickLabel.ts`, under `npm test`; a search matches the words, not the
  icon names). The New Tab box's rows put their text where the field's text starts (45 px).
  **History has its sites' icons** (`recordFavicon` in `history.ts`): the icon a tab shows is drawn
  again at 32 px as a PNG and kept by origin in `localStorage` `hoverdeck.favicons`, the newest
  200, so a page no tab shows any more is still suggested with its icon; bookmarks without an icon
  of their own take it too. Clearing the browsing history clears them.
- **Files mode is the same sidebar** (⇧⌘E, the right half of the row at its top): the Explorer replaces the tabs.
  The address stays in the title bar.
- **`package:mac` makes a bundle that holds everything it runs** (`scripts/package-mac.mjs`),
  unlike `bundle:dev`, which links to this folder. `Contents/Resources/app` is the application —
  `out/`, `resources/` and only the packages main requires at run time (node-pty with its macOS
  prebuilds, iconv-lite, vscode-uri, `@xterm/headless`, with their dependencies; everything else is
  bundled) — and `Contents/Resources` itself carries the extension's files the chat reads, because
  `extensionRoot()` is the app folder's parent: the extension's `package.json`, `media/` (its
  `chat.js` is the extension's build: `npm run compile` at the root first), `bin/` (the voice
  helper), `NEWS*.md`. One architecture, the machine's (Electron's own download). Signed ad hoc, so
  it opens on the Mac that built it; downloaded elsewhere it is quarantined and called damaged until
  `xattr -cr`. A Developer ID and notarization are not done (the keychain here has an Apple
  Development certificate only, which cannot be notarized). **The released application is named
  HoverDeck-Studio** (asked for): the bundle, the disk image and its volume, the menu bar
  (`app.name` is the `productName` written into the bundle's `app/package.json`), the bundle id
  `io.hoverdeck.studio`. That name is also its profile's — `~/Library/Application
  Support/HoverDeck-Studio`, apart from `npm run dev`'s `HoverDeck` — so the two run side by side
  and the installed one starts with no projects or conversations of the development copy's. Checked by running a copy outside the repository: the window,
  the chat drawn from the package's `media/`, a shell from its node-pty.
- **No activity bar** (removed on request; there was one left of the sidebar, as VS Code's). The
  sidebar's top row (`.side-nav`, in both zones) is the zone switch, two halves: Tabs, with a badge
  counting today's rows (the loose ones included), and Explorer. A zone icon only switches the
  zone; it no longer hides the sidebar, since it lives inside it (⌘B hides and shows it). The
  page's buttons and address, once in this row and a card under it, are in the title bar. The zone buttons keep
  the `side-mode` class the older checks click. The sidebar sash measures the width from the
  sidebar's own left edge.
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
- **Several projects are open at once, chosen in the title bar's dropdown** (`projectBar.ts`; it was
  a strip of chips until 2026-12-27). Its button (`.project-current`) names the project in front and
  carries the sum of every project's marks, so one behind that waits for an answer is seen with the
  list closed. The list (`.project-menu`, over the left panel) has a row per folder
  (`.project-tab`), the one in front lit, the chat's
  marks on each (at work, unread, waiting, failed — computed in main from every state the provider
  posts, `groupStrip` over its tabs), a colour slot of the chat's palette (`projectColors`, chosen
  and kept in main's `workspaces.json`), × or a middle click to close, and Open Folder… under them;
  ↑ ↓ Enter Delete Escape work in it. With no project the button is Open Folder…. Main
  keeps the list (`Workspace.projects`, `open` / `active` in the store, at most 20) and the first
  window brings it back; Close Folder closes the project in front and its neighbour comes forward.
  - **The list stays in the document while closed** (`hidden`), its rows up to date: the checks read
    and click them there. It is an overlay while open (`trackOverlay`): with the panel hidden it is
    over a page.
  - **Its rows are not rebuilt while one is pressed or dragged** (#365): the click, or the `dragend`
    that ends the drag in every window, would be lost with the row. For the same reason the window
    losing the focus closes the list except during a drag.
  - **Before the button is the left panel's toggle** (`.project-tabs-sidebar`,
    `layout-sidebar-left`; asked for): it runs the `toggleSidebar` command, the same as ⌘B, and is
    `aria-pressed` while the sidebar is shown, read from `body.sidebar-hidden` by a
    `MutationObserver`. It stays when no project is open.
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
  a tab's context menu, the sidebar's included): a window of its own, centred, 70% of the
  screen's free area wide and 90% high (asked for), with a bar that is its drag handle — back, forward, reload or stop, the
  address (⌘L), and "Open as Tab" at the right. The page is the tab's own `WebContentsView`,
  moved, so nothing reloads; the tab stays one of `BrowserTabs`' (`Tab.mini`: placed by its window,
  skipped by freeze, obscure and DevTools) and the agents still see it. The renderer marks the
  panel detached before closing it, or its dispose would close the tab. "Open as Tab" moves the
  view back and sends `browser:opened` so the renderer adopts it as a tab; closing the window
  closes the tab. The bar is `mini.html` with a preload of its own (`preload/mini.ts`) offering
  only `hoverdeckMini`; it imports nothing of the application's but types, since a second preload
  sharing a value with the first is split into a chunk a sandboxed preload cannot load. The bar
  asks for the page's state again when it has loaded (`refresh`), or it starts empty.
  **The tab Open as Tab brings back is the one in front** (asked for). The renderer adds its panel
  active, and then lost it: `popIn` focuses the main window, macOS hands the keyboard back to the
  page that was on screen, and that page's `focus` (`Channel.Focused`) brought it to the front
  again over the new tab — the opener in the classic layout, the previous tab in the sidebar one.
  `BrowserTabs.poppingIn` holds back every other tab's `focus` for 2 s; once the renderer reports
  the popped-in tab active its page is given the keyboard, and the renderer choosing another tab
  after that ends the hold. Measured in both layouts (`/tmp/hd-probe/totab.mjs` shape: open two
  tabs, `window.open` from the first, click `.mini-to-tab`).
- **A link opens in a mini window; only ⌘T and New Tab make a browser tab** (asked for). A page's
  popup, `target=_blank` and ⌘-/middle-click (`setWindowOpenHandler`: the adopted page goes
  straight to `popOut`, a background disposition showing its window with `showInactive`), the
  page's context menu ("Open Link in Mini Window" first; "Open Link in New Tab" stays, as an
  explicit choice; "Search Google for …"), a terminal's ⌘-click and a Markdown preview's link
  (`browser.openMini`, `BrowserTabs.openInMini`, http and https only, else a tab as before), and a
  link clicked in the chat (`vscode.open` of an http address and `hoverdeck.show` with one, through
  `ShimHost.openBrowser(url, mini)`). Still tabs: the launcher, bookmarks, Duplicate, a restored
  layout, the chat's globe and the agents' `openBrowserTab` (their `browser_navigate` with a new
  tab). A popup in a mini window keeps `window.opener` (OAuth works), and a page in a mini window
  opening another link gets another mini window, each moved 28 px down and right of the ones
  already on that screen (six steps, then the centre again; down only as far as the free area
  allows, since at 90% high there is little room below). Checked in `check:browser` and
  `check:terminal`.
- **A mini window opened while a main window is in full screen is a plain window over it**
  (asked for: "70% wide and high, not the same kind of window"). macOS makes a window opened
  while the application is in full screen a full-screen window too — a tab of the full-screen
  one, by the default "Prefer tabs: in full screen" (`AppleWindowTabbingMode` unset) — and the
  mini window took the whole screen (measured: 1800×1130). It is then made with
  `fullscreenable: false` and `setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: true })`
  (full-screen auxiliary without joining every Space), so it shows at its own size over the full-screen
  window, on its Space (checked with `CGWindowListCopyWindowInfo`), and gets its full screen back
  500 ms after it shows. A unique `tabbingIdentifier` alone did not help, nor did
  `visibleOnFullScreen` alone. A maximized (zoomed) main window never had the problem.
  Measured by `/tmp`-style probes only, not in a check: a check cannot count on macOS letting a
  window behind the developer's go full screen.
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
    whole workbench** — title bar, sidebar, chat, tab strips, address bars, the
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
    attempt fails and the check fails at its first step: run it again with the screen free. Another
    application taking the foreground mid-run shows differently: "and the page still has the
    keyboard after it" fails with nothing focused and `isFocused()` false (2026-11-26, four runs in
    a row while the developer worked in another application; 35 of 35 earlier on the same build).
    The hint gives the keyboard back only to a focused window, on purpose.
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
- **Several windows, one chat core** (`main/chat/host.ts`). The MCP server, the browser controller,
  the git stand-in and the bridge to the tabs are made once, with the first window's chat, and
  ended with the last (`ChatCore`); every window has its own `ChatViewProvider` on them — the
  main window's with no identity (the extension's side bar), the others as the extension's
  panels with the window's key as their identity (`{ id: key, number }`), so each keeps its own
  open tabs (`openTabsKey.panel.<key>.project.<id>`) and the extension's static `_sharedServices`
  makes them share the agents and the sessions. The shim's host is a router (`routerHost`): what
  the chat asks goes to the focused window, else the last focused, else the main one; a file opens
  in the window whose project holds it; the keep-awake cup is every window's. **A conversation
  with no folder of its own follows its own window's folder**, not the router's:
  `provider._windowCwd` and `_tabHost.projectRoot` are replaced per provider with that window's
  `chatFolder`; without it a window's empty tab showed the project of whichever window was
  focused. A started conversation that followed the window is pinned to its folder on the next
  state. Details that each cost a run:
  - **The main window's chat starts first** when another window's does: its constructor
    restores the other windows' saved chats as pending panels (`_restorePendingPanels`), which
    those windows then claim (`_pendingPanels.get(key)`) instead of restoring their tabs twice.
    The extension now skips a pending panel whose identity is already live (a main window that
    came back while others stayed open).
  - **A window's chat outlives its last conversation**: `_keepWhenEmpty` (an extension field) keeps
    `closesEmptyPanel` from disposing a panel provider when its last tab moves out with a project.
  - **The frame is per window**: `index.html?w=<key>` (`ChatReload` carries the key, `ChatOpen`
    answers it, and the renderer loads the frame itself when the chat started before its page
    listened — a window a project moved into). Each window keeps its webview state under its own
    `localStorage` key (`hoverdeck.chat.webviewState.<key>`; `main` keeps the old one).
  - **The browser tabs are every window's, as one list** (`bridgeBrowserWindows`): one object per
    tab id, which finds its window each time it is asked, so a tab moved with its project is the
    same object; `closed` is ignored while another window still holds the id; `active` is the
    current window's.
  - **A window's chat closing while the application runs on hands over what it owns**
    (`outliveOwner` in chat/host.ts). The main window's provider is every other window's
    `_lifetimeOwner`, and the extension registers each chat tab with that owner (`_windows`), whose
    dispose disposes them all: closing the main window by hand on macOS (not a quit) closed the
    chat tabs of every other window and stopped their agents. Not at a quit, its `_windows` is
    emptied first, each other window's provider becomes its own owner (which keeps its saved panels
    at the next quit: the extension reads `owner._shuttingDown`), and each chat tab's provider is
    owned by the chat of the window holding the tab.
  - **At the quit the panels are kept, on a window closed they are forgotten**: the surface's
    dispose sets `_shuttingDown` on the provider and its owner when `quitting()` (index.ts) says
    so. A quit an unsaved file held up is not a quit.
- **A project moves between windows with what is running in it** (`moveProject` in `index.ts` and
  `main.ts`, `moveProjectChats` in `chat/host.ts`). From the context menu of its row in the dropdown (Move to New Window,
  Move to Main Window, Move to <window>), by dragging the row out of the window and letting go
  over the desktop (a new window there, its top at the point, kept on the screen), or onto another
  window's title bar, whose list opens under the drag: let go of between its rows it goes in that
  place, anywhere else on the title bar at the end (`requestMove(folder, from, at)` →
  `WorkspaceMoveRequest` with `{ kind: 'window', key, at }`, so the source settles its unsaved files
  first; main puts it at `at` with `insertProject` before `open`, which keeps a listed project where
  it is). **The title bar is the system's handle for moving the window** (`-webkit-app-region:
  drag`), and such a region gets no drag events at all, so a project from another window could only
  land on a control. While one is dragged, its window tells main (`dragProject`) and main
  tells every window (`WorkspaceProjectDrag`): their title bars stop being handles
  (`body.project-dragging`) and all of it takes the drop, the address included (whose field
  would otherwise take the folder's path as text), the dropdown lit while a foreign project is over
  it (`.drop-target`). A list opened by the drag closes with it. The broadcast also stands in for the drag's data where the target cannot
  read it; a drag that never reports its end lets go after a minute. A project lives in one
  window only (`Workspace.holder`: opening a folder another window holds brings that window
  forward). The steps, in order:
  1. The source renderer settles the project's unsaved editors, serializes its layout with every
     page as `{ adopted: true }`, lists its pages and shells, and marks its workbench `leaving`, so
     dropping it does not save a layout over the one the target now owns (the layouts are in the
     one `localStorage` all windows share, by folder).
  2. Main points the project's chat tabs (by identity, in the layout) at the target window
     (`handOverChatTabs`) before anything else can close the source: a window left with no project
     closes, and its chat's dispose closes every chat tab still on it — the target's `restorePanel`
     then found nothing, and the tab and its agents were gone. Main `release`s each page (`BrowserTabs.release`: the view leaves the window, no `closed`
     event; the target `take`s it) and each shell (`Terminals.release`/`take`: one `TerminalHost`
     for all windows, output routed by tab id; the target's `create` for that id answers with the
     replay of what was printed, then live output), and hands the layout to the target
     (`handOver`; the target's state says `handover`, its renderer takes it before making the
     workbench and writes it where `restoreLayout` reads).
  3. The project's conversations move to the target window's chat, live (`_moveTabInto`), with the
     draft read from the page (`_readTabDraft`; the mirrored `_savedDrafts` lags). Empty ones with
     nothing written stay and follow the source to its next project; the source's next switch
     pins nothing (`leftFolder`). The move waits for agent detection to end: the extension refuses
     to move a tab while it runs, and it runs as every chat starts and again when the folder the
     chat sees changes — which a window coming forward does. So the wait is the last await, after
     the drafts are read, and every tab moves in the same turn (it failed one run in two when the
     wait came first). Neither chat pulls its window to
     a conversation's project for three seconds (`quietUntil`).
  4. The source closes the project; the target opens it and comes forward. A window other than the
     main one left with no project closes. A window closed by hand moves its started conversations
     to the main window's chat, behind the one in front there (`releaseWindowChats`).
  The other windows are stored in `workspaces.json` `windows` (key, projects, the one in front,
  bounds) and come back at the start; the main window keeps the top-level `open` / `active`.
  Not yet: dragging a single editor or page tab to another window; a drag across windows checked
  with a real pointer (the check sends DOM drag events: CDP has no drag between windows).
- **A conversation or a chat terminal can be a tab of the workbench** (asked for: "move it to the
  shared tabs and back, by the menu and by dragging, only chat tabs and chat terminals"). It is the
  extension's own "Move to a new tab": the shim's `createWebviewPanel` (`ShimHost.createPanel`)
  makes a chat tab (`createChatPanel` in `chat/host.ts`), a `ChatWebview` with `panel` set whose
  page is `index.html?w=<key>`, drawn by the renderer's `chatTab` dockview component
  (`chatTabPanel.ts`). The extension's panel provider runs behind it, its tabs and terminals live;
  its conversations keep the window's folder (`adoptPanelProvider` replaces `_windowCwd` /
  `projectRoot` as for a window's chat). Each part was a decision:
  - **Messages are routed by key** (`ChatPanelFromView` / `ChatPanelToView` carry it), only for a
    tab whose `view.contents` is the sender; the side chat keeps its own channels.
  - **The tab is named after what is in front in it** (the terminal, else the conversation),
    from every state it posts (`onState` → `panelTitle`), not the provider's "HoverDeck #3".
  - **A saved layout keeps the provider's identity**, which main sends once the provider has bound
    the panel (`panelIdentity`). After a restart, a reload of the window's page, or the project
    moving to another window (`detach` in `moveProject`, so the leaving workbench does not close
    it), the component asks `restorePanel(identity)`: a live tab is handed to the asking window
    (`view.contents` changes), a pending one (kept at the quit, `_shuttingDown`) is bound with
    `_bindPanel`, anything else closes the panel.
  - **Closing the tab is closing the editor in VS Code**: its conversations end and are saved;
    the window closing closes its chat tabs (kept for the next start at a quit).
  - **Back**: the chat tab's own strip menu ("Move to HoverDeck (sidebar)", "Return to main
    window" for a terminal), or dragging the tab (its dockview tab, or its row in the sidebar,
    which is draggable for chat tabs only) onto the drop zone that then covers the side chat
    (`chatTabDnd.ts`, `returnChatPanel`): every conversation and terminal moves there, the empty
    conversation a terminal was given beside it excepted, and the emptied tab closes.
  - **Out by dragging**: a conversation or terminal dragged from any chat's strip and let go of
    over the left panel (the sidebar) or the workbench. **Chromium never delivers that drop to the
    application's page**: the chat's frame is another origin in a process of its own, and a drag
    may land only in frames of the process it began in (`IsValidDragTarget` in content's
    `WebContentsView`), so the page gets no `dragover` and no `drop` — a check with synthetic
    `DragEvent`s passes while a real mouse does nothing. So the chat says when the drag begins
    (`beginTabDrag` / `beginTerminalDrag` → `chatDrag`: the pages become pictures, both places are
    marked) and when it ends, with whether anything took it (`endTabDrag`, from its `dropEffect`).
    Untaken, main reads the system's pointer (`screen.getCursorScreenPoint`, a check sets
    `__hoverdeckPointer`), turns it into the window's coordinates and sends `chatDragEnd`; the
    page makes it a chat tab if that point is over the sidebar or the workbench
    (`chatDragEnded`). Between two chat frames (the side chat and a chat tab, one origin, one
    process) the chat's own drop works and is untouched. The other way, a chat tab's row in the
    sidebar or its dockview tab, starts in the application's page, so the drop zone it shows over
    the side chat is a real drop target. The out-drop carries the chat's own `{ source, id,
    token }`; main checks the token against the chat it names (`detachFromChat`) and waits for
    agent detection to end first (a conversation does not move meanwhile).
  - **The frame's messages wait for its `load`**: the page says `ready` while it runs, before
    `load`, and main's answers came first and were dropped — a draft handed over is said once.
    Both the side chat and a chat tab keep them until then.
  - Not yet: "Move to a new window" from the chat's menu (it says VS Code does not support it);
    dragging a whole chat tab into another window.
- **The chat is shown at first and hidden by ⌥⌘B** (`localStorage` `hoverdeck.chat`, width 280–900);
  the classic layout of the older checks starts with it hidden, so they spawn no agent CLI.
- **The chat stands on the content's right or on its left** (`ChatPanel.setSide`, kept in
  `hoverdeck.chat` as `side` with the width; right by default). Left means after the sidebar and
  before the workbench — sidebar, chat, content — so the tab list stays at the
  window's edge. It is chosen from the toggle's context menu in the title bar ("Chat on the
  Left / Right") or the palette ("View: Move Chat to the Left / Right of the Content"); the
  toggle's icon follows (`layout-sidebar-left` / `-right`). Only CSS `order` changes
  (`body.chat-left`); the DOM stays, so the frame is not reloaded and the conversation goes on.
  The sash is on the chat's edge towards the content, so on the left it measures from the chat's
  own left edge, not the window's. Choosing a side shows the chat. The title bar's chat buttons
  stay in the top right corner either way. `check:chat` moves it, drags the sash, checks the
  pages moved with the content, and that the side survives a restart.
- **The application icon is the VS Code extension's, `../media/icon.png`, never a copy kept
  here** (`scripts/prepare-icons.mjs` at `predev` / `prebuild`, into the gitignored `resources/`;
  `main/appIcon.ts`). Three outputs, each for one reader:
  - `icon.png` as is, for a window's `icon` on Windows and Linux (macOS ignores that option);
  - `icon-macos.png`, the artwork at 824 of 1024 px on a transparent canvas — Apple's icon grid;
    the extension's icon fills its square edge to edge and looked a size too large in the Dock —
    which `app.dock.setIcon` shows (a fallback: the bundle's own icon is replaced too, below);
  - `icon.icns` from that, which `scripts/dev-bundle.mjs` and `scripts/brand-electron.mjs` write
    over the bundle's `electron.icns` (the name `CFBundleIconFile` already gives) before signing
    again.
- **The stock `Electron.app` in `node_modules` is named HoverDeck** (`scripts/brand-electron.mjs`,
  after prepare-icons at `predev` / `prebuild`). macOS names an application by its bundle: the
  bold name in the menu bar, the Dock's label, ⌘Tab and Force Quit read `CFBundleName` /
  `CFBundleDisplayName`, which said "Electron" in `npm run dev` and the checks although `app.name`,
  the first menu and every window title already said HoverDeck (`productName`). The script sets
  both names and the icon, signs the bundle again ad hoc (the plist edit breaks the seal) and runs
  `lsregister -f`; the executable keeps its name, so the helpers are still found. It does nothing
  once done, and `npm install` puts the stock bundle back until the next `predev`. The dev bundle
  is named HoverDeck too; only its file name (`HoverDeck Dev.app`) and its id
  (`io.hoverdeck.desktop.dev`) say Dev.
  `sips` and `iconutil` come with macOS; elsewhere only `icon.png` is made. The packaged app
  (step 9) has to carry `resources/` (`extraResources`), or `windowIcon` finds nothing.
- **The UI is plain TypeScript and DOM**, like `preview-src/chat.ts`, so modules from the
  extension's webview can be reused without a framework in between.

- **The Process Explorer reads the process table, not Electron alone** (`main/metrics.ts`,
  `renderer/src/metricsPanel.ts`; Developer: Open Process Explorer, View → Process Explorer). One
  `ps -axo pid=,ppid=,pri=,nice=,rss=,time=,comm=` per snapshot gives the tree under main —
  Electron's helpers and everything the application started (terminal shells, agent CLIs and their
  commands) — and `app.getAppMetrics()` names Electron's own (GPU, services, which renderer is the
  workbench, a page, DevTools, the chat's frame). Each part was a measurement first:
  - **Electron's `cpu.percentCPUUsage` is a share of the whole machine**, not of one core: a spinning
    worker read 10.0 on ten cores where `ps` read 99. CPU % is therefore taken from `ps`'s cumulative
    time between two snapshots for every row, one core being 100 % as in Activity Monitor; Electron's
    figure, times the core count, is the fallback where there is no table (Windows, flat list).
  - **`monitorEventLoopDelay` records each tick with its own interval in it**: an idle loop at a 10 ms
    resolution read p50 12 ms. The lag shown is what is over the resolution.
  - **macOS QoS is read from `ps`'s `pri`** (`qosOf`): ≤ 4 background (efficiency cores only), ≤ 20
    utility, ≤ 37 default, above that interactive; the application's processes are 46–47, a terminal
    shell 31. `taskpolicy -b -p <pid>` moves an existing process to background; Node's `setPriority`
    sets only nice. Nothing is moved yet.
  - **A hidden page is throttled, not deprioritised**: a page behind another tab ran its spinning
    `setInterval` at about 5 % instead of 59 %, and kept priority 47 — so did a minimised window. A
    worker in a hidden page is not throttled at all (the check's busy page is one for that reason).
    **Measured in a check run**, which adds `disable-renderer-backgrounding`: with the production
    switches Chromium does lower renderers (an occluded window had all of them at 4), so the
    priority half of this line may not hold outside the checks.
  - **The terminal's PTY wrapper passes `pid` through** (`defaultLoader` in `src/terminal/terminalHost.ts`,
    `TerminalSession.pid`): without it a workbench terminal's shell read as an unknown `zsh`.
  - The snapshot's own `ps` and `sysctl` are left out of the tree. It is drawn only while its tab is
    in front, every 2 s; nothing in it acts on a process. Restoring a layout does not bring it back in
    front: the tab is there, the page restored beside it is active.

- **Chrome extensions come from the Chrome Web Store, installed the way Chrome installs them**
  (`main/extensions.ts`; the leaves `crx.ts`, `zipRead.ts`, `webStore.ts`,
  `extensionManifest.ts` under `npm test`). Asked for: "install plugins from the Chrome Web Store
  and have them work in our browser". Each part, with its reason:
  - **The store's own protocol is not imitated.** Its "Add to Chrome" button calls
    `chrome.webstorePrivate`, which exists only in Google Chrome, and no script of ours goes into the
    store's page to fake it. Instead a store page about one extension
    (`chromewebstore.google.com/detail/…/<id>`, `webStoreId`) gets a bar in its panel
    (`offerStoreExtension` in browserTabs.ts, the `prompts.ts` bar): "Add to HoverDeck", or "Check for
    Update" when installed. The store is a single-page application, so the bar follows
    `did-navigate-in-page` too. The palette has Extensions: Manage Extensions, Add from the Chrome Web
    Store… (an id or a store address), Open the Chrome Web Store, Check for Updates
    (`renderer/src/extensionCommands.ts`, drawn with `askQuestion`).
  - **Downloading is Chrome's update service** (`updateService`): one GET answers gupdate XML with the
    version, the CRX's address and its sha256 (measured 2026-11-26). The address must be Google's
    (`isStoreDownload`), the file's sha256 must match, and the version inside must be the one announced.
  - **The CRX3 is verified as Chromium does** (`parseCrx`): the header's `crx_id` must be the id asked
    for, one proof's key must hash to it, and *every* proof present must verify — a store CRX carries a
    second, Google-signed proof, and it verifies (checked on React Developer Tools 8.0.0). Google's
    publisher key itself is not pinned. CRX2 is refused.
  - **The zip is unpacked by our own reader** (`readZip`): no Zip64, no encryption, no symbolic links,
    no name that is absolute, has `..`, a backslash or a drive, no name twice (case-insensitively), at
    most 20 000 entries and 512 MB; each entry's CRC is checked. Files are created with `wx`.
  - **The developer key is put back into `manifest.json`** (`manifestWithKey`). The store strips `key`,
    and Chromium names an unpacked extension by a hash of its folder; without the key the id would
    change with every version folder, and with it the extension's storage. `load` refuses an extension
    that comes up under another id. The manifest is read with comments and trailing commas allowed
    (`stripJsonComments`), as Chrome reads it.
  - **On disk**: `userData/extensions/extensions.json` (written to a temporary file and renamed) and
    `<id>/<version>/`; a new version is unpacked into `<id>/.unpack-<uuid>` and renamed into place,
    then the old folders go. An unreadable `extensions.json` is kept aside, never written over.
  - **Loaded before any window is made** (`startExtensions` in index.ts): Electron forgets extensions
    between runs, and content scripts apply only to pages loaded after their extension. Updates are
    looked for 60 s after start and every 5 h; one operation per extension at a time (`exclusive`).
  - **Removing clears its data** (`clearStorageData({ origin: 'chrome-extension://<id>' })`) after a
    native question. Install and remove ask natively (`confirm`, which the checks answer through
    `__hoverdeckAnswers`, as `Workspace.ask`); the install question lists what it may do
    (`describeAccess`).
  - **An installed extension's own pages open in a tab** (`resolveTabInput`: `chrome-extension://` only
    for an installed, enabled id), and such a page may navigate within its own extension
    (`sameExtension` in `will-navigate`): an options page, or a page `chrome.tabs.create` opens.
  - **What Electron 45 gives an extension, measured in Dark Reader's service worker**: `action` (badge,
    popup, `openPopup` — but nothing draws it), `alarms`, `i18n`, `management` (self only),
    `permissions`, `runtime`, `scripting`, `storage` (local, sync, session), `tabs` (`query`, `get`,
    `update`, `reload`, `sendMessage`, zoom; events) — and `chrome.tabs.query` sees our tabs, the active
    one included. Missing: `tabs.create`, `windows`, `contextMenus`, `notifications`, `cookies`,
    `declarativeNetRequest`, `fontSettings`, `chrome.extension.isAllowedFileSchemeAccess`, and more —
    most of them now provided by HoverDeck (below). Chromium names an unknown permission in a process
    warning (`ExtensionLoadWarning`); the store reads it.
  - **What works, measured** (`check:extensions`, live store, 2026-11-26): Dark Reader installs from
    its store page, its content script and service worker darken a local page, its toolbar button
    shows its icon and a badge its worker sets, its popup opens in a bubble and shows the tab in
    front, and it comes back after a restart under the store's id, with its menu items and the
    optional permission it was granted. In a fresh profile in the EU, Google's consent page comes
    first (a redirect from the store's address); the check declines it.
- **What Electron lacks is provided by HoverDeck itself** (`main/extensionApi.ts`, `ExtensionHost`;
  the page side `preload/extension.ts`). Each part, with its reason:
  - **A preload in every extension context, of two kinds**, registered with
    `session.registerPreloadScript` before any extension loads (`startExtensionHost` runs before
    `extensions.start()`, or the workers started at load would have no polyfills):
    `service-worker`, and `frame` for `chrome-extension://*/*` pages (popup, options). It installs
    the missing `chrome.*` members in the extension's own world (`contextBridge.executeInMainWorld`)
    and talks to main over `hoverdeck-ext:call`: a worker through `ServiceWorkerMain.ipc.handle`
    (wired on `running-status-changed`, only for a scope `chrome-extension://<active id>/`), a frame
    through `ipcMain.handle`, accepted only from the tabs' session and a sender frame on an active
    extension's origin. Main names the caller from that, never from what the page sends.
  - **A service-worker preload has no `location`** of its own (nor `registration`): it tells an
    extension's worker apart by asking the worker's own world (`executeInMainWorld(() =>
    location.href)`). Reading `location` in the preload's world installed nothing in any worker.
  - **Chromium installs some of its bindings on `chrome` after the preload has run** —
    `chrome.action` in a service worker (measured, Electron 45): a plain property of ours was
    written over, and the badge and icon calls went to Electron's own state, which nothing draws. A
    namespace we replace is therefore a non-configurable accessor that keeps ours (`replace`), and
    its members also go onto a native object already there. Members of a namespace that stays
    (`chrome.tabs.create` on Electron's `tabs`) are plain `defineProperty`s.
  - **Chromium 142 also gives an extension `browser`, a second object beside `chrome`**: it shares
    the namespaces it has (`browser.tabs === chrome.tabs`) and lacks every one added to `chrome`
    afterwards. webextension-polyfill uses a native `browser` when there is one, so AdBlock's
    worker read `browser.webNavigation` as undefined and stopped at its top level (registration
    status 15). Every namespace the preload adds or replaces is mirrored onto `browser` as an
    accessor to `chrome`'s.
  - **`webNavigation` comes from the tab's own events** (`watchNavigation`): `did-start-navigation`
    → `onBeforeNavigate`, `did-frame-navigate` → `onCommitted`, `dom-ready` (main frame) →
    `onDOMContentLoaded`, `did-frame-finish-load` → `onCompleted`, `did-fail-load` →
    `onErrorOccurred`, `did-navigate-in-page` → `onHistoryStateUpdated` or
    `onReferenceFragmentUpdated`. Frame 0 is the main frame, others their `frameTreeNodeId`. Sent
    only to an extension holding the permission that added a listener for that event
    (`events.listen`, remembered per extension), its worker woken if it sleeps.
  - **iCloud Passwords installs and cannot work until HoverDeck is signed for it.** Its native host,
    Apple's `PasswordManagerBrowserExtensionHelper`, carries a parent launch constraint (decoded from
    its signature, 2026-11-26): its parent must either hold the entitlement
    `com.apple.developer.web-browser.public-key-credential` (a managed capability Apple grants to
    browser developers on request, "Web Browser Public Key Credential Requests"), or be one of about
    35 browsers named by signing identifier and team — Chrome, Edge, Firefox, Arc and Dia, Brave,
    Vivaldi, Opera, Yandex, Comet, ChatGPT Atlas, Zen and others. Anything else gets `SIGKILL` 1 ms
    after the spawn, before the helper runs (measured from Node). An ad hoc signed HoverDeck is
    neither, so native messaging is not built yet; the route is a Developer ID build with that
    entitlement and a provisioning profile, notarized (step 9). An earlier reading of this entry
    named Chrome and Edge alone, from a `strings` grep: decode a launch constraint (the `0xfade8181`
    blobs, slots 8 and 9 of the code signature; `openssl asn1parse`) before concluding from it.
  - **`declarativeNetRequest` is enforced by HoverDeck** (`main/dnr.ts`, the engine, a leaf under
    test; `main/dnrHost.ts`, the rules and the hooks; the API object replaced in the preload).
    Electron exposes the API and applies none of it: a static rule blocking `||example.org^` let the
    request through, and AdBlock 6.55 installed, ran, and blocked nothing (measured, Electron 45).
    Each part, with its reason:
    - **The engine follows Chrome's documented rules**: `urlFilter` syntax (`||`, `|`, `*`, `^`),
      `regexFilter`, request and initiator domains (subdomains included; `domains` and
      `excludedDomains` as their old names), resource types (none given means every type but
      `main_frame`), methods, `domainType`, session `tabIds`; the highest priority wins, ties by
      allow, allowAllRequests, block, upgradeScheme, redirect; `modifyHeaders` above every allow,
      highest first, a header once set or removed left alone by lower rules. Validation answers
      with Chrome's sentences (AdBlock matches on "The set of enabled rulesets exceeds the rule
      count limit").
    - **An index, not a scan**: each `urlFilter` is filed under one token it must contain whole (a
      run of `[a-z0-9%]` bounded on both sides in the pattern, the rarest so far), a request looks
      up its URL's tokens. AdBlock's 60 035 default rules: 73 ms to read, 27 ms to index, about
      15 µs per request (2026-11-27). The stamp that skips a rule already tested is one counter
      for every index, because compiled static rules are shared by the index before a change and
      the one after it.
    - **A frame's `allowAllRequests`** is judged per document when a request comes from it: each
      frame up the chain is matched as its navigation was (`main_frame` or `sub_frame`, initiated
      by its parent), cached per frame and document. Electron's `details.frame` for a `subFrame`
      request was taken as `frame.parent ?? frame`; `check:dnr` passes with it.
    - **A redirect to `data:` is served from `hoverdeck-dnr://data/<hash>`**: Chromium refuses a
      redirect to `data:` as unsafe (`net::ERR_UNSAFE_REDIRECT`, measured); a custom scheme is not
      on its list. The scheme is privileged (`dataSchemePrivileges` in `main/dataRedirect.ts`,
      registered in `index.ts`, with `bypassCSP`) and handled on the tabs' session only, shared with
      the built-in ad blocker. AdBlock's 373 redirect rules all name `data:` URLs. `extensionPath`
      redirects to a web-accessible file work as they are.
    - **The scheme is handled when the session is set up (`serveDataRedirects`), never lazily inside
      the `webRequest` callback that redirects**: a frame's loaders for a custom scheme are made when
      its document loads, so a handler registered by the first redirect is not used by the page
      that asked — measured: the redirected script never arrived, and `check:dnr` failed on it.
    - **Electron keeps one listener per `webRequest` event of a session** and a second registration
      replaces the first, so every hook goes through `main/netHooks.ts` (the sign-in user agent of
      `browserTabs.ts` included); a listener is registered only while a hook wants it. The rules'
      hooks cover `http`, `https`, `ws`, `wss`; a request an extension's page or worker makes is
      left alone.
    - **State**: static rulesets as the manifest enables them, the enabled set and switched-off
      rules kept until the extension updates; dynamic rules kept across restarts and updates;
      session rules in memory. On disk `userData/extensions/<id>/dnr.json`, beside its versions;
      the update's cleanup keeps `*.json` there.
    - **Approximations**: `domainType` compares registrable domains by a heuristic (two labels, three
      under a short second level of a country code), not the public suffix list; a rule with a
      `responseHeaders` condition never matches; `getMatchedRules` answers from the last five
      minutes kept in memory; `onRuleMatchedDebug` never fires; host access for
      `declarativeNetRequestWithHostAccess` and for redirects and header rules is the manifest's
      host permissions.
    - **A check that intercepts `https` with `protocol.handle` bypasses `webRequest`**: such a request
      is neither blocked nor given the sign-in header. `check-extensions.mjs` tests blocking first,
      then intercepts a host for element hiding (AdBlock leaves an IP address alone).
  - **A relative path is relative to the caller's own address** (`Caller.base`: the worker's
    `scriptURL`, the frame's URL), as in Chrome: Dark Reader's worker in `background/` calls
    `setIcon({ path: '../icons/…' })`, which resolved against the extension root found nothing.
    Icons, popups, `tabs.create` and notification icons resolve that way and must stay inside
    `chrome-extension://<id>/`.
  - **Tab ids are Electron's** (`webContents.id`, what Electron's own `tabs.query` answers), windows
    are `BrowserWindow.id`; `index` is the panel's place in the renderer's order. `tabs.onUpdated`
    and every tab object carry `url`, `title` and `favIconUrl` only when the extension may read
    that page (`tabs`, a host permission, or `activeTab` granted by a click on its button or menu
    item, dropped when the tab navigates).
  - **Provided**: `tabs` (create, update, remove, duplicate, highlight, move, discard, query with its
    filters, captureVisibleTab with a host permission or a grant), `windows` (get, getAll, create,
    update; `remove` refused: the window is the user's), `action` / `browserAction` / `pageAction`
    (badge, colours, title, popup, icon from a path or `ImageData`, enable, openPopup),
    `contextMenus` / `menus`, `notifications` (Electron's `Notification`), `cookies` (with the
    permission and a host permission for the address), `permissions`, `runtime.openOptionsPage`,
    `extension.isAllowedFileSchemeAccess` (false; Dark Reader's worker stopped on its absence and
    its popup stayed on "Loading, please wait"). `unavailable` in an extension's entry lists what
    Chromium did not know minus these.
  - **The toolbar** (`renderer/src/extensionBar.ts`): each enabled extension's button for the
    browser tab in front, in the title bar and in a page's address bar, a few buttons and a
    puzzle button with all of them. Icon, title, badge and its colours are kept per tab in main
    (`ActionState`, defaults from the manifest, a per-tab value over the global one, cleared on
    navigation), the icon sent as a 32 px data URL. Buttons are keyed, never rebuilt (#365).
  - **The popup is a frameless child window** under the button, right-aligned to it, sized from the
    page's preferred size (`enablePreferredSizeMode`, 25–800 × 25–600); it closes on blur and Esc,
    and its `window.open` opens tabs. Not a view over the page: a view would freeze the page under
    it and take pointer events in its rectangle.
  - **Context menu items** go into the page's native menu, grouped under the extension's name when
    it has more than one, `%s` filled with the selection; a click grants `activeTab` and wakes the
    worker if it sleeps (`startWorkerForScope`) before `contextMenus.onClicked`. Items are kept in
    `userData/extensions/menus.json`, as Chrome keeps them across restarts, and a `create` with an
    existing id replaces it rather than failing (extensions that create their menu at every start).
  - **A namespace HoverDeck provides is gated on its permission in main, not in the preload**
    (`run` in extensionApi.ts): the preload installs `contextMenus` and `notifications` for every
    extension, and their calls once worked without the permission — an extension that never asked
    showed native notifications and added items to every page's menu, which the install question
    had never listed. `contextMenus.*` needs `contextMenus` or `menus`, `notifications.*` needs
    `notifications`, `webRequest.*` needs `webRequest`, as `webNavigation` and `cookies` already did;
    kept menu items of an extension without the permission (removed, or an update dropped it) are
    not shown. Removing an extension clears its menu items whether or not it ever set a button state.
  - **`chrome.webRequest` is HoverDeck's** (`main/webRequestHost.ts`, the leaf `webRequestEvents.ts`
    under test; the namespace replaced in the preload when the manifest declares `webRequest`).
    Electron 45 stops delivering a single event to an extension's own `webRequest` as soon as the
    session has a listener of its own (measured: nothing reached it once the session listened to
    `onHeadersReceived` alone), and HoverDeck's always has one — the no-reporting headers, the
    sign-in agent, the ad blocker, declarativeNetRequest. Each listener is registered in main with
    its filter and extra info under an id of its context (`<context>:<n>`); main matches the filter
    and sends `webRequest.event` with the listener ids; a new worker's listeners replace the old
    worker's, a page's go when it leaves the extension. Fed from `NetHooks.setObserver`, which also
    registers the five events no hook needs (`onSendHeaders`, `onResponseStarted`,
    `onBeforeRedirect`, `onCompleted`, `onErrorOccurred`) while an observer is set; an observer sees
    `onBeforeRequest` before any hook decides, and a request a hook cancels ends in
    `onErrorOccurred` (`net::ERR_BLOCKED_BY_CLIENT`, checked). Shown only for an address and an
    initiator its host permissions cover, never a request of the application or of an extension.
    **Observation only**, as Chrome gives a Manifest V3 extension from the Web Store: a listener's
    answer changes nothing (`blocking` is accepted and ignored), `onAuthRequired` and
    `onActionIgnored` never fire, a sleeping worker is not woken for a request. `check:dnr` checks it.
  - **An update that may do more is held until the user agrees** (`consentToMore` in extensions.ts,
    `accessAdded` in the manifest leaf), as Chrome holds back an update that escalates permissions:
    the consent at install covered what was listed then. New permissions or sites are listed in a
    native question (Update / Not Now); declined, the installed version stays and the automatic check
    does not ask again for that version in this run (Check for Updates from the palette asks again).
    An update keeps the optional permissions the user granted (`optional` carried into the new record).
  - **A tab moved with its project to another window is the same tab**: `BrowserTabs.release` /
    `take` emit `detached` / `attached`, which the extension host turns into `tabs.onDetached` /
    `onAttached` and re-keys under the window that has it, so its close there sends `tabs.onRemoved`
    and clears its grants and button state.
  - **Events go to an extension's pages by frame** (`WebFrameMain`, not WebContents), checked to
    still be on the extension's origin before each send: a page left for a web address, or a
    `chrome-extension://` iframe inside a web page, shares its WebContents with a site, and the
    extension's events (cookie changes, addresses, selected text) went to that site's process.
  - **`permissions.contains` answers for what HoverDeck provides**: Electron answered "no" for any
    permission it does not know, and an extension asking before it made its menu never made it.
    **`permissions.request` grants only the optional permissions HoverDeck implements**
    (contextMenus, notifications, cookies, tabs, activeTab), after a native question, kept in
    `extensions.json` (`optional`) and announced with `permissions.onAdded`; `remove` takes them back.
    An origin is never granted at runtime (Chromium's own host checks would not know of it), and
    one question at a time per extension, none for 30 s after a refusal, since there is no user
    gesture to test for.
  - **A view just added to the window takes the keyboard on macOS**, and its `focus` was read as
    the user choosing that tab: every background tab (`chrome.tabs.create({ active: false })`) came
    to the front. A page's `focus` counts only while its view is shown; otherwise the keyboard goes
    back to what had it (`giveFocusBack`).
  - Not built: blocking `webRequest`, `onAuthRequired`, native messaging, `privacy`, `declarativeContent`, `fontSettings`, `downloads`, `history`,
    `identity`, `offscreen`, side panels, the store's publisher key pinned, other
    stores (Edge Add-ons, Firefox). `electron-chrome-extensions` covers much of the API surface;
    check its licence before reading its code.

- **A built-in ad and tracker blocker, on Brave's adblock-rust** (asked for: "built into the
  application, as fast as possible, the fewest resources, blocking the most"; then: "above all
  Google's advertising and AdWords, and Meta, Instagram, Twitter — the bigger the platform, the
  more of its advertising and tracking is removed"). Files: `main/adblock.ts` (the manager),
  `adblockNative.ts` (the binding), `adblockBuilder.ts` (a utility process), `adblockLists.ts`
  and `adblockOwnList.ts` (leaves under test), `adblockResources.ts`, `preload/adblock.ts`, the
  shield `renderer/src/adblockShield.ts`. Each part, with its reason:
  - **The engine is adblock-rs 0.13.6** (npm, MPL-2.0), its N-API binding built by cargo at
    install (`allowScripts`), loaded with `createRequire` (`js/index.node`); `package:mac` copies
    `package.json`, `LICENSE` and `js/index.node` only (not 200 MB of cargo's `target`). Called
    through the binding's functions, not its JavaScript wrapper. Measured on 35 lists
    (~300 000 filters): a check takes about 4 µs (`debug: false`) or 4.5 µs (the full answer);
    element hiding for a URL 0.2 ms; the serialized engine loads in a few ms.
  - **The filter lists are fetched at run time, never shipped** (most are GPL or CC BY-SA):
    Brave's catalogue (`list_catalog.json`): the lists it enables by default plus the regional ones
    for the system's languages (RU AdList for Russian), then `extraLists` (Fanboy's Social, AdGuard
    Tracking Protection and Social, uBO flavour) and HoverDeck's own list (`ownFilterList`, written
    to `lists/hoverdeck.txt`; a new build of it rebuilds the engine through `ownListKey`). Checked
    once a day (an hourly tick, `If-None-Match` / `If-Modified-Since`), 6 at a time; a list that
    fails keeps its last copy; a body starting with `<` (an HTML error page) is refused.
  - **`FilterSet_addFilters(set, text, undefined)` throws "failed to downcast any to string"**:
    the binding takes an explicit `undefined` as an options object. Always pass an object.
  - **An engine read from disk is asked about one request before it is used** (`engineProbe` in
    `adblockOwnList.ts`, a request HoverDeck's own list — in every engine — blocks). adblock-rs's
    binding throws away `deserialize`'s verdict (0.13.6, `js/src/lib.rs`), so a damaged
    `engine.dat`, or one an earlier adblock-rs wrote (its format is not kept across minor
    versions), loaded without an error into an engine with no filters, the shield reading ready.
    One that lets the probe through is refused; with no engine, the next check builds one.
  - **The engine is built in a utility process** (`adblockBuilder.js`, a second main entry in
    `electron.vite.config.ts`) and written serialized to `userData/adblock/engine.dat`: parsing a
    quarter of a million filters takes a few hundred megabytes for a moment, which go back to the
    system with the process. Main only deserializes.
  - **HoverDeck's own list goes further than the defaults on the largest platforms**: Google's
    advertising and analytics hosts and ad paths (Ads/AdWords conversion, AdSense, DoubleClick,
    Ad Manager, Analytics, YouTube's `/pagead/`, `/api/stats/ads`) with `$important`, which
    outranks the exceptions other lists make; Meta (Facebook, Instagram, Threads, WhatsApp), X,
    LinkedIn, TikTok, Pinterest, Snapchat and Reddit blocked as third parties everywhere but on
    their own sites (`domain=~facebook.com|~instagram.com…`), their pixels even there; their
    embeds and buttons hidden elsewhere. Google's services (reCAPTCHA, fonts, maps, sign-in) are
    not blocked, and a page the user opens never is (`main_frame` is left alone), so a link to
    facebook.com or its sign-in popup works; "Log in with Facebook" drawn by its SDK on another
    site does not. `adblockOwnList.test.ts` runs the list through the real engine.
  - **Scriptlets and `$redirect` replacements are uBlock Origin's, assembled at run time**
    (`adblockResources.ts`, kept in `resources.json`, applied with `Engine_useResources` at every
    load): without them a `+js(json-prune, …)` does nothing, and YouTube's video ads come through
    in the player's own data. uBO's scriptlets are ES modules (`src/js/resources/*.js` and three in
    `src/js/`) registering functions; they are fetched, put in dependency order (a class used at a
    module's top level must be declared first), `import { A as B }` renamed back, `import` /
    `export` removed, and **run in a hidden sandboxed window of an in-memory session whose every
    request is cancelled**, which answers each function's `toString()` and details. Never in main
    or a utility process, which have Node. `requiresTrust` becomes permission bit 1, which the
    trusted lists of Brave's catalogue carry (`permission_mask`); `world: 'ISOLATED'` scriptlets are
    skipped. Brave's `dist/resources.json` adds its own 24. Measured: 201 resources; on a YouTube
    watch page `ytInitialPlayerResponse` had no `adPlacements` or `playerAds`, the video played.
  - **Requests**: the `netHooks` 'adblock' hook on http, https, ws, wss. `main_frame` is never
    blocked and resets the tab's counts; requests of extensions, DevTools and the application are
    left alone; an allowed site (`settings.json` `allow`, matched label by label through a set) is
    left alone — **a request its service worker sends on as well**: such a request has no tab and
    no frame, only the site as its initiator, so with no tab the initiator's host is checked
    (measured: `webContentsId` undefined, `initiatorOrigin` the site). The source is the frame's own document (`frame.parent` for a frame being loaded),
    else the initiator, else the tab's site. **The tab's site comes from its `did-navigate`
    (`tops`)**, not from `webContents.getURL()` on every request. A URL with no `?` is asked the
    plain yes-or-no first (`debug: false`); only a block or a URL with parameters gets the full
    answer (the redirect, `$removeparam`'s rewritten address). A `data:` redirect goes through
    `dataRedirect`.
  - **Pages**: `preload/adblock.ts`, registered on the tabs' session for http(s) frames, runs in
    the preload's isolated world (the page sees nothing; a separate `tsconfig.page.json` gives it
    the DOM). At document start it asks main synchronously (`sendSync`, answered from a per-site
    cache of 300, cleared when the engine or the lists change) for the site's selectors and
    inserts them with `webFrame.insertCSS(…, { cssOrigin: 'user' })` — a user stylesheet outranks
    the page's own `!important`, and it is in before the first paint, so nothing flashes; then the
    scriptlets with `webFrame.executeJavaScript`, which runs before the page's first script
    (checked) and is not subject to the page's CSP. Classes and ids are gathered by a
    MutationObserver and asked for in batches (`Engine_hiddenClassIdSelectors`: the generic list
    is far too long to insert whole). Procedural filters (`css-selector`, `has-text`, `upward`,
    `min-text-length`, `matches-attr`, `matches-path`, `xpath`; actions remove, style,
    remove-attr, remove-class) run on load and after changes, at most four times a second and less
    where a run costs, never in a background tab. `matches-css*` is not applied.
  - **Session preloads run in iframes only with `nodeIntegrationInSubFrames: true`** on the tab's
    WebContents (`tabPreferences`); measured: without it the ad blocker's preload never ran in a
    frame from another origin. Despite the name no frame gets Node: they stay sandboxed. It also
    runs the extensions' frame preload in `chrome-extension://` iframes, which is right.
  - **The shield** (asked for: "an icon to switch the blocker off, and how many elements were
    removed or blocked"): first in the extensions' bar, in the title bar and the page's
    address bar, shown even with no extension installed. Its badge is requests blocked plus
    elements hidden or removed on the page in front (`1.2k` past a thousand); crossed out while it
    does nothing there. Its menu: the two counts, "Block on <site>" (reloads the tab: hidden
    elements and blocked scripts come back only with the page), "Block Ads and Trackers
    Everywhere", "Update Filter Lists" and when they were updated. **Hidden elements are counted in
    the page** (`hoverdeck-adblock:hidden`, per frame): the elements matching the inserted
    selectors, through `:is(…)` in chunks of 200 (per selector when a chunk throws), plus those the
    procedural filters hit; every 2 s at most, less where counting costs, only on screen. Main
    sums the frames and tells the windows (`adblock:changed`, at most every 250 ms per tab, and on
    `did-navigate` so the shield names the new site).
  - **The Rust crates linked into `index.node` have their notices in
    `third-party/adblock-rs-crates.md`** (61 crates: MIT, Apache-2.0, ISC, Unicode-3.0, Unlicense,
    MPL-2.0), written from `cargo tree -e normal,no-proc-macro` by `npm run notices:adblock`
    (`scripts/adblock-notices.mjs`), each crate's licence files read from cargo's registry, identical
    texts once. Three crates publish no licence file (flatbuffers, seahash, selectors): their
    manifest's licence is written out with their authors. Commit the file after an adblock-rs
    upgrade; `package:mac` copies it beside the binding as `NOTICES.md` and refuses one written for
    another version.
  - **The checks** serve their own list and resources (`HOVERDECK_ADBLOCK_LISTS`,
    `HOVERDECK_ADBLOCK_RESOURCES`, honoured only with `HOVERDECK_CHECK=1`), so `check:adblock` needs
    no network. Element hiding works on an IP host here (the AdBlock extension skips them).
  - **My Filters: what the lists missed, hidden by hand** (asked for: right click or an item at the
    top, pick an element, have it removed on a page, a site or a pattern, "by template", with a
    list). Opened from the page's right-click menu, the shield, View (⌥⇧⌘H) and the palette.
    Files: `shared/pageFilters.ts` (leaf, tested: places, filter text, names, labels),
    `main/ownFilters.ts` (`userData/adblock/my-filters.json`, atomic writes; a file that cannot be
    read is kept as `.bad`), `preload/page/` (`picker.ts`, `selectors.ts`, `adFinder.ts`,
    `procedural.ts`, `ownFilters.ts`), `renderer/src/filtersPanel.ts`.
    - **They never enter the adblock-rs engine**, whose rebuild takes seconds and cannot be undone
      in an open page. Main answers `cosmetic` with `{rules, own}`; the preload applies `own` with
      `insertCSS`/`removeInsertedCSS`, and marks what a procedural filter finds with a randomly
      named attribute, so switching one off brings the element back in every open page, no reload.
      A `||host^` filter is matched in main, before the engine.
    - A filter is a place (`where`: `*`, a host, `host/path*`) and a uBlock body. A place with a
      path follows a page that changes its address by script (`navigation.currententrychange`).
      Refused: `*`, `html`, `body`, `:root`, `main` (the whole page), `##+js(…)`. The only filter
      on `body` is the scroll one (`scrollBody`), offered when a wall locked the page.
    - **Suggestions, in order**: elements sharing an advertising name, what holds an ad link or
      frame, what carries the label, up to 12 alike, this one only. Generated names (`bdVaJa`,
      `x1Y2z`) are cut to their stable stem (`looksHashed`, `stableName`). **One that does not find
      the picked element is not offered.** In CSS a frame's address has the port, in `||host^` not.
    - The picker starts at the outermost wrapper holding nothing else (`widen`), so no empty box
      is left. A link round a picture is one text line high by its own box: `extent` measures the
      media inside.
    - **The picker's UI stands in the page**: a closed shadow root, a constructed stylesheet (the
      page's CSP cannot refuse it), no `innerHTML` (Trusted Types), `popover=manual` for the top
      layer, inside the topmost open modal `<dialog>` when there is one, as all else is inert then
      (`settle`, again when that dialog goes).
    - **A modal dialog that a filter hides is closed too** (`release` in `ownFilters.ts`), at most
      five times for one the page keeps opening, and opened again when the filter goes. The page
      hears its `close` event. The preview makes it invisible instead, since the picker stands in it.
    - **Undo takes back the last Hide**, by the ids the page sends; "Hide another" keeps the ones before.
    - **`my-filters.json` is read before the native engine is asked for**: My Filters opens without
      it, and a list never read would be written over by the first filter added.
    - `replaceText` answers with the ids the text now holds, for saving it again: one the picker
      added meanwhile is not among them, so it is kept.
    - A pick or scan chosen in a menu waits (up to 1 s) until the page is shown again.
      Its keys are taken by a window capture listener installed before any script of the page.
    - **A page cannot add filters**: main takes `own-add` only from the main frame of a tab where
      it opened a picker itself, and only for places covering that page. Each picker has a serial:
      the `pick-end` of an older one arrived after a newer had opened and closed it.
    - A right click inside an ad's frame reports the point in the tab's coordinates, zoomed; the
      picker divides by the zoom factor and picks the frame's box in the main frame.
    - **A scan's filter that would take something else on the page falls back to the exact path**
      (a video in the same player's frame as a banner); what a label's or a frame's filter takes
      besides is listed and counted with it.
    - **Find Ads on This Page only proposes**; a guess ("banner", "promo", "teaser", "sponsor")
      comes unticked. Measured on live sites, each rule answering a false find: a label must be
      visible ("Реклама" in gazeta.ru's closed menu had ticked its whole header); a link within
      the site saying "Advertising" is its price list; a word in the page's title is its subject;
      `ad` in a generated name is chance (`mwAdQ` on Wikipedia, a UUID's `43ad`); a place named for
      advertising with only links into the site holds its content (`ad_branding_main`). After
      them: none on Wikipedia, 7 "ANZEIGE" on spiegel.de, 2 "Реклама" on gazeta.ru.
    - In a check, close the shield's menu with Escape: a second click opens it again, and while a
      menu is open the page is hidden with no size, so a point measured in it is wrong.
  - Not built: a settings page for the lists (only the shield's menu), `matches-css*`, isolated-world scriptlets, and the main frame's own
    blocking (Brave's "aggressive" mode).

- **Translate Page and Translate Selection, in the page's context menu, through Google Translate
  with no key** (asked for: "translate in the context menu, ideally the free API other browsers
  use"). `main/translate.ts` (the language, the requests, the menu items),
  `preload/page/translator.ts` (the page's half), the leaves `shared/translateMarkup.ts` and
  `shared/googleTranslate.ts` (`npm test`).
  - **What others do** (read 2026-12-27): Chrome puts Google's `element.js` into an isolated world
    of the page; Brave runs the same script against its own `translate.brave.com`; the TWP
    extension calls `translate-pa.googleapis.com/v1/translateHtml` with the key taken out of
    Google's element. **We call `translate.googleapis.com/translate_a/t?client=gtx`**: no key, no
    account, many strings per request, HTML understood. It is unofficial: Google may limit it (429,
    said in the card) or change it. Not taken: a key built into Google's own client, and
    `element.js` itself (remote code in the page, and its `<font>` wrapping breaks React).
  - **A sentence goes as one run**, not one text node at a time: `<a i=0>Sign in to your </a><a
    i=1>account</a>…`, code and `translate="no"` words marked `class="notranslate"`. Node by node
    the fragments come back in the wrong case and order; this is what the extension's assistant
    translator (`../src/translate/translateScript.ts`) lists as its known limit, and why the
    desktop has its own. **Only `Text.data` and four attributes are written, nodes never move**, so
    the answer is dealt back by `dealAnswer`: pieces still in the page's order go to their own
    nodes, a moved one is read on from its neighbour. Two links that swapped places cannot both
    be had: under 200 characters every link keeps its words, in prose the sentence wins and the
    moved link is read as plain words (by mark, German Wikipedia came out scrambled).
  - **The page's half is built as a preload entry and is not one**: main reads
    `out/preload/translator.cjs` and runs it in isolated world 1998 when asked, so other pages never
    carry it, and neither the page's CSP nor Trusted Types applies. It must import nothing another
    preload imports, or rollup splits a chunk and the code gets a `require`.
  - **On screen first** (a 3 000 character round, then rounds of 24 000 cut into parallel requests
    of 6 000); measured on live Wikipedia, react.dev and Hacker News: first words in 0.5–1.8 s.
    The first round is sent with `sl=auto` and says the page's language; after that strings under
    40 characters are given that language ("Chat" alone reads as French) and longer ones are looked
    at by themselves. 600 000 characters per press at most.
  - **Afterwards the page wakes main** (`wait`), nothing polls: a MutationObserver scans the changed
    blocks only, writes known answers at once, asks for the rest. A block changed more than three
    times running waits for 3 s of quiet (a clock is never asked about again), and one look at the
    page counts a block once: twelve lines parted by `<br>` and drawn at once are one change, not
    twelve. A node the page puts back more than three times a second is left to the page. **And any
    place changed more than 20 times before the browser gets to anything else is left alone until it
    does** (`burst`), whatever undoes us and however: an attribute, `textContent = …` (a new node
    each time, so nothing kept per node counts it), a list drawn anew. A page's observer that answers
    each write at once otherwise goes on in microtasks for ever and the tab never answers again
    (measured before: 3 000 rounds and only the check's own cap ended it). Rows only added are not
    counted. After an error or past the 600 000 characters nothing more is gathered (`asking`).
  - **Whether a text may be translated is asked again when its answer is written, and watched**
    (`controls`: `contenteditable`, `translate`, `class` for `notranslate` alone, an option's
    `value`). What stops being translatable gets the page's own words back at once — an editor would
    save ours — and the sentence around it is asked for anew; what becomes translatable is translated.
  - **Show Original reaches what is out of the page at that moment**: the records outlive it (they
    are weak) and an observer (`late`) puts a node back when the page returns it. Each record carries
    its `turn`, or a node returning during the next translation would pass for translated.
  - **What is sent**: the words of the page or the selection, on the user's press only, from main's
    default session with `credentials: 'omit'` — no address, no cookies. The card names Google.
    **The page's words include what it has hidden** (a closed menu, another tab of the page), last
    (`order`): showing it later is a change of style, which no observer sees, so it would stay
    untranslated.
  - **The cards are in the page** (closed shadow root, constructed sheet, popover, as the filter
    picker's), so they work in a mini window too and no bar shifts the page. Copy goes through main:
    a page on http has no `navigator.clipboard`.
  - The language is the last one chosen in "Translate Page into" (`userData/translate.json`), else
    the system's first. A selection already in that language goes into the next one the user reads.
  - **Not covered**: text inside iframes for the whole page (a selection there works), closed shadow
    roots, text in pictures; a new page after a link is the original again.
  - The menu now waits for the page's answer (150 ms at most) when it was translated, so
    `showContextMenu` is async and checks that the window is still there before showing.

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
