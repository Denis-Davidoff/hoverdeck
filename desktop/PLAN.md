# HoverDeck Desktop — plan

A standalone Electron application built the way VS Code builds its browser: each browser tab
is a `WebContentsView` laid over the window, driven over CDP through
`webContents.debugger`. It lives in `desktop/`, with its own `package.json`, and never ships in
the extension's VSIX (`desktop/**` is in the root `.vscodeignore`).

Estimates are for one developer, in working weeks. Every step ends with something that runs.

## Stack

| Part | Choice | Why |
|---|---|---|
| Shell | Electron + electron-vite, TypeScript | VS Code's own architecture; CDP keeps the existing browser code usable |
| Layout | dockview-core (MIT) | tabs, split groups, drag between groups, layout save and restore |
| Editor | Monaco + shiki (TextMate grammars) | VS Code's editor; diff editor included; Monarch grammars are too weak |
| Terminal | node-pty + xterm.js | `terminalHost.ts`, `terminalTab.ts`, `terminalLogic.ts` import no `vscode` |
| Markdown | markdown-it + DOMPurify + shiki | full CommonMark/GFM; the chat's reader is a subset |
| Packaging | electron-builder, electron-updater | signing, notarization, updates |

UI code is plain TypeScript and DOM, like `preview-src/chat.ts` — no framework.

## Security rules, from step 1 on

- Every window and view: `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`.
- The application's own renderer gets a narrow `contextBridge` API; **a page in a browser tab
  gets no preload with access to the application's IPC**, ever.
- The application's renderer has a strict CSP; it is never navigated to a remote address.
- IPC handlers check the sender (`event.senderFrame`) is the application's own frame.

## Steps

| # | Step | Ends with | Weeks |
|---|---|---|---|
| 1 | **Skeleton**: electron-vite, main/preload/renderer, security defaults, dockview with placeholder tabs | `npm run dev` opens a window with tabs that can be split and dragged | 0.5 |
| 2 | **Browser tabs**: `WebContentsView` per tab, bounds kept in step with the dockview panel, address bar, back/forward/reload, title and favicon, `window.open` → new tab, hide when the panel is hidden | browse real sites in several tabs, split side by side | 1.5 |
| 3 | **Browser, the rest**: permissions, downloads, find in page, zoom, DevTools, context menu, a partition per profile, crash recovery | daily-usable browser tab | 1 |
| 4 | **Overlays over native views**: menus and toasts in a transparent overlay view (or a screenshot swap, as VS Code does) | a menu opens over a page without being hidden | 0.5–1 |
| 5 | **Terminal tabs**: node-pty in main (check the Electron ABI, `electron-rebuild` if needed), reuse the terminal host and view modules | a shell in a tab, resize, copy/paste, links | 1–1.5 |
| 6 | **Workspace**: open a folder, explorer with file icons, layout and tabs restored on start, command palette, shortcuts | the app reopens where it was left | 1.5–2 |
| 7 | **Editor tabs**: Monaco + shiki, themes, save and dirty state, external changes, encodings and line endings, large files, diff | edit and save code with VS Code-grade highlighting | 1.5–2 |
| 8 | **Viewers**: images (zoom/pan, SVG only via `<img>`), Markdown, CSV/TSV (virtualized), XLSX, JSON tree, PDF (Chromium's viewer), audio and video | each file type opens in the right viewer | 2.5–3 |
| 8a | **Sidebar, the way Arc has it**: the sidebar becomes the list of tabs (dockview's tab strips hidden, nothing above the content); the page's address in a card at the top; favorites as a grid of icons (as many as fit, four a row at most); pinned bookmarks in folders — pages, files, terminals — that open on a click and remember their home; today's tabs under "New Tab"; drag and drop between all of them; spaces at the bottom, each with its own set; the Explorer as a mode of the same sidebar | Arc's sidebar, with files and terminals in it | 1.5–2 |
| 9 | **Packaging**: electron-builder, macOS signing and notarization, auto-update | an installable, updating `.dmg` | 1–1.5 |
| 10 | **HoverDeck core**: a `vscode` shim for the used API subset (71 members), chat view, agents, MCP server with the browser controller on `webContents.debugger` | the HoverDeck chat drives the app's browser tabs | 3–4 |
| 11 | **From shim to a `Platform` interface**, module by module | the core has no `vscode` dependency | 3–4 |

MVP (steps 1–9): about 10–14 weeks. With the chat (10–11): about 16–22.

Not planned: language servers (LSP, +3–6 weeks via monaco-languageclient), VS Code extensions
(will never run here).

## Status

- [x] 1 Skeleton — window, `hoverdeck:` protocol with its CSP, dockview with two groups; checked in the built app and in `npm run dev`
- [x] 2 Browser tabs — WebContentsView per tab, address bar, back/forward/reload/stop, title and favicon, popups with `window.opener`, frozen pictures during a tab drag; `npm run check:browser` (17 checks)
- [x] 3 Browser, the rest — permissions asked in the tab, links for other apps, find, zoom, page DevTools (docked below or to the right), native context menu, downloads strip, hung and crashed pages; `npm run check:extras` (24 checks). Docked DevTools added after (`npm run check:devtools`). Moved on: a partition per profile (step 6), geolocation and camera Info.plist keys (step 9)
- [x] 4 Overlays — HTML menus (tab context menu, a tab's "…") and notifications over pages; only the covered tabs are swapped for pictures, a click on one closes the overlay; Split Right / Down, Copy Address, Open in Default Browser; `npm run check:overlays` (26 checks). Not yet: modal dialogs and the command palette (step 6, same mechanism)
- [x] 5 Terminal tabs — the extension's `terminalHost.ts` in main (node-pty, flow control, scrubbed environment), xterm in the panel with fit and ⌘-click links into browser tabs, copy/paste through main with paste cleaning, Clear (⌘K), exit and Enter to restart, "+" offers both kinds of tab; `npm run check:terminal` (17 checks). Not yet: a terminal's folder chosen from the workspace (step 6), font and theme settings, find in terminal
- [x] 6 Workspace — a folder per window (Open Folder ⌘O, Open Recent, Close Folder; the last one reopens at start), the Explorer with file icons, folders opened lazily and kept, refreshed by a watch on the folder; files open read-only (the stand-in until step 7); Go to File ⌘P (honours `.gitignore`) and the command palette ⇧⌘P; a resizable sidebar (⌘B, ⇧⌘E); the tab layout saved per folder and restored; terminals start in the folder; every path main serves is confined to the folder by its real path; `npm run check:workspace` (22 checks). Not yet: a partition per profile, permissions remembered across restarts, editing files and file operations in the Explorer (new, rename, delete)
- [x] 7 Editor tabs — Monaco with shiki's TextMate grammars (Dark+ / Light+ following the system), loaded on first use; JSON, CSS, HTML and TypeScript language features; save (⌘S), Save All, Revert; the unsaved dot on the tab; changes on disk followed or flagged, a save that meets another write asks; Compare with Saved and two files compared from the Explorer; twelve encodings, guessed safely and reopened or saved in another; CRLF/LF; binary, large and huge files; unsaved changes asked about on tab close, folder change and window close; cursor and scroll kept; `npm run check:editor` (32 checks). Not yet: hot exit (unsaved text across a restart), auto-save, choosing the language, settings for font and tab size, search across files
- [x] 8 Viewers — files served to the renderer through `hoverdeck-file://<token>/` (confined to the folder, Range requests, a sandboxing CSP for anything that could run script, unreachable from browser tabs); images with fit, zoom around the pointer, pan and pixel view; PDF in Chromium's own viewer; audio and video with seeking; CSV/TSV parsed in a worker with the delimiter guessed and changeable, the header row remembered per file, a grid virtual in both directions (300 000 rows checked); XLSX through SheetJS with a tab per sheet; a Markdown preview (markdown-it, DOMPurify, highlighted code, task lists, local pictures, links into browser tabs and files) and a JSON tree that follow the editor's unsaved text; Open Preview ⇧⌘V beside the editor and Open in Editor back; Open with Default Application; viewer tabs restored after a restart; `npm run check:viewers` (36 checks). Not yet: editing a table, image formats Chromium cannot decode (HEIC, TIFF), Mermaid and math in Markdown, DOCX and PPTX, a hex view for other binary files
- [ ] 8a Sidebar — stages: (1) model and store, (2) the sidebar as the tab list in place of the tab strips, (3) favorites grid and drag and drop, (4) spaces, with a folder and a browser profile each, (5) `npm run check:sidebar`. Done: (1) — `shared/spaces.ts`, a leaf with every operation on spaces (`npm test`, 19 tests), and its store in main, `userData/spaces.json`; (2) — the sidebar lists the tabs, the strips and the page's bar are hidden, the card takes the address, bookmarks with a home, favorites, folders, drag into a folder, Files mode, the page's back, forward and reload above the address with the zones beside them (the activity bar there was at first is gone), the commands in the title bar's top right corner, a mini window for a tab, and HoverDeck as the default browser — links from other applications open in a mini window, Open as Tab moves them into the main window (`npm run bundle:dev` makes the macOS bundle that can be chosen), the space's heading with New Folder and Arc's "…" menu, and full screen — the window's own keeps the whole workbench, a page's own covers the whole window with Chrome's "Press Esc" hint and keeps the keyboard (`check:fullscreen`, 35 checks) (`check:sidebar`; the older checks run in the classic layout, the whole suite green). Mockup agreed: `.ai-browser/visualizations/…/sidebar-mockup.html`
- [ ] 9 Packaging — started: `npm run package:mac` makes a self-contained `HoverDeck-Studio.app` and a `.dmg` (this machine's architecture, signed ad hoc). Not yet: a Developer ID signature and notarization, a universal build, auto-update, Windows and Linux
- [ ] 10 HoverDeck core (shim) — started: the extension's chat runs in main over a `vscode` shim and draws into a frame on the right (`hoverdeck-chat://`), shown by default, ⌥⌘B; agents detected and a message answered end to end (Claude Code); the browser tools on the application's own tabs (`window.browserTabs`, a CDP proxy over `webContents.debugger` with per-client sessions, frames in other processes); the MCP server; opening pages and files from the chat; a tool's text, an attachment's text and a diff card in read-only tabs; Git through a stand-in for VS Code's Git extension (diffs, Publish, Push, Pull); the chat's title buttons and its toggle in the window's title bar; several projects open at once, switched in the title bar, each keeping its own workbench (nothing reloads on a switch), the chat following them without starting over; its QuickPicks and input boxes in the palette's place; the tab in front (a file, a picture, a page, or the text selected in an editor) offered to the message, and `editor_context` for the agents; `npm run check:chat` (64 checks). Next: the file icon theme, a GitHub sign-in for Git, VS Code terminals and chat windows
- [ ] 11 Platform interface
- [ ] 12 **Performance** — process split and background QoS, measured first. Agreed order: (1) a Process Explorer and measurements; (2) a signal of what is busy — agents at work or waiting for an answer, toolbar runs, MCP tab use, terminals running something, a page playing sound or recording or with DevTools open; (3) the lifecycle of what is behind — pages frozen with CDP `Page.setWebLifecycleState` when nothing of (2) holds them, agent process trees moved to background QoS (`taskpolicy`) when their project is behind; (4) heavy work out of main into `utilityProcess` (PTYs, the chat's host, workers); (5) several windows sharing one chat host. Done: (5) — several windows, each with its own projects and its own chat on one shared core (one MCP server, one agent registry, the browser tools seeing every window's tabs); a project moved between windows from its chip's menu or by dragging the chip out or between another window's chips (where it lands), with its pages (not reloaded), its shells (with what they printed) and its conversations; chips reordered by dragging; the windows restored after a restart; `npm run check:windows` (29 checks). (1) — Developer: Open Process Explorer (View menu, palette): every process of the application as a tree (main, GPU, services, the workbench, each page by its title and whether it is on screen, DevTools, the chat's frame, terminal shells, agent CLIs and what they run), with CPU % of one core, memory, macOS priority and its scheduling class, and above it the main event loop's lag, main's heap, the workbench's long tasks and the cores (P + E); `npm run check:metrics` (15 checks). Measured: a hidden tab's timers are throttled (59 % → 5 %) but its priority stays 47, interactive, and a minimised window's too; a worker in a hidden page runs flat out
