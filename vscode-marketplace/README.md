# HoverDeck — one deck for all your AI agents

**Claude Code, Codex, Gemini CLI, OpenCode, Pi and OpenRouter (or a local Ollama / LM Studio
model) in one chat inside VS Code — with a real browser the agent can see and drive, Git,
GitHub and terminal tabs beside it.** HoverDeck drives the CLIs you already have installed, on
your own subscription and sign-in; there is no extra account and no proxy in between.

## 📦 This entry is the listing — install HoverDeck from here

HoverDeck is built on VS Code API proposals (the editor's own browser and the Chrome DevTools
Protocol behind it), and the VS Code Marketplace does not accept extensions that declare them.
So the working extension is distributed outside it:

- **VS Code:**
  **[⬇️ download hoverdeck.vsix](https://github.com/Denis-Davidoff/hoverdeck/raw/main/hoverdeck.vsix)**
  → `Cmd`/`Ctrl` + `Shift` + `P` → **Extensions: Install from VSIX…** → pick the file.
- **VSCodium, Devin and other editors that use Open VSX:** one click on
  **[Open VSX](https://open-vsx.org/extension/DenysDavydov/hoverdeck)**.

Until HoverDeck is installed, an **Install HoverDeck** button in the status bar opens the same
instructions with the latest version number. Once it is installed, this entry goes quiet:
HoverDeck tells you about its own updates, and the button disappears.

## What you get

- 💬 **A chat for every agent.** Up to 10 conversations as tabs (30 if you raise the limit),
  grouped by project, each working on while you read another. Model and effort pickers come from
  the CLI itself; plan limits and context fill are always in sight, and one click compacts.
- ✅ **Approvals in the chat.** Every question an agent asks — run a command, edit a file, use the
  browser — is a card in the conversation, with **Auto / Ask / Deny** per category. Agents can ask
  you multiple-choice questions and wait for the answer.
- 🌐 **A browser your agent shares with you.** VS Code's built-in browser or Google Chrome, driven
  over the Chrome DevTools Protocol: snapshot, read, click, type, fill, scroll, wait, screenshot,
  upload files, read the console — inside iframes too. Pick an element on the page and attach it
  to your message with its markup and the CSS that applies to it.
- 🛡️ **Guards against prompt injection**, each switchable in **Chat Settings → Security**: agents
  ask before opening a site the conversation has not been to, cannot type into password or card
  fields, see only their own tabs in your Chrome profile, and are told that page text is data.
- ⌨️ **Terminal tabs.** A real shell, or an agent's own CLI, as a tab in the chat. Pin it to a
  conversation and its agent can read the screen and — after you approve each input — type into it.
- 🧩 **Workflows.** Buttons above the message box that send a prompt, a chain of prompts with
  checks between them, shell steps, routes and decisions — run in the chat or quietly in the
  background, with the result on your clipboard.
- 🌿 **Git and GitHub.** Branches, commit (with a message the agent writes) and push from the chat;
  a GitHub tab with your pull requests, their checks and Actions runs, a bell when a run ends, and
  one-click Create PR and Merge.
- 🔑 **Saved logins and passkeys** in VS Code's secret storage — no tool ever hands a password to
  an agent.
- 📍 **More around the page:** annotation markers your agent reads, silent video recording,
  translating a page in place with your own agent, pasting cookies from another browser, favorite
  sites.
- 📱 **Beyond the editor:** the same chat in a **Chrome side panel**, and — opt-in, end-to-end
  encrypted — on the **Exchange website** from your phone.
- 🎙️ **Voice messages** on macOS 26, transcribed on the device.
- 🔌 **A local MCP server** (loopback only, a token per workspace) gives the chat's agents the
  browser, editor, chat and terminal tools — nothing to configure.

## Getting started, once HoverDeck is installed

1. Have at least one agent: the `claude`, `codex`, `gemini`, `opencode` or `pi` CLI, or an
   OpenRouter key / a local Ollama or LM Studio server (**Chat Settings → OpenRouter**).
2. Open the **HoverDeck** chat in the secondary (right) side bar and send a message.
3. For pages inside the editor, run **HoverDeck: Enable Integrated Browser API** once and quit and
   reopen the editor. Google Chrome works without this step.

## Editor support

The chat needs VS Code 1.106 or newer (or a fork based on it); browser tabs inside the editor
need the `browser` API, which only some editors ship. Google Chrome works everywhere.

| Editor | Browser tab in the editor | Google Chrome |
|---|---|---|
| VS Code 1.112+ | ✅ | ✅ |
| VSCodium | ✅ | ✅ |
| Devin (Windsurf) | ✅ | ✅ |
| Cursor, Antigravity, Kiro, Trae | — | ✅ |

## This build's commands

| Command | |
|---|---|
| **HoverDeck: Install the Full Build…** | the versions and how to install, in one dialog |
| **HoverDeck: Download the Full Build (VSIX)** | opens the download |
| **HoverDeck: Open the Guide** | opens the documentation |
| **HoverDeck: Check for Updates** | the same dialog, after HoverDeck is installed too |

The first three hide themselves once HoverDeck is installed. This build sends no telemetry and
asks the network only when you open its dialog.

## Links

- 📖 **[Documentation](https://github.com/Denis-Davidoff/hoverdeck#readme)**
- 🐞 **[Issues](https://github.com/Denis-Davidoff/hoverdeck/issues)**
- 🧩 **[Open VSX](https://open-vsx.org/extension/DenysDavydov/hoverdeck)**

## License

MIT. Parts of HoverDeck are forked from [microsoft/vscode](https://github.com/microsoft/vscode)
and carry Microsoft's copyright alongside this project's.
