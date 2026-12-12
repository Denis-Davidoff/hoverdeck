---
paths:
  - "src/**"
  - "preview-src/**"
  - "package.json"
---

# HoverDeck reference: Removed on purpose: do not reintroduce

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Removed on purpose — do not reintroduce

- **GitHub Copilot CLI as a chat agent** (`copilot --acp`, modelled on `geminiAgent.ts`). Built from the ACP specification and never measured: on the author's account an organisation policy disabled third-party MCP servers, so the browser tools could not reach it and no live run was possible. Removed rather than shipped unmeasured; the shape to redo it from is Gemini's ACP section, re-measured against a real install first.

- **The first remote terminal: a terminal manager behind the Chrome side panel and the Exchange
  relay.** Before the in-chat terminal tabs, a separate terminal was reachable from the Chrome side
  panel and from the website through relay endpoints of its own (`/ws/terminal-*`), with a manager
  in the extension handing out leases. It was never released, and it was removed in favour of the
  [terminal tabs](terminal-tabs.md#terminal-tabs-a-real-shell-in-the-chat): one terminal in the chat, the same tab
  in the editor and — opted in, over the chat's own encrypted connection — on the website. A second
  transport meant a second set of gates, a second flow-control scheme and a second place for the
  consent to drift. Do not bring back a terminal channel beside the chat's. (The Chrome side panel
  built with `__TERMINAL__` false on purpose until 2026-10-27, when the user asked for terminals
  there; they now reach it through the chat's own bridge with the website's frames and gates — see
  [Remote terminals](terminal-tabs.md#remote-terminals-on-the-exchange-website-and-in-chrome) — which is not this
  second channel.)

- **A left-hand (activity bar) copy of the chat for VS Code before 1.106.** Built, as Claude Code
  and Codex do, and removed on request: the chat lives in the secondary side bar only, and below
  1.106 there is none — the view is hidden by `aiBrowser.chatUnsupported` rather than left to fall
  into Explorer. See [The AI Browser chat](chat-overview.md#the-ai-browser-chat).

- **The share marker written into the page title.** 🔗/🤖 appended to `document.title` over CDP,
  kept there by a `MutationObserver` and re-registered with
  `Page.addScriptToEvaluateOnNewDocument` so it survived navigation. Removed on request, and it
  should stay removed: it was an edit to somebody else's live document to describe *our* state,
  it needed `stripMarker` / `stripMarkerFromHtml` on every path out of the extension to undo,
  and the undo could not be made correct because `BrowserTab.title` is `<title> (<url>)` rather
  than the title (breaks-silently #147). The same two facts are in the status bar item and the
  `Shared tabs` section of its menu, where they cost the page nothing — see
  [Where a share is visible](browser-tools.md#where-a-share-is-visible). A floating badge injected into the page
  is the same idea and was rejected earlier still: it lands in every screenshot and reads as
  page content in `browser_html`.

- **A custom cursor while an element is being picked.** Two attempts, both ruled out, and the
  second one explains the first.

  The idea was `* { cursor: … !important }` injected into the page, which is exactly what VS
  Code's own browser does (`ElementPicker` in
  `vs/platform/browserView/electron-browser/preload-browserView.ts`). It never took. The
  reason is in `browserViewFrameInspector.startInspection`:

  ```ts
  const mode = this._isPaused && options.mode !== BrowserElementSelectionMode.Comment
      ? 'cdp' : 'preload';
  ```

  VS Code uses `Overlay.setInspectMode` **only when the debugger is paused**; the normal path is
  its own in-page picker, and the cursor style belongs to that picker.

  **The symptom, which is the fingerprint of this problem:** the crosshair *does* appear the
  moment the command starts, and then the instant you move over an element you get that
  element's cursor back — a hand over links, an I-beam over text. So the injected rule is
  applied and working; what happens is that the CDP inspect overlay starts tracking the pointer
  and takes the cursor over. That overlay is a separate document rendered by the browser
  process, so nothing injected into the page reaches it. Our element picking is built entirely
  on `Overlay.setInspectMode`, so there is no page-level rule that can win.

  Changing the cursor would therefore mean replacing the picker with our own in-page one:
  hover tracking, our own highlight, `Runtime.addBinding` to report the click. That trades
  DevTools-quality highlighting for a cursor, and was judged not worth it.

  Also learned on the way, and still true: **Chromium does not accept SVG as a cursor image**,
  and an unusable `url()` invalidates the whole declaration instead of falling through to the
  keyword after it — so `cursor: url(data:image/svg+xml…), crosshair` changes nothing at all.

- **The web/browser target** (`esbuild.browser.mts`, `tsconfig.browser.json`, the `browser`
  manifest field, the `*-web` scripts) — this extension is desktop-only. The `isWeb()` helper
  in `extension.ts` remains but always returns `false` on desktop.
- **gulp** — replaced by plain `tsc`. The old scripts referenced the monorepo's
  `../../build/gulpfile.extensions.mjs`.
- **`@vscode/extension-telemetry`** — was declared in `dependencies` but never imported
  anywhere in the code. No telemetry is sent.
- **`@types/vscode-webview`** — unused; `preview-src` declares its own `acquireVsCodeApi` with
  concrete types.
- **`contributes.menus.commandPalette` with `when: "isWeb"`** — once web support was dropped,
  this hid the command from the palette permanently. An entry without a `when` clause is
  redundant: commands from `contributes.commands` appear in the palette by default.
