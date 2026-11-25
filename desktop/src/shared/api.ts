/**
 * The bridge the preload exposes to the application's own renderer as `window.hoverdeck`.
 * Types, plus the channel names at the end.
 *
 * Keep it narrow. Everything here is reachable from the renderer, so every member is a
 * deliberate capability, checked again in the main process.
 */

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
	| 'openPreview';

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
	/** The page in a view took the keyboard focus. */
	onFocused(listener: (id: TabId) => void): () => void;
}

/** A terminal tab's shell started, or why it could not. */
export type TerminalCreated = { readonly name: string; readonly cwd: string } | { readonly error: string };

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
	| { readonly kind: 'projects'; readonly marks: readonly ChatProjectMarks[] };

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
	/** Starts the chat for this window, once; answers whether it runs. */
	open(): Promise<boolean>;
	/** A message from the chat's page. */
	post(message: unknown): void;
	setVisible(visible: boolean): void;
	/** A message for the chat's page. */
	onMessage(listener: (message: unknown) => void): () => void;
	/** The page changed: load the frame again. */
	onReload(listener: () => void): () => void;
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
	readonly fullScreen: FullScreenApi;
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
	// The mini window's own page (src/renderer/mini.html, src/preload/mini.ts).
	MiniState: 'mini:state',
	MiniNavigate: 'mini:navigate',
	MiniAction: 'mini:action',
	MiniFocusAddress: 'mini:focus-address',
	Ready: 'app:ready',
	// The window in full screen (fullScreen.ts).
	FullScreen: 'window:fullScreen',
	FullScreenGet: 'window:isFullScreen',
	FullScreenToggle: 'window:toggleFullScreen',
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
