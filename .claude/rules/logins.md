---
paths:
  - "src/logins/**"
  - "src/core/securitySettings.ts"
---

# HoverDeck reference: Saved logins and passkeys

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Saved logins and passkeys

The browser saves usernames and passwords, fills them back, and holds passkeys. Everything is in
VS Code's SecretStorage; in HoverDeck only usernames are drawn into a page (the list under a field, below); no MCP tool returns a password value — see
[Keeping password values from the assistants](#keeping-password-values-from-the-assistants) for
exactly what that covers and what it cannot.

**An independent review of the first version found sixteen defects, one of them the failure this
feature exists to prevent** (a wrong password offered as an update). The rules below are the
corrected ones; breaks-silently #237–#258 record each mistake.

**A second round — five review passes and an outside review — found about thirty more, and that
same failure came back through four new doors:** a link clicked after typing a password, a
sign-in POST that ended on the browser's network error page, a sign-up form the server rejected
and drew again, and an offer the extension had already withdrawn whose open picker still wrote.
#259–#289 record that round. Read the outcome table below as a list of things that *also happen
on failure*; every row was once taken for success.

```
page (isolated world)            loginFormScript.ts — finds fields, captures submissions, fills
page (main world)                passkeyGate.ts — asks before navigator.credentials runs
   │  Runtime.bindingCalled          ▲ Runtime.callFunctionOn
   ▼                                 │
LoginWatcher / WatchedTab        loginWatcher.ts — one CDP session per recent tab, a virtual authenticator
   ▼
LoginsFeature                    logins.ts — in-page list and card, pickers, offers, manager, export/import
   ▼
LoginVault → SecretStorage       loginVault.ts, rules in vaultData.ts
```

### HoverDeck beside AI Browser: one toolbar button, no status bar at all, a manager in Chat Settings

Asked for, so the two do not double their interface when both are installed. AI Browser is frozen
and keeps its own toolbar, status bar item and QuickPicks; HoverDeck alone changed:

- **Nothing of HoverDeck's in the status bar** (asked for: "полностью"). The `$(globe)` item,
  `Enable Browser API` / `Restart to finish` and `Remove old AI Browser entries` are gone;
  `registerStatusBar` in [src/setup/statusBar.ts](../../src/setup/statusBar.ts) registers only the menu,
  reachable as the palette command **HoverDeck: Menu** (`hoverdeck.statusMenu`). The share state
  is in that menu; the grant is `HoverDeck: Enable Integrated Browser API`; the cleanup is
  `hoverdeck.removeAiBrowserEntries` from the palette. Sentences that said "the status bar menu"
  in `browserController.ts` now say "the toolbar menu on the browser tab". Confirmations still go
  through `confirm()` / `refuse()` (`setStatusBarMessage`, transient, not an item). The sections
  below describing the status bar items are AI Browser's; read them as such.
- **One button on the browser tab.** The repeat buttons (`navigation@2`, the `hoverdeck.repeat.*`
  entries) are gone from `editor/title`; only the dropdown stays, under an icon of its own
  (`media/icons/hoverdeck-{light,dark}.svg`): a globe with a blue dot in its lower right corner
  (the globe cut away under the dot by a mask), so it reads as a browser and apart from AI
  Browser's plain globe. The first design, a ring through the globe, read as Internet Explorer's
  logo. The delegates and the `Cmd+Alt+C` chord remain. `check-manifest` no longer requires the
  repeat buttons in the toolbar.
- **The page-side names are HoverDeck's own, and they must stay apart from AI Browser's.** The
  form script's isolated world and binding (`hoverdeckLogins`), its registry
  (`__hoverdeckLoginsRegistry`), the passkey binding (`__hoverdeckPasskey`) and state key
  (`hoverdeck.passkey`). One isolated world per name is shared by every CDP session, and each
  install uninstalls whatever the registry lists — so with both extensions on the old shared
  names, each one's attach switched the other's script off, and the sign-in was never captured:
  reported as "it did not ask to save the password" (hestore.hu, a plain POST form). Measured
  after the split with the compiled scripts in headless Chrome against a copy of that form:
  `submit` captured, the next document reports no password field, the card shows.
- **No status bar item for logins.** A saved login is offered **in the page, under the field the
  user is in** ([src/logins/loginSuggestScript.ts](../../src/logins/loginSuggestScript.ts)): usernames
  only, in a closed shadow root in the form script's isolated world, styled by a constructed
  stylesheet (a `<style>` element would meet the page's CSP). A pick reports the host-minted id
  (`suggestPick`), and the host fills through the form script with the password only it holds; the
  footer rows (`suggestAction`: another site's login, manage) run the host's own pickers. The save
  offer is a small card at the top right of the page (`offerAnswer` with its token), its
  buttons on one line: Save or Update, Not now, Never (tooltip "Never for this site") and "…"
  (every answer in a picker); an × in its corner answers like Not now. The card takes itself down
  after 30 s (`cardLifetimeMs`) without answering — the host's offer keeps its own timer — so
  nothing is sent on the timeout. **Trusted input only**: a page dispatching clicks cannot pick a
  login or answer the offer. `genuine()` also re-pins the host's style at the click, refuses any
  ancestor with a transform, zoom or clip-path, and requires the clicked row at its own size under
  the pointer. After a pick the list stays closed for 1.5 s (`pickQuietMs`): the fill's own focus
  moves (trusted `focusin`) would otherwise reopen it over the field just filled. Pressing in the list keeps the focus in the field. `isToken` in
  `loginMessages.ts` refuses any id or token the host could not have minted.
- **The manager is a Chat Settings tab, "Logins & passkeys"** (`createLoginsSettings` in
  `chat.ts`; host `_logins` in `chatView.ts`; contract
  [src/logins/loginsManager.ts](../../src/logins/loginsManager.ts)). The five switches (applied at once,
  written to user settings), Save login from page, Import, Export, a searchable list of logins with
  Copy username, Copy password, Open and a menu (change password, change username, rename,
  delete), passkeys with delete, and the never-save sites with Offer again. **No password crosses
  the webview boundary in either direction**: the view gets origins, usernames, titles and dates;
  copying a password goes to the host clipboard (cleared after 45 s) and a new password is typed
  in a VS Code input box. `readLoginsAction` validates everything the view sends; an action on an
  entry deleted meanwhile is refused. Editor-only (`logins: editor(…)` in `commands.ts`). The
  chat and the logins feature are joined through the leaf's registry (`setLoginsManager`), so
  `chatView.ts` never imports `logins.ts`. "Manage Saved Logins and Passkeys" opens this tab
  (`setManagerOpener` in `extension.ts`) and falls back to the old QuickPick where the chat cannot
  run (below 1.106, Restricted Mode, a remote window). The list redraws only when its entries or
  the search change (#365).

Verified: typecheck, the build, `npm test` (`loginsManager.test.ts`, `loginMessages.test.ts`).
**Not run inside VS Code yet**: the in-page list and card, and the settings tab.

### Where the code came from, and the one MPL file

Asked for: "find a Chrome extension that does this, read its source, use it". The obvious ones
cannot be used, because **this project is MIT and they are GPL** — Bitwarden (GPL-3.0),
KeePassXC-Browser and Proton Pass (GPL-3.0), Kee and Passbolt (AGPL). Copying any of their code
would relicense the extension. So two sources were split by what their licence allows:

- **Bitwarden was studied for behaviour only**, at `bitwarden/clients@a6ffbe65`: when it offers to
  save, when to update, how it fills, how it gates passkeys. Its rules are reimplemented in
  prose-to-code, and none of its code is here. What was taken: compare usernames
  case-insensitively, skip a field that already holds the value, fill only `current-password` on a
  form that also has new-password fields, never fill a frame of another origin, "Never for this
  site" by exact origin, autofill on load off by default, save/update offers on by default.
- **Firefox's password manager was ported**, at `mozilla-firefox/firefox@4b5e436b`: field selection
  (`_getFormFields`), the username-only first step, the three-password-field change-form
  classification, the user-input guard (`userInputRequiredToCapture`), and de-duplication of a
  submission seen twice. MPL-2.0 is **file-level** copyleft, so it is fine inside an MIT
  extension *as its own file with its notice* — [src/logins/loginFormScript.ts](../../src/logins/loginFormScript.ts),
  listed in [THIRD-PARTY-NOTICES.md](../../THIRD-PARTY-NOTICES.md). Anything added to that file is MPL
  too, which is why the extension-side logic lives in MIT files. **The source file itself ships in
  the VSIX** (`!src/logins/loginFormScript.ts` in `.vscodeignore`), so the MPL §3.2(a) source form travels
  with the compiled one rather than behind a link to a moving branch; `package.json` says
  `MIT AND MPL-2.0`. One upstream rule was dropped on purpose — see the capture paragraph below.
- **Browserpass (ISC) was read and not copied.** Its fill does `setAttribute("value", password)`,
  which puts the password into `outerHTML` — where `browser_html` hands it to a model. Our fill
  never touches the attribute.

### Measured facts the design rests on

All measured in Chrome 153 with a CDP harness, then the compiled watcher run against Chrome
through a stubbed `vscode`. Electron 43 (Chromium 150, VS Code 1.140) carries every method and
event below — checked in the framework binary — and the VS Code CDP proxy forwards page-session
commands to Electron's debugger unfiltered (only browser-level `Target.*` / `Browser.*` go through
its allowlist).

- **`Runtime.bindingCalled` needs `Runtime.enable` on the session**, and calls made before it are
  lost, not queued. So `WatchedTab._install` enables first, injects second.
- **A binding added with `executionContextName` exists only in that isolated world**; the page's
  own scripts cannot see or call it. The context's `origin` (from `executionContextCreated`) is
  the browser's word for which site a frame is, and is the only thing an origin is judged by.
- **An empty virtual authenticator refuses `get()` at once — but only with presence simulation
  on** (~35 ms, `NotAllowedError`). With presence off, which is how the watcher keeps it, a
  request it cannot answer waits out its timeout instead. Either way it fails; only the latency
  differs.
- **A credential added after a request started is not picked up**, and switching presence
  simulation on mid-request does not release it. So the credential has to be in place *before*
  the page's call reaches the authenticator — which is what the gate is for.
- **`WebAuthn.credentialAdded` carries the PKCS#8 private key**, plus `userName` and
  `userDisplayName`; `credentialAsserted` carries the new signature counter.
- **`WebAuthn.clearCredentials` fires `credentialDeleted`** for our own removal — never read that
  event as "the site deleted its passkey".
- **React mirrors a controlled input's value into its `value` attribute**, passwords included
  (React 19.2) — so `outerHTML` holds what the user typed. See `browser_html` below.
- **An isolated world is shared by every CDP session that names it.** A second session's
  `addScriptToEvaluateOnNewDocument` with the same `worldName` runs in the *same* world as the
  first — same globals, same context id — so whatever an earlier install left there is what the
  next one finds. See [Installing into the page](#installing-into-the-page).
- **`self.origin` and `location.origin` disagree, in both directions.** In a `srcdoc` frame
  `location.origin` is `"null"` while `self.origin` and CDP both give the page's origin; in a frame
  sandboxed without `allow-same-origin` it is the reverse — the site's address, and an opaque
  `self.origin`. Chrome runs that sandboxed frame out of process, as a target of its own whose
  CDP origin is `://`.
- **A network error page reports nothing.** A form POST that fails commits
  `chrome-error://chromewebdata/`, whose contexts have the origin `://`; the watcher ignores
  those, so that document never sends a single report.

### Capturing a sign-in, and deciding it worked

The page script reports a submission on `submit`, on a trusted click on a sign-in-looking button,
on Enter in a login field, and when a password field is removed from a form the user *acted on* —
submitted, clicked a button in, pressed Enter in — has not typed into since, **and a request went
out after that action**. The last is Firefox's "form removal" capture
without its fetch-success precondition, which is how a single-page app's login is seen at all;
the acted-on condition is ours, because without it a form that merely went away — a route change,
a closed dialog — counted as sent. Firefox's guards then decide it is real: a trusted gesture
since the last capture, and the same values never reported twice.

**There is no capture on navigation**, which Firefox has (`pagehide`, the `navigate` event) and
this port had. Typing a password and then clicking any ordinary link — Home, "Reset your
password", Back — fired `pagehide`, the click passed the gesture guard, and the next document,
having no sign-in form, read as a successful sign-in: the typo became "Update password?".
Firefox turns that capture into a dismissible prompt; here it went through a decision that reads
"left the page" as "signed in". A sign-in that navigates still submits a form or is clicked, and
both of those are captured.

**And a click on a link that goes somewhere is not one of those clicks**, which the paragraph above
claimed and the click handler did not deliver: it let a link through whenever its text "said so",
matched as a substring — `reset` in "Reset your password", `sign ?in` in "Trouble signing in?" — so
the same typo reached "Update password?" through the click capture instead of `pagehide`. What
holds now, and each rule has a failure behind it:

- **A link with an `href` that navigates is never a submit**, whatever it says — a hash route
  (`#/reset`, `#!/…`) included. One whose `href` is empty, a plain `#` or `javascript:` is handled
  in place by a script and may still be one.
- **The submit words are whole words**, bounded by Unicode letters and digits (`\b` is ASCII-only
  and never matches beside Cyrillic), with identifiers split first so `loginButton`, `btn-sign-in`
  and `log_in` still read. `reset` and `change` are not among them: they label the way *to* a form
  far more often than they submit one, and such forms submit through their own submit button. A
  `type=reset` button is never a submit.
- **Any other button still arms the removal capture**, unless its label leads elsewhere
  (`leadsAway`: forgot, reset, help, sign up, back, show, hide, in a few languages). Arming only on
  the submit words was tried and cost every single-page app whose "Log in" is a `type=button` —
  the default in MUI, Ant Design and Vuetify — labelled in another language or with an arrow icon.
- **The removal capture needs a request after the arming click** — Firefox's fetch-success
  precondition, approximated. The isolated world cannot see the page's `fetch`, but a
  `PerformanceObserver` there is told of its fetch, XHR and beacon resource entries, even with the
  resource timing buffer full (measured, Chrome 153). That is what tells a sign-in from a "show
  password" toggle or a route change: both remove the form, only one sent anything. The decision
  waits a second, since an entry is recorded once its response has fully arrived, which can be
  after the page removed the form. A route change that fetches data can still pass; the arming
  rules above are what keep that rare.
- **Moving on while a watched submission's form is still showing ends the watch** as `remained`:
  a trusted keystroke into that form, or a click on anything but a submit. A submit the page
  rejected — form kept, error shown — otherwise read the form going away under the next route
  ("Forgot password?") as its own success, and offered the rejected guess as an update.

Measured end to end — the compiled script in its isolated world, headless Chrome 153, trusted input
events, pages that POST before they swap the form out — against HEAD before this change: ten
sign-in shapes (`type=button` labelled in seven languages, an arrow icon, `div role=button`,
`a href=#`) are captured by both; a hash link "Reset password", a routing button "Reset password",
a toggle then "Forgot password?", and a rejected submit followed by "Forgot password?" with or
without retyping each gave `outcome: gone` — an update offer — on HEAD in at least one form, and
give no submission or `remained` now. **One shape is lost**: an `<a href="/login">` that a script
intercepts with `preventDefault` is a navigating link here, so it is not captured. Breaks-silently
#307, #308, #320.

**A button submits by its explicit type or by its words — not by `.type` alone** (#451). A
`<button>` with no `type` attribute reports `submit` even where there is no form, and an app's
"Forgot password?" is one. So a click captures only on an explicit `type=submit` (or an image
input) or on the submit words with no `leadsAway` word beside them; any other button only arms the
removal capture. **But the watched form's own submit button never ends its watch**, whatever its
words (`resubmits`): Enter submits a form by sending a *trusted* click to its default button
(implicit submission, `detail: 0`), and a typeless default button labelled with an arrow or in
another language was read as "moving on" — every Enter sign-in on such a form ended `remained` two
milliseconds after it started (#466). The same rule keeps a double-click alive. Two shapes are lost
to the narrowing, knowingly: a **formless** typeless button whose label holds no submit word,
followed by a full navigation (the removal capture never fires across one), and a sign-in whose
label carries a `leadsAway` substring next to its submit word (an id `backoffice-login` holds
`back`). Counting every typeless button again would bring back the false success #451 removed, and
a miss costs an offer where a false success costs a password.

**An attempt the page answered and kept its form for is over, and moving on ends it.** A button
with no submit word — an arrow icon, `ログイン`, `Accedi` — only arms the removal capture and
starts no watch, so a rejected guess stayed armed with its own request already sent; a later
route change found "a request after the user acted" (the rejected one) and offered the guess as
an update — #233's outcome, reached past #308. Now an armed attempt (`arm`) ends while its form
still shows once the page has answered (fetch/XHR, not beacons) and gone quiet for 4 s, and in
any case 12 s after it started, the watch's own limit. A click that does not submit ends every
attempt whose form still shows if it leaves, leads away, is in another root, or comes after the
answer — unless it presses again what sent it (`retries`: the arming button or the form's
default button). Measured in Chrome 153, compiled script in its isolated world, trusted input:
rejected icon, Japanese, Italian and formless attempts followed by Forgot, Sign up, a menu, a
logo, an eye then a menu, or a route change 6 s later now capture nothing (all were `gone`
before); Log in, an icon, ログイン, Enter on a typeless icon default button, a 2.5 s chained
profile fetch, an eye during a 2 s request, retyping and pressing again are still captured.
**Lost, knowingly:** a success the page takes more than 4 s after its last answer to show (a
"redirecting in 5 s" page), and a slow sign-in begun after an unrelated fetch was answered.

**Every captured value must be one the user's own input left in its field** — provenance per
value, not per form. `trustedValues` keeps, for each field, the value it held after its last
*trusted* `input` event. A password whose value has changed since — `browser_fill`, the page's
own script, our fill — is not captured at all; a username that fails the same test goes out as no
username, never as the page's choice. Firefox tracks modification per form root, and every
formless field shares the document's root, so one trusted keystroke anywhere — the username, a
search box — made a script-set password look typed. Reproduced: a typed username followed by a
script-filled password was offered for saving.

**Firefox's `value !== defaultValue` fallback is dropped**, the one deliberate departure from the
port. It counts a field as the user's when its value differs from its default — and `browser_fill`
(or the page's own script) sets `.value` without any trusted input, so one click anywhere in the
page made an assistant's values look typed. Reproduced: an assistant's fill and click, after one
earlier user click, produced an offer to save the assistant's password. The username of a
two-step sign-in is remembered under the same rule — only if typed — on one document as well as
across two: the single-document path set Firefox's `mockUsernameOnlyField` before asking.

**An offer is made only once the sign-in visibly worked**, and this is the most important rule
in the feature. Offering on submit means a mistyped password produces "Update saved password?",
and one click on it replaces the right password with the wrong one. Bitwarden avoids that with
the request's HTTP status; an extension has no `webRequest` here, so the evidence is the page:

| What happened after the submit | Read as |
|---|---|
| the field left the page (removed, `display:none`, invisible) and no password field appeared in its place for 1.5 s | worked |
| the field left, and a password field — new-password ones included — came back within 1.5 s | failed — the form re-rendered itself with an error |
| the field was **disabled** while the request ran | nothing yet — a busy form is not a gone one |
| the field was emptied or changed, on any kind of form | nothing — a page empties the box after a failure as readily as after a success |
| the frame navigated, and the new document's **settled** report (load + 1.5 s) shows no password field | worked |
| the frame navigated, and the settled report shows **any** password field, on any origin | failed |
| the frame navigated, and the new document reported but never settled (10 s) | its last report decides, by the same rule |
| the frame navigated, and the new document **never reported at all** | failed — a network error page, a PDF, a download |
| nothing of the above within 12 s (page) / 15 s (watcher) | failed |
| judged a success, and a password field shows again on that site within 15 s | **withdrawn** — see below |

Every row was a review finding first, and the shape is the same each time: something that looked
like success also happens on failure. A form disables its inputs while it waits, and the old
`isVisible` test read that as "gone" — so every wrong password typed into such a form was a
success. A navigation was judged by the new document's *first* report, sent 300 ms in, before a
parser-blocking script or an app shell had drawn the error form. "Cleared" was success for a
change form, and a server rejecting the current password clears it too. A miss costs an offer —
the next sign-in offers again, with the password that worked. The opposite error costs a password.

The second round added three rows of the same kind. **"Any password field", not "a sign-in
field"**: a sign-up or reset form the server rejected and drew again is all new-password fields,
so it never looked like the form coming back — in the page's own check as well as after a
navigation, the first of which the reviews missed and was found while documenting the second.
**"On any origin"**: a failed sign-in sent back to its form on another host (`localhost` to
`127.0.0.1`) was a success. And **silence is not evidence**: a POST that fails on the network lands
on the error page, which never reports (see the measured facts above), and "no report, so no
sign-in form" offered a password no server had seen. A success that happens to land on a page
with a password field loses its offer; Save Login from Page is one click.

**A withdrawal reaches everything the offer started.** The offer goes from the status bar, an
answer given to its still-open picker or its username box afterwards is refused
(`_stillValid`), and a save or update already written from it within 20 s (`revertWindowMs`) is
put back as it was. Taking down only the status bar item was the first version: the picker the
user had already opened stayed live, and choosing Update wrote the rejected password — the
feature's one forbidden outcome, reached through its own safeguard. An offer the user answered
within the 15 s window, before the site redrew its form, was written and never revisited.

**A two-step sign-in carries its username across.** The username-only first step is reported on
its own (`kind: 'username'`) and remembered per origin for ten minutes, so a password-only second
page — usually a different document, where Firefox's own memory (`mockUsernameOnlyField`) is gone —
still saves the right account. Bitwarden's own code flags this case as lost. **Every first step
replaces the remembered username, and a sign-in that worked uses it up.** Remembering only typed
usernames and never forgetting kept alice through a switch to bob — filled by Fill Saved Login or
chosen in an account chooser, so not typed — and bob's new password went out as alice's. A first
step with no typed username now clears the page's memory and sends an empty `kind:'username'`
report, which the watcher reads as "forget" (`UsernameSteps` in `vaultData.ts`); an outcome of
`gone` in the page and a success in the watcher forget it too, which covers a chooser with no
username step. **And a first step of unknown account blocks the single-login update**: the empty
step is kept as `''` (`UsernameSteps.unknownAccount`), the submission carries `accountUnknown`,
and `decideSave` then answers `unknownAccount` rather than "update the single login saved for
the origin" — with only alice saved, bob's password chosen through a fill was otherwise offered
as alice's update. **Still open:** a chooser with *no* username step at all cannot be told from
alice signing in again on a password-only page, so there the single-login rule still applies;
the offer names the account.

**Save or update** (`decideSave` in `vaultData.ts`, under test): the never list says nothing; the
same username with the same password only bumps `lastUsed`; the same username with another
password is an update; a change form whose old password matches exactly one saved login updates
that one; a password-only submission updates the single login saved for the origin; anything
else saves anew.

**Assistant-driven sign-ins are not offered**, because every captured value has to be the user's
own input — `browser_fill` produces none. An earlier version of this sentence said "by
construction" while the `defaultValue` fallback quietly let them through, and a later one while
provenance was still per form; the per-value guard is what makes it true, not the untrusted click
(a form submission from `el.click()` fires a trusted `submit` event).

### Filling

**Matching is exact origin, then the same site — the hostname on any port or scheme, a leading
`www.` folded (`siteOf` in `vaultData.ts`) — nothing wider.** `www.example.com` and `example.com`
always have one owner, so folding it widens nothing; `www.com` is not folded (the regex needs a dot
after the rest). The
manager in Chat Settings groups by the same key (`loginSiteKey` in `chat.ts`, written twice), so the
accounts of `localhost:3000` and `localhost:5173` sit under one `localhost` heading, each row naming
its address, and the list under a field offers all of them (asked for, 2026-12-13). The
matching rule *is* the phishing protection: subdomain matching would need the Public Suffix List
to be safe (`a.github.io` and `b.github.io` are different parties), and approximating it is how
it goes wrong. An https login is never offered on an http page except on a local host. A login of
another site can still be used deliberately ("Use a login saved for another site…"), behind a
modal that names both addresses side by side.

**The fill is written into the frames of the page's origin and of the login's own, never a
third.** Frames with an opaque origin (sandboxed, `about:blank`, `data:`) have no origin to match
and are never filled. Cross-origin iframes are separate targets (OOPIFs) and are out of reach.

**The values travel as `Runtime.callFunctionOn` arguments, never in source text** — an evaluated
expression containing the password is a script DevTools lists among the page's sources.

**And the page checks where it is before it uses them.** A context id is renumbered after a
cross-site navigation — the new document's worlds start from 1 again — so an id listed a moment
before the call can already name the *next* site's world. The watcher re-checks each context
before calling, and the fill compares `self.origin` in its isolated world with the origins it was
given. **`self.origin`, not `location.origin`** — the URL's origin is the wrong one in both
directions (see the measured facts): it refused every fill in a `srcdoc` frame, whose URL origin
is `"null"`, and would hand a site's password to a sandboxed frame at the site's own address. The
isolated world's globals are its own, so the page can redefine neither.

**How a value is written:** focus, `keydown`, this world's native `value` setter, an `input` event
(`insertReplacementText`), `keyup`, `change`. The native setter from the isolated world is what
React needs: its tracker is an own property on the *page* world's wrapper, so the event that
follows counts as a change. Measured with React 19.2: the component state updated. The `value`
attribute is never set.

**Autofill on load is off by default**, and when on it fills only an exact-origin match, only when
exactly one login is saved, only empty fields, and only a masked password field.

**Fill acts on the tab the user is looking at, which is not always `activeBrowserTab`** — the
first bug report this feature had. The extension host sets that property from the globally active
editor pane and nothing else, so it is `undefined` whenever the last click went to a file, a diff
or the terminal, with the browser on screen in a split beside it, and also when Fill is picked
from the dropdown of a browser tab in a group that is not the active one. "Fill Saved Login" then
answered "no browser tab is active" about a page in plain sight. Two questions, two answers in
`LoginWatcher`:

- `userTab()` — what a command the user ran is about: the active tab, else the one last seen
  active while it is still open, else the only tab. Fill and Save Login from Page use it; the
  picker that follows names the site, so the choice is never a silent guess.
- `tabInFront()` — what is on screen: the active tab, or the last active one while some editor
  group's visible tab has no `input` — the browser-editor heuristic of
  [the update check](packaging.md#the-real-build-watches-for-releases-too). The suggestion item, the passkey
  prompt ("only the page in front of the user may ask") and the loss warning's placement use it,
  since each is about a page being looked at rather than merely the last one touched.

The MCP side met the same property earlier and answered it the same way (`_lastTab`, in
[The server is per window](browser-tools.md#the-server-is-per-window-the-tools-act-on-one-tab-chosen-per-call)).

### Installing into the page

Both page scripts are installed per CDP session, and **a session that goes takes its
registrations with it but not the scripts already running** — so each install has to find, and
retire, whatever an earlier one left.

**The form script's world is shared with every earlier install.** It lives in the isolated world
`aiBrowserLogins`, and Chrome hands a second session the same world (measured: the same context id
from both). The first version guarded against double installs with a global set once and frozen,
and a graceful `close()` stopped the old script while leaving that global behind — so after any
re-attach (a settings change restarting the watcher, a fourth browser tab evicting the oldest)
the new install saw the global, returned at once, and the document reported nothing until it
navigated. No suggestion, no capture; on a single-page app, for hours. Now every install has an
**owner** (a UUID per `WatchedTab`): it uninstalls whatever the shared registry
(`__aiBrowserLoginsRegistry`) lists, publishes its API under `__aiBrowserLogins_<owner>`, and
`uninstall(owner)` only acts for that owner, so a late goodbye from a retired session cannot
switch off its successor. The pre-owner global of an older build is uninstalled too.

**The passkey gate lives in the page's main world**, where a session-scoped name is impossible —
the page owns that world — so the gate is one object (`Symbol.for(...)`) that a new install takes
over with `handOver(notify, owner)`, and the same owner rule applies to `uninstall`.

**Both scripts are `String.raw` template literals returned by a function of the owner**, which
makes three rules load-bearing: no backtick anywhere inside, comments included (it closes the
literal, and the compiler reports a cascade elsewhere); no `${` other than the intended
interpolations; and regular expressions written as they would be in a `.js` file.

### Passkeys: a virtual authenticator that holds nothing

VS Code's browser has no usable platform authenticator, and VS Code itself has no biometric API —
the OS keychain behind SecretStorage does not prompt. So "biometric sign-in" here means
**passkeys**: a CDP virtual authenticator, whose credentials live in the vault, with **a VS Code
confirmation standing in for user verification**.

**An extension *can* reach Touch ID, though, and an earlier version of this paragraph said it
could not.** `osascript -l JavaScript` with `ObjC.import('LocalAuthentication')` reports
`canEvaluatePolicy` true and `biometryType` 1 (Touch ID) on a Mac that has it — the same
child-process route `clipboardImage.ts` already takes — and Windows Hello is reachable through
PowerShell's `UserConsentVerifier` (not run). Neither is built; see [Not built](#not-built). It
matters for honesty as much as for the feature: the authenticator is created with
`isUserVerified: true`, so every assertion tells the relying party that user verification
happened, when it was a click in a QuickPick.

The lock and the doorbell are separate, and only the lock is a security boundary:

- **The lock is the authenticator.** It holds no credential and has presence simulation off,
  except during a ceremony the user approved. Presence off is what stops a page from *creating* a
  credential silently — creating needs no stored key, only a presence check. Measured: a page
  calling the browser's own `create`/`get` around the wrapper gets `NotAllowedError`.
- **The doorbell is `passkeyGate.ts`**, a wrapper around `navigator.credentials` in the page's
  own world, since there is no CDP event for "a WebAuthn request started". It reports, waits for
  a verdict, and only then calls the browser's function. A page can bypass it — and then meets
  the empty authenticator.

A `get` with nothing saved for that RP goes to the browser's own authenticators without asking
(`WebAuthn.disable` for that one request); one with saved passkeys shows a picker of accounts
plus "Use a security key or another device". A `create` asks. Conditional mediation (passkey
autofill on load) passes straight through and simply never resolves. A page aborting closes the
picker. **Only the page in front of the user may ask, and a refusal silences that tab for 5 s** —
without it a page calling `get()` in a loop would put the picker back the instant it closes, and
the picker takes the keyboard. **A page that aborts its own request while the picker is up counts
as a refusal too**: the cool-down was started only by a refusal, so a loop of `create()` aborted
after 100 ms reopened the picker for ever. While the virtual environment is on, the tab's real authenticators are only
reachable through that "security key" choice; `aiBrowser.passkeys.enabled: false` gives them back.

**A `create` naming a passkey already saved is refused like any other refusal**, never with
`InvalidStateError` — and **only after the user has chosen Save in the picker**. Answered without
asking anyone, "already registered" let a site test which of its credential ids this browser
holds and recognise a signed-out user; the spec reveals it only after a user gesture. Changing the
error to `NotAllowedError` was not enough on its own: answered at once, it still told the page
apart from the picker it gets otherwise, by timing — `create({ excludeCredentials, signal })`
aborted after a moment answered `NotAllowedError` for a held id and `AbortError` for any other.
The user is told in the status bar; the page learns nothing it could not learn from a refusal.

**The ceremony's end is ours, not the page's.** It ends on the first `credentialAsserted` or
approved `credentialAdded` — one approval, one signature — on the page's `abort` or `done`, and
when the requesting document's context is destroyed. After the user decides, it has 60 s, not 5
minutes. Reproduced before the fix: a page that withheld `done`, or simply navigated while the
picker was open, kept the approved key loaded with presence on, and any page of that RP signed
silently until a five-minute timer ran out, while every legitimate request was refused. And a
ceremony that ends *while* `addCredential` is in flight gets the authenticator emptied again
after it lands.

**A created passkey is disarmed before it is saved.** `credentialAdded` ends the ceremony, removes
the credential from the authenticator, and only then awaits the vault write. In the other order
the new key sat loaded with presence on for as long as the write took — a lock, a 3 s catch-up —
and a reproduction got a second signature out of it in that time, with no second approval.

**A session that goes uninstalls what it put in the page** (`WatchedTab.close`): a setting
switched off, the tab dropped from the watched set, the extension restarting. The registrations
die with the session; the running scripts do not, and a gate whose session was gone parked every
passkey request for ever. The gate's `uninstall` gives back the browser's own `get`/`create` and
hands a waiting request to them; the form script's disconnects its observer and listeners. As a
backstop for a session lost without a goodbye (a crashed extension host), every wait in the gate
also ends at the page's own WebAuthn timeout, floored at Chromium's 10 s, or 5 minutes.

**The authenticator is created before the gate is installed.** The other order, with
`WebAuthn.enable` failing, left a gate that refused every request on a tab whose own
authenticators would have worked. And a half-success is undone: when `WebAuthn.enable` succeeds
and `addVirtualAuthenticator` throws, `WebAuthn.disable` follows, or the virtual environment stays
on with no authenticator in it and hides the tab's real ones just the same.

**A cross-site frame's ceremony fails while passkeys are on, and nothing here fixes it.** The
virtual authenticator belongs to the page target and answers requests from out-of-process frames
too (measured: 39 ms, with a credential in it); the gate is installed through the page session's
`addScriptToEvaluateOnNewDocument`, which does not reach those frames. So an embedded payment
confirmation or identity-provider widget calls the browser directly, meets the empty
authenticator with presence off, and fails after its own timeout — no picker, no "security key"
choice. The setting's description says so, and turning passkeys off hands such frames back to the
browser. Fixing it means attaching to each OOPIF (`Target.setAutoAttach`) and running the gate
there, with the ceremony routed by session — see [Not built](#not-built).

### Storage, export, import

**SecretStorage is the encryption.** On desktop it is Electron's `safeStorage`, keyed by the OS
(Keychain, DPAPI, Secret Service), so a copied profile is ciphertext. Nothing adds a second layer:
a key the extension held would have to be stored somewhere weaker. One key holds the whole vault
as JSON, because SecretStorage cannot list keys on the 1.85 floor.

**On Linux without a keyring there is no persistence at all.** VS Code 1.140 logs "Encryption is
not available, falling back to in-memory storage" and keeps secrets in memory, **per window**,
until the user opts into its weaker encryption. Nothing in the API says so, so the extension
cannot tell: the vault lasts as long as the window, and the next window — or the next start —
finds the count saying something was saved and nothing there, which reads exactly like a vault
VS Code could not decrypt. The loss warning names both causes on Linux, and the `logins.enabled`
description says it up front.

**A lock does not make a read fresh, and a revision does.** Writes are read-modify-write under
`withLock`, but each window reads SecretStorage through its own renderer's cache, and a write
reaches the others only after a 100 ms flush and an IPC hop. The lock was released when `store`
resolved, so the next window could read a stale vault inside the lock and write it back without
the first window's entry. Every write now stamps a `revision` — its time, then a UUID — recorded
in a file beside the lock, and the next writer waits until its own read is at least that new: the
same revision, or one stamped no earlier. A harness with a 300 ms lag between two windows lost the
first entry on the old code and keeps both now.

**When freshness cannot be had, the write is refused.** The first version waited 3 s and then
went ahead with the read it had — the stale vault the wait existed to avoid, written back over
the other window's entry. Now the update throws "another window has just changed the saved
logins… try again", and the stored vault is untouched (measured: a reader lagging 5 s is refused
after 3 s and the other window's login survives). The one exception is a recorded write more
than 30 s old that has still not arrived: its window stored it and went away before the change
was flushed to anyone, and waiting for it would lock the vault for good.

**Once `store` resolves, the update has succeeded.** The revision file and the count are
bookkeeping written after it, and a failure there — a rename an antivirus holds on Windows — used
to throw out of an update that had worked: "Saved logins were not changed" about a change that
was saved, and, after a passkey was created, advice to delete at the site a key that was in fact
stored. They are best-effort now; the worst a lost revision file costs is the next writer's wait.

**A read that a change notice overtook is returned, not cached.** `onDidChange` clears the cache,
and a `read()` already waiting on `get` could then cache the answer computed before the change —
holding a deleted login in the picker until the next change. A generation counter, bumped by the
notice, decides whether the answer may be kept.

**The lock and the revision file live in the extension's global storage**, per user — not in
`os.tmpdir()` like the MCP config locks, where on a shared Linux machine another user could hold
the lock and stop every save.

**VS Code deletes a secret it cannot decrypt** (a reset keychain, a changed keyring) and then
answers `undefined`. A non-secret count in `globalState` tells that apart from "never saved"; an
absent vault with a non-zero count is given a second look a second later (another window's first
write may not have arrived), and is then reported once. **The vault fires `onDidLose` and says
nothing itself** — it used to show the warning from inside `read()`, which runs when the active
browser tab changes, so the toast landed on a visible page and paused it (#10). `logins.ts`
decides: the status bar while a browser page is in front, the warning once it is not. The count
is per profile while the vault is not, so in a second profile the check is merely weaker.

**An unreadable vault is an error, never an empty one** (#101's rule, higher stakes). A newer
format is unreadable too, and so is a vault whose `logins`, `passkeys` or `neverSave` is present
but not an array — reading that as an empty list meant the next write replaced it with one. A
single malformed entry is set aside and **written back untouched**, so a write never drops it,
and **counts as content for export**: a vault holding only entries this build cannot read used to
answer "nothing to export", which is precisely the vault that needs carrying to a build that can.

**The export is scrypt (N = 2^17, r = 8) + AES-256-GCM**, with every parameter in the
authenticated data, so an edited cost or salt fails as a wrong passphrase rather than decrypting
under parameters nobody chose. An imported file's cost is bounded (≤ 256 MiB) *before* any work,
since it is read before anything is authenticated. Passphrases are NFC-normalised. Written `0600`
and atomically — `0600` **even over an existing file**: `writeFileAtomic` keeps an existing file's
mode for configs, and an export written over an old `0644` file in the save dialog kept it, every
password readable by every local user (`keepExistingMode: false`). The export carries the
entries this build could not read, so they reach a build that can. **Nothing from the file is ever
echoed into a message**: a crafted `version` of `1 [Update](command:…)` reached an error
notification, whose body runs command links (#124).

**CSV** reads Chrome, Firefox (with timestamps), Safari, Bitwarden (logins only) and 1Password;
columns are matched by name, alias order before position. **Bitwarden joins a login's URIs with
commas** in one cell; read whole, `https://a.com,https://b.com` became the origin
`https://a.com,https` — valid to every check, matching no page. The cell is split on commas and
line breaks, and the first web address wins, so an app URI listed first is skipped. Export writes
Chrome's layout, unescaped — a formula guard would change the password — behind a modal that
says the file is readable, that passkeys are not in it, **and that a cell starting with `=`,
`+`, `-` or `@` can run as a formula in a spreadsheet** (usernames and titles come from pages; the code comment
promised that sentence long before the modal had it). It refuses when there are no logins, and
refuses a target that is not a local file, whose mode `0600` cannot be set — a remote window's
save dialog would otherwise leave every password readable on that host.

A conflict on import (same origin and username, **compared without case** as everywhere else,
other password) asks once which side wins, counted on the same de-duplicated rows the merge
applies. **Duplicate rows keep the newest** (`updated`), not the first, and are counted in the
summary: Chrome stores a login per URL path, so an old and a new row for one account are an
ordinary export, and the first-wins version installed the stale password while the counters no
longer summed to the file. **But only where the file says when.** Chrome, Safari, Bitwarden and
1Password CSVs carry no dates, and each row was stamped with the import's time, so comparing equal
stamps kept the first row while the summary said "(the newest used)". Undated rows are passed to
the merge as `undated`; a pair that cannot be ordered (either undated, or equal dates) keeps the
**first** row — Chrome sorts its export by site, so position says nothing about age, and "first"
is a rule the user can check — and when the passwords differ the account is reported in
`MergeReport.undecided`, counted in the summary, and named (up to five) in a modal asking the
user to check those passwords. Logins are indexed by origin and username in a `Map`; the linear
searches they replaced took 18 s for 60 000 rows, inside the lock, blocking every extension in the
host (now under 50 ms, conflict count included). Passkeys merge by RP and credential id, keeping the higher counter — going
backwards reads to a relying party as a cloned authenticator.

**Saving never replaces a saved password without asking.** A login is one origin and one
username, so "Save as a separate login…" with the prefilled name, or "Save Login from Page" on a
saved account, could only mean "replace" — and did it silently, the first one right after the
user had declined to update. A replacement is now a modal question; the same password is "already
saved". **The question is asked again under the lock**: two windows can both see no entry, and the
second write then replaced the first window's password without a word — so `_saveNew` re-checks
inside the update and, finding a conflict that was not there when it asked, comes back out to ask
(three rounds at most). A rename in Manage checks the same rule, since renaming onto a saved
username made two logins with one key. An edit to a login another window deleted meanwhile says
so rather than doing nothing. An offer answered after a newer one replaced it, or after it
expired, still acts on the answer given — expiry is not evidence the password is wrong; a
withdrawal is, and refuses it. Turning `offerToSave` off takes a pending offer down.

**The five settings are `application`-scoped.** A workspace's `.vscode/settings.json` could
otherwise switch `autofillOnPageLoad` on — and a cloned repository's dev server on
`localhost:3000` would receive a login saved for that origin by another project, without a click.

### Keeping password values from the assistants

React mirrors a controlled input's value into its `value` attribute — after our fill as well as
after typing (measured, React 19.2) — so a filled password sits in the markup, and markup reaches
models by three routes. Each is closed separately ([src/logins/secretGuards.ts](../../src/logins/secretGuards.ts),
leaf, under test):

- **`browser_html`** takes the element's `outerHTML` and redacts it **in the extension**, with
  `redactSecretValues`. It used to redact a `cloneNode(true)` in the page, which ran code: a deep
  clone upgrades custom elements, so their constructors ran in the page's world on a read-only
  tool (measured: the count went from 1 to 2).
- **`browser_ask_user_to_pick_element`, `browser_picked_element` and the Copy/Add Element reports** take
  their markup from CDP (`DOM.getOuterHTML`), and the same function strips it there.
- **`redactSecretValues` reads the markup as HTML**, not as text with tags in it. Looking for
  `<input` anywhere, the first version let a script containing `const x = '<input data-x="';`
  open a quote that swallowed the next real input — whose password then went out unredacted.
  Comments, CDATA and raw-text elements (`script`, `style`, `xmp`, `iframe`, `noembed`,
  `noframes`, `noscript`, `plaintext`) are copied through unscanned, and a tag is read with its
  quotes honoured rather than cut at the first `>`. **The end of a raw-text element is found by a
  case-insensitive search for ASCII `</name`** (`rawTextClose`), not `html.toLowerCase().indexOf`:
  lowering the document once per element was quadratic (20 000 `<style>` tags held the host
  4.8 s, now 9 ms), and lowering is not length-preserving (`İ` becomes two code units), so the
  index it found landed past the end tag and copied the next input's value through. **And a quote
  opens a value only where the tokenizer would read one** (`tagEnd`, the attribute states cut
  down): `<div a'="x">` is a legal attribute name, and `<div ='>` is the attribute `='` — an `=`
  before any name character starts a name — and reading either quote as a value swallowed the
  following password input.
- **Every tool that takes a selector refuses one that compares `value`** (`comparesFieldValue`):
  `input[type=password][value^="a"]` matching or not is a one-character oracle, and an exact
  `[value="…"]` a dictionary attack. The selector is **tokenised first**: comments removed — CSS
  drops a comment between tokens, so `[value/**/^="a"]` is the same selector, and it walked past
  the first version — but only outside strings, or `[title="/*"][value^=a][title="*/"]` would
  hide the comparison inside a "comment"; escapes undone (`[val\75 e^=a]`); case folded.
  `[value]` alone, which reveals nothing, still works, and so does a comparison on an element that
  never holds a typed secret — `option[value="us"]`, `input[type=radio][value=pro]`,
  `button[value=delete]`, which is how models pick choices, and which the first version refused.
  What decides is the compound the comparison sits in: a custom element (`sl-input`) and an
  `input` of no stated or of a text-like type are refused, so `form:has(input[value^="a"])` is
  still caught. **Only the compound's own top level pins it**: whatever sits inside `:not(…)`,
  `:is(…)`, `:where(…)` or `:has(…)` is dropped before the tag and `[type=…]` are read, since
  `input:not([type=radio])[value^="a"]` is the opposite of pinning a radio and matched a password
  field (breaks-silently #309). **And an escaped character is part of a name, never syntax**:
  `normalizeSelector` decodes escapes, and a decoded `\)` closed the `:not(` early, so
  `input:not(.a\)[type=radio])[value^="h"]` read as a radio again. Escaped punctuation decodes to
  an inert `_`; escaped letters still decode, so `[val\75 e^=a]` is still caught (#321).
- **`browser_fill` never reads back a secret field's value**, by the same rule rather than by
  `type === 'password'` alone: a toggled field that rejected the new value had its contents echoed
  in the refusal. The page returns the field's attributes and the extension decides.

A field is secret by type, by `autocomplete` token, **or by name** (`password`, `pwd`, `passcode`,
`pin`, …) — a "show password" button turns the field into `type=text`, and it still holds the
password. **The name is matched as a word**, camelCase split first: unanchored, `pass` caught
`passenger_count`, `passport_number`, `compass_heading` and `bypass_cache`, and `browser_html`
reported those filled fields as empty. The rule now exists once, in `secretGuards.ts`, since no
page script applies it any more.

**What this cannot cover, stated plainly:** an assistant that clicks a page's own "show password"
button and takes a `browser_screenshot` sees the password on screen. Sharing a tab with an
assistant is sharing what that tab can show.

### Saved logins for agents: they see an account and ask for a sign-in, never a password

Asked for, then narrowed by the user while it was built: first "give agents the password of
flagged logins", then "do not give the password at all — a method that fills the form", then —
after agents stopped short of a sign-in that would have worked — "one call that signs in, every
step". So:

- **`browser_sign_in` is the way in, and one call does the whole sign-in** (asked for, from two
  agents' own accounts of why they did not use the fill tool: an empty `browser_list_credentials`
  said "ask the user to sign in", the server instructions said the same, and "fill" did not read
  as "log in"). `_agentSignIn` in `logins.ts` loops over the page's steps, at most 14:
  - **Each step is read in the page**: `WatchedTab.signInStage` asks the form script's `stage()`
    (its own `target()`: a username-only first step, a form with a current password, a sign-up or
    change form) and the suggestion script's `signIn.stage()` (a one-time-code field or six boxes,
    a visible captcha frame — not an invisible reCAPTCHA —, an OAuth consent screen, "Stay signed
    in?", an account tile naming a username already used, an error on screen). `signInKind` ranks
    them: captcha, code, the form, consent, stay signed in, account, none.
  - **A step must hold still before it is acted on** (`signInSettleMs`, 700 ms; "nothing" 2 s,
    `signInSettleNoneMs`, since a spinner looks the same as a signed-in page), and the next one must
    differ (`signInSignature`: site, address without its fragment, kind, and an error that has
    *appeared* — one that goes away is no new step).
  - **Username and password steps fill and submit** (`WatchedTab.fill(…, submit)`): the form
    script presses the form's explicit submit button, else a button inside the form root with the
    click capture's sign-in words (never a navigating link, never "Forgot…"), else
    `requestSubmit()`; failing all three the host sends a real Enter (`pressEnter`,
    `Input.dispatchKeyEvent`, each event bounded at 3 s) to the field the fill left focused. **On a
    sign-in with no `<form>`, no button that belongs to a form is taken** (a header's search form
    came first in the document and was submitted, then read as signed in — breaks-silently #619);
    every candidate, an explicit submit button included, is read for words that lead away, and one
    after the field wins; **without a form, nothing before the field is pressed** (the header's
    "Sign in" that opened the modal) — the host's Enter instead. `submitAfterFill` and `stage` are
    additions to the MPL file, said so in their comments.
  - **The login is taken per site** (`_signInLogin`): the one in use while the site matches (a
    password page after its username page), else one saved for *this* origin — so a redirect to
    Microsoft or Google signs in with the identity provider's own saved login, preferring the
    username used on the earlier step. `id` and `account` choose the login the sign-in *starts*
    with (`matchAccount`, a leaf under test: exact username, exact login name, a username prefix or
    local part, a substring — the last two only from two characters); several on the best tier, or
    none named and several saved, return `choose_account` with the fillable matches the agent may
    see without prompting. The agent chooses an id and retries in the same tab. **An `id` or `account`
    that matches nothing is `no_account_match`**, never "any login": a stale id fell through to the
    only allowed login and signed in as somebody else.
    `ask` asks once per login per call ("Let … sign in as … on …? … the form is submitted").
  - **The account picker** clicks the tile naming, as a whole word, a username already filled in
    this call or the agent's `account` when it is a full email (text nodes joined with spaces:
    `textContent` runs a name and the email in the next element together). It acts only after an
    earlier step of the same call or on a known identity provider (`isIdentityProvider`), and never
    once a password was sent anywhere in the call: a dashboard's "Admin" link, a header button with
    the user's email, or — back on the app after an identity provider — "Sign out user@…" read as a
    picker and was clicked (#620). A navigating link, and anything worded sign out / switch /
    remove / another account, is never a tile. Labels are matched one source at a time (text,
    value, `aria-label`, title): joined, a button labelled "No" twice read "No No" and missed. "Stay signed in?" is answered by
    `staySignedIn` (default no). Both by words in the page (`yesWords`, `noWords`), clicked from
    the isolated world.
  - **It stops for the user**, with `stage`, `reason` and `next` (`signInNext`, a leaf under test —
    the exact next call, since a model improvises otherwise): a code (`needs_code`, or the `code`
    the user gave is filled and submitted once; a second code step is `wrong_code`), a captcha or a
    consent screen (`needs_user`; consent is never accepted for the user), a sign-up or change form,
    `no_login` / `not_allowed` / `user_declined` / `no_account_match`, `no_form` (its `next` says to
    carry on when the page already shows the user signed in), `timeout` (a step that did not appear
    in `timeoutMs`, default 30 s per step — a second call resumes at the step the page is on).
    **Every other text says "do what `next` says"** — the instructions, `guide-login`, the `log-in`
    prompt, the protected-field refusal — so they cannot disagree with it (they did: the guide sent
    a user who had just declined back to sign in).
  - **A code field is a code field by its token or its words**: `one-time-code`, or OTP / 2FA /
    verification-code words; a bare "code" or "pin" only on a short numeric field, never beside
    promo, postal or phone words (#621). A cancelled call fills nothing after a question it was
    waiting on is answered.
  - **"No step on the page" is signed in only after something that signs in** — a password, a
    code, an account tile, "stay signed in?". After a username alone it waits on (a password page
    still loading), and a timeout there is `needs_user` ("check your email", a step it does not
    know); it used to answer `signedIn: true`.
  - **Another question standing open is not the user's answer**: the call throws "wait for that
    answer, then call browser_sign_in again", as the modal path does — it answered `user_declined`,
    and the agent stopped for good.
  - **`rejected` is never retried**: the same step coming back on the same site after it was
    submitted (`acted`), or a timeout with an error on screen or the password emptied, ends the call
    — another attempt with the same password can lock the account, and `next` says so.
  - **No TOTP is filled from the vault**: the vault holds no TOTP secret ([Not built](#not-built));
    the code comes from the user.
  - The answer is `{ signedIn, stage, reason?, username?, url, steps, next }`. **`username` only
    where the agent may see the account now** (`list` allowed outright — which spends a use — or
    for the hour) **or named it itself** (`account`): asked for as "so the agent can check it signed
    in as user, not admin", and kept inside the list permission rather than given always (a review found the fill answering
    with the username under a `list` of `ask`). **"Named it" means an exact username or login name**: a fragment ("a", "@")
    that matched by substring once returned the username to an agent with `list` off. **A fragment matches only logins the
    agent may see**; a hidden one needs its whole username or name, or the instant `no_account_match` would let an agent
    guess a hidden username a letter at a time.
  - **Known and left:** a call cancelled while its approval modal is open leaves the question up; an "Allow for 1 Hour"
    answered after that still sets the hour (the fill itself does not happen).
  - **The in-page list is taken down around every fill** (`quiet()` on the suggestion script,
    before and after): the fill's own focus moves opened it over the sign-in button, and
    `browser_click` then refused a covered button.
  - The tool is `longRunning` (an SSE heartbeat while it waits) and honours cancellation. The page
    scripts were run in headless Chrome against twelve pages (a username step, a password form, a
    formless one, stay signed in, a picker, a code field, six boxes, consent, a captcha, an invisible
    reCAPTCHA, a dashboard, an error); **the host loop has not run inside VS Code yet**, nor against
    a real identity provider.
- **`browser_list_credentials` is optional** and lists the accounts an agent may see (id, site,
  username, title, `match`, and `fill`: `allow` / `ask` / `off`), for the site of the page in its
  tab, a `site`, or `allSites`. Logins the agent may sign in with but not see are counted as
  `hidden` (never named), and the `note` then says to call `browser_sign_in` now. **Empty with
  nothing hidden, the note says the truth**: `browser_sign_in` would answer `no_login` or
  `not_allowed` here (it once promised that "the user may pick a saved login", which the picker,
  offering only allowed logins, never does), except on an identity provider the page sends the
  user to. **No tool returns a password**; the rule under
  [Keeping password values from the assistants](#keeping-password-values-from-the-assistants) still
  holds, and the redaction there keeps the filled value out of `browser_html` and the rest.
- **The agent is told the way in before it needs it.** The server instructions' **Signing in**
  sentence (read before any tool description) says: call `browser_sign_in` once, never fill the
  steps yourself, do not stop on an empty list, follow `next`, with an example — and only the
  fallback half while the `logins` group is switched off in Chat Settings → MCP
  (`instructions(…, savedLogins)`, from `toolOff`). `browser_fill`, `browser_type`, `browser_forms`,
  `browser_fill_form` and `browser_wait_for_login`, the protected-field refusal
  (`refuseProtectedField`), `browser_forms`' `nextSteps`, `guide-login` / `guide-forms` and the
  `log-in` (with an `account` argument) and `fill-form` prompts all name it. **`browser_press`
  takes keys that type nothing in a protected field** (`keyTypesNothing`: Enter and NumpadEnter,
  Tab, Escape, the arrows, Home, End, PageUp, PageDown, with Shift at most): refusing Enter in a filled password field left an agent no way to send
  the form. **With the `logins` group switched off, only the instructions change**: the other
  texts above still name `browser_sign_in`, and a call is refused with `featureOffMessage` ("do
  without it"). Accepted: those strings are static, and the refusal says what to do. **The names say what they do for a model**: they were `browser_saved_logins` /
  `browser_fill_saved_login`, then `browser_fill_credentials`, before release; "fill" did not read
  as the answer to "log in".
- **Two permissions per login, each on its own** (asked for: "the same limits for the list as for
  the password"): `list` (see the account) and `fill`. Each is `off`, `ask` (our own modal every
  time — no CLI rule, hook or Auto answers it) or `allow`, may end at a time (`until`) and, for
  `allow`, after a number of uses (`uses`), after which it is `ask` again. A grant names all
  agents or some (`ClientKind`s). Sign-in without list is meaningful: with no `id` or `account` the
  one login the agent may use on the page is taken, and the agent never learns the username.
  Several and none named: the user picks in a QuickPick, which is the consent.
- **Rules in the leaf `loginsManager.ts`** (`readLoginAgentAccess`, `agentPermissionFor`,
  `spendAgentPermission`, `liveAgentAccess`, `grantFromRequest`, under test), the port
  `AgentLoginsPort` registered with `setAgentLogins`; the work in `logins.ts` (`_agentList`,
  `_agentSignIn`). The view sends a duration, never an `until`: the host sets it by its own clock.
  The view sends `keep` for a permission left as it was, so its time and spent uses survive an edit
  of the agents.
- **Stored in `globalState` `hoverdeck.logins.agentAccess`** by login id, not in the vault: it is
  not a secret, and an older build rewriting the vault must not strip it (#424's rule). Permissions
  past their time are pruned on read (written back only when something changed); edits are chained.
  **A grant goes when its login is deleted** (`_forgetAccess`, after the vault write), never by
  comparing the store with the vault on read: the store is shared by every window and the vault
  is read per window, and one that reads empty (a lost vault, Linux without a keyring, where
  secrets live per window) wiped every window's grants.
- **The modal offers "Allow for 1 Hour"** beside Sign In / Show Once: an in-memory allowance per
  login, agent and permission (`_agentAllowed`), never stored, cleared when the grant is edited.
  One question at a time (`_agentQuestion`); a decline goes to the status bar and tells the model
  not to ask again.
- **Only into the login's own site** (`matchLogins`: the origin, or the same site on another port or scheme, `www.` folded),
  never across origins — the user's own "another site" path asks with both addresses, an agent
  has none. Only in VS Code's own browser tabs (the watcher does not reach Chrome). The page is
  checked again after the question; the form is submitted by the extension, step by step.
- **The agent is `caller.kind`, which is what the client says it is** (`clientInfo.name`). Any
  holder of the window's token can call itself Claude Code; a per-agent grant separates the
  user's agents from each other, it does not authenticate them. The modal is the real gate.
- **Chat Settings → Logins & passkeys** is drawn from the keep-awake popup's pieces (asked for: the
  row's five bordered buttons took too much room): a hero with the count and Save from page / Import
  / Export as pills, the logins first (a site monogram tile, its colour hashed from the host), the
  page switches last. **The site leads a row, not the account** (asked for): the host is the bold
  line and the username, title and date the small one under it, and the list is sorted by site
  (`loginSiteKey`: hostname without scheme, port or `www.`), then username; passkeys the same, by `rpId`.
  The search still matches the site, the username and the title. **Several accounts on one site
  are grouped under it** (asked for; `siteGroup` in `createLoginsSettings`, keyed by
  `loginSiteKey`): a heading row — the site's tile, the host, "3 accounts · 1 shared with agents",
  Open and a fold chevron (a click on the row folds too) — then one row per account, led by the
  username, with a small circle of its first letter in the site's colour (`loginAccountMark`),
  sitting on a guide line from the tile. When the accounts' addresses differ (`http://`, another
  port, `www.`) every account names its own in its small line, and the heading names the site. A folded site lists its usernames
  in the heading's line; the fold is kept for this opening of the tab only (`foldedSites`), and a
  search or an open agent-access editor unfolds it. A site with one account stays a plain row. The
  guide line is drawn as segments per row (`::before` / `::after`), not one line over the group, so
  it never shows through a mark's tint. Checked in headless Chrome with `chat.css`. A row shows only "…" and, when shared, a blue agent chip ("See? · Fill", dashed
  while nothing is allowed outright); copy, open and the robot appear on hover or focus (always where
  there is no hover) and are in "…" too. The chip or the robot opens the editor under the row: agents
  as toggle chips, a card per permission with an Off / Ask / Allowed segment, then "For" and "Times"
  chips. **The open editor is kept across redraws** (`accessEditor` in `createLoginsSettings`): an
  agent's fill or list changes the view (`lastUsed`, spent uses), and a fresh editor dropped the
  choices not yet saved and pulled the focus to its first button (#365); the focus inside it is
  put back after the list is rebuilt, and **any other focused control in the list keeps the focus**
  through a rebuild (found again by its row's `data-login` / `data-site` and its `data-act`): the
  host's answer to a Save, or an agent's use of a login, redrew the list and dropped the focus to
  the body. A search that hides the edited login keeps its editor (only a deleted login drops it),
  and an editor takes the focus only when the user opened it (`focusEditor`), not when a redraw
  rebuilds it — typing in the search moved the focus into it. Folding a site whose login is being
  edited closes the editor and folds (its unsaved choices go with it); the fold button is hidden
  while a search runs, and closing an editor leaves its site unfolded. **"Keep" sends
  `keepUses`, never a count**: the editor stays open across redraws, so the count it opened with
  can be stale — an agent signing in meanwhile spent a use, and Save gave it back. The host
  takes the uses it holds at the moment of the edit. **Its buttons carry `icon-only` and are styled as `button.logins-*`**: without the class the
  panel's `.feature-settings-content button:not(.round):not(.icon-only)` gives every button 12 px of
  padding, and a `.feature-settings-content button.x` base rule outranks `.x.selected`, so a chosen
  chip did not look chosen. `[hidden]` needs its own `display: none` there (the search field and
  Remove access showed when hidden). Chat Settings →
  MCP has a `logins` feature group that switches both tools off. In the approval menu both are
  AI Browser's (`browserServerTools`).
- Verified: typecheck, the build, `npm test`, `check-manifest`. **Not run inside VS Code yet** —
  neither the tools against a real sign-in page nor the editor.

### Not built

- **Filling a saved login in Google Chrome or in a cross-origin frame** for an agent: the watcher
  reaches VS Code's own tabs only, and OOPIF forms are not seen (below).
- **Shadow-DOM and OOPIF login forms are not seen.** Firefox's form lists do not descend into
  shadow roots, and a cross-origin iframe is another CDP target.
- **Passkeys in cross-site frames.** Attaching to each out-of-process frame
  (`Target.setAutoAttach` on the page session), installing the gate there and routing its
  ceremony by session would serve them; until then they fail while passkeys are on — see
  [Passkeys](#passkeys-a-virtual-authenticator-that-holds-nothing).
- **Touch ID and Windows Hello as the confirmation.** Reachable — `osascript -l JavaScript` with
  `LocalAuthentication` on macOS, PowerShell's `UserConsentVerifier` on Windows — and not built:
  the QuickPick is the confirmation everywhere, and `isUserVerified: true` overstates it. Built,
  it would make that flag honest on the two platforms that have a sensor and leave Linux on the
  picker. Waiting on the user's decision.
- **No password generator**, and no TOTP.
