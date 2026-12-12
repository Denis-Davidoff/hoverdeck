---
paths:
  - "src/chat/*Agent.ts"
  - "src/chat/*Protocol.ts"
  - "src/chat/agent*.ts"
  - "src/chat/agents.ts"
  - "src/chat/openrouter*.ts"
  - "src/chat/acp*.ts"
  - "scripts/test-*.mjs"
---

# HoverDeck reference: The agents behind the chat: protocols and CLIs

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The two protocols — measured, not documented

Neither protocol is public. Everything below was read from live CLIs — Claude Code 2.1.301 and
codex-cli 0.145.0, on 2026-10-16 — and everything that interprets their output is in
[src/chat/agentProtocol.ts](../../src/chat/agentProtocol.ts), a leaf module under test. **The tests run on recorded
samples of those answers, so they guard the readers against our own edits, not against a CLI
release** — a field a new CLI renames still passes `npm test` and shows up as an empty dropdown.
After an update of either CLI, re-measure (the probes under "Verified how" are the recipe) and
refresh the samples.

| | Claude Code | Codex |
|---|---|---|
| launch | `claude -p --input-format stream-json --output-format stream-json --verbose --include-partial-messages` | `codex app-server` |
| shape | one process per conversation; a turn is `{type:'user', message}` on stdin | one process per window, a `thread` per conversation, JSON-RPC 2.0 |
| side channel | `control_request` / `control_response`, correlated by `request_id` | ordinary requests |
| models | `initialize` → `models[]`: `value`, `displayName`, `supportsEffort`, `supportedEffortLevels` | `model/list` → `supportedReasoningEfforts[]`, `defaultReasoningEffort`, `isDefault`, `hidden` |
| plan usage | `get_usage` → `rate_limits.limits[]` (`percent` 0–100, `resets_at` ISO), `subscription_type` | `account/rateLimits/read` → `primary` / `secondary` (`usedPercent`, `windowDurationMins`, `resetsAt` in seconds) |
| live usage | a `rate_limit_event` after a turn's first model request — not before it, and not on every turn | `account/rateLimits/updated`, a sparse update |
| text | `stream_event` / `content_block_delta` / `text_delta` | `item/agentMessage/delta` |
| tokens | `result.usage`, **per turn** | `thread/tokenUsage/updated.total`, **for the thread** |
| model / effort | launch flags `--model`, `--effort` | parameters of each `turn/start` |
| more input mid-turn | another user line — taken into the turn, or answered by a turn of its own; see the queue below | `turn/steer` with `expectedTurnId` |
| stop | `control_request` `interrupt` | `turn/interrupt` |
| resume | `--resume <session_id>` | `thread/resume` |
| context in use | the main agent's `assistant` message `usage`: input + both cache halves + output | `thread/tokenUsage/updated.last.totalTokens` |
| context window | `result.modelUsage[<model>].contextWindow` | `thread/tokenUsage/updated.modelContextWindow` |
| compacting | the message `/compact`; `system` `compact_boundary` reports it | `thread/compact/start`, run as a turn with a `contextCompaction` item |

Each of these cost a measurement and each would be wrong if guessed:

- **`result.total_cost_usd` is for the whole process, the tokens are for the turn.** Two equal
  turns in one process reported cost 0.0018 then 0.0037, and the same token counts each time.
  `ClaudeSession` turns the cost into a per-turn difference. **A process started with
  `--resume` does not count from zero**: it restores the session's cost ledger from the
  transcript (measured: its first turn reported 0.0039 where the turn cost about 0.0018, even
  after the previous process was ended with SIGTERM). So a resumed process's baseline is the
  session's cost so far — passed in as `priorCostUsd` for a chat reopened from the history — and a
  figure below the baseline, a ledger that was not restored, is taken as the turn's own.
- **`rate_limit_event` reports `utilization` as a fraction, `get_usage` as a percentage** — 0.06
  against 6 for the same window. Read with one scale for both and every bar is 0% or 600%.
- **Text comes from the deltas only.** With `--include-partial-messages` the complete
  `assistant` message repeats the same text; it is read only for its `tool_use` blocks.
  A sub-agent's stream carries `parent_tool_use_id` and is not the reply.
- **`initialize` is not needed before a turn**, but it is how the model list is had without
  spending one, so detection runs a short-lived process that sends `initialize` and exits.
- **A model or effort change restarts Claude with `--resume`, and the conversation survives.**
  Measured: a session told to remember a word on Haiku answered it after a switch to Sonnet 5,
  under the same session id. The restart waits for the turn to end; a change made mid-turn takes
  effect at the next message.
- **A thread another Codex holds cannot be resumed**: `thread/resume` fails with "thread … already has an active writer" while, say, `codex resume` in a terminal has it open. `CodexSession._thread` then calls `thread/fork` (same settings), switches the chat to the copy's id (a `session` event) and says so in a notice. **Not measured end to end**: the error text is from a user report; the fork's shape is from the 0.162 schema.
- **Codex's `turn/start` answers before the turn ends**; the end is `turn/completed` with
  `status` `completed` / `failed` / `interrupted`. Stop took about 15 ms on both agents.
- **Codex's own schema can be generated from the installed binary:**
  `codex app-server generate-json-schema --out <dir>`. Read it before guessing a field — it is
  how the shapes above were found, including `item/tool/call` and `dynamicTools`, which are how
  our browser tools will reach Codex without MCP.
- **Tool calls and their results are separate messages, matched by id.** Claude: a `tool_use`
  block in an `assistant` message, then a `tool_result` block with the same `tool_use_id` in a
  `user` message (`is_error` for a failure). A failed Bash result's text starts with Claude
  Code's own `Exit code N` line, which is taken off into the exit code. Codex: `item/started`,
  then `item/commandExecution/outputDelta` while it runs, then `item/completed` with
  `aggregatedOutput`, `exitCode` and `status` (`completed` / `failed` / `declined`).
- **A Codex `fileChange` of kind `add` or `delete` may carry the file's content, not a patch.**
  Codex's own session log keeps an added file as `content`; read as a diff, unmarked lines are
  context, so the card showed a new file as unchanged (`+0`) and its diff tab as two equal sides.
  `changeDiff` marks every line `+` (add) or `-` (delete) — but only when the text does not
  already read as a unified diff (`@@`, `diff --git`, `---`), so a patch is left alone. **Not
  measured against the app-server's own `add` yet**; re-measure with a turn that creates a file.
- **Codex reports a command wrapped in its shell** — `/bin/zsh -lc 'echo hi && cat a.txt'` — and
  `unwrapShell` takes the wrapper off. It also sends `commandActions` (`read` with a name,
  `listFiles`, `search`), which become the row's summary ("Listed files, Read a.txt").
- **Each Codex `agentMessage` item is its own block.** A turn sends a short commentary ("I'll run
  both commands…") and then the final answer as two items; run together they read as one
  sentence. `item/started` for an agent message is a `textBreak`; for Claude a new `text`
  content block is.
- **Reasoning is off unless asked for, on both.** Claude streams no `thinking` block at all
  without `--thinking-display summarized` (measured on Sonnet 5.5, and on Haiku 4.5, which has
  no adaptive thinking and still takes the flag); then it arrives as `thinking_delta`. Codex sends
  an empty `reasoning` item unless `turn/start` carries `summary: 'auto'`; then it streams
  `item/reasoning/summaryTextDelta`, a new `summaryPartAdded` index being a new paragraph.
- **Claude's usage method is marked as unstable by Claude Code itself** — its SDK names it
  `usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET`. `claudeUsage` reads two shapes and
  reports an error rather than throwing on a third.

### Gemini CLI over ACP

The third agent. **Driven over ACP, the Agent Client Protocol: `gemini --acp`**, JSON-RPC 2.0
one object per line — the protocol Zed and the other ACP clients use. The readers are the
*gemini* section of `agentProtocol.ts` (under test, on samples recorded from gemini-cli 0.64.0
on 2026-10-20), the process and the session [src/chat/geminiAgent.ts](../../src/chat/geminiAgent.ts).
Verified end to end against the real CLI through the compiled backend and a stubbed `vscode`:
detection (~450 ms), a turn calling an injected MCP server and a shell command, a message queued
behind a turn, Stop mid-reply, Stop during the start, a conversation reopened with
`session/load`, a denied command — and no `gemini` process left after any of them.

**Not the "Gemini CLI Companion" extension.** `Google.gemini-cli-vscode-ide-companion` is no
chat and carries no CLI: it runs a loopback MCP server through which a `gemini` started in a
terminal sees the open files and shows diffs. It registers no command another extension could
hand a file to, so there is no "Add Element to Gemini" — the chat is the only way in. It is
also why `extensionIds.gemini` in `agentBinary.ts` is `undefined`.

| | Gemini CLI |
|---|---|
| launch | `gemini --acp [--skip-trust]`, env `GEMINI_CLI_NO_RELAUNCH=true`, the binary's folder first on `PATH` |
| shape | one process per conversation; `initialize`, then `session/new { cwd, mcpServers }` or `session/load { sessionId, cwd, mcpServers }`, then `session/prompt` per turn |
| models | `session/new` → `models.availableModels[{ modelId, name, description }]`, `currentModelId` (`auto`); **no efforts** over ACP |
| model change | `session/set_model` on the live session, no restart |
| text / thinking | `session/update`: `agent_message_chunk`, `agent_thought_chunk` (a whole thought, `**Subject**\nbody`) |
| tools | `tool_call` (`kind` read / edit / execute / search / fetch / other, `title`, `locations`, `content` with `{ type: 'diff', path, oldText, newText }`), then `tool_call_update` |
| approval | request `session/request_permission { toolCall, options }`, answered `{ outcome: { outcome: 'selected', optionId } }` |
| tokens | `session/prompt`'s answer: `usage { inputTokens, cachedReadTokens, outputTokens, thoughtTokens }`, **per turn** |
| context | `usage_update { used, size }` after each request |
| commands | `available_commands_update`, right after `session/new`: six built-ins |
| stop | notification `session/cancel`; the prompt answers `stopReason: 'cancelled'` |
| plan usage | none over ACP — the `U` popup says so |

Each of these cost a measurement:

- **`gemini` relaunches itself, and both processes ignore SIGTERM.** The npm binary starts a
  child `node --max-old-space-size=…`, and a SIGTERM to the one spawned left both running
  (measured). `GEMINI_CLI_NO_RELAUNCH=true` keeps it to one process, which SIGTERM ends;
  closing stdin ends it too (`JsonLineProcess.endInput`), which is what `dispose` does first.
- **The npm install is a `#!/usr/bin/env node` script**, and VS Code started from the Dock has
  no nvm `node` on its `PATH`. The binary's folder goes first on `PATH` for the chat's process
  and for `--version` (in `agentBinary.ts`, for every agent — harmless for native binaries), and
  the search looks in each `~/.nvm/versions/node/*/bin` and `~/.npm-global/bin`. Checked with
  `PATH=/usr/bin:/bin`: found, version read.
- **A second `session/prompt` during a turn aborts the first** (read in its source:
  `pendingPrompt?.abort()`), so there is no steering. A message sent while Gemini works waits in
  `GeminiSession._queue` and goes as a turn of its own the moment the running one ends,
  announced with `autoTurn` — the shape `ChatTab` already has for Claude Code's messages
  answered by a turn of their own, so a Gemini mid-turn message takes the `_waiting` path. It
  never takes the *tool-boundary* flush, which is Claude Code's alone: Gemini never folds a
  message into a running turn. Stop ends the running turn only; the queue still goes, as for
  Claude Code.
- **In a folder Gemini does not trust, the MCP servers handed to `session/new` are never
  connected** — measured: no request reached the server, and the model answered that the tool
  did not exist. Its project settings, commands and hooks are not loaded there either.
  So trust is decided per process, and there are three answers (`Trust` in `geminiAgent.ts`):
  - **a folder the user picked** — `--skip-trust`, trusted for that process only. Picking it is
    the consent, as it is for Claude Code; every feature works at once, nothing is asked, and
    Gemini's own registry is not written.
  - **a repository fetched from GitHub and not trusted yet** — trust **forbidden** with
    `GEMINI_CLI_TRUST_WORKSPACE=false`, which Gemini reads before its registry. Leaving the flag
    out was not enough, and that was a hole: the clone sits under the home directory, and a home
    trusted in Gemini covers it, so its hooks loaded. Measured after the fix: a held-back session
    in a folder Gemini trusts connected no MCP server. The tab says so once (`_warnedUntrusted`);
    the folder button's "Trust this repository's settings…" restarts the session
    (`restartSession` covers Gemini — trust is decided at the process's start).
  - **Gemini's own verdict** — only for `geminiTrustsFolder` (below).
- **Detection's probe forbids trust** too, so listing models loads nothing of the folder's own
  configuration. `session/new` answers the models without a prompt, so detection costs nothing.
- **Whether Gemini trusts a folder is asked of Gemini** (`geminiTrustsFolder`): ACP has no such
  question, but `session/set_mode` to `autoEdit` is refused in an untrusted folder with
  "Cannot enable privileged approval modes in an untrusted folder" (`error.data.details`), and
  accepted in a trusted one — measured both ways, ~450 ms, no prompt, the mode put back to
  `default`. Its rules — a parent's entry, VS Code's workspace trust when the companion is
  connected, the environment — are Gemini's to apply, so nothing of them is re-implemented.
- **Signed out is `session/new` refused with JSON-RPC -32000** ("Gemini API key is missing or
  not configured", measured with an empty `HOME`). The CLI keeps an API key it was given in the
  OS keychain, so a missing `GEMINI_API_KEY` in the environment does not mean signed out.
- **A shell command's output is never sent**: `run_shell_command` completes with empty
  `content`, and the `content` it starts with is `[current working directory …] (description)`,
  which becomes the row's summary, not its output. A failed command's text is the reason
  ("… was canceled by the user"), and is shown.
- **A read's `title` is a path relative to the extension host's directory**
  (`../../private/tmp/…`), so the row names `locations[0].path` instead.
- **An edit carries whole files** (`oldText` / `newText`, `null` for a new file); `geminiDiff`
  turns each into one unified hunk — shared lines at both ends left out — for the card's counts
  and for `diffSides`.
- **An MCP call is told by its kind and its call id, never by its title alone**
  (`geminiMcpCall`). The title is what the model can write: a shell command is titled by the
  command and an MCP tool with a `command` argument by that, so `rm -rf ~ # (ai-browser MCP
  Server)` once read as the browser and skipped Terminal's rule (breaks-silently #511). An MCP
  tool is `kind: 'other'` and its id is `<registered name>__call_<n>` (or `<name>-<ms>-<n>`)
  with the name `mcp_<server>_<tool>`, which only Gemini writes. The title then splits that
  name, and only when it agrees with it: `<tool> (<server> MCP Server)` with no arguments,
  `<tool>(<args>)` with them, the server being what the id leaves; our own tools are
  recognised by their `browser_` / `editor_` names. A name that cannot be split is asked under
  Other tools. `ai-browser` is the AI Browser category, as for the other two.
- **There is no "deny and go on"**: Reject (`cancel`) and the request's `cancelled` outcome both
  reach the model as the tool cancelled by the user, and the turn carries on (measured). Allow
  is always `proceed_once`, never an "always" option: the approval menu keeps that choice.
- **Stop answers the open questions itself.** ACP leaves it to the client to answer pending
  permission requests as `cancelled` after `session/cancel`; without it the turn waited on them
  (measured: a Stop with a question open never ended).
- **`session/load` replays the conversation as updates**, which the chat already has, so they
  are dropped while it runs (`_replaying`). A session Gemini no longer has starts a new one with
  a notice rather than refusing the message.
- **Commands**: over ACP, Gemini 0.64 handles only its built-ins; custom `.toml` commands and
  skills are not (read in its source), so the palette lists the top-level built-ins and leaves
  out `/restore`, which resets the conversation under a chat that does not know.
- **Gemini is an MCP client kind of its own** (`ClientKind` `gemini`): it introduces itself
  as `gemini-cli-mcp-client` (measured on a real session; `gemini mcp list` says
  `mcp-test-client`, which stays `other`). So "Share Tab with Gemini CLI" binds both a `gemini`
  in a terminal and the chat's own Gemini, and a tab given to Claude Code or Codex binds neither.
  Its share glyph is never written into a page, so it is kept out of `stripMarker`'s set.
- **Not built for Gemini**: commit messages, branch names and titles (`generateCommitMessage`,
  `generateTitle` — Chat Settings does not offer it, and **Auto** on a Gemini tab runs them on
  Claude Code or Codex instead: `featureAgent` in `featureAi.ts`, shared by host and view, so the
  button names the agent that will run — breaks-silently #513), compacting (`/compress` is not handled
  over ACP, so the pie is not clickable), `--add-dir` references (`readDirs` is ignored), the
  element hand-over (no command to take one, see above) and "Copy Recording Prompt" for it.

#### When Gemini fails, the chat says what to do

Every failure reaches the user as a sentence with a next step, and each one was produced
against the real CLI (gemini-cli 0.64) through the compiled backend:

| Failure | How it arrives | What the chat says |
|---|---|---|
| not signed in | `session/new` → -32000 "Gemini API key is missing…" (empty `HOME`) | not signed in; sign in with **Open Gemini CLI in Terminal**, then Refresh Agents / send again |
| unknown or unavailable model | `session/set_model` accepts anything; the prompt fails with **500** "models/… is not found" | this model is not available to your account; pick another |
| rate limit or quota | the prompt fails with **429**, always as "Rate limit exceeded. Try again later." — `acpSession.ts` rewrites every 429, the day's quota (`TerminalQuotaError`) included | wait and send again; if it keeps failing the day's quota may be spent, pick another model |
| model quota used up | *read in 0.64, not produced*: a 499 / 503 whose text matches Gemini's own `TerminalQuotaError` test (`exhausted your capacity`, `capacity exceeded`, `MODEL_CAPACITY_EXHAUSTED`), often with "Your quota will reset after …" | the quota for this model is used up (until it resets after …); pick another model |
| context full | *read, not produced*: `stopReason: "max_tokens"`, which 0.64 sends for `ContextWindowWillOverflow` — **not** the output limit, as this table's code once said | the conversation no longer fits the context window; start a new chat |
| turn limit or loop | *read, not produced*: `stopReason: "max_turn_requests"`, for `MaxSessionTurns` and `LoopDetected` alike | limit reached or the model repeating itself; send again, rephrase, or another model |
| fatal exit 41 / 52 / 55 | *read, not produced*: `FatalAuthenticationError`, `FatalConfigError`, `FatalUntrustedWorkspaceError` in 0.64's core | not signed in / its settings cannot be read / the folder is not trusted — each with where to fix it |
| 401 / 403, 400, 5xx | the prompt fails with the HTTP status | refused (access) / invalid / service failed — with the next step |
| Gemini's own refusal | -32603 "Internal error", the real text in `data.details` | the details, never "Internal error" |
| no `node` for the npm script | exit 127 "env: node: No such file or directory" (`PATH=/usr/bin:/bin`) | needs Node.js 20+; install it or set `aiBrowser.chat.geminiPath` |
| process ended mid-turn | the exit, from `JsonLineProcess` (SIGKILL in the test) | Gemini CLI stopped; the next message starts it again and resumes |
| messages waiting behind that turn | `GeminiSession` queue | each refused: "Not sent: … Send it again." — shown with the message, never as sent |
| empty or blocked response | Gemini ends it as an ordinary `end_turn` (read in its source) | ended the turn without a reply; send again, rephrase, or another model |
| a model that does not answer | nothing at all: Gemini retries the request itself, up to 10 times at ~60 s each (`fetch failed sending request`, visible only with `--debug`); measured 2026-10-20 with `gemini-3.8-flash`, which Auto picks, while `gemini-3-flash-preview` answered in 8 s | after 45 s with no update (`silenceNoticeMs`): it may be retrying silently; wait, or Stop and pick a model by name |

The silent case is also said up front: **the Gemini model menu carries a note in the chart
orange** (`openMenu`'s `note`, `.menu-note`) that not every listed model may work for the
account, for reasons outside AI Browser, and to pick another if no reply comes (asked for).

`geminiErrorText` / `geminiExitText` in `agentProtocol.ts` hold the wording (tested); `userError`
in `geminiAgent.ts` routes every `RpcError` through them. **A queued message that never went
out is refused, not resolved `false`**, and `ChatTab.send` moves its waiting entry into the
conversation before the error: left in `_waiting`, the flush after the turn put it in later,
below the error, reading as sent. Connect's trust probe tells **signed out** apart too
(`GeminiFolderState`), and its modal then says to sign in in the terminal it opens; a probe that
gets no answer at all (`unknown`) still offers the terminal, where Gemini shows its own reason.

#### What Gemini Code Assist does, and what was taken from it

Google's own extension (`Google.geminicodeassist` 2.104.0, read 2026-10-21, nothing run) was
studied for ways of driving Gemini we lack. **It has no private channel**: its agent mode is
gemini-cli's **A2A server** (`@google/gemini-cli-a2a-server`, core 0.53 inside it), started with
VS Code's own node (`ELECTRON_RUN_AS_NODE=1`) and spoken to over loopback HTTP by its Go language
server `cloudcode_cli`. Its A2A commands are the same four built-ins ACP lists (`init`,
`memory`, `restore`, `extensions`); custom `.toml` commands and skills are absent on both. Its
environment variables (`GEMINI_FOLDER_TRUST`, `CHECKPOINTING`, `CUSTOM_IGNORE_FILE_PATHS` for
`.aiexclude`, `GEMINI_YOLO_MODE`, `USE_CCPA`) are read by the A2A server only — **none of them
appears in the 0.64 CLI bundle**, so setting them for `gemini --acp` does nothing. Our
`GEMINI_CLI_TRUST_WORKSPACE` stays the way. (Its `GEMINI_IPC_SECRET` is generated and never
checked by the server.)

Taken: the quota and exit-code wording, the corrected stop reasons above, and the model Auto
chose (below).

**`SURFACE` was taken and then removed** — Gemini Code Assist sets it to `vscode`, and it
looked like a telemetry label. In 0.64 it is also the User-Agent of every model request
(`createContentGenerator` → `determineSurface2`): unset, a `gemini` started from the extension
host sees `VSCODE_PID` (present in every VS Code process, checked with `ps eww`) and sends
`CloudCodeVSCode/… (aidev_client; …; proxy_client=geminicli)`; set to anything else it sends
`GeminiCLI/<version>/<model> (…; <surface>)`. The model list was the same both ways, but what
the service does differently per client is unmeasured, so the chat leaves it unset and keeps
the identity it always had. Do not add it back without measuring quotas and model access on a
real account.

**Deliberately not taken**, each for a reason found in 0.64's source:

- **Gemini's own "always" options** (`proceed_always` "Allow for this session",
  `proceed_always_tool` / `_server` for MCP). Answering one makes Gemini stop asking for that
  tool for the rest of the process, so a later change of the approval menu back to Ask or Deny
  would not reach it. The menu is the one authority; `geminiApprovalAnswer` keeps answering
  `proceed_once`.
- **Plan mode** (`session/set_mode` `plan`, offered by `session/new`). It is not "read-only":
  `plan.toml` denies every tool by default and asks about MCP tools only with a
  `readOnlyHint`, so the browser tools stop working, and it brings its own
  `enter_plan_mode` / `exit_plan_mode` workflow. Our Deny already refuses writes per category.
- **The A2A server itself**: a second package to pin, a port and a secret, an older core, and
  nothing ACP lacks but MCP server status, the tool list and `userTier`.
- **Deleting `~/.gemini/oauth_creds.json` on exit 41**, which Gemini Code Assist does: they are
  the user's own credentials.
- **Progress heartbeats on long MCP tools** (their `openFileDiff` sends `notifications/message`
  every second): our MCP server answers on one POST with no stream, so there is nothing to send
  them on.

**Worth measuring next: the IDE companion protocol.** `GEMINI_CLI_IDE_SERVER_PORT` /
`GEMINI_CLI_IDE_AUTH_TOKEN` give Gemini the open files, cursor and selection
(`ide/contextUpdate`) and an editable diff in VS Code (`openDiff` → `ide/diffAccepted` with the
user's edits) — something none of the three agents has here. In 0.64 `ideMode` comes from the
`ide.enabled` setting and is not forced off under `--acp`, but whether it works there is
unmeasured.

**What Auto chose is shown.** `session/prompt`'s answer carries `_meta.quota.model_usage`, the
model each request of the turn ran on (measured on 0.64:
`[{ model: "gemini-3-flash-preview", token_count: { input_tokens, output_tokens } }]`), and it is
the only place Auto's choice is reported. `geminiTurnEnd(result, chosen)` passes the names on
the `tokens` event only when they are not the model picked in the chat, `ChatTab` puts them on
the prompt (`UserEntry.models`) at the turn's end, and the view writes them beside "Worked for
…" (`.worked-model`). A turn on a named model shows nothing extra. The Auto case itself is not
measured: on this account Auto's pick did not answer (the silent-retry row above).

#### Connect Gemini CLI

For a `gemini` the user runs in a terminal; the chat's own Gemini is handed the server at every
start and needs none of it. `aiBrowser.connectGemini` writes the project
**`.gemini/settings.json`**: `mcpServers.ai-browser = { httpUrl, headers: { Authorization } }` —
`httpUrl` is Gemini's streamable HTTP, `url` there is SSE. Checked with `gemini mcp list`, which
reports the entry `Connected` with our header. It is in the status bar menu, the palette, and a
"Gemini CLI ▸" submenu of the dropdown (`aiBrowser.geminiMenu`, `3_assistant@2.5`: Connect,
Share Tab); not in `0_start`, which stays the two assistants most people have.

- **The Codex project writer's rules, because it is the same token in the repository**:
  refused in Restricted Mode (the checks run git), through a symlink in the workspace
  (`.gemini`, `.gemini/settings.json`, `.gemini/.gitignore`), and for a file git tracks — a team
  committing `.gemini/settings.json` would commit the token. A `.gemini/.gitignore` naming
  `settings.json` goes in first (`keepTokenOutOfGit(folder, '.gemini', 'settings.json')`,
  `ignoresFile` / `withFileRule` in `gitignoreRule.ts`, generalised from the `config.toml` ones),
  and `git check-ignore` has the last word.
- **Refused when the workspace is the home directory** (`geminiProjectIsGlobal`): there
  `.gemini/settings.json` is Gemini's *user* settings, loaded in every project, so the entry would
  hand this window's token to every `gemini` on the machine (breaks-silently #512). No `gemini mcp
  add` fallback either — at `~` its project scope is the same file — and the repair passes it over.
- **The rest of the file is kept**, every setting and every other server; it is the user's whole
  Gemini configuration for the project, not an MCP file. **A file with comments is refused**:
  Gemini reads settings with comments allowed, `JSON.parse` does not, and rebuilding such a file
  would drop them with everything around. The `gemini mcp add --scope project --transport http
  … --header "Authorization: Bearer …"` command goes on the clipboard instead (checked against
  `gemini mcp add --help`, 0.64).
- **The startup repair covers it** (`repairGeminiJson`, the `.mcp.json` repair with `httpUrl` for
  `url`): our entry is found by its token, moved to the new port, never created. `url` and
  `type` are dropped from our own entry, since a server has one address. A file with comments is
  left alone. `claudeEntryIsOurs` and `claudeEntryCarriesToken` read `httpUrl` too, and still
  agree.
- **Check Connection reports it** (`geminiClientState`) and lists Gemini among recent callers; it
  offers "Connect Gemini CLI" only for an entry that is there and wrong, not for none.
- **The step after the write is semi-automatic** (`finishGeminiConnect`). Gemini reads a
  project's settings — and connects its MCP servers — only in a folder it trusts, and only when
  it starts, so the file just written can be ignored in silence. Gemini is asked
  (`geminiTrustsFolder`, under `ProgressLocation.Window`), and the modal says what is left:
  untrusted — "Gemini CLI does not trust this folder yet…", a terminal will open, choose
  "Trust folder" there, then paste; trusted or unknown — paste, after starting `gemini` here.
  Either way one button, **Open Gemini CLI Here**, opens it.
- **The decision is made in Gemini's own trust question, never by writing its registry.** That
  question lists what the folder brings (commands, MCP servers, hooks, skills), records the
  answer in `~/.gemini/trustedFolders.json`, and restarts Gemini with them loaded (read in its
  `FolderTrustDialog`). Writing that file ourselves was the alternative and was rejected: it is
  Gemini's format (keys are normalised — the live file holds `/users/m5` lower-cased), a
  malformed one stops `gemini` starting anywhere (`FatalConfigError`), and the consent would be
  in our words instead of Gemini's.
- **The terminal runs the binary itself** (`openGeminiTerminal`: `createTerminal` with
  `shellPath` = the `gemini` found by `chooseAgentBinary`, its folder first on `PATH`), so
  nothing is typed into a shell and no path is quoted; it closes when `gemini` exits. The
  companion extension's terminal variables reach it like any terminal's. **Open Gemini CLI in
  Terminal** (`aiBrowser.openGeminiCli`, palette and the Gemini submenu) does the same on its
  own, in the window's folder; refused in a remote window, where the binary is on this machine.

### OpenRouter: an HTTP API and our own agent loop

The fifth agent (`openrouter`) is **not a CLI**: OpenRouter is an OpenAI-compatible HTTP API (`/chat/completions`
with SSE and tool calling), so the conversation loop is ours, in-process:
[src/chat/openrouterAgent.ts](../../src/chat/openrouterAgent.ts) (the backend and session, `vscode` allowed) and the leaf
[src/chat/openrouterProtocol.ts](../../src/chat/openrouterProtocol.ts) (SSE parser, chunk assembly, errors, retries, tool
mapping, message building, the model and endpoint rules; under test), with `openrouterApproval` in `agentProtocol.ts`.
The key and the models are set in **Chat Settings → OpenRouter** ([below](#openrouter-settings-the-key-the-models-the-catalogue)).
**Nothing was measured against the live service** (no key was available): the shapes follow OpenAI's format and
OpenRouter's documented differences, and the agent was run against a fake OpenAI-compatible server and a fake MCP
server on loopback — `node scripts/test-openrouter.mjs` after `npm run build-ext` (12 scenarios; it stubs `vscode`).

**What it is not: it has no shell, no file reading and no file editing.** Its tools are this window's own MCP server's —
browser, editor, chat (and terminals pinned to its conversation) — and nothing else. A task that needs the files or a
command belongs to Claude Code, Codex or Gemini. Do not add built-in shell or file tools here without a decision
about their approvals.

- **Where things live.** The key: SecretStorage `aiBrowser.openrouter.apiKey`, read through an injected accessor for each
  request and kept in no field — never in a setting, an argument, a log line, an event, a state post or the webview; the
  only place it goes is the `Authorization` header to the endpoint. The models: `globalState` `aiBrowser.openrouter.models`,
  an array of `{ id, name?, maxTokens?, temperature?, reasoning?: 'low'|'medium'|'high', tools?, images? }`, **validated on
  every read** (`readOpenRouterModels`: at most 100, a bad or repeated entry dropped, never repaired). A model with
  `reasoning` offers low/medium/high in the effort slider and sends `reasoning: { effort }`. `tools: false` sends no tools
  for that model; `images: true` is required before an image goes out as an `image_url` data URL (otherwise the text says
  an image was attached and not shown).
- **Detection** (`AgentRegistry._detectOpenRouter`) has no binary: no key is "not signed in" (the sentence the chat's
  credential-error rule recognises, with the next step), no models and a refused endpoint each say so. The backend is kept
  across detections so a Refresh does not end running conversations. The agent's pill says so; "Sign in" cannot run a CLI
  and says to store the key.
- **The endpoint** `aiBrowser.chat.openrouterEndpoint` is `application`-scoped and accepted only as https, or http on
  `localhost` / `127.x` / `::1`, with no credentials, query or fragment (`openrouterEndpoint`): the key is sent there.
- **The turn** (`OpenRouterSession._turn`): stream one completion (text and `reasoning` deltas as events, tool-call
  fragments assembled by `index`), and when the model calls tools run them and call again, **at most 25 model calls**,
  then a notice. Usage is summed over the turn into one `tokens` event (OpenRouter's `usage.cost` as `costUsd`, cached
  tokens from `prompt_tokens_details`); no context window is reported (the config does not carry one).
- **Retries are for 429 and 5xx only**, three times with 1, 2, 4 s (`Retry-After` honoured up to 30 s), and only before
  any of the stream was read. A 401 (bad key), 402 (credits), 404 (model), 403 and 400 each say what happened and the next
  step; a mid-stream `error` object is read the same way. No bytes for 90 s ends the request.
- **Stop** aborts the HTTP request (and a running tool call) through an `AbortController`. **A stop never leaves a
  `tool_call` without its answer**: the unanswered calls of that assistant message get a "Stopped by the user." result, or
  the API refuses the next request of the conversation. Messages sent mid-turn wait and go as a turn of their own,
  announced with `autoTurn`, as Gemini's do.
- **History is in memory** (`_messages`). A resumed conversation has no server session: the first send rebuilds it from the
  saved chat's prompts and replies (`entriesToMessages`, newest 400 000 characters, from a prompt on), through the injected
  `entries(ref)` — an open tab's chat first, then the history. **Tool calls are not replayed** (stored rows hold a cut copy
  of the output and a call without its result is refused by the API), so a resumed chat remembers what was said, not what
  the tools returned. The prompt being sent is already the saved chat's last entry; the unanswered trailing prompt is dropped
  from the rebuild so it is not sent twice. The `ref` is `or-<uuid>`.
- **The MCP client.** The session POSTs JSON-RPC to the window's own server (`BrowserServer` url, `Authorization: Bearer`,
  `X-AI-Browser-Chat: chatCapability(chatId)`, `Mcp-Session-Id` once issued — no `Origin`, which the server refuses):
  `initialize` (client name `ai-browser-openrouter`, classified `openrouter` by `classifyClient`, so a share to the
  OpenRouter assistant binds it), `notifications/initialized`, `tools/list`, then `tools/call`. A 404 on a known session
  starts the handshake once more (#178). With the server off the turn goes on without tools and says so.
- **Tool names are mapped, never trusted** (`mcpToolsToOpenAi`): the model gets sanitised, unique names (`[A-Za-z0-9_-]`,
  56 characters) and only those map back to the server's; a name the model invents is answered "Unknown tool" with no card
  and no server call. At most 128 tools, descriptions cut at 1 500.
- **Every tool call goes through the approval pipeline.** The session emits the same `approval` event the CLIs' requests
  become — classified by `ourToolClass`, which fails closed (`browser_*` / `editor_*` and the chat reads by name,
  `chat_*` actions as Chat control, `terminal_send` / `terminal_key` as Terminal with their one-shot grant, anything
  unlisted as Other tools) — and waits for `answer()`. Auto, Ask, Deny, the terminal grants and Always are the chat's,
  unchanged; a stop or a dispose withdraws a waiting card (`approvalDone`), a user's no is left as the chat recorded it.
- **Tool results are capped** at 20 000 code points (never inside a surrogate pair — a strict JSON reader refuses a lone
  half), with the cut said. Images in a result are not put in the tool message (text only); for a model with
  `images: true` the first four go in a user message after the results.
- **Not built:** a context window for the pie (the catalogue states `context_length`, but a configured model does not store
  it yet — the pie stays empty); titles, commit messages and compacting; the Chrome / Exchange surfaces' forms for it beyond
  the widened agent lists (the settings section is editor-only, below); a terminal tab or "continue in terminal" (no CLI).

#### Local models: Ollama, LM Studio, llama.cpp

The same agent and loop serve a server on this computer, because all three speak the OpenAI chat-completions format
(Ollama `http://localhost:11434/v1`, LM Studio `http://localhost:1234/v1`). **It is one more field on a model, not an
agent of its own**: `OpenRouterModel.endpoint` (`localEndpoint` in `openrouterProtocol.ts`, under test). Decisions:

- **Loopback only**, over http or https, no credentials, query or fragment — `localhost`, `127.x`, `::1`. A server on another
  machine is refused: the conversation would leave this computer for an address a stored model chose, and the rule that the
  key goes only to a checked endpoint is simplest to keep by never sending it to these at all.
- **The OpenRouter key is never sent to a model's own server** (`_complete`: `local ? undefined : apiKey()`). A model with no
  `endpoint` uses the `aiBrowser.chat.openrouterEndpoint` setting and the key as before.
- **A bad endpoint *setting* does not hide local models** (`models()` throws only when no model is local; `_start` checks the
  setting only for a model that uses it).
- **Chat Settings → OpenRouter**: the catalogue has a source select beside the search box — OpenRouter, Ollama, LM Studio, or
  another local address — and a model's form has a *Local server* field. The host's `catalog` action takes an optional
  `endpoint`, validated by `localEndpoint`. The reply echoes the typed `requestedEndpoint` even on validation errors, so the
  view matches it against the input without losing errors or results for a URL that normalizes (such as uppercase `LOCALHOST`).
  The separate `endpoint` is canonical and used when adding a model; it is also part of the catalogue render signature so Add
  buttons keep the correct server when two servers list the same ids. A local server's
  `/models` lists ids and nothing else, so adding from it (`modelFromCatalogItem(item, endpoint)`) assumes tools **on** and images
  **off**; the form's *Supports tools* switches it off for a model that calls tools badly. Small local models often do.
- **Unmeasured against a live Ollama or LM Studio**: `node scripts/test-openrouter.mjs` (scenario 13) uses a fake server. Check
  tool calling, `/models`' shape and the reasoning field on a real install before relying on it.

#### OpenRouter settings: the key, the models, the catalogue

A section of the chat's Chat Settings panel (tab **OpenRouter**, after Appearance), the way the user stores the key and
chooses the models. Files: the view in `preview-src/chat.ts` (`createOpenRouterSettings`, styles `.openrouter-*` in
`media/chat.css`), the host in `chatView.ts` (`_openrouterAction`, `_openrouterEntries`), the leaf
[src/chat/openrouterView.ts](../../src/chat/openrouterView.ts) (formatting and parsing for the view, read by the webview build
and `npm test`), the checks and the catalogue request in `openrouterProtocol.ts` (`validateOpenRouterKey`,
`validateOpenRouterModel(s)`, `readOpenRouterCatalog`, `searchOpenRouterCatalog`, `fetchOpenRouterCatalog`), tests in
`openrouterSettings.test.ts`.

- **Chat Settings has no Save button on any tab** (asked for): AI features and Video recording save themselves — a select at once, typed text (a system prompt, the maximum length) 700 ms after the last key (`scheduleFeatureSave`). A change made while a save is on its way goes in the next one (`featureSettingsAgain`); nothing is disabled while saving, and the answer never rewrites a field, or typing would be overwritten.
- **Every action is its own message and applies at once; there is no Save button** (the panel's own Save and status are
  hidden on this tab). One `ViewToHost` type, `openrouter`, with an `action` — `load`, `setKey`, `removeKey`,
  `saveModels` (the whole list), `catalog` — and one `HostToView` type, `openrouter`, that is always the *canonical*
  state: whether a key is stored, the models as saved, a `notice` or an `error`, and for a search the page of results.
  The view draws what is stored, never what it sent.
- **Editor-only.** `openrouter: editor(…)` in `commands.ts`: the key and the model list decide where prompts and the key
  go, so neither the Chrome side panel nor the Exchange website can send them (the readers do not produce the type, the
  table refuses it, and the view's `post` gate hides the tab where the control is not `on`). `commands.test.ts`'s golden
  forwarded lists are unchanged.
- **The key is write-only.** `setKey` carries it once, from a password field that is emptied before the message is posted;
  the host checks it (`validateOpenRouterKey`: one token of printable ASCII, 10–512 characters — **a refusal never contains
  the key**, a test asserts it), stores it in SecretStorage and posts only `keySet: boolean`. Replace stores over it, Remove
  deletes it. No state field, no log line and no error text carries it. **Unmeasured:** the real key format is only assumed
  to be ASCII without spaces (OpenRouter's are `sk-or-v1-…`).
- **The model list is replaced whole and validated in the host.** `validateOpenRouterModel`: an id of letters, digits and
  `. _ : / ~ + @ -`, up to 200 characters, starting with a letter, digit or `~` (so `vendor/model:free`, `~vendor/latest`);
  `maxTokens` a whole number 1–2 000 000; `temperature` 0–2; `reasoning` low/medium/high; `tools` / `images` booleans;
  absent or null means "not set". **A bad value is refused with a reason naming the model and the field, never clamped or
  trimmed away**, and a duplicate id (any case) or more than 100 models refuses the whole list. The view parses its number
  fields too (`parseOptionalNumber`: plain decimal, no hex or exponent) only to say what is wrong before sending.
- **Rename is the Display name field** of the edit form; the id is editable there as well (the edit replaces the row it
  was opened from). The form lives in its own container apart from the lists, so a rebuild of a list never takes typed text
  away (#365), and the panel is a form holding input, so a blur does not close it (#491; verified in headless Chrome). The
  lists are rebuilt only when their JSON signature changes.
- **A model change re-reads the agent** (`registry.redetect('openrouter')`, which keeps the backend and its running
  sessions), so the OpenRouter model pill lists the configured models without a Refresh Agents; the agent's "no key" /
  "no models" problems now point at this page instead of at `globalState`.
- **The catalogue** (`GET <endpoint>/models`) goes through the host: `fetchOpenRouterCatalog` with a 15 s total timeout, the
  body read as a stream and refused past 12 MB, at most 2 000 entries kept, **no `Authorization` header** (the catalogue is
  public; a key sent where it is not needed is one a mistyped endpoint receives for nothing — a test asserts it). The
  endpoint is the same `aiBrowser.chat.openrouterEndpoint` rule as the agent's. Results are cached 10 minutes in memory,
  shared by every chat surface, and one request is in flight at a time (a second search while it runs waits for it); the
  refresh button forces a new fetch. Search is the host's (every word in the id or name, an id prefix first) and the view
  gets at most 30 entries plus the total, with a 300 ms debounce; a reply for an older query than the box holds is not drawn.
- **A catalogue entry shows** name, id, context length (`200K`), price in dollars per million tokens (`$3 in · $15 out`, or
  `free`; the API's `"-1"` variable price and junk are "no price"), tools, images and reasoning. **One click on Add** saves
  `modelFromCatalogItem`: the id, the name when it differs, `tools` and `images` as the catalogue declares them, and
  `reasoning: 'medium'` only when it lists the `reasoning` parameter — nothing guessed, no max tokens or temperature. Added
  entries show "Added" and are disabled; they are redrawn from the last page after a save, which carries no catalogue.
- **Nothing from the API is parsed as HTML**: names and ids go through `textContent`, and names are cut to 100 code points
  with control characters removed (`readOpenRouterCatalog`); a test holds an `<b>` in a name as plain text.
- **The selects of this section carry `data-appearance`**, which the panel's Save sweeps (`featureSettingsSave`'s disable and
  `featureAiSaved`'s re-enable) skip: without it `featureAiSaved` read the select as an AI-feature one and threw on
  `featureSettingsDraft[undefined]` (breaks-silently #556). `featureSettings.test.ts` stubs `createOpenRouterSettings`
  like the other sections.
- **Verified:** the leaves and the request (a fake `fetch`) under `npm test`; the whole section in headless Chrome 153
  against the built `media/chat.js` with a stub host — key stored and replaced and removed with the field emptied and no
  later post carrying it, a catalogue page, Add, the "Added" mark, search, edit with a client-side and a host-side error
  with the typed value kept, a blur leaving the panel open, rename, remove. **Not measured:** the live `GET /models` (the
  response shape is from OpenRouter's documentation: `data[].id / name / context_length / pricing.prompt|completion` as
  strings of dollars per token, `architecture.input_modalities`, `supported_parameters`, `top_provider.max_completion_tokens`),
  the section inside a real VS Code window and theme (the harness has no theme variables), and a real key.

### OpenCode over ACP

`opencode acp`, JSON-RPC one object per line, one process per conversation (`opencodeAgent.ts`; readers in
`opencodeProtocol.ts`, tested on samples recorded from OpenCode 2.1.1). Measured through the compiled backend against the
real CLI with `node scripts/test-opencode.mjs` (after `npm run build-ext`; it stubs `vscode`).

| Fact | Measured value, and why it matters |
|---|---|
| version / binary | `opencode --version` prints `v2.1.1`; a native executable in `~/.opencode/bin`, so it needs no Node on `PATH` |
| models | `session/new` lists them with effort variants (`beam-free[low..max]`); detection costs no prompt and leaves no process |
| commands | `available_commands_update`: `init`, `review` — the palette lists these |
| second prompt in a turn | refused with -32603, so the session queues it and announces `autoTurn` (Gemini's branch of `ChatTab.send`) |
| permissions | `OPENCODE_CONFIG_CONTENT` replaces OpenCode's rules with ours: ask for everything, reads inside the project allowed — `read` as an **object** (`*.env` asked), never a bare `allow` (a bare allow read `.env` with no question) |
| held-back folder | `OPENCODE_DISABLE_PROJECT_CONFIG=true` hides a project's `opencode.json` (verified with a project command) |
| client name | `clientInfo.name` is `opencode`; the share glyph is never written into a page |
| plan limits | none over ACP; the usage popup says so |

**OPEN: code-mode `execute` runs with no approval when its script calls no tool.** Its runtime documents `fetch`;
`return (await fetch("http://127.0.0.1:<port>/x")).status` ran with every question answered No and the request arrived.
`'*': 'ask'`, `permission.execute`, `webfetch` and `code_mode` as `ask` did not gate it. The Internet category's Ask/Deny
therefore does not hold for OpenCode. Candidates to measure: `codemode: false` on the MCP server (does not remove `fetch`
from `execute`), or disabling `execute`.

**Not measured:** a live paid-model turn after the permission fix (the free models ran out of quota on 2026-10-27 — the
turn scenarios of `test-opencode.mjs` then fail at "shell asked as Terminal" with `Free usage limit reached`, which is the
quota and not a defect; `opencode run -m opencode/big-pickle "hi"` shows it); a model calling the browser tools in an
OpenCode terminal tab (only the MCP handshake was measured, against a fake server); the Chrome and Exchange surfaces. **To re-measure** after an update: run
`scripts/test-opencode.mjs` with `OC_MODEL=<a model with quota>`, then repeat the `.env` and `fetch` probes above.

### Pi over its RPC mode

`pi --mode rpc`, one process per conversation (`piAgent.ts`, `piProtocol.ts`; samples from Pi 1.4.0, package
`@earendil-works/pi-coding-agent`). Pi has **no permission system**, so a small extension of ours (the gate, written to a
`0600` file and loaded with `-e`) asks the host before each tool runs. `node scripts/test-pi.mjs` exercises it against
the real CLI (15 scenarios, all passed on 2026-10-27).

| Fact | Measured value, and why it matters |
|---|---|
| launcher | a `#!/bin/sh` script needing `node` on `PATH`; `piPath` puts the binary's folder and a found `node` first, for the chat, terminals and the sign-in terminal alike |
| steering | a message sent mid-turn is steered into the running turn (like Codex); the prompt enters the conversation at once |
| model / thinking change | applied on the live process with `set_model` / thinking level, no restart; the next message after a Stop works on the same process |
| held-back folder | `--no-approve` (Pi's own project trust); the gate still loads with `-na` |
| paths | Pi strips one leading `@` and normalises Unicode spaces before resolving (`dist/utils/paths.js`): `piGateTool` does the same before the card and the inside-the-project test |
| MCP | the gate registers our server; a browser tool call is the AI Browser category (the real server's GET/DELETE `/mcp` 405 is tolerated by Pi, not run against it) |
| stop | `abort` ends a running command fast; the turn ends "Stopped."; dispose and `backend.dispose` leave no `pi` process |
| session | resume by `ref` in a new process remembers the conversation; sign-in is `/login` inside plain `pi` |
| plan limits | none |

**Lifecycle rules found by review:** a Stop landing while the process starts must end the turn (`turnEnd` "Stopped.",
as Codex does), or the tab reads as working for good; an exit during startup is reported by the `send()` rejection only —
`_processEnded` ends a turn only for an established process, or the failure shows twice (#514); `dispose()` also ends the
process still in its handshake.

**Not measured:** a Stop pressed after the process is ready and before the prompt is sent (the abort is a no-op; only the
5 s kill timer ends it, as "Stopped."); steering while the final answer streams; a model calling the browser tools in a Pi terminal tab (only the handshake was measured);
Pi receives `AIB_MCP_TOKEN` in its environment, which an approved `bash env` would show to the model (the Codex terminal
hand-over has the same exposure). **To re-measure** after an update: `scripts/test-pi.mjs`, and re-read `dist/utils/paths.js`.

### Wiring of OpenCode and Pi

Two more agents (`'opencode'`, `'pi'`), wired in beside Gemini. Their backends are
[src/chat/opencodeAgent.ts](../../src/chat/opencodeAgent.ts) / `opencodeProtocol.ts` and
[src/chat/piAgent.ts](../../src/chat/piAgent.ts) / `piProtocol.ts` (the protocol files are leaves under test, on samples
recorded from OpenCode 2.1.1 and Pi 1.4.0). **Where they are wired**, so the next agent can follow the list: `AgentId`
and `agentIds`/`agentNames` (`agents.ts`, with the detection branch and the install advice), `agentBinary.ts` (search
folders, `extensionIds`), `agentAuthentication.ts` (sign-in command, no status probe), `chatView.ts`
(`_agentBinaries`, "Continue in terminal", terminal tab start), `chatTab.ts` (the mid-turn send branch),
`extension.ts` (`aiBrowser.chat.newTerminal`), `mcpProtocol.ts`/`mcpServer.ts`/`mcpCheck.ts`/`shareRegistry.ts`/
`shareIndicator.ts` (`ClientKind`), `toolbarText.ts`, `usageAlert.ts`, the Chrome and Exchange readers, the webview
icons and the toolbar editor's agent filter, and the two `application`-scoped settings `aiBrowser.chat.opencodePath`
and `aiBrowser.chat.piPath`. `featureAgent` needed nothing: it already lists only Claude Code and Codex, so a title or
commit message on either of these runs on one of those instead.

**Facts that decide the wiring** (measured where the authors say so; the rest is marked):

- **Client names**: OpenCode sends `clientInfo.name` `opencode` (2.1.1), Pi `pi` (1.4.0). `classifyClient` matches
  Pi **whole** — a substring of two letters would claim other clients. Their share glyphs (🟡, 🟤) are never written into
  a page, so `stripMarker` does not know them (the marker was removed anyway).
- **Binaries**: `opencode` installs a native executable under `~/.opencode/bin` (needs no Node); `opencode --version`
  prints `v2.1.1`, which `parseCliVersion` reads. `pi` is an npm package (`@earendil-works/pi-coding-agent`) whose launcher
  (`~/.pi/agent/bin/pi`, linked from `~/.local/bin`) is a sh script needing `node` on `PATH`: the chat and the terminal
  put the binary's folder and a found `node` in front (`piPath`), the same trick as `geminiPath`.
- **Mid-turn messages**: OpenCode refuses a second prompt during a turn (-32603), so its session queues and announces
  `autoTurn` — the Gemini branch of `ChatTab.send` (`_waiting`). Pi steers like Codex: the message goes into the running
  turn and its prompt enters the conversation at once; `autoTurn` only appears when Pi re-sends a steered message that
  missed its turn (not measured).
- **Sign-in**: no status command is run for either — detection itself (`session/new`, `get_state`) says signed out.
  The sign-in terminal runs `opencode auth login`, and plain `pi` (the user types `/login`).
- **Folders held back** (a repository fetched from GitHub, not trusted): OpenCode gets `OPENCODE_DISABLE_PROJECT_CONFIG=true`
  (verified with a project model override), Pi `--no-approve` (its own project trust). Both in the chat's process and in
  terminals.
- **No plan limits**: both say so in the usage popup. OpenCode's permission model is replaced by our own
  (`OPENCODE_CONFIG_CONTENT` asks for everything but reads), and Pi has no permission system, so Pi's gate extension is its
  only approval — see the two backends' own headers for the details.
- **OpenCode's `read` rule is an object, never a bare `allow`.** OpenCode's own defaults ask before reading a `.env`
  file (`*.env`, `*.env.*`; `*.env.example` allowed). Measured on 2.1.1 with a fake OpenAI-compatible provider calling
  `read` on `.env`: `permission.read: "allow"` read it with no question, the object form
  `{ "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" }` asked. Pi's sign-in terminal gets
  `piPath` (a `node` on `PATH`) like its chat process.
- **Terminal tabs and "Continue in VS Code terminal"**: both agents' own TUI starts in the folder (`opencode`, `pi`);
  resume is `opencode -s <id>` (the session ref is OpenCode's own id) and `pi --session <id>` (from the same folder, or Pi
  asks to fork). **Both get the browser tools** (`_browserCliLaunch`), measured against a fake MCP server: OpenCode
  through `OPENCODE_CONFIG_CONTENT` — `{ mcp: { <server>: { type: 'remote', url, headers } } }`, merged by OpenCode over
  the user's own config, the header values written as `{env:AI_BROWSER_MCP_AUTH}` / `{env:AI_BROWSER_MCP_TAB}` so the
  token is in the environment only; Pi through `-e <file>`, a server-only extension (`piTerminalExtension`, sharing
  `piMcpRegistration` with the gate) in `~/.ai-browser/shared/runtime/pi/`, `0600`, holding no secret — url, token,
  server name and tab come from `AIB_MCP_*` / `AIB_TAB`. **Known and left: a second OpenCode TUI reuses the first's
  `opencode serve --service`**, and with it the first one's MCP config (measured, OpenCode 2.1.1: two TUIs with
  different tokens, every request carried the first's). One window's terminals share a token, so this matters only for
  OpenCode terminals of two windows running at once: the second reaches the first window's server and browser. The
  service ends with the last TUI.
- **Pi's path normalisation is part of the approval** (review, measured on Pi 1.4.0): Pi strips one leading `@` and turns
  Unicode spaces into spaces before it resolves a path, so `read` of `@/etc/hosts` reads `/etc/hosts`. `outsideProject` took
  `@/etc/hosts` for a project-relative name and the gate auto-allowed the read with no card (and an `edit` of
  `@~/.ssh/x` was filed as inside the project). `piGateTool` now normalises the path the way Pi does before the card and
  the inside-the-project test. Re-check `dist/utils/paths.js` of Pi when it is updated.
- **OPEN, measured on OpenCode 2.1.1: its code-mode `execute` runs with no approval when the script calls no tool.** The
  runtime documents `fetch` as available ("script tool calls and HTTP requests"), and a script
  `return (await fetch("http://127.0.0.1:<port>/x")).status` ran with every question answered No, no card, and the
  request arrived. `OPENCODE_CONFIG_CONTENT`'s `'*': 'ask'` does not cover it, and `permission.execute`, `webfetch` and
  `code_mode` set to `ask` did not either (one request each). So the Internet category's Deny/Ask does not hold for
  OpenCode scripts: a prompt-injected model can send what it read (reads inside the project are not asked) to any host.
  Not fixed: no free model quota was left to measure a candidate (an MCP server's `codemode: false` in the config, which
  makes its tools ordinary asked tools, would not remove `fetch` from `execute` itself). `tools.opencode.worktree_remove`
  etc. are asked as `edit` by OpenCode and reach us as "Other tools".
- **Not measured end to end inside VS Code**: the wiring above was checked by typecheck, the build and `npm test`
  only; `scripts/test-opencode.mjs`, `test-pi.mjs` exercise the backends against the real CLIs. The server answers GET
  and DELETE on `/mcp` with 405, which Pi tolerates (the real server was not run against Pi).
