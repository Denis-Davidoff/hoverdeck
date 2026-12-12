---
paths:
  - "src/mcp/**"
  - "src/core/fileLock.ts"
  - "src/core/safeFiles.ts"
  - "src/core/chatCapability.ts"
  - "src/core/gitBinary.ts"
---

# HoverDeck reference: The MCP server, client configs and their repair

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

## MCP: the browser exposed to Claude Code, Codex and VS Code chat

The dropdown's three assistant entries (Connect Claude Code, Connect Codex, Check Connection)
sit on top of a local MCP server. Server name, everywhere: **`ai-browser`**
([src/mcp/mcpClientState.ts](../../src/mcp/mcpClientState.ts) owns the constant).

### Layers

```
MCP client (Claude Code / Codex / VS Code chat)
   │  HTTP POST, JSON-RPC 2.0, Bearer
   ▼
McpServer          src/mcp/mcpServer.ts       transport, auth, tool registry
   │  ▲ src/mcp/mcpProtocol.ts — dispatch and the auth decision, no vscode, under test
   ▼
BrowserController  src/browser/browserController.ts   what the browser can do
   ▼
CDPClient → the integrated browser
```

`BrowserController` is the **only** place where "no tab is open" becomes a sentence a model can
act on. It throws `Error`; `dispatch` reports the message as `isError: true`. The transport
knows nothing about tabs, and the controller knows nothing about JSON-RPC.

### Why there is no SDK

The MCP SDK is deliberately unused: this is a handful of methods over one POST, and the SDK
would be more surface area than the feature.

### The security model — four rules, and none works alone

1. **Loopback only** — `listen(port, '127.0.0.1')`.
2. **Any request carrying `Origin` is refused with 403, before its credentials are looked at.**
   A page cannot *read* a cross-origin response, but issuing the request is already enough to
   drive the browser.
3. **The token is per workspace, not per user** — `mcp.token:<folderUri>` in `globalState`.
   A config can end up addressing the window that has another project open, so a
   workspace-scoped token makes that an honest 401 instead of an agent quietly editing the
   wrong project. The token is also the **identity** the startup repair matches on — see
   [The port moves and the config remembers](#the-port-moves-and-the-config-remembers-the-old-one)
   — so it must never be regenerated for an existing workspace: every config naming that
   window would stop being recognisable at once.
4. **POST on one endpoint.** There is no SSE stream, so GET is 405. The token is accepted as
   `Authorization: Bearer …` **or** as the last path segment. The path form is no longer written
   by anything here — Codex turned out to accept a static header after all — but it stays
   accepted, because configs written before that discovery still use it.

All four live in `authorizeRequest` in [src/mcp/mcpProtocol.ts](../../src/mcp/mcpProtocol.ts), away from
`http`, so they are covered by tests rather than by inspection.

Other transport details that are load-bearing: the body is capped at 1 MB; the handler is
wrapped so nothing escapes (a client that never gets a response waits forever); `server.on
('error', () => {})` is attached *after* a successful `listen`, or a late socket error becomes
an uncaught exception in the extension host; live sockets are tracked so `dispose()` can
destroy them, because a keep-alive connection otherwise keeps the port when the setting is
switched off. `start()` walks 20 ports from the preferred one, treating **only** `EADDRINUSE`
as "try the next".

### Protocol details that bite

- **Notifications get 202 with an empty body.** Answering `notifications/initialized` breaks
  the handshake.
- **`initialize` echoes the client's `protocolVersion`**; strict clients abandon a handshake
  that answers with a different one.
- **A tool's failure is a result, not a protocol error.** `{ isError: true }` is something the
  model reads and can recover from; a `-32603` never reaches it.
- Batches and bare arrays are refused rather than half-supported.
- **An `Mcp-Session-Id` the server never issued is 404**, per the spec, so a client carrying an
  id from before a window reload starts a new session instead of being silently treated as
  `other` (breaks-silently #178). The map survives a server restart from a setting change,
  because `McpLifecycle` owns it, so only a new extension host triggers this.
- **There is no per-tool timeout, and `Tool.slowMs` was removed rather than kept as decoration.**
  It was declared and set on the three slow tools, and read by nothing at all, so the comments
  claiming a bigger budget for them were simply false — the client's own timeout is the only one
  in play. Do not reintroduce the field without a consumer.
- **A cancelled call is cancelled here too.** `notifications/cancelled` names a request by its
  JSON-RPC id, and it used to be acknowledged with 202 and dropped — so after Esc in the
  assistant `browser_ask_user_to_pick_element` left the page in picking mode until its timeout, and the
  user's next click became a pick nobody was waiting for. `McpServer._calls` maps
  session and id to an `AbortController`, aborted by the notification or by the connection
  closing before the answer, and `Tool.run` gets the signal as its third argument. The tools that
  wait on something outside the server take it: `inspectElement`, `waitFor` and `browser_sign_in`
  (breaks-silently #212).
- **`browser_wait_for` is polled from the host, one synchronous check per round, and survives the
  navigation it is usually waiting for.** It used to be one `Runtime.evaluate` running a loop in
  the page, and each problem that design had has its own number. A click that navigates destroyed
  the loop's document, and CDP's `Inspected target navigated or closed` went to the model (#311).
  A cancelled or timed-out call left the loop reading `innerText` every 100 ms, which needed a
  token to stop it (#311 again). Its deadline lived on the page's clock, which fake timers stop
  (#212). And it **slept on the page's own `setTimeout`**, which a document that runs no timers
  never fires. A frame sandboxed without `allow-scripts`, such as an HTML mail or document
  preview its parent writes into, answers an evaluate and resolves promises, yet ran the check
  once and never again: a false timeout over text on screen, and an evaluate left pending for
  the life of the frame (measured, Chrome 153; breaks-silently #331). Now each round is a short
  check, the pause between rounds is the host's `waitForPollMs`, and a round that meets a
  replaced document (`documentReplaced`: a navigation, a frame between documents or whose
  session ended) counts as "not yet". There, `document.body` can still be `null`, which also
  counts as "not yet" (#322). The deadline and the client's cancellation end the call even while
  a round is unanswered, so a page busy in a long task cannot keep the session hold. Nothing runs
  in the page between rounds, so there is nothing left to stop.
- **A model's text argument of the wrong type is refused, not read as absent** — `textArgument`.
  `stringOrUndefined` is right for an optional filter and was wrong for `browser_fill`'s `value`:
  `5` reached the page as `''`, cleared the field and answered "filled input". A finite number is
  converted, since that is what the model meant (breaks-silently #210). `numberArgument` is the
  same rule for a number whose absence *acts*: `browser_scroll`'s `by`. `numberOrUndefined` stays
  right only where absence means a harmless default, such as a timeout.
- `browser_navigate` refuses anything but http/https. Otherwise an agent points the browser at
  a local file and reads it back with `browser_text` — a browser tool turned into a file reader.

### Three clients, three places to configure

| Client | Where | How |
|---|---|---|
| VS Code chat | nowhere | `lm.registerMcpServerDefinitionProvider`, reached through a cast so `engines.vscode` need not move; **the `McpHttpServerDefinition` constructor is positional** — an options object does not work |
| Claude Code | `.mcp.json` in the project | `{ type, url, headers.Authorization }` |
| Codex | `.codex/config.toml` in the project, or `~/.codex/config.toml` | `[mcp_servers.<name>]` with inline `http_headers` |

**Connect Codex writes the project `.codex/config.toml`, and Connect is one click with no
dialog. This is settled — confirmed working end to end, and it is the approach.** Do not move
the write back to the global file; the reasoning that once sent it there is disproved below, and
the global file is now only ever read, repaired or pruned.

Both halves changed together and the second forced the first.

There used to be a modal with two or three buttons on it, asking questions whose answer never
varied — of course the file should be written, of course the prompt should be copied. Now the
click writes the file, copies the prompt and says what it did.

Dropping the dialog meant choosing *one* Codex file, and the choice went to the global
`~/.codex/config.toml` for a while on a claim that turned out to be false: that **a project
config is only loaded for projects Codex trusts** and that the desktop surface ignores it
outright ([openai/codex#13025](https://github.com/openai/codex/issues/13025)). The trust half is
real. The conclusion was not, and it was drawn from a single `mcp_server_count` reading.
Measured properly against the Codex VS Code extension: a project `.codex/config.toml` **is**
loaded — its bare `ai-browser` entry appears in Codex's own start log ten times in one day, from
sessions whose `cwd` is that project, right up to the minute the file was deleted. Confirmed
independently by the user.

What the global file cost, measured on the same machine: its entries are named per project and
only ever accumulate, so three had built up, two of them dead — one of those pointing at a port
another window had since taken, so it answered 401 on every Codex start. The project file has
one entry, lives with the project, and goes away with it.

Writing *both* is not an option, and it is now an active concern rather than a hypothetical:
Codex reads both files, and the two entries have different names, so Codex
would load both and list every tool twice. That is what `removeCodexGlobalEntry` exists for, and
it is why the connect path is a write *and* a deletion rather than a write alone.

**The confirmation goes through `confirm()`, not a notification** — connecting is very often
done with a browser tab open, and a success toast would pause exactly the page the user is
about to hand to an assistant. After it comes one short modal asking the user to paste
(`askToPaste`, see
[A notification pauses the built-in browser](notifications.md#a-notification-pauses-the-built-in-browser)),
never a toast. Failures keep their notification: they are rare and they need attention. The `Copy CLI command` button is gone from the happy path; the CLI command is what
lands on the clipboard when writing the file *fails*.

The project entry uses the bare `ai-browser`, since a project file has only one project. The
per-project global name (`ai-browser-<slug>-<sha1[0:6]>`) still exists, because entries written
by earlier releases are still out there and the startup repair has to keep recognising them —
and because `removeCodexGlobalEntry` needs it to find the one it is taking out. Connect writes
the project file and then removes this workspace's global entry, so Codex is never left loading
both.

**Codex does take a static `Authorization` header** — `http_headers`, alongside
`env_http_headers` and `bearer_token_env_var`
([docs](https://learn.chatgpt.com/docs/extend/mcp?surface=cli)). An earlier note here claimed
it could only *name* a token, which is why the token used to ride in the URL; that was wrong.
We now write `http_headers = { Authorization = "Bearer …" }` as an **inline** table — a
`[mcp_servers.<name>.http_headers]` sub-table would be a second table, and replacing ours by
line range would leave it behind. The token-in-URL form is still *accepted* when reading, since
existing configs have it, and a stale sub-table of ours is removed on write.

**The `codex mcp add` fallback carries the token.** It is handed over on exactly the path where
writing the config failed, so it has to stand on its own — and without credentials the entry it
creates answers 401 on every call, which reads as a broken server rather than as a command
missing an argument. The token rides in the URL path there: the server accepts that form (rule 4
of the security model, kept for clients like this), it needs no `codex mcp add` option this
project has verified, and the startup repair still recognises the entry, because it matches on
the token wherever the token sits.

**A Codex entry's credentials are *checked*, not assumed from their shape.** The presence of any
`http_headers` used to count as authentication, which made the check blind to the accident it
exists for: a config copied from another project has the right URL and another workspace's
token, and `Check Connection` reported it as correctly configured — suppressing the reconnect
advice while every call 401'd. `judgeAuthorization` reads the `Authorization` value and compares
it to the token; a value it cannot read (a multi-line string, a form not modelled) is
`unverifiable` and trusted, deliberately, because a false "reconnect" sends the user to fix a
file that is already right. `bearer_token_env_var` stays trusted for the same reason — the value
is in Codex's environment.

**Neither assistant re-reads its config.** Both load MCP servers at startup: Claude Code needs
a restart, Codex a brand-new conversation. So reading the config can never *make* the tools
appear, and the prompt must not send the model off to fix anything there — its last line still
forbids adding or editing any MCP configuration.

**It names the config file and forbids opening it, and an intermediate version got that
backwards.** For one revision the prompt opened with "read `~/.codex/config.toml` and find the
`<name>` entry", on the reasoning that the exact `[mcp_servers.<name>]` header is what a model
needs in order to rebuild the prefix its client mangled — see
[Nothing is named `browser_`](#nothing-is-named-browser_-and-the-prompt-said-it-was). That
reasoning is sound and the instruction still had to go, for something it never considered:
**those files hold credentials.** Every entry this extension writes carries
`Authorization = "Bearer <token>"`; the global Codex file accumulates one per project — three on
the machine where this was caught, two of them for *other* workspaces — and it is not only ours,
holding the user's whole personal configuration and any third-party MCP server's secrets beside
it. "Read this file" puts all of that into a model's context, a provider's logs and a
conversation history, to learn one string.

And it is a string we already hold: `entryName` is a parameter. Naming it outright gives the
model exactly what the read gave it with nothing else attached, so the prompt says
*"The MCP server is named `<name>` (it is already configured, in `<path>` — do not open or edit
that file)."* The path is there to locate the entry in a sentence, never as an instruction.

**And that path must be the file connect actually wrote.** Both are now inside the project —
`.mcp.json` for Claude Code, `.codex/config.toml` for Codex — so `configPath` is a relative name
the model can place in its own working directory, and neither points at a file full of other
projects' credentials. It is still passed by each connect path rather than guessed inside
`connectionPrompt`: the two writers are the only places that know which file was actually
written, and naming a file that was not is its own defect (item 146).

**And it asks for a check, not for work.** The line used to end "to inspect the page in the
integrated browser", which both assistants took as the task: they opened the browser tools on
whatever page was open and started reporting on it, before the user had asked for anything. The
paste exists to find out whether the tools arrived, so it asks exactly that — one
`browser_state` call and nothing else.

### Nothing is named `browser_`, and the prompt said it was

The single most confusing report this feature has had after the port drift, and the whole of it
was one clause in our own text. Codex answered **"the `ai-browser-picto-2a3f1f` tools beginning
with `browser_` were not loaded — please restart the session"**, restarting never helped, and
every layer underneath was healthy.

Measured on the failing session, against a window that was serving:

| | |
|---|---|
| derived port for `file:///Users/m5/dev/picto` | 43117, and 43117 was listening |
| token in the entry vs `globalState` | identical |
| `initialize` + `tools/list` over loopback | HTTP 200, 14 tools |
| Codex's own log at the moment of the paste | `built MCP tool list available_server_count=4 tool_count=199` |
| that turn's `resolve_for_step` | omitted two *other* servers, never ours |

So the tools were in that turn's tool list. **Neither assistant exposes an MCP tool under its
bare name**, and the two spell the namespace differently: Claude Code keeps the server name as
written (`mcp__ai-browser__browser_state`), Codex replaces the hyphens
(`mcp__ai_browser_picto_2a3f1f__browser_state`) and declares the lot inside its `exec` sandbox
rather than as separate tools — a successful call from four minutes earlier reads
`await tools.mcp__ai_browser_picto_2a3f1f__browser_state({})`. Nothing starts with `browser_`,
so a model told to look for that prefix among ~200 tools correctly reported finding none.

Two fixes, and the second is the one that makes it self-correcting:

- **Name the suffix, not a prefix.** `browser_state`, `browser_snapshot`, `browser_click` are
  ours and stable; the prefix belongs to the client and would go stale the moment either changed
  its mangling. The prompt says outright that a prefix is expected.
- **Ask for one real call.** "Just check — do not use them yet" left the model nothing to check
  *with* — the tool list was the only other evidence, and that is precisely the evidence the
  naming had made unreadable. `browser_state` is the right one to spend: the server's own
  instructions open with it, it touches no page, and it **is** counted as the caller picking the
  tab up — `state()` runs `_noteTabUse` on purpose, so a successful check turns the status bar
  from 🔗 to 🤖 and stops the menu advising a restart. It was first chosen for the opposite
  reason, that it did *not* count; that reading of 🤖 belonged to the title marker and went with
  it (breaks-silently #149).

**A `.mcp.json` that cannot be read or parsed is never overwritten.** `readClaudeConfig` returns
`{}` for absent, the object for parsed, and `undefined` for **either** unparsable **or
unreadable** — and on `undefined` the write is abandoned, because rewriting it would delete every
other MCP server the project has. The unreadable half was missing and the statement above was
simply false for it: a read error answered `{}`, so a transient failure on a committed,
team-shared file replaced it with our single entry and said it had succeeded. Both connect
writers go through `readConfig` for that reason; `writeCodexConfig` throws instead, which
`connectCodex` already reports with the `codex mcp add` fallback.

**Parsed is not enough: it has to be a config** (`parseClaudeConfig` in `mcpRepair.ts`, the one
check both writers use). A top-level array, or an `mcpServers` that is not an object, is refused
like a parse error. Connect took any parsed non-null value, so an array came back with
`mcpServers` set as a property `JSON.stringify` does not write, `[]` went to disk, and the command
said "Wrote .mcp.json" (#113); a string `mcpServers` was spread into index keys. The repair
refused the array at the top level and accepted one under `mcpServers`, where deleting our entry
left a `null` in its place.

One shared global name would let the second project overwrite the first, hence the hash — the
name is still minted, because entries written by earlier releases are still out there.
`codex mcp add` is still offered as a command for anyone who would rather not have a file
edited.

**Nothing writes the global file any more**, so the sentence that used to stand here — "the
global write is locked" — describes a path that is gone with `writeCodexGlobalConfig`. What
touches it now is `removeCodexGlobalEntry` and the startup repair, and **both take the same
lock**, derived from the URI so the two cannot diverge — see
[The port moves](#the-port-moves-and-the-config-remembers-the-old-one). The rule the old
sentence existed for is unchanged and still load-bearing: two lock names for one file is the
same as no lock (breaks-silently #16 and #106).

### The mini TOML parser

[src/mcp/codexToml.ts](../../src/mcp/codexToml.ts) is not a TOML parser — it is exactly as much of one as the
two readers (checking, and replacing our table) need, and **they must agree on where a table
starts and ends**. `endLine` stops after the last key rather than at the next header, so a
comment above the neighbouring table is not covered into ours.

`scanLine` is the core, and every case it handles was a real failure: an escaped quote inside a
triple-quoted **basic** string is content and not the closing delimiter — two of those on one line
rebalance a scanner that ignores the backslash, so the document reads as well-formed while a
`[mcp_servers.x]` sitting inside somebody's prose is reported as a real table, and the repair
rewrites the inside of a string (item 115; the triple-apostrophe form is literal, where a
backslash is just a character); `#` inside a string is
not a comment; `[` inside a string does not open an array; `enabled_tools = [` left open means
following lines are continuation; triple quotes inside a *literal* string open nothing; four or
five closing quotes still close once. A naive quote count got this wrong in both directions —
our table became invisible and connecting wrote it a second time, which is TOML that does not
parse at all.

**`[` and `{` are counted apart, and one shared counter was a data-loss bug.** An unclosed
inline table cancelled by a stray `]` — two ordinary typos in opposite directions, several lines
apart — made the whole document balance, so `codexUnterminated` called it well-formed and every
guard resting on it passed, including the one deciding whether a deletion range covers another
server's table. `ScanResult` therefore carries `depth` and `braces` separately and every consumer
requires both to be zero (item 120).

**`codexRangeDeletable` is the range guard, and it is deliberately part textual.** A range may be
deleted only if it closes *and* holds no **credible** table header after its first line — a dotted
path of bare or quoted keys, matched against the raw line without consulting the scanner. Both
halves are needed and each covers the other's blind spot: asking the scanner alone misses a header
hidden behind an unclosed `[` (item 119), while a loose textual test fires on `  [3, 4]`, a nested
array's last element, and refuses a legitimate config for good (item 114). A credible header
inside a triple-quoted string is refused too — a known false refusal, and the cheap direction.

**A quoted key is the same key.** TOML says `"url" = …` and `url = …` are one key, and reading
the quoted form as *absent* is the worst kind of miss for a writer: the repair took its "no url,
insert both lines" branch and wrote a second definition beside the first, which is TOML that
does not parse — so an unattended startup repair took every MCP server in the user's file with
it. The same family as the rename collision below. `keyValue` now accepts a quoted key and
`unquote` normalises it before it is recorded, so every reader asks for the bare name and both
spellings answer. The local variable in `codexEntries` that holds `scan.text` is named `text`
for the same reason the distinction exists — it used to be called `code`, shadowing the very
rule the comment above it draws.

**And a dotted key may quote any segment or space its dots** — `http_headers."X-Trace.Id"`,
`"http_headers".Authorization`, `http_headers . Authorization` — which is how TOML spells a header
whose name is not a bare key. The pattern knew only the wholly quoted and the bare dotted forms,
so such a line was not a key of its table at all; a table *ending* in one had its range stop a
line early, and deleting or replacing the table left the line behind, attached to whatever table
came before it. Beside an inline `http_headers` that is TOML that does not parse, and the prune
runs unattended at window start against `~/.codex/config.toml`. `keyValue` and `tableHeader` now
take the full key-path grammar, and `canonicalPath` records one spelling: segments unquoted,
re-quoted only where a bare key cannot hold them (breaks-silently #207).

**`[[mcp_servers.<server>.x]]` belongs to its server too.** An array of tables under a server was
skipped as "some other table", so no deleter and no rename saw it; pruning the server left it,
and TOML *recreates* the parent from it — a urlless server, the shape items 26 and 152 removed
for ordinary sub-tables. Such blocks are entries with `arrayTable: true`, and a rename keeps
their double brackets. A fuzz of 11 304 valid configs through all three writers, checked with
Python's `tomllib`, found no output that fails to parse and no foreign server changed, where the
parser before this found 2 624 unparsable outputs.

**A backslash escapes only inside a basic string**, in `parseInlineTable` and `splitPair` as in
`scanLine`. `X-Path = 'C:\'` is a complete literal string; read as an escaped quote, the rest of
the inline table became one value, no `Authorization` was found, and the unattended repair added
a second one — TOML that does not parse, at every window start (breaks-silently #314).

**A single-segment table name keeps the quotes it needs** (`canonicalPath(raw, true)`), and
`rootTable` splits at the first dot *outside* quotes. Unquoted, `[mcp_servers."ai-browser.bak"]` —
a backup kept by hand — read as `ai-browser.bak`, a sub-table of our server: the repair renamed it
along with ours and Connect and the global prune deleted it. A single-segment *key* is still
unquoted, because every reader asks for the bare name (`"url"` is `url`). Rerun after this: the
fuzz harness from the review, 20 000 generated configs through repair, Connect and removal, still
found no output that fails to parse and no foreign server changed (breaks-silently #315). **The
check asks the same question** — `isSubTable` in `mcpClientState.ts`, `rootTable(name) !== name` —
or `Check Connection` skipped `"ai-browser.bak"` as a sub-table while the repair treated it as a
server: a duplicate Codex really loads went unreported, and an entry the repair claims as ours read
`none`.

**`code` versus `text`.** `scanLine` returns both, and the distinction is not cosmetic: `code`
has string contents removed and answers structural questions; `text` is the line minus a real
comment and is what values and quoted table names are parsed from. Using `code` for values
reads every setting as empty.

### Checking

[src/mcp/mcpCheck.ts](../../src/mcp/mcpCheck.ts) does both halves, because a listening server proves nothing:
a real `tools/list` over loopback with the token, plus each client's config state. States are
ordered worst-last — `thisServer`, `staleToken`, `otherServer`, `disabled`, `none` — and a file
with several entries is judged by its best one. `staleToken` earns its own state because it is
the common accident: `.mcp.json` copied from another project, right URL, wrong token, and the
symptom is a bare 401 that reads like a broken server.

Duplicate Codex entries are **reported, never repaired**: the global file is not ours, and
removing the wrong one of a pair turns working tools into a 401.

### The port moves, and the config remembers the old one

The single most confusing failure this feature has had, and it took three separate mistakes
stacked on each other. Measured on a machine with two windows up, 43110 and 43111, where Codex
could click a button and Claude Code insisted it had no tools at all.

**What was actually wrong, in order of importance:**

1. **The connection prompt told the model to create a shadowing duplicate.** Its second line
   handed over `claude mcp add --transport http --scope local …`, guarded by "if you have no
   such tools" — a condition that is **always true** at the moment the prompt is pasted,
   because neither assistant re-reads its config and the file was written seconds ago. So the
   fallback fired every single time. Local scope lives in `~/.claude.json` under
   `projects[cwd].mcpServers` and **overrides `.mcp.json`**, so from then on every press of
   Connect rewrote a file nothing read. This is why the bug looked unfixable: reconnecting
   genuinely did nothing.
2. **The port was assigned in window-open order.** First window took 43110, next 43111, and a
   window's port therefore changed whenever the windows were opened in a different order —
   while the port had been baked into the config once, at connect time.
3. **Nothing ever identified an entry as ours.** `Check Connection` compared the whole URL, so
   our own entry on a moved port was reported as `otherServer` — "there is a different server
   there" — which advises deleting a perfectly good entry of the user's own.

The asymmetry that made it baffling was luck: Codex still had an old entry from a previous
release, carrying the token in the URL path, and that one happened to land on a live window. So
Codex had tools — and was silently clicking buttons in **another project's** window, which is
the worse half of the same bug and produced no error anywhere.

**The fixes, in the same order.**

**`claudeCliCommand` writes `--scope project`, never `--scope local`**, so the CLI and this
extension edit the same `.mcp.json` and cannot disagree. And the prompt no longer carries a CLI
command at all on the success path: it ends with *do not add or edit any MCP configuration
yourself*. The command is still offered, but only where writing the file actually failed.

**A window's first-choice port is derived from the folder URI** ([src/mcp/mcpPort.ts](../../src/mcp/mcpPort.ts)),
so it is the same after every restart. `McpServer.start` now takes the whole list of ports to
try rather than a starting number, because the interesting decision is which one comes first.
It is a preference and not a reservation — two folders can hash to the same offset — so the
walk still falls through, wrapping inside the span so every window tries the same 20 ports. An
**explicitly configured** `aiBrowser.mcp.port` is exempt and starts exactly where it says:
someone who names a port means that port.

**`repairConfigs` corrects what has already gone stale**, on every start, right after the port
is known. Everything about it follows from one rule:

> **An entry is identified by its token, never by its name or its URL.**

The token is the only part of an entry that is stable and provably ours. Names have changed
between releases (`tab-browser` before `ai-browser`, plus the per-project names in the global
Codex file) and the URL is precisely the part that goes stale, so matching on either would miss
our own entries or rewrite somebody else's. From that follow the three properties that make an
unattended rewrite safe:

- it only touches entries carrying **our** token;
- it **never creates** a file or an entry — repairing is not connecting, and an absent config
  stays absent;
- it is silent unless something changed, and reports through `confirm()` when it did.

**The Codex repair is line surgery, not table replacement**, and that distinction is
load-bearing. The connect path replaces our table wholesale, which is right — the user just
asked for it to be made correct. Repair runs unattended, so it edits only the lines that are
wrong (the header if the name is from an older release, `url`, and `http_headers`), leaving
anything the user added to the table — `startup_timeout_sec`, `enabled_tools`, a comment —
where it is. Whole-table removal is still used for *duplicates* of ours, which are not tables
to fix.

**And a line that is already right is not written out again, even in our own spelling.** The
repair used to replace the header, `http_headers` and every sub-table header on each run, so
`[mcp_servers.ai-browser] # managed`, `http_headers = {…} # rotated` and
`[mcp_servers.x.env_http_headers] # from 1Password` lost their comments, and the inline table its
spacing, on every port move — which changes none of those lines. A header is now rewritten only
when the name changes, `url` only when it is not ours, and `http_headers` only when the merge
would change what it means (`inlineHeadersStale`: the first authorization is not our token, or a
carried key is missing). A rewritten line keeps its indentation; a renamed header and a one-line
value keep their comment. No edit at all is `changed: false`, whatever the file's newlines.
Fuzzed (about 32 000 configs) against the previous build: identical TOML, identical `changed`,
and no comment lost on a table of ours.

Two smaller things fall out of it. **Every writer of `~/.codex/config.toml` is locked**
([src/core/fileLock.ts](../../src/core/fileLock.ts)) — the connect path's write used to be unlocked on the
reasoning that a button press cannot race itself, which stopped being true the moment every
window started repairing the same file on startup; a machine restoring a session opens them all
at once. That write is gone now (connect writes the project file), so the two that remain are
the repair and `removeCodexGlobalEntry`, and both take `codexGlobalLock()`. Losing the race is
not an error for the repair, since the next start repairs it — but it **is** something the
connect path has to report, because nothing runs it again on its own: see `GlobalEntryOutcome`.
And **`spliceCodexTables` lives in `mcpRepair.ts`** so the connect path and the repair path
share one implementation: two copies would be two chances to write TOML that does not parse.

**What is reported and deliberately not repaired.** Two things, for the same reason in both
cases — the file is not ours and a wrong guess breaks something that works:

- **Local-scope entries in `~/.claude.json`.** `Check Connection` now reads that file and names
  them, with `claude mcp remove <name> --scope local`. It is Claude Code's own config, holding
  its credentials and history; a lost update from us would cost far more than the stale entry.
  Without this the check was blind to the one entry that Connect cannot fix.
- **Codex entries that look like ours by name but carry another token** (`codexStrangers`).
  One of those may be another window's *live* entry.

### Pruning the entries of projects that no longer exist

The global `~/.codex/config.toml` only ever grew. Its entries are named per project
(`ai-browser-<slug>-<sha1[0:6]>`) and nothing removed one, so every project that was deleted or
moved left one behind for good — and `Check Connection` could do no better than list them and
ask the user to run `codex mcp remove` by hand, because "looks like ours by name" is all
`codexStrangers` can prove.

**The missing piece was in `globalState` the whole time.** It is shared across every window of
this extension, and `_workspaceToken` stores each token under `mcp.token:<folderUri>` — so
`Memento.keys()` yields every folder this extension has ever served on this machine, with its
token. That turns "looks like ours" into two provable facts at once: *this entry carries a token
we minted* and *the folder it was minted for is gone*. Only then is a deletion safe, and
`missingWorkspaceTokens` in [src/mcp/mcpSetup.ts](../../src/mcp/mcpSetup.ts) is where the proof is assembled.

**When it runs, precisely** — and this paragraph has now been wrong twice, in opposite
directions, so read it against the code rather than trusting it. The verdict has **two halves
that run in different places, and that split is the whole point**:

- `missingWorkspaceTokens` — the *survey* — stats the filesystem, so it runs **outside every lock**.
  It is handed to `repairConfigs` as a function rather than a result, and never called while a
  lock is held. (It does run after the two project configs have been repaired, each under and
  then out of its own lock — the invariant is "not while holding one", not "first".)
- `stillMissing` — the *confirmation* — re-reads `mcp.seen:` / `mcp.pruned:` from `globalState` and
  touches no file, so it runs **inside the config lock**, immediately before the rewrite.

Neither may move. Passing a resolved set instead of the pair is item 99: a verdict that travels
across the lock deletes the entry of a workspace that came back in the meantime. Running the
*survey* under the lock is the mirror mistake, item 104: it can cost `2 * statTimeoutMs` for one
stalled mount while `withLock` gives up after `attempts * retryMs` — one second — so every other
window skips `~/.codex/config.toml` entirely and reports `complete: false`. No port repair and no
completion markers, for all of them, on exactly the session restore the lock exists for.

`_apply` runs at activation *and* again on every `aiBrowser.mcp.enabled` / `aiBrowser.mcp.port`
change ([extension.ts](../../src/extension.ts)), so an unattended deletion runs more often than "once
at startup" suggests.

It is the one thing in the repair that deletes rather than corrects, and everything about it
follows from that:

- **A missing folder does not prove its token is unused, and that gap would have deleted a live
  server's entry.** The MCP server authorizes by token alone; it holds its token and port in
  memory, and nothing subscribes to `onDidChangeWorkspaceFolders` — so a window whose folder is
  deleted, or merely **renamed**, keeps listening and keeps answering. Another window starting in
  that moment saw only "folder gone". So each window stamps `mcp.seen:<folderUri>` at activation
  and on an hourly tick (`markWorkspaceAlive`), and a token is prunable only once nobody has
  stamped it for `seenGraceMs` — **seven days**, chosen long on purpose: these entries accumulate
  over months, so waiting costs nothing, while a few hours would be betting against an extension
  host that was merely suspended. A workspace with **no** stamp at all — one from before the
  heartbeat existed, which is exactly where a live window running an older build hides — is not
  evidence of removal: its grace period is seeded on first sight and it is left alone that round.
  **One consequence to expect on upgrade:** the first window to run this build seeds every
  historical workspace on the machine, so nothing at all is pruned for the first seven days. That
  is the seeding rule working rather than a failure, but the section's opening — "only ever grew"
  — does not lead a reader to expect it.
  The stamp is dropped when the marker is recorded, but **the token is not** — see the completion marker
  bullet below, and item 97. An earlier draft of this sentence said the two were forgotten
  together; that was the pre-completion marker design, and left standing it reads as a rule to uphold,
  pointing a maintainer straight back at the failure item 97 exists to prevent.
- **The project's own `.codex/config.toml` is repaired but never pruned**, and the asymmetry with
  the global file is deliberate. Pruning exists for `~/.codex/config.toml`, which is named per
  project and only ever grew. A project config has one entry, lives inside the folder, is
  routinely committed — and *travels with the folder*, so after a move or a re-clone its entry
  still carries the token minted for the old path. Pruning there deleted a line from a
  version-controlled file of a live project and announced that the project no longer existed. An
  entry that can no longer be placed is what `staleToken` in `Check Connection` is for. The
  sibling `.mcp.json` is left alone in the same situation, and the two now agree.

- **The file surgery and the filesystem question are separate, deliberately.**
  `codexRetiredTables` / `removeCodexTables` in [src/mcp/mcpRepair.ts](../../src/mcp/mcpRepair.ts) only ask which
  tables carry which token, through `codexOurTables` — the *same* predicate the repair uses, so
  a table can never be pruned by one ownership rule and rewritten by another. That keeps them in
  the leaf module `npm test` loads directly, which is why the surgery is tested and the stat
  calls are not.
- **Prune first, repair second, in one locked read-modify-write.** Both are expressed as line
  ranges over the same text, so a repair that ran on the pre-prune text would edit lines that
  have moved. Doing them in one `apply` also keeps it to a single locked pass per file; two
  passes would be two chances to interleave with the window next door.
- **A file rewritten only to drop a stale entry is not reported as a port fix.** `Rewrite.repaired`
  is separate from `Rewrite.changed` for exactly that — otherwise the window announces it
  updated a port it never touched.
- **Nothing counts as missing but a proof, and there are two of them.** `presence()` answers
  `present` / `missing` / `unknown`, and only a clean `FileNotFound` is `missing`. Collapsing
  that to a boolean — a bare `catch { return false }` — is how a live project gets deleted:
  `NoPermissions` (macOS gates `~/Documents` and `~/Desktop` behind TCC), a transient I/O error,
  a provider that cannot reach its store and a stalled mount all fail the same way, and every one
  of them happens to a folder that is very much there. The second proof is **the parent directory
  reading `present`**, which is what an unmounted volume or an unreachable share fails — the whole
  branch is absent, not the project — and without it the first window opened with an external
  drive detached would delete the config of every project on it. The two are independent: the
  parent guard says nothing about an error landing on the folder itself while its parent reads
  fine, which is exactly the shape of a permission failure. **Stated precisely, because it is one
  directory level more optimistic than it sounds:** it catches an unmounted volume only where the
  mount point itself disappears (macOS removes `/Volumes/X` on eject) or the project sits below
  the first level. A Linux mount point that survives unmounting as an empty directory leaves a
  project *directly* inside it reading `missing` with a `present` parent. The heartbeat grace
  period **defers** that case rather than covering it: a drive plugged in monthly, or a share
  mounted for one project a quarter, is unstamped for far longer than a week, which is the normal
  lifetime of removable storage rather than an edge case. What bounds it is the completion marker — the
  token survives, so the cost is one `Connect Codex` — and the honest statement is that a
  long-unmounted project can lose its entry and be told it "no longer exists". A laptop suspended
  for longer than a week has the same open tail: the heartbeat cannot tick while it is asleep, so
  a window whose folder was deleted before the suspend can be pruned by whichever window wakes
  first. Both are bounded the same way and neither is closed.
- **Every other state keeps the entry**, and that asymmetry is deliberate: a missed entry is
  tidied on a later start, a wrongly deleted one costs somebody a reconnect. A dangling symlink is
  safe from both sides — VS Code's disk provider resolves one to `SymbolicLink | Unknown` and
  returns it rather than throwing, so it reads as `present`, and a provider that throws instead
  lands on `unknown`. The other exclusions are a folder that is still there (this window's
  included), the `no-folder` token, which never named a folder, and a non-`file` URI, where the
  extension host answering is on a different machine from the folder.
- **Each `stat` is bounded** (`statTimeoutMs`), and the scan runs them in parallel. The list is
  every folder ever opened, and `workspace.fs.stat` has no timeout of its own, so one mount that
  has stopped answering would otherwise hold the whole repair behind it — the same failure shape
  as an unbounded CDP call inside a transition. A timeout answers `unknown`, so it keeps the entry.
- **"Absent" and "could not be read" are different answers here too** (`readConfig`). `readText`
  maps every failure to `undefined`, which is right for a caller that only wants the contents and
  wrong for this one: `apply` read it as "no such file", so a run that never looked inside an
  existing `~/.codex/config.toml` reported itself **complete**, the retired token was forgotten, and
  the entry it identified stayed in a file nothing could ever recognise it in again — the exact
  harm `complete` exists to prevent, entered from the one direction it did not cover. Same rule
  as `presence()`: only a clean `FileNotFound` is absence.
- **A pruned workspace is *marked as handled*, never forgotten** (`handledKeyPrefix`), and the difference
  is the sharpest thing here. Deleting `mcp.token:<folderUri>` looked like the obvious way to stop
  the scan growing without bound — and it removes the workspace's identity, which the comment on
  `_workspaceToken` forbids in as many words: *never regenerate it for an existing workspace*. A
  folder can come back at the same URI — `git worktree remove` then `add`, a restore from the
  Trash, a re-clone into the same directory — and **`.mcp.json` is designed to be committed**, so
  the re-clone brings it back carrying the old token. Regenerate, and `repairClaudeJson` matches
  by token and can no longer see that entry to correct it: every call 401s, the assistant reports
  no tools, and nothing in the extension can repair it. The blast radius was wider than the
  feature, too — the key went for every missing candidate whether or not a Codex table was ever
  found, so somebody who only uses Claude Code and has no `~/.codex/config.toml` at all lost their
  token. So the token stays, a marker records the folder, the scan skips it, and
  `markWorkspaceAlive` clears the marker the moment a window serves that folder again. **The marker
  bounds only what it marks**, which an earlier draft of this bullet overstated as solving the
  unbounded scan outright: a folder that still exists and has simply not been opened for a while
  never gets one, so it is stat'd again on every run for the life of the machine. That is a few
  hundred parallel, individually capped `stat` calls on a long project history — cheap rather
  than free, and not the bound the sentence used to promise.
- **The marker is laid only after a *complete* repair.** The ordering is the load-bearing half — a
  run that lost a lock, could not read a config that exists, or **declined to rewrite one**, may
  not have reached the entry the token identifies, and recording a completion marker first takes it out of the scan
  while it is still there. `RepairReport.complete` exists for this; it replaced `lockBusy`, which
  was written and never read. That last clause was missing for a revision: the refusals of item
  105 were added without extending `complete`, so a run that deliberately left the entries in
  place still called itself complete, the marker was recorded — and since only `markWorkspaceAlive`
  clears a marker, and that needs a window *serving* the folder, the entries could never be looked
  at again even after the user repaired their TOML. A refusal now reports itself, `Prune.refused`
  → `Rewrite.refused` → `complete`.

  **And those flags are scoped to `~/.codex/config.toml` alone**, which is the second half and was
  missing for a revision. `complete` gates nothing but this marker, and only the global file can
  hold a pruned entry — so sharing one set of flags across all three configs meant the *project*
  `.codex/config.toml`, rewritten with an empty prune set, could block the marker for ever with an
  unterminated value of its own. That file is committed and travels with the project, so it stays
  broken, and the folders the global prune really had cleaned were re-stat'd on every activation
  for the life of the machine. See item 112.
- **`codexRetiredTables` refuses our own token as well**, although `missingWorkspaceTokens` already
  does. It is the function that deletes, the parameter is **required** so it cannot be omitted by
  accident, and a caller assembling the set some other way — a future window registry, a test —
  would otherwise wipe the config of the window it is running in.
- **The cost of a deletion, stated plainly:** `repairConfigs` never *creates* an entry, so a
  pruned project does not get one back by being reopened — the user presses `Connect Codex`
  there once. That is the whole price, and it is why the bar for "provably gone" is set where it
  is rather than at "the port does not answer", which is also true of every window that is simply
  closed.
- **What `codexStrangers` still reports is several groups, and the message must not collapse
  them.** It compares against *this window's* token only, so the list holds entries of other
  **live** projects and windows (tokens this machine did mint, folders still there); entries
  carrying a token it never minted, from a config synced off another machine or one predating a
  `globalState` reset; and stale entries the prune deliberately did not touch — a folder deleted
  together with its parent, a document it refused to rewrite, a window still inside its grace
  period. Two wordings have over-claimed here in opposite directions: "cannot be matched to a
  project on this machine" is false for the first group and invites removing a working
  neighbour's server, and "cleaned up on its own after a week" is false for the second and third
  and sends the user off to wait instead of running the one command that works. All of them are
  left alone, and the text says only what is known — the token is not this window's.

**Four ways the repair itself corrupted a config, all found by review and all now tested.**
Each one is the kind that only fires on somebody else's config, which is exactly why they are
worth writing down:

- **The rename can collide.** Our token in a `tab-browser` table while an `ai-browser` table
  belongs to someone else: renaming ours produces two `[mcp_servers.ai-browser]` headers, which
  is TOML that does not parse — every MCP server the user has, gone, unattended, at window
  start. The `.mcp.json` version of the same mistake silently *overwrote* the stranger. When
  the target name is taken by something that is not ours, the entry keeps the name it has.
- **A value can span lines.** A triple-quoted `url` and an `enabled_tools = [` both continue
  onto the next line, and replacing only the key's first line strands the continuation and its
  closing delimiter as garbage. `CodexEntry` gained `valueEndLines` for this, and every value
  edit replaces the whole range.
- **Not every sub-table of ours is ours to delete.** Dropping `<name>.http_headers` is right —
  we replace it with the inline form — but the same condition was eating
  `<name>.env_http_headers`, which is the user's.
- **Two lock names for one file is the same as no lock.** The connect path and the repair path
  write the same `~/.codex/config.toml`; they now derive the lock name from the URI
  (`configLockName`) so they take the same one. Every repaired file is locked, not just the
  global one — two windows on the *same folder* share a token and hold different ports, so both
  recognise the same entry as theirs. The lock does not decide which wins (the last start does,
  and either port authenticates, since the token is the same) but it keeps the two
  read-modify-writes from interleaving.

**The ownership rule is deliberately written twice**, in `codexOurTables` and in
`codexEntryCarriesToken`. Both are leaf modules that `npm test` loads directly, so neither may
take a relative value import of the other — the constraint under
[Recipe for the next feature](browser-toolbar.md#recipe-for-the-next-feature). Duplication here is a real hazard:
the two versions had drifted, so the same entry could be silently rewritten by the repair and
reported by the check as a stranger to delete. A test in
[src/mcp/mcpRepair.test.ts](../../src/mcp/mcpRepair.test.ts) asserts the two agree on a table of cases; add
to it rather than trusting that they still match.

**`server.url` must be captured before the first await.** It is a getter over the live port, so
it goes `undefined` the moment the server is disposed — a setting toggled, a window closing —
and a repair can be sitting on a lock when that happens. Reading it afterwards wrote an empty
`url` into the user's config.

**The repair may only ever *narrow* what it changes, and three more ways it did not.** Found by
review after the first round, and each is the same mistake seen from a different angle — a
rewrite that was broader than the thing being corrected:

- **A sub-table has to follow its parent across a rename.** Migrating `tab-browser` to
  `ai-browser` left `[mcp_servers.tab-browser.env_http_headers]` behind, and TOML then
  *recreates* `mcp_servers.tab-browser` from it — so the settings are lost to the real server
  and a second, urlless one appears in their place. Every sub-table of ours is renamed with the
  table it belongs to.
- **`http_headers` is merged, not replaced.** Writing
  `{ Authorization = "Bearer …" }` over the whole inline table deleted an `X-Org` the user had
  added, on every start, even when the URL was already right. Only the authorization is ours to
  set. `parseInlineTable` / `mergeAuthorization` do exactly as much inline-table handling as
  that needs — the same reasoning as the mini TOML parser next door.
- **A header *sub-table* is now kept and edited, not flattened into the inline form.** The
  conversion was lossy for the same reason. The one case where it still goes is a sub-table
  sitting *beside* an inline `http_headers` — two sets of headers on one server is ambiguous,
  so its keys are folded into the inline table and it is removed.

A scenario deliberately out of scope: an entry whose *token* is stale is not ours to recognise
at all, so repair cannot touch it. That is what `staleToken` in the check is for.

**And `Check Connection` gained a state it was missing.** `wrongPort` — our token, a moved port
— used to be reported as `otherServer`. The old test suite even encoded the mistake: its "a
different port is another server" fixture used `…:49999/mcp/abc123`, which carries the token
under test, so it was asserting the wrong answer for our own entry. It is now two tests.

### Lifecycle

[src/mcp/mcpLifecycle.ts](../../src/mcp/mcpLifecycle.ts) keeps the server's disposables **apart from
`context.subscriptions`**: switching the setting off must give the port back without tearing
down the extension. Restarts are serialised through a promise chain, or two setting changes in
a row race for the same port. Commands are registered unconditionally and go through
`withServer`, which explains why there is nothing to connect — better than "command not found".

**The repair has a chain of its own** (`_repairs`), separate from `_chain`. Activation must not
wait on a filesystem survey, so `_apply` does not await the repair — which allowed two repairs to
be in flight at once, with the file lock alone deciding which landed last. The generation check
under the lock is the last word before a write and is still not enough on its own: an older repair
can take the lock before the generation moves, pass its check, and be inside `writeText` when the
newer run arrives to find the lock held and give up after its one second. Chaining the repairs
makes the newest always write last. See item 117.

### Not built yet

**A window registry and cross-window routing.** Repair fixes a config at the next window start;
routing would make a wrong port not matter at all — a window receiving a valid token that is
not its own would look the owner up in a registry (`~/.ai-browser/windows.json`: token, port,
folder, pid) and proxy the call there. It also upholds rule 3 of the security model better than
the 401 does, since project A's config would then always reach project A's window rather than
merely failing to reach anyone else's. Not built because repair covers the same ground without
a new HTTP hop, a shared registry file to keep pruned, or a story for a window closing
mid-call.

**Assigning a tab to one conversation rather than to an assistant.** The registry takes
session-scoped targets and resolves them above the assistant, so the mechanism is in place and
tested; nothing in the UI writes one. What is missing is not code but *identity*: an
`Mcp-Session-Id` changes on every restart, and MCP carries no name or working directory, so two
Claude conversations can only be told apart by "called 5s ago" — a row a user would have to
correlate by timing. Worth building when someone actually runs two conversations of the same
assistant on two pages; a rule for inheriting a left-over session assignment (the newest
session of that kind takes it over) would have to come with it, or every restart would strand
one.

**A stdio bridge, which would remove the token from the repository.** `.mcp.json` is designed
to be committed and shared with a team, and we write a bearer token into it. The harm is
bounded — loopback only, and worthless on another machine — but so is the entry: a colleague
who clones the repository gets an MCP server that can never work for them and fails on every
Claude Code start. The real fix is to put a *command* in the config instead of a URL and have
the bridge resolve port and token from the registry at session start. That removes port drift
and the token from git in one move, and it is a bigger change than everything above put
together, so it is recorded rather than done.

**Plain-text hand-over** — `claude-vscode.editor.open(undefined, prompt)` opens a new Claude Code
conversation with a prompt, but Codex has no equivalent, so reports go as files for both.
