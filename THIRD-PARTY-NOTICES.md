# Third-party notices

AI Browser is MIT-licensed (see [LICENSE](LICENSE)). One file is not.

## Mozilla Firefox password manager — MPL-2.0

`src/logins/loginFormScript.ts` — compiled to `out/logins/loginFormScript.js` in the packaged extension — is
derived from Firefox's password manager and is licensed under the
[Mozilla Public License, v. 2.0](https://mozilla.org/MPL/2.0/). It finds the username and
password fields of a sign-in form, tells a change-password form from a sign-in, and decides
whether a submission is one the user made.

Ported from [mozilla-firefox/firefox](https://github.com/mozilla-firefox/firefox) at
`4b5e436b8bc908fe7feb7341209140771397dda1`:

- `toolkit/components/passwordmgr/LoginManagerChild.sys.mjs`
- `toolkit/components/passwordmgr/LoginHelper.sys.mjs`
- `toolkit/components/passwordmgr/LoginManager.shared.sys.mjs`
- `toolkit/components/passwordmgr/shared/NewPasswordModel.sys.mjs`
- `toolkit/modules/FormLikeFactory.sys.mjs`

The modifications are listed at the top of the file. Under MPL-2.0 the file stays under that
licence, including this project's changes to it; the rest of the extension, which only imports
it, is a Larger Work and remains MIT.

**The source form ships with the extension**: the packaged VSIX contains
`extension/src/logins/loginFormScript.ts` beside the compiled `extension/out/logins/loginFormScript.js`, so the
source of the exact version you have travels with it. It is also in this repository:
https://github.com/Denis-Davidoff/hoverdeck/blob/main/src/logins/loginFormScript.ts

The behaviour of Bitwarden's browser extension (GPL-3.0) was studied when deciding when to offer
saving a password and how to fill one. None of its code is included.

## Stagehand — design reference

Stagehand's MIT-licensed `packages/extension/understudy/locator.ts`, `selectorResolver.ts`,
and `page.ts` were studied for native CDP input, shadow-root locators and mouse dragging:
https://github.com/browserbase/stagehand/tree/main/packages/extension/understudy

`src/browser/nativeActions.ts` is an independent implementation for AI Browser's tab-scoped
CDP sessions. No Stagehand source, SDK, browser extension, model client or runtime is included.

## Terminal tabs — node-pty and xterm.js (MIT)

The chat's terminal tabs are built on four MIT-licensed packages, all unmodified:

- [`node-pty`](https://github.com/microsoft/node-pty) 1.1.0 starts the shell in a pseudo-terminal.
  Copyright (c) 2012-2015 Christopher Jeffrey, (c) 2016 Daniel Imms, (c) 2018-present Microsoft
  Corporation. The packaged extension carries the files that run — its `lib/` and the darwin and
  win32 prebuilt binaries — in `extension/out/terminal/vendor/node-pty/`, with its `LICENSE` and
  `package.json` beside them. `scripts/stage-terminal.mjs` makes that copy at build time.
- [`@xterm/xterm`](https://github.com/xtermjs/xterm.js) 6.0.0 draws the terminal in the chat view.
  Copyright (c) 2017-2019 The xterm.js authors, (c) 2014-2016 SourceLair Private Company, (c)
  2012-2013 Christopher Jeffrey. It is bundled into `extension/media/chat.js`, and its stylesheet is
  `extension/media/xterm.css`.
- [`@xterm/addon-fit`](https://github.com/xtermjs/xterm.js/tree/master/addons/addon-fit) 0.11.0 sizes
  the terminal to its tab. Copyright (c) 2019 The xterm.js authors. Bundled into
  `extension/media/chat.js`.
- [`@xterm/headless`](https://github.com/xtermjs/xterm.js/tree/master/headless) 6.0.0 is the same
  terminal emulator without a display. The extension host feeds it each terminal's output so that an
  agent reads the screen as text. Copyright (c) 2017-2019 The xterm.js authors, (c) 2014-2016
  SourceLair Private Company, (c) 2012-2013 Christopher Jeffrey. The packaged extension carries its
  single minified file in `extension/out/terminal/vendor/xterm-headless/`, with `package.json` and
  the MIT `LICENSE` text of `@xterm/xterm` (the headless package ships none of its own) beside it.
  `scripts/stage-terminal.mjs` makes that copy at build time.

Each is under the MIT licence: permission is granted, free of charge, to use, copy, modify, merge,
publish, distribute, sublicense and sell copies, provided the copyright notices above and the
licence text travel with the copies, and the software is provided "as is", without warranty of any
kind. The full text is in each package's `LICENSE` file (`node_modules/<package>/LICENSE`; for
node-pty also in the packaged copy above).

xterm.js (`@xterm/xterm` and `@xterm/addon-fit`) is bundled into the editor's chat view and into the
Exchange website's chat script, which also serves `xterm.css`, for terminals shared with the
website. The Chrome extension's side panel builds the same chat script without it and carries no
xterm.js. node-pty and `@xterm/headless` run only in the VS Code extension. These packages use none
of VS Code's proposed terminal APIs.

## Brokers — pg, pg-cursor, ssh2 and what they use (MIT, ISC, BSD-3-Clause, Unlicense)

Saved Postgres and SSH connections are driven by [`pg`](https://github.com/brianc/node-postgres) and
[`pg-cursor`](https://github.com/brianc/node-postgres/tree/master/packages/pg-cursor) (MIT, Brian M.
Carlson) and [`ssh2`](https://github.com/mscdex/ssh2) (MIT, Brian White), all unmodified, together with
the packages they load: `pg-protocol`, `pg-types`, `pg-pool`, `pg-connection-string`, `pgpass`,
`postgres-array`, `postgres-bytea`, `postgres-date`, `postgres-interval`, `xtend`, `asn1` and
`safer-buffer` (MIT), `pg-int8` and `split2` (ISC), `bcrypt-pbkdf` (BSD-3-Clause) and `tweetnacl`
(Unlicense). They are bundled into `extension/out/brokers/brokerConnections.js` at build time
(`scripts/bundle-brokers.mjs`), and the full licence text of each, with its version, ships beside it in
`extension/out/brokers/brokerConnections.licenses.txt`. They run only in the VS Code extension and the
desktop app; ssh2's optional native modules are not shipped.

## adblock-rust (HoverDeck desktop only) — MPL-2.0

The HoverDeck desktop application includes Brave's adblock-rust, through the unmodified N-API
binding of its npm package `adblock-rs` 0.13.6 (`node_modules/adblock-rs/js/index.node`, with its
`LICENSE`). It is licensed under the [Mozilla Public License, v. 2.0](https://mozilla.org/MPL/2.0/);
its source is at https://github.com/brave/adblock-rust. The VS Code extension does not include it.

That binding statically links 61 Rust crates besides adblock-rust (MIT, Apache-2.0, ISC,
Unicode-3.0, Unlicense and MPL-2.0 — among them `regex`, `serde`, `idna`, `neon`, `flatbuffers`
and Servo's `cssparser` and `selectors`). Their names, versions, licences and the full licence and
notice texts are in [desktop/third-party/adblock-rs-crates.md](desktop/third-party/adblock-rs-crates.md),
which the packaged application carries beside the binding (`node_modules/adblock-rs/NOTICES.md`).
It is written from cargo's own dependency tree by `desktop/scripts/adblock-notices.mjs`.

The filter lists (uBlock Origin's, EasyList, EasyPrivacy, Fanboy's, AdGuard's, Brave's, RU AdList)
and the scriptlets and redirect resources of uBlock Origin and Brave are not distributed with the
application: it downloads them from their authors' repositories when it runs, under their own
licences (GPL-3.0, CC BY-SA 3.0, MPL-2.0 and others).

## Material Icon Theme (HoverDeck desktop only) — MIT

The HoverDeck desktop application draws its file and folder icons with the SVG icons of the
Material Icon Theme by Material Extensions (npm package `material-icon-theme` 5.40.0,
https://github.com/material-extensions/vscode-material-icon-theme), copied unmodified at build into
the application's renderer with the package's `LICENSE` beside them (`file-icons/LICENSE`).

> MIT License
>
> Copyright (c) 2025 Material Extensions
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
> associated documentation files (the "Software"), to deal in the Software without restriction,
> including without limitation the rights to use, copy, modify, merge, publish, distribute,
> sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
> furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or
> substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
> NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
> NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
> DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
> OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

The VS Code extension does not include them; there the editor's own file icon theme is used.
