---
paths:
  - "package.json"
  - "tsconfig*.json"
  - "preview-src/tsconfig.json"
  - "esbuild.webview.mts"
  - "scripts/**"
  - ".vscode/**"
  - "exchange-server/scripts/build-chat.mjs"
---

# HoverDeck reference: Build, TypeScript and esbuild

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Build

There are **no production dependencies at all**, only devDependencies, and every one of them is a
build-time input. That includes the two things the terminal tabs run on, which is why they are
devDependencies and not `dependencies`:

- **`@xterm/xterm` and `@xterm/addon-fit`** are bundled into `media/chat.js` by esbuild (the editor
  build only — see [esbuild](#esbuild)).
- **`pg`, `pg-cursor` and `ssh2`**, the drivers behind Brokers, are bundled by
  `scripts/bundle-brokers.mjs`, the step after the terminal's, into `out/brokers/brokerConnections.js`
  over the file tsc wrote (558 KB, whitespace and syntax minified, names kept), with
  `brokerConnections.licenses.txt` beside it: every bundled package's licence, read from esbuild's own
  list of inputs (`pg-types` and `pgpass` ship none, so their readme's License section). Left out, each
  behind a guard in the package: `cpu-features` and ssh2's `sshcrypto.node` (native, built for one
  machine; ssh2 falls back to its pure-JS ciphers) and `pg-native` / `pg-cloudflare` (paths the broker
  never takes). They were briefly `dependencies` with `--no-dependencies` dropped, and the VSIX then
  carried this machine's darwin-arm64 `.node` builds and node-gyp trees with `/Users/…` paths in their
  `config.gypi`. The drivers are loaded with `import()` on first use, not at activation. Measured: the
  bundle copied alone to a folder with no `node_modules` above it ran a query against Postgres 18 with
  TLS and an `ssh2`-server exec. `watch-ext` does not bundle: in the Extension Development Host the
  tsc output resolves the drivers from the repository's `node_modules`, which is fine there.
- **`node-pty`** is native code and cannot be bundled. `scripts/stage-terminal.mjs`, the last step of
  `build-ext`, copies the part of it that runs (`lib/` and the four darwin and win32 prebuilds, 5.1 MB
  of the 62 MB it installs as) into `out/terminal/vendor/node-pty`, which is what ships, and
  `terminalHost` loads it from there. The VSIX has no `node_modules`: `vsce package
  --no-dependencies`. Under `dependencies` a bare `vsce ls` or `vsce package` would pack 305 raw
  `node_modules/node-pty` files — tests, sources, debug symbols, `spawn-helper` without its execute
  bit — beside the staged copy. `allowScripts` keeps the entry for `node-pty@1.1.0`, so `npm install`
  still builds it where there is no prebuild.

```
compile                  build-ext && build-webview            ← full build
watch                    run-p -l watch-ext watch-webview watch-typecheck-webview
build-ext                clean-ext && tsc --project ./tsconfig.json && node scripts/stage-terminal.mjs && node scripts/bundle-brokers.mjs  ← src/ → out/, node-pty staged, broker drivers bundled
clean-ext                removes out/: tsc never deletes stale outputs — which is why the stage step comes last
build-webview            node ./esbuild.webview.mts            ← preview-src/ → media/ (chat.js carries xterm, xterm.css beside it)
build-chrome             node ./scripts/build-chrome.mjs       ← the Chrome side panel; defines __TERMINAL__ true, ships xterm.css
watch-ext                tsc ... --watch
watch-webview            node ./esbuild.webview.mts --watch
watch-typecheck-webview  tsc --project ./preview-src/tsconfig.json --noEmit --watch
typecheck                run-p -l typecheck-ext typecheck-webview typecheck-tests
typecheck-ext            tsc --project ./tsconfig.json --noEmit
typecheck-webview        tsc --project ./preview-src/tsconfig.json --noEmit
typecheck-tests          tsc --project ./tsconfig.test.json    ← test files, no emit
test                     node --test "preview-src/**/*.test.ts" "src/**/*.test.ts"
check-manifest           node ./scripts/check-manifest.mjs      ← menus, icons, activation
package                  vsce package … --out tab-browser-ultimate.vsix  ← see Packaging a VSIX
publish:ovsx             package && ovsx publish …                ← Open VSX, needs OVSX_PAT
verify-pat               ovsx verify-pat DenysDavydov          ← is the token good?
download-api             dts dev                               ← refresh the proposed-API d.ts
vscode:prepublish        npm run compile
```

To verify a change:

```sh
rm -rf out media/index.js media/index.js.map media/codicon.css media/codicon.css.map
npm run compile && npm run typecheck
```

### TypeScript configuration

- [tsconfig.base.json](../../tsconfig.base.json) — shared base (commonjs, ES2022, strict,
  `noUnusedLocals`, sourceMap). Created locally to replace the monorepo's missing
  `../tsconfig.base.json`.
- [tsconfig.json](../../tsconfig.json) — extension host. `types: ["node"]` **restricts** automatic
  type discovery, which is why `@types/vscode` is pulled in explicitly via `include` rather
  than through `typeRoots`. `vscode.proposed.externalUriOpener.d.ts` is included the same way.
- [preview-src/tsconfig.json](../../preview-src/tsconfig.json) — webview, `DOM` lib. **esbuild picks
  this tsconfig up automatically** based on the entry point's location; it does not need to be
  passed as a flag. Its `rootDir` is `..`, not `.`, because `chat.ts` reads the chat's message
  types from `../src/chat/chatProtocol.ts` with `import type` — the one file both runtimes share, and
  only as types, so esbuild erases it. Nothing is emitted from this project, so the wider root
  changes no output; with `.` the typecheck fails on the import.

### esbuild

[esbuild.webview.mts](../../esbuild.webview.mts) is self-contained and runs directly (Node executes
`.mts` natively, no transpile step). Its options are mostly mandatory and each is
non-obvious:

- `loader: { '.csv': 'text' }` — the chat imports `@vscode/codicons/dist/codicon.csv` as a string
  for its icon picker (declared in `preview-src/assets.d.ts`), so the picker lists exactly the
  icons the bundled font can draw. Not mandatory like the two below; without it the build fails
  loudly rather than silently.
- `loader: { '.png': 'dataurl' }` — in all three builders of `chat.ts`: the empty chat's icon (`media/welcome-icon.png`, a 144 px render of the app icon) is imported as a `data:` URL, which every surface's CSP allows (`img-src data:`) and which needs no file copied beside the Chrome and website bundles. A builder without it fails the build loudly.
- `format: 'iife'` — the script is loaded by a plain `<script src>` **without**
  `type="module"`. An ESM bundle simply will not execute in the panel.
- `loader: { '.ttf': 'dataurl' }` — otherwise the icons do not render, because the CSP only
  allows `font-src data:`.
- `define: { __TERMINAL__: 'true' }` — mandatory in every builder of `chat.ts`:
  all three builders define it `'true'` today — `scripts/build-chrome.mjs` (changed from `'false'`
  on 2026-10-27 at the user's request, so the side panel shows the editor's shared terminals) and
  `exchange-server/scripts/build-chat.mjs` each also ship `xterm.css` as an entry of its own, for the
  [remote terminals](terminal-tabs.md#remote-terminals-on-the-exchange-website-and-in-chrome). The define is kept so
  a build can still leave terminals out: `chat.ts` uses it in one shape only, a bare positive
  `if (__TERMINAL__) { … }`, and that shape is the point: esbuild drops the branch when the constant
  is `false`, which keeps xterm (about 345 KB) out of such a bundle, but it does **not** fold a
  `typeof __TERMINAL__ !== 'undefined' &&` guard or an early return when not minifying — measured,
  xterm stayed in the unminified Chrome bundle back when it was `false`. A build with no define at all throws a `ReferenceError` as the script
  starts, and the chat is blank. `preview-src/terminalBuild.test.ts` checks that all three builders
  define it, that the terminal code is reached only through the guarded dynamic `import()` (no
  static value import), that `chat.ts` imports no CSS, and that Chrome's build and
  `sidepanel.html` carry `xterm.css` before `chat.css`. The side panel's CSP already allows
  `style-src 'unsafe-inline'`, so `terminalCsp.ts` runs there with no nonce and nothing else changes.
- **An entry of its own for xterm's stylesheet** (`xterm` → `media/xterm.css`, loaded by the
  view's `<link>` before `chat.css`). **Never `import '…/xterm.css'` from `chat.ts`:** esbuild then
  writes a `media/chat.css` for the `chat` entry, over the checked-in stylesheet that is not a build
  artifact. The two `.css` files are gitignored like `codicon.css`.

`minify` is on for production builds and off in watch mode; sourcemaps are always emitted.

### Why `engines.vscode` is 1.85

The floor is deliberately lower than what the features need, and the gap is the point.

- **`externalUriOpener`** has been a proposal since VS Code 1.53 and its `.d.ts` is byte-for-byte
  the same at 1.85 as it is today (modulo three `export` keywords). Nothing here constrains the
  floor.
- **`browser` is far newer.** `vscode.proposed.browser.d.ts` was added to microsoft/vscode on
  2026-03-13 and first shipped in **1.112.0** — the tag 1.111.0 has no such file. So everything
  built on the built-in browser (element commands, screenshots, the MCP browser tools) needs
  **1.112.0 or later**, whatever `engines` says.

Below 1.112 the extension still loads and still works, as the webview panel. VS Code logs
`Extension … wants API proposal 'browser' but that proposal DOES NOT EXIST` and drops it from
the list — an error in the log, not a failed activation — and every entry point guards with
`isBrowserApiGranted()` before touching the API. The same is true of
`contributes.mcpServerDefinitionProviders` (a contribution point since 1.101) and of
`lm.registerMcpServerDefinitionProvider`, which is reached through an optional call precisely so
an older host just gets nothing.

What actually holds the floor at 1.85 rather than lower: `vscode.l10n` (1.73), `window.tabGroups`
(1.67), implicit command activation (1.74). 1.85 is a round number comfortably above all three,
and `@types/vscode@1.85.0` typechecks the whole tree with zero errors — verified by installing it
and running `npm run typecheck`.

The trade-off is honest to state: a 1.85 floor means someone on an old VS Code can install this
and find the headline feature missing. Raising `engines` to `^1.112.0` is the alternative, and
the only reason not to is reach.

### Debugging (F5)

[.vscode/launch.json](../../.vscode/launch.json) holds an `extensionHost` configuration. Its
`preLaunchTask` is the one-shot `npm: compile`, **deliberately not `watch`**: watch runs through
`run-p`, which prefixes output (`[watch-ext    ] ...`), so the standard `$tsc-watch` problem
matcher never recognises the tsc lines and the task hangs forever on "waiting for the build to
finish".

The working setup: `npm run watch` in a terminal for incremental rebuilds, plus F5 to
launch/relaunch the Extension Development Host.
