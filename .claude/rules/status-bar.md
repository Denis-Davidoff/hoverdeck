---
paths:
  - "src/setup/statusBar.ts"
  - "src/core/webUrl.ts"
  - "src/extension.ts"
---

# HoverDeck reference: The status bar (AI Browser) and address normalisation

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The status bar: one permanent button, one that hides itself

[src/setup/statusBar.ts](../../src/setup/statusBar.ts) puts two items on the left, and they have different jobs.

**`$(globe) AI Browser` is permanent and opens a QuickPick.** It is not decoration: the dropdown
on the browser tab is gated on `activeEditor == 'workbench.editor.browser'`, so before this the
MCP commands had no home outside the command palette — the limitation recorded under
[The dropdown on the browser tab](browser-toolbar.md#the-dropdown-on-the-browser-tab). The menu holds, in order:
*Open* (Open URL in VS Code Tab, Open Google Chrome for your agent — moved up under it on request — and Open File in VS Code Tab; renamed so the two read apart from Chrome), *AI Browser Chat* (New chat / Chat in a new tab / Chat in a new window — the
three places the chat's own New Chat offers, through `aiBrowser.chat.newChat` with a location
argument; "here" reveals the side bar chat first, since a new tab in a hidden view reads as
nothing happening; left out below VS Code 1.106), *Page* (Translate page…, only while any browser tab is open — not
gated on focus: the row names the tab the command will take, and the command asks only when none
can be told apart), *Setup* (the enable entry
while it is relevant), *External agents — our MCP tools for their extensions and terminal CLIs* (Connect your
agent, Check Connection: the two groups were asked for, so the
chat's own entries and the ones for outside agents read apart), *Logins and passkeys*, *Shared tabs*, then Settings. The
dropdown carries the same Translate entry as `2_translate`; the two are one list to a user, so a
change to one is a change to both.

It deliberately **does not mirror the tab's dropdown.** The element and screenshot commands are
already one click away whenever a tab is focused, and a second copy here would be a longer menu
saying the same thing.

**`$(alert) Enable Browser API` appears only while it has something to do.** Three of the four
grant states hide it:

| State | Item |
|---|---|
| `granted` | hidden — a permanent badge for a solved problem is noise |
| `grantMissing` | `$(alert) Enable Browser API`, warning background |
| `awaitingRestart` | `$(debug-restart) Restart to finish`, warning background |
| `unsupported` | hidden |

**A scheme-less address gets one, and it is not always `https`.**
`normalizeAddress` in [src/core/webUrl.ts](../../src/core/webUrl.ts) (leaf module, under test) supplies
`https://` for an ordinary host and **`http://` for localhost-like ones**. Always-https was the
request and it is the wrong default for this extension specifically: a dev server on
`localhost:3000` does not speak https, the external URI opener only ever fires for those hosts,
and `https://localhost:3000` is a valid-looking string that cannot connect — the opposite of
what "always a valid url" is asking for. `preview-src/index.ts` already chose the same way for
the panel's address bar — but only that choice; the panel still prefixes an unknown
`scheme://`, so the two are no longer interchangeable. One line in `addDefaultScheme` makes the
scheme strict if that is ever wanted.

Several things about it are load-bearing:

- **Deciding "has a scheme already" with a pattern gets `localhost:3000` wrong.** It matches
  `^[a-z][a-z0-9+.-]*:` exactly as a real scheme does, so a syntactic check reads `localhost` as
  the scheme, leaves the input untouched, and hands the browser something it cannot open — the
  one case the whole module exists for. `hasKnownScheme` compares against a *list*, mirroring
  `ALL_KNOWN_SCHEMES` in `preview-src/browserSearch.ts`.
- **The host set holds the bracketed IPv6 spellings**, because `URL.hostname` returns an IPv6
  authority with its brackets — `::1` would never match. **It is exported and `extension.ts`
  imports it** rather than keeping its own: `enabledHosts` (which URIs the external opener claims)
  and this (which addresses get `http`) are one predicate — "is this a local dev server" — and two
  copies let the opener claim a host whose typed form then gets `https` and cannot connect. The
  leaf-module rule constrains what `webUrl.ts` may *import*, not who may import it. The third
  copy, `localhostHosts` in `preview-src/index.ts`, is the only unavoidable one: the webview is a
  separate bundle with its own tsconfig and runtime. An earlier version of this note claimed no
  shared import was possible at all, which was false and would have entrenched the duplication.
- **The result is parsed before it is returned** — and parsing alone is not enough, which took a
  second pass to get right. `new URL()` *invents* a host rather than failing, so
  `/Users/m5/x.html` came back as `https:///Users/m5/x.html` (host `users`), `./rel.html` as
  `https://./rel.html` (host `.`) and `C:\dev\index.html` as `https://c/dev/index.html` (host
  `c`) — every one a valid URL pointing somewhere nobody asked for. So the scheme-less branch also
  refuses input that cannot be an authority at all (`looksLikeAuthority`) and requires a non-empty
  `hostname`, since `https://?q=1` is a URL with no host. `normalizeAddress` returns `undefined`,
  which is what the prompt's `validateInput` refuses on.
- **`//example.com` is not one of those, and grouping it with them cost a working address.** The
  second pass refused it alongside the paths above on the stated grounds that it "parses into a
  host nobody named" — but `https:////example.com` collapses its slashes and resolves to
  `https://example.com/`, which is exactly the page meant. A protocol-relative address is a real
  one missing only its scheme, and it is what a copy out of HTML or Markdown looks like, so the
  leading `//` is stripped and the rest goes through the normal rules. The lesson generalises: a
  refusal needs its *own* evidence, not membership of a list that mostly deserves it.
- **Input that already declares a scheme is handed on untouched, known to us or not**
  (`declaresScheme`). `ws://localhost:8080` is not in `knownSchemes`, and prefixing produced
  `https://ws://localhost:8080` — which parses, hostname `ws`, so nothing downstream refused it
  and the browser silently opened nonsense. The `://` is what separates this from the
  `localhost:3000` trap: that has no authority separator and must still be prefixed. Mangling an
  address is strictly worse than relaying one the browser will reject.
- **An opaque scheme is relayed too, and telling one from `host:port` is the whole trick.**
  `tel:+361234567` and `localhost:3000` have the identical shape `word:rest`; only the *rest*
  separates them, and a port is digits followed by nothing or a path. Reading these as a host
  mangled `magnet:?xt=…` into `https://magnet:?xt=…` and refused `tel:`, `sms:`, `webcal:` and
  `bitcoin:` outright — while the README promised pass-through for any scheme. The Windows-drive
  test runs *first*, or `C:\dev` reads as the opaque scheme `c:` and is relayed to a browser that
  cannot open it instead of being refused.
- **A `Uri` argument must survive.** `aiBrowser.show` is typed `url?: string`, but
  `executeCommand` is untyped at runtime and `AIBrowserManager.show` has always accepted
  `string | vscode.Uri` — so a caller passing one used to work, and `input.trim()` inside
  `normalizeAddress` turned it into a `TypeError` that lost the open entirely. `asAddress` in
  `extension.ts` **converts** it with `toString(true)`, and relays a string it could not normalise
  unchanged rather than dropping it: the prompt is where an unusable address is refused, not the
  programmatic command. Converting rather than relaying is the load-bearing half —
  `workbench.action.browser.open` reads its argument as
  `typeof e == "string" ? { url: e } : e ?? {}`, so a `Uri` becomes its undocumented *options*
  object, which carries no `url`, and the editor opens a **blank tab in silence**. Relaying the
  object traded a loud `TypeError` for a quiet wrong result on the default path, which is worse;
  `api.open` and the external URI opener already stringify for exactly this reason.

It is applied in `aiBrowser.show` as well as at the prompt, since that command takes a URL from
other callers too, and it is idempotent so the second pass changes nothing. `undefined` stays
`undefined` on the integrated path: that is how the command asks the browser to open with no
address at all.

**Both prompts set `ignoreFocusOut` and refuse an empty value**, and each half fixes a separate
route to the same report — "Open URL, press Enter, nothing happens". See breaks-silently #79 and
#80; the short version is that `showInputBox` answers `undefined` for a box that lost focus and
`''` for a box nobody typed in, and the caller could not tell either from a deliberate cancel.
The focus half bites hardest here precisely because this box is opened from a status bar menu,
which is also the surface that re-renders itself under `pulse` and on every share change.

**`Open File` is in the menu only when the built-in browser will take it.** It is gated on
`shouldUseIntegratedBrowser()`, which is why that helper lives in
[src/setup/proposedApi.ts](../../src/setup/proposedApi.ts) rather than in `extension.ts` — three callers need the
same answer, and the second copy drifted: Open File reached for
`workbench.action.browser.openFile` whenever the command was registered, ignoring both the
setting and the grant, so on a host where the user had just chosen the webview panel it still
opened a native tab nothing could attach to. There is deliberately **no panel fallback** either:
a `file:` URI in the panel is blocked by `localResourceRoots` and renders blank with no error,
which is worse than the entry not being there.

**`unsupported` hides the warning item, but the menu must still explain itself.** A permanent
apology in every window is nagging, so the item stays hidden — but hiding it and saying nothing
else leaves "nothing works and nothing says why", which is exactly how Trae was reported. So the
menu carries `$(circle-slash) Why are the browser tools unavailable?` under *Setup* whenever the
state is not `granted`. The menu is opened deliberately, so an explanation there costs nothing
and no screen space.

**`awaitingRestart` exists because the fix is two steps.** After the write, the file names us but
the process does not, and both facts are true at once. Without this state the button would still
read "Enable" after a successful click, which reads as the fix having failed. It is derived
rather than remembered — the state check asks whether `argv.json` already lists us — so it
survives a window reload, which a session flag would not. `onDidChangeGrantState` fires after
the write so the item flips immediately rather than at the next activation.

**`backgroundColor` accepts exactly two colours, and silently ignores everything else.** Per the
`.d.ts`: `statusBarItem.errorBackground` and `statusBarItem.warningBackground`, nothing more.
There is no theme colour of our own to reach for and no point defining one. Warning is the right
one here — red reads as "something broke", and nothing has.

**There is no animation API, and `~spin` is the wrong word.** The only animation primitive
anywhere near a status bar item is the `~spin` codicon modifier, which universally means "work
in progress" — a spinning alert triangle reads as a hung extension, not an invitation. So the
animation is the background going on and off, in `pulse`: three blinks at 700ms a phase (about
0.7Hz), once per window, then steady. Slow on purpose, because a status bar is peripheral vision
and anything faster is a flashing-content problem rather than a hint; bounded on purpose,
because a permanently blinking button is the kind of thing people disable an extension over. The
final tick sets the background on in **one** assignment rather than off-then-on, which the
renderer is free to show as a flicker.

**The permanent item also carries the share, and since the tab itself is no longer marked it is
half of where that state lives.** `$(globe) AI Browser` becomes `… 🔗` while a tab is shared,
`… 🤖` once an assistant has driven it, and `… $(debug-pause)` with a warning background when the
shared tab was closed and the tools are paused — the one share state that is waiting on the user.
The other half is the **Shared tabs** section at the foot of this item's menu, which is the only
place the "given out but never picked up, so restart it" diagnosis is written down. See
[Where a share is visible](browser-tools.md#where-a-share-is-visible).

**No setting to hide these.** VS Code already lets a user right-click the status bar and hide any
individual item, and it remembers that per item id — which is why both are created with explicit
ids (`aiBrowser.status`, `aiBrowser.enableApi`) and a `name`, since the name is what that
context menu lists.

**Verified with a fake `vscode`.** `statusBar.ts` imports `proposedApi.ts`, which imports
`vscode`, so it can never be an `npm test` file (see the leaf-module rule under
[Recipe for the next feature](browser-toolbar.md#recipe-for-the-next-feature)). It was checked instead by loading
the compiled `out/setup/statusBar.js` against a stubbed `vscode` module and printing what each grant
state renders — all four states, plus the menu contents, plus the pulse settling on. Worth
redoing that way after changing this file; a typecheck says nothing about which item is visible.
