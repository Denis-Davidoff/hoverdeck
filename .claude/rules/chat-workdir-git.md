---
paths:
  - "src/chat/workdir.ts"
  - "src/chat/repoWork.ts"
  - "src/chat/git*.ts"
  - "src/chat/github*.ts"
  - "src/chat/nestedRepos.ts"
  - "src/chat/fileExplorer.ts"
  - "src/chat/commitMessage.ts"
  - "src/chat/chatView.ts"
  - "preview-src/chat.ts"
---

# HoverDeck reference: The working folder, repositories, Git and GitHub

Part of the project reference split out of [CLAUDE.md](../../CLAUDE.md), which holds the conventions and the index of every rule file. Loaded when a file matching `paths` is read.

### The working folder

Asked for: a button right of "/" with a folder on it — a search box at the top, focused at once
as in the "/" palette, then the folder the agent works in, then the GitHub rows. `workdirPopup`
in `chat.ts`; the host's half is the *working folder* section of `chatView.ts`.

**It no longer lists the folder's files to attach** (removed on request, 2026-11-06: the
button is for the working folder and GitHub only; the Files tab and "+" attach files). The view
stops sending `listWorkdir` and ignores `workdirFiles`, and `preview-src/fileRank.ts` went with
the list. The host still answers `listWorkdir` (`_listWorkdir`, `workdir.ts`) because an older
Chrome side panel, built from an earlier `chat.ts`, can still send it — the protocol, the command
table and the Chrome feature list keep it. The bullets below about the walk, `workdirFiles` and
attaching a chosen path describe that host half; the search and default-row rules now apply to
the folder and GitHub rows only, and nothing is chosen by default, query or not (#441).

- **The folder icon and the working path are one control** (asked for): both open the folder
  popup, so they sit in `.workdir-picker` with one hover for the pair; the icon's own hover
  background is off inside it, and the pair stays lit while the popup is open (the button's
  `active`).
- **Git footer**: beside the working path, the branch dropdown searches local and known remote
  branches, switches or creates a branch, and deletes local branches with `git branch -d`.
  **The branch search keeps its text for two minutes after the last keystroke** across closing and reopening the window (`branchSearchKeepMs`), so a name can be typed in parts.
  **Enter in the branch search switches only to the branch named exactly**; anything else typed
  creates that branch, and an empty box does nothing. It used to check out the first branch whose
  name *contained* the text: any branch on an empty box, and `experiment-old` for "exp" while the
  row offered to create "exp". A row picked with ↓ has the focus, and Enter there is that row's
  own button.
  Switching is handled by `gitBranchSwitch.ts`: fetch/prune the selected remote or upstream,
  reuse a matching tracking branch (ask for another local name on an upstream collision), then
  switch and update with `merge --ff-only`. A failed fetch offers an explicit offline switch;
  divergent histories leave the branch selected with a notice, without merge/rebase. Before
  a local checkout, a deleted upstream disables remote updates but does not prevent switching;
  a deleted remote selection still refuses and asks to refresh. Untracked symlink snapshots use
  `lstat`/`readlink` (including dangling links), so confirmation checks detect link retargeting.
  Before
  switching a dirty worktree, offer **Stash & Switch**, **Commit All & Switch**, or confirmed
  **Discard Changes & Switch**; Escape cancels. Commit previews staged/unstaged diffs and asks
  for a message; stash includes untracked files and preserves its entry; discard removes only
  confirmed untracked paths and retains ignored files. Dialogs revalidate HEAD, index and file
  contents before mutation. Pending merge/rebase/conflicts and dirty submodules refuse the flow.
  Unsaved editors must be saved first. Saved stashes are recorded in workspace state and the
  branch popup offers **Return & Apply Stash**, restoring on the original branch with `--index`
  only when the worktree is clean; the stash is kept even after successful application.
  The footer's repository, branch and changes buttons read as one segmented control with **one hover** for the group (asked for: the segments' own hover backgrounds are off, `.git-status:has(> …:hover)` lights the whole control, and an open window lights it the same way through `:has(> .active)`); the changes segment carries no word, only its icon and the staged/unstaged counts (asked for — its name is in the tooltip and `aria-label`). Each opens **the Git window**
  (see below) on a click, **and on hover** (asked for): with a fine pointer, resting 220 ms on the control opens it (`gitHoverEnter`; the delay keeps a passing pointer from opening a window that wide) without moving the focus, and it goes 300 ms after the pointer has left both the control and the window (`gitHoverLeft`) — unless it became the user's: a click on a segment, or focus inside it (`gitWindowByHover` false), keeps it until closed like any popup. A click on a window the pointer opened keeps it rather than toggling it shut. **There is no refresh button in the footer** (removed on request): the status refreshes on hover, on focus, every 15 s and on Git events, the panes keep their own refresh buttons, and a failed fetch is said in the Branches pane. **The working folder's own repository is not named in the footer** (asked for): the folder beside it already says it, so the repository segment drops its name (`own` in `renderRepoButton`) and keeps only the count of other repositories with changes; with none, the segment is hidden, and the Git window's repository tabs still pick another. It shows Staged and Unstaged groups, changed/deleted totals, and per-file and group
  Stage (+) / Unstage (undo) actions. Unstage changes only the index, including renames and an
  unborn HEAD. Staging does not require a model; unavailable commit actions explain why.
  Clicking a file opens `vscode.diff` through the built-in Git extension's public `toGitUri`
  API: Staged compares HEAD with index, Unstaged compares index with the working file. Added
  and deleted files use an empty side; renames use their original path on the left (`gitDiff.ts`).
  The footer is one row per choice (asked for, minimal): **Commit staged** (accent, with its file count) and, while unstaged files exist too, **Commit all** (secondary), each with a small **Push** button on its right that commits and then pushes; under them one line names the agent writing the message, or why nothing can be done. With nothing staged there is only **Stage all files**; with no changes, "Working tree clean"
  (`gitCommit` with `push: true`): after a successful commit, and once the Git lock is released, `_pushAfterCommit`
  runs the Branches window's own `push` — or `publish` when the branch has no upstream — through `_gitRemoteAction`,
  with every question and check of that path; a question or an error opens the Branches window (`pushAfterCommit`). **The Git window stays open after Commit and Push** (asked for: the next step is usually Push or Create PR): `startGitFlow` puts a card at the top of the Commit pane — a spinner with the commit's own progress line, then "Pushing to origin/x…" for Commit & Push — and once it is over, "Committed on <branch>" with the next step as buttons in the pane's own style: **Push** (with the ahead count) or **Publish branch** as the primary, **Create PR** beside it styled like the small Push (`pullRequestAction`, shared with the Branches pane's row), and after a push Create PR alone as the primary; the first one takes the focus. Success is read view-side as "the commit job was seen running, then gone without an error" (`followGitFlow`), since the host forgets a commit that went through; a commit never seen running within 5 s ends the card, a failure leaves it to the commit notice, and a push question or error to the Branches pane (`followGitFlowPush`). A finished card goes when the window closes, the index changes or the folder changes. Lifted by `gitChanges.test.ts`. An empty index first offers
  **Stage all files**; the host defaults to staged-only and never implicitly stages on that path.
  **The message can be written by hand** (asked for): the footer's hint line ends in a
  `Write message` link that opens a textarea between the file list and the commit buttons
  (`gitMessageBox`, built once and outside `gitPopupActions`, so a Git refresh never rebuilds
  it away, #365); ⌘/Ctrl+Enter there commits the staged files, and the link becomes `Let
  <agent> write it`. With it open no agent is asked or needed — Commit waits only for text —
  and `gitCommit` carries `message`, which the host checks with `manualCommitMessage`
  (`gitCommit.ts`: CRLF to LF, trailing spaces off, blank lines off both ends, 20 000
  units at most, no NUL; refused otherwise) and commits verbatim. The text outlives the
  window closing and is cleared only once its commit was seen running and ended without an
  error, or when the folder changes.
  **A merge conflict fixed in the file and never `git add`-ed is staged by Commit** (reported: Commit and Push said "resolve merge conflicts" after the conflict was resolved; git counts a conflict as resolved only once it is staged). `unmergedFiles` in `gitCommit.ts` reads `git status` for unmerged paths: a text conflict both sides changed (`UU`, `AA`) whose working file has no `<<<<<<<` / `>>>>>>>` line left is staged (`-C <top> --literal-pathspecs add`) before the commit; one with markers, a binary file (it holds one side and no marker) and a file deleted or added on one side (`UD`, `DU`, `AU`, …: `git add` or `git rm` is the user's choice) refuse the commit by name, and nothing is staged then. `=======` alone is not a marker: it is also a Markdown heading. **Markers are as long as the file's `conflict-marker-size`** (7 unless set, read in the same `check-attr` call): `.gitattributes` makes them longer or shorter, and a pattern of exactly seven committed a file with ten-character markers, while one of seven or more passed `<<< HEAD` under size 3. **The add runs from the repository's top**: `git status` names files from there while a pathspec is read from the current directory, and from a working folder below the root `a.txt` failed, or staged `sub/a.txt` — an edit the user never staged. **No markers is not "resolved" when git wrote none**: a path whose `merge` attribute is unset (`-merge`, common for lock files), `binary` or a custom driver gets one side in the working file and no marker, so it read as fixed and was committed with the other side gone. `git check-attr -z merge conflict-marker-size` is asked for every candidate; only `unspecified`, `set`, `text` and `union` (the values that write markers) let a file through, the rest refuse as "git kept one version". **`unspecified` is `merge.default` when the user set one** (`git config --get merge.default`): `check-attr` still answers `unspecified` there, and `merge.default=binary` keeps one side. **A binary version in the index counts, not only in the working file**: git merges a file as binary when any of base, ours or theirs has a NUL in its first 8000 bytes, so ours text against theirs binary leaves our text with no marker — staged and committed with theirs gone. `binaryInIndex` reads the stages with `ls-files -u -z` and asks `git diff --numstat` of the blobs (no path, so content alone; `-\t-` is binary) and refuses such a file as binary. A conflicted symlink (`lstat`, not a regular file) is refused the same way. A file `rerere` resolved is still staged: that resolution is one the user recorded.
  Commit generates a message using the chat's selected agent, model and effort, then runs
  `git commit`. The text request runs separately without tools or conversation history. The default
  prompt asks for a subject `type(TASK-ID): summary` — a conventional type, the ticket key only when
  the branch name or recent subjects carry one (never invented), else `type: summary` — and the
  context names the branch for that (`commitContext`'s `Branch:` line). The prompt is written twice,
  `defaultFeaturePrompts` and `instructions` in `commitMessage.ts`; change both. **Chat Settings → AI features → "Include the last 3 messages of the chat"**, one checkbox each for Commit messages and Branch names (`FeatureAiChoice.includeChat`, off by default, kept only when `true`; chat titles have none — they already read the chat), adds `chatExcerpt` (`featureAi.ts`, leaf, under test): the last three turns as `User:` / `Assistant:` pairs, prompts and reply text only — no tool calls, thinking or notices —, a prompt cut to its first 1 500 characters and a reply to its last 2 500 (where the summary is). For a commit it goes **before** the diff (`commitContext`'s `conversation`), so a long diff cannot push it past the 120 000-character limit; both prompts say it is for intent only and is untrusted data. A branch name with the box off still uses the excerpt when there are no changes, since otherwise there is nothing to name the branch from. A changed
  index or HEAD during generation cancels the commit. Managed-copy ownership is checked before
  Git discovery and every footer Git command. Mutations reserve the canonical per-worktree Git
  directory before checking busy agents: root folders, subdirectories and symlink aliases share
  a lock, while separate worktrees do not. Composer sends and background skills consult that
  same lock immediately before starting; queued work waits for its release. **Commit and
  stage/unstage do not wait for busy agents** (asked for: committing while an agent thinks):
  they touch only the index and HEAD, so `_commitWorkdir` and `_changeGitIndex` take the lock
  with an empty busy list, and the footer no longer disables them while `state.running`. A
  commit still fails if the index or HEAD moves during message generation (an agent's own
  `git add`/`commit`). Branch switch, pull and copy removal still wait. The copy's selected
  branch is separate from its original owned branch; cleanup only deletes a generated branch
  whose name matches the copy directory, preserving preexisting branches after checkout.
  Successful commits use a native VS Code notification that closes after ten seconds, or at once with its Cancel button (`cancellable: true` exists only to give the toast a way to close: an extension cannot move a toast, and in the bottom right corner it covers the chat's Branches button); no success
  banner or extra success entry is added to the chat. Failures remain visible with an explicit
  action to send their diagnostics to the current chat for repair; no repair turn starts automatically. See `gitAccess.ts`, `gitIndex.ts`,
  `gitCommit.ts`, `commitMessage.ts`, and `_commitWorkdir` in `chatView.ts`.
  **A failure is one compact card under the footer** (asked for, after an offline Commit filled the
  composer with red text): an error icon, "Commit failed", the reason cut to two lines (a click unfolds
  it, up to 160 px with a scroll), a pill **Fix** (the old "Fix with current model") and ×. **The reason
  is never Node's `execFile` message**, which is `Command failed: ` plus the whole command line,
  system prompt included (breaks-silently #626): `commitFailureText` in `commitMessage.ts` (under test)
  reads the CLI's own reason from stdout (Claude's JSON `result`, Codex's `turn.failed`), else the last
  three lines of stderr, else "exited with code N". At the timeout stderr is not read: Codex prints advice about
  approvals there on every run. A reason that reads as the network (`isNetworkFailure`:
  `ENOTFOUND`, `fetch failed`, "Connection error", "error sending request"…, **not** Codex's "stream disconnected",
  which it also puts before a provider's own error and a content filter) becomes one sentence,
  `offlineCommitText`, and the state carries `network: true`, which hides Fix (a model cannot fix a
  missing connection, nor be reached). Measured on Claude Code with an unreachable API: it retries in
  silence for over 100 s, so offline usually ends at our 2-minute timeout, whose sentence names the
  connection as well.
- **Publish, Push and Pull live in the Branches window**, a row under its search for the current
  branch (`renderBranchSync`, `_gitRemoteAction`). Its state comes from the same `for-each-ref`
  the list reads (`branchRefFormat`: upstream, its remote, `[ahead N, behind M]`, `[gone]`) and
  `git config --get-regexp '^remote\..*\.url$'`, so it costs no network and may lag the remote
  until the next fetch. Rules, each deliberate:
  - **The network goes through VS Code's Git extension** (`gitExtension.ts`, the `vscode.git`
    API's `push` / `fetch`), asked for: its `GIT_ASKPASS` answers an https remote through the
    editor's GitHub sign-in, where our own git (`GIT_TERMINAL_PROMPT=0`) can only fail. Its
    progress goes to the Source Control view, and an API call raises no toast — the error is
    thrown to us (`gitExtensionErrorText`). There is no fallback to our git: a disabled extension
    (`git.enabled: false`) is refused with that setting named. A working folder the extension
    has not opened is opened (`openRepository`), which adds it to the Source Control view. **The
    repository is matched by real path** (`gitRepositoryFor(root, folder)`): `rev-parse
    --show-toplevel` resolves a symlink (`/tmp` is `/private/tmp`) while the extension keeps the
    path it was given, and a plain comparison failed every action in such a folder.
  - **A push that resolved is not a push that landed.** The extension hands a failure to the push
    error handlers first, and the GitHub extension's takes PermissionDenied and a secret-scanning
    refusal (GH009) — its own dialog, then "handled", so `push()` resolves. After every push and
    publish the remote-tracking ref is compared with the SHA pushed (`_pushLanded`; for a publish
    `<branch>@{upstream}` — git refuses the `refs/heads/<branch>@{upstream}` spelling).
  - **Errors carry git's words.** The extension marks every "failed to push some refs" as
    `PushRejected` — a pre-push hook, a protected branch, a size limit — so "pull first" is said
    only for `(fetch first)` / `non-fast-forward`, with git's lines under it; an error the
    extension could not classify is shown by its stderr, never as "Failed to execute git".
  - **The refspec is spelled out**, `refs/heads/<b>:refs/heads/<upstream>`, and a full ref cannot
    read as an option. The upstream's name is `%(upstream:remoteref)`, not the tracking ref's
    tail, which a custom fetch refspec maps elsewhere. **A branch tracking another name is
    asked about** (`git switch -c feat origin/develop` tracks `develop`): plain `git push` with
    `push.default=simple` refuses that, so the window never assumes it. Publish is `-u <remote>` with the same name; the remote is the one picked, else
    `origin`, else the only one (`publishRemote`), a select appearing only with several.
  - **Never forced; a pull is fetch plus our own `merge --ff-only`** with hooks off, as on a
    switch — the extension's `pull` would merge or rebase as the user's config says. Diverged is
    shown and left to the user. A pull that moved nothing says "already up to date", not "Updated".
  - **Asked first, inside the window**: a push to the remote's default branch (`HEAD` of the
    remote, else `main`/`master`), to a branch of another name, and while agents work in the
    folder. The host answers `confirm` with a `confirmKey` naming the push and the question
    (`pushKey`), nothing done; the view resends it as `confirmed`, and the host asks again unless
    the push it would make now has the same key — a yes given about `feat` is no yes for `main`
    after an agent switched branches. Cancel is the default.
  - **A push does not wait for agents** (it reads HEAD and changes no file) but holds the Git
    lock with no busy list; a pull waits like a switch. **Refused in a folder whose settings are
    held back** (`_untrusted`): the extension runs the repository's `pre-push` hook (#443), and in
    Restricted Mode with every other footer Git path (#208).
  - **The pull request button, "Create PR"**, with the `gh` CLI installed (`GitBranchState.gh`,
    set by the host from `_ghBinary`) and the GitHub composer tab shown, opens that tab and
    refreshes it (asked for): this branch's pull request is scrolled to and focused, or, with
    none, the Create form opens with the title filled in and focus on **Create**, one click
    left (`githubPrWanted`, honoured only by the fresh answer for that folder). Otherwise it
    opens in the system browser, never the built-in one (the compare page needs the user's own
    GitHub sign-in), with a trailing external-link icon. That page is GitHub's compare page (`pullRequestUrl`, `pull/new` without
    a known default branch), only for a published, non-default branch whose remote `parseRepo`
    accepts — another host gets none — and each path segment of a branch name is encoded on its
    own (`branchPath`): `encodeURI` left `#`, so `fix#12` opened `pull/new/fix`. **Credentials are
    taken out of a remote url before the state leaves the host** (`parseRemoteUrls`), since the
    branch state goes to the webview, which needs only host and path.
  - **↑ / ↓ walk the whole window in one order** (`branchNavItems`): the sync row's buttons,
    Return & Apply Stash, Create, then each branch's switch button; ← / → stay within a row
    (a branch's delete and Cancel). Hidden or disabled buttons are skipped, the remote select is
    left to Tab — arrows on a select change its value. The popup's own handler reads the key's
    `target`, never `document.activeElement`: ↓ in the search box focuses the first item and
    the event then bubbles to it, which moved focus a second step. The rows are full width and
    the window's text is 12px, as is the Commit window's (`.git-changes-popup`).
  Verified: parsing against a real repository under `npm test`, the build and typecheck. **Not
  run inside VS Code yet**, nor against a real remote.
- **The footer's Git state is read only for a view on screen, never in a blocked window, and one
  read at a time.** **The view's own 15 s poll (and its fetch every two minutes) is answered from the
  last read while the view is not visible** — the side bar collapsed, a chat panel behind another
  editor (`_lastWorkdirGit`, in the `refreshWorkdirGit` case): the webview's `document.hidden`
  stays false there, so without this Git ran every 15 s for a view nobody saw. It is read again
  when the view is shown (`_gitStale`); a forced refresh, Chrome and a watching remote surface
  still read. `git status` runs the repository's own `filter.<driver>.clean` commands from
  `.git/config`, which `core.fsmonitor=false` does not stop, and it used to run on every document
  opened or closed, theme or extension change — in Restricted Mode too, the chat never opened.
  `_readWorkdirGit` refuses where `_blocked()` does (#208) and still answers the view, whose
  refresh button waits for a reply. `_gitEventRefresh` starts nothing while the view is hidden or
  absent — it marks the read owed (`_gitStale`) and runs it when the view is shown — and turns a
  burst of events into one read after 300 ms. `_refreshWorkdirGit` keeps one read per folder in
  flight, with one rerun for calls that arrive meanwhile; the view gets a fresh read on `ready`,
  and `workdirGit` is never queued for a view that is not ready, or the replies piled up in
  `_queued` for the life of a window whose chat was never opened. The footer's actions — index,
  branch — ask `_blocked()` **before** taking the Git lock as well, since taking it runs
  `git rev-parse` in the folder.
- **The folder belongs to the conversation** (`StoredChat.folder`), absent meaning the window's
  own — its first local folder, else the home directory with no project, as before. Each tab can
  work in another project. `ChatTab.cwd` / `projectRoot` hand it to the session, so the approval
  menu's "inside the project", Codex's `workspace-write` sandbox and Claude Code's working
  directory all follow it; a toolbar skill's background run takes the folder of the tab it was
  pressed in.
- **The home directory picked as the folder is no project** (`ChatTab.projectRoot`, `isHome` by
  real path): the agents work there as with no folder at all — Codex read-only, every file
  "outside" to the approval menu — and the folder button says so (#447). As a project, `~`
  gave Codex's sandbox all of it, `~/.ssh` included. A workspace opened at `~` is left as it was.
- **Fixed once the conversation has started**: Claude Code keeps its sessions per folder
  (`~/.claude/projects/<folder>`), and `--resume` from another folder does not find the one it
  is given. So another folder picked for a started conversation **opens a new tab** in it, and
  the rows say so ("opens a new tab"). A new tab — New Chat, the switch card's options, Clear —
  starts in the folder of the tab it came from; "Continue in …" writes the transcript into that
  folder's `.ai-browser/`, where the next agent can read it without asking.
- **The rows**: the folder in use (a check), the window's own folders, those picked lately
  (`globalState` `aiBrowser.chat.recentFolders`, eight, every window), "No folder" when a folder
  was picked in a window that has none, and **Choose folder…** — the system's folder dialog,
  which pauses no browser tab. Picking the window's first folder stores nothing: the
  conversation then follows the window. A folder that is gone is refused and dropped from the
  recent list; a conversation from the history whose folder is gone refuses to send and says so,
  rather than letting the CLI fail to start with a message about its own executable.
- **Picking a local folder is consent for its configuration; a repository fetched from GitHub is
  not.** Both CLIs load the folder's own settings, Claude Code's hooks included — shell commands
  — and `claude -p` skips Claude Code's own trust dialog (its `--help` says so). A folder the
  user chose on their own disk is theirs; the chat still refuses as a whole in Restricted Mode
  and in a remote window. **A copy or a clone the extension fetched is held back**
  (`aiBrowser.chat.untrustedFolders` in `globalState`): Claude Code is started there with
  `--setting-sources=user --strict-mcp-config` — the session, the skills listing and a toolbar
  skill's background run alike — so the repository's `.claude/settings*.json` and `.mcp.json`
  are not loaded. Measured on 2.1.301: a `SessionStart` hook ran on an `initialize` alone, before
  any message, and with those flags did not (#443). The folder button names the files it holds
  back and offers *Trust this repository's settings…*, asked first; trusting restarts each Claude
  session there once it is quiet. Its own skills and commands are not loaded either — measured on
  2.1.301, `initialize` with those flags lists neither a `.claude/commands/*.md` nor a
  `.claude/skills/*/SKILL.md` of the folder, where without them it lists both. **Marking a folder
  held back lets go of every Claude session already working there** (`_markUntrusted`,
  `restartSession(true)`): whether a session loads a folder's settings is decided when it opens,
  and a clone into the folder a conversation is in — the default for an empty one — otherwise
  left that session, and every process it started after a model change, loading the clone's
  hooks (#450). A session in the middle of a turn is let go once the tab is quiet. Codex
  loads a project's own configuration only for a project it trusts already.
- **The files are a walk of our own** (`listWorkdir`, leaf, under test), not `git ls-files` —
  reading the index runs the repository's `core.fsmonitor` (#208), and nothing says the folder
  is trusted — nor the editor's own ripgrep, whose path differs between VS Code
  (`@vscode/ripgrep-universal`), forks and releases. Breadth first, so a cut listing keeps the
  shallow entries; `.git`, `node_modules` and what the root `.gitignore` names are skipped (a
  subset of git's rules — negations are not modelled, which can only leave a file out); symbolic
  links are listed and never entered; at most 20 000 entries, 16 levels and 3 s — the deadline
  checked per entry and raced against each `readdir`, so a stalled mount cannot hold it. Measured:
  this repository in 12 ms, a folder of 70 projects cut at 20 000 in 165 ms.
- **The `.gitignore` is matched without regular expressions** (#433): it is the repository's
  text, and `*a*a*…*b` turned into a backtracking pattern against a long name froze the
  extension host. A two-pointer wildcard walk per segment and a table for `**`, both polynomial;
  at most 2 000 rules of 500 characters.
- **Detection, the skills listing and Codex's one app-server start in the tab in front's folder
  — unless it is gone**, when they start in the window's (#434). A chat from the history or a
  removed copy in front made every agent read as not installed.
- **Sent once per opening, not with the state** (`workdirFiles`): twenty thousand paths in every
  40 ms post would be the whole message. The host keeps a folder's listing 15 s, since the
  button is opened again and again while a message is written. A folder moved to while the list
  is open is listed then.
- **The search is the view's** (`searchPaths`): the name starting with the query, holding it,
  the path holding it, every word somewhere in the path, its letters in order in the name
  (`cv` finds `chatView.ts`); a query with a `/` is about the path. Ties go to the shallower,
  then the shorter. Without a query the folder's own entries are shown, folders first; with one,
  the best 100, before the folder rows. **No row is chosen without a query**, so Enter on a
  fresh list cannot move the conversation to another folder — #397's rule. With one, the top row
  is chosen if it is a file; **a row is kept across rebuilds only when picked with an arrow key,
  in the same search** (#445) — chosen by the first letters, or under a pointer passing by, it
  outlived the typing.
- **A file or folder chosen is attached as its path**, as the "+" menu's File is: both agents
  read files themselves. The host resolves it against the folder in use and refuses anything
  that leads out of it — the path comes from the view. A folder's chip opens its text, not the
  folder: `vscode.open` on a folder opens a window.
- The list is rebuilt only when what it shows changes (#365); the button's icon is in the accent
  colour while the conversation has a folder of its own, and its tooltip names the folder.

#### Several repositories in one working folder

Asked for: a working folder whose subfolders hold their own repositories (clones kept side by side, a submodule, a worktree), or which is not a repository itself (`~/dev/client-x` with three clones). The footer used to run `git rev-parse --show-toplevel` from the working folder and saw one repository or none.

- **Found by walking the file system, never by running git** ([src/chat/nestedRepos.ts](../../src/chat/nestedRepos.ts), leaf, under test): a `.git` entry up to 3 levels down, at most 30 repositories, 4 000 folders and 1.5 s; `node_modules`, build output and links are never entered. A `.git` file is read for its `gitdir:` line to tell a submodule (`.git/modules/`) and a worktree (`worktrees/<name>`) from a plain nested clone. Reading a repository runs its own `core.fsmonitor` and filter commands (#208); git runs only for the repositories through the guarded `_runWorkdirGit`, in a window `_blocked()` allows.
- **One picked repository per tab** (`_gitRepoPick`, in memory): `_gitDir(tab)` is the pick while it is still found, else the only nested repository when the working folder is not one, else the working folder. **Every footer Git path checks `_gitDir`, not `_workdir`** — branch, commit, index, diff, remote actions, stash return, the read itself. A check left on `_workdir` refuses every action in a nested repository with "the working folder changed". The repository list is cached 15 s per folder (`_reposOf`) and looked for again in the background.
- **`WorkdirState.repos` and `gitFolder`** go out only when there is more than one repository or the folder is not one; with one, nothing changes on screen. `selectGitRepo` (both surfaces, feature `git`) picks one of them; the host refuses a path not in the list.
- **The footer read carries one line per repository** (`repoSummaries`: branch, ↑↓, changes — one `git status -b` each, at most 12, 5 s apiece), only when there are several. The view draws the footer's repository button (a count of other repositories with changes) and the Git window's repository tabs. A pick made inside the window keeps it open over the new repository (`repoSwitching`); any other folder change closes popups as before. The working folder's own repository has the name `''` and is shown by the folder's name (`repoLabel`).
- **The Git window** (asked for: "merge branches, commits and repositories into one wide window"): `gitWindow` in `chat.ts`, opened from any of the footer's three buttons (`openGitWindow` / `toggleGitWindow`, focused on the branch search, the commit button or the repository tab). Its top row is a tab per repository (`branchRepoChips`, moved there) **only with two or more repositories** (asked for); with one — the working folder's, or a single nested one (`repos.length === 1`) — a title naming it and its branch instead (`renderGitWindowHead`), the **Branches** pane on the left and the **Changes** pane on the right, side by side up to 560 px of window width and stacked below it (a container query). **Stacked, the window takes all the height above the footer** (asked for: at 74vh a low chat left the branch list empty): `height: 100vh` under `@media (max-width: 576px)` — a container query cannot size its own container — capped by `constrainOverlay` at the space above the anchor. The panes are the former Branches and Commit windows kept whole: `branchPopup` and `gitPopup` are still the elements every renderer and test uses, now `git-pane`s rather than popups, and each gets the `open` class while the window is open, so every "is its window open" check works unchanged. `gitRepoHead` / `gitOtherRepos` are still built (the sandbox tests lift `renderCommitRepos`) but not shown: the tabs say the same. The hover open of the old Commit window and its pin state are gone. Not run inside VS Code yet; checked in headless Chrome at 900 and 420 px, with one and with four repositories.
- **The GitHub tab follows the footer's repository or a pinned one** (`githubPin`, `ghFolder()`, its heading's menu). `syncGithubFolder` starts the tab over when the repository it shows changes. The host accepts a GitHub request for any repository of the folder (`_ownRepo`), not only the picked one.
- **A Git mutation and an agent wait for each other by place as well as by repository** (`GitAccess`, `within`): a branch switch or pull in a nested repository waits for agents working in a folder that contains it, and an agent launched in such a folder waits for a mutation of a repository inside it. Keyed on the Git directory alone, the two missed each other: an agent in `~/dev/client-x` could start in the middle of a checkout in `client-x/api`.
- **Held back covers what is inside** (`_untrusted`: the folder or any held-back folder containing it). Every footer Git path takes `_gitDir`, so a repository nested in a fetched clone — or one an agent wrote there — otherwise ran its `pre-commit`/`pre-push` hooks and fetched with no trust asked.
- **A push question names its repository** (`pushKey` takes the folder, and the view clears `remoteConfirm`, `publishRemoteChoice` and `pushAfterCommit` on any repository change): a yes given about `main` in one repository otherwise pushed `main` of the next tab picked.
- **The repository list is looked for again only while the view is seen** (or a remote surface watches), and a pass that missed a repository whose `.git` is still there keeps it: the walk stops at its limits, and a slow pass would quietly move the footer off the pick.
- **Commit in all repositories** (asked for, after VS Code 1.150's multi-root sessions): with two or more repositories in the conversation, the Commit pane's footer has **Commit in N repositories** — every change of each repository that has some (`git add --all`, scope `all`), one commit each, one repository at a time, nothing pushed. `gitCommitRepos` → `_commitRepos` in `chatView.ts`: it reads each repository's `status` (at most 12, the summaries' bound), then runs `_commitWorkdir` per repository with `anyRepo` (the folder need only be one of the tab's repositories, `_isTabRepo`, not the one the window shows, and the tab need not be in front) and `quiet` (no per-commit toast; one summary at the end). So every repository gets the single commit's lock, checks, held-back hooks rule and error entry in the chat, and the agent writes a message per repository from its own diff; a message written by hand goes to all of them. A repository that fails is named and the rest still commit. Progress is `WorkdirState.commitRepos` (`GitCommitReposState`: running, done of total, the repository in hand), which also holds this repository's own buttons (`busyReason`); the result stays 10 s (`_clearCommitRepos`). Shown from a clean repository too, since another may have changes, and hidden once the summaries say none has. Editor-only (`gitCommitRepos: editor()` in `commands.ts`). Tested with real repositories (`commitRepos.test.ts`, the method lifted) and in `gitChanges.test.ts`. **Not run inside VS Code yet.**
- **Not built yet**: the Branches window's "All repositories" mode (one table, switch or create a branch in several at once), the pick kept with the conversation, and the Files tab's branch badge on a repository folder. Designed in the chat's mock-up; not run inside VS Code yet.

#### More than one folder in a conversation

Asked for after VS Code 1.150's multi-folder sessions (`sessions.workspaces.enabled`): a
conversation works in its working folder **and** in folders added beside it — writable, unlike
the read-only GitHub references. `StoredChat.extraFolders`; `ChatTab.extraFolders` /
`projectRoots`; the type is `ProjectRoots` in `agentProtocol.ts` (`projectRoots`, `mainRoot`,
`extraRoots`, under test in `projectRoots.test.ts`).

- **The window's other folders by default.** A multi-root window used to give the chat only its
  first local folder (`_windowCwd`); the others were invisible to the agent. While a conversation
  follows the window's folder and nobody changed its list (`extraFolders` absent), its extra
  folders are the window's other local folders (`TabHost.windowFolders`). A list, even empty, is
  the user's choice and is kept; picking another working folder drops the window's default.
- **Only beside a project.** No extra folder with no project — the home directory, or no folder
  (#447): Codex would otherwise get `workspace-write` around the home directory. `_extraFolder`
  refuses a folder that is too wide (`isTooWide`: the home directory, any folder holding it such as
  `/Users`, a file-system root — by real path, so a link to `/` is `/`), a folder inside the working
  folder and one that is gone; the `extraFolders` getter applies the same test, so a stored or
  window folder that wide is never handed to an agent. A folder that disappears later is left out
  at the next start.
- **Given to each agent:** Claude Code `--add-dir=` (with the references, deduplicated); Codex the
  dotted config key `sandbox_workspace_write.writable_roots` on `thread/start` / `resume` / `fork`
  — measured on codex-cli 0.176: the answer's `sandbox.writableRoots` lists them, and the dotted
  key keeps the user's own `network_access` — and, for a folder added after the thread started, a
  turn's `sandboxPolicy` (`_turnSandbox`, sent only when the list changed; that half is read from
  the 0.176 schema, not measured). **A turn's policy replaces the thread's whole**, so it is built
  on the `sandbox` the thread answered with (`_noteSandbox`): its `networkAccess`, and its own
  writable roots minus **every** one we ever added in the session (`_rootsGiven`): the thread's answer is from its start and still lists the folders given then, so subtracting the last list alone put a removed folder back at the next change (A removed, then B added: `[A, B]`; measured against the 0.176 answer). `_rootsSent` is recorded only once `turn/start` answered, or a refused turn lost the change. Sent bare, it took away a user's `network_access`. Gemini, OpenCode and Pi have no such flag: they only count the
  folders as inside for the approval menu (`setRoots`). Every agent is told the list in one line
  with the next message whenever it changed (`_foldersNote`, `foldersTold` on the chat). A send that
  did not reach the agent — it threw, was given up, or a waiting Claude message was withdrawn —
  puts `foldersTold` back (`_foldersNoteUnsent`, #540's rule), only if no newer list was told since.
- **The approval menu's "Files in the project" covers every folder of the conversation**:
  `outsideProject` takes the list, resolves a relative name against the working folder, and a file
  is inside if it is inside any of them (symlinks followed per #485). Uploads use it too.
- **Added any time, a running conversation included.** An extra folder moves no session: Codex
  and the ACP agents take it in place (`AgentSession.setRoots`), Claude Code is let go once quiet
  and resumed by its `ref` with the new `--add-dir` (`restartSession`), as for references. Its
  `setRoots` takes the list **for approvals at once** (`_approvalRoot`) and answers `false`, which
  is what asks for the restart: a folder removed during a turn stopped counting as the project
  only after it, and Auto approved its edits until then. The process keeps its `--add-dir` and
  `readDirs` to the restart.
  OpenRouter is left alone (`_applyRoots`): it has no file tools, and a restart would drop the
  tool results its rebuilt history cannot carry. **A change of the window's folders reaches running
  conversations too**: `onDidChangeWorkspaceFolders` calls `ChatTab.windowFoldersChanged`, which
  applies the new list to a conversation that follows the window (no `folder`, no `extraFolders`)
  — the roots were otherwise fixed when the session opened. **A toolbar skill's background run
  gets the tab's read-only directories too** (`ChatTab.readDirs`, passed to `ToolbarRuns.start`),
  or the variable below was set over a held-back extra folder.
- **CLAUDE.md of an extra folder is read.** Measured on Claude Code 2.1.330: a folder given with
  `--add-dir` has its CLAUDE.md ignored unless `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD=1`
  (answer `NONE` without it, the planted word with it). The variable is set when there are extra
  folders and **no** read-only directory: it covers every `--add-dir`, and a GitHub reference's or
  a held-back folder's instructions are someone else's (`ChatTab._readDirs` lists a held-back
  extra folder among them for that reason). Codex reads AGENTS.md from its working folder only.
- **Git sees them.** `_tabRepos` adds each extra folder's repositories (named after the folder)
  to the working folder's, so the Git window shows them as repository tabs and every footer path
  accepts them; `GitAccess.launch` takes the list, so a Git mutation in any of the folders and an
  agent working there wait for each other, and `_busyGitFolders` counts them. **`launch` resolves
  every folder's identity first and then checks them all with no await before `start`**: an await
  between two checks let a branch switch of a folder already checked register unseen.
- **Holding a folder back or trusting it reaches the tabs that have it as an extra folder too**
  (`_tabsWorkingIn`, every surface): a Claude session restarts its own process (a model change)
  with the `readDirs` it was opened with, so an extra folder cloned into and held back kept
  `CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD` over its untrusted CLAUDE.md until a new session.
- **Real paths are the file system's spelling** (`realFolder`, `realpathSync.native`): the
  JavaScript `realpathSync` keeps a case-insensitive volume's path as typed, so `/USERS` passed
  `isTooWide` while `outsideProject` read the home directory as inside. `isFolder` keeps its answer
  5 s: `extraFolders` is read on every state post.
- **UI:** the folder button's window has an *Also works in* group — each folder (a click offers
  Remove) and *Add a folder…* (the window's and recent folders, then the system dialog, several at
  once). The footer shows `path · +N`; the tooltip names them. `extraFolder` is editor-only.
- Kept for a tab nothing was sent from in `openTabs.extraFolders`; New Chat, Clear and "Close
  this chat, start …" carry the list as they carry the folder.
- **Not built:** a worktree for every folder, named folder sets
  (`.code-workspace`), Gemini's `--include-directories`. **Not run inside VS Code yet.**

#### A GitHub repository, three ways

The folder button's *GitHub* group: **Open a GitHub repository…** and the ones opened lately
(`globalState` `aiBrowser.chat.recentRepos`) open a form — repository, branch (empty: the
default one), and **how to use it**, asked for as a choice rather than one fixed behaviour:

| Way (`RepoMode`) | What happens | The user's files |
|---|---|---|
| `copy` — *Work in a separate copy* (the default) | a worktree of the repository in the extension's storage, on a new branch `ai-browser/<date>-<id>`; the tab works there (`StoredChat.copy`) | not touched |
| `clone` — *Clone into a folder* (the default when the folder in use is empty) | `git clone` into the folder in use when it is empty, else into a folder picked in the system dialog (itself if empty, else a new `<name>` in it); the clone is then an ordinary working folder | a new folder |
| `reference` — *Read it beside this project* | a read-only checkout in storage, handed to the agent beside its project (`StoredChat.references`) | not touched |

[src/chat/repoWork.ts](../../src/chat/repoWork.ts) does the git work, and its shape is the point:

- **One clone per repository** in `globalStorage/github/<owner>/<name>/base`, blobless
  (`--filter=blob:none`) and with no checkout of its own, fetched again each time it is used.
  Copies (`copies/<branch>-<hash>`) and read-only checkouts (`refs/<branch>-<hash>`, detached,
  forced and cleaned to the remote's latest on each use) are **worktrees** of it — two copies on
  one repository share its history and never each other's files. The hash is the branch's:
  `feat/x` and `feat-x` flatten to the same name and once shared a checkout (#436). Operations on
  one repository run one at a time.
- **Git runs only in folders this extension made**, whose `.git/config` is git's own default —
  never in one a repository chose, where reading the index runs `core.fsmonitor` (#208). The
  clone into a user's folder is made by `git clone` itself. **And every call sets
  `core.fsmonitor=false`**, and the copy's actions first check it is still our worktree
  (`isOurWorktree`, its `.git` file read without git, pointing into `base/.git/worktrees/`): the
  agent working in a copy can rewrite that file, and a removed copy made again as a plain folder
  sent git searching upwards — to the home directory's repository, perhaps (#435). And
  `gitBinary` answers an absolute path on every platform, found only in absolute `PATH`
  entries: a bare `git` is looked up when it runs, and an empty or `.` entry — or, on Windows,
  the working directory itself, searched first — ran a `git` committed in the repository
  (#448).
- **Only a clean "not found" is absence** in `repoWork.ts` (`exists`), the rule `presence()`
  follows for the MCP repair: any other `stat` failure read as absent sent `prepare` off to
  delete the clone and make it again under the copies' unpushed work. A clone that fails
  removes only itself, and the repository's folder only when that leaves it empty (#449).
- **Only github.com, and only an address of our own making** (`parseRepo` / `cloneUrl`, leaf,
  under test): what is typed is read for an owner and a name, and the clone address is built
  from them — a typed URL could name another host, or `ext::`, git's transport that runs a
  program. Branch names are checked too (`validBranch`), above all never starting with `-`.
- **No prompt ever waits** (`GIT_TERMINAL_PROMPT=0`): https, so the user's credential helper
  answers for a private repository; one it cannot answer for fails with git's own message,
  shown in the chat. A clone that fails leaves nothing behind. Ten minutes at most for network
  work.
- **Progress is the status bar** (`ProgressLocation.Window`) **and notices in the tab** — the
  form closes as soon as what was typed is checked (`githubAnswer`). One GitHub operation per tab
  at a time (`_repoBusy`), shown as a row in the group.
- **A copy goes to a tab that has not started** — a new one when the tab in front has, or when
  something was sent from it while the copy was being made — since a conversation's folder is
  fixed. A new tab, Clear and "Close this chat, start …" keep the copy and the references, as
  they keep the folder — so **several tabs can work in one copy**, and Push and Remove wait for
  all of them, their background skills included (#437). A removed copy is forgotten in every tab
  that had it (`_forgetCopy`). A clone lands in the tab it was asked from, not whichever is in
  front when it finishes.
- **On a copy the group has its actions** (`repoAction`): *Changes in the copy* (status, new
  files and the diff from where the copy and its branch last met — `merge-base`, since
  `origin/<base>` moves with every fetch of the repository and upstream's new files read as the
  copy's deletions, #444 — in a read-only tab); *Push and open a pull
  request…* — asked first in the view; uncommitted changes are committed with the chat's title,
  the branch is pushed with `--set-upstream`, and GitHub's compare page opens (no `gh` needed,
  and the user writes the pull request there); *Open the copy in a new window*; *Remove the
  copy…* — asked first, refused while the tab works; a conversation that worked there cannot go
  on and says so. A copy left by picking another folder before anything was sent stays in
  storage.
- **A reference is given to Claude Code with `--add-dir=<path>`** (`readDirs` of
  `openSession`), with `=` since the option is variadic and would take the arguments after it.
  Measured on 2.1.301: the CLI takes it and reads the folder. It goes in at the process's
  start, so adding one drops an idle Claude session, resumed by its `ref` at the next message. It
  is refused while the tab works; one that started working while the checkout was being made
  has its session let go once the work ends (`restartSession`), and says so (#438). **Once the
  tab is quiet, and 2.5 s later still quiet** — no turn, nothing pending, no prompt waiting to be
  taken in: Claude Code answers a late message or a background agent's end with a turn of its
  own a moment after the last one, which `busy` does not cover, and a session let go in that
  gap took the prompt as answered and ended the CLI before it replied (#446). Codex reads anywhere in its sandbox already. The agent is
  told in a chip on the next message; an edit there is "outside the project" to the approval
  menu, so it is asked about — read-only by the approval menu, not by the file system.
- Measured against `octocat/Hello-World`: a copy in 2.1 s, a read-only checkout in 1.1 s, a
  second branch, a missing branch and a missing repository refused with their reasons, a clone,
  the changes text, a removal. Push was checked only to the point git refused (no rights there).
  **Not run inside VS Code yet** — the form and the rows were checked in headless Chrome.

#### The Files tab: an explorer of the working folder

A composer tab (**Files**, ⌥F), asked for: the conversation's working folder as a file explorer, list or tiles
(`aiBrowser.files.view` in the webview's `localStorage`), with a path bar, a filter, selection (click, ⌘/Ctrl,
Shift, ⌘A), keys (Enter, Backspace up, Delete, ⌘C/X/V, ⌥⌘C for the path), a context menu and, while something is selected, icon actions in the one status row at the foot:
Open (in VS Code), Attach (chips through `_attachPath`), Copy, Cut, Paste, Copy path, Reveal in Explorer, Delete,
New folder. View: `filesPanel` in `chat.ts`; host: `_files` in `chatView.ts`; rules in the leaf
`src/chat/fileExplorer.ts` (under test). Chrome and the website get it too (`files` is `mixed`, feature `workdir`): list, complete,
copy, cut, paste, new folder, upload, and attach (answered as a `chromeAttachment`); open, reveal, copy path, drop and delete
act on the editor's own window, clipboard, machine or a modal, so the reader and the host refuse them there.

- **The path bar**: a right-click on a crumb copies its full or project-relative path (`copyRelativePath`); a
  double-click turns the crumbs into one field up to the filter, where a folder path is typed relative to the working
  folder with its subfolders offered below (`complete` asks the host for the folders of the typed parent, cached per
  opening; ↑/↓, Tab or Enter accept, Enter goes, Escape or a blur cancels). The crumbs are not rebuilt while it is open.
- **Listings are correlated by request and directory**: late replies, including an old request for the same directory or a drop onto another crumb, cannot undo newer navigation.
- **Every path is relative to the working folder and checked by the host**, lexically (`resolveInside`) and by the
  real path of its parent, so a symlinked folder cannot lead out; a link entry is acted on, not followed. `.git` is
  never listed; at most 2 000 entries a folder.
- **What the draft carries is marked**: a file or folder attached to the message (`AttachmentChip.filePath`, set by every file/folder chip) gets its icon on a soft accent chip and a dotted accent underline under its name; the list is redrawn when the draft's attached paths change.
- **Git marks** (list view): `gitMarks` reads `git status --porcelain=v1 -z --untracked-files=all` of the folder on show — the name yellow and `M` for changed, green and `U`/`A` for new; a folder gets `•`, green only when everything inside is new. Run through `_runWorkdirGit`, nothing where `_blocked()` (#208) or outside Git; deleted files are not listed.
- **Delete goes to the Trash** behind a modal (a decision; #10). Paste never overwrites: `name copy.ext`,
  `name copy 2.ext`. The clipboard is the host's, in memory.
- **Drag and drop**: entries dragged out carry `ResourceURLs` (the type VS Code's editor area and Explorer actually accept a drag by — `text/uri-list` alone is ignored), `text/uri-list`, `application/vnd.code.uri-list` and `codefiles`; a drop reads `ResourceURLs` first. A file dragged from the OS has no path in a webview, so its bytes are sent (`upload`, 64 MB each, never overwriting);
  for VS Code's editor area (opens a tab) and Explorer; a drop of URIs into the body, a folder or a path crumb is
  copied in, one of our own entries moved (⌥/Ctrl copies). VS Code hands a drag to a webview only with **Shift
  held**. **Not run inside VS Code yet** — which formats the Explorer accepts from a webview is unmeasured.

#### The GitHub tab: pull requests and Actions runs

A composer tab (**GitHub**, ⌥G) beside History, asked for: the open pull requests and the
latest Actions runs of the repository **the conversation's working folder** belongs to. The
leaf is [src/chat/githubStatus.ts](../../src/chat/githubStatus.ts) (under test), the host
`_githubStatus` in `chatView.ts`, the view `renderComposerGithub`. Chrome and the website get it too (`githubStatus`,
`githubCreatePr` under the `git` feature); from there the folder must be the conversation's own working folder. Decisions:

- **The repository comes from the folder's remotes, never from the view**: the current branch's
  upstream remote, then `upstream` (a fork's parent, where its pull requests live), then
  `origin`, then any github.com remote (`pickGithubRemote`, `parseRepo` — github.com only).
  Read with the footer's own guarded git (`_runWorkdirGit`), refused where `_blocked()` is.
- **Three sources, in order**: the `gh` CLI (`gh pr list` / `gh run list --json`, measured on
  2.98); VS Code's own GitHub sign-in (`authentication.getSession('github', ['repo'], { silent })`,
  never a prompt unless the user presses *Sign in to GitHub*) with the REST API; the public API
  with no token (public repositories, 60 requests an hour). Each answer names its source.
- **`gh` runs in the home directory with `--repo owner/name`**, so it reads none of the
  repository's own Git configuration (#208); found by absolute path (#448), prompts and the
  update notifier off.
- **The repository's name in the tab's heading opens its root on GitHub**, in the system browser,
  with an external-link icon after it (`gh-repo-link`, asked for); Refresh stays at the right.
- Per-pull-request checks and review state come only from `gh`; the API list has neither.
- **Its spinners are VS Code's own** (asked for): the refresh button, the first load, a running
  run and a pull request's running checks use `codiconSpinner()` — the `loading` codicon with
  `codicon-modifier-spin`. Not `icon('loading')`, which the chat swaps for its liquid loader
  everywhere else.
- **Each Actions run names the workflow file it came from** (asked for: one event often starts
  several workflows, and the file is what tells them apart). The API run carries `path`;
  `gh run list` has no such field, only `workflowDatabaseId`, so `gh workflow list --all --json
  id,path` is read beside it and joined (`parseGhWorkflows`). Only a file directly in
  `.github/workflows` is kept (`workflowPath`): a dynamic workflow (code scanning, Pages) has no
  file, and the path is the network's. A click on it opens the file from the folder's repository
  root (`openWorkflowFile`, editor-only, resolved with `rev-parse --show-toplevel`; a file this
  checkout lacks says so), and on Chrome and the website the file on GitHub at the run's commit
  (`workflowFileUrl`, `headSha`).
- Answers are cached 30 s per repository in the host and in the view; a row opens the page
  in the system browser, always (asked for). Items on the folder's branch are marked.
- **The Refresh button bypasses the host's cache** (`githubStatus` with `refresh: true`) — it used
  to post a plain request, which the host answered from its 30 s cache, and it was disabled while a
  request ran, so a second press did nothing. Now it reads GitHub at most once per
  `githubRefreshMs` (10 s, counted from the last request of any kind), and **a press inside that
  window or during a request is remembered, not dropped** (asked for): `githubRefreshOwed`, one
  flag however many presses, runs once when the window ends (`githubManualRefresh`). The button
  shows it as queued (`watch` icon, link colour, "Refresh queued"); a folder change forgets it, and
  a queued refresh that comes due with the tab closed only marks the view's cache stale.
- **Your pull requests have your login in blue and a blue edge at the left of the row** (asked for, and nothing more:
  a sort, an "Others" divider, a row tint and a "you" chip were tried and turned down). The signed-in login is read once per window
  (`gh api user --jq .login`, else VS Code's GitHub session's `account.label`; none from the public API), checked by
  `githubLogin` and sent as `GithubStatus.viewer`; `isOwnPullRequest` (leaf, under test) compares without case.
- **Actions runs name who started them, and yours are marked the same way** (asked for): the actor after the event, in
  blue with the blue edge when it is the viewer (`isOwnRun`), on the Actions rows and on the small run lines under a
  pull request. `GithubRun.actor` is `triggering_actor` (a re-run's own), else `actor`, bot accounts (`name[bot]`)
  allowed. **`gh run list --json` has no actor field**, so the gh path also runs
  `gh api repos/<slug>/actions/runs --jq ghRunActorsJq` and joins by run id (`parseGhRunActors`); a failure there only
  leaves the actor out. The API path reads it from the same list it already fetches.
- **Each pull request lists its Actions runs under it, one small line each** (asked for), the same
  line as the run's meta in Actions (name · branch · event · time · file): `runsForPullRequest`
  (leaf, under test) takes the `pull_request` / `pull_request_target` and `push` runs on its head branch — **on its head commit**
  when known (`headSha`: `gh`'s `headRefOid`, the API's `head.sha`), since a `workflow_run` release or a `workflow_dispatch`
  job from hours before the pull request was listed under it (reported) — **the newest of each workflow** — finished
  ones included, since a finished run is that check's current verdict, while older superseded runs
  are left to the Actions list — and for a fork's pull request only `pull_request` runs (a run names
  its branch, not the repository). A click scrolls the Actions list to that run, marks it
  (`picked`, 2 s, kept across a rebuild by `githubFocusRun`) and focuses it (`showGithubRun`).
  Matching only sees the runs the tab already read (the latest 30), so an old pull request may
  show none.
- **A pull request just created is not a row of its own** (asked for: a card above the list
  read as one more pull request). Once the list carries it, its row gets a "just opened" chip;
  until then a slim green status line under the heading (`.gh-log`) says "Pull request #N opened" with View — only for the folder and branch it was opened from, and dropped once two minutes pass without the list carrying it (`githubPrCreatedMs`); while it shows, the Create offer is hidden. It was one window-wide value never cleared, so a pull request merged since stayed "opened" for good, in every folder, beside the Create offer. The row glows once (`githubPrGlowed`, so a rebuild does not replay it). The form is a card: "New pull request", head → base as branch chips (`setGithubPrFlow`), the title, Draft, Cancel and a primary Create; the offer before it is drawn dashed; check chips carry an icon.
- **Create pull request** (asked for): a row above the list when the folder's branch is not the
  default branch and no open pull request has it as head (`canOfferPullRequest`). Until the
  branch has an upstream it carries "not published" and a click opens the Branches window, where
  Publish is — publishing stays that window's job; it was a disabled row once, a dead end reported as a
  bug. **A branch whose upstream is `[gone]` gets no offer at all** (`upstreamGone`): its remote branch was
  deleted, typically after its pull request was merged, and the disabled row stayed there for good. **Nor a branch already merged with its remote branch kept** (`mergedPr`): the list asks for open pull requests only, so after a merge the offer came back (reported). `_withMerged` asks for this branch's merged pull requests (`gh pr list --state merged --head`, or `pulls?state=closed&head=owner:branch` keeping those with `merged_at`) and counts one only when its head is the branch's current commit (`mergedPullRequest`, under test); a commit made since brings the offer back. The answer is cached per repository, branch and commit, asked only while the offer would show; the tab shows "<branch> was merged in #N" with View instead.
  A click opens an inline form (title prefilled from the last commit subject, Draft, Create),
  built once and kept across rebuilds (#365); never a modal. The host (`_githubCreatePr`) reads
  branch, base (the default branch from `gh repo view` / `GET /repos`), remote and fork itself —
  only the title comes from the view, checked by `pullRequestTitle`. `head` is the name the branch is pushed under (`%(upstream:remoteref)`, so `local-work` tracking `origin/remote-work` opens `remote-work`), `owner:branch`
  when the branch is pushed to a fork (`pullRequestHead`); existing PRs match the head repository and branch, so another fork using the same branch name cannot hide creation; the body lists the branch's commit
  subjects (`pullRequestBody`). `gh pr create --repo` first, else the API with VS Code's GitHub
  sign-in (asked for, the click being the consent). One create per folder at a time;
  editor-only (`githubCreatePr` in `commands.ts`). **A branch whose upstream is `[gone]` is not
  published** (`_githubLocal` reads `%(upstream:track)`): its remote branch was deleted (typically
  after an earlier PR was merged), and GitHub answered the create with a bare "Validation Failed"
  — its `errors[0]` is `{ field: 'head', code: 'invalid' }` with no `message`. Such errors are now
  worded by `githubFieldError`, and a failed API create keeps the `gh` failure beside its own.
- **A publish, push, pull or commit refreshes the tab while it is open** (asked for: the
  Create pull request row can appear). `refreshGithubIfOpen` in `chat.ts` runs after a
  `gitRemoteResult` with no error or question, and whenever a `workdirGit` changes the branch's
  name, upstream or ahead count (`githubBranchShape`, reset with the folder). The view's 30 s
  cache is bypassed; the host's may still answer the remote list, which is fine — `published`
  and the branch are read locally on every request. A refresh asked during a request in flight
  runs after its answer (`githubAgain`).
- **A bell on an Actions run** (asked for): hovering a run that is `running` or `queued` shows
  a bell (`gh-watch`) inside the row's hover, left of the open-in-browser icon: the row keeps a
  24 px slot (`gh-watch-slot`) and the bell, a sibling since a button cannot hold a button, is
  laid over it (`right: 29px` = padding + border + icon + gap — change them together), and the
  hover is drawn on the `gh-run-item` wrapper so moving onto the bell keeps the row lit. A press
  in the GitHub list holds its rebuild until release (`githubPressed`, #365): a refresh landing
  between press and release lost the click. Rung, it stays shown in yellow, rings once
  (reduced motion: still), and posts `githubWatchRun` (editor-only). The host
  (`_runWatches`, keyed `runWatchKey` = `owner/name#id`, repo lower-cased) polls each run every
  15 s — `gh run view --json` first, else the REST API through VS Code's sign-in or the public
  one (`parseWatchedRun` reads both shapes) — whether or not the tab or the view is open. When the
  run ends it posts `githubRunEnded` straight to a ready view (never queued: a late sound is
  worse than none), which plays `aiBrowser.chat.sound.githubRun` (default `success`, `none` for
  silence, at the chat sound's volume, **regardless of the speaker button**: the bell is the
  consent) and refreshes the tab; and calls `osNotify(…, asked = true)`, which skips the agents'
  `notifications.enabled` / `onlyWhenAway` and is governed only by
  `aiBrowser.chat.notifications.githubRun`. Plus a status bar line, never a toast (#10). The
  current set goes to the view as `githubRunWatches` on change and on `ready`. In memory, per
  chat surface: a reload forgets them. Let go after 6 hours or 20 failed polls in a row (said in
  the status bar); at most 20 at once. Both settings sit in Chat Settings → Sound, editor only.
- **A pull request with a merge conflict carries a red "merge conflict" chip; one without says nothing**
  (asked for). One that can be merged now gets a **Merge** button (`git-merge`, purple, always shown) inside its
  row, left of the open-in-browser icon — the Actions bell's shape: the row keeps a 24 px slot (`gh-merge-slot`)
  and the button, a sibling since a button cannot hold a button, is laid over it (`right: 29px`). A click opens a
  strip under the row:
  "Merge #N into <base>?", one button per method the repository allows (the last one used first, kept per device
  in `localStorage` `aiBrowser.github.mergeMethod`), and Cancel; Escape closes it. Never a modal (#10). Rules:
  - **The verdict is `mergeVerdict`** (leaf, under test): a conflict is `CONFLICTING` or `DIRTY`; "can be merged"
    is a non-draft `MERGEABLE` whose state is `CLEAN`, `UNSTABLE` or `HAS_HOOKS` — `BLOCKED` (required reviews or
    checks), `BEHIND` and `UNKNOWN` get neither. GitHub computes mergeability lazily, so a first answer of
    `UNKNOWN` is normal and the next refresh fills it in.
  - **Where it comes from**: `gh pr list` with `mergeable,mergeStateStatus`. The REST list has no mergeability,
    so with VS Code's GitHub sign-in the first `githubMergeCheckLimit` (10) pull requests are each read with
    `GET pulls/N`, in parallel; the public API (no token) shows neither chip nor button.
  - **The button shows only to an account that may push**, with the methods the repository allows
    (`parseRepoMerge`: gh `viewerPermission` WRITE/MAINTAIN/ADMIN and `*MergeAllowed`, the API's
    `permissions.push` and `allow_*`; a flag that is absent counts as allowed) — `GithubStatus.mergeMethods`.
  - **The host decides, not the view** (`_githubMergePr`): the pull request must be in its cached answer for that
    folder's repository, still `mergeReady` and the method allowed. The merge is **pinned to the head commit
    that was shown** — `gh pr merge --match-head-commit`, or the API's `sha` — so a push that lands meanwhile makes
    GitHub refuse instead of merging code nobody saw. One merge per folder at a time; refused where `_blocked()`.
    Success is the status bar (`confirm`) and a refresh; a refusal is a line under the row with GitHub's words.
  - **Editor only** (`githubMergePr: editor(…)` in `commands.ts`): Chrome and the website see the chip, not the
    button. The branch itself is left alone after a merge (no delete), and nothing is pulled.
- **Not built:** other hosts (GitLab, Bitbucket), re-running from the tab, live
  updates while it is open. Not run inside VS Code yet.

- **"Continue in …" in a picked folder writes there**, and the view sweeps the `.ai-browser/` of
  the recent folders and the open tabs' folders at start (`cleanUpReportsIn`), which the
  activation sweep — the workspace's only — does not reach.
- **Known and left:** `_emptyFolder` and `isDirectory` are synchronous (`opendirSync`,
  `statSync`), cached or one call each; on a stalled mount they block the host for that call.

**Not built:** an issue or a pull request as the input (an issue's text attached, a PR checked
out into a copy for review).
