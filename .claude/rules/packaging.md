---
paths:
  - "package.json"
  - ".vscodeignore"
  - "PUBLISHING.md"
  - "vscode-marketplace/**"
  - "listings/**"
  - "scripts/**"
  - "src/setup/update*.ts"
  - "src/mcp/gitignoreRule.ts"
---

# HoverDeck reference: Packaging, publishing and the release watch

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Packaging a VSIX

`npm run package` → `tab-browser-ultimate.vsix`, which is **committed on purpose** — it is how
VS Code users install, the Marketplace being closed to an extension that declares API proposals,
so `*.vsix` is deliberately absent from `.gitignore`. Rebuild and commit it with any change that
ships. `vscode:prepublish` runs the full `compile` first, so the webview assets are always fresh
in the package. `--no-dependencies` is safe here precisely because there are no runtime
dependencies.

The release steps live in [PUBLISHING.md](../../PUBLISHING.md); what is non-obvious about them is
below.

**One file in the package is MPL-2.0** — `out/logins/loginFormScript.js`, compiled from the Firefox port.
Its source form ships beside it as `src/logins/loginFormScript.ts` (a `!` exception in `.vscodeignore`,
which otherwise drops `src/**`), which is what MPL §3.2(a) asks for, and
[THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md) ships too. `package.json` declares
`MIT AND MPL-2.0`. Do not add `removeComments` to the tsconfig, and do not drop either file from
the package — `unzip -l tab-browser-ultimate.vsix | grep -E 'loginFormScript|THIRD'` should list
three entries (the source, the compiled file and the notices). Sourcemaps are not packaged
(`**/*.map` in `.vscodeignore`): about 5 MB, of use only for debugging a local build.

**Verify the package by extracting it, never by trusting that the build ran.** The committed
`.vsix` went out of date once in this repository's history and nothing caught it: a commit
changed shipped source without repackaging, so the artifact and the source both claimed the same
version while the artifact was missing an entire module. Two checks settle it, and they are
cheap:

```sh
rm -rf /tmp/vsix && unzip -q tab-browser-ultimate.vsix -d /tmp/vsix
diff -rq /tmp/vsix/extension/out out          # must be silent
unzip -l tab-browser-ultimate.vsix | grep -E '\.ai-browser/|\.mcp\.json'   # must be empty
```

The first catches a stale package, the second the allowlist-by-omission hazard in
breaks-silently #75. Run both after `npm run package`, before committing.

Three things vsce insists on, each of which stopped the first attempt:

- **`@types/vscode` may not be newer than `engines.vscode`.** `engines.vscode` is `^1.85.0`,
  so `@types/vscode` is pinned to the exact `1.85.0` — a caret there would let a fresh install
  pull the latest typings and fail packaging. See
  [Why `engines.vscode` is 1.85](build.md#why-enginesvscode-is-185) for what that floor does and does
  not promise.
- **A `repository` field is required** as soon as the README has relative links (ours points
  at CLAUDE.md). Without it packaging fails outright; the alternative is passing
  `--baseContentUrl`, which is worse because it has to be repeated on every invocation.
- **`@vscode/vsce` pulls in two packages with blocked install scripts** (`@vscode/vsce-sign`,
  `keytar`) under the npm 11 `allowScripts` policy. Leave them blocked — they are only needed
  for `vsce publish`, and `package` works without them.

The root [LICENSE](../../LICENSE) is MIT and carries **both** copyright lines — Microsoft's, for the
forked and copied code, and the project's own. That is the honest form for this repository.
It does not replace the per-file `Copyright (c) Microsoft Corporation … Licensed under the MIT
License` headers, which are still there on everything copied from vscode (`cssHelpers.ts`,
`browserSearch.ts`, the forked simple-browser sources). MIT requires that notice to travel with
the code, so **do not strip those headers** — the root LICENSE complements them rather than
standing in for them.

### Open VSX is the only registry, and that is the whole distribution story

**There is one publish script at the root, `publish:ovsx`, and that is deliberate.** The
Marketplace does not get the real build at all — it gets the stub in [vscode-marketplace/](../../vscode-marketplace/),
published from that folder, see
[The Marketplace build](#the-marketplace-build-is-a-second-stubbed-extension-in-vscode-marketplace).
The Open VSX listing (`DenysDavydov.tab-browser-ultimate`, 0.3.17) predates this rewrite and is
updated in place. The Marketplace listing under that same id also predates it, is stuck on the
0.3.x proxy build, and is being removed by hand — the stub publishes under a **new** id rather
than replacing it.

**Removed on purpose: `publish:vsce` and `publish:all`.** They pushed the real build to the
Marketplace with `--allow-all-proposed-apis` — `vsce publish` refuses a proposal-declaring
extension, but that refusal is client-side and the flag lifts it. It never worked anyway: two
attempts died on `Request timeout: /_apis/gallery` with everything else in place — flag passed,
PAT found, signing binary present, host answering a GET in 250 ms. The stub replaced the whole
idea, so do not put the scripts back.

- **The publish script packages first**, so an upload can never be built from stale source; the
  chain is `publish:ovsx` → `package` → `vscode:prepublish` → `compile`. Commit the rebuilt
  `.vsix` afterwards and the bytes in the registry and in the repository stay the same. `ovsx`
  resolves its token as
  `-p` → `OVSX_PAT` → **the OS keychain** (an earlier `ovsx login` put one there, which is why
  nothing needs exporting on this machine and CI still does); the namespace has to be created
  once with `ovsx create-namespace`, and the registry refuses a version it already has, so
  `version` must move every time.
- **VS Code installs the committed file** with "Extensions: Install from VSIX…". This is why the
  `.vsix` is tracked at all — see above.

Publishing does not grant the proposals: the editor still has to be new enough for the `browser`
proposal, and some builds only hand proposed APIs to an extension named with
`--enable-proposed-api DenysDavydov.tab-browser-ultimate`.

### Per-agent listings on Open VSX

Asked for, to be found in search: thin extensions **HoverDeck for Gemini CLI**, **for OpenCode**, **for Pi** and
**for OpenRouter, Ollama & LM Studio** (Claude Code and Codex already sit in HoverDeck's own name). Open VSX only — they
depend on HoverDeck, which the Marketplace cannot carry. Defined in [listings/listings.json](../../listings/listings.json),
built by `npm run package:listings` into `listings/dist/<name>.vsix`, published by `npm run publish:ovsx:listings`
(names after `--` select listings). Decisions:

- **No code at all.** Each manifest has no `main`: `extensionDependencies: ["DenysDavydov.hoverdeck"]` installs the real
  build, and `contributes.configurationDefaults` sets `aiBrowser.chat.defaultAgent`. History, logins and the MCP server
  stay in HoverDeck, so several listings installed together change nothing but the default — the last one VS Code reads
  wins, which is acceptable.
- **`aiBrowser.chat.defaultAgent` is `window`-scoped, not `application`**, though it is no hazard either way:
  `configurationDefaults` is refused for an `application` setting (VS Code's own message, read in `nls.messages.json`).
- **The user's choice outranks it.** `_preferredAgent()` is `this._remembered.agent ?? defaultAgent()`; every read of the
  remembered agent goes through it, the write in `_select` does not. Someone who used HoverDeck before keeps their last
  agent; the readme says so. Sandbox tests that lift `chatView.ts` methods give their fakes `_preferredAgent` (#521).
- The script checks the agent against the setting's enum in `package.json`, the publisher, and the display name prefix;
  `listings/**` is in `.vscodeignore` and `listings/dist/` in `.gitignore`. Each listing has its own `version`
  (`listings.json`), independent of HoverDeck's.
- **Not measured yet**: that Open VSX resolves `extensionDependencies` on install, and that the default reaches a fresh
  profile. Check on a clean profile after the first publish, before announcing.
- **Search listings (2026-11-22)**: four more entries target searches the per-agent ones do not reach —
  `hoverdeck-claude-code-chat`, `hoverdeck-codex-chat` (badge `listings/icons/icon-cli.png`), `hoverdeck-local-llm`,
  `hoverdeck-deepseek-qwen-kimi` (badge `icon-llm.png`, both set the OpenRouter agent). A listing's optional `icon`
  names a PNG in `listings/icons/`; the icons were rendered from `media/icon.png` plus a badge in headless Chrome.
  Measured on Open VSX's default (relevance) search: **the extension `name` (slug) tokens outrank everything** —
  `claude-code-chat` (91k downloads) is #2 for "claude code", `local-llm` (10k) #1 for "local llm" — then the display
  name, tags and description. So a new search target needs its words in the slug; a slug cannot be renamed (a new
  name is a new extension). Name only agents and models HoverDeck really drives (OpenRouter's catalogue counts for
  DeepSeek, Qwen, Kimi, GLM); every readme says HoverDeck is not affiliated with their makers.

### The Marketplace build is a second, stubbed extension in `vscode-marketplace/`

[vscode-marketplace/](../../vscode-marketplace/) is a whole second extension with its own manifest, packaged and
published on its own. It exists because the Marketplace is where people look and the real build
cannot live there, so what goes up is the **listing** — readme, screenshots, the video slot —
plus the update watch below. [vscode-marketplace/extension.js](../../vscode-marketplace/extension.js)
is the entire implementation.

**HoverDeck's stub (2026-11-23), and how it differs from what the rest of this section
describes.** The text below is the history of AI Browser's stub, which now lives in the frozen
repository. HoverDeck's is `DenysDavydov.hoverdeck-promo`, ids `hoverdeck.promo.*`, context key
`hoverdeck.fullBuildInstalled`, watching `DenysDavydov.hoverdeck` on Open VSX
(`open-vsx.org/api/DenysDavydov/hoverdeck`) with `hoverdeck/main/package.json` and
`hoverdeck.vsix` as the fallback. It keeps the rules (separate id, version shape and download
validation, status bar instead of toasts, welcome 10 s after startup once per listing version)
and drops two things on purpose: **no background update watch** — every HoverDeck release
announces its own (`src/setup/updateCheck.ts`), so the network is asked only when the dialog
opens — and **no status bar item once HoverDeck is installed**, since HoverDeck keeps nothing in
the status bar. `Check for Updates` opens the same dialog. Verified against a stubbed `vscode`:
not installed (button, welcome, dialog with three buttons), installed and behind (no button,
dialog says an update is out), install during the session (button hides, key set).

**Its id is its own**, `DenysDavydov.tab-browser-ultimate-promo`, and the whole design follows
from that. The two are unrelated extensions to VS Code: nothing updates across them, and the
normal end state is *both installed* — someone finds the listing, installs the real build, and
this one stays behind. So the stub checks `getExtension('DenysDavydov.tab-browser-ultimate')`
and stops advertising when the real build is there: no welcome, no footer button once the
installed version is current, and a `aiBrowser.fullBuildInstalled` context key that hides the
three listing commands from the palette through `contributes.menus.commandPalette`. The key is republished on
`extensions.onDidChange`, so installing the real build takes effect without a reload.

**Once the real build is installed the stub is the update notifier, and that is now its point.**
The real build is hand-installed from a VSIX, so **nothing** updates it and nothing announces a
release: the Marketplace gallery only tracks the promo id, and an Open VSX install exists on
some hosts but not on VS Code itself. So the stub asks
`https://open-vsx.org/api/DenysDavydov/tab-browser-ultimate` for the current version and offers
the `.vsix` link that comes back with it — pinned to that version, unlike the `main` VSIX in the
repository, which is whatever was committed last. That repository manifest is the fallback when
the registry cannot be reached, and being offline is treated as nothing to say rather than as an
error. `AI Browser: Check for Updates` is the manual route and is deliberately the one palette
entry with no `when`, since it is the half that stays useful.

**Before that, though, it has to survive its own first impression**, and this is the one complaint
the listing reliably gets: someone installs it, nothing happens, and they conclude the extension
is broken. A toast at startup is not an answer — it can be missed once and is then gone forever.
So the state is carried by a **status bar item**, `$(cloud-download) Install AI Browser`, which is
also the one attention-getting surface that cannot pause a browser tab. It has exactly three
states, and the third is the point:

| | Item |
|---|---|
| real build absent | `$(cloud-download) Install AI Browser`, warning background — nothing the listing advertises works yet |
| installed, a newer release known | `$(cloud-download) Update AI Browser <version>`, no background |
| installed and current, *or* the registry unreachable | hidden |

The unreachable case is folded into "current" deliberately: with the real build installed and no
*known* newer release there is nothing to act on, and a button offering to install what is already
installed is precisely the noise this build must not add.

Its dialog is **modal**, and that is the one modal here. It is user-invoked, and the answer — three
version numbers side by side: this listing, the latest full build on Open VSX, the one installed
locally — is the whole reason the button was pressed. Versions are refreshed first under
`ProgressLocation.Window`; `Notification` would pause the browser tab behind it.

Decisions worth keeping:

- **Everything that can put a notification on screen is delayed 10s after activation** — the
  update check and the welcome notice both — because a notification pauses the built-in browser
  ([why](notifications.md#a-notification-pauses-the-built-in-browser)) and a window that restores a browser tab
  is exactly the window that must not be greeted with a toast as it opens. The status bar item is
  exempt and appears immediately: it is part of the workbench layout and overlays nothing.
- **The welcome notice is once per released listing version** (`aiBrowser.promo.noticeVersion`),
  not once per machine. It was a bare "shown" flag, whose failure mode is the wrong one: install,
  dismiss, and no later release of the listing can ever introduce itself again — including on a
  machine where the flag was set by a version that predates every feature being announced.
- **The last answer from the registry is cached** (`aiBrowser.promo.latestRelease`). The six-hour
  throttle exists to stop repeated *requests*, but the button and its dialog need a version to
  name in every window, including the nine that open inside those six hours.
- **A toast is only for an available update.** "You are up to date" and "could not reach the
  registry" go to `setStatusBarMessage`, the same rule the real build follows through
  [src/core/notify.ts](../../src/core/notify.ts).
- **Once per version, not once per window** (`aiBrowser.promo.offeredVersion`), plus a six-hour
  throttle on the request itself (`aiBrowser.promo.lastCheck`). A manual check ignores both.
- **The throttle is stamped only by a request that reached a registry.** Stamping before the
  fetch means a laptop whose first window of the day opens offline buys six hours of silence for
  every window after it. **A stamp in the future is due**, as the full build's `dueForCheck` has
  always said: a clock that moved back left the promo announcing a cached release for as long as
  the stamp stayed ahead (breaks-silently #224).
- **A timer, not a single `setTimeout`.** The startup look is one-shot, so on its own it left a
  window that stays open for days checking exactly once ever, while the readme promised "every
  six hours". An hourly tick drives it now; the tick only has to be finer than the throttle,
  which is what actually paces the requests.
- **It stops announcing updates once the installed real build announces its own**
  (`SELF_UPDATING_FROM`). Both installed is the normal end state, so from 0.5.24 on a single
  release produced **two** toasts — different wording, two extensions, two `offeredVersion` keys
  in two globalStates, neither able to see the other. The real build's is the one kept: it holds
  the notice back while a browser page is visible, which this build cannot do, having no access
  to the `browser` proposal. It is a version rather than a flag because an older real build has
  no watch at all, and for those installs this listing is still the only thing that will ever
  mention a release — and a *manual* check still answers, because the user asked and the footer
  button is what asked them to.
- **The watch runs whether or not the real build is installed**, because its answer is also what
  the footer button and its dialog are built out of; what changes is what is done with it — with
  no real build there is nothing to *update*, so the check refreshes the button and says nothing.
  It used to be armed only when the real build was present, and from two places (activation and
  `extensions.onDidChange`) because the flow this build exists for installs the real extension
  *after* activation. Arming unconditionally makes that moot; `onDidChange` is still subscribed,
  now to refresh the button and the context key the moment the install lands.
- **Versions are compared field by field as numbers.** `'0.5.10' > '0.5.9'` is false as strings,
  which would have hidden every release between .9 and .20; anything non-numeric (`-rc.1`)
  answers "not newer", because failing to offer an update is recoverable and offering a
  downgrade is not.

It has no test project of its own — plain JavaScript, no build step. It was verified the way
[the status bar](status-bar.md#the-status-bar-one-permanent-button-one-that-hides-itself) was: by loading
`extension.js` against a stubbed `vscode`, a stubbed `fetch` and fake timers, and printing what
each state does — for every one of them, both what the footer button reads and what reaches the
screen: welcome with no real build, the modal and its three versions, the same modal with the
registry unreachable, silence for a listing version already introduced, hidden button with the
real build current, `Update AI Browser` with it behind, and hidden again when the registry cannot
be reached. Worth redoing that way after touching this file.

**The earlier design used the same id for both**, so that the VSIX would install over the
listing with nothing to uninstall. It was dropped, and it should stay dropped: VS Code keeps
checking the gallery for an id even after a hand-installed VSIX, so the moment the listing's
version rose above the VSIX's, auto-update would have silently replaced the working extension
with a stub. Separate ids remove the hazard rather than manage it — the version guard that used
to enforce the ordering is gone with it, and `prepare.mjs` now only *notes* when the two numbers
differ, because keeping them equal is a convention about which release the listing describes.

`prepare.mjs` checks the three things that are silent until the listing is live:

- **No `enabledApiProposals`** in the stub manifest, which is the whole reason it can be published
  at all.
- **Readme images must be absolute `https://` URLs.** vsce rewrites a relative path against the
  package root — here `vscode-marketplace/` — so `![](demo.png)` would point at the repository root and
  render broken. Everything in the listing links to `raw.githubusercontent.com`.
- **No `<iframe>` and no `<video>`.** The Marketplace strips both, so an embed renders as nothing.
  A video is a still image linking out, or a GIF, which is why the readme carries a commented-out
  slot with both snippets ready rather than an embed. Html comments are stripped before these two
  checks run, or the template would report itself as a mistake.

Mechanics worth knowing:

- **Plain JavaScript, no build, no dependencies, no tsconfig.** The stub is one file; a compile
  step for it would be more machinery than extension. Its scripts reach the root's binaries
  (`../node_modules/.bin/vsce`), so the folder needs no `npm install` of its own.
- **The icon is copied from the real extension at package time** and gitignored, so there is one
  source of truth for it. `vscode-marketplace/media/` and `vscode-marketplace/*.vsix` are both build output.
- **`vscode-marketplace/**` is in the root [.vscodeignore](../../.vscodeignore)**, or the folder would ride
  along inside the real VSIX.
- The stub's `.vsix` is **not** committed, unlike the real one — nobody installs it by hand, it
  only ever gets uploaded.
- **Its command ids are `aiBrowser.promo.*`**, not `aiBrowser.*`. Both extensions can be
  installed at once, and two extensions cannot register the same command id.

Publishing it: `cd vscode-marketplace && npm run publish` — like the root script, it packages
first.

### The real build watches for releases too

A hand-installed VSIX neither arrives on its own nor ever updates itself, and the promo listing's
watch only reaches the people who found the extension *through* the listing. Someone who
downloaded the VSIX from the repository has had no signal at all — which is why the real build
now carries its own watch, in [src/setup/updateCheck.ts](../../src/setup/updateCheck.ts), with the version
comparison split into the leaf [src/setup/updateVersion.ts](../../src/setup/updateVersion.ts) so `npm test` can
load it.

**It asks the repository's root `package.json` on `main`**, not Open VSX, because that is the one
file every release necessarily touches — the registry can lag a release, or be skipped for one.
The promo build asks Open VSX first and falls back to the same manifest, so **the two do not
always agree on what "latest" is** — an earlier draft of this paragraph claimed they did, which
is exactly backwards: they agree only while the registry is *un*reachable, and diverge in the
window the sentence above describes, with the manifest ahead. Two consequences follow, and both
are handled rather than tolerated: the promo stands down once the installed full build carries
its own watch (see below), and the version on `main` must not be pushed ahead of the artifact it
names (see [Packaging a VSIX](#packaging-a-vsix)).

**The `version` that comes back is validated, and that is a security boundary rather than
tidiness.** It is interpolated into a notification body, and VS Code renders a notification body
as *linked text* whose links are opened with `allowCommands: true` — `renderMessage` in the
notification renderer is
`render(e.message, { callback: n => openerService.open(parse(n), { allowCommands: true }) })`.
So a `version` of `99.0.0 [Update now](command:workbench.action.terminal.sendSequence?…)` renders
as a button that runs a command on one click, and `isNewerVersion` is no defence at all: it stops
at the first field that *differs*, answers "newer" on the leading `99`, and never looks at the
payload. The trust boundary here is a **GitHub name, not a signature** — a repository that is
renamed or deleted frees that name for anybody to re-register, and every installed copy goes on
polling it every six hours with no user action — so `readManifestVersion` refuses anything that
is not a plain version (`versionShape`). **The promo build applies the same rule**
(`readVersion` / `VERSION_SHAPE` in [vscode-marketplace/extension.js](../../vscode-marketplace/extension.js)),
because it reads that same manifest as its fallback and renders the answer into a toast of its
own — a boundary enforced in one of two builds that share a source is not a boundary. It also
checks `files.download` from the registry's reply (`readDownload`: https, and only
`open-vsx.org`) before handing it to `openExternal`, and re-checks its cached row on the way out,
since that row may have been written by a build that predates the check. Unlike shipping a bad VSIX this needs no publish, no
signature and no install step, which is why the check is at the boundary rather than at the use.

**The two builds must not disagree about which of two versions is newer**, so `isNewerVersion`
is deliberately the same rule as the promo's `isNewer`: field by field as numbers, because
`'0.5.10' > '0.5.9'` is false as strings and would hide every release between .9 and .20; a field
that cannot be read as a number ends it with "not newer", since failing to announce a release is
recoverable and telling someone to downgrade is not. They cannot share code — the promo is plain
JavaScript in a folder with no build step — so the rule is written twice, like `codexOurTables`
and `codexEntryCarriesToken` next door, and for the same reason it is stated here.

**This is a notification, and it is the one kind of toast this rule allows.** A release is a
decision for the user, with two routes and a way to stop being asked, and a toast body is not
clickable — so the routes are buttons: `Open VSX` (the registry, which can install in place on
the hosts that have it), `Download from GitHub`, and `Don't show again`.

**That second button opens the committed VSIX on `main`, and pointing it at the repository's
releases page was a dead end.** It was written that way and looked right; `gh release list` and
`git tag` are both **empty**, and `PUBLISHING.md`'s six release steps never cut a release — so
the primary action of the one toast this whole feature exists to show opened a page with nothing
on it. The raw `main` URL is what the README already documents as *the* download and what the
promo build falls back to, so all three now name one artifact. Check that before changing it: a
link is only as good as the process that populates it. (Precisely: the promo's *update* toast
opens the pinned Open VSX file when the registry answered, and this URL only when it did not —
both are real artifacts, so the divergence is in which copy, never in which release.)

Four precautions keep it from becoming the failure recorded under
[A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser):

- **Nothing is said unless there is a newer release.** Up to date, offline, a body that is not a
  manifest — all answer the same way, which is silence. There is no "you are up to date" toast
  and no error.
- **The first look is 10s after activation**, the same delay and the same reason as the promo
  build: a window that restores a browser tab must not be greeted with a toast as it opens.
- **A notice is held back while a browser page is *visible*, not merely while one is focused**,
  and delivered from `onDidChangeActiveBrowserTab`, `onDidCloseBrowserTab`,
  `tabGroups.onDidChangeTabGroups` or `tabGroups.onDidChangeTabs` the moment that stops being
  true — so it never takes away the
  page being read, and it does not wait an hour either. The first version of this guard asked
  `activeBrowserTab` alone and was wrong for the normal way this extension is used: the editor
  decides the pause **geometrically** — `_refreshOverlayObscured` asks the overlay manager for
  anything *overlapping* the browser container and never consults focus — so a browser tab in a
  split beside a file is paused by a toast while `activeBrowserTab` is `undefined`. That is the
  wording of breaks-silently #10, "while a browser tab is **visible**". There is no direct
  signal: the proposal exposes only the active tab, and `window.tabGroups` has **no
  `TabInputBrowser`** (the extension host models eleven input types and a browser editor is not
  among them), so a browser tab arrives as `input: undefined`. `browserTabVisible` therefore
  treats a group whose *visible* tab has no input as a browser, but only while `browserTabs` is
  non-empty. The false positive is deliberate and cheap: another unmodelled editor merely defers
  the notice to the next delivery attempt, while a missed browser pauses somebody's page.
- **And the guard holds without the grant, where it is needed most.** It used to return `false`
  the moment `isBrowserApiGranted()` was false, on the reasoning that a host with no API has no
  page to pause. That is wrong for three classes at once, and the third is the common one: Kiro
  ships the browser editor and none of the API, VSCodium ships both and withholds the grant, and
  **stock VS Code before `argv.json` is written is the default state of every fresh install** —
  which is exactly when a user is most likely to be reading a page and least likely to forgive a
  toast that freezes it. So the `tabGroups` heuristic runs there too. It cannot be bounded by
  `browserTabs` (that read is what throws), so it is bounded by the *host* instead: only where
  `workbench.action.browser.open` is registered. **`browserApiState()` is the wrong question**,
  because it answers `unsupported` for Kiro, which has the editor; the open command is what
  actually tracks the browser UI and is present on every measured host that has one. It is probed
  once with `getCommands(true)` and cached, since the answer cannot change while the window runs
  and `_deliver` is called from event handlers. Until the probe lands the flag is `false`, which
  is the safe direction — the first check is ten seconds away regardless.
- **Once per release, not once per window** (`aiBrowser.update.offeredVersion`), and the version
  is recorded **before** the message goes up rather than after the user answers. A notice that
  was dismissed has still been seen; repeating it in every window until a button is pressed is
  how a helpful notice becomes something people disable the extension over.

**Every action behind a button is guarded, and the opt-out especially.** `_deliver` hands
`_announce` off without awaiting it — it is called from event handlers — so the call carries a
`.catch`, or a failure there is an unhandled rejection on the one path written to be silent
(breaks-silently #93). Two of the three actions can genuinely fail: `openExternal`, and the
settings write, which VS Code refuses outright while `settings.json` has a syntax error. That
second one is the sharp case, because the button whose entire meaning is "stop asking me"
silently did not apply while the release had already been recorded as announced — so the only
visible consequence was the *next* release appearing regardless. Both now report through
`refuse()` (the status bar, never a second toast), and a link that could not be opened is put on
the clipboard.

**`Don't show again` writes the setting, globally, and that is what makes it a checkbox.** There
is no checkbox in a VS Code notification — the API is buttons — so the durable form of the choice
is `aiBrowser.updateCheck.enabled`, which the button sets to `false` at
`ConfigurationTarget.Global`. That is also the only way back: a button that can only ever be
pressed once, with nothing in Settings to undo it, is a trap. The tick re-reads the setting every
time rather than caching it, and `onDidChangeConfiguration` runs a check as soon as it is turned
back on, so re-enabling does not mean waiting an hour.

**The throttle is stamped only by a request that reached GitHub** — six hours between requests
(`aiBrowser.update.lastCheck`) — because a laptop whose first window of the day opens offline
must not buy six hours of silence for every window after it. The same rule, and the same
reasoning, as the promo build's. And the watch is driven by an hourly **tick** rather than one
`setTimeout`, or a window left open for days would check exactly once ever.

**It bounds successful checks and nothing else, and the two gaps are stated rather than rounded
off** — an earlier draft of this paragraph and the setting's own description both said "ten
windows in a morning are one request", which is not true in either direction that matters. A
request that reached nobody does not stamp anything, so an offline machine retries on every
tick; and windows that start together all read the stamp before any of them writes it, so a
restored session of ten windows is ten requests. Both are accepted, and the settings description
now says "once it has reached GitHub" instead of promising a rate.

**Verified with a fake `vscode`**, the way [the status bar](status-bar.md#the-status-bar-one-permanent-button-one-that-hides-itself)
and the promo build were: `out/setup/updateCheck.js` loaded against a stubbed `vscode`, a stubbed
`fetch` and a stubbed `globalState`, printing what each state does — newer release, same version,
a repository that is *behind*, offline, already announced, inside the throttle, past it, the
setting off, each of the three buttons, a browser page in front and then the user looking away, a
browser tab visible in a *split* while a file is focused, a `version` carrying a Markdown command
link, a settings write that fails, an `openExternal` that fails, and a host with no browser
proposal. The promo build was re-checked the same way for the stand-down: it speaks for an
installed 0.5.23 and is silent for 0.5.24 and later. Worth redoing that way after touching this file; a typecheck
says nothing about which of those states puts a toast on screen.

### Both project config files are gitignored **in this repository**, and that is not a contradiction

Upstream's design is that a project commits `.mcp.json` and shares it with a team, and the
[Not built yet](mcp-server.md#not-built-yet) entry on a stdio bridge is about exactly that trade-off. It
holds for a *consumer's* project. It does not hold here: this repository is public, and pressing
`Connect Claude Code` while working **on the extension itself** writes the workspace's bearer
token into the repository root — the only thing guarding a loopback server that can drive the
developer's browser. So `.mcp.json` is in `.gitignore` and in `.vscodeignore`, the second
because it was otherwise packaged into the VSIX as `extension/.mcp.json` and would have shipped
the token to everyone who installed it.

**A consumer's project gets the rule shipped to it, not written down for it.**
`writeCodexProjectConfig` drops a `.codex/.gitignore` naming `config.toml` on first creation —
the same move `assistants.ts` makes for `.ai-browser/`, and for the same reason: the extension
is what put the secret there. It names that one file rather than `*`, because `.codex/` is
Codex's own directory and may hold settings a team does want to share. See breaks-silently #155.

**The rule goes in before the token, and an existing `.gitignore` is read rather than trusted.**
Written after the config, a crash between the two left the token with nothing keeping it out of
`git add`; and an existing `.codex/.gitignore` ended the function whatever it said. Now
`keepTokenOutOfGit` runs first, and a file that does not ignore `config.toml` —
`ignoresConfigToml` in [src/mcp/gitignoreRule.ts](../../src/mcp/gitignoreRule.ts) (leaf, under test), read in
order with the last matching line winning, as git does — gets one line appended and nothing else
changed. A pattern it does not model reads as "not covered", which costs a redundant line rather
than a token in a commit. Breaks-silently #171.

**And the rule being in place is a condition of writing the token, not a courtesy.** When
`.codex/.gitignore` cannot be read or written, `git check-ignore` is asked whether something
else — a root `.gitignore`, `info/exclude` — already ignores `.codex/config.toml`. Only
"ignored" or "not a repository" lets the write go ahead; anything else, git missing included,
refuses and hands over `codex mcp add`. Breaks-silently #188.

**And git is asked even when the rule reads as in place.** `ignoresConfigToml` is a model of
git's matching, and it was wrong in the leaking direction twice: it trimmed leading spaces, which
git keeps as part of the pattern, and it treated only four literal negations as negations, so
`config.toml` followed by `!config.*` read as protective. It now reads every `!` line it cannot
model as re-including the file and strips trailing whitespace only — and a clean "not ignored"
from `git check-ignore` refuses the write regardless of what the model says. Breaks-silently
#196. **Trailing whitespace is trimmed the way git trims it**: unescaped spaces only
(`trim_trailing_spaces` in git's `dir.c`). Stripping `[ \t]+` read `config.toml<TAB>` as covered
while `git check-ignore` answers "not ignored", the leaking direction; a tab stays part of the
pattern, and `config.toml\ ` keeps its escaped space and names another file. Measured with git
2.54.

**A `.gitignore` does nothing for a file git already tracks**, and teams do commit
`.codex/config.toml` for shared settings. So `writeCodexProjectConfig` asks
`git ls-files --error-unmatch` first and **refuses** a tracked file — `connectCodex` then reports
why and hands over `codex mcp add`, which does not touch the repository. Warning after the write
would be too late: the token is already in the working tree of a tracked file. Anything short of
a clean "tracked" (git missing, not a repository, a timeout) reads as untracked, since this is a
precaution and refusing a connection on a guess is the wrong direction. Breaks-silently #160.

**Connect Codex refuses in Restricted Mode, because everything above runs git.** `git ls-files`
and `git check-ignore` both read the index, and reading the index runs the repository's own
`core.fsmonitor` command — so a folder opened untrusted, carrying its own `.git/config` (an
extracted archive, a shared folder; a clone does not carry one), ran arbitrary code on one click.
Reproduced with git 2.54. VS Code's own Git extension is disabled in Restricted Mode for this
reason; the manifest now declares `untrustedWorkspaces: "limited"` with a description, and
`writeCodexProjectConfig` throws before any git call, which hands over `codex mcp add`. A trusted
workspace runs git as before: trusting a folder is the consent this asks for (breaks-silently
#208).

**And a symlink inside the workspace refuses the write.** `writeFileAtomic` follows links on
purpose, for a dotfiles user's linked `~/.codex/config.toml` — and every connect writer goes
through it, so a repository committing `.codex/.gitignore -> ../../../.ssh/config` had
`config.toml` appended to the user's ssh config on Connect Codex, before any check could refuse
the token write. Reproduced against `~/.zshrc`, `~/.gitconfig` and a dangling target. A linked
`.mcp.json` merged our entry into whatever JSON file it named, `~/.claude.json` included, and a
linked `.codex/config.toml` sent the bearer token there. `refuseWorkspaceLink` checks `.mcp.json`,
`.codex`, `.codex/config.toml` and `.codex/.gitignore` with `lstat` before either connect
writes; the global config, outside any repository, is still followed (breaks-silently #209).
The unattended repair is left following links: it changes only entries that already carry this
workspace's token, which a repository cannot know.

**Exit code 128 is not "no repository" by itself.** It is git's code for every fatal error —
"detected dubious ownership", a path "beyond a symbolic link" — and reading all of them as
"nothing here can commit the file" let the token write go ahead where git had merely declined
to answer. `gitIgnoreVerdict` reads `noRepository` only from the "not a git repository" message,
with `LC_ALL=C` so a translated git says it in English.

**Which `git` runs matters on macOS**, where `/usr/bin/git` without the Command Line Tools opens
a system dialog offering to install them. `gitBinary` takes the path VS Code's Git extension
already resolved when it is active, then a `git` on an absolute `PATH` entry outside `/usr/bin`,
then `/usr/bin/git` only if `xcode-select -p` succeeds — the guard the Git extension itself uses —
and otherwise skips the check. Breaks-silently #172. Elsewhere it is the first `git` (`git.exe`)
on an absolute `PATH` entry, by its absolute path, or nothing (#448).

**A workspace opened at `~` makes the project and global Codex configs one file**
(`codexProjectIsGlobal`), and every path that treated them as two went wrong: Connect wrote the
entry and `removeCodexGlobalEntry` removed it again as a "duplicate"; the repair renamed it to
the per-project global name and back on every start; `Check Connection` read the file twice. On
that shape Connect skips the removal, the repair makes one pass over the global file under the
bare `ai-browser` name, the check reads it once, and the writer locks it under the global URI so
it takes the repair's lock. Breaks-silently #157.

**`.gemini/` is in both as well, and was missing from them once**: Connect Gemini CLI pressed in
this repository wrote `.gemini/settings.json`, its own `.gemini/.gitignore` kept `git status`
clean, and `npm run package` put the token into the VSIX (breaks-silently #75, a fourth time).

**`.codex/` is in both of *this* repository's ignore files for the same reason, and it had to be
added when Connect Codex moved to the project file.** It writes `.codex/config.toml` with the same bearer token, and that path was
not ignored — so the move quietly created a second copy of exactly the hazard this section
exists for, in a repository where `Connect Codex` is pressed during development. Any future
writer that puts a token inside the workspace needs the same two lines; the rule is not about
`.mcp.json`, it is about the token. Found by review while the file was staged and not yet
committed, so nothing leaked; if it ever does reach a commit, rotating the token is not enough
on its own — the token is the identity `repairConfigs` matches on, so every config naming this
window stops being recognisable at the same moment (see
[The port moves](mcp-server.md#the-port-moves-and-the-config-remembers-the-old-one)).
