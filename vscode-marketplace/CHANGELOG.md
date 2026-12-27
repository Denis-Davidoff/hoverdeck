# Changelog

## 1.2.6

Share a saved Postgres or SSH connection with any agent in the chat — Claude Code, Codex, Gemini CLI, OpenCode and Pi, not only OpenRouter. Saved connections can be edited; a password, key or certificate you leave empty is kept, and an edit stops every share of that connection, in other windows too. Use SSL/TLS can be turned off for a Postgres server that does not offer it; such a connection is marked No SSL. A terminal's tab name is animated while a command runs in it or its agent works. A failed Commit shows one short reason instead of the whole command line, and says so when there is no connection.

## 1.2.5

Brokers: save a Postgres or SSH connection in Chat Settings → Brokers and share it with an OpenRouter chat for an hour from the composer's Brokers tab (Alt+R); Postgres queries run read-only unless Allow changes is on for that connection, SSH runs only the one action you set up, and the agent never sees a password, key or command. Chat Settings' tabs can be dragged into the order you want.

## 1.2.4

HoverDeck 1.2.4 adds agent downloads with approval and a configurable destination, improves saved account selection, and makes per-agent login permissions easier to manage.

## 1.2.3

Agents sign in with saved logins through one browser_sign_in call (every step; they stop for a captcha, consent or code, and never see a password), and browser_list_credentials lists the accounts they may use. Logins & passkeys lists logins by site and groups several accounts of one site. Renamed tools — update any permission rule naming an old one: browser_text_segments, browser_replace_text, browser_restore_text → browser_translate_read, browser_translate_write, browser_translate_undo; browser_inspect_element → browser_ask_user_to_pick_element; browser_selected_element → browser_picked_element; chat_pause, chat_resume → chat_hold_queue, chat_release_queue.

## 1.2.2

Commit in every repository of a conversation from the Git window; one Collapse All / Expand All toggle in the Workspaces panel.

## 1.2.1

The Workspaces panel marks pinned chats in yellow with 📌, lists terminal tabs (under the chat they are pinned to, the rest in a Terminals group) to open or close from there, selects the chat in front at once, a new one included, and its icon counts the chats that are thinking.

## 1.2.0

Several folders in one conversation: a multi-root window gives the chat all its folders, and the folder button's Also works in adds more; the agent may edit them, and the Git window shows their repositories. A Workspaces panel in the side bar lists the chat's tabs by project, with what each one is doing. A Paste badge under the message box says what the clipboard holds and pastes it. A message can be scheduled for when a plan limit resets or enough of it is free again. Commit stages a merge conflict you fixed in the file but never staged.

## 1.1.4

The MCP tab has a Log beside Servers: the latest 100 MCP calls of this chat or of every open chat, each opening to its arguments and result, with Copy, Open in editor and Show in chat. The empty chat shows the installed version beside the product name.

## 1.1.3

Adds browser_focus, which moves keyboard focus to an element for menus and tooltips that open on focus; clicking an item of a menu opened by hovering no longer scrolls the page and closes the menu.

## 1.1.2

Right-click a server in the MCP tab for Go to Definition, Show Tools, Reconnect, Sign In / Sign Out, Turn Off for This Project and Delete; actions that change anything ask first. An ai-browser entry left by AI Browser can be deleted from its menu.

## 1.1.1

A new MCP tab (Alt+M) lists the agent's own MCP servers and connectors; click a badge to attach one to the chat. The composer tabs can be reordered by dragging (all but Chat).

## 1.1.0

Keep the display on while the computer is held awake (a switch in the Keep awake window). The message box grows to half the chat's height, with an expand button to stretch it further and Full height for the composer panels. A file or folder badge can be revealed in Finder or File Explorer. Send later is offered whenever messages still wait in the queue.

## 1.0.13

Paste a file copied from disk as a link to it instead of a copy ("Paste as Link to File" in the message box's context menu). Markdown is marked as you type in the message box — headings, quotes, code, bold, italic, quoted text — and drawn as Markdown once sent, with list markers in yellow. ⌘B, ⌘I, ⌘E and ⌘K format the message, and a mark typed over a selection wraps it.

## 1.0.12

The Git window stays open after Commit and Commit & Push: it shows the commit's progress, then offers the next step — Push, Publish branch or Create PR. Fixed: with many attachment badges in the message box, the text drifted away from the caret (the last letter of a word could stand to the right of it).

## 1.0.11

The agent's plan card shows its progress and stays pinned above the message box while the card is scrolled away; Gemini CLI and OpenCode plans show too. Terminal tabs can be dragged onto another chat window or tab and keep running. In the Files tab, file icons stay when "File icons in chat" is off, and folders keep a picture theme's icon in the Tiles view.

## 1.0.10

Maintenance release: rebuilt and republished, no changes in behaviour.

## 1.0.9

Maintenance release: rebuilt and republished, no changes in behaviour.

## 1.0.8

Version aligned with HoverDeck 1.0.8, which adds terminal sounds and fixes undo after a paste in the message box. Every HoverDeck package now carries the same version.

## 1.0.4

The first Marketplace listing for HoverDeck. It says where the working extension is (Open VSX,
or a VSIX on VS Code), shows an **Install HoverDeck** button in the status bar until HoverDeck is
installed, and then goes quiet — HoverDeck announces its own updates.
