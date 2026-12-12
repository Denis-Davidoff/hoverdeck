---
paths:
  - "src/chat/usageAlert.ts"
  - "src/chat/featureAi.ts"
  - "src/chat/agentProtocol.ts"
  - "src/chat/chatView.ts"
  - "preview-src/chat.ts"
---

# HoverDeck reference: Titles, the context pie, plan limits and the "/" palette

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The chat title is written again as the conversation moves on

Asked for: Chat Settings → AI features → Chat titles → **Update title** — *Once, from the first message*, *Every N messages* (2–50, default 5, the default mode) or *Every N thousand tokens of context* (10–1000). Kept as `refresh` on the `chatTitle` choice in `aiBrowser.chat.featureAi` (`readTitleRefresh`, `titleRefreshDue` in `featureAi.ts`, under test).

- **Messages by default, not tokens**: a prompt is what changes the subject; context grows with tool output and agents' work as well, which says nothing about the topic, and it shrinks on compaction (growth is measured from there).
- **Checked when a message is sent** (`_titleRefreshDue` in `chatView.ts`), counted in memory per tab and chat (`_titleMarks`), from 0 after a reload: a missed refresh costs nothing.
- **A refresh sees the current title, the first prompt and the last three**, plus the message being sent (`_titleContext`), so the title follows the work without forgetting where it began.
- **A name the user gave is never replaced** (`named`, `applyGeneratedTitle`), and a refresh runs only on a started chat.

### The context pie and compacting

Asked for: a small pie beside `U` that fills as the conversation's context window does, and a
click that runs the agent's own compaction where it has one. `renderContext` in `chat.ts` draws it
(the share set as `--fill` through the CSSOM, which the CSP allows);
`ChatStats.contextTokens` / `contextWindow` hold the figures, so a chat reopened from the history
shows its last known fill. Warning colour from 80 %, error colour from 95 %. It appears once the
agent has reported a size.

**The pie and `U` are one mark, the ring meter** (asked for): `ringMeter(mark?)` / `setRingFill`
in `chat.ts`, `.ring-meter` in `chat.css` — a hollow circle whose arc fills clockwise from the
top, 0 to 360°, over a faint track, with an optional mark in its middle (the usage button's `U`,
the context's `C`; both the same size, asked for). The arc is a `conic-gradient` on `::before`, cut to a ring by a
`radial-gradient` mask (`--ring-width`), so the middle stays transparent for the mark. Its colour
is `--ring-color` and the track `--ring-track`, both separate from `color`, so the track and the
mark stay neutral while the arc takes the level's colour — setting `color` instead tinted the
track. On `U` the arc is the nearest plan limit's share in `usageColor`; reached or spending
credits, the whole mark is the red disc. The plan-limit line keeps the plain `.u-mark`.

- **The tooltip says how much is used and how much is left** — tokens and share of the window,
  asked for — and is drawn by the view (`hoverTip`, from `data-tip`), as the toolbar skills' are,
  since a native `title` did not show on those buttons in VS Code. **The button is never
  `disabled`**: a disabled button gets no pointer events, so the tooltip — the one place that says
  why compacting is not on offer right now — would never appear. It is marked `unavailable`
  (`aria-disabled`) while the tab works or the agent has no compacting, and a click then does
  nothing.
- **A click asks first** (asked for): "Compact the conversation?" in the view's own popover —
  never a modal, which would pause a browser tab beside the chat — with the sizes and what
  compacting does, and **No as the default** (focused, Enter answers it, as do Escape and a click
  elsewhere), the shape of the "run it again?" question. Only Yes posts `compact`. The question
  closes if the tab starts working or the pie goes while it is open.

**The figure is the latest request, never a sum** — a sum counts the conversation once per tool
round. Measured on Claude Code 2.1.301 and codex-cli 0.162.0-alpha.17.2:

- **Claude Code**: each `assistant` message of the main agent carries that one request's `usage`;
  input + `cache_creation_input_tokens` + `cache_read_input_tokens` + output is what the next
  request carries (21 278 after "say hi" here, mostly the system prompt and the tools). A
  sub-agent's message (`parent_tool_use_id`) is not the conversation's. The **window** comes only
  with `result`, as `modelUsage[<model>].contextWindow` (1 000 000 for Haiku 5.5) — and that map
  lists every model the turn used, sub-agents' included, so `claudeEvents` keeps the
  conversation's model from `init` and the main agent's replies (`ClaudeSession._context`) and
  reads that entry; with the model unknown only a map of one entry answers.
- **Codex**: `thread/tokenUsage/updated` carries `last` (the latest request) beside `total` (the
  thread) and `modelContextWindow` (475 000 for GPT-6.1-Sol). `last.totalTokens` is the one to
  read: after a compaction `last` has `inputTokens: 0` and `totalTokens` the new size.

**Compacting is the agents' own, and both run it as a turn.** The click sends `{ type: 'compact' }`
and the provider sends `/compact` into the tab (`_compact`, with no attachments — the chips in the
box are the next message's), so it shows as that prompt, as both agents' own UIs show it.

- **Claude Code** runs `/compact` from a stream-json message: `system` `status: compacting`, then
  `compact_boundary` with `compact_metadata` (`trigger`, `pre_tokens`, `post_tokens`), a replayed
  summary as a `user` message with string content (not read), and a `result` with `num_turns: 0`.
  It is offered only while the CLI lists `compact` among its commands ("if it has one").
  **`post_tokens` is the summary alone, not the new context**: a compaction from 21 279 reported
  2 220, and the next request carried 25 726 — the system prompt and the tools are added back. So
  the pie does not take it; the size is marked `contextCompacted` (the pie empty, the tooltip
  saying the new size comes with the next reply) until a reply reports one. Claude Code compacting
  on its own (`trigger: auto`) arrives the same way.
- **A Codex compaction's turn takes no more input** (`_compactTurn`, from the request to the
  turn's end). The app-server refuses a steer into one — `cannot steer a compact turn` is in the
  0.162 binary, beside `cannot steer a review turn` — and before its `turn/started` there is not
  even an id to steer by, so a message sent then took the start branch: a second turn beside the
  compaction, and `_stopRequested` cleared under a Stop. A message sent during a compaction now
  waits for it to end and starts its own turn, as one sent after Stop does; measured on the real
  CLI. **A compaction that is answered and never starts a turn** ends after `compactStartWaitMs`
  (30 s) with a line saying so, or the session read as running for good.
- **Codex** has no `/compact` in the app-server; `CodexSession._send` turns the message `/compact`
  (alone, no images) into `thread/compact/start`, typed or clicked. The answer is `{}`; the turn
  arrives as `turn/started`, a `contextCompaction` item, a `thread/tokenUsage/updated` with the new
  size (16 067 → 11 043, which *is* the next request's base, unlike Claude's figure), and
  `turn/completed`. The turn id comes only with `turn/started`, so a Stop pressed before it
  (`_stopRequested`) is honoured there (`_compacting`). One typed during a turn waits for the turn
  to end rather than being steered in as text.
- Both end with a notice, "Conversation compacted…" — Claude's naming the size before and the
  summary's.

Verified with the compiled backends against both real CLIs (a turn, `/compact`, a turn) and the
pie in headless Chrome at 42 %, 87 %, just compacted and with no window or no compaction; the
tooltip, the question, No (nothing posted), Yes (one `compact`), a second press closing it, and a
busy tab (tooltip shown, no question).

### The plan-limit line, and the colour of `U`

Asked for: a line above the chat when the nearest limit of the agent's plan is 90 % used or
more, shown again at every further percent and at 100 % even after it was closed, and when the
agent starts spending credits; the `U` button coloured by how much is used. The rules are
[src/chat/usageAlert.ts](../../src/chat/usageAlert.ts) (leaf, under test); the host's half is the
*usage* section of `chatView.ts`, the view's `renderUsageLevel` / `renderUsageAlert`.

- **Which limit: the one closest to running out, whatever its length** (`closestLimit`). "The
  nearest period" was read as the limit that stops the agent first — a weekly limit at 95 %
  stops it as surely as a 5-hour one at 95 %. Switching to the shortest window is one line in
  `closestLimit` if that is ever what is meant.
- **For the agent of the tab in front** (`_selection().agent`): the line and the colour are about
  the plan the next message spends. A Codex limit is not shown over a Claude conversation.
- **Closing means "seen at this percentage, in this period"** (`closeAlert`,
  `aiBrowser.chat.usageAlertsClosed` in `globalState` — one plan, so closed in one window is
  closed in all; read through `readClosedAlerts`, which drops what it cannot read). Closed at
  91 %, the line stays away at 91 % and comes back at 92 %; closed at 99 %, it comes back at
  100 %. The percentage compared is the whole one the line names (`wholePercent`, floored), so
  91.8 does not count as "higher" than a close at 91. Closing records every limit at 90 % or
  more with its reset time, not only the one named — or closing "now spending credits" would
  put "limit reached" up in its place for the same moment — and **as it was shown**: the view
  sends the alert it showed, so a figure that arrived while the click was on its way is not
  closed above what was on screen, and credits are closed only when the line was about them.
- **Within one period a limit's use only grows, and a lower figure is not a reset.** Claude
  Code's two reports disagree by a point in the same second — measured on 2.1.301, `get_usage`
  85 and 24 against `rate_limit_event` 0.84 and 0.23, three times over — and the first version
  read the event's lower figure as the limit resetting: it forgot the close, and the line closed
  at 92 % came back at 91 % on the next message (breaks-silently #472). So a period is told by
  its reset time (`laterPeriod`, ten minutes of tolerance, since `get_usage` names the same
  reset with a second's jitter: 13:39:59.6 and 13:40:00.2): `mergeLimits` keeps a limit's higher
  figure within one period, from either source, and `settleClosed` forgets a close only once the
  reset time has moved on to a later period — or, with no reset time known, once the figure has
  fallen by `resetDrop` (10 points; a real reset falls to near zero). A new period at the same
  percentage shows the line again, before anything is settled (`closedFor`). Credits closed
  stay closed until the limit they were spent past resets.
- **Only the limits the latest report names are judged** (`settleClosed`'s `named`). The closes
  are shared by every window, and a figure this window kept from an earlier report — a model's
  own weekly limit, which a turn's report leaves out — may be older than the close another
  window made.
- **A limit whose reset time has passed is left out** (`currentLimits`, at every post), and
  credits spent past it with it, unless another limit is still at 100 %. `_watchReset` posts
  when the next reset of the agent in front passes (at most an hour ahead, then looked at
  again), and the view refills the line's "resets in …" every half minute. Without both, the
  line said "reached, resets in 1 h 40 min" three hours later and `U` stayed red until the next
  message brought new figures (breaks-silently #475).
- **The view hides a closed line at once and keeps it hidden** while a post still carries the same
  alert (`closedUsageAlert`), so it does not flash back in the moment before the host has the
  close. The line is built once and refilled, never rebuilt (#365): its close button must not be
  replaced between a press and its release, and the reset time in its words moves on by itself.
  Closed from the keyboard, the focus goes to the message box rather than to the body.
- **The line's height is taken from the thread**, so a thread that was following its end is put
  back at the end whenever the line comes, goes or wraps (`renderUsageAlert`). It appears while a
  reply is on its way — Claude Code reports its limits once the turn's first model request has
  answered — and at 61 px (a narrow side bar, or the credits wording) it put the thread past
  `renderThread`'s 60 px "at the end", so the reply streamed out of sight for the rest of the turn
  (breaks-silently #474).
- **The look, as asked for**: a fixed yellow (`#ffd43b`) with black text, the same in every
  theme so the black stays readable; the `U` of the usage button on the left (`.u-mark`, shared
  with the button), filled black once the limit is reached or credits are spent; a close button
  on the right. Its words name the agent, the limit, the percentage or "reached", and when it
  resets; a click on them opens the usage popup, but not a click that ends a selection of them,
  nor any click of a double or triple one (#353's rule — opening the popup asks every agent, and
  starts a probe for Claude Code with no conversation running). The first click of a double click
  arrives before the word is selected, so the open waits `multiClickMs` and is dropped if another
  click or a selection comes, as #408's `onPlainClick` does; opening at once asked every agent
  under someone double-clicking a word to copy it. The half-minute refill of "resets in …" skips
  a selection in the words, which a refill would take away. `usageAlertText` is in the document
  `mousedown` handler's list of places that do not close popups: that handler runs before the
  click, so without it a press on the words with the popup open closed it, and the click opened
  it again with every agent asked once more.
- **`U`'s colour** (`usageColor`, set as `--usage-color` through the CSSOM, as the pie's fill is):
  the foreground below 25 %, then mixed towards `charts.green` by 50 %, `charts.yellow` by 75 %,
  `charts.orange` by 90 % and `charts.red` by 100 % (`color-mix`, so every theme has it); a limit
  reached, or credits being spent, is a saturated red disc (`#e5141f`, `.limit-full`). Its
  tooltip names the limit and the percentage, and so does its `aria-label`: a screen reader
  otherwise kept the button's fixed name, and the colour says nothing there.

**Where the figures come from, and how often the plan is asked.** Not often, as asked:

| Source | Cost | Read as |
|---|---|---|
| detection | nothing extra: Claude Code's `get_usage` goes on the probe process detection already starts, Codex's `account/rateLimits/read` on the app-server detection already holds | whole |
| a turn | nothing: Claude Code's `rate_limit_event`, Codex's `account/rateLimits/updated` | the limits it names |
| after a turn, when `usageCheckDue` says so | one request on the process the conversation already runs (`usage(liveOnly)`), never a new one | whole |
| the `U` popup | as before — a probe process for Claude Code when no conversation runs | whole |

`usageCheckDue`: never twice inside a minute; after a big request (40 000 tokens not read from the
cache, or three minutes); every three minutes from 80 %; otherwise every fifteen. The check runs
two seconds after the turn ends (`usageCheckDelayMs`), since the provider counts a turn a moment
after answering it, and at most one per agent at a time. Every whole read reaches the view
through `AgentRegistry.onDidReadUsage`, whoever asked for it.

- **Detection is not delayed by its usage read.** Claude Code: `initialize` is sent first and
  answers in ~200 ms; `get_usage` follows on the same process and answers in ~1 s (measured on
  2.1.301), and the probe is kept for it at most `usageProbeWaitMs` (8 s), then ended. Codex: the
  read is started without being waited for, inside the app-server's hold.
- **Credits** (`usingCredits` on `AgentUsage` and on the `limits` event):
  - *Claude Code*, measured on 2.1.301: `rate_limit_event`'s `rate_limit_info` carries
    `isUsingOverage` beside `overageStatus` and `overageEnabled` — the turn's own word, read by
    `claudeRateLimit`. `get_usage` says only whether extra usage is on (`extra_usage.is_enabled`,
    `spend_limit_reached`, `used_credits`), so the read guesses: on, its cap not reached, and a
    limit **of the whole plan** at 100 % — `scope` null; a model's own weekly limit
    (`weekly_scoped`, `scope.model`) used up leaves the other models on the plan, and counting it
    called a user on Sonnet "spending usage credits" because Fable's limit was spent
    (breaks-silently #473). The guess is a point high at worst (100 there can be 99 in the event),
    so **the turn's word outranks it** (`LimitState.turnSaid`): a full read's `true` does not
    overrule a turn that said `false`, and can still clear one that said `true` (a reset). Claude
    Code renamed `/extra-usage` to `/usage-credits` (seen in the CLI's own answer), so the line
    says "usage credits".
  - *Codex*, read from the 0.162 schema, **not measured in a session that spends credits**:
    past a limit — `ordinaryUsageAllowed: false` (the read only), `rateLimitReachedType`, or a
    window at 100 % — with credits to spend (`hasCredits` or `unlimited`) and `spendControlReached`
    not true. `account/rateLimits/updated` is a sparse update — the schema says a field it leaves
    null does not clear what was read — and never carries `ordinaryUsageAllowed`, so it may only
    *set* credits, never clear them; the next full read does — **or the limit they were spent
    past resetting**: a report that shows a limit at 100 % reset, or its reset time passing
    (`currentLimits`, applied to the stored figures before each merge too), ends them unless
    another limit is still at 100 %. Without that, the update of a new period kept the old
    `true`, and the line said "Codex is now spending credits" over a limit at 2 % — with its
    close forgotten in the same report, the limit having reset (breaks-silently #476). Check all
    of it against a real account when one gets there.
  - *Claude Code*'s event comes **after a turn's first model request**, not before it, and not on
    every turn — measured on 2.1.301: after the first request's `message_stop`, once in a turn
    that ran a tool, and once across two turns of one process. So the figures a turn brings are a
    moment behind its start, and the after-turn check is what keeps a long session current.
- **Codex names its windows after their limit only when the read lists several**
  (`rateLimitsByLimitId`), and `account/rateLimits/updated` carries one limit at a time. Read on
  its own, the notification named its windows as the only limit's — a second "5-hour limit"
  beside "Codex · 5-hour limit", which a close keyed by the other label would not recognise, so a
  closed line would come back on the next turn (found by reading the schema, before it
  shipped). `CodexBackend._namedLimits` remembers the read's shape and `codexUsage(…, named)`
  names the notification's windows the same way (breaks-silently #471). A limit with no
  `limitName` is named by its `limitId` — measured on 0.162: the main limit is `limitId:
  "codex"`, `limitName: null`, so two unnamed limits would otherwise share one label. An update
  that names neither while the read listed several (the schema allows both null) gives no
  windows at all: they could only be named as the one limit's, which no close matches.
- **A check after a turn that read nothing does not count** — no process running any more (a
  turn ended by closing its tab), a request that failed: `_usageAsked` is put back, so the next
  turn may ask. And detection's Claude Code probe, kept for its usage answer, is ended with the
  backend (`ClaudeBackend._lent`).

Verified: the rules under `npm test`; the compiled `ClaudeBackend` and `CodexBackend` against the
real CLIs (detection answered in 234 ms and 447 ms, the usage read arrived after it, no probe
process left behind, `usage(true)` refused with no process and answered with one); the host's
half with a stubbed `vscode` (closed at 91.2, hidden at 91.8, shown at 92; closed at 92 from a
full read and still closed after the turn's 0.91 and the next read's 92; a close made in one
window kept when another window's turn report leaves the limit out; a reset forgetting the close;
a reached limit's line and red disc gone once its reset time passed; credits; the check after a
turn, once per minute, nothing after dispose; the turn's weight from `ChatTab`); the view in
headless Chrome (the colour at nine levels, the red disc, the line's words for all three kinds and
both agents, the close posted and held, focus to the message box, the text opening the popup and
a selection of it not, the thread kept at its end while a 61 px line appears and the reply
streams on, a 260 px side bar).

### Skills and commands: the "/" palette

Asked for: every skill Claude Code and Codex have — the project's and the global ones — in the
"/" menu, grouped, each agent its own, with autocomplete. **Both lists come from the CLI itself,
never from reading folders**: the CLIs know where they look (plugins, synced skills, `~/.agents`,
the managed ones), and a folder walk of ours would drift from that. Measured on Claude Code
2.1.301 and codex-cli 0.162.0-alpha.17.2:

| | Claude Code | Codex |
|---|---|---|
| list | the `commands` of the `initialize` answer — the probe detection already runs | `skills/list` with `cwds: [<project>]`, `forceReload: true` |
| shape | `{ name, description, argumentHint, builtin? }` | `{ name, description, path, scope, enabled, pluginId, interface: { displayName, shortDescription } }` |
| source | the description's last parentheses: `(user)`, `(project)`, `(claude.ai sync)`; any other tag or a `plugin:` name is a plugin; no tag is Personal; `builtin: true` | `scope`: `repo`, `user` (a plugin's when `pluginId` is set), `system`, `admin` |
| typed as | `/name args` at the very start of the message | `$name` anywhere in it |
| sent as | plain text — skills, `.claude/commands` and built-ins like `/cost` all run from stream-json | the text **plus** `{ type: 'skill', name, path }` per skill named, as Codex's own composer sends it |
| answered as | a model turn — or, for a command the CLI answers itself (`/usage`, `/agents`, `/context`, `/mcp`, `/config`), **one complete assistant message from the model `<synthetic>` and no stream events at all** | a turn |

`claudeCommands`, `codexSkills` and `codexSkillItems` in `agentProtocol.ts` read them (tests on
recorded samples). The palette groups by `CommandGroup`: Project, Personal, Plugin · *name*,
Synced from claude.ai, Built into Codex, Built into Claude Code — and, with a search typed, one
ranked list instead (name starting with the query, then holding it, then every word in the
description), each row naming its group.

**A command the CLI answers itself has no deltas, so its answer used to vanish.** The chat reads a
reply's text from the stream deltas only, because the complete `assistant` message repeats them;
`/usage` and `/agents` send no deltas, only that complete message, with `model: "<synthetic>"` and
`num_turns: 0`, so they ended with nothing on screen (reported as "these commands do nothing").
`claudeEvents` now takes the text of a `<synthetic>` message (measured on 2.1.301 for `/usage`,
`/agents`, `/context`, `/mcp`, `/config`, `/extra-usage`, `/reload-skills`). A model's complete
message is still read for its tool calls only, or every reply would show twice.

**An API error comes the same way, and is not read there.** A request over the context ("Prompt is
too long") arrives as a `<synthetic>` message flagged `is_api_error_message: true`, then a
`result` with `is_error` and the same text (measured on 2.1.301), so taking the message's text
said it twice, once as a reply and once as the error (#415). The result alone reports it, and
with `terminal_reason: 'prompt_too_long'` it adds what to do: send `/compact`, which the CLI
lists in stream-json mode too, or start a new chat. It is reached by a long conversation resumed
in a tab — a toolbar skill sent into the chat goes to the tab it was pressed in, whatever that
tab holds — and not by a fresh one: a new session in this repository starts at about 229k
tokens, CLAUDE.md being most of it, and every model the CLI offers here has a 1M window.

**A prompt refused as too long goes again on its own** (asked for): Claude Code compacts the
conversation right after that error, so the same prompt usually fits a few seconds later. The
result carries `tooLong` (`claudeEvents`) — from `terminal_reason: 'prompt_too_long'`, or from
the text alone (`promptTooLong`): a turn ended while Claude Code auto-compacts carried only
"Prompt is too long", and no retry ran, and `ChatTab._scheduleRetry` sends what was sent —
`Pending.resend`, the prompt with its attachments, model and effort — after 5, 15 and 30 s
(`tooLongRetryMs`), a notice saying so in place of the error; past the third try the error and
its advice stand. The prompt is shown once. While it waits the tab reads as running, so Stop is
up and a queued message waits behind it; Stop, a new message, another chat in the tab or closing
it ends the wait. A compaction still running when the time comes uses the next wait. A step of a
toolbar skill is judged only on its last try. **A session let go of during the wait ends it with the
prompt's own error** (`_abandonRetry`, from `_onBackendReplaced` and `_dropSession`): left to fire,
the timer found no session and returned in silence, the prompt lost after "sending it again" and
the tab reading as working until then (#510). A Claude message sent mid-turn and answered by a
turn of its own keeps what was sent too (`_waiting[].pending`), so it is retried like any other.

**Temporary Claude/Codex service failures continue the same conversation automatically.**
Only a terminal `turnEnd` with a capacity/overload, temporary throttling, or service/network
error schedules this recovery; streamed notices and the CLI's own retries do not. Thinking is
settled first. There are at most three additional attempts, after 5, 15 and 60 seconds
(`transientRetryMs`). Each sends a continuation instruction in the existing session, retaining
the chosen model and effort, and asks the agent to account for completed actions before
repeating them. No duplicate user bubble or attachments are added. A notice shows the error,
delay and attempt; the final error stands after exhaustion. Stop, a new message, switching the
conversation in the tab, closing it, or losing its backend cancels the wait. Waiting keeps Stop
available and holds the queue; a running turn is never steered by an automatic continuation.
Authentication, billing/quota failures and user interruption are not retried. An explicitly
paused queue stays paused. Context-too-long recovery above still resends the original input.

**It opens two ways.** From the button it has its own search box. **Typed in the message box** —
`/` or `$` at the start of the box or after white space, anywhere in the text and for either
agent (asked for) — the box is the search, the palette follows the query, and ↑ / ↓, Enter and
Tab move and choose (they are the palette's before they are the composer's, so Enter does not
send `/rev`). Escape closes it and it stays closed until the text changes. **A query nothing
matches hides the palette and hands every key back to the box** (`no-match`): typed mid-text, a
`/usr/bin` or a `$5` is far more often not a command, and a popup saying "Nothing matches" over
it — or swallowing ↑ and Enter — was in the way. `a/b` never opens it: the sigil has to follow a
space. **Or an attachment badge's closing `]`** (`inlineToken`): a badge is inserted with no space
after it unless a word follows, so `/` typed right after one opened nothing until a space was typed;
the command chosen there gets a space before it. **The inline palette hangs from the message part
(`inputArea`), not the whole composer**: under Skills, Activity or another composer tab the composer
also holds that panel, and the palette opened above it, far from the caret. Choosing a skill writes it into the box, never sends it, so arguments can follow. Typed, it
takes the place of what was typed and is written in the agent's own form whichever sigil was used
(`$one` in a Claude chat becomes `/one-more-review`). From the button, Claude's goes at the start of
the message, over a `/command` already there, since Claude Code reads a command only there — one
typed mid-text reaches the model as text, which can still use the skill; Codex's goes at the caret.
Typing `/clear` and choosing Clear conversation takes the `/clear` out of the box again. From the
button, a Claude command replaces only a `/command` the message starts with — a bare `/` or one the
agent lists — never a path (`/etc/hosts …` keeps its text, #399).

**Clear and Export are listed from the button always, disabled while there is nothing to act on**
("Nothing to clear yet"), and the keys pass over them — marked `aria-disabled`, not `disabled`, or
a click on one took focus out of the box (a disabled button gets no `mousedown`). Hidden in that
state, as they first were, they read as gone: a new tab is the first place the palette is opened.
**Typed, they come after the skills, and only once something follows the `/`** (`/cl`); after `$`
never. **And no chat command is ever the row chosen by default without a query**: with `/` alone
in the box, Enter took the first row — Clear conversation — and cleared the tab without a question
(#397). With nothing else to offer, no row is chosen until an arrow picks one, and Enter, typed,
goes back to the box. Where the skills would be, a line says why there are none: still being
looked for, none listed, or a listing that failed. **A row whose name is exactly what was typed is
chosen over the one kept** from earlier keystrokes: `/review` typed letter by letter kept
`/review-pr`, chosen at `/r`, and Enter inserted that while the toolbar's own `/review` — listed
first, since it takes precedence — sat above it (#412). A row picked with an arrow stays while it
is exact too. **Typed, a chat command matches by its name alone and is never the row chosen by
default.** Its description was searched too, so "Our API has POST /start" or "do it all /over"
matched Clear conversation, it became the first row, and Enter cleared an idle tab without a
question instead of sending the message. It is chosen only when its name is exactly what was
typed or an arrow key picked it (`paletteArrowPick`). The palette opened from the button still
searches descriptions.

**The inline palette closes whenever the box is rewritten under it** — a send, another chat, a
recalled message, queued messages given back — and `renderPalette` checks that the typed `/…` is
still where it was. Left open (hidden for want of a match, after `check /usr/bin`), the next state
post read an empty query, which matches everything, and the palette came back over the empty box
and took ↑ and Enter (#398). **Another popup opening resets the palette's mode** too, or the next
"/" read as the second press of a toggle and closed what was already closed.

**Commands are marked in the text, in the box and in the chat** — asked for. Only a command the
agent lists, in its own form (`/name` for Claude Code, `$name` for Codex), at the start or after
white space; trailing punctuation is not part of it (`markCommands`). In a sent prompt it is a
`span.cmd-token` among text nodes, so `textContent` — what the copy button and the send's flight
read — is the text unchanged, and the prompt is rebuilt when the agent's list changes
(`commandsSignature` in its signature). **The box is a textarea, which cannot style part of its
text**, so the text the user sees is a mirror behind it (`.input-mirror`): the same text in the
same font, padding, line height, wrapping and scrollbar gutter, its scroll kept in step, and the
textarea above it draws only its caret (`caret-color`) and selection, its own glyphs transparent.
**The mark is a colour and nothing else** — asked for, after a first version with a background
that read as a button — and a command keeps the plain arrow rather than the prompt's pointer, since
it is not clickable. Anything that changes the mirror's layout (padding, a bold weight) moves its
text off the textarea's caret.

Details that matter:

- **The list is per backend** (`AgentBackend.knownCommands`), published as `state.commands` by
  agent, and asked for again each time the palette opens (`listCommands`), at most every 10 s per
  agent — for Claude Code each listing is a short-lived CLI process in the project folder, never
  a second `initialize` on a live conversation. Detection fills it: Claude Code's from the
  answer it already reads for the models, Codex's with one more call on every detection, so a
  Refresh finds a skill added since; the throttle starts only from a listing that ran. **An agent
  detection found unusable is not listed** — for a signed-out Codex the listing would start its
  app-server for a list the state then drops — and a throttle stamp in the future is due (#224).
  **A Codex listing holds the app-server** like detection does, and starts it again if it had
  shut down.
- **A command's text is the project's own and arrives uncut**, so it is read with nothing that
  backtracks: the source tag is matched against the description's last 200 characters with an
  anchored pattern — `/\s*\(([^()]+)\)\s*$/` took 7 s on 100 000 spaces in a trusted project's
  command file, on the extension host (#400) — and descriptions, hints and titles are cut to 500
  characters, names over 200 skipped. The list goes out with every state post.
- **Codex's skill items need the paths**, which is why the list lives on the backend rather than
  only in the view: `CodexSession._send` matches `$name` as a whole word against the backend's
  list. Measured: `$echo-test` alone usually works too — the model is told the skills exist and
  opens the file — and the item is what makes it certain. Disabled skills are left out.
- **Some Claude Code built-ins are not offered** (`hiddenClaudeCommands`): `/model`, `/effort`,
  `/fast` would leave the pills naming a model the next message does not use, `/clear` empties the
  CLI's context while the thread stays on screen, `/rename` and `/resume` act on a session the
  chat owns, `/login`, `/logout`, `/exit`, `/quit` on the process it runs, and `/color`, `/focus`,
  `/heapdump`, `/output-style` are terminal features. They still run when typed. Names starting with `__` and commands "… sessions only" are internal.
- **No scroll sideways, and a tooltip only where a row is cut** (asked for): the palette is 440 px
  (it was 380), kept inside the view by `.popup`'s own `max-width`, and its list hides
  horizontal overflow — a long skill name or argument hint pushed it sideways. The argument hint
  takes only the room the name and the group tag leave (`flex: 1 1 0`), so it gives way first;
  the name is cut only when it and the tag do not fit together. A first version kept the name
  whole up to the row's width, and in a search a long name pushed the group tag out of the row,
  where the hidden overflow took it (#417). Whatever is cut ends in an ellipsis, and that row's
  tooltip (`fullRowTip`, measured on hover) carries the name, the hint and the description
  whole. A row that fits gets no tooltip.
- **A row is chosen on click with its `mousedown` prevented**: in the inline mode a press would
  otherwise move focus out of the box, and the caret — and with it the query — would go.
- **The list is rebuilt only when what it shows changes** (`paletteShape`), #365's rule: state
  posts arrive every 40 ms while a reply streams, and a rebuild between a press and its release
  loses the click.

Verified with the compiled registry against both real CLIs in a project with test skills (55 and
57 listed, a skill added afterwards found on the next refresh, a Codex `$echo-test` turn carrying
its `skill` item and answering from it), and the palette in headless Chrome: focus on the search
box, grouping, ranking, ↓ Enter, the inline query for both agents, Escape, `/clear`.
