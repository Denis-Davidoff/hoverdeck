/**
 * The bridge the preload exposes to the application's own renderer as `window.hoverdeck`.
 * Types, plus the channel names at the end.
 *
 * Keep it narrow. Everything here is reachable from the renderer, so every member is a
 * deliberate capability, checked again in the main process.
 */
import type { FilterDraft, PageFilter } from './pageFilters';

/** A browser tab's id: minted by the renderer, or by main for a tab a page opened. */
export type TabId = string;

/** In CSS pixels of the application window's content area. */
export interface Rect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

export interface BrowserTabState {
	readonly id: TabId;
	readonly url: string;
	readonly title: string;
	/** A `data:` URL, fetched by main through the tab's own session; absent until known. */
	readonly favicon?: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
	/** The last load failure of the main frame, cleared by the next navigation. */
	readonly error?: string;
	/** Page zoom in percent; 100 is none. */
	readonly zoom: number;
	/** The page has stopped answering (a busy script); cleared when it answers again. */
	readonly unresponsive: boolean;
	/** DevTools for this page, shown in the tab's own panel beside the page. */
	readonly devtools: boolean;
	/** An empty tab: the workbench draws its address field in place of the blank page. */
	readonly empty: boolean;
}

/** A question a tab asks the user, drawn as a bar between its address bar and its page. */
export interface BrowserPrompt {
	readonly id: string;
	readonly tabId: TabId;
	/** Written by main: an origin or an address goes in as text, never as markup. */
	readonly text: string;
	readonly detail?: string;
	readonly actions: readonly { readonly id: string; readonly label: string; readonly primary?: boolean }[];
}

/** The result of a find in a tab's page. */
export interface BrowserFound {
	readonly id: TabId;
	readonly active: number;
	readonly matches: number;
}

export interface DownloadState {
	readonly id: string;
	readonly filename: string;
	readonly received: number;
	/** 0 when the server did not say. */
	readonly total: number;
	readonly state: 'progressing' | 'paused' | 'completed' | 'cancelled' | 'interrupted';
}

export type DownloadAction = 'cancel' | 'show' | 'open' | 'dismiss';

/** A page asked for an address to open in a new tab that it does not hold (a context menu). */
export interface BrowserOpenUrl {
	readonly openerId: TabId;
	readonly url: string;
	readonly background: boolean;
}

/** A page asked for a new tab (`window.open`, `target=_blank`, middle click). */
export interface BrowserTabOpened {
	readonly id: TabId;
	readonly openerId: TabId;
	readonly url: string;
	readonly background: boolean;
}

/** Commands from the application menu; the renderer decides which panel they act on. */
export type AppCommand =
	| 'toggleChat'
	| 'newBrowserTab'
	| 'closeTab'
	| 'focusAddressBar'
	| 'reload'
	| 'hardReload'
	| 'goBack'
	| 'goForward'
	| 'find'
	| 'zoomIn'
	| 'zoomOut'
	| 'zoomReset'
	| 'devtools'
	| 'newTerminal'
	| 'clearTerminal'
	| 'openFolder'
	| 'closeFolder'
	| 'toggleSidebar'
	| 'focusExplorer'
	| 'quickOpen'
	| 'commandPalette'
	| 'save'
	| 'saveAll'
	| 'revert'
	| 'compareWithSaved'
	| 'openPreview'
	| 'processExplorer'
	| 'hideElement'
	| 'findAds'
	| 'filters';

export interface BrowserApi {
	/** Make the view for a new tab. `url` is what was typed; main decides what it opens. */
	create(id: TabId, input?: string): Promise<void>;
	close(id: TabId): void;
	/**
	 * The active panel's id, of any kind, or none. A browser tab's is what the chat's agents act
	 * on; any other (`file:<path>`, `view:<path>`, `diff:…`) is what the chat offers to attach.
	 */
	setActive(id: string | null): void;
	/** Where the page goes, and its DevTools when they are open; `null` hides either. */
	layout(id: TabId, rect: Rect | null, devtools?: Rect | null): void;
	/** Returns an error sentence when the input cannot be opened. */
	navigate(id: TabId, input: string): Promise<string | undefined>;
	back(id: TabId): void;
	forward(id: TabId): void;
	reload(id: TabId, ignoreCache?: boolean): void;
	stop(id: TabId): void;
	focus(id: TabId): void;
	/**
	 * Hide every view and answer a picture of each one that was showing, so HTML can be
	 * drawn where the pages were (a tab being dragged, a menu). `thaw` shows them again.
	 */
	freeze(): Promise<Record<TabId, string>>;
	thaw(): void;
	/**
	 * The tabs HTML is drawn over (a menu, a notification), as the whole set: each is hidden
	 * behind a picture, every other one shown again. Answers pictures of the newly hidden
	 * ones, keyed `id` and `id:devtools`.
	 */
	obscure(ids: readonly TabId[]): Promise<Record<string, string>>;
	/** The page's address on the clipboard; answers it, or nothing for a blank tab. */
	copyAddress(id: TabId): Promise<string | undefined>;
	/**
	 * Moves the tab's page into a mini window of its own, as it is (nothing reloads); the
	 * renderer then closes its panel without closing the tab. Answers whether it moved.
	 */
	popOut(id: TabId): Promise<boolean>;
	/**
	 * A web address opened as a link (a terminal, a Markdown preview, the chat): in a mini window
	 * of this window, not a tab. Answers whether it opened (only http and https do).
	 */
	openMini(url: string): Promise<boolean>;
	/** The page in the system's default browser; answers an error sentence when refused. */
	openExternal(id: TabId): Promise<string | undefined>;
	find(id: TabId, text: string, forward: boolean, next: boolean): void;
	stopFind(id: TabId): void;
	zoom(id: TabId, change: 'in' | 'out' | 'reset'): void;
	/** Open or close the page's DevTools in its panel; `toggle` is the menu's Cmd+Alt+I. */
	devtools(id: TabId, show: boolean | 'toggle'): void;
	answer(promptId: string, actionId: string): void;
	download(downloadId: string, action: DownloadAction): void;
	onState(listener: (state: BrowserTabState) => void): () => void;
	onPrompt(listener: (prompt: BrowserPrompt) => void): () => void;
	/** A prompt is answered or no longer applies (the tab navigated or closed). */
	onPromptDone(listener: (promptId: string) => void): () => void;
	onFound(listener: (found: BrowserFound) => void): () => void;
	onDownload(listener: (download: DownloadState) => void): () => void;
	onOpenUrl(listener: (open: BrowserOpenUrl) => void): () => void;
	onOpened(listener: (tab: BrowserTabOpened) => void): () => void;
	/** Main asks for a tab's panel to close (an extension's `chrome.tabs.remove`). */
	onRequestClose(listener: (id: TabId) => void): () => void;
	/** The page in a view took the keyboard focus. */
	onFocused(listener: (id: TabId) => void): () => void;
}

/** A terminal tab's shell started, or why it could not. */
export type TerminalCreated =
	| {
		readonly name: string;
		readonly cwd: string;
		/** A running shell attached (its project came from another window): what it last wrote, and up to which `seq`. */
		readonly replay?: { readonly data: string; readonly seq: number };
	}
	| { readonly error: string };

/** Output of a terminal's shell; `seq` counts UTF-16 units up to and including this chunk. */
export interface TerminalOutput {
	readonly id: TabId;
	readonly data: string;
	readonly seq: number;
}

export interface TerminalExited {
	readonly id: TabId;
	readonly code: number | undefined;
}

export interface TerminalApi {
	/** Starts the tab's shell at this size, in `cwd` or the home folder. */
	create(id: TabId, cols: number, rows: number, cwd?: string): Promise<TerminalCreated>;
	input(id: TabId, data: string): void;
	resize(id: TabId, cols: number, rows: number): void;
	/** This many units of output have been drawn: the shell may write more. */
	ack(id: TabId, units: number): void;
	close(id: TabId): void;
	onData(listener: (output: TerminalOutput) => void): () => void;
	onExit(listener: (exit: TerminalExited) => void): () => void;
}

export interface ClipboardApi {
	readText(): Promise<string>;
	writeText(text: string): void;
}

/** The folder a window works in, and the folders opened before it (newest first). */
export interface WorkspaceState {
	readonly folder?: string;
	readonly name?: string;
	/** This is the first window, the one a project goes back to ("Move to Main Window"). */
	readonly main?: boolean;
	/** This window's key (`main` for the first), what a project chip dragged out of it carries. */
	readonly key?: string;
	/** The project in front came from another window, which handed its tabs over (`takeHandover`). */
	readonly handover?: boolean;
	readonly recent: readonly string[];
	/** The projects open in the window, in the order of the title bar; `folder` is the one in front. */
	readonly projects: readonly WorkspaceProject[];
}

export interface WorkspaceProject {
	readonly path: string;
	readonly name: string;
	/** The chat's id for it (`tabProject`): the title bar marks it with its chats' state. */
	readonly id: string;
	/** Its colour, a slot of the chat's twelve (`projectColors`), distinct among the open ones. */
	readonly color: number;
}

/** What the chat says of one project's conversations, for the title bar's chip. */
export interface ChatProjectMarks {
	readonly id: string;
	readonly tabs: number;
	readonly working: number;
	readonly unread: number;
	readonly waiting: boolean;
	readonly failed: boolean;
}

/** An entry of a folder; a link is listed as what it points to. */
export interface DirEntry {
	readonly name: string;
	readonly kind: 'file' | 'dir';
	readonly link?: boolean;
}

export type FileText =
	| { readonly text: string; readonly size: number }
	| { readonly error: string; readonly binary?: boolean; readonly size?: number };

/**
 * The open folder and what is in it. Paths are relative to the folder and `/`-separated;
 * main refuses any that leads out of it.
 */
/** Another application window, as the project chip's menu lists it. */
export interface ProjectWindow {
	readonly key: string;
	/** Its project in front, or "No folder". */
	readonly title: string;
	readonly main: boolean;
}

/** Where a project goes: a new window (near a point of the screen), or an open one. */
/** A project chip being dragged: its folder and the window it comes from. */
export interface ProjectDrag {
	readonly folder: string;
	readonly key: string;
}

export type ProjectTarget =
	| { readonly kind: 'new'; readonly x?: number; readonly y?: number }
	/** `at`: where in that window's title bar it goes (an index among its projects); the end if absent. */
	| { readonly kind: 'window'; readonly key: string; readonly at?: number };

/**
 * A project on its way to another window: its layout as dockview saved it, with the browser and
 * terminal tabs whose pages and shells go along running (they attach there, nothing reloads).
 */
export interface ProjectHandover {
	readonly layout: string;
	readonly browsers: readonly TabId[];
	readonly terminals: readonly TabId[];
}

export interface WorkspaceApi {
	get(): Promise<WorkspaceState>;
	/** The system's folder picker; the change arrives through `onChanged`. */
	choose(): Promise<void>;
	/** One of the recent folders, or `null` to close the folder. Answers an error sentence. */
	open(folder: string | null): Promise<string | undefined>;
	/** Takes an open project out of the window (its chats stay in the history). */
	closeProject(folder: string): Promise<void>;
	/** A new empty file of the project in front; `''` is `Untitled` (or `Untitled-2`, …). Answers its path. */
	createFile(path: string): Promise<{ path: string } | { error: string }>;
	list(rel: string): Promise<DirEntry[] | string>;
	readText(rel: string): Promise<FileText>;
	/** Every file, `.gitignore` honoured, for Go to File. */
	files(): Promise<{ entries: readonly string[]; truncated: boolean }>;
	absolute(rel: string): Promise<string | undefined>;
	/** A file's `hoverdeck-file:` address for a viewer; `undefined` when it is not a file inside. */
	fileUrl(rel: string): Promise<string | undefined>;
	/** Opens a file with the system's application for it; answers an error sentence. */
	openDefault(rel: string): Promise<string | undefined>;
	reveal(rel: string): void;
	onChanged(listener: (state: WorkspaceState) => void): () => void;
	/** Folders whose entries changed on disk, relative, `''` for the folder itself. */
	onFilesChanged(listener: (dirs: string[]) => void): () => void;
	/**
	 * The menu's Open Recent names a folder: the renderer opens it with `open` once its
	 * unsaved files are settled, or not at all.
	 */
	onOpenRequest(listener: (folder: string) => void): () => void;
	/** Every editor is clean: quitting or reloading needs no question. */
	setDirty(count: number): void;
	/** The title bar's chips in a new order (the same projects). */
	reorder(paths: readonly string[]): Promise<void>;
	/** The other application windows, for "Move to…". */
	windows(): Promise<ProjectWindow[]>;
	/**
	 * Moves an open project of this window to another, its unsaved files settled first: its pages
	 * and shells go running (`handover`), the rest of its tabs open there as they were saved.
	 * Answers an error sentence.
	 */
	move(folder: string, target: ProjectTarget, handover: ProjectHandover): Promise<string | undefined>;
	/** What the window a project came from handed over, once; `undefined` for a project opened normally. */
	takeHandover(folder: string): Promise<ProjectHandover | undefined>;
	/** A chip of window `from` dropped on this window: main asks that window to move it here. */
	requestMove(folder: string, from: string, at?: number): void;
	/** A chip of this window is being dragged (`null`: no longer): every window takes drops on its title bar meanwhile. */
	dragProject(folder: string | null): void;
	/** A chip is being dragged in some window (this one included), or no longer. */
	onProjectDrag(listener: (drag: ProjectDrag | null) => void): () => void;
	/** Another window asked for one of this window's projects (its chip was dropped there). */
	onMoveRequest(listener: (move: { folder: string; target: ProjectTarget }) => void): () => void;
}

/** The encodings a document can be read and saved in; `utf8bom` is UTF-8 with its mark. */
export const encodings = ['utf8', 'utf8bom', 'utf16le', 'utf16be', 'windows1252', 'iso88591', 'windows1251', 'koi8r', 'shiftjis', 'gbk', 'big5', 'euckr'] as const;
export type Encoding = (typeof encodings)[number];

/** A file read for editing. `mtime` is what a save compares against to find a conflict. */
export interface DocumentText {
	readonly text: string;
	readonly encoding: Encoding;
	/** Not UTF-8 and no byte order mark: the encoding is a guess. */
	readonly guessed?: boolean;
	/** Saving in this encoding would change bytes nobody edited (invalid in it, or a mark). */
	readonly lossy?: boolean;
	readonly mtime: number;
	readonly size: number;
}

export type DocumentRead =
	| DocumentText
	| { readonly error: string; readonly binary?: boolean; readonly tooLarge?: boolean; readonly missing?: boolean; readonly size?: number };

/**
 * A save: the file's new `mtime`, or `conflict` when the file on disk is not the one the
 * editor read (another program wrote it since), or why it failed.
 */
export type DocumentSaved = { readonly mtime: number } | { readonly conflict: true } | { readonly error: string };

/** Paths are relative to `root`, an open project's folder; without it, the project in front's. */
export interface DocumentsApi {
	/** `encoding` reopens with that one; without it, it is detected. */
	read(rel: string, encoding?: Encoding, root?: string): Promise<DocumentRead>;
	/** `expectedMtime` is the `mtime` last read or saved; `null` writes whatever is there. */
	write(rel: string, text: string, encoding: Encoding, expectedMtime: number | null, root?: string): Promise<DocumentSaved>;
	/** The file's `mtime` now, or `missing`. */
	stat(rel: string, root?: string): Promise<{ readonly mtime: number } | { readonly missing: true }>;
}

/** A question in a native dialog: drawn above every page, so it needs no overlay. */
export interface AskOptions {
	readonly message: string;
	readonly detail?: string;
	/** At most four, the first the default. */
	readonly buttons: readonly string[];
	/** The answer when the dialog is dismissed with Escape. */
	readonly cancelId: number;
}

/**
 * The sidebar's spaces (`shared/spaces.ts`). The renderer changes them and saves the whole
 * state; main checks it again and answers what it kept, which the renderer adopts.
 */
export interface SpacesApi {
	get(): Promise<import('./spaces').SpacesState>;
	save(state: import('./spaces').SpacesState): Promise<import('./spaces').SpacesState | undefined>;
	/** Another window saved. */
	onChanged(listener: (state: import('./spaces').SpacesState) => void): () => void;
}

/** What the chat, run in main, asks the window to do. */
export type ChatAction =
	| { readonly kind: 'openBrowser'; readonly url?: string; readonly request?: number; readonly background?: boolean }
	| { readonly kind: 'openFile'; readonly path: string }
	| { readonly kind: 'status'; readonly text: string }
	| { readonly kind: 'openText'; readonly title: string; readonly name: string; readonly text: string; readonly before?: string }
	| { readonly kind: 'notify'; readonly id: number; readonly level: 'info' | 'warning' | 'error'; readonly message: string; readonly items: readonly string[] }
	| { readonly kind: 'ask'; readonly id: number; readonly question: ChatQuestion }
	/** A context key the chat set (`setContext`): `hoverdeck.keepAwakeActive` lights the title bar's cup. */
	| { readonly kind: 'context'; readonly key: string; readonly value: boolean }
	/** Each project's conversations as the chat counts them: the title bar's chips carry the marks. */
	| { readonly kind: 'projects'; readonly marks: readonly ChatProjectMarks[] }
	/**
	 * The chat opened a chat tab of the workbench (VS Code's `createWebviewPanel`: "Move to a new
	 * tab" of a conversation or a terminal, or one dropped on the workbench). Its page is
	 * `index.html?w=<key>`; `identity` names it across a restart, once main knows it.
	 */
	| { readonly kind: 'panelOpen'; readonly key: string; readonly title: string }
	| { readonly kind: 'panelIdentity'; readonly key: string; readonly identity: string }
	| { readonly kind: 'panelTitle'; readonly key: string; readonly title: string; readonly icon: 'terminal' | 'comment-discussion' }
	/** The chat tab's page changed: load it again. */
	| { readonly kind: 'panelReload'; readonly key: string }
	| { readonly kind: 'panelReveal'; readonly key: string }
	/** The chat closed it (its last conversation and terminal moved out). */
	| { readonly kind: 'panelClose'; readonly key: string }
	/**
	 * A conversation or a terminal began to be dragged in a chat's strip: the pages become
	 * pictures (a native view would take the drag), so the workbench can take the drop.
	 */
	| { readonly kind: 'chatDrag' }
	/**
	 * That drag ended. With `drop`, nothing in a chat took it and the pointer was over this window at
	 * `x`, `y` (its content's coordinates): over the workbench or the sidebar it becomes a chat tab.
	 */
	| { readonly kind: 'chatDragEnd'; readonly x?: number; readonly y?: number; readonly drop?: ChatTabDrop };

/** A chat tab or a chat terminal dropped from the chat's strip onto the workbench: `chatTabDragType`'s JSON. */
export interface ChatTabDrop {
	readonly kind: 'chat' | 'terminal';
	readonly source: string;
	readonly id: string;
	readonly token: string;
}

/** The chat's buttons in VS Code's view title, here in the window's title bar. */
export type ChatTitleCommand = 'newChat' | 'history' | 'allAgents' | 'keepAwake' | 'settings';

/**
 * A QuickPick or an input box of the chat, drawn where the palette is. With `items` it is a
 * pick, answered by the indices chosen; without, a line of text, answered by the text.
 */
export interface ChatQuestion {
	readonly title?: string;
	readonly prompt?: string;
	readonly placeholder?: string;
	readonly value?: string;
	readonly password?: boolean;
	/** The input box's last answer was refused: why. */
	readonly error?: string;
	readonly items?: readonly ChatQuestionItem[];
	/** Several items may be chosen. */
	readonly many?: boolean;
}

export interface ChatQuestionItem {
	readonly label: string;
	readonly description?: string;
	readonly detail?: string;
	readonly picked?: boolean;
	/** A heading between items, not choosable. */
	readonly separator?: boolean;
}

/** What answers a `notify` (the item's label) or an `ask` (the text, or the indices chosen). */
export type ChatAnswer = string | readonly number[] | undefined;

/**
 * The HoverDeck chat on the right (`main/chat/host.ts`). Its page is a frame of its own
 * origin; the renderer passes messages between that frame and main, and draws nothing of it.
 */
export interface ChatApi {
	/** Starts the window's chat; answers the window's key, which names the frame's page, or `false`. */
	open(): Promise<string | false>;
	/** A message from the chat's page. */
	post(message: unknown): void;
	setVisible(visible: boolean): void;
	/** A message for the chat's page. */
	onMessage(listener: (message: unknown) => void): () => void;
	/** The chat's page changed: load it again, at `index.html?w=<key>`. */
	onReload(listener: (key: string) => void): () => void;
	/** The chat asks to be shown. */
	onReveal(listener: () => void): () => void;
	onAction(listener: (action: ChatAction) => void): () => void;
	/** The answer to a `notify` or an `ask` action; `undefined` when dismissed. */
	answer(id: number, answer: ChatAnswer): void;
	/** The tab an `openBrowser` action with a `request` opened. */
	opened(request: number, tab: TabId): void;
	/**
	 * An editor's cursor and selections, with the text each selects (so unsaved edits count), for
	 * the chat's `activeTextEditor`: a selection is offered to the message in place of the file.
	 */
	selection(path: string, selections: readonly ChatEditorSelection[]): void;
	/** One of the title bar's chat buttons; the chat is started first if it is not running. */
	command(id: ChatTitleCommand): void;
	/** A message from a chat tab's page (`key`). */
	postPanel(key: string, message: unknown): void;
	/** A message for a chat tab's page (`key`); the side chat's messages carry its window's key. */
	onPanelMessage(listener: (key: string, message: unknown) => void): () => void;
	setPanelVisible(key: string, visible: boolean): void;
	/** The user closed a chat tab: its conversations end, as an editor's do in VS Code. */
	closePanel(key: string): void;
	/**
	 * A chat tab of a saved layout (after a restart, or moved here with its project): answers the
	 * key its page loads under, or `false` if the chat has no such tab any more.
	 */
	restorePanel(identity: string): Promise<string | false>;
	/** A chat tab dragged onto the side chat: its conversations and terminals move there. */
	returnPanel(key: string): void;
	/** A chat tab or chat terminal dropped from the chat onto the workbench: it becomes a chat tab of its own. */
	detach(drop: ChatTabDrop): void;
}

/** One cursor of an editor, 0-based like VS Code's `Selection`; `text` is what it selects. */
export interface ChatEditorSelection {
	readonly anchorLine: number;
	readonly anchorColumn: number;
	readonly activeLine: number;
	readonly activeColumn: number;
	readonly text: string;
}

export interface HoverDeckApi {
	readonly platform: 'darwin' | 'win32' | 'linux' | string;
	readonly versions: { readonly electron: string; readonly chrome: string; readonly node: string };
	readonly browser: BrowserApi;
	readonly terminal: TerminalApi;
	readonly clipboard: ClipboardApi;
	readonly workspace: WorkspaceApi;
	readonly documents: DocumentsApi;
	readonly spaces: SpacesApi;
	readonly chat: ChatApi;
	/** Answers the index of the button pressed. */
	ask(options: AskOptions): Promise<number>;
	onCommand(listener: (command: AppCommand) => void): () => void;
	/** The workbench listens: tabs main hands over from now on are not lost (`app:ready`). */
	ready(): void;
	/**
	 * The keyboard to the application's own page, taken from a browser tab's view that holds it:
	 * a DOM `focus()` alone leaves the keys going to that page (macOS gives them to whichever
	 * WebContents has the OS focus). Called before a field of ours is focused.
	 */
	takeKeyboard(): void;
	/** Back to the page `takeKeyboard` took the keyboard from, if any: an overlay closed with nothing done. */
	returnKeyboard(): void;
	readonly fullScreen: FullScreenApi;
	readonly metrics: MetricsApi;
	readonly extensions: ExtensionsApi;
	readonly adblock: AdblockApi;
}

/** The built-in ad blocker (main/adblock.ts), as it stands for one tab. */
export interface AdblockState {
	/** The engine could be loaded at all (adblock-rs built). */
	readonly available: boolean;
	/** Switched on for every site. */
	readonly enabled: boolean;
	/** The engine is built and blocking. */
	readonly ready: boolean;
	/** The tab's site, and whether the user left it alone. */
	readonly host: string;
	readonly siteAllowed: boolean;
	/** Requests blocked and elements hidden or removed since the tab's page loaded. */
	readonly blocked: number;
	readonly hidden: number;
	readonly lists: number;
	readonly updatedAt: number;
	readonly updating: boolean;
	readonly error?: string;
	/** An element can be picked on the tab's page. */
	readonly canPick: boolean;
	/** The user's own filters: those at work on the tab's page, and all of them. */
	readonly ownHere: number;
	readonly ownTotal: number;
}

export interface AdblockApi {
	state(tabId: TabId | undefined): Promise<AdblockState>;
	setEnabled(enabled: boolean): Promise<void>;
	/** Leaves the tab's site alone (`allowed`) or blocks there again, then reloads the tab. */
	setSiteAllowed(tabId: TabId, allowed: boolean): Promise<void>;
	updateLists(): Promise<void>;
	/** Opens the picker in the tab's page (preload/page/picker.ts); answers whether it could. */
	pick(tabId: TabId, mode: 'element' | 'scan'): Promise<boolean>;
	/** The user's own filters (shared/pageFilters.ts). */
	filters(): Promise<PageFilter[]>;
	/** Changes a filter, or adds one (no id); answers why not, or nothing. */
	saveFilter(id: string | undefined, draft: FilterDraft): Promise<string | undefined>;
	removeFilters(ids: readonly string[]): Promise<void>;
	/** The whole list as text; `known` are the ids it was written from, and in the answer the ids it holds now. */
	replaceFilters(text: string, known: readonly string[]): Promise<{ count: number; refused: { line: number; text: string }[]; known: string[] }>;
	/** A count or the state changed: ask `state` again (`tabId` absent: for every tab). */
	onChanged(listener: (tabId: TabId | undefined) => void): () => void;
}

/** A Chrome extension installed from the Chrome Web Store (main/extensions.ts). */
export interface ExtensionInfo {
	readonly id: string;
	readonly name: string;
	readonly version: string;
	readonly description: string;
	readonly enabled: boolean;
	/** Loaded into the browser tabs' session now. */
	readonly loaded: boolean;
	/** The `chrome-extension://` page its toolbar button would open. */
	readonly popup?: string;
	readonly options?: string;
	/** What it may do, one line each, as the install question listed it. */
	readonly access: readonly string[];
	/** Permissions it asks for that this browser does not provide (Electron lacks the API). */
	readonly unavailable: readonly string[];
	/** Why it is not loaded, when enabled and not loaded. */
	readonly error?: string;
}

/** An extension's toolbar button, as it stands for one tab. */
export interface ExtensionButton {
	readonly id: string;
	readonly name: string;
	readonly title: string;
	/** A `data:` URL, or none (the renderer draws the name's first letter). */
	readonly icon?: string;
	readonly badge: string;
	readonly badgeColor: string;
	readonly badgeTextColor: string;
	readonly enabled: boolean;
	/** Pressing it opens a popup (else its worker hears `action.onClicked`). */
	readonly popup: boolean;
}

export type ExtensionResult =
	| { readonly ok: true; readonly extension: ExtensionInfo; readonly updated?: boolean }
	| { readonly ok: false; readonly error: string; readonly cancelled?: boolean };

export interface ExtensionsApi {
	list(): Promise<ExtensionInfo[]>;
	/** An extension id or a Chrome Web Store page; main asks before adding. */
	install(input: string): Promise<ExtensionResult>;
	setEnabled(id: string, enabled: boolean): Promise<ExtensionResult>;
	/** Main asks first; answers whether it was removed. */
	remove(id: string): Promise<boolean>;
	checkUpdates(): Promise<{ readonly updated: readonly string[]; readonly errors: readonly string[] }>;
	onChanged(listener: (list: ExtensionInfo[]) => void): () => void;
	/** The buttons for a tab (the browser tab in front), in order. */
	toolbar(tabId: TabId | undefined): Promise<ExtensionButton[]>;
	/** Pressed: `anchor` is the button's rectangle in the window, for the popup. */
	click(extensionId: string, tabId: TabId | undefined, anchor: Rect): void;
	/** Some button changed (a badge, an icon, an extension added): ask `toolbar` again. */
	onToolbarChanged(listener: () => void): () => void;
}

/** What a process of the application is, for the Process Explorer (main/metrics.ts). */
export type ProcessKind =
	| 'main'
	| 'workbench'
	| 'gpu'
	| 'service'
	| 'page'
	| 'frame'
	| 'devtools'
	| 'chat'
	| 'terminal'
	| 'agent'
	| 'command'
	| 'other';

/** macOS's scheduling class read from the process's priority: background runs on the efficiency cores only. */
export type ProcessQos = 'interactive' | 'default' | 'utility' | 'background';

export interface ProcessRow {
	readonly pid: number;
	/** How deep under the main process it sits, for the tree. */
	readonly depth: number;
	readonly kind: ProcessKind;
	readonly label: string;
	readonly detail?: string;
	/** Percent of one core over the last interval. */
	readonly cpu: number;
	/** Resident memory in KB. */
	readonly memory: number;
	/** The scheduler's priority as `ps` reports it, and the nice value (macOS and Linux). */
	readonly priority?: number;
	readonly nice?: number;
	readonly qos?: ProcessQos;
	/** A page shown on screen; false for one behind another tab or in a project behind. */
	readonly shown?: boolean;
}

export interface MetricsSnapshot {
	readonly at: number;
	readonly platform: string;
	readonly cores: { readonly logical: number; readonly performance?: number; readonly efficiency?: number };
	readonly rows: readonly ProcessRow[];
	readonly totals: { readonly cpu: number; readonly memory: number; readonly processes: number };
	/** The main process's event loop since the last snapshot: what a page's key waits behind. */
	readonly mainLoop: { readonly p50: number; readonly p99: number; readonly max: number };
	readonly mainHeap: { readonly used: number; readonly total: number };
	/** Children of the application could not be listed (no `ps`): Electron's own processes only. */
	readonly partial: boolean;
}

export interface MetricsApi {
	snapshot(): Promise<MetricsSnapshot>;
}

/**
 * The window in full screen: the workbench stays as it is, the title bar only gives up the room
 * for the traffic lights. `get` and `onChange` answer false while a page's own full screen is
 * what made it: the page covers everything then.
 */
export interface FullScreenApi {
	get(): Promise<boolean>;
	/** `on` sets it; nothing toggles it. */
	toggle(on?: boolean): void;
	onChange(listener: (on: boolean) => void): () => void;
}

/**
 * IPC channel names, shared so a typo is a type error rather than a silent no-op. Main and
 * the preload import it; the renderer never does (it reaches main only through the bridge).
 * The other value here is `encodings`, which all three read.
 */
export const Channel = {
	Create: 'browser:create',
	Close: 'browser:close',
	Active: 'browser:active',
	Layout: 'browser:layout',
	Navigate: 'browser:navigate',
	Back: 'browser:back',
	Forward: 'browser:forward',
	Reload: 'browser:reload',
	Stop: 'browser:stop',
	Focus: 'browser:focus',
	Freeze: 'browser:freeze',
	Thaw: 'browser:thaw',
	Obscure: 'browser:obscure',
	CopyAddress: 'browser:copyAddress',
	PopOut: 'browser:popOut',
	OpenMini: 'browser:openMini',
	// The mini window's own page (src/renderer/mini.html, src/preload/mini.ts).
	MiniState: 'mini:state',
	MiniNavigate: 'mini:navigate',
	MiniAction: 'mini:action',
	MiniFocusAddress: 'mini:focus-address',
	Ready: 'app:ready',
	TakeKeyboard: 'app:take-keyboard',
	ReturnKeyboard: 'app:return-keyboard',
	// The window in full screen (fullScreen.ts).
	FullScreen: 'window:fullScreen',
	FullScreenGet: 'window:isFullScreen',
	FullScreenToggle: 'window:toggleFullScreen',
	Metrics: 'app:metrics',
	ExtensionsList: 'extensions:list',
	ExtensionsInstall: 'extensions:install',
	ExtensionsEnable: 'extensions:enable',
	ExtensionsRemove: 'extensions:remove',
	ExtensionsUpdate: 'extensions:update',
	ExtensionsChanged: 'extensions:changed',
	ExtensionsToolbar: 'extensions:toolbar',
	ExtensionsToolbarGet: 'extensions:toolbarGet',
	ExtensionsClick: 'extensions:click',
	AdblockState: 'adblock:state',
	AdblockEnable: 'adblock:enable',
	AdblockSite: 'adblock:site',
	AdblockUpdate: 'adblock:update',
	AdblockChanged: 'adblock:changed',
	AdblockPick: 'adblock:pick',
	AdblockFilters: 'adblock:filters',
	AdblockFilterSave: 'adblock:filterSave',
	AdblockFilterRemove: 'adblock:filterRemove',
	AdblockFiltersText: 'adblock:filtersText',
	OpenExternal: 'browser:openExternal',
	State: 'browser:state',
	Opened: 'browser:opened',
	Focused: 'browser:focused',
	Find: 'browser:find',
	StopFind: 'browser:stopFind',
	Found: 'browser:found',
	Zoom: 'browser:zoom',
	DevTools: 'browser:devtools',
	Prompt: 'browser:prompt',
	PromptDone: 'browser:promptDone',
	Answer: 'browser:answer',
	Download: 'browser:download',
	DownloadAction: 'browser:downloadAction',
	OpenUrl: 'browser:openUrl',
	RequestClose: 'browser:requestClose',
	TerminalCreate: 'terminal:create',
	TerminalInput: 'terminal:input',
	TerminalResize: 'terminal:resize',
	TerminalAck: 'terminal:ack',
	TerminalClose: 'terminal:close',
	TerminalData: 'terminal:data',
	TerminalExit: 'terminal:exit',
	ClipboardRead: 'clipboard:read',
	ClipboardWrite: 'clipboard:write',
	WorkspaceGet: 'workspace:get',
	WorkspaceChoose: 'workspace:choose',
	WorkspaceOpen: 'workspace:open',
	WorkspaceCloseProject: 'workspace:closeProject',
	WorkspaceReorder: 'workspace:reorder',
	WorkspaceWindows: 'workspace:windows',
	WorkspaceMove: 'workspace:move',
	WorkspaceTakeHandover: 'workspace:takeHandover',
	WorkspaceRequestMove: 'workspace:requestMove',
	WorkspaceDragProject: 'workspace:dragProject',
	WorkspaceProjectDrag: 'workspace:projectDrag',
	WorkspaceMoveRequest: 'workspace:moveRequest',
	WorkspaceCreateFile: 'workspace:createFile',
	WorkspaceChanged: 'workspace:changed',
	FsList: 'fs:list',
	FsReadText: 'fs:readText',
	FsFiles: 'fs:files',
	FsAbsolute: 'fs:absolute',
	FsUrl: 'fs:url',
	FsOpenDefault: 'fs:openDefault',
	FsReveal: 'fs:reveal',
	FilesChanged: 'fs:changed',
	WorkspaceOpenRequest: 'workspace:openRequest',
	WorkspaceDirty: 'workspace:dirty',
	DocRead: 'doc:read',
	DocWrite: 'doc:write',
	DocStat: 'doc:stat',
	SpacesGet: 'spaces:get',
	SpacesSave: 'spaces:save',
	SpacesChanged: 'spaces:changed',
	ChatOpen: 'chat:open',
	ChatFromView: 'chat:fromView',
	ChatToView: 'chat:toView',
	ChatVisible: 'chat:visible',
	ChatReload: 'chat:reload',
	ChatReveal: 'chat:reveal',
	ChatAction: 'chat:action',
	ChatAnswer: 'chat:answer',
	ChatOpened: 'chat:opened',
	ChatSelection: 'chat:selection',
	ChatCommand: 'chat:command',
	ChatPanelFromView: 'chat:panelFromView',
	ChatPanelToView: 'chat:panelToView',
	ChatPanelVisible: 'chat:panelVisible',
	ChatPanelClose: 'chat:panelClose',
	ChatPanelRestore: 'chat:panelRestore',
	ChatPanelReturn: 'chat:panelReturn',
	ChatDetach: 'chat:detach',
	Ask: 'app:ask',
	Command: 'app:command',
} as const;

/** What the mini window's bar draws: its page's address and whether it can go back. */
export interface MiniState {
	readonly url: string;
	readonly title: string;
	readonly loading: boolean;
	readonly canGoBack: boolean;
	readonly canGoForward: boolean;
}

/** The buttons of the mini window's bar. `toTab` moves the page back into the main window as a tab. */
export type MiniAction = 'back' | 'forward' | 'reload' | 'stop' | 'toTab' | 'close' | 'focusPage';

/** `window.hoverdeckMini`, the mini window's preload. */
export interface MiniApi {
	readonly platform: string;
	onState(listener: (state: MiniState) => void): () => void;
	navigate(input: string): void;
	act(action: MiniAction): void;
	/** ⌘L from the menu: the bar's address takes the keyboard. */
	onFocusAddress(listener: () => void): () => void;
}
