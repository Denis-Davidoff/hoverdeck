---
paths:
  - "src/browser/chromeBrowser.ts"
  - "src/browser/tabSource.ts"
  - "src/browser/recording*.ts"
---

# HoverDeck reference: Google Chrome and browser video recording

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Google Chrome, with no extension

Asked for as "the simplest way": the same `browser_*` tools drive Google Chrome, for every
assistant on the MCP server (the chat's, Claude Code's, Codex's, Gemini's). No Chrome extension,
no native messaging — Chrome's own DevTools WebSocket, which is the browser-level channel
`CDPClient` was written for. The chat's globe button asks where to open: VS Code browser or
Google Chrome; `aiBrowser.openInChrome` (palette, optional URL) does the second.

- **Which Chrome** (`ChromeBrowser._connect`): the user's own when remote debugging is on at
  `chrome://inspect/#remote-debugging` — Chrome then writes `DevToolsActivePort` into its profile
  folder, read for the port and the browser path — else a Chrome started by us with
  `--remote-debugging-port=0 --user-data-dir=~/.ai-browser/chrome-profile`. Chrome 136+ refuses
  the port flag on the default profile, so ours has its own logins. Refused in a remote window.
- **Each tab is a `vscode.BrowserTab`** (`ChromeTab`) and each CDP session a WebSocket of its own
  to the browser endpoint, scoped to the tab (`ChromeCDPSession`): `Target.getTargets` lists that
  tab's page and **only the frame targets inside it** — an `iframe` whose `parentFrameId` is a
  frame of the page's tree or of a frame already admitted, grown until nothing changes — and
  `Target.attachToTarget` refuses anything else; `setDiscoverTargets` / `setAutoAttach` on the
  browser channel are refused outright. The first version listed every `iframe` in the browser,
  so an assistant given one tab could list and read the payment and sign-in frames of the user's
  other tabs (review finding; measured after the fix with two tabs, each with a cross-site frame:
  each lists its own, attaching the other's is refused). The trees are read with questions of the
  session's own (ids from 2 000 000 000, never passed on), so `attachToPage`, the frames and
  everything above them run unchanged.
- **`tabSource` replaces `vscode.window.browserTabs` / `activeBrowserTab` / `openBrowserTab` and
  the four events in `BrowserController` and the chat**, and `tabSource.available()` replaces
  `isBrowserApiGranted()` there: the grant, or a connected Chrome. **"Active" is the focused
  built-in tab only**: CDP reports no focus, and a Chrome tab standing in as active outranked the
  built-in tab the user last had in front for every later call (review finding). A Chrome tab
  opened through us fires `onDidChangeActive`, and the controller records it as `_lastTab`, the
  tab the user last turned to. `navigate(newTab)` opens in the browser the caller was already in.
  A Chrome tab counts as on screen (`onScreen`), being a window of its own.
- **The status bar menu has "Open Google Chrome for your agent"**, directly under "Open URL in VS Code Tab…" at the
  top (asked for; it was beside "Connect your agent") — one row, the agent picked in a second QuickPick (asked for:
  three rows apiece made the Assistants section the longest in the menu). Asked for first,
  under *Assistants*): `aiBrowser.openChromeForAssistant` (not in `contributes.commands`; only the
  menu runs it) opens a Chrome tab and puts a prompt on the clipboard naming it by our tab id, with
  a `browser_select_tab` call to fix the tools on it, behind the paste modal. **Every supported
  agent is offered** (asked for — the list was three): the same `availableAgents` as Connect your
  agent, so Pi and OpenRouter only from VS Code 1.106. Those two live in the AI Browser chat only, so
  for them a chat with that agent is opened (`chat.newChat('here', agent)`) to paste into; the
  prompt's "no tools" line differs per agent (Connect …, OpenCode's terminal, or the MCP setting).
  **Keep agent lists in step**: when an agent is added, sweep user-facing strings ("Claude Code,
  Codex and …"), the Share Tab commands (`shareWithOtherAgentCommands` in `extension.ts`, the
  status bar's "Give this tab to …" rows, the "Other agents" submenu) and this menu — a sweep on
  2026-11-04 found eleven lists that had stopped at three agents.
- **No Chrome installed** (`ChromeNotInstalledError`) is a warning with **Install Google Chrome**,
  which opens `https://www.google.com/chrome/` — asked for. A notification, because it is a
  decision (see [A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser)).
- **The last-resort tab is a built-in one** (`_resolveTab`): with nothing shared, selected or
  focused, a Chrome tab is never picked by being listed last — an attached Chrome lists the user's
  own pages, and the tools would land on their mail. A Chrome tab is reached by selection, share,
  or being opened through us (`_lastTab`).
- **A Chrome of ours that does not answer is not launched over** (`profileInUse`, its
  `SingletonLock` naming a live pid): a second launch hands its arguments to the first and exits,
  and the deleted port file never came back. The socket is retried once with a longer wait first.
  `closeTab` with Chrome gone drops the tab instead of starting Chrome to close it.
- **Not converted yet**: the element and screenshot commands of the editor toolbar, logins,
  translate's tab picker and the login status bar still read `vscode.window` directly,
  so they see the built-in browser only. The MCP tools see both.
- Verified: the compiled module against headless Chrome 153 with a stubbed `vscode` — a tab
  opened, read through `CDPClient.attachToPage`, captured, closed and dropped from the list.
  **Not run inside VS Code yet.**

### Browser video recording

A silent video of a browser tab's viewport, with no OS screen capture: CDP `Page.startScreencast`
supplies frames, and the chat view's webview encodes them with `MediaRecorder`
(`ChatViewProvider.createRecordingEncoder`; MP4 where the editor has it, else WebM). The encoder
sends the video back in chunks of about a second, each acknowledged by the host, and
[src/browser/recording.ts](../../src/browser/recording.ts) writes them to the file. One recording per
window, on the tab it started on: focus moving elsewhere or a tool pin does not move it, and a
share that takes the tab away from the assistant stops it. **The encoder lives in the chat view**,
so nothing can be recorded where the chat cannot run.

- **Where it is.** While a recording runs, the browser tab's toolbar shows Pause / Resume at
  `navigation@0` and Stop at `navigation@0.1`, gated on `aiBrowser.recordingState` (`idle`,
  `starting`, `recording`, `paused`, `stopping`). The dropdown has "Record Video ▸"
  (`aiBrowser.recordingMenu`, `2_recording@1`, hidden while `aiBrowser.recordingActive`) listing
  the three quality presets. The Claude Code and Codex submenus have "Copy Recording Prompt for …"
  (`2_recording`): a prompt on the clipboard telling the assistant how to use the
  `browser_recording_*` tools, behind a modal like Connect's paste prompt. The AI Browser Chat
  submenu has "Record Page to AI Browser Chat".
- **Quality** ([src/browser/recordingQuality.ts](../../src/browser/recordingQuality.ts)): Balanced
  1080p / 6 Mbps, High 1440p / 12 Mbps (the default), Maximum 4K / 24 Mbps. The default is
  `globalState` `aiBrowser.recording.quality`, set in the chat's settings and published as
  `aiBrowser.recordingQuality`. **Each preset is two commands** (`…` and `…Default`, the latter's
  title marked `*`), swapped by that key, since a menu title is static. A preset picked from the
  menu applies to that recording only. The six are hidden from the palette.
- **MCP:** `browser_recording_start` (`destination` `chat` or `clipboard`; `chat` by default for
  the chat's own agents, `clipboard` for others), then `browser_recording_pause` / `_resume` /
  `_stop` / `_status` with the id the start returned, scoped to the MCP session that started it.
  No video bytes are returned, only metadata and the file path.
- **Limits, and both keep the video:** a maximum length set in Chat Settings → Video recording
  (`aiBrowser.recording.maxSeconds` in `globalState`, read through `readRecordingSeconds`: 5 min by
  default, 10 s to 1 h, active time only — pauses do not count), and a size limit that follows
  from it (`recordingByteLimit`: the preset's bitrate for that long, half again for a busy page,
  never below 256 MB — a fixed 256 MB stopped a High recording at under three minutes whatever
  the length said). Both are taken at start, like the quality, and `maxSeconds` is in the result
  the MCP tools return. The view refuses a length out of range (not saved, the reason shown);
  the host clamps what it is sent anyway. Either limit goes through `_limit`, which stops the
  recording as Stop does and sets `limitReached`
  (`'duration'` or `'size'`). **The size limit used to throw in the chunk handler into `_fail`,
  which deletes the file** — everything recorded was lost at about 170 s of a busy page at the
  default 12 Mbps. The stop is now asked for at least 16 MB, or four chunks, before the limit, so
  the encoder's final flush still fits; a chunk that would still cross 256 MB is acknowledged and
  dropped with every chunk after it (a file that ends early plays, one with a gap does not), and
  `durationSeconds` is clamped to where the cut fell.
- **The last 30 seconds are announced, never with a toast** (`recordingWarningSeconds`, `_warn`
  on the second's tick): the Stop button on the browser tab blinks red — a toolbar icon is static,
  so it is two commands, `aiBrowser.recording.stop` and `aiBrowser.recording.stopEnding` (a red
  square, `media/icons/stop-ending-*.svg`, hidden from the palette), swapped by the
  `aiBrowser.recordingEnding` context key every second — and the status bar counts down
  "Recording stops in N s". Paused, the clock stands still and so does the warning; a stop, a
  limit or a failure clears both (`_quiet`, from `_release`).
- **Delivery** is decided at start, never at stop: `chat` adds a video chip to the draft of the
  chat tab chosen at start; `clipboard` copies the file path. **The confirmation is the status
  bar** (`confirm()`) — it used to be a toast over the page just recorded, which paused it (#10).
  A toast with "Open video" / "Save as…" comes only when neither delivery worked, since then
  nothing else leads to the file.
- **Files** go in `~/.ai-browser/projects/<id>/captures/<uuid>.mp4|webm`, or `shared/` with no
  project, `0600`, recorded for the cleanup panel; kept until cleaned there. A failed recording
  removes its file.
- **Failures** (encoder lost, an acknowledgement error, an encoder error) are an error
  notification. A tab closed, or its CDP session closed, while the recording is still `starting`
  is a quiet cancel — it used to read "Browser recording failed: Recording is still starting.".
  The user commands go through `userRecording` in `extension.ts`: an error the recording already
  reported (`recordingErrorReported`) is not reported again — VS Code otherwise adds its generic
  "command failed" toast (#194) — and a refusal made before any recording existed goes to the
  status bar.
