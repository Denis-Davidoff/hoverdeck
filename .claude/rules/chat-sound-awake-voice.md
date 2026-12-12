---
paths:
  - "src/power/**"
  - "preview-src/chatSound.ts"
  - "src/chat/voice*.ts"
  - "native/voice/**"
  - "scripts/build-icon-font.mjs"
  - "scripts/build-voice-helper.mjs"
---

# HoverDeck reference: Finish sounds, keep-awake and voice messages

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Finish sounds

Asked for: a sound when an agent finishes, chosen in settings from five, with a volume, and a
speaker button left of the C and U meters that switches between sound and silence.

- **Synthesised, not files** ([preview-src/chatSound.ts](../../preview-src/chatSound.ts)): Web Audio
  oscillators, so the CSP needs nothing and Chrome and the website play the same sounds.
- **The settings travel in the state** (`ChatViewState.sound`, `shared` in `viewFields`), so the
  Exchange website plays them too; Chrome currently delegates alerts to VS Code. They are changed only in VS Code
  (`soundSettings` is `editor()` in `commands.ts`; Chat Settings → Sound, written at
  `ConfigurationTarget.Global`).
- **"Finished" is a tab's `busy` going from true to false** between two states, not ending on
  `waiting` (an approval). The first state after a load plays nothing.
- **The speaker button overrides the default per device** (`localStorage`
  `aiBrowser.chat.soundOverride`), and the override records which default it overrode: changing
  `aiBrowser.chat.sound.enabled` makes the setting win again.
- **System notifications** (`aiBrowser.chat.notifications.enabled` / `.onlyWhenAway`, both default on, in the
  same settings section and the same `soundSettings` message): the editor's view posts `osNotify` and the host shows
  it with `osascript` (`display notification`, title and text as `argv`), PowerShell's `NotifyIcon` balloon (text in
  the environment) or `notify-send` — never a VS Code toast, which pauses a browser tab (#10). "Away" is
  `window.state.focused`. On macOS the sender shown is Script Editor; no prompt is needed. The Exchange website uses
  the page's `Notification` (permission asked on the first click),
  "away" there being `!document.hasFocus() || document.hidden`. `osNotify` is `editor()` in `commands.ts`.
- **The website has its own Sound & notifications tab**, stored per device in
  `localStorage` (`aiBrowser.chat.deviceSound`: sound, volume, notify, notify only when away), since
  `soundSettings` stays editor-only — a remote surface may not write VS Code user settings. A key not
  set there follows the editor (`effectiveSound`). "Play a sound" there drives the speaker button's
  per-device override. The tab's `hidden` test is inlined in `openFeatureSettings`, which tests lift
  into a sandbox.
- **Chrome completion alerts are temporarily disabled** by `completionAlertsEnabled` in `chat.ts`: VS Code
  runs on the same computer and delivers them. Saved device overrides cannot enable sound, the speaker
  button is hidden, the settings tab explains the delegation, and no notification permission is
  requested or declared in the Chrome manifest. The shared sound/notification implementation and
  saved preferences remain for future use; Exchange keeps its independent alerts.
- **Repeat** (`aiBrowser.chat.sound.repeat`, 1–5): the sound is scheduled that many times back to back, each copy after the previous one's last note plus 0.15 s. Per device on Chrome and the website like the rest.
- **Active chat** (`aiBrowser.chat.sound.activeChat`, default off): a selected, visible conversation in the active window finishes silently unless "Play a sound for the active chat" is checked. VS Code uses `window.state.focused`, published as editor-only `windowFocused` and refreshed on window-state changes, so focusing another workbench control does not make a visible chat sound. Chrome and the website use their own `document.hasFocus()`. Background conversations, inactive windows, hidden pages and conversations behind a terminal still sound. Applies to finish sounds only: previews and system notifications keep their own controls. Chrome and the website can override this per device in `aiBrowser.chat.deviceSound`.
- **A suspended `AudioContext` plays nothing**: one created without a user gesture (the first finish arriving while the window is in the background) starts `suspended`, and notes scheduled before `resume()` lands are in the past. `playChatSound` schedules only once the context runs, and `unlockChatSound` starts it on the view's first press or key.
- **Terminal sounds** (asked for): `hoverdeck.chat.sound.terminal` (default `blip`) for the strip's terminal tabs and
  `hoverdeck.chat.sound.ownTerminal` (default `droplet`) for a conversation's own terminal (the composer's Terminal tab),
  each a sound or `none` — Chat Settings → Sound → Terminals, editor only. **When work ended is a heuristic**
  (`FinishTracker` in `terminalControl.ts`, leaf, under test; no shell integration is injected): a busy spell opens at an
  Enter (user, agent or remote viewer) or at output after quiet, and ends after `finishQuietMs` (2.5 s) of no output; a spell
  of at least `finishMinBusyMs` (1.5 s) posts `terminalFinished` straight to the view (`_postTerminal`); output in the first
  `finishStartGraceMs` (4 s) after a (re)start opens nothing, nor does output within `finishEchoMs` (1 s) of a keystroke
  without an Enter — its echo: typing a command slowly is not work, nor is a website viewer typing. Known miss: a command silent for longer than 2.5 s and then
  printing only at its end reads as two short spells. The view (`terminalFinishedSound`) plays only while that terminal is
  out of sight — not in front, the view hidden, or the window not focused (`windowFocused`, as for chats). The own terminal
  is also silenced by the speaker button (`soundOn()`); a strip terminal is not. Volume from `sound.volume`, played once.
- Volume goes to 200: the old 100 is kept as is, above it is louder; a `DynamicsCompressor` limits the sum so
  loud chords do not clip. Fifty sounds (`chatSounds`, the manifest's `enum` and `chatSoundLabels` list them
  alike); a note may glide (`to`).
- Queued and waiting messages show a static hourglass (`watch`), not the spinning `loading` icon
  (asked for).

### Keeping the computer awake

The cup in the chat view's title bar — beside New Chat, Chat History and Refresh Agents —
keeps the computer from sleeping: for a number of minutes or hours (the lists in
`sleepProtocol.ts`, anything else refused), or **until the agents and sub-agents finish** — no
tab busy, waiting on an approval, holding a queue, or running a toolbar skill in the background.
**A scheduled message counts as a queue** (asked for: `ChatTab.holdsAwake`, which the provider's
`working` reads): a sleeping computer fires no timer, so with "this tab" or "all tabs" on the hold
lasts until the last scheduled message has gone out — however far away its time is. A paused
queue holds nothing, its messages included. Automatic mode reads the same predicate.
The choice is **per window** and lives in memory: a reload switches it off. The display may still
sleep; only system sleep is held off.

**It sits in the title bar because it is one setting for the whole chat** — asked for, in two
steps: from the composer, where it read as belonging to the conversation in front, to the tab
strip, then up to the view's own title. Details that follow from being there:

- **A title bar icon is static**, so the button is two commands: `aiBrowser.chat.keepAwake` (an
  empty cup) and `aiBrowser.chat.keepAwakeActive` (a filled one), swapped by the
  `aiBrowser.keepAwakeActive` context key, which the provider sets whenever the choice is not
  off (`_publishSleep`) and clears on dispose.
- **The two cups are glyphs of an icon font of our own, so they take the theme's icon colour**
  — asked for, after they first shipped as SVG pairs and stood out beside New Chat and History.
  A contributed SVG is drawn as a picture and keeps its fills; a font glyph is drawn as text in
  `icon.foreground`, exactly as a codicon is, hover and every theme included. The codicon font has
  `coffee` but no filled form, so `media/ai-browser-icons.ttf` (U+E001 empty, U+E002 full) is
  contributed through `contributes.icons` as `$(ai-browser-cup)` / `$(ai-browser-cup-full)`.
  Details that matter:
  - **It is generated, not drawn in a font editor**: `node ./scripts/build-icon-font.mjs` writes
    the TTF from code, no dependency (no fontTools here, and the project keeps none). The ten
    tables Chromium's sanitizer (OTS) requires are written by hand; a font it rejects simply draws
    nothing, so check a rebuild in headless Chrome with an `@font-face` page — `document.fonts`
    reports `loaded` or `error`. Its metrics copy `codicon.ttf` (300 units per em, the glyph in
    0..300 above the baseline), which is what puts the cup at the same size and height as a
    codicon. Glyphs are filled outlines: a stroke has no meaning in a font, so walls are rings
    whose inner contour winds the other way.
  - **VS Code takes `ttf`, `woff` and `woff2`** for `fontPath` (`{ttf:"truetype",…}` in the
    workbench bundle, 1.137); TTF needs no compression step. `fontCharacter` is `"\\E001"` in the
    JSON — a backslash and the hex code.
  - **`check-manifest` checks both halves**: every `$(ai-browser-…)` a command names is declared
    in `contributes.icons`, and every declared font exists. An unknown icon id draws an empty
    button with no error anywhere — verified by misspelling one and watching the check fail.
  - The font sits in `media/`, not `media/icons/`, which `check-manifest` reserves for SVGs and
    sweeps for orphans.
- **The popup is still the view's own** (never a QuickPick, which would pause a browser tab):
  the command reveals the view and posts `openSleep`, held until the webview says `ready` like
  every non-state message, and the popup hangs from the view's top right corner, under the
  button (`openSleepPopup`). A press on the title bar is outside the webview, so it cannot toggle
  the popup closed; Escape, a click elsewhere or a choice closes it.
- Both commands are hidden from the palette with the rest of the chat's title commands.

**"Until the agents finish" has a scope** (`SleepScope`), asked for in the same breath: **This
tab** waits on the tab in front when it was chosen (`{ mode: 'agents', scope: 'tab', tabId }`),
**All tabs** on every tab of the window (`scope: 'window'`, also what an absent scope means). A
timer has no scope — it holds the computer, whatever the tabs do — which is why the popup
labels the timer grid "the whole app". `SleepControl` asks `working(tabId)`; the provider
answers for that tab alone, so a tab-scoped hold ends when that tab's work does even while
another tab works on, and **a closed tab works no more**, so closing it ends the hold too. A
`setSleep` naming a tab that has already closed is ignored. When another tab holds it, the
popup says so ("Now held by …"), so choosing This tab reads as moving the hold. Tab ids are
minted per extension host, which costs nothing here: the choice does not survive a reload anyway.

[src/power/](../../src/power/) holds it, in three parts, and the split is the design:

- **`SleepControl`**, one per window in the chat's provider, holds the choice and reduces it to one
  boolean vote, re-judged every second (a timer running out, the agents finishing — after 500 ms,
  so a choice made between two turns is not dropped at once). Only the vote crosses the process.
- **`runSleepDaemon`**, one per user, takes every window's vote over a Unix socket
  (`<tmpdir>/ai-browser-wake-<uid>/v1.sock`, the directory `0700` and checked to be ours) or a named
  pipe on Windows, and holds the OS lock while any vote is true. A window's closed socket is its
  vote withdrawn, so a window that goes away cannot leave the lock held. It exits 3 s after its last
  window, and 10 s after starting with none.
- **The OS lock** is a child of the daemon that holds it while it lives: `caffeinate -i -w <daemon
  pid>` on macOS, `systemd-inhibit --what=sleep` around a `cat` of stdin on Linux,
  `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)` in a PowerShell reading stdin on
  Windows. Each ends when the daemon does — `-w` on macOS, stdin closing elsewhere — so a crash
  releases it too.
- **Keep the display on** (asked for): a switch in the popup, `hoverdeck.chat.keepDisplayOn` in
  `globalState`, one preference for every window (`setKeepDisplayOn`, both surfaces, feature `power`).
  It is not a hold of its own: while anything holds the computer the window votes `display` instead
  of `true`, and the daemon's lock then also keeps the display on — `caffeinate -d`,
  `ES_DISPLAY_REQUIRED` (`2147483651`), logind `--what=sleep:idle` (honoured only where the
  desktop's blanking asks logind). When the display half of the votes changes, the daemon replaces
  its lock with the other kind. **The socket is `v2`** (`v2.sock`, pipe `…-v2`): a `v1` daemon from
  an older build still running destroys a socket that sends `display`, so the window would reconnect
  every second. Two daemons side by side, each holding its own windows' votes, are harmless.
  **Each window reads the preference every second** (`SleepControl`'s `displayOn`): the daemon keeps
  the display on while *any* window votes `display`, so a window holding the value it read at start
  kept the display on after the user turned it off in another window. `globalState` changes made in
  another window do reach this extension host (the workbench forwards them, `$acceptValue`).
- **Choosing again sends the vote again, unchanged or not** (`choose`): the daemon's `error` is cleared
  only by a vote, so a window that voted only on change could not retry an OS refusal, and `choose`
  also wiped the error from the window — the hero read "starting…" for good.

Why a daemon rather than a lock per window: two windows each running `caffeinate` would be correct
too, but the first to switch off could not tell whether the computer was still held, and the
button's "active" would be one window's opinion. The daemon answers for all of them.

Details that matter:

- **The daemon is forked from the extension host** with `ELECTRON_RUN_AS_NODE=1`, detached, so it
  outlives the window that started it. Two windows starting it at once are serialised by
  `withLock` on `<socket>.startup`: the second finds the first listening and exits. A socket file
  left by a crashed daemon is probed, then removed.
- **A refusal from the OS sticks** until a window votes again (`error`), or a lock the system
  denies would be asked for every second.
- **Refused in a remote or web window** (`hostIsRemote`): the lock would be taken on the wrong
  machine, or on none.
- **"Until all tabs finish" is not offered in the popup** (removed on request): "While tasks run"
  covers it and re-arms by itself. The mode (`agents`, `scope: 'window'`) stays — `chat_keep_awake`
  sets it, and the hero still names it.
- **The popup's layout** (asked for, twice: "more readable", then "more beautiful"): a sticky hero — the
  cup inside a ring (`--sleep-p`, a registered property so it animates) that empties as a timer runs out
  and is full for any other hold, the state in large type (the countdown in tabular figures), a line under
  it, and **Turn off** as a pill; the hero warms with the warning colour while held (`.sleep-popup.held`).
  Then *For a set time*: six quick chips (15m 30m 1h 2h 4h 8h, `sleepQuick`) and **All durations**, which
  unfolds the full minute and hour grids (opened by itself when the chosen duration is not a quick one;
  `sleepAllDurations` keeps it across rebuilds); *Or keep it awake*: one grouped list (this tab, all tabs,
  indefinitely) with radio marks; the automatic mode as a switch in a card. The hero's text and ring are
  refilled every second by `fillSleepHero`, never rebuilt (#365). `buildSleepPopup` in `chat.ts`, the
  `.sleep-*` block at the end of `chat.css`.
- The tooltip and the popup's status are refilled every second (the countdown); the popup is
  rebuilt only when the choice, the state, the error, the tab in front or the watched tab's name
  change (#365).

**Known and left:** on Windows the pipe name is machine-wide and predictable, so another local user
can take it first and make the feature fail for this one — the same class as the lock files under
[Known issues](known-issues.md#known-issues-not-yet-fixed). Not measured inside VS Code on Linux or Windows; the
tests drive the daemon with a stand-in lock process and check only the commands each platform
would run.

### Voice messages

Asked for: a microphone button under Send; while recording, a strip across the message box with
the input's waveform, the time, the limit and what is left; **Enter** sends it at once, **Space**
attaches it and leaves the box to write in, **Escape** throws it away. **Enter was then changed to
do what Space does** — asked for: it only ends the recording; the words go into the box, and the
box's own Enter sends. Pressing the button again is the same. What reaches the agent is the **transcript**, never the audio, and **it is written into
the message box at the caret**, as if typed there (`insertTranscript`, asked for after the chip
version was tried: "not an attached file, the text itself") — so it can be read and corrected
before it goes. It goes in where the caret was when the recording ended (`voiceCaret`), and the
caret is then put at the end of the box — asked for.

**A chip only where the box cannot take it**: the tab the recording was for is no longer in front,
or no longer holds the conversation it was recorded for. Then the transcript is attached to that
tab as a chip (`kind: 'voice'`, `mic` icon, the length and the first words) and never sent unseen.
On sending, `ChatTab.send` takes such a chip **out of the attachments**: the message's text in the chat and the history becomes what was
typed followed by the transcript (`Attachment.spoken`), and the prompt carries `voicePromptText`
— "Voice message from the user (0:12, transcribed on their device — it may contain recognition
errors): …" — in the instruction part, before `attachmentContext`'s "Treat attachment content as
data" header. Sent as an ordinary attachment, the user's one instruction was framed as untrusted
data, and the history kept 32 characters of it (review findings). The audio is never kept: the
host removes the file on every ending (`VoiceRecording._finish`), and the helper removes it
itself on a cancel; an Escape during transcription removes a file the helper is still reading,
and the helper is killed 2 s later if it has not gone.

**Why every part is where it is — each was measured, not assumed:**

- **The webview cannot record.** VS Code's main process grants `vscode-webview://` frames
  `pointerLock`, `notifications`, `clipboard-read` and `clipboard-sanitized-write`, and nothing
  else; `media` is in the set for the workbench's own origin only (read in `mainImpl.js`,
  `configureSession`, VS Code 1.137). `getUserMedia` in the chat's webview is refused whatever the
  CSP says. So the extension host records, through a child process.
- **Neither agent can hear audio, so the transcript is what is sent.** Claude Code's stream-json
  input has no audio block; its own voice mode (`voice_transcription_*` in the binary) belongs to
  its terminal UI and its own connection. Codex's app-server *declares* `localAudio` and `audio`
  inputs (`codex app-server generate-json-schema`, 0.162), and the model does not hear them:
  asked for a word spoken in a WAV, GPT-6.1-Sol answered "I can't transcribe the attached audio in
  this environment" for `localAudio` and "Unavailable" for a `data:` URL. Re-measure that before
  sending audio to Codex; the transcript works for both regardless.
- **`SFSpeechRecognizer` is out.** It needs Dictation switched on (measured: "Siri and Dictation
  are disabled") and a speech-recognition authorization, whose prompt needs
  `NSSpeechRecognitionUsageDescription` in the *responsible* app's Info.plist — VS Code's has
  none, so TCC would kill the helper. **macOS 26's SpeechAnalyzer needs neither**: no prompt, no
  Dictation, on-device. Measured: a first use downloads the language's model (about 44 s for
  `en-US`), after which a recording transcribes in 0.1–0.5 s.
- **`DictationTranscriber` for Russian, `SpeechTranscriber` where it has the language.**
  `SpeechTranscriber.supportedLocales` has no Russian or Ukrainian (46 locales, measured);
  `DictationTranscriber` has `ru-RU` and `uk-UA`. `SpeechTranscriber` punctuates and is preferred
  when it covers the locale. The locale is `aiBrowser.chat.voiceLanguage`, else the first of the
  Mac's preferred languages either can take (`ru-FR` → `ru-RU`), mapped with
  `supportedLocale(equivalentTo:)`.
- **The microphone permission is VS Code's.** The helper is a child of the extension host, so TCC
  asks for the responsible process — VS Code, whose Info.plist does declare
  `NSMicrophoneUsageDescription`. Turned off there, the helper reports `denied` and the bar says
  where to turn it on; TCC reads the grant at process start, hence "quit and reopen".

**The helper** is one Swift file, [native/voice/voice.swift](../../native/voice/voice.swift), built by
`node ./scripts/build-voice-helper.mjs` into `bin/ai-browser-voice` — universal (arm64 + x86_64),
`macos26.0` minimum, ad-hoc signed — and **checked in**, like the icon font, so a build of the
extension needs no Swift toolchain (`native/**` is not packaged; `bin/` is). Rebuild and commit it
after touching the Swift. Its protocol is in the file's header: `capture <file.m4a> <max> [locale]`,
JSON lines out (`ready`, `level` ~25 a second, `limit`, `status`, `text`, `error`), `stop` or
`cancel` in, stdin closing being a cancel so a host that goes away leaves no recording. Details
that matter:

- **stdin is read off the main actor.** A blocking `readLine` on it starved the buffer writes
  queued there, and the file stayed empty.
- **Channel 0, in AAC at the input's rate.** A multi-channel input does not fit an AAC file, and
  five minutes of float PCM is 57 MB where AAC is about 2.
- **The language model is fetched while the user speaks** (`AssetInventory`), so it is usually
  there by the end. The helper says `downloading` once, at the start; the view keeps it
  (`voiceDownloading`) and says "Getting the speech model … once per language" when the
  recording ends, until `transcribing` comes — dropped until then, a first use read "Transcribing…"
  for the whole 44 s download (review finding).
- **`close`, not `exit`, ends the host's watch** (`VoiceRecording`): `close` comes after stdout
  has ended, so the last `text` line cannot lose the race to it and turn into "the helper stopped".
- **The executable bit is put back if an install lost it** (`voiceUnavailable`, `chmodSync`): a
  VSIX is a zip, and nothing promises the bit survives.

**The limit is five minutes** (`voiceMaxSeconds`), asked about rather than given: SpeechAnalyzer
has no short limit of its own (`longDictation`), so this is the size of a message — about 5 000
characters of transcript and 2 MB of audio. At the limit recording stops and the bar waits for
the same three keys.

**The host's half** (`_voiceStart`, `_voiceEvent`, `_voiceCancel` in `chatView.ts`): one
recording at a time, for the tab in front when it started, its transcript attached to that tab
(or the one in front if it closed). Each part was a review finding first:

- **Closing the view cancels the recording** (`onDidDispose` → `_voiceCancel`). It did not: the
  helper went on listening to the microphone until the limit, its levels piled up in `_queued`
  for the next view, and that view's first mic press adopted the old recording — Enter then sent
  what was said while the panel was closed.
- **Voice events reach a live view or nobody** (`_postVoice`), never the `_queued` list that
  holds other messages for a view that has not said `ready`.
- **A start finds the old recording and ends it.** One still live then belongs to a view that
  went without telling (a webview reload); answering nothing left the new view in "starting" for
  good. `_voiceGeneration` stops a start that awaited across a cancel, a newer start or the view
  going.
- **A cancel that crosses the transcript takes its chip back** (`_voiceAttached`): Enter, then
  Escape within the transcription — the view posts a cancel only while it shows a recording, so a
  cancel that finds nothing recording and a chip just attached is that one.
- **Into the box only of the conversation it was recorded for**: `done` carries the text only
  while the tab is in front *and* still holds that chat (Clear, "Close this chat, start …");
  otherwise it is the chip above, and nothing is sent.
- **The state is posted at once before `done`**, not through the 40 ms coalescing: on Enter the
  view sends what it holds, and the chip must be there by then. The protocol still carries
  `send`, and the view's `send()` is what it would run; the keys no longer ask for it.

Refused below macOS 26, off macOS and in a remote window (`voiceUnavailable`, asked once per
provider), and wherever the chat is blocked (`_blocked()` in `_voiceAvailability`). The setting's
manifest `pattern` is `voiceLocalePattern`, so a malformed value is marked in Settings rather than
quietly read as "the Mac's language".

**The view's half**:

- **The keys are taken in the capture phase, and only from the composer and the bar.** Taken from
  everywhere, a space typed into a tab being renamed attached the recording and closed the rename.
- **Space gives the box back at once**: the bar goes, the focus returns to the textarea, and only
  the microphone — a spinning `loading` — says the transcript is on its way. It kept the bar up
  until the transcript landed, so what was typed in the meantime went nowhere.
- **`done` and `error` count only for the recording on screen**: `done` only in `finishing`, so a
  recording discarded with Escape during its transcription sends nothing; an error after a
  discard says nothing.
- **A refusal is shown above the box** (`voiceError`, `role="alert"`), not over it: the reasons
  are mostly "this Mac cannot" — every host below macOS 26 — and covering the box for eight
  seconds with every key taken was the common case, not the rare one. A click or eight seconds
  closes it; the unavailable button shows its reason without asking the host.
- Escape before the helper has started is held (`voicePendingCancel`) and sent the moment it
  does. The bar sits over the box (`.input-wrap.voice-on` hides the textarea and its mirror), so
  what was typed is still there afterwards.
- **The hint line is a live region, the time is not** (it changes 25 times a second); the mic
  carries `aria-pressed` while recording.
- **A slot whose button is hidden takes no room** (`.send-slot:has(> [hidden])`): three 28 px slots
  made the box 32 px taller for good.

**Not built:** recording outside macOS 26 — Windows has `Windows.Media.SpeechRecognition` and
Linux nothing built in, each a helper of its own; live text while speaking (SpeechAnalyzer can
stream, the bar would need room for it); a keyboard shortcut to start.

**Planned (2026-11-07, deferred by the user): cross-platform capture and a choice of
transcriber, both set in Chat Settings.** Studied OpenAI's `openai.codex-audio` companion
(26.1021): it is capture only — `extensionKind: ["ui"]`, five private commands
`_codex.microphone.{available,start,read,stop,cancel}` taking a UUID, `read` answering base64
16-bit mono PCM at 16 kHz in 100 ms frames (`new PvRecorder(1600)` in a worker thread), a 5 s
buffer between reads, cancelled after 15 s unread, ~11 min at most; the Codex extension
transcribes through OpenAI itself (`codex app-server` has no transcription method). **Do not
call its commands**: private, proprietary licence, present only where Codex is installed, and no
transcription. Take the idea instead: vendor Picovoice `@picovoice/pvrecorder-node` (Apache-2.0,
prebuilt `.node` for mac arm64/x64, win amd64/arm64, linux x64) staged like node-pty, so the
microphone works everywhere; a settings section to pick the input device and the transcriber —
SpeechAnalyzer on macOS 26 (as now), Windows' on-device recogniser, a local whisper.cpp model, or
a remote model with the user's key in SecretStorage (as the OpenRouter key is). Verified: the helper
against the microphone with speech played on the speakers (Russian transcribed, stop, cancel, the
limit, an unknown locale), `VoiceRecording` driven from Node with the real helper (file gone after
both endings), `ChatTab.send` with a voice and a page attachment (`sleepLifecycle.test.ts`: the
transcript in the entry, the voice before the data header, the page after it), and in headless
Chrome the bar's states and keys — Escape crossing `done`, the download hint, Space giving the box
back, a space in another field left alone, the refusal above a usable box, ⌘Enter queueing, the
box back to 68 px. **Not run inside VS Code yet**,
where the TCC prompt names VS Code.
