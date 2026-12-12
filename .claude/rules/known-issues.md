---
paths:
  - "src/**"
  - "preview-src/**"
---

# HoverDeck reference: Known issues, not yet fixed

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## Known issues, not yet fixed

- **A process squatting on a configured port receives the bearer token.** Clients send
  `Authorization: Bearer <token>` to whatever listens on the port in `.mcp.json` /
  `.codex/config.toml`, and the token never rotates. Another local user who holds that port while
  the window is closed (a terminal `claude` started before VS Code, a window reloading) captures
  it, and can then drive the real server on its own port — loopback is reachable by every local
  user. Reproduced by review: captured on the configured port, replayed with `200` on the next
  one. Rotating the token is not the fix: it is the identity the startup repair matches on (rule
  3 of the security model). The fix is the stdio bridge under [Not built yet](mcp-server.md#not-built-yet),
  which takes the token out of the config and the port out of the client, or a Unix socket in a
  `0700` directory. Multi-user machines only; the same threat model as the lock-file entry below.

- **Lock files sit at a predictable path in `os.tmpdir()`** (`fileLock.ts`), so on a
  multi-user Linux machine another local user can pre-create one and block every config write
  there until it is removed — denial of service, not corruption. Not moved yet because the
  obvious homes each cost something: the per-user `0700` directory falls back to a *per-process*
  `mkdtemp` when it cannot be trusted, which would silently give each window its own lock, and
  a lock beside the config puts a transient file inside the user's project.

- **No linter.** It was covered by shared infrastructure in the monorepo. There are tests:
  `npm test` runs Node's own runner over every `*.test.ts` in `preview-src/` and `src/`, no VS
  Code needed.
- **Zero production dependencies, and it is worth keeping it that way.** `build-ext` is `tsc`
  without bundling, so `out/` contains no dependencies. `vsce` will pack `dependencies` into
  the VSIX automatically, but once heavy runtime dependencies appear, the right move is to
  bundle the extension host with esbuild.
- **npm 11 blocks postinstall scripts.** `esbuild` has one, hence the `allowScripts` block in
  `package.json`. After an esbuild version bump the approval has to be granted again
  (`npm install-scripts approve esbuild`), otherwise the binary is not installed.
