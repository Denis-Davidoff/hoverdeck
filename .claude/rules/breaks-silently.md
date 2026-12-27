---
paths:
  - "src/**"
  - "preview-src/**"
  - "scripts/**"
  - "package.json"
  - "media/**"
---

# HoverDeck reference: Things that break silently

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Things that break silently

No compile error for any of these — they only surface at runtime.

**Items 32–38, 40, 47, 48, 65, 69 and 70 describe the page-side title marker, which no longer
exists** — see [Where a share is visible](browser-tools.md#where-a-share-is-visible). They are kept because each
one is a rule about writing into somebody else's document, and that is exactly what a future
"just put a badge on the tab" would do again; read them as reasons the mechanism went rather than
as invariants to uphold. Item 30 is the one with a live remnant — a marker an older build wrote
can still be on an open page — but read it with #147: `stripMarker` catches such a marker only in
a title read from the page, never in `BrowserTab.title`. What actually removes it is
`legacyMarkerRemoval`, on the first session opened against that tab.

1. **`format` other than `iife`** in esbuild → the panel script never runs, panel has no
   working controls.
2. **`.ttf` not loaded as `dataurl`** → CSP blocks the font, icons render as empty boxes.
3. **A `<script>` without a `nonce`** → blocked by CSP.
4. **`ai-browser-settings` id out of sync** between `aiBrowserView.ts` and
   `preview-src/index.ts` → `Could not load settings`, blank panel.
5. **`out/**` listed in [.vscodeignore](../../.vscodeignore)** → the VSIX builds but contains no
   extension code (`main` points into `out/`). The inherited `.vscodeignore` did exactly that,
   because the monorepo bundled into `dist/`. Fixed — do not reintroduce.
6. **A resource outside `media/`** → will not load; `localResourceRoots` only permits that
   directory.
7. **A command with no `onCommand:` activation event.** A `contributes.menus` button renders
   before the extension activates, so clicking it silently does nothing until the extension
   happens to be activated by something else — which makes it look like it works while you are
   developing. Implicit activation from `contributes.commands` needs `engines.vscode` at
   1.74 or later; every command here also gets an explicit `onCommand:` entry.
8. **Forgetting `npm run compile` after a clone** → `media/index.js` is not in git, panel is
   blank.
9. **A `StatusBarItem.backgroundColor` other than `statusBarItem.errorBackground` or
   `statusBarItem.warningBackground`** → ignored, and the item renders with no background at
   all. Those two are the whole supported set; a `ThemeColor` of our own typechecks fine and
   does nothing.
10. **Any notification, dialog or `ProgressLocation.Notification` shown while a browser tab is
    visible** → the page is replaced by a screenshot and a "Paused due to Notification" overlay,
    and clicks do not reach the page until it is dismissed. See
    [A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser).
    Confirmations must go through `confirm()` in [src/core/notify.ts](../../src/core/notify.ts).
11. **Testing a proposed API with `in`** (`'browserTabs' in vscode.window`) → true whether or
    not the proposal is granted, because the getter is always defined and throws only when read.
    Reports the API as available on exactly the hosts where it is not. Use
    `isBrowserApiGranted()`; see
    [Presence is not permission](proposed-api.md#presence-is-not-permission-in-lies-about-the-grant).
12. **Assuming `argv.json` is under the home directory** → a portable install
    (`VSCODE_PORTABLE`) or a build run from source (`VSCODE_DEV`) reads a different file, so the
    grant is written where nothing looks for it.
13. **`claude mcp add --scope local`** (or telling a model to run it) → the entry lands in
    `~/.claude.json` and **overrides** the project's `.mcp.json`, so every later Connect
    rewrites a file nothing reads. Symptom: the assistant reports no tools and reconnecting
    never helps. Use `--scope project`; see
    [The port moves](mcp-server.md#the-port-moves-and-the-config-remembers-the-old-one).
14. **Identifying our own config entry by name or URL rather than by token** → the name has
    changed between releases and the URL is exactly what goes stale, so a repair matching on
    either silently skips our own entries, or rewrites another window's live one.
15. **Replacing a whole Codex table during the unattended repair** → anything the user added to
    it (`startup_timeout_sec`, `enabled_tools`, comments) disappears with no error. Repair edits
    lines; only the connect path may replace a table.
16. **Writing `~/.codex/config.toml` without the lock, or under a different lock name than the
    other writer uses** → several windows repair the same global file on startup, and two
    interleaved read-modify-writes lose an entry or corrupt every MCP server the user has.
17. **Renaming a config entry onto a name that is already taken** → two tables with the same
    header is TOML that does not parse; the JSON equivalent silently overwrites somebody else's
    server. Check the target name is free or already ours first.
18. **Replacing only the first line of a TOML value** → a multi-line value (a triple-quoted
    string, an array left open) leaves its continuation and closing delimiter behind. Use
    `valueEndLines` and replace the whole range.
19. **Reading `server.url` after an await on an unattended path** → the getter is backed by the
    live port and goes `undefined` on dispose, so a config gets an empty `url`. Capture it
    first.
21. **A snapshot selector that only *describes* an element rather than resolving to it** →
    `click` and `fill` use `document.querySelector`, which returns the first match, so two
    buttons with no `id` and no `name` shared the selector `button` and "press Delete" pressed
    Save. Every selector is now checked with the same call its consumer will make; an element
    that cannot be addressed is listed without one.
22. **Disposing a `CDPClient` without settling its outstanding work** → `dispose` tears down the
    `onDidClose` subscription before it can fire, so commands in `_pending` and waits in
    `_waiters` are never rejected and their callers hang. Both go through `_failPending`.
23. **Leaving `&` unescaped in an HTML attribute** → the browser decodes entities when reading
    the attribute, so a value containing the text `&quot;` comes back as a bare quote. In the
    settings JSON that means `JSON.parse` throws and the panel stays blank. Escape `&` first.
24. **Writing to a child process's `stdin` with no `error` listener** → a stream error with no
    listener is thrown, so an `EPIPE` from a clipboard helper that exited early becomes an
    unhandled exception in the extension host instead of the file fallback.
26. **Leaving a sub-table behind when renaming its parent table** → TOML implicitly recreates
    the old parent from `[mcp_servers.<old>.<sub>]`, so the settings are lost to the renamed
    server and a second, urlless one appears.
27. **Replacing a whole `http_headers` inline table** → any header the user added is deleted,
    silently, on every window start. Merge, and set only `Authorization`.
28. **Stripping a comment from a TOML value that `scanLine` already handled** → `unquote` ran
    `/\s*#.*$/` over text whose comments were gone, so `url = "http://h/mcp#frag"` came back as
    an unbalanced `"http://h/mcp`. Only the scanner can tell a real comment from a `#` inside a
    string.
29. **Opening a cached async resource without guarding the in-flight open** → two calls
    arriving together both see no cache and both open; the second overwrites the first, which
    is then never disposed. `BrowserController._sessionFor` shares the pending promise and
    keeps a token so a session arriving after a `dispose` closes itself.
30. **Reporting a page title without `stripMarker`** → the marker this extension appends to a
    shared tab's title (🔗 / 🤖) travels into tool results and screenshot file names, and an
    agent reads it as part of the page.
31. **Short-circuiting `_resolveTab` for a paused share on *every* caller** → a lost share is
    meant to pause the assistants, and pausing the user too makes a toolbar screenshot answer
    "No browser tab is open" with another tab open in front of them. User paths pass
    `user: true`.
32. **Installing a page-side marker without `Page.addScriptToEvaluateOnNewDocument`, or
    without keeping its identifier** → the marker disappears on the first navigation, or comes
    back after un-sharing on the next page load.
33. **Removing a page-side marker without also disarming what will re-install it** → tearing
    down a CDP session takes the *registration* away and nothing else, so the title suffix and
    the `MutationObserver` keeping it there live on in the document; and a `DOMContentLoaded`
    listener left armed re-installs both after the removal, into a page whose
    `window.__aiBrowserShareMarker` has been deleted, so nothing can ever reach them again.
34. **Letting `set` and `clear` on the same page-side installer overlap** → the clear finds
    nothing installed yet and is a no-op on both halves, then the install completes behind it and
    the thing just removed is back, with its identifier no longer held by anyone. Serialise them.
35. **Recording page-side state before the call that establishes it succeeds** → the failed
    install is remembered as done, and the "already in that state" short-circuit then suppresses
    every retry for the life of the session.
36. **Moving the single cached CDP session for a one-off read of another tab** → the session
    that is dropped takes its page-side registrations with it, so a screenshot of one tab
    disarms the share marker on another (visible only on that tab's next reload) and discards
    the console buffer an assistant was collecting. Borrow a throwaway session instead —
    `_borrowSession`.
37. **Changing which tab is shared without serialising against tool calls** → a call arriving
    mid-transition drops the session the cleanup is using, leaving the marker on a tab nobody
    is sharing and no later `stopSharing` able to reach it, and the call itself fails with an
    internal sentence about a replaced session. Transitions go through `_transact`; tool paths
    await `_settle()`.
38. **Covering a failure inside a best-effort cleanup that has a second route** → the caller
    cannot tell "done" from "the channel died", so the fallback never runs.
    `ShareIndicator.clear()` reports instead.
39. **Attributing a `tools/call` only when the client is recognised** → only `initialize` names
    a client, so an assistant that does not echo `Mcp-Session-Id` drives the shared tab while
    its marker still says nobody has picked it up.
40. **Resuming a superseded async open without re-checking what it was for** → the retry comes
    back for a tab that is no longer the subject and drops the session of the one that is (a
    share moving is the common case, and the marker's registration goes with the session), or
    runs after `dispose` and leaves a session with nothing left to close it. Set `_disposed`
    before tearing anything down, and have the arriving session check what it was for. (The
    guard this once named, `_stillWanted`, went with the single cached session — see item 66.)
41. **Reading a quoted TOML key as absent** → `"url" = …` is the same key as `url = …`, so a
    writer that misses it adds a second definition, and two definitions of one key is TOML that
    does not parse — taking every MCP server in the file with it, unattended, at window start.
42. **Handing over a CLI command with no credentials** → the entry it creates answers 401 on
    every call, and the fallback is offered precisely when the config could not be written, so
    there is nothing else to fall back to.
43. **Treating the presence of a header as authentication** → a config copied from another
    project keeps the right URL and the wrong token, and the check reports it as correct while
    every call 401s. Compare the value; trust only what cannot be read.
44. **JSON-escaping a value into an XPath literal** → XPath 1.0 has no escape mechanism inside
    string literals, so an id containing a quote produces an expression that no engine accepts.
    Quote with the other delimiter, or `concat()`. Verified with `xmllint`.
45. **Creating a webview panel with `preserveFocus` and then revealing it without the options**
    → the reveal takes focus anyway and the flag on `createWebviewPanel` buys nothing.
46. **A cancelled element pick that still delivers** → cancellation stops the *wait* for the
    click, not the extraction after it, so a superseded pick overwrote the newer one's
    clipboard. Check the token again before delivering.
47. **An unbounded best-effort CDP call inside a serialised transition** → `CDPClient.send` has
    no timeout, so a page that has stopped answering never settles the transition, and
    everything queued behind the gate — every tool, every user command, the recovery command
    included — hangs with no error. It was bounded with a `bounded` helper; both that helper and
    the page-side work inside a transition are gone, so the rule survives without a call site —
    if a transition ever talks to a page again, bound it.
48. **Ignoring `exceptionDetails` on `Runtime.evaluate`** → CDP answers a page-side throw with a
    *successful* reply, so a failed install is recorded as done (suppressing every retry) and a
    failed cleanup reports success (skipping the caller's second route).
49. **A parameter property in a module `npm test` loads** → Node strips types rather than
    compiling them, so `constructor(private readonly x)` fails at load with
    `ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`, exactly like `enum`. A type-only import is erased at
    runtime but **not** at typecheck time, so it still drags the imported file into the test
    project — declare the structural slice instead. `shareIndicator.ts` did exactly that with a
    `PageChannel` interface; it no longer needs one, having stopped talking to pages, but the
    rule is unchanged and the next leaf module to need a channel should do the same.
50. **Parking the caller in a field instead of passing it** → two overlapping `tools/call`s and
    the second one's cleanup clears the field under the first, so a call acts on another
    assistant's tab. Tolerable while it only decided a label; not once it decides the tab.
    `Tool.run(args, caller)`.
51. **Letting a paused assignment fall through to a broader one** → the assistant resumes on the
    page everybody else follows, which undoes the user's instruction exactly as thoroughly as
    resuming on the focused tab. The first key with anything to say decides.
52. **Listing every tab to an assistant that was given one** → the user bounded what it can see,
    and the list hands back every other address in the window, one-time links and query-string
    tokens included.
53. **A tool that forgets to pass the caller** → the caller is optional, because that is how a
    command the user pressed is told apart from an assistant's call, so a missing argument does
    not fail — it silently acts on the *user's* tab. `browser_screenshot` did exactly that.
54. **Computing "what may this caller see" from "does it have an assignment"** → a *paused*
    caller has none, so it fell through to the full tab list at the very moment its assignment
    was meant to be protecting it.
55. **Reading a command argument from an `editor/title` menu as your own parameter** → VS Code
    hands that command the editor's resource, so the first argument is a `Uri`; the share
    commands resolved a key from it and threw, which stopped the entry that matters most. Guard
    with a shape check (`isShareTarget`).
56. **Leaving one field window-wide while its neighbours became per caller** → the model's own
    tab selection redirected another assistant's calls and reported `selection: "selected"` to a
    caller that had selected nothing. Anything a caller can set belongs in a map keyed by
    `callerKey`.
57. **Clearing a per-caller map wholesale when one entry was meant** → giving a tab to Claude
    took Codex's chosen tab away with it, and its next call silently followed Claude's page.
    The mirror image is just as real: deriving *one* key from the assignment misses the pins of
    the callers it also shadows — a conversation's pin lives under `session:<id>`, so it
    survived an assignment made to its assistant and came back the moment that was released.
    Ask each entry where it resolves now.
58. **State that identifies a caller living on the server instance** → a restart from a setting
    change makes every live conversation anonymous, and an assistant that had been given a tab
    goes back to following the user. `McpLifecycle` owns `Mcp-Session-Id` → assistant.
59. **Cleaning up a closed tab only when it was assigned** → the ordinary case leaks its CDP
    session (still counting against the limit) and keeps whatever was picked on it, keyed to a
    tab that no longer exists.
60. **Clearing a picked element only on the assigned path** → an unassigned caller reads the
    previous document's element after a same-tab navigation, with `hasSelectedElement` still
    saying yes. It belongs to the tab being navigated, whoever asked.
61. **Reporting a tab's whole usage history against one assignment** → a fresh assignment looks
    like work in progress, which hides the "not picked up yet, restart it" hint that the two
    marker states exist for.
62. **A gesture that shares before it can fail** → the connect paths that return early never
    mentioned the assignment made a moment earlier, so closing that tab later paused an
    assistant with advice about a share the user did not remember making. Every failure path
    carries `scopeNote`.
63. **`_dropSession()` with no argument now closes every tab's session** → it used to be the
    only session there was. Two paths in `navigate` still called it that way, taking another
    assistant's console buffer and marker registration with them.
64. **A method reference where a call was meant** (`selection: this._selectionKind`) →
    `JSON.stringify` drops function properties, so the field simply vanished from the result
    with no error anywhere.
65. **Scanning for the marker separator only once** → a thin space is a real typographic
    character, so a page whose own title reads `1 000 Orders` defeated the scan and leaked our
    glyph into `browser_html`.
66. **One cached CDP session while assistants are on different tabs** → it is dropped and
    re-opened on every alternating call, and the console buffer — the only reason it is cached —
    is lost each time. One session per tab, bounded, and eviction passes over the tabs somebody
    is assigned to.
67. **Fixing a redirect one level up and leaving the fallback window-wide** → the per-caller pin
    stopped one caller's selection from redirecting another, while `_lastTab` — written by
    `selectTab` and by `shareTab` — kept doing it in the focus state that is most common.
68. **Evicting by "least recently acquired" while calls are in flight** → the longest-running
    call is at the front of the queue, so an unrelated assistant's activity stops it with the
    internal `CDP client disposed`. Pass over what is claimed, and never evict the session that
    has just arrived.
69. **Caching what a page is supposed to be showing** → the page owns the handle and can take
    the marker off, so a cached "already applied" makes every later attempt send nothing.
70. **Searching a whole document for something that only exists in one element** → a decoy
    matches first, the page's own content is edited and the real thing is left behind.
71. **A menu entry gated on a context key that means something else** → `claudeInstalled` is
    "the Claude Code *extension* is installed", and gating the share entry on it hid it from the
    exact setup the feature targets (Claude Code driven from a terminal through `.mcp.json`).
72. **Naming a command title in a message while renaming that command** → the sentence points at
    a palette entry nobody can find. Renames have to sweep `l10n.t` strings and the README table.
73. **Gating a "give this tab away" entry on focus rather than on existence** → with no browser
    tab open at all the menu still offered to hand one over, and the connect rows still promised
    "and share this tab". Two different facts: nothing focused is ordinary, nothing open is not.
74. **A static title that describes a conditional action** → a palette entry is one string for
    every state, so "Connect … and Share This Tab" promised a share in a window with no browser
    tab. Conditional wording belongs where it can be conditional — a menu label built in code.
75. **Packaging whatever the working tree happens to contain** → `.vscodeignore` is an allowlist
    by omission, so a file this extension's *own* command writes into the project root
    (`.mcp.json`, carrying the workspace token) rode into the VSIX. Check `unzip -l` after
    adding any tool that writes at the repository root. **It happened a second time** with
    `.ai-browser/`, the report directory `assistants.ts` creates when handing an element to
    Claude Code — and git hid it, because that directory gets its own `.gitignore` of `*` on
    creation, so `git status` is clean while `vsce` packs it anyway. A clean working tree is not
    evidence that the package is clean; only `unzip -l` is. **And a third time** with `.claude/settings.local.json`,
    Claude Code's per-machine permission rules, written into the repository root during a session
    and ignored by the user's *global* git ignore — so no file in this repository mentions it,
    and `vsce` packed it. `.vscodeignore` now lists `.claude/**`. **And a fifth time** with `vs-code-tab-browser-ultimate/`, a clone of the frozen AI Browser repository kept in the working tree and hidden by `.git/info/exclude`: the HoverDeck VSIX grew from 274 files to 12 682 (80 MB) with nothing in `git status`. `.vscodeignore` lists it; a file count far from the last release's is the tell.
76. **Two element kinds sharing a centre dot** → the icon is the only label a primary button
    has, so the toolbar shows the same picture for two different actions and the `Cmd+Alt+C`
    chord looks like it fires at random. The old grid check only compared dots *within* a kind;
    `check-manifest` now also asserts they differ across kinds.
77. **A manifest guard that names one menu by hand** → moving entries into a nested submenu
    took eight of the twelve commands out of the guard's reach, and a check that inspects
    nothing still reports success. `check-manifest` now sweeps every declared submenu rather
    than `aiBrowser.elementMenu` alone.
78. **Pairing a selector with `tab.url`** → both path builders are rooted in the node's *own*
    document, so an element inside an iframe gets a selector the top page will never resolve,
    advertised against the top page's address. Read the URL from
    `ownerDocument.defaultView.location.href` instead, so both halves describe one document.
79. **`showInputBox` without `ignoreFocusOut`** → it closes the moment it loses focus and
    resolves `undefined`, which every caller here reads as "cancelled" and answers with
    silence, so the report is "Enter does nothing". Worst on a box opened from the status bar
    menu: the quick pick hides first and restores focus to `previousFocusElement`, and when that
    element has no `offsetParent` — what happens to a status bar entry VS Code has re-rendered,
    and ours re-renders on every share change and every `pulse` tick — the controller falls back
    to `returnFocus()` into the editor group, which can land after the box is already up.
80. **An empty value that is falsy and therefore silent** → `showInputBox` resolves `''` when
    Enter is pressed on an untouched box, and a placeholder that looks like a value invites
    exactly that. `if (url)` then returns without a word, which is the same symptom as the item
    above from a completely different cause. Refuse it in `validateInput` instead.
81. **Deciding "does this already have a scheme" with a pattern** → `^[a-z][a-z0-9+.-]*:`
    matches `localhost:3000`, so the check reads `localhost` as the scheme and leaves the input
    alone; the browser is then handed an address it cannot open. Compare against the list of
    schemes actually recognised — `hasKnownScheme`.
82. **Prefixing a scheme without parsing the result** → anything at all becomes a
    URL-shaped string (`https://hello world`), and the browser opens a broken tab instead of the
    caller reporting that it could not be understood. **Parsing is not sufficient either**:
    `new URL()` invents a host rather than failing, so a filesystem path, a relative path, a
    protocol-relative URL and a Windows drive letter all came back as valid URLs pointing at
    hosts nobody named. Require an authority shape and a non-empty `hostname` as well.
83. **Prefixing a scheme onto input that already declares an unknown one** → `ws://host` became
    `https://ws://host`, which parses with hostname `ws`, so the mangled form was opened
    silently. Test for `scheme://` separately from the known-scheme list, and relay rather than
    rewrite.
84. **Normalising an argument whose type is wider at runtime than in its signature** →
    `aiBrowser.show` is typed `string` and is reachable through `executeCommand`, which is
    untyped; `input.trim()` on the `vscode.Uri` that used to work became a `TypeError` and the
    open was lost.
85. **Guarding only the parse when the call before it can also throw** → a page-side throw comes
    back as a *successful* CDP reply carrying `exceptionDetails`, which `evaluateOnNode` turns
    into a rejection, so a fallback wrapping only `JSON.parse` never ran and the whole element
    pick died with an error toast instead of falling back.
86. **Reading an unknown `scheme:` as `host:port`** → `tel:+361234567` and `localhost:3000` are
    the same shape, so a check that only knew `scheme://` mangled `magnet:?xt=…` into
    `https://magnet:?xt=…` and refused the rest outright. Only what follows the colon separates
    them: a port is digits. Test the Windows-drive form first, or `C:\dev` reads as scheme `c:`.
87. **Passing a `vscode.Uri` to `workbench.action.browser.open`** → it reads a non-string
    argument as its undocumented options object (`typeof e == "string" ? { url: e } : e ?? {}`),
    which has no `url`, so the editor opens a blank tab and says nothing. Convert with
    `toString(true)` first, as `api.open` and the external URI opener do.
88. **Promising a locator that cannot be reconstructed** → the CSS builder walks `parentElement`,
    which is `null` at a shadow boundary, so an element inside a shadow root yielded a path
    rooted in the shadow tree that `document.querySelector` can never reach; and a `srcdoc` or
    script-filled frame reports `about:srcdoc` / `about:blank`, an address nobody can navigate
    back to. Both read as precise and resolve to nothing.
89. **Refusing an input because it resembles ones that deserved it** → `//example.com` was
    grouped with `/Users/…`, `./rel` and `C:\dev` as "parses into a host nobody named", but its
    slashes collapse and it resolves to exactly the page meant, so a working address stopped
    working. A refusal needs its own evidence.
90. **`Open File` on a host without the built-in browser** → a `file:` URI in the webview panel
    is blocked by `localResourceRoots`, so the panel renders blank with no error. The menu entry
    is therefore gated on `shouldUseIntegratedBrowser()` rather than falling back.
91. **Treating every `stat` failure as absence** → `NoPermissions` (macOS TCC on `~/Documents`),
    a transient I/O error and a stalled mount all fail the same way as a deleted folder, so a
    bare `catch { return false }` prunes the Codex entry of a live project, silently, at startup.
    Only a clean `FileNotFound` proves absence; everything else must keep the entry. Separately,
    require the folder's *parent* to read as present, or an unmounted volume takes every project
    on it — the two guards cover different failures and neither implies the other.
92. **Pruning a config entry on "looks like ours by name"** → the per-project names in
    `~/.codex/config.toml` are shared by every window and every machine this extension has run
    on, so one of them may be another window's live entry. Only a token this machine minted
    (`mcp.token:<folderUri>` in `globalState`) identifies an entry well enough to delete it.
93. **Catching a chain's failure with the second argument of `.then`** → `p.then(f, r)` routes
    only *p*'s rejection into `r`, never one thrown by `f` itself. Moving awaited work inside the
    fulfillment callback turns that handler into unreachable code with no compile error, and the
    rejection escapes as an unhandled promise rejection — on the fire-and-forget path that was
    written to be silent. Put the guard on the tail: `.then(f).catch(…)`.
94. **Treating "I could not read it" as "it is not there"** → a `catch` that returns `undefined`
    for every read failure makes a run that never opened an existing config report itself
    complete, so the folder is marked as handled and the scan never looks at that file again, leaving
    the entry there for good. Only a clean `FileNotFound` is absence — the same rule the folder
    check already follows.
95. **Inferring that a token is unused from its folder being gone** → the MCP server authorizes
    by token and holds it in memory, and nothing watches the workspace folders, so a window whose
    folder was deleted or renamed keeps answering. Another window pruned the entry of a server
    that was serving. Liveness needs its own evidence — a heartbeat plus a grace period.
96. **Unattended deletion inside the project folder** → `.codex/config.toml` is committed and
    travels with the folder, so after a move or re-clone its entry names the old path; deleting
    it edits a version-controlled file and reports that a live project no longer exists. Prune
    the global config only.
97. **Deleting a workspace's token to keep a scan bounded** → `mcp.token:<folderUri>` is the
    workspace's *identity*, not a cache entry: remove it and the next open mints a new token,
    while the committed `.mcp.json` a re-clone restores still carries the old one. The repair
    matches by token, so it cannot see that entry to fix it — every call 401s with nothing able
    to recover it. Mark the folder as handled and keep the token.
98. **A heartbeat that follows `workspaceFolders[0]` instead of the identity being served** →
    removing or reordering the first folder of a multi-root window does not restart the MCP
    server, so it keeps accepting the token minted for the old folder while the stamp moves to
    the new one. The old folder then ages past the grace period and another window deletes the
    entry of a server that is still answering. Stamp the folder the running server was built for.
99. **Deciding what to delete outside the lock that performs the deletion** → the verdict travels
    across every await in between, so a workspace restored — or merely reopened elsewhere, which
    lifts its completion marker — in that window still has its live entry removed, and is then marked as handled
    so nothing looks again. Resolve the decision inside the lock it authorises.
100. **`void`-ing a `Memento.update`** → it persists the whole memento through the main process
    and can reject, so a discarded promise is an unhandled rejection — item 93 one layer down, in
    the helper written to fix it. It also hides partial persistence: two independent unawaited
    writes can leave a heartbeat and a completion marker disagreeing. Return the promise, order the two
    so the half that lands is the safe half, and await it inside a guarded chain.
101. **Giving the destructive reader the weaker read** → a path that *rebuilds* a config from
    what it reads must distinguish "no such file" from "I could not read it", or one transient
    error replaces a global `~/.codex/config.toml`, or a committed team `.mcp.json`, with a
    single entry of ours — and reports success. The distinction existed (`readConfig`) and was
    applied only to the repair, where the same failure merely skips a run. Check which caller
    actually removes data before deciding which one needs the careful read.
102. **An unawaited repair from a superseded `_apply`** → `_chain` serialises `_apply` but not
    the fire-and-forget repair, so two runs can be in flight and the file lock decides the order;
    the older one can land last and write the port the newer run replaced. That is the stale-port
    symptom the whole feature exists to remove, and it survives until the next window start.
    **Checking the generation after the repair resolves does not fix it** — by then every write
    has happened, and all the guard suppresses is the report and the completion markers. Ask under the
    lock, with the bytes ready, immediately before the write (`stillWanted`), and bump the
    generation *before* the disabled early return, or turning MCP off leaves the older repair
    authoritative.
103. **A `dispose()` that sets no flag** → an `_apply` suspended at `await server.start(...)`
    pushes into a `_parts` array nobody will dispose again, leaving a loopback HTTP server
    listening after the window is done with it; and the repair chain can still write the user's
    config and lay completion markers after deactivation. Set `_disposed` first, check it after each
    await, and — for the write itself — through the same `stillWanted` hook as item 102.
104. **Doing slow work under a lock whose acquisition budget is shorter than that work** → the
    prune's filesystem survey can spend `2 * statTimeoutMs` on one stalled mount, while
    `withLock` waits `attempts * retryMs` — one second — before giving up. Held across the
    survey, the config lock made every sibling window skip the file it was queuing for, which
    on session restore is all of them. Split the slow half out: survey outside, confirm inside.
105. **Deleting a parser's line range without checking what is inside it** → `codexEntries` keeps
    a table open across continuation lines, which is right for *identifying* one and unsafe as a
    *deletion* range: an unclosed `[` never closes, so that table runs to end of file — and once
    a value is left open the parser stops recognising headers at all, so the tables about to be
    removed are not even in `entries` to be compared against. One stale entry emptied the
    user's whole global Codex config, every other MCP server and the deleting window's own live
    entry with it, and the confirmation named the single entry it meant to remove. Ask
    `codexRangeDeletable` of every range, and refuse to rewrite a document that ends inside an
    unclosed value at all (`codexUnterminated`). That guard has been wrong in both directions
    since — too textual (item 114), then too structural (item 119) — and now needs both halves.
106. **One locked writer and one unlocked writer of the same file** → that is the same as no
    lock (item 16 from the other direction). `.mcp.json` was rewritten by the repair under
    `configLockName` and by Connect with nothing, so a press during any window's startup repair
    lost whichever edit landed first — on a file teams commit.
107. **Stamping liveness from a window that serves nothing** → the heartbeat wrote a
    `mcp.seen:<folderUri>` row unconditionally, so a window with `aiBrowser.mcp.enabled: false`
    — which never mints a token — left a row with no `mcp.token:` to belong to. Nothing reads it
    and nothing removes it, so it accumulates for ever in a memento that is rewritten whole on
    every update. Keep alive only what is actually being served.
108. **A refusal that looks like "nothing to do"** → both leave the file byte-identical, and only
    one means the entries are still there. A guard added without a way to report itself let a run
    that declined to rewrite a config still answer `complete`, so the caller marked as handled folders
    whose tables it had just refused to touch — and a marker is only lifted by a window serving
    that folder, which a deleted folder never has again. Give every refusal a flag and fold it
    into the same disjunction as the other incomplete states.
109. **Refusing per call where the unit of work is per entry** → one odd table stood off the
    prune of every other stale table in the file, and because a refusal left no trace in the
    report it read as the feature quietly doing nothing. Drop the entry, keep the rest, and
    report only what was actually removed.
110. **Folding a new failure into an existing refusal's *message*** → reusing the outcome was
    safe for the file and wrong for the user: a lost lock was reported as "`.mcp.json` could not
    be read or parsed — fix or delete it", about a healthy, committed file that had not even been
    opened, on a path where an unwritable `os.tmpdir()` makes the advice permanent. Reuse the
    refusal, not the sentence.

111. **A prose sweep that edits string literals** → renaming vocabulary across comments and docs
    with a script rewrote `'orphans'` inside `inheritableCSSProperties`, a set of **real CSS
    property names**, to `'leftovers'`. It typechecks, every test passes, and the only symptom is
    that `orphans` silently stops being reported as inherited in Copy Element output — in a file
    whose whole contract is being a verbatim copy of upstream. Split each line on backticks and
    transform only the prose, and afterwards diff the sweep commit and read every changed line
    that is not a comment.
112. **One refusal flag shared by several files** → `complete` gates exactly one thing, the prune's
    completion marker, and only `~/.codex/config.toml` can hold a pruned entry. Folding the
    *project* `.codex/config.toml`'s refusal into the same flag let an unterminated value there —
    in a file that is committed, travels with the project and therefore stays broken — force
    `complete: false` for ever, suppressing the markers for folders the global prune really had
    cleaned. The scan then re-stats those folders on every activation and never heals. Scope a
    failure flag to the file whose outcome the decision actually depends on.
113. **A guard whose refusal is indistinguishable from success** → `spliceCodexTables` returned the
    input unchanged when it declined, which is byte-for-byte what a splice with nothing to do
    returns. `writeCodexConfig` wrote the identical file back and `connectCodex` reported "Wrote
    ~/.codex/config.toml" while the stale url and token sat there. Return `undefined`, or a flag —
    the one thing a refusal must not look like is success. Item 108 is the same rule for the
    unattended path; this is the interactive one, and it was missed because the comment asserted
    the guard "cannot fire today".
114. **A textual approximation of a structural question** → "does any line in this range look like
    `[table]`" is wrong in *both* directions, and the two failures hide each other. It fires on
    `  [3, 4]`, the last element of a nested array written without a trailing comma, which is
    well-formed TOML — so a legitimate config could never be pruned, and under item 112 that
    refusal suppressed the completion marker permanently. And it goes blind exactly when it
    matters: once a value is left open every later line reads as continuation, so the real
    `[mcp_servers.someone-else]` header inside the range is invisible. `codexRangeDeletable` asks
    both halves, because neither alone is safe. **The first attempt at it got the header half
    wrong in the opposite direction** — it asked the scanner, which is blind in precisely the case
    above — so read item 119 for the rule as it actually stands: a *credible* header tested
    against the raw line whatever the scanner believes, plus the range closing.
115. **Ignoring escapes inside a multi-line basic string** → the scanner closed on every `"""`,
    including one preceded by a backslash, where the quote is content rather than the delimiter.
    Two such sequences on a line rebalance the scan, so `codexUnterminated` answers "well-formed"
    while a `[mcp_servers.x]` written inside somebody's prose is reported as a real table — which
    the repair would then rewrite, inside a string. The single-line branch had always honoured
    `\"`; the multi-line one had not. The literal form (`'''`) is not affected, because a
    backslash there is just a character.
116. **Stamping liveness before the thing being stamped exists** → `markWorkspaceAlive` ran before
    `server.start()`, so a start that failed or was superseded still wrote a fresh `mcp.seen`
    stamp *and lifted the folder's completion marker*, putting it back into the scan and holding
    off its pruning for the whole grace period on the strength of a server that never came up.
    Item 107 from a different direction: stamp only what is actually being served, which means
    after the start succeeded, next to `_servedFolder`.
117. **Fire-and-forget work that can starve its own successor of a lock** → `_chain` orders
    `_apply` but deliberately does not await the repair, so two repairs could run at once. The
    generation check under the lock is the last word before a write and still not enough: an older
    repair can take the lock *before* the generation moves, pass its check, and still be inside
    `writeText` when the newer run arrives — and `withLock` gives up after one second, so on slow
    storage the newer run is starved out and the obsolete endpoint is what remains on disk. Give
    such work its own chain (`_repairs`) so the newest always writes last.
118. **Comparing timestamps with `>` across processes** → two events in the same millisecond are
    not ordered by a millisecond clock, so `seen > decidedAt` treats a stamp that may be newer as
    older and marks a live workspace as handled. Use `>=`: the conservative reading costs a
    deferred prune, the other costs somebody a reconnect.

119. **A structural check where a textual one was load-bearing** → the guard on a deletion range
    was rewritten to ask the scanner whether a line is a table header, which is exactly the
    question the scanner cannot answer once it has lost track. An unclosed `[` *before* a
    `[mcp_servers.someone-else]`, with a later `]` rebalancing the range, hid that header
    completely: the range ended at depth zero, both halves of the rule passed, and the user's
    server was deleted while the confirmation named only the entry meant to go. The replaced
    textual rule had caught this and was traded away for precision on a different case. The rule
    now needs *both* — a **credible** header (a dotted path of bare or quoted keys, so `  [3, 4]`
    is content and `[mcp_servers.x]` is not) tested against the raw line regardless of parser
    state, **and** the range closing.
120. **One counter for two kinds of bracket** → `scanLine` incremented the same `depth` for `[`
    and `{`, so an unclosed inline table was cancelled by a stray `]` — two ordinary hand-edit
    typos, in opposite directions, several lines apart. The document then balanced,
    `codexUnterminated` reported it well-formed, every guard that rests on it passed, and a
    deletion range covering another server's table was approved. Count them apart and require
    both to be zero.
121. **Making a check required on two of three deleters** → `deletable` was made a required
    parameter on `removeCodexTables` and `spliceCodexTables` explicitly so a caller could not opt
    out, while `repairCodexToml` in the same file went on deleting whole line ranges — a
    duplicate of ours, a header sub-table being folded inline — with no check at all, on the
    strength of the caller's document-wide `codexUnterminated`. Item 120 shows that guard is not
    sufficient. When a rule gets an enforcement mechanism, sweep every site that performs the
    operation, not the ones being edited at the time.
122. **A serialising gate in front of unbounded I/O** → chaining the repairs so the newest writes
    last (item 117) put `vscode.workspace.fs.readFile` / `createDirectory` / `writeFile` behind a
    gate, none of which carries a timeout, and `withLock` bounds only *acquiring* a lock rather
    than the work under it. One stalled network home then stopped every later repair in that
    window for its whole lifetime, silently. Item 47 one layer up, created by the fix for item
    117. Bound the **wait**, not the work: a queued run waits `repairQueueWaitMs` and then
    proceeds, so the pathological case degrades to the old concurrent behaviour — where the lock
    and `stillWanted` still protect the write — instead of to no repairs at all.
123. **Waiting on a CDP event without watching the tab it belongs to** → closing a browser tab
    does not close its CDP session, so a pick in flight is never settled by anything: the
    `once` promise, the `withProgress` it runs under and the `$(stop-circle) Cancel pick` button
    all outlive the page for the rest of the session. `onDidCloseBrowserTab` is the only signal
    there is, and `BrowserCDPSession.onDidClose` is not a substitute for it.
124. **Interpolating a value from the network into a notification message** → VS Code renders a
    notification body as *linked text* and opens its links with `allowCommands: true`, so a
    Markdown link in that value is a button that runs a command on one click. A version
    comparison is no filter: it stops at the first differing field, so a leading `99` answers
    "newer" and the payload behind it is never looked at. Validate the shape at the boundary the
    value arrives at, not at the point it is used.
125. **Guarding "do not paint over the browser" on focus instead of visibility** → the editor
    decides the pause geometrically (`getOverlappingOverlays` intersects rectangles and never
    consults focus), so a browser tab in a split beside a file is paused while
    `activeBrowserTab` is `undefined`. There is no direct signal — `window.tabGroups` has no
    `TabInputBrowser` — so a browser editor has to be recognised by its *absent* input.
126. **Handing a `void`-ed async call the work that can fail** → `_deliver` cannot await
    `_announce`, and the two actions behind its buttons (`openExternal`, and a settings write
    VS Code refuses outright while `settings.json` has a syntax error) were unguarded, so
    `Don't show again` silently did not apply and the rejection escaped. The `void` is correct;
    the missing `.catch` was not. Item 93 one layer along.
127. **A button pointing at a page a process never populates** → `Download from GitHub` opened
    the repository's releases page, which has zero releases and zero tags because
    `PUBLISHING.md` never cuts one. It typechecks, it opens, and it is empty. A link is only as
    good as the step that fills it.
128. **Subscribing to `onDidChangeTabGroups` for something that is a *tab* change** →
    `$acceptTabOperation` fires `_onDidChangeTabs` when a tab opens, closes or is updated, and
    switching which tab is visible inside a group is an update; `_onDidChangeTabGroups` fires
    only when a group opens or closes or its own DTO changes (`isActive`, `viewColumn`). So a
    browser tab that stops being visible in a group that is *not* focused fires neither that
    event nor `onDidChangeActiveBrowserTab`, which was already `undefined`. Subscribe to both.
129. **Checking only for a throw from `openExternal`** → it resolves to *whether* the URI was
    opened, so a refusal reported that way reads as success and the fallback that exists to make
    the failure visible never runs. The click does nothing and says nothing.
130. **A validated boundary in one of two builds that read the same source** → this repository
    ships two extensions that cannot share code, so a rule written for one leaves the other
    open on the identical input. The convention already recorded for `codexOurTables` applies to
    security rules too: write it twice, and say in both places that it is written twice.
131. **Writing a key while also keeping the one already there** → `repairCodexToml`'s
    "no `url`" branch emitted `http_headers` unconditionally and left any existing one exactly
    where it was, neither removed nor replaced, so the table defined the key twice — TOML that
    does not parse, written unattended at window start, taking every other MCP server in
    `~/.codex/config.toml` with it while reporting the port as updated. Neither
    `codexUnterminated` nor `codexRangeDeletable` can catch this: the input is well-formed and
    balanced and nothing is *deleted*, so every guard in the file is looking the other way. The
    reachable shape is an ordinary hand edit — commenting a `url` line out to disable an
    endpoint — and the connect path heals it, which is why it never showed up interactively. A
    branch that *adds* a line has to ask the same question the branch that replaces one does.
132. **Interpolating a page-supplied string into a notification body** → same sink as item 124
    and a much easier one to reach: a notification body is linked text opened with
    `allowCommands: true`, so `[label](command:…)` in a `document.title` is a one-click command.
    A version has a *shape* and is validated; a title has none — the page chooses it outright —
    so it is neutralised instead (`plainInNotification`). `stripMarker` is not a sanitiser: it
    removes our own suffix and nothing else.
133. **Handling only the outcomes a function is declared to return** → `writeClaudeConfig`
    answers `'written' | 'unparsable' | 'busy'`, and `connectClaudeCode` handled all three — but
    `writeText` calls `createDirectory`/`writeFile` unguarded and `withLock` is `try`/`finally`
    with no `catch`, so `NoPermissions` or `ENOSPC` propagated straight out of the command.
    VS Code's generic "command failed" toast, no `claude mcp add` fallback, and no `scopeNote`,
    so a tab shared a moment earlier was left assigned and unannounced (item 62). An enumerated
    result type is not a promise that nothing throws.
134. **An eviction guard that asks who *acquired* a resource rather than who is using it** →
    `_touch` runs when a session is handed out, not while it works, so "least recently used" put
    the longest-running call at the *front* of the queue and answered it with the internal
    `CDP client disposed`. Adding pins to `claimed` fixed the pinned instance and left the
    ordinary one — an assistant with no share and no selection is the default state, not an edge
    case. Counting holds around the work is what makes it structural: `_withSession` is a scope
    rather than a hand-out, so a new call site cannot silently opt out of the rule.
135. **A guard whose result a fallback then discards** → the fix for item 134 added the in-flight
    test to `claimed` and left `const target = spare ?? candidates[0]` underneath it. With four
    calls in flight there is no spare, so the fallback dropped the first of them and the new
    guard did nothing whatever — it read as a fix, it typechecked, and the original harness still
    passed because it only ever had *one* call in flight. A predicate is only as strong as the
    branch that has to honour it when the predicate excludes everything; if exhausting it has to
    mean something, say what, rather than falling through to the unfiltered list. Here the answer
    is to queue the new open for a slot (`_awaitSlot`), bounded so it cannot hang, and to sweep
    again on release.
136. **Recording a claim on the far side of an `await`** → `_sessionFor` resolves into a
    microtask, so a hold taken *after* it leaves a window in which the session is in `_sessions`
    with nothing saying anybody wants it, and a concurrent open's `_evict` drops it under the
    caller that just asked for it. "Nothing runs between the `await` and the next line" is true
    of the caller's own statements and false of the event loop. Claim before the acquisition,
    which also makes the claim cover the acquisition.
137. **A queue with no bound on the wait** → the fix for item 135 makes a new session wait for a
    slot, and a slot is freed by another call finishing. `browser_wait_for` takes its timeout
    from the model, so four of them can hold every slot for a minute — and a tool call that
    hangs reads as a dead browser while the client's own timeout fires anyway. Bound the
    **wait**, not the work: after `_slotWaitMs` the open goes ahead one channel over the bound,
    which the next release reclaims, so the pathological case degrades to the previous behaviour
    rather than to a hang. Item 122 is the same rule for the config repair. `dispose` must
    release the queue too, or a pending timer holds the event loop after the window is done.
138. **Checking for capacity instead of reserving it** → a check answers for the instant it runs,
    and both ways that gap opens were reached here. Waking every waiter on one release admits all
    of them, because resolving a promise does not run its continuations before the next waiter is
    called — one release must admit exactly one. And counting only what has *landed* is blind to
    what is on its way: `_sessions` is still empty while four opens are in flight, so callers
    arriving together at a cold start all passed and six simultaneous calls opened six channels
    against a limit of four. Count the in-flight commitments alongside the settled ones, take the
    permit synchronously before anything awaits, and release it where the thing it stood for is
    counted instead.
139. **A guard that widens what it inspects without narrowing what it judges** → the readme image
    check was extended to reference definitions, which are shared by links *and* images, so an
    ordinary `[guide]: ./guide.md` was reported as `readme image … is not an absolute https URL`
    and, because `prepare` gates `package` and `publish`, a good readme edit blocked the release.
    Widening a check is only safe together with the question of which of the new matches the rule
    actually applies to — here, the ids an `![alt][id]` / `![id][]` / `![id]` actually refers to.
140. **Releasing a reservation on a trailing `.finally`** → it runs a microtask after the thing it
    stood for was recorded, so for that tick the same session is counted twice and a concurrent
    reserver reads the total as one over: it evicts a session that did not need to go, taking a
    console buffer and a marker registration with it, or refuses a slot that genuinely exists and
    stalls for the whole wait. Hand a reservation back in the same turn the thing it reserved
    becomes real; keep the `finally` only for the paths that never got there, and make the
    release idempotent so the two cannot both fire.
141. **Waking a queue from only the routes you were thinking about** → capacity came back four
    ways and `_notifySlots` ran from two of them, so a tab closing, `navigate`'s retry and the
    stale-cache branch all freed a slot in silence and a queued open waited out its full timeout
    in front of it. Notify where the resource is actually released — `_dropSession` — and
    suppress only the case that is making the slot for itself.
142. **A bounded give-up that each waiter evaluates on its own** → the timeout existed so a queue
    could not hang, and every waiter had its own timer, so N waiting calls each granted
    themselves a permit: `4 + N` channels, which is the limit removed at exactly the moment it is
    load-bearing. The escape hatch needs its own bound (`_sessionOverflow`), and past it the
    honest answer is a retryable error rather than a quiet overrun.
143. **A safety guard that switches itself off on the hosts it was written for** →
    `browserTabVisible` answered "no page to pause" whenever the `browser` proposal was not
    granted, so the toast it exists to hold back landed on exactly the editors that pause a page
    without giving us the API to see it: Kiro, VSCodium, and every VS Code install before the
    grant is written. When a guard cannot read its precise signal, ask what *weaker* signal is
    still available — here the open command, which tracks the browser UI rather than the API —
    rather than treating the missing read as an all-clear.
144. **Describing somebody else's tool names in our own prompt** → the names belong to the
    client, which namespaces every MCP tool under the server and mangles that name as it likes:
    Claude Code keeps `ai-browser`, Codex turns it into `ai_browser_picto_2a3f1f` and hides the
    lot inside an `exec` sandbox. Our prompt promised they "start with `browser_`", nothing did,
    and the model answered "not loaded — restart your session" about a server whose 14 tools
    were in that very turn's tool list. Every layer below reads healthy, so the report is
    "Codex stopped connecting" and no amount of restarting or reconnecting touches it. Name the
    half that is ours — the suffix — and say a prefix is expected.
145. **Asking for a check while forbidding the only thing that could check** → "Just check — do
    not use them yet" left the tool list as the sole evidence, which is exactly the evidence the
    item above had made unreadable, so the model answered from a glance and was wrong. A check
    needs something to spend; here it is one `browser_state`, chosen because it touches no page
    and is the server's own opening call. It **is** counted as picking the tab up — see item 149,
    which is the correction to the first version of this entry.
146. **Naming a config file the connect path did not write** → the prompt tells the model which
    entry to look for, so it has to name the file the click just wrote. While Connect Codex wrote
    the global `~/.codex/config.toml`, naming the project `.codex/config.toml` pointed at
    something absent; now that it writes the project file, naming the global one would point at
    an entry that connect has just removed. Pass the path from the writer, never guess it.
147. **Assuming an editor's tab label is the page's own title** → the share marker was appended
    to `document.title` and taken off again with a suffix match, which held only while
    `BrowserTab.title` *was* `document.title`. VS Code composes it as `<title> (<url>)`, so the
    suffix sat in the middle — measured:
    `'Picto ERP\u2009🔗🟦 (http://localhost:3000/en/auth/login)'` — and `stripMarker` could not
    see it. The marker then leaked into the connect prompt, every tool result and the status bar
    tooltip, with nothing able to remove it. A value composed by the host is not the value you
    put in; if a round trip has to be exact, do not route it through one.
148. **Telling a model to read a config file to learn one string from it** → the file is the
    credential store. Every entry this extension writes carries `Authorization = "Bearer …"`,
    `~/.codex/config.toml` accumulates one per project (three on the machine this was caught on,
    two for *other* workspaces) and holds third-party MCP servers' secrets besides. The read
    works, which is why it survived a round of review: the model gets the exact entry name and
    the check succeeds. It also puts every token in that file into a model's context, a
    provider's logs and a conversation history. Ask what the instruction is *for* — here, one
    string the extension already had as a parameter — and hand over that instead of a path.
149. **A check the UI cannot see** → the connect prompt prescribes `browser_state`, and
    `_noteTabUse` deliberately excluded it, so a check that proved the tools were loaded left
    the status bar on 🔗 and the menu still advising a restart. Two halves of one feature, each
    defensible alone, contradicting each other: when one part of a feature prescribes an action,
    the part that reports on it has to count that action.
150. **An implicit dependency removed with the thing it hung off** → `_shareTab` ended in
    `_armMarker`, which called `_sessionFor`, which started console capture — so sharing a tab
    began recording its console as a side effect nobody had written down. Deleting the marker
    deleted the priming, silently, and the console would have been empty for everything between
    the share and the assistant's first call. `_primeConsole` does it on purpose now. Before
    removing a call, ask what else it was doing besides its name.
151. **Concluding from one negative sample that a mechanism does not exist** → a single Codex
    session logged `mcp_server_count=6` without the project `.codex/config.toml` entry, and that
    became "the VS Code Codex extension never loads a project config at all" — written into
    CLAUDE.md, into a code comment, and used to justify writing the *global* file instead. The
    log actually held ten starts of that same bare `ai-browser` entry on the same day, from
    sessions in that project. One absence is not a rule; grep for the positive case before
    building on the negative one, especially when the conclusion moves a write to a shared file.
152. **A new deleter that assembles its own name set instead of reusing the predicate** →
    `removeCodexGlobalEntry` passed `[codexEntryName(folder)]`, and `codexEntries` names a
    sub-table `<root>.<suffix>`, so the root went and `[mcp_servers.<name>.http_headers]` stayed
    — from which TOML **recreates** `mcp_servers.<name>` as a server with no `url`, bearer token
    included. Item 26, entered from a direction the two existing deleters had already closed:
    `codexOurTables` returns the root *with* its sub-tables, and `codexRetiredTables` says so in
    a comment. Reproduced, and the damage is permanent — `repairCodexToml` answers
    `changed: false` for an urlless orphan for ever, so nothing in the extension can heal the
    user's global config. The reachable shape is `env_http_headers`, which the repair keeps on
    purpose. When a file already has a predicate for "which tables are ours", a third site must
    use it rather than restate it.
153. **Matching our own config entry by name in the one place that deletes** → the same function
    took `codexEntryName(folder)`, which is a pure function of the folder URI. It therefore
    missed an entry still under the pre-rename `tab-browser-<slug>-<hash>` carrying our token —
    left as a live duplicate the repair then kept *fresh* on every start — and deleted an
    identically named entry carrying a token this machine never minted, which `codexStrangers`
    promises in the Check Connection report is left alone. Items 14 and 92, and the doc comment
    claimed it matched "the way every other writer here matches" while doing neither.
154. **A neutraliser applied to one sink and not its sharper neighbour** → `scopeNote` runs the
    shared page's title through `plainInNotification` (item 132), and the line beside it
    interpolated the same page-chosen `document.title` raw into the connect prompt — text the
    user is told to paste into an assistant that has shell tools. A title carrying newlines
    rendered as its own instruction block inside ours; reproduced. The renderer sink got a guard
    because it was the one being thought about, and the agent sink is worse: there is no
    renderer, and the consumer acts. `plainInPrompt` is the sibling.
155. **Writing a credential into somebody else's repository without the ignore rule** → moving
    Connect Codex to the project file put a bearer token in `<workspace>/.codex/config.toml`.
    This repository added `.codex/` to its own `.gitignore`, which protects the maintainer and
    nobody else; a consumer got a README sentence asking them to do it by hand. `assistants.ts`
    had the answer already — it drops a `.gitignore` into `.ai-browser/` on creation precisely so
    nobody has to. If a feature starts writing a secret into a workspace, it ships the ignore
    rule with it.
156. **A reader that rebuilds a file answering "empty" for every read failure** → `readArgv`
    returned `''` on `EBUSY` as well as on `FileNotFound`, and `enableBrowserApi` builds the new
    `argv.json` from what it read, so one transient error replaced the user's whole file with our
    key — with no `.bak`, because the backup is only taken of a non-empty source. Items 94 and
    101 had already written the rule for the MCP configs; a third destructive reader in another
    file did not inherit it.
157. **Two paths that are the same file under two names** → with the workspace at `~`,
    `<folder>/.codex/config.toml` *is* `~/.codex/config.toml`, so Connect wrote the entry and its
    own duplicate-removal took it straight out again while the confirmation said "Wrote", and the
    two repair passes renamed it back and forth on every start. Ask whether two "different"
    files are one before writing to one and deleting from the other.
158. **Splicing a path into an interpreter's source** → `execFile` keeps a shell out and nothing
    else; `osascript -e` and `powershell -Command` parse their argument as code, so a quote in
    the temp path (`C:\Users\O'Brien\…`) broke every screenshot copy. Pass data as data — `argv`,
    or the environment.
159. **Recording "has used it" on the resource instead of on the grant** → per-tab usage outlived
    `stop`, so re-giving a tab to the assistant that had it before showed 🤖 at once and hid the
    restart hint (#61) on exactly the occasion it exists for. State about an assignment belongs to
    the assignment.
160. **Relying on `.gitignore` for a file that may already be tracked** → an ignore rule applies
    only to untracked paths, so a team that commits `.codex/config.toml` got the bearer token in
    a tracked file with nothing saying so. Ask git, and refuse rather than warn afterwards.
161. **Page-chosen text in a `MarkdownString`** → untrusted Markdown blocks `command:` links and
    nothing else, so a page title in the status bar tooltip could load a remote image on hover
    and put a clickable link in our UI. Third sink beside #132 and #154; `plainInMarkdown`
    escapes every ASCII punctuation character rather than dropping a chosen few, because a
    backslash *is* an escape in Markdown, unlike in notification linked text.
162. **A stale-lock takeover judged from an earlier read** → two waiters stat the same abandoned
    lock; the first removes it and takes a fresh one, the second removes *that* on the strength
    of its old stat, and both hold the lock. Nothing in `fileLock.ts` removes a file by path
    any more: `takeAsideIfAbandoned` `rename`s it aside (atomic — one racer moves any given
    file), judges **the moved file** by its own mtime and owner, and links a live one straight
    back. `<lock>.break` keeps removers from running side by side, and an abandoned breaker is
    cleared the same way — the first fix cleared it by path, which was this race one level down
    (#167). The residual window, between moving a *live* file and linking it back, is narrowed
    rather than closed: that needs a compare-and-delete POSIX does not have. A lock whose mtime
    never moves also goes stale under a live holder whose write merely stalled, so `withLock`
    refreshes it while the work runs and removes it on release only if the owner token in it is
    still its own. `src/core/fileLock.test.ts` fails on the old implementation.
163. **A predictable path under a shared temp directory** → on Linux `/tmp` belongs to everybody,
    so `/tmp/ai-browser/reports/…` could be created in advance by another user with a symlink at
    the next name, and `writeFile` followed it; the files themselves came out world-readable.
    Write under a directory created `0700` and verified as ours, with `O_EXCL`.
164. **A file name that is unique only to the second** → the second write of the same name
    replaced the first, silently, after the first had been handed to an assistant. Create
    exclusively and pick another name on `EEXIST`.
165. **Rewriting a config in place** → `workspace.fs.writeFile` truncates and writes, so a crash,
    `ENOSPC` or power loss mid-write left a cut-off `~/.codex/config.toml` or `.mcp.json` that no
    MCP client can parse. The lock orders writers and does nothing for this. `writeText` goes
    through `writeFileAtomic` for `file` URIs — a flushed sibling `rename`d over the target —
    and resolves a symlinked config first, because renaming onto the link would replace a
    dotfiles user's link with a regular file.
166. **Assigning `el.value` to a React-controlled input** → it updates React's own value tracker,
    so the event that follows is ignored and the state never changes, while the page shows the
    new text until the next render. Call the prototype's setter. The tool reported success on
    exactly the forms most sites are built with.
167. **A spin where a wait was meant, inside a retry budget** → a waiter that found the breaker
    busy retried at once, so all 20 attempts went by in the milliseconds another window spent
    removing the stale lock and `withLock` reported busy — on the session restore the lock exists
    for. A retry that did not make progress sleeps `retryMs`. And a breaker left by a crashed
    process blocked every acquisition for its whole 30s age, so a lock or breaker whose owning
    pid no longer exists (`process.kill(pid, 0)` → `ESRCH`) counts as abandoned at once.
168. **`rename` over a file, as a write** → it asks the *directory's* permission, not the
    file's, so a config made read-only on purpose (`chmod 444`, root-owned after `sudo`) was
    rewritten by the unattended repair on every start, the preserved mode hiding it. Ask
    `access(W_OK)` first and fail the way a plain write would. The same function turned a
    *dangling* symlink — a dotfiles link to a config not created yet — into a regular file,
    because `realpath` fails on it; the link chain is now followed by hand.
169. **Handing a remote path to the local clipboard** → in a remote window the extension host's
    files are not the user's, so a path on the clipboard is an overwrite of what they had copied
    with nothing they can open. Show the file through the workbench instead.
170. **A read-back stricter than the operation** → a fill compared the result with `===` after
    the events had fired, so every field that reformats its input was reported as failed on a
    completed form. Fail when nothing changed; report what a changed field now reads.
171. **Trusting a `.gitignore` by its existence** → `keepTokenOutOfGit` returned as soon as
    `.codex/.gitignore` existed, whatever it said, and ran *after* the config was written, so
    both a `cache/`-only file and a crash between the two writes left the token free for
    `git add`. The rule now goes in first and an existing file is read (`ignoresConfigToml`).
172. **Running a bare `git` on macOS** → without the Command Line Tools `/usr/bin/git` is a shim
    that opens the "install developer tools" dialog, on every Connect Codex. Use the Git
    extension's resolved path, a non-`/usr/bin` git on `PATH`, or `/usr/bin/git` only once
    `xcode-select -p` succeeds.
173. **A pause that outlives every tab** → a closed shared tab pauses its assistant, which is
    right while other pages are open and meaningless once none are: the status bar stayed
    yellow with `$(debug-pause)` in a window with no browser tab, and only Stop Sharing Tab
    cleared it. Release the pauses when the last tab closes (`releasePaused`).
174. **Sweeping a directory inside somebody else's repository through a symlink** → a repo can
    commit `.ai-browser` as `-> ../..`, and `readdir`/`stat` follow it, so the activation sweep
    deleted every file older than five hours in the user's home — no action needed, Restricted
    Mode included. `prune` now requires a real directory (`lstat`) and deletes only regular files
    named like a report (`element-*.md`); `writeReport` refuses a symlinked directory too.
175. **Reading TOML's other spellings of a table as absent** → `http_headers.Authorization = …`
    (dotted keys, TOML 1.0) and a multi-line `http_headers = { … }` (TOML 1.1, which Codex
    accepts) were read as "no headers" and "a value of `{`", so the unattended repair added a
    second `http_headers` or stranded the old continuation lines — unparsable either way, every
    MCP server in the file with it. `codexEntries` counts `braces` for continuation and reads an
    inline table whole; the repair edits a dotted `Authorization` in place.
176. **A fixed three-backtick fence around page content** → `elementMarkdown.ts` fenced outer HTML
    and matched CSS with a literal ` ``` `, so a page containing one closed the block early and
    the rest of the page read as Markdown in the report an assistant is handed. It carries its
    own copy of the `fenced` rule, since that leaf may not import `reportFormat.ts`.
177. **An in-flight open nobody can cancel** → the `CDPClient` inside `TabSession.open` was local,
    and a page that stopped answering during the handshake held its session slot and channel for
    the life of the window; four of them refused every healthy tab. Closing the tab (or
    disposing the controller) now fires an `AbortSignal` that disposes the client, which rejects
    what it waits on. Only those two abort — `navigate`'s retry drops a tab it is reopening.
178. **Accepting a session id the server never issued** → after a window reload the
    `Mcp-Session-Id` map is empty while a Claude Code in a persistent terminal keeps its old id,
    so every call was attributed to `other`: a tab shared with Claude never applied, and it saw
    every tab. An unknown id now answers 404, which the MCP spec prescribes and which makes the
    client initialize again.
179. **`req.destroy()` before an error response** → the 413 for an oversized body was written to
    a socket already torn down, and answering before the upload ended reset it just the same.
    The rest of the body is drained (up to 16 MB) and the 413 goes out after it.
180. **Writing per-caller state after an await without asking again** → `navigate(newTab)` set its
    pin after `openBrowserTab` resolved, underneath a share the user made in between, so the
    stale choice came back on Stop Sharing — the shadowed pin #57 forbids.
181. **Arming a close watch after the setup it should cover** → `browser_ask_user_to_pick_element` had none,
    then one armed only for the wait, so a tab closed during setup still ran out the model's
    whole timeout. It is armed first and disposes the client, and the `setInspectMode: none`
    cleanup is skipped on a closed tab, whose session may never answer.
182. **A port walk that trusts a `number` setting** → a value near 65535 walked past it and a
    fraction was never a port; `ERR_SOCKET_BAD_PORT` is fatal to the walk. `portOrder` only
    yields integers in range, and the setting is declared `integer`.
183. **Reading back the text the user typed instead of the address it became** → the panel
    resolved `localhost:3000` to `http://localhost:3000` for the load but left the box as typed,
    so Reload parsed `localhost:` as a scheme and blanked the page (saving that as its restored
    state) and "Open in browser" handed the OS nonsense. The box is updated with the result.
184. **Rejecting every setting over one enum value** → VS Code warns about an out-of-list
    `aiBrowser.searchEngine` and passes it through, and the panel's validator threw
    `Could not load settings` on it. The engine is coerced to the default instead.
185. **Several status bar items under one id** → the workbench keys an entry by id, so a
    superseded pick's cleanup removed the entry the new pick had just shown and the new pick had
    no Cancel button. One shared item, shown while any pick holds it.
186. **Opening a scratch file as a preview editor** → it takes the group's preview slot, so the
    report sent to Claude Code replaced a file the user had single-clicked open, and closing the
    report then left that file gone. Opened pinned; still closed by URI.
187. **Checking "already announced" only when the check ran** → a notice held behind a visible
    page can wait for hours while another window announces the same release. `_deliver` asks
    `globalState` again before showing it.
188. **A safety step that is "best effort" in front of the write it protects** →
    `keepTokenOutOfGit` swallowed a `.codex/.gitignore` it could not read or write, on the
    reasoning that the config could not be written either — false for a read-only `.gitignore`
    beside a writable `config.toml` — so the bearer token went into an unignored file one
    `git add` from a commit. The rule being in place is now a condition of the write; failing
    that, `git check-ignore` must say "ignored" or "no repository", or Connect Codex falls back
    to `codex mcp add`.
189. **Cancelling a wait without cancelling the sends around it** → the element picker's token
    settled `once` and nothing else, so a pick cancelled during setup — or whose tab closed,
    which does not close its CDP session (#123) — sat on a `send` nothing would answer, and its
    `finally` then awaited the inspect-mode cleanup with no bound. `withProgress` and the Cancel
    pick button stayed up for the session. The tab watch now disposes the client, cancellation
    before the click does too, the session open is raced against the token, and the cleanup is
    bounded and skipped on a closed tab — the shape `inspectElement` already had (#181).
190. **Subscribing to CDP events after the command that replays them** → `Log.enable` and
    `Runtime.enable` send what was collected before attaching as events, and those arrive
    *before* the reply. `_enableDomains` listened only afterwards, so a page that logged or threw
    on load answered `browser_console` with "The console is empty". Subscribe first, then enable.
191. **An async open that adopts a slot it no longer owns** → `navigate`'s retry drops an open
    without aborting it and starts another, so two can be in flight for one tab. The older one
    deleted the newer one's `_opening` entry, and whichever landed second overwrote `_sessions`
    without disposing what it replaced — item 29's leak, entered through the retry. A landing
    open now clears `_opening` only if it is still the current one, and yields to a live session
    already cached.
192. **A tool path that reads the proposal without the shared guard** → `selectedElement` went
    straight to `_resolveForCaller`, so on a host with the proposal but not the grant the model
    got the getter's raw "CANNOT use API proposal" instead of the refusal naming the command
    (#11). Every tool takes `requireGrant()` and `_settle()`.
193. **Checking a name with `access` and then creating it with `writeFile`** → `writeFile`
    follows a dangling symlink, so a repository committing `.ai-browser/.gitignore` as one chose
    where our file was created, outside the workspace — #174 closed for the directory and left
    open for the file inside it. Create with `wx`, and read `EEXIST` as "already there".
194. **The second half of a command left outside its `try`** → the screenshot caught a failed
    capture and not a failed save, so `ENOSPC` or an unusable temp root became VS Code's generic
    "command failed" toast over the page just captured (#10).
195. **Deciding "changed" by comparing re-serialised text with the original** → a correct
    `.mcp.json` with 4-space indentation, CRLF or no trailing newline came back `changed`, so the
    unattended repair reformatted a committed file and announced a port update that never
    happened — on every start under `core.autocrlf`. The Codex side did the same for `url = '…'`
    and `{Authorization="…"}`. Compare by meaning (`jsonEqual`, `codexAlreadyCorrect`), and when
    a write is due, keep the file's indentation and newlines.
196. **Modelling git's ignore rules and trusting the model** → see the `.gitignore` paragraphs
    under [Both project config files are gitignored](packaging.md#both-project-config-files-are-gitignored-in-this-repository-and-that-is-not-a-contradiction):
    a leading space and an unmodelled negation both read as protective while git left the
    token-bearing file free to add. Ask git whenever it can answer.
197. **Reading `server.url` after an await on the click path** → #19 was fixed for the repair and
    not for Connect: an MCP setting toggled while `writeClaudeConfig` or the Codex writer waited
    on the lock disposed the server, and the entry went out with no `url` (or `url = ""`). Both
    capture the endpoint first and refuse if `server.url` has moved by the time the bytes are
    ready.
198. **A cache-busting parameter under a name the page may use** → the webview appended its own
    `id`, so every page with an `id` query parameter got the webview's UUID as its last value.
199. **Expecting a `vscode.Uri` to round-trip an address** → it stores the query decoded, so
    `toString(true)` turns `?q=a%26b` into `?q=a&b`, and `toString()` is worse — it encodes every
    `=` and `&`, so `?x=1&y=2` becomes `?x%3D1%26y%3D2` (measured with `vscode-uri`). There is no
    faithful spelling once the Uri exists; `aiBrowser.api.open` therefore also accepts a string
    and relays it unchanged, and keeps `toString(true)` for a Uri as the lesser loss.
200. **A per-window map with no eviction** → every `initialize` added an `Mcp-Session-Id` to the
    window-lifetime `_sessionKinds` and nothing removed one. It is capped at 256, dropping the
    oldest; a client still using a dropped id gets the 404 of #178 and initializes again.
201. **Binary data in a text content block** → `dispatch` serialised every tool result into one
    `text` block, so `browser_screenshot`'s base64 was counted as tokens: a small capture passed,
    a full page or a retina viewport failed with "exceeds maximum allowed tokens", and when it
    passed the model read base64 instead of seeing the image. Return `toolContent` with an
    `image` block, sized for the model — see [Copy Screenshot](reports-and-screenshots.md#copy-screenshot).
202. **A CSS rectangle passed as a screenshot `clip`** → the clip is in DIP, so under browser
    zoom it covers the wrong part of the page at the wrong size, with no error — and at zoom 1
    the two units are equal, so nothing shows it in testing. Multiply by
    `cssVisualViewport.zoom`, and take the device ratio from the layout metrics rather than from
    `window.devicePixelRatio`, which the page can redefine.
203. **One `captureBeyondViewport` capture per frame** → each one makes the page lay itself out
    again (a `resize` event per frame), so a page that moves while the set is taken comes back
    as frames from different moments — a canvas a slide behind its own text. Capture once and
    cut.
204. **A full-page capture from wherever the page is scrolled** → `captureBeyondViewport`
    renders from the current scroll offset, so a sticky header lands mid-image at that offset
    and a fixed element at the bottom of that view. Scroll to the top instantly, capture, put
    the scroll back.
205. **A scroll-and-restore that is not serialised** → two full-page captures on one tab each
    saved the scroll, and the first to restore moved the page under the other's capture (the
    sticky header back mid-image) or left the user at the top. Order the whole
    scroll-capture-restore per tab, with a bounded wait.
206. **A band that rounds to zero rows** → asking for it threw and failed the entire
    screenshot, on an ordinary 1920 × 898 page. Fold it into the band before.
207. **A TOML key pattern that knows some spellings of a dotted key** → `http_headers."X-Trace.Id"`
    and `http_headers . X` were not keys at all, so a table ending in one had its range stop a
    line early; the prune deleted the table and left the line attached to the table above, which
    with an inline `http_headers` is TOML that does not parse — the user's whole
    `~/.codex/config.toml`, unattended, at window start. Parse the full key-path grammar and
    record one canonical spelling. `[[mcp_servers.<server>.x]]` is the same omission one shape
    along: invisible, so left behind, and TOML recreated the server from it without a `url`.
208. **Running git in a workspace the user has not trusted** → reading the index runs the
    repository's `core.fsmonitor` command, so Connect Codex executed code from an untrusted
    folder's `.git/config`. Check `workspace.isTrusted` before any `git` call and declare the
    limitation in the manifest.
209. **Writing through a symlink that a repository can commit** → the repository decides where
    the write lands. `.codex/.gitignore` pointing at `~/.ssh/config` got `config.toml` appended
    on Connect Codex. Refuse a link inside the workspace; follow one only where the user made it.
210. **Reading a wrong-typed argument as absent when absence means "do something"** →
    `browser_fill` with `"value": 5` cleared the field and reported success. Refuse it, or
    convert what the model plainly meant. The same false success came from admitting any element
    with a `value` property into the custom-element branch: `<button>` and `<li>` were "filled".
211. **A label chain that falls through to a field's value** → `browser_snapshot` sent a typed
    password to the model. A value is a caption only on a button-like input.
212. **A timeout or a cancellation that reaches only the wait** → `browser_ask_user_to_pick_element`
    bounded the click and nothing around it, so a busy page held it past `timeoutMs`;
    `browser_wait_for` kept its deadline on the page's own clock, which a page with fake timers
    stops; and `notifications/cancelled` was dropped, leaving the page in picking mode after Esc.
    Bound the setup and the cleanup, keep a host-side deadline, and carry the client's
    cancellation to the tool.
213. **One abort slot for something that can be in flight twice** → `navigate`'s retry starts a
    second open while the first is still out, and the second overwrote the first's abort, so a
    stuck first open could be ended by nothing and kept its slot for the life of the window. And
    the abort never reached the slot queue, so an open for a closed tab waited out `_slotWaitMs`
    and then evicted a live session to make room for itself.
214. **Reading a scroll in one coordinate system and writing it in another** → on a right-to-left
    page `cssLayoutViewport.pageX` is not what `scrollTo` takes, so every full-page capture
    carried a false note and the user's horizontal scroll was lost. In the same code, a
    visible-area capture outside the scroll gate captured the top of the page while a full-page
    capture had it scrolled there.
215. **A limit applied in the wrong unit** → the 16384 texture cap was compared with the clip in
    DIP, not with the image in device pixels, so on HiDPI a tall page came back with its rows
    repeating the top and was reported as copied whole.
216. **Clearing a buffer whose source replays into it** → `Runtime.enable` and `Log.enable` send
    what was logged before a session attached, so `browser_console` with `clear` was undone by the
    next session opened on the tab. Clear the browser's store as well
    (`Runtime.discardConsoleEntries`, `Log.clear`).
217. **`destroy()` on a stream whose promise waits for `end` or `error`** → neither fires after
    `destroy()`, so the request handler for a body over the drain limit never settled. Reject
    first.
218. **Handing out a selector without resolving it** → the element-picker paths were never
    checked, and three shapes went out wrong while reading as precise: XPath steps for SVG and
    MathML that match nothing, a shadow element's `#id` that selects a different element in the
    page, and a quirks-mode `#id` shared with another case. The builders now check the path with
    the call its consumer makes and answer empty when it does not come back.
219. **Page-chosen text outside a fence in a report** → an element `id` may contain a line break,
    so `Element:`, `HTML Path:` and every report heading could carry the page's own headings and
    instructions, framed as the extension's text; and a page replacing `JSON.stringify` chose the
    "page address". Keep page text on one line (`oneLine`, written twice) and accept only an
    address that serialises to itself.
220. **One throttle for two resources** → a single `lastPrune` served both report directories, so
    alternating assistants kept one of them from ever being swept on writes.
221. **Folding every failure into the one refusal message** → a report that could not be written
    and a command that threw were both "Claude Code is not available", and the report tab stayed
    open after a failed mention. Item 110 again; distinct outcomes, and the tab closed in
    `finally`.
222. **A fallback to "the first entry" where the default was meant** → the webview coerced an
    out-of-list search engine to `BROWSER_SEARCH_ENGINES[0]`, which is Bing, while the setting's
    default is Google.
223. **A `when` clause that hides the only button a context value selects** → a remembered Add
    action with its assistant absent left the toolbar with no primary button. Publish the
    fallback the clause needs, not just the clause.
224. **A rule written twice that drifted in one copy** → the promo build treated a throttle stamp
    in the future as fresh, the full build as due. Same rule, both builds.
225. **`vscode.env.remoteName` as "this host is remote"** → it is set in the local extension host
    of a remote window too, and this extension runs locally there (`extensionKind` puts `ui`
    first). The argv.json grant and the image clipboard were refused on a machine where both
    work, and Connect wrote a `127.0.0.1` config into the remote folder for an assistant on the
    remote, where nothing listens. Ask `Extension.extensionKind`; refuse what cannot work.

226. **Injecting before `Runtime.enable`** → a binding call made before the domain is enabled is
    never delivered — not queued — so the first report from a page is lost and the extension
    believes it has no login form. Enable, then inject.
227. **A virtual authenticator with `automaticPresenceSimulation: true`** → any page can create a
    passkey silently by calling the browser's own `create` around our wrapper, since creating
    needs no stored key. Presence goes on only for an approved ceremony.
228. **Adding the credential after the page's request started** → the request does not pick it
    up and fails or times out; presence toggled mid-request does not help either. The gate exists
    to put the credential in place first.
229. **`setAttribute("value", password)` in a fill** (Browserpass does) → the password lands in
    `outerHTML`, and `browser_html` hands it to a model. React does the same on its own, which is
    why `browser_html` now removes password values from a clone.
230. **Regular expressions in a plain template literal** → `\b` becomes a backspace and `\s` the
    letter s, so every pattern silently differs from the one written. The page script is
    `String.raw`; it may still not contain a backtick.
231. **Prefixing `https://` to an address that already has a scheme** → an app login
    `android://com.app` imported from a CSV became the website `https://android`. Only a value
    without `://` is given a scheme.
232. **A password in `Runtime.evaluate` source text** → it becomes a script the page's DevTools
    lists among its sources. Pass it as a `callFunctionOn` argument.
233. **Offering to save on submit** → a mistyped password becomes "Update saved password?", and
    one click replaces the right password with the wrong one. Offer only once the sign-in
    visibly worked.
234. **A page-triggered picker with no cool-down** → a page calling `navigator.credentials.get()`
    in a loop re-opens a QuickPick that takes the keyboard every time it closes. Refuse that tab
    for a few seconds after a refusal, and ask only for the active tab.
235. **Reading `WebAuthn.credentialDeleted` as the site's doing** → it fires for our own
    `clearCredentials` after every ceremony. The vault is changed only by the user.
236. **Reading `form.elements` / `form.id` as properties, even in an isolated world** → a control
    named `elements`, `id` or `form` shadows them (`[LegacyOverrideBuiltIns]`). The page script
    reads controls through the prototype getter and form attributes with `getAttribute`.
237. **Reading "disabled" as "gone"** → a fill-usability test (`isVisible`, which rejects a
    disabled field) was reused to decide whether a submitted form had left the page. Forms
    disable their inputs while the request runs, so every wrong password typed into one was a
    successful sign-in and became "Update password?". Presence and usability are two tests.
238. **Judging a new document by its first report** → it goes out 300 ms in, before a
    parser-blocking script or an app shell has drawn the error form, so a failed sign-in that
    navigated back to its form read as "no form, it worked". Decide on the settled report, and
    withdraw an offer if the form comes back.
239. **Counting an emptied password box as success** → a server rejecting the current password
    empties it as readily as one accepting the new one. Nothing that also happens on failure is
    evidence of success.
240. **Firefox's `value !== defaultValue` modification fallback** → script-set values (an
    assistant's `browser_fill`, the page's own code) passed as the user's after one trusted click
    anywhere, staging an offer to save a password the user never typed. Trusted input only.
241. **Hiding a secret from one tool that returns markup and not the others** → `browser_html` was
    fixed and the element reports were not; and any tool that takes a selector answers "does
    `[value^=a]` match", which reads a password one character at a time. Redact every markup
    route and refuse value-comparing selectors (`secretGuards.ts`).
242. **Addressing a frame by execution-context id alone** → ids restart after a cross-site
    navigation, so a call meant for site A's world can land in site B's. Re-check before each
    call and have the page compare its own origin.
243. **Letting the page decide when a passkey ceremony ends** → a page that withheld `done`, or
    navigated with the picker open, kept an approved key loaded with presence on for five
    minutes — silent signatures for any page of that RP. End on the first assertion or creation,
    on abort, and when the requesting context is destroyed.
244. **Page-side code that outlives its session** → the passkey gate waited for answers nobody
    would give after a setting was switched off, a tab was evicted or the extension restarted;
    every passkey sign-in on that page hung. Uninstall on the way out, and give every wait a
    deadline for the exit that has no goodbye. Item #33's rule, for a new installer.
245. **Installing a gate before the thing it gates** → with `WebAuthn.enable` failing after the
    gate was in, every passkey request was refused on a tab whose own authenticators worked.
246. **Answering "already registered" without asking** → a site could test which of its credential
    ids the browser holds and recognise a signed-out user. Refuse the way any refusal looks; tell
    the user, not the page.
247. **Echoing a file's own field into an error message** → an export's `version` of
    `1 [Update](command:…)` reached a notification, which runs command links (#124). Fixed
    wording at the boundary, and `plainInNotification` on paths and error text.
248. **A security-relevant setting a workspace can set** → without `"scope": "application"`, a
    cloned repository's `.vscode/settings.json` could switch on autofill-on-load and have its own
    dev server receive another project's login for the same localhost origin.
249. **Trusting a lock to make a read fresh** → SecretStorage is read through each window's
    renderer cache, which catches up ~100 ms after another window's write; the next lock holder
    read a stale vault and wrote it back without the first window's entry. Stamp a revision and
    wait for it.
250. **Treating an absent secret as "never saved"** → VS Code deletes a secret it cannot decrypt
    and answers `undefined`, so a changed keychain emptied the vault in silence. Keep a
    non-secret count and say so when the two disagree.
251. **Keeping an existing file's mode for a file whose contents set its sensitivity** → an export
    of passwords written over an old `0644` file stayed `0644`. The right default for a config is
    the wrong one for an export.
252. **"Save" that silently replaces** → a login is one origin and one username, so saving a name
    that exists overwrote its password — including right after the user declined "Update". Ask.
253. **Comparing usernames exactly in one place and without case in the rest** → an import made
    `Me@x` and `me@x` two logins and never asked which password wins.
254. **Reading a multi-value CSV cell as one value** → Bitwarden's comma-joined URIs parsed into an
    origin `https://a.com,https` that is valid to every check and matches no page.
255. **Confirming after a write whose result was dropped** → "Never for this site" put a success
    line over the refusal of a write that failed. #113's rule, entered from the UI.
256. **An attach with deadlines on its first two steps only** → a page busy in a long task held
    `Page.enable` unanswered, so the open never settled and "Fill Saved Login" waited in silence.
    Bound the whole attach, close a session that arrives late, abort on tab close.
257. **Comparing keybindings as `key|mac` pairs** → a binding with the repeat chord on Windows and
    Linux and another on macOS was a different pair and passed `check-manifest`. Compare per
    platform.
258. **Page text in a QuickPick `description`** → it renders `$(icon)` syntax, so a title drew our
    icons in our menu. `plainInLabel`, on every page-derived description.
259. **`activeBrowserTab` as "the tab the user means"** → it is set from the globally active editor
    pane only, so with focus in a file beside the page, or Fill picked from the dropdown of a tab
    in another group, "Fill Saved Login" answered "no browser tab is active" about a page in plain
    sight. Fall back to the tab last seen active (`userTab`), and ask `tabInFront` for what is
    on screen. The MCP side had met this already (`_lastTab`); the second feature did not inherit
    the answer.
260. **A freshness wait that falls back to the stale read** → the vault writer waited 3 s for the
    other window's revision and then wrote back the read it had — the very read the wait existed
    to reject, deleting that window's entry. Refuse instead; proceed only when the recorded write
    is old enough that its window cannot still flush it.
261. **Matching a selector with a regular expression** → CSS drops a comment between tokens, so
    `[value/**/^="a"]` selects exactly what `[value^="a"]` does and the guard did not see it. A
    selector check has to tokenise: comments out (only outside strings), escapes decoded, case
    folded — and then judge the compound, not the whole string.
262. **Scanning markup for `<input` as text** → a script containing `'<input data-x="'` opened a
    quote that swallowed the next real input, whose password went out unredacted. Skip comments,
    CDATA and raw-text elements, and honour quotes inside a tag.
263. **Awaiting persistence with a key armed** → a created passkey stayed loaded, presence on, for
    the length of the vault write, and gave a second signature with no second approval. End the
    ceremony and empty the authenticator first; save afterwards.
264. **Withdrawing the visible half of an offer** → the status bar item went, the picker the user
    had already opened did not, and Update wrote the rejected password. A withdrawal has to reach
    every place the offer can still be acted on — an open picker, an input box, a write made
    moments before (`_stillValid`, `revertWindowMs`).
265. **Reading silence as success** → a sign-in POST that fails on the network commits Chrome's
    error page, whose `://` origin the watcher ignores, so nothing ever reported and "no sign-in
    form seen" offered a password no server had checked. Absence of a report is not a report.
266. **Asking before the lock and writing inside it** → two windows both saw no entry, both asked
    nothing, and the second write replaced the first window's password. Re-check under the lock
    and come back out to ask. Renaming a username had the same gap with no check at all.
267. **An install guard on state a shared world keeps** → isolated worlds of one name are shared by
    every CDP session, so the frozen global a stopped script left behind made every later install
    return at once, and the document reported nothing until it navigated. Give each install an
    owner and let it retire its predecessors.
268. **Tracking provenance per form when the decision is per value** → Firefox's per-root
    modification flag covers every formless field at once, so a typed username (or a keystroke in
    a search box) vouched for a script-filled password. Record the value each trusted input left,
    per field, and require it to still be there.
269. **Reading a collection of the wrong type as empty** → a vault whose `logins` was not an array
    parsed as no logins, and the next write made that true. Wrong type is unreadable, like a
    newer format.
270. **An emptiness check that counts only what this build understands** → a vault holding only
    unreadable entries answered "nothing to export", and those are exactly the entries an export
    exists to carry to a build that can read them.
271. **Capturing on `pagehide`** → typing a password and clicking any link counted as submitting
    it, and the next page, having no form, counted as signing in. A navigation is not a
    submission; only a submit, a submit-like click or Enter is.
272. **"The form came back" judged by sign-in fields on the same origin** → a sign-up or reset
    form redrawn after a rejection is all new-password fields, and a failure can be sent to its
    form on another host. Any password field, any origin — in the page's own check as well as
    the watcher's; the page's was missed by every review and found while this round was being written up.
273. **Adding a menu section after the one a rule pins to the end** → the logins submenu went in
    after the assignments in both menus, consistently, against "the assignments sit at the end
    of every menu". A new section goes above them.
274. **Throwing after the write has landed** → a failed revision-file rename turned a saved vault
    into "not changed" and, after a passkey was created, into advice to delete a stored key at
    the site. After `store` resolves, everything else is best-effort.
275. **Keeping the first of two duplicate import rows** → Chrome exports a login per URL path, so
    an old and a new password for one account are normal; first-wins installed the old one and
    the summary no longer added up. Keep the newest and count the rest.
276. **A linear search per imported row** → 60 000 rows took 18 s inside the vault lock, freezing
    every extension in the host past the point other windows read the lock as abandoned. Index.
277. **Caching an answer that a change notice overtook** → a read in flight when another window's
    change arrived cached the old vault until the next change. Cache only if no notice came in
    between.
278. **Writing a secret export through `workspace.fs` to a non-file target** → its mode cannot be
    set, so a remote save dialog left every password readable on that host. Refuse it. Its
    sibling: the CSV's formula risk was "stated in the warning" according to a comment, and
    absent from the warning.
279. **Redacting a clone made in the page** → `cloneNode(true)` upgrades custom elements, so a
    read-only tool ran page constructors. Take the markup out and redact it in the extension.
280. **An unanchored name pattern for "secret"** → `pass` matched `passenger_count` and
    `compass_heading`, and `browser_html` reported those filled fields as empty — on the tool a
    model uses to check a page. Match words.
281. **Widening a rule in one tool and not its neighbour** → the secret-field rule grew a name
    test for `browser_html` while `browser_fill`'s refusal still hid only `type=password`, and
    echoed a toggled field's contents. One predicate, every caller.
282. **A refusal wider than the leak** → refusing every `[value…]` broke `option[value="us"]` and
    `input[type=radio][value=pro]`, which reveal nothing and are how models pick choices. Judge the
    element the comparison is on.
283. **A cool-down that only one ending starts** → only a refusal silenced a tab, so a page
    aborting its own request after 100 ms reopened the picker for ever. Every ending the page
    causes starts it.
284. **Answering an existence question before the user acts** → "already saved" became
    `NotAllowedError`, but answered at once it still differed in timing from the picker anyone
    else got, so `excludeCredentials` plus a short abort told a site which ids this browser
    holds. Ask first.
285. **Undoing only the step that failed** → `WebAuthn.enable` succeeded, `addVirtualAuthenticator`
    threw, and the empty virtual environment stayed on, hiding the tab's real authenticators.
    Undo the steps that succeeded.
286. **`location.origin` as a frame's origin** → it is the URL's: `"null"` in a `srcdoc` frame
    that really has the page's origin (every fill there refused), the site's in a sandboxed frame
    that really has none. `self.origin` is the document's.
287. **A toast from a path that runs on tab changes** → the vault warned about a lost store from
    inside `read()`, which runs when the active browser tab changes, so the toast paused the page
    being switched to (#10). Report through an event and let the UI layer choose the surface.
288. **Assuming SecretStorage persists** → on Linux without a keyring it is in memory, per window,
    and nothing in the API says so; the vault vanished with the window and the loss check blamed a
    changed keyring. Say both causes where only one can be true.
289. **A page-level authenticator with a top-frame-only gate** → the virtual authenticator answers
    out-of-process frames too, the gate never reaches them, so a cross-site frame's ceremony
    meets the empty authenticator and times out. Not fixed — documented in the setting and under
    [Passkeys](logins.md#passkeys-a-virtual-authenticator-that-holds-nothing); attaching to OOPIFs is the fix.
290. **Translating a page by restructuring its DOM** → wrapping text in elements, as Google
    Translate does with `<font>`, makes React fail with `Failed to execute 'removeChild'`, since
    React holds its own text nodes. Write `Text.data` and attribute values only.
291. **Translating text a form submits** → a submit button's `value` and an `<option>` with no
    `value` attribute (whose text is its value) are what the server receives; translating them
    changes the request. The translator never reads input values and skips text anywhere inside
    such an option — checking only the text's immediate parent let `<option><span>` through.
292. **Marking work done when it is handed out** → a tool result can be lost on the way (refused
    for size, timed out, the turn ended), and every string in it was then never offered again,
    with `remaining: 0` on a half-translated page. Settle a batch when a write answers it.
293. **Comparing `tagName` with upper-case HTML names** → SVG and MathML elements report it in
    lower case, so `<svg><style>` passed as text. Compare `localName.toUpperCase()`.
294. **Pinning a tab for a one-off request** → `browser_select_tab` outlives the request, so a
    translation prompt left the assistant off the user's tab for the rest of its session. Name
    the tab per call (`tabId`) instead.
295. **A loop whose exit needs an answer the API refuses** → the prompt said to leave out what
    needs no translation and to repeat until no segments came back, and an empty answer was
    refused — so a batch with nothing to translate was offered for ever. Accept `segments: []`.
296. **Checking eligibility when a batch is handed out and not when it is written** → the answer
    arrives later, and in between an option can lose its `value` or an element become editable.
    Ask at the moment of writing.
297. **An index the observer appends to** → it grows for as long as the page renders untranslated
    text, and de-duplication markers that outlive their entries hide a node put back into the
    page. Rebuild from a walk when the observer flags a change.
298. **Ids that are unique per window session only** → `tab-1` after a reload, or in another
    window, names a different page, so a prompt pasted late acts on the wrong tab instead of being
    refused. Put something random in the id.
299. **One document id across start-overs** → an answer for the previous language, still on its
    way, was written over the page after it had been put back for a new one, and the new run then
    found nothing to do. Renumber the document on every restore.
300. **Two observers that each undo the other's edits** → a page reverting outside changes and a
     translator re-applying its own wrote back and forth in microtasks for ever, freezing the tab
     and every tool call to it. Bound how often one node is re-applied, and treat a change equal
     to our text modulo whitespace as ours.
301. **Observing the attributes you write and not the ones that decide whether you may** →
     `contenteditable`, `translate`, a `notranslate` class and an option's `value` changed with no
     record, so a node that became editable kept our text for its editor to save, and one that
     became translatable was never offered.
302. **A strong `Set` of observed shadow roots** → every root a component page discarded stayed
     alive with its subtree. Use a `WeakSet`.
303. **Offering text that changes every second** → a clock or a ticker produced a new segment each
     round, so "repeat until nothing is left" never ended. Count an element that keeps changing as
     live text and leave it.
304. **A reverse map that overrides the page's own strings** → a translation equal to another
     source string hid that string: accepted, never written, never offered, and restored into the
     wrong text. A known source string is a source.
305. **`isContentEditable` as "inside an editor"** → it is false inside the `contenteditable="false"`
     islands editors render mentions in, which are still part of the saved HTML. Walk up for the
     editing host.
306. **Restoring only what is still eligible** → the nodes that stopped being eligible are exactly
     the ones whose translation now sits in what a form or an editor submits. A record of our write
     is reason enough to put it back.
307. **Matching submit words as substrings, and letting a link through when it matches** → "Reset
     your password" contains `reset` and "Trouble signing in?" contains `sign ?in`, so following
     either with a guess typed counted as a submission, the help page with no form as a sign-in,
     and the guess became "Update password?" — the failure #271 closed for `pagehide`, entered
     through the click capture. A navigating link is never a submit; words are whole words.
308. **Arming a capture on any interaction and never disarming it** → a "show password" toggle
     armed the form-removal capture, and so did a submit the page had rejected; the next route
     change of a single-page app then sent the retyped or untyped password as signed in. Only a
     submitting click arms it, a keystroke into the form disarms it, and a watch still running for
     a rejected submit ends as `remained` rather than reading the later removal as its success.
     The removal capture also needs a request after the arming click; see #320 for why the arming
     itself was not narrowed instead.
309. **Reading a selector's pinned type from inside a pseudo-class argument** →
     `input:not([type=radio])[value^="a"]` read as "a radio" and passed the value guard while
     matching a password field: the oracle #241 closed, reopened by a negation. Judge only the
     compound's top level.
310. **A screenshot clip in scroll coordinates** → `cssVisualViewport.pageX` is what `scrollTo`
     takes and not what a clip takes; on a right-to-left page the visible-area capture was white
     and reported as the page. The clip starts at layout `pageX` plus the pinch-zoom offset.
311. **A page-side wait that is one evaluate in one document** → the navigation being waited for
     destroys its context and the call fails with CDP's internal sentence; and settling only the
     host side on cancel or timeout leaves the page loop polling. Fixed first by restarting the
     loop in the new document and stopping the old one by token. Since #331 there is no page loop
     at all: each round is one short check polled from the host.
312. **Taking an emptied field for a reshaped one** → a sanitising input (`number`, `date`) given a
     value it rejects becomes `''`, which differs from what it held, so the read-back reported
     success over lost data. Empty after a non-empty value is a refusal, and the old value goes
     back.
313. **Trusting an assistant's command to report a hand-over it could not take** → in a remote
     window Codex dropped the local URI and resolved, so "Sent to Codex" covered a report nothing
     received and the clipboard fallback never ran. Refuse what the window's layout makes
     impossible before writing anything.
314. **A backslash escape honoured inside a TOML literal string** → `'C:\'` consumed its closing
     quote, the rest of the inline table read as one value, and the repair added a second
     `Authorization` beside the one it could not see. Escapes belong to basic strings only — the
     rule `scanLine` already followed, missed in the inline-table reader.
315. **Unquoting a single-segment table name** → `[mcp_servers."ai-browser.bak"]` read as a
     sub-table of `ai-browser`, so the user's own server was renamed into ours by the repair and
     deleted as ours by Connect and the prune. A name keeps the quotes it needs, and the root is
     split at the first dot outside them.
316. **A one-line rewrite applied to a selector after it was checked** → `oneLine` wrote U+2028 as
     the text `\u2028`, which CSS reads as `u`, so the "CSS Path + Location" clipboard copy named
     another selector. Escape such characters the way CSS does, before anything wraps the line.
317. **Taking a lock's breaker aside without judging it first** → every second remover moved a
     *live* breaker out and back, so a third could create its own in the gap and two removers
     ran the rename-and-link-back of #162 at once; after a crash, two windows held the config
     lock together in 5–6 rounds of 120. Only an abandoned breaker is moved, and the lock is
     judged again under the breaker before it is moved; 0 of 120 since.
318. **Page text in a status bar confirmation** → "XPath copied: …" carried the page's id verbatim,
     and the status bar renders `$(name)` as our icons. `plainInLabel`, as #258 says for every
     page-derived label — and the frame-address refusal of `locatorRefusal`, the same sink.
319. **Validating one setting's type and rejecting the panel over another's** → #184 coerced a bad
     `searchEngine`, and a non-boolean `focusLockIndicator.enabled` still threw `Could not load
     settings` and left the panel blank. Coerce every setting the webview reads to its default —
     at load in the webview, and on both paths in the extension (`focusLockSetting`), since the
     change message is validated too and a non-boolean there was dropped.
320. **Narrowing a capture trigger to a word list** → arming the removal capture only on the submit
     words fixed the toggle false positive and lost every `type=button` sign-in labelled in another
     language or with an icon — whole sites, on every sign-in. Keep the broad trigger and require
     the evidence that separates the cases: a request after the click.
321. **Decoding escapes before asking structural questions** → `\)` became a real `)` and closed a
     `:not(` early, putting a type that sat inside it at the top level. Decode punctuation to
     something inert; only names and values need the real character.
322. **A retry that lands where its assumptions do not hold** → restarted in a document that exists
     but has no `<body>` yet, the text wait threw a `TypeError` that was not a navigation error and
     went to the model. A missing body is "not found yet".
323. **A fall-back that is rare elsewhere and constant in one layout** → the remote refusal fired
     after every pick, as a toast over the page just picked in. Hide what cannot work, and refuse
     through the status bar what is still reachable.
324. **Reading a page as one document** → every tool stopped at each `<iframe>`, and nothing in
     the result said so, so an application rendering its content in a frame (OneNote in
     SharePoint) read as an empty shell and the assistant gave up. A frame from another site is
     a separate CDP target that the page's session cannot reach at all. Attach to it, and name
     the page's frames in the page-level results.
325. **Keying frame contexts by context id without the session** → ids are numbered per session, and the
     page and a frame in another process both have a context 1, so a bare id runs in whichever
     session it is sent to. Keep `{ sessionId, contextId }`.
326. **A page-only listener on a channel that also carries frames** → once a frame session has
     Runtime enabled, its `consoleAPICalled` arrives on the same `onDidReceiveMessage`. Compare
     the event's session id.
327. **Invalidating a cache entry by key after an await** → the entry under that key may already
     be the replacement. `forgetFrame` deleted the frame's new context, recorded while the old
     one's failure was on its way, and the frame read as "between documents" from then on.
     Delete only if the entry is still the one that failed.
328. **A child session ending without settling what was sent to it** → the browser drops those
     commands, and `CDPClient` settled pending work only when the whole channel closed, so a
     frame-scoped call on a frame that navigated to another process hung. `failSession` on
     `Target.detachedFromTarget`.
329. **A multi-step attach that rolls back only its bookkeeping** → the session the first step
     created stayed attached, and every retry made another. Undo the steps that succeeded, a late
     reply to a step that timed out included (#285's rule, for CDP sessions).
330. **A resource limit applied to an explicit request** → a cap meant to bound what a listing
     connects to also refused the one frame the model named, with a "removed" message that
     contradicted the listing beside it. Bound the sweep, and serve the named item.
331. **A page-side loop that sleeps on the page's timers** → a document that runs no timers (a frame
     sandboxed without `allow-scripts`) answers evaluates but never fires a `setTimeout` scheduled
     from one. `browser_wait_for` checked once and timed out over text on screen. Poll from the
     host.
332. **A listing that walks only what it connected itself** → a frame past the limit that a caller
     named stayed attached, and its nested frames were never listed again. Walk every attached
     session.
333. **Spawning a CLI with the environment as inherited** → VS Code started from a Claude Code
     terminal carries `CLAUDECODE`, and `claude` then refuses to start, taking itself for a nested
     session; every chat message fails while the same binary works from any other terminal.
     `JsonLineProcess` removes it.
334. **`activeBrowserTab` from a side bar view** → focus is in the view whenever its own button is
     pressed, so the property is always `undefined` there; the chat's "attach from the page" would
     refuse with a page in plain sight. Use `browser.userTab`, and pass the tab to the picker.
335. **"Has entries" as "the conversation has started"** → a notice is an entry, so the chat
     created by switching agents was taken as already started and kept the old agent. Ask
     whether the user has sent anything.
336. **One scale for two usage reports from the same CLI** → Claude Code's `rate_limit_event`
     gives a fraction where `get_usage` gives a percentage for the same window. And its
     `total_cost_usd` is per process while its `usage` is per turn — add the cost up and a
     two-turn chat costs three turns.
337. **Taking the first CLI on `PATH`** → an old standalone copy shadows the current one inside the
     assistant's extension, and since the model list is answered per client version, the chat
     offers last generation's models while the assistant's own UI offers the current ones. Ask
     every copy its version and use the newest.
338. **Two sends of one conversation at once** → a Codex message sent before the first turn had
     an id started a second thread, and both streamed into one chat with only one saved. Serialize
     a session's sends.
339. **An async start that never asks whether it is still wanted** → New Chat or Stop during
     `thread/start` still sent `turn/start`, and the turn ran unseen to the end on the user's
     quota. Check after every await, and interrupt a turn that began meanwhile.
340. **Abandoning a child process whose handshake failed** → only the promise was cleared, and
     every retry started another process that outlived the window's use of it. End it.
341. **A view holding a session its registry has replaced** → a Refresh that picked another copy
     disposed the session under the chat, and Claude ignored every later message in silence.
     Announce the replacement and drop the session.
342. **Deriving "who owns this conversation" from entries a history window can cut** → a long turn
     pushed every prompt out, and the reopened chat took another agent and handed it the wrong
     session id. Store ownership on its own.
343. **A resumed CLI process counting cost from zero** → Claude Code restores the session's cost
     ledger on `--resume`, so the first turn after a model change, or of a chat reopened from the
     history, counted the whole earlier session again. Baseline on the known session cost.
344. **A view in a container the host does not know** → it is not dropped, it is moved into
     Explorer, so the right-only chat appeared on the left below VS Code 1.106. Guard the view
     with a `when`.
345. **One token baseline for a turn and the message queued behind it** → the first turn's figures
     landed on the second prompt and the second turn showed none. Queue the baselines.
346. **Per-row UI state keyed by position, kept across chats** → a row opened in one chat opened
     itself in the next at the same index. Clear it when the chat changes.
347. **Announcing a replacement after disposing what was replaced** → disposing a Claude session
     zeroed its turn count in silence, so the listener read `running` as false and never ended the
     turn. Announce first, and read a turn's state from the chat, not from a session being torn down.
348. **A save at the end of an async send** → the chat it saves may have been deleted while the send
     waited, and the save wrote it, prompt and all, back into the history. Check it still exists.
349. **A stop flag carried to the next turn** → measured: a queued Claude message runs after an
     interrupt and succeeds, and the flag reported it "Stopped.". A stop belongs to one turn.
350. **A delayed fallback that acts on whatever is current** → a failed `interrupt` killed the
     process 20 s later, by when it could be a new one with a new turn. Capture what it was for.
351. **Steering into a turn that is being interrupted** → the message is refused or lost with that
     turn. Wait for the stopped turn to end, then start a new one.
352. **A refresh message read as a toggle** → the list refreshed after a delete reopened a history
     panel the user had just closed. Refresh and toggle are different messages.
353. **A click handler on text people select** → a drag-select ends in a click, so selecting a
     prompt folded it, and the rebuild the toggle caused took the selection away.
354. **A probe that hits the timeout of a child it cannot see** → `execFile`'s timeout kills the
     process it started; a script's own children keep the pipe open, and the version comes back
     anyway or not at all. A Refresh must not replace a working backend on such an answer. (Also a
     harness trap: a fake CLI run with a reduced `PATH` cannot find `sleep`, and "times out" at once.)
355. **Acting on the last-focused tab without checking it is on screen** → a pick waited for a
     click on a page a file had covered. Check, and name the page before acting.
356. **A view that goes away while its process works** → the CLI ran on, unseen, on the user's
     quota. A disposed view ends the turn and drops the session.
357. **Ending every running tool at the end of the turn** → a background agent outlives the turn
     that started it, so the sweep marked it Finished while it worked on, and its later
     notification found a row that was already over. Pass over `agent.background`.
358. **A turn nobody asked for** → after a background agent finishes, Claude Code starts a turn of
     its own; with no prompt counted the chat showed nothing at work and the reply ran into the
     previous one. `system status: requesting` is the signal (`autoTurn`).
359. **Fall-through into a new `case`** → adding a block to the `collabAgentToolCall` case below
     `webSearch` and `imageView` made those two fall into it, and Codex's web searches never
     finished. Give a shared `return` back to the cases that had it.
360. **Background-clipped text inside an ellipsis parent** → the shimmer (`background-clip: text`)
     rendered nothing in the agent list's `overflow: hidden` row. Plain colour there.
361. **Building a reader from a protocol schema the CLI does not use** → Codex's schema documents
     `spawnAgent` items and `agentsStates`, and a real turn sends neither: its sub-agents arrive as
     `subAgentActivity` plus the agent's own thread, which had no session and was dropped. The
     Codex agent list stayed empty. Measure a live turn before building on a schema.
362. **A turn nobody sent that holds no place in the queue** → the prompt sent while it ran was
     next in line, so the automatic turn's end was written onto it and the prompt's own turn found
     nothing. Give such a turn a place of its own.
363. **Reading every task as an agent** → Claude Code's task events cover background shells and
     long Bash calls too; a Bash row took agent fields and a dev server could hold the model for
     ever. Read the agent task types only, and apply agent fields to agent rows only.
364. **"No line break before the caret" as "the caret is on the first line"** → a soft-wrapped
     paragraph is several lines to the user, and ↑ there swapped the draft for history. Start a
     walk only from an empty box or the very start.
365. **Rebuilding a popup on every state post** → a click whose press and release straddle a
     rebuild never fires, and a selection in it is cleared. Rebuild on change and update the
     moving parts in place. (A `[hidden]` that a class's `display` overrides is the same file's
     other trap: the agents button showed "0" in every chat.)
366. **A stopped task's summary read as its report** → Claude Code's `task_notification` for a
     stopped agent carries the task's description in `summary`, and the card showed "Run timed
     step loop" as what the agent had found. Read a summary only from an ending that has one.
367. **A view that holds one conversation turned into one that holds several** → every path that
     let go of "the" session — New Chat, the history, an agent switch, a deleted chat, the view
     closing, a replaced backend — had to become per tab, and the state the webview keeps per
     conversation (the draft) had to be keyed by something that survives a reload. Move the
     conversation into its own object first, then add tabs.
368. **Resuming a send after a wait without asking whether its tab is still the one** → detection
     can take seconds; meanwhile the tab closed, was replaced, or got another chat from the history,
     and the message went into an old conversation or started a CLI for a tab nothing showed. #339
     one level up: check after the wait, and keep the text when the answer is no.
369. **A "keep what is running" rule applied to a change the user asked for** → Refresh keeps the
     copy in use unless another is proven newer, which is right for a Refresh; the same rule on
     a pick back to Auto kept a copy of unknown version, and the panel showed Auto beside it for
     good. A deliberate choice asks for the replacement.
370. **A stored path that names a file by one of its spellings** → the same file reached first
     through another `PATH` entry read as gone, and a path that carries a version (a copy inside
     an extension) went missing on every update. Match by the file, store what was meant.
371. **Page-written text opened as Markdown** → an element's id or a page title shown in a
     Markdown editor turns `[x](command:…)` into a link that runs a command on Cmd+click. A
     chat chip's text opens as plain text.
372. **A new destination for the repeat button gated on less than its refusal** → the chat's Add
     button and chord were gated on the VS Code version alone, so in a remote window or Restricted
     Mode a remembered chat action refused on every press. Gate the button on everything the
     command refuses, and fall back to the Copy twin there.
373. **Cutting a string by UTF-16 unit** → an emoji at the limit leaves half a surrogate pair, and
     a `vscode.Uri` built from it throws "URI malformed". Cut by code point (`capAt`).
374. **`claude -p` with no `--permission-prompt-tool`** → every tool that needs a yes is refused
     on the spot and the model is told it has no permission, MCP tools included, so the chat's
     agent could not touch the browser it was opened beside. `stdio` sends the question to us.
375. **Leaving Codex's approval reviewer to the user's config** → its auto-review answers by
     itself and no approval request is ever sent, so a "ask in the chat" design asks nothing.
     Set `approvalsReviewer: 'user'`.
376. **A question card that outlives the process that asked** → nothing withdraws it when the
     process exits or the session is dropped, and it asks for a click that reaches nothing.
     Close open questions on every path that lets a session go.
377. **Rebuilding a static view on every state post** → the empty chat's welcome was rebuilt each
     time another tab streamed (every 40 ms), and each rebuild restarted its fade-in: the
     changelog blinked while a different tab was thinking. Key it on what it shows.
378. **A credential in a CLI argument** → `--mcp-config` takes JSON inline, and the token would
     then be in the process list for every local user. Pass a `0600` file in a private directory.
379. **Sweeping by age a file a long-lived owner still points at** → the session cached its
     `--mcp-config` path and another window removed the file at a day old, so every later
     process start of that tab failed ("MCP config file not found"). One file per process,
     removed at its exit; sweep only files whose owning pid is gone.
380. **An approval prompt that shows a normalised copy of what it approves** → folding a command
     onto one line and cutting it at 500 characters showed `echo done rm -rf build` while Allow
     ran both lines and the hidden tail. Show the exact text.
381. **Composer chips rebuilt on every state post** → #365 again for a new surface: a click on a
     chip whose press outlasted a 40 ms post never fired, and focus left it. Key the rebuild.
382. **`workspace-write` in the home directory** → with no folder open the working directory is
     `~`, so the sandbox opened all of it to writes. Keep such a thread `read-only`.
383. **A CSS transition on an element that is rebuilt** → the class that should animate lands on
     a brand-new element, which has no "before" to transition from, so the change jumps. The tab
     strip had to keep its elements across a switch for the front tab's width to animate.
384. **Counting every message sent to Claude mid-turn as a turn** → one sent while a tool runs is
     merged into the running turn, so its `result` never comes and the tab read as working for
     ever. Count idle sends; let `status: requesting` announce a turn of its own.
385. **Restoring focus from a `blur` handler** → the blur is the user moving focus somewhere, and
     focusing the old place undoes it: a rename ended by clicking into the message box took the
     typing away. Restore focus only from the keys that end it.
386. **Trusting `dblclick`'s target on a surface that moves under the pointer** → the first click
     changed the layout and the double-click landed on the neighbour. Bind it to the first click.
387. **Ending "the current" thinking by scanning back to the last prompt** → a prompt sent during
     the turn sits after the turn's thinking, so the scan stopped short and "Thinking" shimmered
     for good after the turn ended or was stopped. End every open thinking block.
388. **A queue that outlives its conversation** → queued text went to the agent that replaced the
     tab's, and into a stopped chat after the view had gone. Give the queue back when the tab lets
     go, and check the chat when the drain fires.
389. **Saving before the step that adds to what is saved** → the waiting prompt went into the chat
     after the close had saved it, so the history lacked a message the CLI had received.
390. **Taking the working directory for the project** → with no folder open it is the home
     directory, so the whole of it counted as "Files in the project" under Auto. Keep "the
     project" a separate value that can be absent.
391. **Resolving a path the way the shell does not** → `path.resolve(root, '~/x')` is a folder named
     `~`, and a symlink compares as text; both let an edit outside the project read as inside.
392. **An absolutely positioned child as the last child** → it took `.markdown > :last-child` from
     the reply's last block, and every reply grew a bottom margin. Keep decorations outside the
     element whose children a rule counts.
393. **Finding a DOM node by counting model entries** → a prompt with attachments alone has no text
     node, and the queue's rows sit in another order than entries, so the count was off by one.
     Count the nodes being searched.
394. **A slash command that changes what the chat shows, offered from the chat** → Claude Code
     runs `/model sonnet` from a stream-json message, and the pill went on naming the model the
     process no longer used. The palette leaves such built-ins out (`hiddenClaudeCommands`).
395. **A palette row chosen on `click` in a mode where the query is the message box** → the press
     moved focus out of the box first, the caret went, and the query read as empty. Prevent the
     row's `mousedown`.
396. **Hiding a menu's fixed actions where they cannot act** → in an empty tab Clear and Export
     were simply not there, which read as removed. Show them disabled, with the reason.
397. **A destructive action as a list's default row** → "/" then Enter chose the first row, Clear
     conversation, and cleared the tab. Never make such a row the default without a query.
398. **A popup that follows the box, left open when code rewrites the box** → after a send the
     hidden palette read an empty query, matched everything, and took ↑ and Enter over the empty
     box. Close it wherever the text is set, and check the token is still there.
399. **"Replace the command at the start" as "replace whatever starts with /"** → a message
     beginning with a path lost the path. Replace only a bare `/` or a listed command.
400. **An unanchored `\s*` before an anchored tail, on text a repository writes** → quadratic in
     a run of whitespace; 7 s on the extension host for one command file. Anchor it, bound the input.
401. **Reading a reply's text from the stream deltas only** → a command the CLI answers itself
     (`/usage`, `/agents`) sends no deltas, only a complete message from `<synthetic>`, and showed
     nothing at all.
402. **An answer addressed to "the skill" rather than to the question** → with two runs of one
     toolbar skill waiting, the popup showed the newer run's command and Allow approved the older
     one's. Carry the approval id the user saw, and answer only the run asking it.
403. **A second consumer of agent sessions that does not hear `onDidReplace`** → the tabs end their
     turn when a Refresh replaces the backend; the toolbar's background runs did not, and a
     disposed session never reports the end of its turn, so the runs stayed "running" for good.
     #341 again: every holder of a session has to subscribe.
404. **Waiting for detection before calling a function that re-checks only after its own wait** →
     `_runToolbarSkill` awaited detection, so `_send` found nothing to wait for and skipped its
     "is the tab still the one" check (#368). Whoever waits asks the question.
405. **One slot for "the question it is waiting on"** → a turn that runs tools side by side asks
     several at once; the second replaced the first, which could then never be answered while
     the CLI still waited on it. Keep every open question, the way the tab keeps a card each.
406. **A second holder of sessions left out of the view's teardown** → closing the view ended the
     tabs' conversations and not the toolbar's background runs, which went on unseen. #356, for
     the next thing that holds a session.
407. **Wiring a menu change to one consumer of a shared policy** → the approval menu answered the
     tabs' waiting cards and not a background run's question. Every place that waits on the policy
     hears its change.
408. **Testing for a selection on the first click of a double click** → that click arrives before
     the word is selected, so a double-click to copy a word opened an editor tab and took focus.
     Wait out the double-click window, and drop the open if another click or a selection comes.
409. **Reading a file's content as a diff** → unmarked lines are context, so a Codex `add` given as
     plain content showed a new file as unchanged. Mark the lines by the change's kind, unless the
     text is already a patch.
410. **Rebuilding a row under a press** → a running command's output changes every few dozen
     milliseconds, and a click whose press and release straddle a rebuild never fires (#365 again,
     for the thread). Hold the pressed row as it is until the press ends.
411. **A setting that decides how a row looks, left out of the row's signature** → keyed rendering
     never rebuilt the rows on screen, so "Fold Tool Calls" reached only new ones.
412. **Keeping a list's chosen row while it still matches** → typed letter by letter, the row
     chosen at the first letter outlived an exact match further up. An exact name wins.
413. **Reading "which tab" when a popover is answered instead of when it was opened** → the tab in
     front can change in between, outside the view, and the skill ran in the other conversation.
414. **Searching a reply for a marker the reply may also mention** → a commit message describing
     the result markers named them mid-sentence, and the copy began there. A marker the prompt asks
     for on a line of its own is read only as a line of its own.
415. **Reading the text of every `<synthetic>` message** → an API error is one too, and the turn's
     result repeats it as the error, so "Prompt is too long" was said twice. Skip the flagged one.
416. **A warning that counts work the path it warns about does not stop** → the tab's agent count
     took in the background toolbar runs, and "Closing it stops 1 agent" was printed while closing
     left the run going. Count only what is stopped, or stop what is counted.
417. **Hiding overflow to stop a scroll, with an item that does not shrink** → the palette's list
     stopped scrolling sideways, and a long name that kept its width pushed the group tag past the
     row, where the hidden overflow removed it. Let the flexible part give way, and check every
     piece of the line is still on screen.
418. **A turn's `usage` as the size of the context** → `result.usage` adds up every request of the
     turn, so a turn with five tool rounds counts the conversation five times. The context is the
     latest request's usage — the main agent's last `assistant` message, Codex's `last`.
419. **A compaction's `post_tokens` as the new context** → it is the summary alone; the next request
     carries the system prompt and the tools again (2 220 reported, 25 726 carried). Leave the size
     unknown until a request reports it.
420. **A chain's next step sent on the chain's say-so alone** → a step that ended in an error, or
     a reply with no answer, is not a yes; reading "no marker" as "go on" would run a commit after
     tests nobody saw pass. Only an explicit yes from a clean step lets a checked prompt go.
421. **A skill's first prompt sent straight into a busy tab** → it is steered into the running
     turn, and its check is then read from that turn's reply, which answers somebody else's
     message. Queue every step, the first included.
422. **"No gate ran" read as "the gate passed"** → the check of a skill's next prompt was asked
     only at the end of a turn, so a step that never had one — its send failed, it was taken out of
     the queue — let a checked prompt go out unchecked. A checked prompt needs a recorded pass.
423. **A question fixed when it is queued and answered when it is sent** → the check a step asks
     was taken from the list at press time; with a prompt removed from the queue, the answer to one
     check gated another. Decide the question at send time and accept the answer only for it.
424. **A new field in a list an older build writes back whole** → an old window rebuilds each
     toolbar skill without `followUps` and stores the list, so one edit there stripped the new field
     from every skill. Keep a new field under a key the old build does not know.
425. **Steering into a turn that is not a model's turn** → Codex refuses input to a compaction (and
     a review) turn; wait for it to end, as for a turn being stopped.
426. **Allowing `AskUserQuestion` with its input unchanged** → it reaches the host as an ordinary
     `can_use_tool`, so it read as "Use this tool?" under Other tools; Allow sent no answers and
     Auto answered a question nobody saw. Answer it with `updatedInput.answers`, outside the menu.
427. **Leaving Codex's `request_user_input` to the default mode** → the tool is not offered there
     without `features.default_mode_request_user_input`, and the model asks in plain text and
     sleeps waiting for a reply the chat never sends. Set the feature on every thread.
428. **A menu that closes every popup, opened from inside one** → a link's menu in an agent's
     report closed the Agents panel it was in, so its anchor was hidden and the menu landed in the
     corner. Keep the panel, draw the menu above it, close only the menu.
429. **"Any selection" as "a selection of this"** → a press on a button does not collapse a
     selection elsewhere, so a file name in a tool row did nothing while reply text was selected.
     Ask whether the selection touches the element.
430. **A form whose answer falls back to a choice it no longer shows** → focusing the empty
     own-words row unmarked the option, and Answer still sent it. Send what is shown chosen.
431. **`width: 100%` plus padding and a border on an element that is not `border-box`** → a
     question card's own-words row is a `div` (the options are buttons, which default to
     `border-box`), so it came out 2px wider than the card and the whole thread scrolled sideways
     by that much. Give such rows `box-sizing: border-box`.
432. **Hiding a codicon with `display: none` under one class** → codicon.css sets `display` with
     `.codicon[class*='codicon-']`, which is more specific, so the form's tab checks showed on every
     tab, answered or not, and the check's `font-size` never applied either. Style a codicon with
     a selector more specific than that (`.qd-tabs .qd-tab .qd-tab-check`, `:not(.answered)`).
433. **A glob turned into a regular expression, on text a repository wrote** → `*` as `[^/]*`
     backtracks, and `*a*a*a…*b` against a long name ran for longer than anyone waits, on the
     extension host. Match wildcards with the two-pointer walk.
434. **The working directory of a shared process taken from the tab in front** → a tab whose
     folder was deleted put detection and Codex's one app-server in a missing directory, and
     `spawn` reports that as `ENOENT` of the binary: every agent read as not installed.
435. **Running git in a folder that should be our worktree without checking it still is** →
     removed and made again as a plain folder, git searches upwards and commits in whatever
     repository it finds; and a worktree's `.git` is a file the agent can rewrite.
436. **A flattened name as a unique key** → `feat/x` and `feat-x` became one folder, and the
     second branch's checkout replaced the first tab's under it.
437. **Guarding a shared resource on the tab that asked** → two tabs worked in one copy, and
     Remove from the idle one deleted the worktree under the other's running agent.
438. **A restart that waits for idle, checked only when asked** → a reference added during a
     long fetch arrived while the tab worked, and the running Claude Code never got `--add-dir`.
439. **A reply for a slow request accepted whatever it is for** → the file listing of the tab
     left behind landed after the one in front's and replaced it; listings are kept by folder.
440. **A rebuild signature that counts entries rather than names them** → a renamed file kept
     its old row; and a list rebuilt under a press lost the click (#365, again).
441. **A default row chosen by a search that matched only actions** → a typo and Enter moved the
     conversation to another folder; only a file is chosen by default.
442. **A class one popup adds to a popover others reuse** → the GitHub form's width stayed on
     the next skill's parameters; `openAbove` sets or clears it.
443. **Starting `claude -p` in a folder fetched from the internet** → `-p` skips Claude Code's
     trust dialog, and the repository's `.claude/settings.json` hooks ran as shell commands on
     the first process — the skills listing, before any message. Hold its settings back
     (`--setting-sources=user --strict-mcp-config`) until the user trusts them.
444. **A diff against a remote-tracking ref** → it moves with every fetch, and what came in
     upstream read as deletions made by the copy. Diff from the merge base.
445. **Keeping a list's chosen row while it still matches** → chosen by the first letters or a
     pointer passing by, it beat the best match, and Enter attached the wrong file or moved the
     conversation. Keep only a row picked with the keys, in the same search.
446. **"Not busy" as "quiet"** → between a turn's end and the turn Claude Code starts on its own
     the tab reads idle; ending the session there lost a prompt it had already taken.
447. **The home directory as a project** → picked with the folder button, `~` became the root:
     Codex's `workspace-write` covered all of it and every file there was "inside" — what #382
     and #390 had closed for no folder at all.
448. **A bare `git` where a repository is the working directory** → looked up at run time, an
     empty or `.` `PATH` entry (Windows: the working directory first) ran the repository's own
     `git`. Resolve it once, absolutely, from absolute entries only.
449. **"Could not stat it" as "not there", before a delete** → `prepare` would have re-cloned over
     the copies' work; and a failed clone removed the repository's whole folder, copies with it.
450. **A decision taken when a session opens, about something that can change under it** → a
     folder held back after a Claude session was already working there kept loading its own
     settings in every process that session started. Let the sessions there go when the folder's
     standing changes, in either direction.
451. **`button.type === 'submit'` as "this button submits"** → a `<button>` with no `type`
     attribute reports `submit` with no form to submit, and an app's "Forgot password?" is one:
     the guess just typed went out as a sign-in, the route change read as success, and the
     extension offered it as the new password — #233's outcome, the one the feature exists to
     prevent. Only an explicit `type=submit` is a submit; a typeless button counts by its words,
     and never when they lead elsewhere. Measured in Chrome with the shipped script: four
     typeless "Forgot password?" shapes captured nothing, four real sign-ins (`Log in`, `Войти`, an
     arrow icon, one inside a form) were captured as before.
452. **A withdrawal that can only undo a commit already recorded** → an offer withdrawn while its
     "Replace its password?" modal was up, or while its write was on its way, had nothing to
     undo yet, and fires once: the rejected password stayed saved. The modal's answer is checked
     against the withdrawal, and `_noteCommit` undoes at once what a withdrawn offer wrote.
453. **Suppressing a report identical to the last one sent, across a verdict judged without
     reports** → a sign-in form that faded out and back (no node removed) was judged gone by
     polling while the last report sent still read "password shown", so the report of its
     return was suppressed and the offer never withdrawn. A verdict resets the comparison.
454. **One file's write failure thrown out of a loop over files** → an unwritable `.mcp.json`
     ended `repairConfigs` before `~/.codex/config.toml`, at every start, silently. Each file is
     its own outcome.
455. **Rebuilding a button's contents on every state post** → #365 for the composer's own
     controls: a press on Stop's icon during a reply landed on a node replaced before the
     release, 0 of 10 clicks. Replace them only when what they show changes (`setIcon`,
     `setPill`).
456. **A placeholder that takes the place of a structural element** → the empty chat's welcome
     replaced the spacer, and the first message of a fresh tab (same chat id) never brought it
     back: new conversations sat at the top of the panel.
457. **A sanitiser for one sink reused for its neighbour** → `plainInNotification` keeps `$(`,
     and `scopeNote` feeds status bar confirmations too, where `$(name)` is an icon. Page text
     bound for a label goes through `plainInLabel` (#258, #318), wherever else it also goes.
458. **A fallback that is rare in general and constant in one layout, again** → with no folder
     open, Add to Claude Code toasted over the page after every pick. `canHandOver` now needs a
     local folder for Claude Code, re-published when folders change; the refusal itself goes to
     the status bar (#323's rule).
459. **A tab flag that outlives what it describes** → `_closed` set when the view went away was
     reset only by `start()`, and the view brings the same tabs back: every `restartSession`
     after that did nothing, so a reference or a trusted folder never reached Claude Code.
460. **Page-chosen text on a prose line of a Markdown file** → an element id of
     `[x](command:…)` became a link in the `.md` report, which a Markdown editor runs on
     Cmd+click (#371's sink, through a file on disk). `inertProse` escapes `](` and writes `<` as
     `&lt;`; a Tailwind class's brackets are left alone. See #469 for why not `\<`.
461. **Splitting `mcp__<server>__<tool>` at the first `__`** → a server named `ai-browser__fs`
     read as ours and its writes were answered by the AI Browser category's Auto. A name with
     more than one `__` is asked under Other tools — counted with overlaps, since
     `mcp__ai-browser___x` is also the server `ai-browser_`'s `x` (Claude Code turns
     `ai-browser.` into that), and the lazy split picked ours.
462. **A TOML writer that sees only one spelling of a server** → `[mcp_servers]` keys and root
     dotted keys define servers too; unseen, Connect appended a table of the same name — TOML
     that does not parse. `codexServersElsewhere` names those servers: Connect refuses a
     collision with its own name (or the inline `mcp_servers = { … }`), the repair renames
     nothing onto them, and the removal ignores them. See #467.
463. **A size limit on the count of lines and not on their length** → 200 console lines of
     React warnings with stacks passed the 25 000 tokens Claude Code takes from a tool. Lines are
     cut at 2 000 characters — never inside a surrogate pair, whose lone half a strict JSON reader
     (serde, behind Codex) refuses (#373's rule) — and the answer at 40 000, newest kept. With
     `clear`, only the lines the answer carried are cleared (#470).
464. **An input method's Escape read as the user's** → cancelling a conversion closed the
     toolbar skill editor, the GitHub form or a popover, and what was typed went with it.
465. **A draft saved from before a ↑ walk while the box took new text** → queued messages given
     back by Stop or Clear were appended to a recalled message, and the draft kept the text from
     before the walk, so the next tab switch dropped them. Giving text back ends the walk — and
     adds it to the draft from before the walk, not to the message on show: the first fix built
     on the recalled text, so the draft typed before ↑ was lost for good, and the queued message,
     usually the one recalled, went in twice.
466. **Narrowing what counts as a submit without asking what else reads "not a submit"** → the
     click handler ends a running watch on any click that is not a submit, and Enter's implicit
     submission *is* a trusted click on the form's default button. Once a typeless button stopped
     counting by its type, every Enter sign-in on a form whose default button had no submit word
     ended `remained` at once. A click that submits the watched form itself never ends its watch.
467. **A guard against a collision that refuses on the mere presence of the other party** → the
     detector for servers in another TOML spelling refused the whole file, valid or not, so one
     hand-written `[mcp_servers]` server switched the global repair off for good — `complete`
     never true, no port fixed, nothing pruned — and Connect reported an old entry it could not
     remove on every press. Item 109's rule: refuse only the collision, keep the rest.
468. **A substitute press recorded as a choice** → in a window with no folder the toolbar's Copy
     twin stands in for "Add XPath to Claude Code", and pressing it wrote `xpath` into the
     global memento, taking the Add button away from every project window. A repeat press on a
     stand-in records nothing.
469. **A Markdown escape against a reader that does not read Markdown** → `\<` stopped the
     autolink, and the Markdown language server finds HTML links with an HTML parser over the
     raw text, where the backslash is nothing: `<a href="command:…">` in an element id was still
     a Cmd+click command in the report. Write `<` as `&lt;`; check every link reader the editor
     runs, not the renderer alone.
470. **Clearing everything when the answer carried a part** → `browser_console` with `clear`
     emptied the buffer and the browser's store, then cut the answer to its newest lines, so the
     older ones it said it had "left out" were gone. Clear only what was returned.
471. **Two sources of one figure that name it differently** → Codex's read names its windows
     after their limit when it lists several, and the `updated` notification, carrying one
     limit, would not; a close keyed by one label never matches the other, and the closed
     plan-limit line comes back on the next turn. Name them the same way in both
     (`_namedLimits`).
472. **Two sources of one figure that round differently, the lower read as a reset** → Claude
     Code's `get_usage` says 85 where the turn's `rate_limit_event` says 0.84 in the same second,
     and a close forgotten whenever the figure fell came undone on the next message: the line
     closed at 92 % came back at 91 %. Tell a reset by the reset time moving on, and keep a
     limit's higher figure within one period.
473. **A per-model limit read as the plan's** → `get_usage` lists a model's own weekly limit
     (`weekly_scoped`) beside the plan's, and "extra usage on and any limit at 100 %" called a
     user on another model "spending usage credits". Only a limit with no `scope` stops the plan.
474. **An element above a scrolling list that changes height after the list measured its end** →
     the thread decides "following the end" as under 60 px from it; a 61 px line appearing just
     after a send put it past that, and the reply streamed out of sight for the rest of the turn.
     Measure the end before the change and put it back after.
475. **A figure kept past its reset time** → nothing new arrives when a limit resets, so the line
     said "reached, resets in 1 h 40 min" hours later and `U` stayed red. Drop what has reset at
     every post, and post when the next reset passes.
476. **A flag one source can set and only another can clear** → Codex's sparse update says when
     credits are spent and never that they stopped, so after a reset the stored `true` came back
     with the first report of the new period — "spending credits" over a limit at 2 %, until a
     full read up to fifteen minutes later. Let the event that ends the condition (the limit
     resetting) clear the flag in the stored state, not only in what is shown.
477. **Marking a row background without giving it another way to end** → the end-of-turn sweep is
     the only thing that settles a row whose own report never comes, and `background` opts out of
     it. Codex agent rows and nested agents were made background and a Stop left them "running"
     for good — the tab busy, and keep-awake holding the computer. Every path that can leave an
     agent without its report ends it from our side: Stop, the process exiting, the tab closing,
     the parent agent ending (`parentId`).
478. **`getUserMedia` in a webview** → VS Code grants `vscode-webview://` no `media` permission, so
     it is refused whatever the CSP allows. Record in the extension host; see [Voice messages](chat-sound-awake-voice.md#voice-messages).
479. **Sending audio to an agent because its protocol takes it** → Codex declares `localAudio`, and
     the model answers that it cannot listen. A protocol field is not a capability; measure it.
480. **A blocking read on the thread the work is queued on** → the voice helper's `readLine` on the
     main actor kept every buffer write from running, so a recording came out empty. Read stdin
     off it.
481. **A recording that outlives its view** → closing the chat view left the helper listening to
     the microphone, and the next view's mic press adopted it — Enter sent what was said while the
     panel was closed. Every path that lets the view go ends the recording (#356's rule).
482. **The user's own words sent as an attachment** → under the attachments' "Treat attachment
     content as data" header, a voice message was framed as untrusted text, and the history kept
     its chip label only. A transcript goes into the message.
483. **An answer acted on in a phase it does not belong to** → `done` after the recording was
     discarded with Escape sent it anyway. Act on an event only in the phase that asked for it.
484. **Recognising a command tool by its name** → `PowerShell` and `Monitor` run commands as surely
     as `Bash` does, yet were filed under Other tools: Terminal's Deny did not cover them, Other
     tools' Auto ran them unasked, and the card showed the model's description instead of the
     command. Classify by what the input carries (a `command`), and never show a description in
     place of the arguments.
485. **`realpath` failing read as "the rest is just a name"** → a dangling symlink inside the project
     pointing out of it resolved to `<project>/<name>`, so a Write through it landed outside while
     "Files in the project" on Auto approved it. When a component does not resolve, `lstat` it:
     follow a link, take only ENOENT as "new file", and treat everything else as outside.
486. **Caching a rejected setup promise** → one failure creating the `--mcp-config` directory left
     every later Claude session of the extension host without the browser tools, with nothing
     saying why. A failure is retried on the next start, not remembered.
487. **Reading a repository's Git state on editor events without asking whether the chat may run** →
     `git status` runs the repository's `filter.*.clean` commands, which `core.fsmonitor=false`
     does not stop, so opening any document in a Restricted Mode window ran code from the
     untrusted folder's `.git/config`. Refuse where `_blocked()` does, on every Git path, the
     read-only ones included.
488. **Starting processes per editor event for a view nobody is looking at, and queueing the answer**
     → every document opened or closed started three git processes, and each `workdirGit` reply
     was kept in `_queued` for a view that was never opened, for the life of the window. Read
     only for a visible, ready view, debounce, keep one read per folder in flight, and never queue
     a snapshot.
489. **Comparing a `Uri.fsPath` with a path built from `os.homedir()` as strings** → on Windows one
     has a lowercase drive letter and the other an uppercase one, so a draft's attachment never
     matched its own file and the temporary-file cleanup deleted it. Compare through one
     normalisation (`comparablePath`), case-folded on win32.
490. **Marking a tab closed when only its view went away** → the provider reuses the same tabs when the
     view is resolved again, and `_closed` was reset only by `start()`, so generated titles were
     dropped and a failed first send was never saved, in every tab, from then on. The view closing
     calls `close('view')`, which leaves the flag alone.
491. **Closing every popup on blur, unsaved forms included** → the skill editor, Chat Settings and the
     GitHub and parameters forms are rebuilt from stored state when reopened, so a click into a
     file, Cmd+Tab, a collapsed side bar or the editor's native colour picker threw away what was
     typed (#464's class). Keep a form holding input open on blur and visibility loss; close only
     menus and questions there.
492. **Enter in a search box acting on the first row that merely contains the text** → the branch
     search checked out any branch on an empty box, and `experiment-old` for a new name "exp"
     whose create row was on screen. Act only on an exact match or a row picked with the keys;
     otherwise create, or do nothing (#397, #441, #445).
493. **Matching a destructive command by its description in the typed palette** → "/start" or "/over"
     mid-sentence found Clear conversation, made it the default row, and Enter cleared the tab
     instead of sending. Typed chat commands match by name only and are chosen only by an exact
     name or an arrow key.
494. **Writing a line back in our own spelling because it belongs to us** → the unattended repair
     rewrote the header, `http_headers` and every sub-table header on each port move, which
     changes none of them, so the user's comments on those lines and the inline table's spacing
     went every time, while the doc comment promised to touch only the lines that are wrong.
     Compare by meaning, and only write a line that differs.
495. **A hand-written trim where git's own rule was meant** → `[ \t]+$` stripped a trailing tab that
     git keeps as part of the pattern, so `config.toml<TAB>` read as protecting the token-bearing
     file while `git check-ignore` said it did not (#196's direction). Git drops unescaped
     trailing spaces and nothing else.
496. **Taking "it parsed" for "it is a config"** → a `.mcp.json` holding a JSON array was rebuilt into
     `[]` and reported as written (#113), a string `mcpServers` was spread into index keys, and
     the repair left `null` holes in an `mcpServers` array. Refuse any shape the writer cannot
     rebuild, as it refuses a parse error.
497. **A size limit enforced by throwing in the write path** → the throw went to `_fail`, which removes
     the file and shows an error, so a recording reaching 256 MB (about 170 s of a busy page at
     12 Mbps) lost everything, while the time limit stopped and kept it. A limit ends the
     recording; it does not fail it. Stop early enough for the final flush to fit, and
     acknowledge and drop past it.
498. **A success toast after work the user started from the page** → "Video recorded…" and "Recording
     prompt copied" landed on the browser tab they came from and paused it (#10). The status bar
     for a confirmation, a modal for a paste.
499. **The source closing during startup read as a failed stop** → `stop()` refuses while `starting`,
     so closing the tab during a start produced "Browser recording failed: Recording is still
     starting.". Closing the page there is a cancel.
500. **A label read through a call that also needs layout** → `extractElementData` for a report
     heading threw on box-less elements (`<area>`) and took a working Add down with it. Read only
     what the label needs.
501. **Commands contributed without a `category`, menu-only commands left in the palette** → the
     palette listed bare "Balanced · 1080p *" rows and two identical "Record page prompt"
     entries, and two chat commands ran `aiBrowser.chat.focus` below 1.106, where it does not
     exist. `check-manifest` now requires a category; gate or hide the rest.
502. **An armed capture with no way to end it but typing** → a sign-in button with no submit word
     arms the removal capture and starts no watch, so after a rejection the next route change
     counted the rejected request as "sent after the user acted", and the guess was offered as an
     update. End an attempt once the page answers and keeps its form, and on any click that moves
     on.
503. **A memory that only a match can set** → the two-step username was remembered when typed and
     never cleared, so an account switched by a fill or a chooser saved the next password under
     the previous account. Every step replaces it; a sign-in that worked uses it up.
504. **"Newest" decided by a stamp the importer invented** → undated CSV rows all got the import's
     time, so the first duplicate won while the summary said "the newest used". Only real dates
     order rows; the rest are named to the user.
505. **Lowercasing a copy to search the original** → quadratic per element, and `toLowerCase` changes
     length, so an index from the copy pointed elsewhere in the original and copied a password
     value through unscanned. Search the original case-insensitively.
506. **A quote read as a delimiter where it is a name character** → `<div a'="x">` and `<div ='>`
     opened a "value" that ran past the next password input. A quote opens a value only where
     the tokenizer's attribute states would read one — after an `=` that follows a name.
507. **"Not newest" for a password-only sign-in read as "the only login"** → with one login saved
     for the origin, a password whose first step carried no typed username (a fill, an account
     chooser) was offered as that login's update — another account's password. A first step of
     unknown account blocks the single-login rule.
508. **"It did not throw" read as "it was delivered"** → both chat backends give a message up
     without throwing when the session is disposed or stopped before a turn begins, so deleting a
     sent message's annotations on a send that merely returned removed the user's notes for a
     message no agent saw. `AgentSession.send` answers whether the message reached the agent.

509. **A weak positional path never tried after a reload** → only an id, `data-testid` or
     `aria-label` locator reattached a page annotation, so every marker on an element without one
     came back "not found" and stacked in the top right corner of the page after each reload. A
     positional path is tried too, and taken only when it matches one element of the same tag and
     text; a strong locator needs only the tag, so an element whose text changes keeps its marker.
510. **A timer waiting on a session nobody cancels when the session goes** → a replaced backend
     dropped the session under a "Prompt is too long" retry, and the timer, finding none, returned
     without a word: the prompt was never sent again, its error had been held back for the retry,
     and the tab read as working for up to 30 s. Whatever lets a session go ends what waits on it
     (#341's rule), with the error that wait was standing in for.
511. **Classifying a tool call by a title the model writes** → Gemini titles a shell command by the
     command, so `… # (ai-browser MCP Server)` was filed as the browser, and AI Browser's Auto ran
     it with no card. Decide by what the CLI sets (kind, call id); use the title only to split it.
512. **A project path that is a user path at `~`** → `<home>/.gemini/settings.json` is Gemini's user
     settings, so Connect Gemini put the token into every project. Codex had the guard
     (`codexProjectIsGlobal`); every new per-project writer needs its own.
513. **"Auto" resolved to an agent that cannot do the job** → a Gemini tab's Commit button named
     Gemini, took the Git lock and then failed, and titles were dropped. Resolve Auto among the
     agents that have the capability, in the host and the view alike.
514. **Reporting a failure from both the exit handler and the awaiting caller** → a Gemini process
     that ended during its handshake ended the turn in `_processEnded` and rejected `send()` too,
     so the chat showed the error twice. The exit handler ends only a turn whose prompt went out.
515. **Falling back from whole-word matches to raw ones by index** → `symbolColumn('tab, tabs',
     'tab', 2)` returned `tabs`. Use raw matches only when there are no whole ones.
516. **A closed Codex tab leaves its thread loaded** → the shared app-server outlives the tab by
     `idleShutdownMs`, so the terminal hand-over's `codex resume` answered "This conversation is open
     in another app". **`thread/unsubscribe` does not help**: measured on 0.163, it answers
     `unsubscribed` and the thread stays in `thread/loaded/list` 45 s later. Only the app-server
     exiting frees it, so `CodexBackend.release` ends it when nothing else works in it (no turn
     running, no hold); the other tabs resume in a new one at their next message. With a turn
     running elsewhere it leaves the chat open and asks the user to retry the hand-over once
     that work finishes; it never starts a terminal while `release` returns false. Claude Code and Gemini have the same race with their own
     per-conversation process, which a SIGTERM does not end at once: `_resumeInTerminal` closes the
     tab, then awaits `JsonLineProcess.stopped()` — every process told to stop has exited, or 4 s —
     before it creates the terminal.
517. **A conversation handed to a terminal without the server the chat injected** → the chat gives
     its CLIs the browser server at every start, a terminal's `claude --resume` / `codex resume`
     got nothing, so the moved conversation saw neither the VS Code browser nor Chrome.
     `_resumeInTerminal` passes it the same way: Claude a `0600` `--mcp-config` file (removed when
     the terminal closes), Codex `-c` overrides with `env_http_headers` naming
     `AI_BROWSER_MCP_AUTH`, set in the terminal's environment — the token never in argv.
     `http_headers={}` clears a stale project entry's token. Gemini reads servers from settings
     files only and is not covered; Connect Gemini CLI is its route.
     **The tab goes along too** (`X-AI-Browser-Tab`): the controller remembers the tab each chat
     conversation's agent last resolved (`tabIdForChat`, by `caller.chatId`), and the hand-over
     sends its id — Claude in the config's `headers`, Codex through `env_http_headers` from
     `AI_BROWSER_MCP_TAB`. The server reads it as `preferredTab` and seeds that session's pin
     once (`_seeded`), so a later `browser_select_tab` still moves it and a share still wins.
     Without it the terminal followed the VS Code tab in front, never the Chrome tab the chat had
     been working on (the last-resort fallback is built-in only).
518. **A real-path boundary checked on the tool path and not on the editor's own buffer** →
     `editor_reveal` and the language tools resolve symlinks (`_realInside`), while
     `editor_context` asked only `getWorkspaceFolder`, so a file opened through a workspace
     symlink to `~/.ssh/config` handed its current line and selection to the model.
     `_readableInside` applies the real-path test there too; an outside file gets metadata only.
519. **Pushing the branch a record names instead of the one checked out** → `pushCopy` committed on
     the current `HEAD` and pushed `copy.branch`, so after an agent or a terminal switched branches
     in the copy, Push reported success and opened a compare page while the new commit stayed
     local. It reads `symbolic-ref HEAD`, refuses a detached one, and returns what it pushed.
520. **Emptying a send queue whose composer has already let go of the text** → the Chrome side
     panel cleared its outbox on Disconnect and on every new connection, and the composer had
     cleared the text and chips at send, so undelivered messages were gone.
     `returnOutboxToDrafts` gives them back first.
521. **A test that lifts functions out of a file and runs them in a sandbox** → when the lifted
     function starts calling a new helper, the test fails with `ReferenceError` while the product
     works (`prepareChromeMessage`, `chromeFooter.test.ts`). Lift the helper too, not a stub,
     so the test still exercises the real path.
522. **One close code for "revoked" and "transient"** → the Exchange relay closed an agent with
     1008 for a revoked key and for a bad message or a full queue alike, and the client stopped
     for good on any 1008. Give a permanent refusal its own code (4001).
523. **A size limit in one unit on the server and another on the client** → 64 000 UTF-16 units
     pass the relay and exceed 128 000 UTF-8 bytes; the client dropped the connection on a valid
     command. Bound frames in bytes, by the receiver's real limit.
524. **A pick that waits for input on a page the viewer is not looking at** → Element and
     Annotation pressed on the Exchange website armed the picker on the shared tab, and the
     website's click never finished it, so the pick was done in the local VS Code browser
     instead. Resolve a remote pick from the click's coordinates (`remotePick.ts`).
525. **An agent's key press that reaches the user's clipboard** → `browser_press` sent Cmd/Ctrl+V
     as CDP's `paste` command, so a prompt-injected agent could paste what the user had copied (a
     password, a token) into a page and read it back. `keyDescription` refuses copy, cut and paste
     shortcuts outright — without the command Chromium still pastes on Control+V natively on
     Windows and Linux. Text goes in with `browser_type`.
526. **A setting written into a nonce-allowed `<style>`** → xterm puts the font family unescaped into
     a `<style>` element, and `terminalCsp.ts` gives every `<style>` the page's nonce, so a
     workspace's `terminal.integrated.fontFamily` could restyle the whole chat — the approval cards
     included. Once a nonce covers generated styles, every string reaching them is CSS on the page:
     validate it (`safeFontFamily`, written twice) or fall back.
527. **Pasting through a bracketed paste without sanitising** → `ESC[201~` inside the clipboard
     closes the shell's paste early, and the rest runs as typed commands. xterm's `paste()` only
     rewrites newlines and adds the markers. Strip ESC, C0 but tab/CR/LF, DEL and C1 from every
     paste path, the view's own paste event included.
528. **A program to run, taken from a workspace setting** → the shell and its arguments came from
     `terminal.integrated.profiles.*`, so a cloned repository's `.vscode/settings.json` ran code on
     New Terminal. Read them with `inspect()` and keep the user's values and the defaults only — the
     rule `claudePath` and `codexPath` follow by being `application`-scoped.
529. **Flow control whose credit lives in a view that can go away** → a reloaded view never
     acknowledges what its predecessor was sent, and the PTY stayed paused for good, the shell
     blocked on its own output with no error. Whoever counts in-flight output gives it back on
     attach, detach, restart and exit.
530. **Acknowledging what the other side never counted** → the view acknowledged the replay and
     dropped duplicates, which the host had not counted as in flight, so the credit came off live
     output and the shell ran ahead of xterm by a replay's worth per attach. Both ends must agree,
     in one written-down contract, on exactly which bytes are owed.
531. **A stream through a queue built for messages** → `_postMessage` holds everything for a view
     that has not said `ready` and diverts it during a remote command, so terminal output would pile
     up without bound for a hidden view. A stream has its own path that drops when nobody listens,
     with a replay to catch up.
532. **Limits in a chain that do not nest** → the host accepted a paste of up to 4 000 000
     characters and the session dropped any write over 1 MiB in silence, so a large paste vanished.
     Each layer's limit must sit below the next one's, and the outermost refuse aloud: paste
     990 000, input 1 000 000, slices of 64 KiB.
533. **Closing a container because its last item of one kind left** → moving the last conversation
     out of a panel closed it, and its running terminals with it. Ask whether the container holds
     anything else that goes with it (`closesEmptyPanel`).
534. **Two emulators answering one shell** → the headless model's `onData` answers cursor and
     device queries, as the view's xterm already does, and a second answer reaches the shell as
     typed input. A shadow emulator only reads; never subscribe to its replies.
535. **An asynchronous consumer outside flow control** → with no view attached the tab acknowledged
     output at once, so only the headless emulator's queue stood between a flood and memory, and at
     50 MB it throws "write data discarded". Its backlog is part of the pause rule (4 MB high, 1 MB
     low), and a throw from it degrades reads instead of reaching the shell's reader.
536. **A new tool filed under an Auto-able category by default** → every `ai-browser` tool used to be
     "AI Browser", so `terminal_send` would have run unasked under that Auto. Classify by an explicit
     list and file the rest under Other tools; a test fails on a registered tool nobody classified.
537. **An approval that only the client enforces** → a user `allow` rule, a hook or a CLI config can
     answer for the card, and the input goes through. The server mints a one-shot grant when the
     chat says yes and the tool refuses without one; a refusal before anything was typed refunds it.
538. **A banner inside a column that another view hides** → the Chrome pairing Allow/Deny lives in
     `.chat-main`, which a terminal in front hides, so the question could not be answered. Anything
     that waits on the user stays visible whatever is in front.
539. **Consent text narrower than the power it grants** → the website-terminal modal spoke of
     watching and typing into shared terminals and not of opening new shells on this computer, which
     the same consent allowed. The dialog names every capability it unlocks.
540. **Marking a message as told when it was not delivered** → the pin announcement was recorded as
     sent when `send` resolved `false`, so the agent never learned of its terminals. Undo the mark on
     every path where delivery did not happen, and only if no newer mark replaced it.
541. **A size set before the process exists** → a restart whose view attach landed while the new PTY
     was still spawning kept 80×24. Remember the last size the view reported and apply it to every
     process started afterwards.
542. **Focus requested before the state that makes it possible** → `focusInput` reached the view
     before the state that took the terminal out of the front, so the hidden xterm took the focus
     and the composer never got it. Post focus requests after the state they depend on.
543. **A rename that waits for the host's echo** → the tab showed the old name until the next state.
     Show the user's change at once and hold it until the state carries it.
544. **An assertion that cannot fail** → `assert.ok(x || true)` and a check on a value the test set
     itself passed whatever the code did, in two terminal tests. Read a new test's assertions for one
     that can actually fail.
545. **A build-time input under `dependencies`** → node-pty there made a bare `vsce package` pack 305
     raw `node_modules` files beside the staged copy, `spawn-helper` without its execute bit. Native
     code that is staged is a devDependency like everything bundled.
546. **A guard on a build constant that the bundler does not fold** → `typeof __TERMINAL__ !==
     'undefined' &&` and an early return left xterm in the unminified Chrome bundle; only a bare
     positive `if (__TERMINAL__)` is dropped, and a build without the define throws at startup.
547. **Importing a stylesheet from a script entry** → esbuild writes `<entry>.css`, so
     `import 'xterm.css'` in `chat.ts` would overwrite the checked-in `media/chat.css`. Give the
     stylesheet an entry of its own.
548. **A keyed label whose key misses a field** → the strip refills a terminal tab only when
     `terminalTabShown` changes, so a summary field left out of it never shows. Add every field a
     label draws to the string that decides when it is redrawn.
549. **Hand-made module maps in tests** → tests that load `chatTab.ts` through their own `require`
     map, or lift `chatView.ts` methods into a sandbox, failed on each new relative import
     (`./terminalPins`) or member (`_terminals`, `_focusInput`). #521 again: extend the map with the
     real module.
550. **Measuring a hidden tab for an animation** → a tab in the overflow dropdown measures 0 px, so a
     switch to it animated its width from nothing. `tabWidths` and `animateTabSwitch` skip `overflowed`
     tabs, and the overflow layout runs before the animation measures.
551. **An entry shown only while it works** → the website's "New terminal" existed only while a terminal
     could be started, and the default (setting off) left no entry and no reason, read as "the website
     cannot open terminals". A remote entry is disabled with the exact thing to enable, never hidden.
552. **A lifted method meeting a new module-level name** → the Chrome footer and clipboard tests lift
     `sidepanel.ts`'s `postMessage` into a sandbox, and its new `terminals.fromView` call threw
     `ReferenceError`. #521 again: give the sandbox the real `createRemoteTerminalShim`.
553. **A tool call in an assistant message with no matching tool result** → the OpenAI-format API refuses the whole next
     request, so a Stop pressed between a model's tool calls and their results broke the conversation for good. The
     OpenRouter session answers every call of the message, the unrun ones with "Stopped by the user." (#476's shape: a
     path that ends something must end what it left half done).
554. **An API key reachable from anything but the request** → the OpenRouter key is read from SecretStorage for each request
     and goes only into the `Authorization` header to a validated endpoint (https, or loopback http). A setting for the
     endpoint that a workspace could set, or one that accepted any http address, would send the key where a repository
     chose; it is `application`-scoped and `openrouterEndpoint` refuses the rest.
555. **A secret sent to a request that does not need it** → the model catalogue is public, so sending the API key with it
     would hand the key to whatever address `aiBrowser.chat.openrouterEndpoint` names for a request that answers without it. A request carries a credential only when the endpoint it goes to cannot answer without one.
556. **A section's select inside a panel whose Save sweeps every select** → `featureAiSaved` re-reads each `<select>` as an
     AI-feature choice and the section's reasoning select made it throw, leaving the panel in its saving state. A control
     that is not one of the panel's AI features marks itself (`data-appearance`) or lives outside the swept selectors.
557. **A bare `allow` replacing a CLI's own narrower rule** → OpenCode asks before reading `.env` files by default; our
     config set `read: 'allow'` and read them with no question (measured). Replace a rule with the same shape plus the
     exceptions, never with a wider one.
558. **A tool-path argument judged before the tool's own normalisation** → Pi strips a leading `@` and turns Unicode spaces
     into spaces before resolving, so `@/etc/hosts` read `/etc/hosts` while our inside-the-project test saw a relative name.
     Normalise the way the tool does before deciding (`piGateTool`); re-check the tool's path code on every update.
559. **A script runtime that is also a network client, outside the permission rules** → OpenCode's code-mode `execute`
     has `fetch`, and none of the permission keys tried gated it: the Internet category's Deny does not hold there (OPEN).
     Before trusting an approval menu for a new agent, probe each way it can reach the network, not only its named tools.
560. **A starting process that a Stop or an exit meets** → Pi's Stop during startup left the prompt pending (no `turnEnd`),
     its exit during startup reported twice, and `dispose` left the starting process running. A session's start is a state
     of its own: Stop ends the turn, an exit is reported once, dispose ends the process in its handshake.

561. **An acknowledged interrupt taken for a stop** → a CLI can answer `interrupt` with success
     and go on with the turn, and nothing then ended it: the button stayed Stop and read as a click
     that did nothing. Bound it (`stopGraceMs`, then end the process) and show the press at once.
562. **`Page.bringToFront` on a built-in browser tab** → VS Code's CDP proxy answers it with
     `Method not found` (-32601), so clicking a conversation's pinned page badge failed with that
     raw error. `tabSource.reveal` shows the tab instead: Chrome through `Target.activateTarget`,
     a built-in tab by finding its editor in `window.tabGroups` (no input, label = page title),
     focusing that group by position and running `workbench.action.openEditorAtIndex`. A failure
     goes to the status bar. Not run inside VS Code yet.
563. **Reserving room for an overlay with padding inside a scrolling box** → the pinned-page
     and suggestion row sits over the foot of the message box, and the room for it was
     `padding-bottom` on the textarea and its mirror; padding is part of the scroll area, so a
     long draft scrolled under the chips. The row's room is a 32 px `margin-bottom` on the
     textarea (`min-height` 36, `max-height` 168, so box plus margin keeps 68–200; 8 px between
     the last line and a chip) and `bottom: 32px` on the mirror, only while the row is shown;
     without it the text has the whole height.
564. **A forced theme that overrides only the variables the chat itself names** → VS Code
     puts default styles into every webview (`@layer vscode-default` in the shipped
     `webview/browser/pre/index.html`): `blockquote` takes `textBlockQuote-background`, `code`
     takes `textPreformat-*` with padding and a radius, `kbd` `keybindingLabel-*`, scrollbars
     `scrollbarSlider-*`, `body` `editor-foreground`. Appearance → Light over a dark editor
     forced the chat's own variables and left those, so a quote was a dark box with the light
     theme's dark text in it, and code inside a code block sat on a dark strip. Fixed three
     ways: `appearance.css` forces those variables (and the terminal's, the notification
     icons', the JSON tokens') in both forced themes; `chat.css` resets `code` and `kbd` and
     gives the quote an explicit background, since an unlayered rule beats the layer whatever
     its specificity; and every light/dark rule is written
     `:root[data-theme="light"] …, :root:not([data-theme]) body.vscode-light …` — a bare
     `body.vscode-light` follows the editor, not the chat's own choice. The terminal re-reads
     its colours when `data-theme` changes too. A harness that renders without the default
     layer cannot show any of this: copy it from the installed VS Code first.
565. **A code box drawn with `textCodeBlock-background` alone** → Light Modern's value is
     `#f8f8f8`, the side bar's own background, so the approval card's command lost its box.
     `--code-bg` mixes 4 % of the foreground into it.
566. **An ordered list that starts anywhere but 1 or a** → `composerListItem` reads `3. x` and `b) y`
     as list items, so Enter continued a list nobody started (`4.`, `c)`) and a sent message showed
     `<ol start=3>`. **Mandatory rule:** a numbered list starts only at `1`, a letter list only at
     `a`/`A`; a later number or letter is a list item only while it continues the same list above
     (`composerListContinues` in the composer's Enter, and `composerListChecker` — the same rule, sharing its answers across lines — in `renderPromptText`). Every new
     place that reads list markers must ask it too, and Tab/Shift+Tab renumber a moved item
     (`composerNumberAt`) so nesting never makes a list that starts at 2.
567. **Badged text stored or moved without what its badges stood for** → the ↑ history kept a sent
     message as plain text, so `[@3 shot.png]` came back naming a reference no chip of the new draft
     had: drawn as dead text, nothing to open, nothing sent with it. Any path that carries badged
     text out of its draft carries `AttachmentText`, and every path that puts it back goes through
     `enterBadgedText`; a new one that copies `input.value` alone brings the bug back.
568. **A closing fence matched by prefix** → the reply reader ended a block at any line starting
     with the opener's backticks, so a ` ```paste ` block holding a ` ```text ` block closed on that
     line: the green frame was empty, its content became prose, and the fences after it paired up
     wrongly. A closer is CommonMark's — same character, at least as long, nothing after it
     (`fenceEnd` in `preview-src/markdownFence.ts`, leaf, under test).
569. **A pull request's runs matched by branch alone** → every run that ever touched the head branch
     was listed under it: under a pull request opened two minutes ago, a release (`workflow_run`)
     and a manual job (`workflow_dispatch`) from 11 and 18 hours before. Its runs are its own
     events on its head commit (`runsForPullRequest`).
570. **A placeholder that replaces the thread while something else waits to be shown** → the empty
     chat's welcome took the thread when there were no entries, so a message scheduled before
     anything was sent had no card on screen. Ask whether *anything* is to be shown
     (`pendingSends` as well as `entries`).
571. **A child that inherits a width meant for its old parent** → the prompt bubble's `width` is
     sized for the thread, and inside a pending card it overflowed the card's border. Give it
     `width: auto` and `box-sizing: border-box` there.
572. **New members met by sandbox tests** → the tests that lift `chatView.ts` / `chatTab.ts`
     methods needed `pendingSends` on their fake tab, `_armSchedule` on their fake close and
     `ChatTab._due` in the context (#521 again).
573. **A settings section that unsubscribes when "not connected" on its first draw** → the panel builds
     the section before putting it in the page, so `render()` saw `!content.isConnected`, cleared its
     `securityRender` hook and the host's answer had nobody to draw it: every Security switch stayed
     disabled (Remote terminals the same). Treat "disconnected" as closed only after it was connected.
574. **Filling a value into a command line** → a model's reply or a page's text written into a shell
     step becomes shell syntax. Workflow values reach a command only as environment variables
     (`shellEnv`), never through `fillVars`; keep it that way when adding a field or a step kind.
575. **A workflow field stored on the skill** → an older build rewrites the toolbar without it
     (#424). Step kinds live under `toolbarWorkflow`, merged on every read.
576. **`height: auto` on a scrolled textarea** → measuring the message box resets its scroll to
     the top, so in a tall draft every new line (Enter, Shift+Enter, a continued list item) left
     the caret out of sight. `autosize` keeps the scroll and `revealInputCaret` brings the caret's
     line back while the box has focus.
577. **Merging a stored record by naming the fields to keep** → `_toolbar()` rebuilt each workflow
     step from `{ shell, name }`, so routes and decision choices were saved and dropped on the next
     read, and every workflow ran straight through. Keep everything stored but the copy that
     identifies the step (its `prompt`).
578. **A stop that asks whether the shell is still running** → `sleep 600 & echo started` exits at
     once and the step ends only on `close`, which the background child holds off; Stop and the
     timeout saw `exitCode !== null` and did nothing. Signal the process group regardless, then
     let go of the streams after the grace period, so the step always ends.
579. **A selector that matches every copy of an element** → `.terminal-main` is also the composer's
     Terminal panel, so the docked messages and the Show messages button went to whichever came
     first in the page. The strip's terminal is `.terminal-main:not(.composer-terminal)`.
580. **A page-side control styled only inside its shadow root** → the host element is the page's
     to style, so `hoverdeck-logins { opacity: 0 }` made the login list and the save card
     invisible and a click on the page could land on "Use this login" or "Never". The host's
     look is pinned inline with `!important`, and a click counts only after the view has been on
     screen 350 ms, when `elementFromPoint` finds our host and no ancestor is faded or filtered.
581. **A "front" rule that every caller has to remember** → closing or moving out a terminal put
     the neighbour in front, and that could be a conversation's composer terminal, which is never
     shown in the strip. `TerminalSet.background` excludes them where the choice is made; an
     adopted terminal can arrive without taking the front.

582. **Measuring a box under a scrolling list with `height: auto`** → reading `scrollHeight` forces a
     layout with the box collapsed, the thread grows and the browser clamps its `scrollTop`; when the
     box grows back the end is the box's height below the fold, and the scroll event that follows
     clears "following the end". Typing a long message in a long chat scrolled it up a few lines. Wrap
     such a resize in `keepThreadScroll` (`chat.ts`).

583. **A route left out of the list the checks walk** → a decide step's failure route was taken by
     `nextStep` but missing from `routesOf`, so a route back there needed no `times`, added nothing to
     `executionBound`, and a run that kept failing the decision stopped at the bound with "ran N steps,
     its limit" instead of its route's own rule. Every route a step can take is in the one list.

584. **Asking about the page when the action lands in a frame** → `browser_upload_file` with a
     `frameId` named the top page's site in its modal and re-checked only that, while the files went
     to a frame from another site. Name, and re-check, where the action actually lands.
585. **A helper that names a resource without the access rule its tools apply** → MCP prompts
     read `userTab` / `tabWithId`, so a caller bounded to its shared tab, or kept off another
     chat's tab or the user's own Chrome, was told about pages it may not see. Resolve through
     the same caller rules as a tool call (`promptTab`).
586. **Compensating a mirror's layout trick outside the shape it draws** → the box's badges pulled their label left
     and gave the room back on the `]` after the capsule, so every badge had a 5–17 px gap after it that depended
     on its reference's digits. Put a compensation where it is drawn over (inside the capsule), and keep each line's
     sum unchanged.
587. **An inline badge as plain inline spans in wrapping text** → it broke between its icon slot and its label, the
     icon at the end of one line and the label on the next. A badge outside the box is one `inline-flex` piece, one
     line tall, aligned `top`.
588. **Writing the message box with `input.value =` or `setRangeText`** → both clear the
     textarea's undo history, so a badge that arrived after a file paste (and the paste's own
     text) could not be taken back with ⌘Z. Changes the user should be able to undo go through
     `replaceInputUndoably` / `insertIntoInput` (`execCommand('insertText')` over the part that
     differs), falling back to an assignment only when the box is not focused or mid-composition.
     Undoing the token then removes the attachment, as deleting it by hand does.
589. **A write from inside the `input` event of an editing command** → `execCommand` fires the
     box's `input` event synchronously, and Chromium refuses an `execCommand` nested in it
     (measured: the inner call returns `false`). The attachment sync wrote from there, fell back to
     an assignment, and the outer write put its own value back over it: a pasted badge lost its
     token and its chip was removed. `replaceInputUndoably` sets `inputWriting` while its command
     runs; a `quiet` write (`setInputText`) skips the box's listeners as a plain assignment did, and
     a `deferred` one (`insertIntoInput`, the user's paste) runs the owed sync after the command.
     Once a command ran the box holds the target value, so no caller inserts a second time.
590. **An automatic undoable edit as an undo step of its own** → after a badge paste, the host's
     remap of `[@999999 …]` into the real `[@3 …]` was a second undo step, so the first ⌘Z brought
     the placeholder back, the sync found the real token gone and removed the attachment, and the
     placeholder was left as dead text. The view's own edits (a remap, a label refresh, a failed
     placeholder turned into its name) are recorded in `autoEdits`, and an undo landing on the state
     before one is followed by one more undo on the next task (`passOverAutomaticEdit`; measured in
     Chrome: a deferred `execCommand('undo')` works there). The sync stands aside in between
     (`passingOverUndo`). A new attachment's token is not recorded: undoing it is meant to remove
     the attachment.
591. **An editing helper that diffs by UTF-16 unit** → `replaceInputUndoably` could select from
     the middle of a surrogate pair (😀 and 😁 share their high half) and fall back to an assignment
     that cleared the undo history. The prefix and suffix never stop between the halves.
592. **A terminal kept in a set after it exited, typed into without asking** → Run → "Chat's
     terminal" found the conversation's exited terminal, `input` dropped the command, and nothing
     said why. An exited own terminal is restarted first; one still not running is refused aloud.
593. **A resume command that trips the script's own dirty check** → `release-all.mjs` writes every
     version and changelog line before the first upload and commits nothing, so the `--no-bump`
     retry it printed stopped on "uncommitted changes". Under `--no-bump` the release files
     themselves are expected to be dirty, are not counted, and go into `--commit`'s commit.
594. **Mirroring a tool's path normalisation in part** → Pi's `normalizePath` also turns
     `file:///etc/passwd` into `/etc/passwd` (`fileURLToPath`) and, on Windows, `/c/x` into `C:\x`;
     `piGateTool` copied only the `@` and Unicode-space steps, so the URL read as a project-relative
     name and a read of any file went through with no card. Copy every step (`piWindowsShellPath`,
     the `file://` branch), and re-read Pi's `dist/utils/paths.js` on every update.
595. **"Empty" judged without the queue** → `_openChat` opened a history chat into a tab that had
     sent nothing but held queued or scheduled messages, and `start()` keeps the queue, so they went
     out into the opened conversation. And `close()` clears the schedule's timer while the tab reads
     as closed, so `start()` re-arms it.
596. **Resolving "what would my tools act on" with no caller** → `browser_select_tab` with `auto`
     answered through `_resolveTab()`, which skips the caller's own rules, and named a tab its tools
     would not use. Pass the caller wherever the answer is about a caller.
597. **Discarding a store that has no "up to here"** → `browser_console` with `clear` discarded the
     browser's console store while older lines stayed in our buffer, so the replay a later session
     gets lost the lines the answer said were not cleared. Discard it only when nothing was left out.
598. **A run forgotten without its child rows** → deleting a toolbar workflow while its shell step
     ran left the step's Bash row "running" for good: `forget()` closed the run's row and not the
     shell's, which `_end()` did. One helper (`_stopShells`) for both.
599. **Clearing the whole box to take one command out of it** → a `/skill args` message with an
     attachment badge in it cleared the box, the sync then removed the attachment with its token,
     and the badge text was read as an argument. Only the command text goes; the badges stay, and
     `toolbarInvocation` leaves them out of the arguments.
600. **Undo records that outlive the history they describe** → a plain `input.value =` clears the
     textarea's undo history, while `autoEdits` kept entries from before it, so a later undo landing
     on a value one of them started from undid one step too many. Every outright write goes through
     `assignInput`, which clears them.
601. **A flow shift inside a badge in the message box** → the mirror wraps the badge elsewhere than
     the textarea, and every letter after it stands off the caret — by a pull's width on the next
     line, or by a whole line. Three shapes, all measured against the real textarea in headless
     Chrome (its UA-shadow text node, 20 widths): the label pulled left with a margin fitted more of
     itself before a break place inside it (`-`, `—`, `/`, CJK); a pull taken on the `[`'s line and
     given back after a `]` on the next line moved that next line right; and any positive shift
     before the `]` (or the capsule's end padding in a badge the textarea broke) made the mirror
     overflow where the textarea did not. So the label is only drawn (`position: relative`), a badge
     broken anywhere from `[` to `]` gets no flow shift but the zero-sum pair at its start, and the
     shift before the × is never positive. Reported as "with many badges the caret stands left of
     the previous word's last letter". The one mismatch left is LayoutUnit rounding at a text-item
     boundary, a hundredth of a pixel, which can move a segment ending exactly at the edge.
602. **A question written into a status line that others rewrite** → the composer's "link or copy?"
     buttons lived in `pasteStatus`, which the next paste set to "Adding clipboard files…" at once; the
     buttons went, the queued paste waited on an answer nobody could give, and Send stayed disabled
     until the view reloaded. A question that something awaits gets an element nothing else writes.
603. **A block style on inline segments** → a sent prompt's quote line is several spans (one per
     mark), and `display: inline-block; width: 100%` on each made one line three stacked boxes.
     Wrap the line once and style the wrapper.
604. **Two parsers deciding one boundary** → the sent prompt opened a code fence on any line starting
     with three backticks, the box only on a real fence; the same text was code in one and prose in
     the other. Share the predicate (`fenceOpen` / `fenceCloses`).
605. **A probe of "a frame was drawn" that does not ask whether one was due** → the desktop frame
     watch read a sleeping display (window focused and visible, Chromium occluding it) as a frozen
     picture and reloaded the window every 10 min, ending every terminal. Ask the page's
     `visibilityState`, skip lock/suspend, and do not count a timer the renderer fired late.
606. **A CLI's status answer passed on whole** → Claude Code's `mcp_status` carries each server's
     `config` with its `Authorization` header; forwarding the object would put a bearer token into the
     webview state. Read named fields only (`claudeMcpServers`).
607. **A switch that the CLI persists** → `mcp_toggle` writes `disabledMcpServers` into
     `~/.claude.json` for the project, so "use only this server here" would have turned servers off
     in the user's terminal sessions. Name the server in the prompt instead.
608. **Reading a list the moment the process answers** → Claude Code fetches the claude.ai
     connectors after `initialize`, and the first `mcp_status` listed none of them. Ask again until
     the list holds still.
609. **Scrolling an element that is already on screen** → every native action centred its target,
     so the click on a hover menu's item moved the page, the trigger left the pointer and the menu
     closed. Scroll only a target that is not wholly on screen.
610. **A visibility test answered in the wrong viewport** → inside a frame, `innerHeight` and
     `elementFromPoint` are the frame's, so a target far down a frame taller than the window read as
     on screen, nothing scrolled, and the click failed. Judge a frame's target only once every frame
     owner on the way is itself wholly on screen; otherwise scroll as before.
611. **"No markers left" read as "resolved" where git writes none** → under `-merge`, `binary` or a
     custom merge driver a conflict leaves one side in the file and no marker, and Commit staged and
     committed it with the other side gone. Ask `git check-attr merge` before trusting the markers.
612. **A per-turn policy that replaces the thread's** → Codex's turn `sandboxPolicy` sent with only
     `writableRoots` reset `networkAccess` to its default. Build it on what the thread answered with.
613. **A width test that knows the home directory but not what holds it** → `/Users` or a link to `/`
     passed as an extra folder, and Codex was given the whole home as a writable root. Refuse any
     ancestor of home and any root, by real path.
614. **Settings fixed when a session opens, changed by the window later** → a folder added to the
     workspace never reached a conversation that follows the window's folders. Subscribe and apply.
615. **A binary merge judged by the working file only** → git falls back to a binary merge when any
     of base, ours or theirs is binary; ours text against theirs binary leaves our text and no
     marker, and Commit staged it with theirs gone. Ask the index's stages, and `merge.default`.
616. **Subtracting only the last change from a snapshot taken at the start** → Codex's thread
     sandbox still listed a folder given at the start, so a removed folder came back with the next
     change. Remember everything you ever added, and record a change as sent only once accepted.
617. **An await between two lock checks** → a mutation of a folder already checked registered
     while a later folder's identity resolved, and the agent started during a branch switch.
     Resolve first, then check everything synchronously before starting.
618. **`realpathSync` as canonical** → it keeps a case-insensitive volume's path as typed; compare
     paths by `realpathSync.native`, or `/USERS` is not `/Users`.
619. **"The sign-in's submit button" looked for in the whole document** → a sign-in with no
     `<form>` has the document as its root, and the first `type=submit` there was a header's search
     form: `browser_sign_in` submitted the search, the results page showed no sign-in step, and the
     call answered `signedIn: true`. A formless field takes no button that belongs to a form, every
     candidate is read for words that lead away, and a button after the field wins
     (`submitAfterFill`, `submitStep`).
620. **An account picker recognised by a substring of the username** → after a sign-in the
     dashboard's "Admin" link, or a header button holding the user's email, read as an account
     tile, and `browser_sign_in` clicked it. A tile must name a username whole, the agent's hint
     counts only as a full email, and a tile is acted on only after an earlier step of the same
     call (or on a known identity provider) and never on a site a password was already sent to.
621. **A one-time-code field recognised by the word "code"** → a promo, postal or phone code field
     beside a sign-in form outranked the form, so the sign-in stopped for a 2FA code nobody had
     asked for — or typed the user's code into it. A bare "code" or "pin" counts only on a short
     numeric field, and never next to promo/postal/phone words (`codeFields`).
622. **A name declared twice inside a page script** → the scripts are JavaScript in template
     literals, so the typecheck never reads them: a second `const labels` in the suggestion script
     compiled, built and shipped, and the script then failed to load in every page — no list under
     a field, no save offer, no `browser_sign_in` step, and no error anywhere. `pageScripts.test.ts`
     parses every page script (form, suggestion, passkey gate) with its interpolations stubbed.
623. **"No sign-in step on the page" read as signed in after a username alone** → a password page
     still loading, a "check your email" page or a step the reader does not know answered
     `signedIn: true`. Only a step that signs in (a password, a code, an account tile, "stay
     signed in?") makes an empty page a success; after a username the loop waits, and a timeout
     there is `needs_user`.
624. **`Browser.setDownloadBehavior` through VS Code's CDP proxy** → the proxy answers it with `{}`
     and does nothing (a `Browser.*` handler of its own, `mainImpl.js`, VS Code 1.150), so the
     download still opens Electron's save dialog and the agent waits on a dialog it cannot answer.
     `browser_download` sends `Page.setDownloadBehavior` on the page session, which the proxy
     forwards to Electron's debugger. See [Downloading files](special-cases.md#downloading-files-from-a-page-browser_download).
625. **A download behaviour left set** → it is the browser profile's, not the tab's, so every later
     download in every browser tab — the user's own — goes silently into a staging folder named by
     GUID. `_clickDownload` resets it to `default` in a `finally`, bounded, on every exit.
626. **Showing `execFile`'s `error.message` to the user** → for a process that exits non-zero or is
     killed by the timeout it is `Command failed: ` and the whole argument list, so an offline Commit
     showed the CLI's path, its flags and the entire system prompt, in red, taller than the composer —
     while the real reason sat unread in stdout (Claude's `--output-format json` result). Read the
     reason from the output (`commitFailureText`), never the message.
627. **Removing or renaming a member of `src/` that `desktop/src/main/chat/host.ts` uses** → both builds
     pass (electron-vite does not type-check) and every desktop chat agent throws at its first use:
     `dispatchBroker` was removed from `McpServer` and from `extension.ts`, and its twin there stayed. Only
     `npm run typecheck` in `desktop/` sees it; `npm run check` runs it first now.
628. **A broker share checked by its connection's id alone** → saved connections belong to every window,
     shares to one, so an edit in window A left window B's read-only share alive with writes allowed or
     another host behind it. A share holds the connection's `revision`, compared wherever the list is read.
629. **Testing `normalizeWhere` (desktop) in Node only** → Node keeps the `*` of `http://google.*/`, Chromium
     writes `%2A`, so the pattern passed its test and was refused in every form of the application.
630. **Hiding a `showModal()` dialog with CSS** → it stays modal, and the page under it answers no click with
     nothing to be seen. `OwnFilters.release` closes it as well; the picker never stands inside what it hides.
631. **Counting a page's reverts by text node** (desktop's translator) → `textContent = …` makes a new node
     each time and an attribute has none, so two observers undid each other in microtasks for ever and the
     tab froze (#300 again). Count by the place that changed, and until the browser runs its next task.
632. **Saving "what it was" of one element twice** → the picker's preview hid an element two groups shared,
     and the second time kept `display: none` as its original, so Show again left it hidden. Once per element.
633. **Reading any `[…]` line as a filter list's header** → `[::1]/##[data-ad]` has the same ends, was skipped
     with nothing said, and saving the list as text then deleted that filter. A header holds no `#`.
