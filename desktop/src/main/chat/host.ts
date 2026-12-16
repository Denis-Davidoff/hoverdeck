// The HoverDeck chat beside the workbench: the extension's own `ChatViewProvider`, run in
// main over the `vscode` shim (`./vscode.ts`), drawing into a frame of the application
// renderer served from `hoverdeck-chat://view/`.
//
// The frame is what a VS Code webview is: a page of its own origin, talking to its host by
// messages. Here the host is two hops away — frame → application renderer → main — and back.
// The frame is told `window.aiBrowserChatHost` by a script we put first in its page, so the
// chat's own renderer (`preview-src/chat.ts`) runs unchanged.
import { randomUUID } from 'node:crypto';
import { BrowserWindow, ipcMain, protocol, screen, shell, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, normalize, relative, resolve, sep } from 'node:path';
import { tabProject } from '../../../../src/chat/chatProject';
import { groupStrip } from '../../../../preview-src/tabProjects';
import { Channel, type ChatAction, type ChatAnswer, type ChatEditorSelection, type ChatProjectMarks, type ChatTabDrop, type ChatTitleCommand, type TabId } from '../../shared/api';
import type { BrowserTabs } from '../browserTabs';
import { bridgeBrowserWindows, type BrowserBridge } from './browserBridge';
import { installFileIconTheme } from './fileIconTheme';
import { installGitShim } from './gitShim';
import * as vscode from './vscode';

export const chatScheme = 'hoverdeck-chat';
const chatOrigin = `${chatScheme}://view`;

/** Registered privileged before `ready`, in `index.ts`. */
export const chatSchemePrivileges = { scheme: chatScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } };

const mimeTypes: Record<string, string> = {
	'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json',
	'.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
	'.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2', '.map': 'application/json',
};

/** One webview, as the chat provider sees it: its page is the frame in one window. */
class ChatWebview {
	private readonly received = new vscode.EventEmitter<unknown>();
	private readonly visibility = new vscode.EventEmitter<void>();
	private readonly disposed = new vscode.EventEmitter<void>();
	html = '';
	options: { localResourceRoots?: vscode.Uri[] } = {};
	visible = false;
	readonly cspSource = chatOrigin;
	title?: string;
	description?: string;
	badge?: unknown;

	readonly webview: ReturnType<ChatWebview['makeWebview']>;
	/** Every whole state the provider posts: the title bar's project marks are read from it. */
	onState?: (state: unknown) => void;

	readonly onDidReceiveMessage = this.received.event;
	readonly onDidChangeVisibility = this.visibility.event;
	readonly onDidDispose = this.disposed.event;

	/**
	 * `key`: the window's, which names the frame's page (`index.html?w=`) and its stored state; or,
	 * for a chat tab of the workbench (`panel`), the tab's. `contents` is the window it is drawn in,
	 * which a chat tab changes when its project moves to another window.
	 */
	constructor(public contents: WebContents, readonly key: string, readonly panel = false) {
		this.webview = this.makeWebview();
	}

	private makeWebview() {
		const owner = this;
		return {
			cspSource: chatOrigin,
			get options() { return owner.options; },
			set options(value) { owner.options = value ?? {}; },
			get html() { return owner.html; },
			set html(value: string) {
				owner.html = value;
				if (owner.contents.isDestroyed()) {
					return;
				}
				if (owner.panel) {
					owner.contents.send(Channel.ChatAction, { kind: 'panelReload', key: owner.key } satisfies ChatAction);
				} else {
					owner.contents.send(Channel.ChatReload, owner.key);
				}
			},
			onDidReceiveMessage: owner.received.event,
			postMessage: async (message: unknown): Promise<boolean> => {
				if (owner.contents.isDestroyed()) {
					return false;
				}
				if (owner.panel) {
					owner.contents.send(Channel.ChatPanelToView, owner.key, message);
				} else {
					owner.contents.send(Channel.ChatToView, message);
				}
				const state = (message as { type?: unknown; state?: unknown } | undefined)?.type === 'state' ? (message as { state: unknown }).state : undefined;
				if (state) {
					owner.onState?.(state);
				}
				return true;
			},
			asWebviewUri: (uri: vscode.Uri): vscode.Uri => vscode.Uri.parse(`${chatOrigin}/r${encodeURI(uri.path)}`),
		};
	}

	show(): void {
		this.contents.send(Channel.ChatReveal);
	}

	receive(message: unknown): void {
		this.received.fire(message);
	}

	setVisible(visible: boolean): void {
		if (this.visible !== visible) {
			this.visible = visible;
			this.visibility.fire();
		}
	}

	dispose(): void {
		this.disposed.fire();
	}

	/** Whether a file may be served to the page: inside one of the roots it was given. */
	allows(path: string): boolean {
		const roots = this.options.localResourceRoots ?? [];
		return roots.some((root) => path === root.fsPath || path.startsWith(root.fsPath.endsWith(sep) ? root.fsPath : root.fsPath + sep));
	}
}

interface ChatSurface {
	/** The window's key: `main`, or the one its other windows are stored under. */
	readonly key: string;
	readonly main: boolean;
	readonly view: ChatWebview;
	readonly provider: Provider;
	/** Until then the chat does not pull its window to a conversation's project: they are moving. */
	quietUntil: number;
	/** A project that moved out with its conversations, until the window has let it go. */
	leftFolder?: string;
	/** A button of the chat's title, as VS Code's view title runs it. */
	command(id: ChatTitleCommand): void;
	dispose(): void;
}

const surfaces = new Map<WebContents, ChatSurface>();

/** The theme variables a VS Code webview is given, from the chat's own forced themes. */
let themeCss: string | undefined;
function themeVariables(): string {
	if (themeCss !== undefined) {
		return themeCss;
	}
	const source = readFileSync(join(vscode.extensionRoot(), 'media', 'appearance.css'), 'utf8');
	const block = (theme: string): string => {
		const start = source.indexOf(`:root[data-theme="${theme}"]`);
		const open = source.indexOf('{', start);
		const close = source.indexOf('}', open);
		if (start < 0 || open < 0 || close < 0) {
			return '';
		}
		return source.slice(open + 1, close).split(';').map((line) => line.trim()).filter((line) => line.startsWith('--')).map((line) => `${line.replace(/\s*!important\s*$/, '')};`).join('\n');
	};
	// The fonts VS Code gives every webview, its macOS values.
	const fonts = `--vscode-font-family: -apple-system, BlinkMacSystemFont, sans-serif; --vscode-font-size: 13px; --vscode-font-weight: normal; --vscode-editor-font-family: Menlo, Monaco, "Courier New", monospace; --vscode-editor-font-size: 12px; --vscode-editor-font-weight: normal;`;
	themeCss = `:root { color-scheme: dark; ${fonts} ${block('dark')} }\n@media (prefers-color-scheme: light) { :root { color-scheme: light; ${block('light')} } }`;
	return themeCss;
}

/**
 * What goes first in the frame's page: the theme, and the host object the chat reads
 * instead of `acquireVsCodeApi`. Messages come only from the application renderer that
 * embeds this frame, and go only to it.
 */
function bootstrap(parentOrigin: string, key: string): string {
	return `(() => {
	const parent = window.parent;
	const parentOrigin = ${JSON.stringify(parentOrigin)};
	const stateKey = ${JSON.stringify(key === 'main' ? 'hoverdeck.chat.webviewState' : `hoverdeck.chat.webviewState.${key}`)};
	let state;
	try { state = JSON.parse(localStorage.getItem(stateKey) || 'null') ?? undefined; } catch {}
	const listeners = [];
	window.addEventListener('message', (event) => {
		if (event.source !== parent || event.origin !== parentOrigin || !event.data || event.data.channel !== 'hoverdeck-chat') return;
		for (const listener of listeners) listener(event.data.message);
	});
	const apply = () => {
		const light = matchMedia('(prefers-color-scheme: light)').matches;
		document.body?.classList.toggle('vscode-light', light);
		document.body?.classList.toggle('vscode-dark', !light);
	};
	addEventListener('DOMContentLoaded', apply);
	matchMedia('(prefers-color-scheme: light)').addEventListener('change', apply);
	window.aiBrowserChatHost = {
		onMessage: (listener) => { listeners.push(listener); },
		postMessage: (message) => parent.postMessage({ channel: 'hoverdeck-chat', message }, parentOrigin),
		getState: () => state,
		setState: (value) => { state = value; try { localStorage.setItem(stateKey, JSON.stringify(value)); } catch {} },
		projectsInTitle: true,
	};
})();`;
}

/** The frame's page and the files it loads. */
function serveChat(parentOrigin: () => string): void {
	protocol.handle(chatScheme, async (request) => {
		const url = new URL(request.url);
		if (url.host !== 'view') {
			return new Response('Not found', { status: 404 });
		}
		if (url.pathname === '/index.html') {
			const key = url.searchParams.get('w') ?? 'main';
			const view = [...surfaces.values()].find((s) => s.key === key)?.view ?? chatPanels.get(key)?.view;
			if (!view) {
				return new Response('Not found', { status: 404 });
			}
			const html = view.html;
			const nonce = /'nonce-([^']+)'/.exec(html)?.[1] ?? '';
			const head = `<style nonce="${nonce}">${themeVariables()}</style><script nonce="${nonce}">${bootstrap(parentOrigin(), view.key)}</script>`;
			const page = html.replace(/<head>/i, `<head>${head}`);
			return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
		}
		if (url.pathname.startsWith('/r/')) {
			const path = normalize(decodeURIComponent(url.pathname.slice(2)));
			// Every window's chat is given the same roots: any one of them may allow the file.
			if (![...surfaces.values()].some((s) => s.view.allows(path)) && ![...chatPanels.values()].some((p) => p.view.allows(path))) {
				return new Response('Not found', { status: 404 });
			}
			try {
				const body = await readFile(path);
				return new Response(body, { headers: { 'Content-Type': mimeTypes[extname(path).toLowerCase()] ?? 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' } });
			} catch {
				return new Response('Not found', { status: 404 });
			}
		}
		return new Response('Not found', { status: 404 });
	});
}

export interface ChatWindow {
	readonly window: BrowserWindow;
	/** The window's key in the store: `main` for the main window. */
	readonly key: string;
	readonly main: boolean;
	/** The window's open folder. */
	folder(): string | undefined;
	/** The window's browser tabs, which the chat's agents drive. */
	readonly tabs: BrowserTabs;
	/** Another folder opened in the window, or it was closed. */
	onFolderChange(listener: (folder: string | undefined) => void): () => void;
	/** A conversation of another project came to the front in the chat: the window follows it. */
	followProject(folder: string): void;
}

/** Tabs the chat asked the renderer to open, by request: they resolve with the tab's id. */
const openings = new Map<number, (tab: TabId | undefined) => void>();
let nextOpening = 1;

/** Answers to `notify` and `ask` actions still open, by id. */
const answers = new Map<number, (answer: ChatAnswer) => void>();
let nextAnswer = 1;

/**
 * A chat tab of the workbench: what VS Code's `createWebviewPanel` makes for the chat — "Move to a
 * new tab" of a conversation or a terminal, or one dropped from the chat onto the workbench. A
 * provider of its own (the extension's panel provider) draws into a frame in a dockview panel of
 * the window, `index.html?w=<key>`; its identity (the provider's) names it in a saved layout.
 */
interface ChatTabPanel {
	readonly key: string;
	readonly view: ChatWebview;
	/** The object the provider holds as its `WebviewPanel`. */
	readonly panel: object;
	title: string;
	identity?: string;
	closed: boolean;
}

const chatPanels = new Map<string, ChatTabPanel>();

/** The provider that holds a chat tab: the one whose `_panel` it is. */
function providerOfPanel(record: ChatTabPanel): Provider | undefined {
	return coreValue?.providers().find((provider) => provider._panel === record.panel && !provider._disposed);
}

function panelAct(record: ChatTabPanel, action: ChatAction): void {
	if (!record.view.contents.isDestroyed()) {
		record.view.contents.send(Channel.ChatAction, action);
	}
}

/** A chat tab ends: the provider is told its panel went (its conversations end and are saved). */
function closeChatPanel(record: ChatTabPanel, tellWindow: boolean): void {
	if (record.closed) {
		return;
	}
	record.closed = true;
	chatPanels.delete(record.key);
	if (tellWindow) {
		panelAct(record, { kind: 'panelClose', key: record.key });
	}
	if (isQuitting()) {
		// Kept for the next start, as VS Code keeps an editor's webview.
		const provider = providerOfPanel(record);
		if (provider) {
			provider._shuttingDown = true;
		}
	}
	record.view.setVisible(false);
	record.view.dispose();
}

function createChatPanel(contents: WebContents, title: string, key = `p-${randomUUID()}`, announce = true): ChatTabPanel {
	const view = new ChatWebview(contents, key, true);
	const record: ChatTabPanel = { key, view, panel: {}, title, closed: false };
	const panel = {
		viewType: 'hoverdeck.chat.window',
		options: {},
		viewColumn: 1,
		webview: view.webview,
		get title() {
			return record.title;
		},
		// The provider names its surface ("HoverDeck #3"); the tab shows what is in front instead (`onState`).
		set title(value: string) {
			record.title = value;
		},
		get visible() {
			return view.visible;
		},
		get active() {
			return view.visible;
		},
		reveal: () => panelAct(record, { kind: 'panelReveal', key }),
		dispose: () => closeChatPanel(record, true),
		onDidDispose: view.onDidDispose,
		onDidChangeViewState: (listener: (event: unknown) => void) => view.onDidChangeVisibility(() => listener({ webviewPanel: panel })),
	};
	(record as { panel: object }).panel = panel;
	chatPanels.set(key, record);
	// The tab is named after what is in front in it: the terminal, else the conversation.
	let shown = '';
	view.onState = (raw) => {
		const state = raw as { tabs?: readonly { id: string; title: string }[]; activeTab?: string; terminals?: readonly { id: string; name: string }[]; terminalFront?: string };
		const terminal = state.terminalFront ? state.terminals?.find((t) => t.id === state.terminalFront) : undefined;
		const conversation = state.tabs?.find((t) => t.id === state.activeTab);
		const title = (terminal?.name ?? conversation?.title ?? 'Chat').slice(0, 200);
		const icon = terminal ? 'terminal' : 'comment-discussion';
		if (`${icon}|${title}` !== shown) {
			shown = `${icon}|${title}`;
			panelAct(record, { kind: 'panelTitle', key, title, icon });
		}
	};
	if (announce) {
		panelAct(record, { kind: 'panelOpen', key, title });
	}
	// The provider binds the panel right after making it; its identity is what a saved layout keeps.
	let tries = 0;
	const identify = (): void => {
		const provider = providerOfPanel(record);
		if (provider?._panelIdentity) {
			adoptPanelProvider(record, provider);
		} else if (!record.closed && ++tries < 40) {
			setTimeout(identify, 50);
		}
	};
	setTimeout(identify, 0);
	return record;
}

/** The chat tab's provider, found: it works in its window's folder, and the window keeps its identity. */
function adoptPanelProvider(record: ChatTabPanel, provider: Provider): void {
	const identity = provider._panelIdentity?.id;
	if (!identity) {
		return;
	}
	record.identity = identity;
	const folder = (): { value: string | undefined } | undefined => entries.get(record.view.contents)?.chatFolder;
	provider._windowCwd = () => folder()?.value ?? homedir();
	provider._tabHost.projectRoot = () => folder()?.value;
	panelAct(record, { kind: 'panelIdentity', key: record.key, identity });
}

/** Waits until the chat is not looking for its agents: a tab does not move meanwhile (`_canMoveTab`). */
async function settledDetection(provider: Provider): Promise<void> {
	const registry = (provider as unknown as { _registry?: { detecting: boolean } })._registry;
	for (let waited = 0; registry?.detecting && waited < 20_000; waited += 100) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

/** The chat's requests to the window, sent to its renderer. */
function windowHost(contents: WebContents, window: ChatWindow, chatFolder: { value: string | undefined }): vscode.ShimHost {
	const act = (action: ChatAction): void => {
		if (!contents.isDestroyed()) {
			contents.send(Channel.ChatAction, action);
		}
	};
	return {
		// The folder the chat follows, moved only once its conversations are pinned (`switchProject`).
		folder: () => chatFolder.value,
		window: () => window.window,
		notify: (level, message, items) => new Promise((resolve) => {
			if (contents.isDestroyed()) {
				resolve(undefined);
				return;
			}
			const id = nextAnswer++;
			answers.set(id, (answer) => resolve(typeof answer === 'string' ? answer : undefined));
			act({ kind: 'notify', id, level, message, items: [...items] });
		}),
		ask: (question) => new Promise((resolve) => {
			if (contents.isDestroyed()) {
				resolve(undefined);
				return;
			}
			const id = nextAnswer++;
			answers.set(id, resolve);
			act({ kind: 'ask', id, question });
		}),
		status: (text) => act({ kind: 'status', text }),
		createPanel: (title) => createChatPanel(contents, title).panel,
		openBrowser: (url, mini) => {
			if (!(mini && url && window.tabs.openInMini(url))) {
				act({ kind: 'openBrowser', url });
			}
		},
		openFile: (path) => {
			const folder = window.folder();
			if (!folder || !(path === folder || path.startsWith(folder + sep))) {
				return false;
			}
			act({ kind: 'openFile', path: relative(folder, path) });
			return true;
		},
		reveal: (path) => shell.showItemInFolder(path),
		openText: (title, name, text, before) => act({ kind: 'openText', title, name, text, ...(before !== undefined ? { before } : {}) }),
		context: (key, value) => {
			// Only the keys the window draws; the chat sets many it does not.
			if (key.endsWith('.keepAwakeActive')) {
				act({ kind: 'context', key: 'keepAwakeActive', value: !!value });
			}
		},
	};
}

/** What the window reads of the provider's tabs, private members included: the extension's own code, unchanged. */
interface ProviderTab {
	readonly id: string;
	readonly cwd: string;
	readonly started: boolean;
	readonly chat: { readonly id: string; folder?: string; copy?: unknown };
	setFolder(folder: string | undefined): void;
	_save?(): Promise<void>;
}
interface ProviderTabs {
	readonly _tabs: ProviderTab[];
	readonly _active: ProviderTab | undefined;
	_tabProjectId(tab: ProviderTab): string;
	_selectTab(id: string): void;
	_saveTabs?(): void;
}

/** Chats on their way up, by window. */
const starting = new Map<WebContents, Promise<ChatSurface>>();

/**
 * The panel in front as the chat's `tabGroups` show it, from its id: a file or a viewer of the
 * open folder (`file:` / `view:` + its path relative to the folder), a comparison's right side,
 * a browser tab, or something else. A path that leads out of the folder is something else.
 */
export function frontOf(id: string | undefined, folder: string | undefined, tabs: BrowserTabs): vscode.FrontTab | undefined {
	if (!id) {
		return undefined;
	}
	const contents = tabs.contentsOf(id);
	if (contents) {
		return { kind: 'browser', label: contents.getTitle() };
	}
	const file = (rel: string, custom: boolean): vscode.FrontTab => {
		const path = folder ? resolve(folder, rel) : undefined;
		return path && folder && path.startsWith(folder + sep) ? { kind: 'file', path, custom } : { kind: 'other', label: rel };
	};
	if (id.startsWith('file:')) {
		return file(id.slice('file:'.length), false);
	}
	if (id.startsWith('view:')) {
		return file(id.slice('view:'.length), true);
	}
	if (id.startsWith('diff:disk:')) {
		return file(id.slice('diff:disk:'.length), false);
	}
	if (id.startsWith('diff:files:')) {
		const pair = id.slice('diff:files:'.length);
		return file(pair.slice(pair.lastIndexOf('|') + 1), false);
	}
	return { kind: 'other', label: id };
}

/** The provider as the desktop drives it: its public face and the private members a window needs. */
interface Provider extends ProviderTabs {
	resolveWebviewView(view: unknown): void;
	dispose(): void;
	newChat(where?: 'here' | 'tab' | 'window'): Promise<void>;
	showHistory(): void;
	showAllAgents(): void;
	showKeepAwake(): void;
	showSettings(): void;
	readonly _disposed: boolean;
	readonly _savedDrafts: Map<string, string>;
	readonly _pendingPanels: Map<string, Provider>;
	_lifetimeOwner?: Provider;
	/** The chat tabs (`WebviewPanel`s) this provider owns the lifetime of: disposed with it. */
	readonly _windows: Set<{ dispose(): void }>;
	_shuttingDown: boolean;
	_keepWhenEmpty: boolean;
	_freeSurfaceNumber(): number;
	_moveTabInto(tab: ProviderTab, destination: Provider, draft: string): boolean;
	/** A conversation's draft as its page holds it now (the mirrored one only lags). */
	_readTabDraft(tab: ProviderTab): Promise<string>;
	/** The window's folder, which a conversation with no folder of its own works in. */
	_windowCwd(): string;
	readonly _tabHost: { projectRoot(): string | undefined };
	/** What a chat tab of the workbench is to the provider (`createWebviewPanel`'s answer). */
	_panel?: unknown;
	readonly _panelIdentity?: { readonly id: string; readonly number: number };
	readonly _surfaceId: string;
	readonly _dragToken: string;
	_tabDrag?: { readonly id: string; readonly draft: string };
	readonly _terminals: { readonly tabs: readonly { readonly id: string }[] };
	readonly _composerTerminals: Map<string, string>;
	_detachTab(id: string, draft: string, location: 'tab' | 'window'): Promise<void>;
	_detachTerminal(id: string, location: 'tab' | 'window'): Promise<void>;
	_moveTerminalInto(id: string, destination: Provider): boolean;
	_bindPanel(panel: unknown, state?: unknown): void;
	_focusView(): Promise<void>;
}

/** What every window's chat shares: the MCP server, the browser controller, the bridge to the tabs. */
interface ChatCore {
	readonly context: ReturnType<typeof vscode.createContext>;
	readonly browser: { dispose(): void };
	readonly mcp: { readonly state: unknown; apply(): Promise<void>; dispose(): void };
	readonly bridge: BrowserBridge;
	readonly create: (identity?: { id: string; number: number }) => Provider;
	/** Every live provider: the windows' chats and the chat tabs of the workbench. */
	readonly providers: () => Provider[];
	dispose(): void;
}

/** One window the chat knows: its folder as the chat follows it, and what the shim asks of it. */
interface WindowEntry {
	readonly contents: WebContents;
	readonly window: ChatWindow;
	readonly chatFolder: { value: string | undefined };
	readonly host: vscode.ShimHost;
	front(): vscode.FrontTab | undefined;
	readonly undo: Array<() => void>;
}

const entries = new Map<WebContents, WindowEntry>();
let lastFocused: WebContents | undefined;
let core: Promise<ChatCore> | undefined;
let coreValue: ChatCore | undefined;
let mainWindowOf: () => WebContents | undefined = () => undefined;
let windowOfContents: (contents: WebContents) => ChatWindow | undefined = () => undefined;
let routedFolder: string | undefined;
/** Whether the application is quitting (a quit an unsaved file held up is not). */
let isQuitting: () => boolean = () => false;

/** The window the chat acts in now: the focused one, else the last focused, else the main window. */
function currentEntry(): WindowEntry | undefined {
	const focused = BrowserWindow.getFocusedWindow();
	const all = [...entries.values()].filter((entry) => !entry.contents.isDestroyed());
	return all.find((entry) => entry.window.window === focused)
		?? (lastFocused ? entries.get(lastFocused) : undefined)
		?? all.find((entry) => entry.window.main)
		?? all[0];
}

/** Another window in front: the shim's folder and front panel are that window's now. */
function routeChanged(): void {
	const entry = currentEntry();
	vscode.setFrontTab(entry?.front());
	const folder = entry?.chatFolder.value;
	if (folder !== routedFolder) {
		routedFolder = folder;
		vscode.notifyFoldersChanged();
	}
}

/**
 * The shim's host for every window at once: what the chat asks goes to the window in front,
 * except a file, which opens in the window whose project holds it.
 */
const routerHost: vscode.ShimHost = {
	folder: () => currentEntry()?.chatFolder.value,
	window: () => currentEntry()?.window.window,
	notify: (level, message, items) => currentEntry()?.host.notify(level, message, items) ?? Promise.resolve(undefined),
	ask: (question) => currentEntry()?.host.ask(question) ?? Promise.resolve(undefined),
	status: (text) => currentEntry()?.host.status(text),
	openBrowser: (url, mini) => currentEntry()?.host.openBrowser(url, mini),
	createPanel: (title) => currentEntry()?.host.createPanel(title),
	openFile: (path) => {
		const holder = [...entries.values()].find((entry) => {
			const folder = entry.window.folder();
			return !!folder && (path === folder || path.startsWith(folder + sep));
		});
		const entry = holder ?? currentEntry();
		if (!entry) {
			return false;
		}
		if (holder && holder.window.window !== BrowserWindow.getFocusedWindow() && !holder.window.window.isDestroyed()) {
			holder.window.window.focus();
		}
		return entry.host.openFile(path);
	},
	reveal: (path) => shell.showItemInFolder(path),
	openText: (title, name, text, before) => currentEntry()?.host.openText(title, name, text, before),
	// The keep-awake cup is one for the application: every window draws it.
	context: (key, value) => {
		for (const entry of entries.values()) {
			entry.host.context(key, value);
		}
	},
};

/** A window the chat works with: registered once, with its folder and its front panel. */
function enter(contents: WebContents, window: ChatWindow): WindowEntry {
	const known = entries.get(contents);
	if (known) {
		return known;
	}
	const chatFolder = { value: window.folder() };
	const entry: WindowEntry = {
		contents,
		window,
		chatFolder,
		host: windowHost(contents, window, chatFolder),
		front: () => frontOf(window.tabs.panel, window.folder(), window.tabs),
		undo: [],
	};
	entries.set(contents, entry);
	const showFront = (): void => {
		if (currentEntry() === entry) {
			vscode.setFrontTab(entry.front());
		}
	};
	entry.undo.push(window.tabs.listen({ panel: showFront, changed: (id) => id === window.tabs.panel && showFront() }));
	const focus = (): void => {
		lastFocused = contents;
		routeChanged();
	};
	window.window.on('focus', focus);
	entry.undo.push(() => window.window.removeListener('focus', focus));
	if (coreValue) {
		entry.undo.push(coreValue.bridge.watch(window.tabs));
	}
	contents.once('destroyed', () => leave(contents));
	routeChanged();
	return entry;
}

function leave(contents: WebContents): void {
	const entry = entries.get(contents);
	if (!entry) {
		return;
	}
	entries.delete(contents);
	if (lastFocused === contents) {
		lastFocused = undefined;
	}
	for (const undo of entry.undo.splice(0)) {
		undo();
	}
	routeChanged();
}

/** The shared half, started with the first window's chat and ended with the last. */
async function startCore(): Promise<ChatCore> {
	vscode.setShimHost(routerHost);
	installGitShim();
	installFileIconTheme();
	const bridge = bridgeBrowserWindows({
		all: () => [...entries.values()].filter((entry) => !entry.contents.isDestroyed()).map((entry) => entry.window.tabs),
		current: () => currentEntry()?.window.tabs,
		open: (url, background) => new Promise((resolve) => {
			const contents = currentEntry()?.contents;
			if (!contents || contents.isDestroyed()) {
				resolve(undefined);
				return;
			}
			const request = nextOpening++;
			openings.set(request, resolve);
			setTimeout(() => {
				if (openings.delete(request)) {
					resolve(undefined);
				}
			}, 10_000);
			contents.send(Channel.ChatAction, { kind: 'openBrowser', url, request, background } satisfies ChatAction);
		}),
	});
	// Loaded only now, with the shim's host in place: the chat's modules read the workspace as
	// they start.
	const { BrowserController } = await import('../../../../src/browser/browserController');
	const { ChatViewProvider } = await import('../../../../src/chat/chatView');
	const { McpLifecycle } = await import('../../../../src/mcp/mcpLifecycle');
	const { ChatControlPort } = await import('../../../../src/mcp/chatTools');
	const context = vscode.createContext();
	const browser = new BrowserController();
	// The MCP server the chat's agents get the browser tools from, as in the extension.
	const chatPort = new ChatControlPort();
	const version = (context.extension.packageJSON as { version?: string }).version ?? '0.0.0';
	const mcp = new McpLifecycle(context as never, browser, version, undefined, chatPort);
	void mcp.apply();
	const reapply = vscode.workspace.onDidChangeConfiguration((change) => {
		if (change.affectsConfiguration('hoverdeck.mcp.enabled') || change.affectsConfiguration('hoverdeck.mcp.port')) {
			void mcp.apply();
		}
	});
	const server = () => {
		const state = mcp.state;
		const url = state.kind === 'running' ? state.server.url : undefined;
		if (state.kind !== 'running' || !url) { return undefined; }
		return { url, token: state.server.token, dispatchBroker: state.server.dispatchBroker.bind(state.server) };
	};
	chatPort.target = ChatViewProvider.mcpControl();
	const value: ChatCore = {
		context,
		browser,
		mcp,
		bridge,
		create: (identity) => new ChatViewProvider(context as never, browser, server, undefined, undefined, undefined, identity) as unknown as Provider,
		providers: () => [...(ChatViewProvider as unknown as { _surfaces: Map<string, Provider> })._surfaces.values()],
		dispose: () => {
			reapply.dispose();
			mcp.dispose();
			browser.dispose();
			bridge.dispose();
			void vscode.flushContext(context);
		},
	};
	for (const entry of entries.values()) {
		entry.undo.push(bridge.watch(entry.window.tabs));
	}
	return value;
}

function ensureCore(): Promise<ChatCore> {
	if (!core) {
		core = startCore().then((value) => {
			coreValue = value;
			return value;
		}, (error: unknown) => {
			core = undefined;
			throw error;
		});
	}
	return core;
}

/** The main window's provider, which keeps the other windows' saved chats until they claim them. */
function mainProvider(): Provider | undefined {
	return [...surfaces.values()].find((surface) => surface.main)?.provider;
}

/** The chat of a window, started if it is not: the one already running, or the one on its way. */
function surfaceOf(contents: WebContents): Promise<ChatSurface | undefined> {
	const running = surfaces.get(contents);
	if (running) {
		return Promise.resolve(running);
	}
	const pending = starting.get(contents);
	if (pending) {
		return pending;
	}
	const window = windowOfContents(contents);
	if (!window || contents.isDestroyed()) {
		return Promise.resolve(undefined);
	}
	const start = startSurface(contents, window).finally(() => starting.delete(contents));
	starting.set(contents, start);
	return start;
}

/** The chat for one window, on the shared core: its provider, its view and its project switching. */
async function startSurface(contents: WebContents, window: ChatWindow): Promise<ChatSurface> {
	const shared = await ensureCore();
	const entry = enter(contents, window);
	const { chatFolder } = entry;
	// The main window's chat first: it restores the other windows' saved chats, which theirs claim.
	const mainContents = mainWindowOf();
	if (!window.main && mainContents && mainContents !== contents && !mainContents.isDestroyed()) {
		await surfaceOf(mainContents);
	}
	let provider: Provider;
	if (window.main) {
		provider = shared.create();
	} else {
		const owner = mainProvider();
		const claimed = owner?._pendingPanels.get(window.key);
		if (owner && claimed && !claimed._disposed) {
			owner._pendingPanels.delete(window.key);
			provider = claimed;
		} else {
			provider = shared.create({ id: window.key, number: owner ? owner._freeSurfaceNumber() : 2 + surfaces.size });
		}
		provider._lifetimeOwner = owner;
		// A window keeps its chat when its last conversation moves out with a project.
		provider._keepWhenEmpty = true;
	}
	// A conversation with no folder of its own follows this window's, not the folder of whichever
	// window the shim follows now.
	provider._windowCwd = () => chatFolder.value ?? homedir();
	provider._tabHost.projectRoot = () => chatFolder.value;
	const tabsOf: ProviderTabs = provider;
	// The scripted checks reach the MCP server as an agent would (scripts/check-chat.mjs).
	if (process.env['HOVERDECK_CHECK'] === '1') {
		const describe = (p: Provider) => p._tabs.map((t) => ({ id: t.id, chat: t.chat.id, cwd: t.cwd, folder: t.chat.folder, started: t.started, front: t === p._active, draft: p._savedDrafts.get(t.chat.id) ?? '' }));
		(globalThis as { __hoverdeckChat?: unknown }).__hoverdeckChat = {
			mcp: () => shared.mcp.state,
			folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			// The chat's own QuickPick and input box, as its code calls them.
			window: vscode.window,
			// The main window's conversations (else the first window's) and the folder each works in.
			tabs: () => describe(mainProvider() ?? [...surfaces.values()][0]?.provider ?? provider),
			// Every window's, by its key.
			windows: () => Object.fromEntries([...surfaces.values()].map((s) => [s.key, describe(s.provider)])),
			// What a drag from the main window's chat carries, as its page would put it.
			drag: () => {
				const p = mainProvider();
				return p ? { source: p._surfaceId, token: p._dragToken } : undefined;
			},
			// The chat tabs of the workbench, with what each holds.
			panels: () => [...chatPanels.values()].map((r) => {
				const p = providerOfPanel(r);
				return { key: r.key, identity: r.identity, tabs: p ? describe(p) : [], terminals: p?._terminals.tabs.map((t) => t.id) ?? [], source: p?._surfaceId, token: p?._dragToken };
			}),
			terminals: () => mainProvider()?._terminals.tabs.map((t) => t.id) ?? [],
			detecting: () => !!(mainProvider() as unknown as { _registry?: { detecting: boolean } } | undefined)?._registry?.detecting,
		};
	}
	const chatView = new ChatWebview(contents, window.key);
	// The title bar's project marks, and the window following a conversation the chat brought forward.
	let marksShown = '';
	let frontShown: string | undefined;
	const lastTab = new Map<string, string>();
	/** A project switch is bringing its conversation forward: the front moving is not the user's. */
	let switching = false;
	chatView.onState = (raw) => {
		const state = raw as { tabs?: unknown; activeTab?: unknown };
		if (!Array.isArray(state.tabs)) {
			return;
		}
		// A started conversation that followed the window's folder is pinned to it, so it stays
		// that project's in every window, whichever window the shim's folder follows.
		const folder = chatFolder.value;
		if (folder) {
			let pinned = false;
			for (const tab of tabsOf._tabs) {
				if (tab.started && tab.chat.folder === undefined) {
					tab.chat.folder = folder;
					void tab._save?.();
					pinned = true;
				}
			}
			if (pinned) {
				tabsOf._saveTabs?.();
			}
		}
		const groups = groupStrip(state.tabs as Parameters<typeof groupStrip>[0]).groups;
		const marks: ChatProjectMarks[] = groups.filter((g) => g.id).map((g) => ({ id: g.id, tabs: g.tabs.length, working: g.thinking, unread: g.unread, waiting: g.waiting > 0, failed: g.failed > 0 }));
		const text = JSON.stringify(marks);
		if (text !== marksShown && !contents.isDestroyed()) {
			marksShown = text;
			contents.send(Channel.ChatAction, { kind: 'projects', marks } satisfies ChatAction);
		}
		const active = typeof state.activeTab === 'string' ? state.activeTab : undefined;
		const tab = tabsOf._tabs.find((t) => t.id === active);
		if (tab) {
			lastTab.set(tabsOf._tabProjectId(tab), tab.id);
		}
		// A conversation of another project brought forward (the history, the tab list): the window
		// opens that project. Only on a change of the front, so a project switched in the title bar
		// is not undone by the state that comes before its own tab is forward; and not while a
		// project's conversations move between windows.
		if (active === frontShown || switching || Date.now() < surface.quietUntil) {
			frontShown = active;
			return;
		}
		frontShown = active;
		const cwd = tab && !tab.chat.copy ? tab.cwd : undefined;
		if (cwd && cwd !== chatFolder.value && existsSync(cwd) && tabsOf._tabProjectId(tab!) !== 'home') {
			window.followProject(cwd);
		}
	};
	// Another project in front of the window: the chat moves with it, without starting over. The
	// conversations that followed the window's folder are pinned to the one they belonged to
	// first, then a conversation of the new project comes forward (the one last in front there),
	// or a new one starts in it.
	const switchProject = (folder: string | undefined): void => {
		const before = chatFolder.value;
		if (folder === before) {
			return;
		}
		// A project that moved to another window took its conversations: what is left follows the window.
		const left = surface.leftFolder === before;
		surface.leftFolder = undefined;
		if (before && !left) {
			for (const tab of tabsOf._tabs) {
				if (tab.chat.folder === undefined) {
					tab.chat.folder = before;
					if (tab.started) {
						void tab._save?.();
					}
				}
			}
			tabsOf._saveTabs?.();
		}
		chatFolder.value = folder;
		routeChanged();
		if (!folder) {
			return;
		}
		const id = tabProject(folder, undefined, false).id;
		const front = tabsOf._active;
		if (front && tabsOf._tabProjectId(front) === id) {
			return;
		}
		const remembered = lastTab.get(id);
		const next = tabsOf._tabs.find((t) => t.id === remembered && tabsOf._tabProjectId(t) === id) ?? tabsOf._tabs.find((t) => tabsOf._tabProjectId(t) === id);
		if (next) {
			frontShown = next.id;
			tabsOf._selectTab(next.id);
		} else {
			// A new tab starts in the folder of the one it is opened beside, which is the other
			// project's: it is given back to the window's, now this one.
			switching = true;
			void provider.newChat('here').then(() => {
				const fresh = tabsOf._active;
				if (fresh && !fresh.started) {
					fresh.setFolder(undefined);
				}
				frontShown = fresh?.id;
			}).finally(() => {
				switching = false;
			});
		}
	};
	const unfolder = window.onFolderChange((folder) => switchProject(folder));
	let disposed = false;
	const surface: ChatSurface = {
		key: window.key,
		main: window.main,
		view: chatView,
		provider,
		quietUntil: 0,
		leftFolder: undefined,
		command: (id) => {
			switch (id) {
				// "Here": a chat in another editor tab or window is not built in the desktop yet.
				case 'newChat':
					void provider.newChat('here');
					return;
				case 'history':
					provider.showHistory();
					return;
				case 'allAgents':
					provider.showAllAgents();
					return;
				case 'keepAwake':
					provider.showKeepAwake();
					return;
				case 'settings':
					provider.showSettings();
					return;
			}
		},
		dispose: () => {
			if (disposed) {
				return;
			}
			disposed = true;
			surfaces.delete(contents);
			// The window's chat tabs go with it (kept for the next start at a quit).
			for (const record of [...chatPanels.values()]) {
				if (record.view.contents === contents) {
					closeChatPanel(record, false);
				}
			}
			if (isQuitting()) {
				// Kept for the next start: a window still open at the quit comes back with its chat.
				provider._shuttingDown = true;
				const owner = provider._lifetimeOwner;
				if (owner) {
					owner._shuttingDown = true;
				}
			} else {
				outliveOwner(provider);
			}
			// The view first, as when VS Code closes one: its conversations end and are saved.
			chatView.dispose();
			provider.dispose();
			unfolder();
			leave(contents);
			if (!surfaces.size && !starting.size) {
				core = undefined;
				coreValue = undefined;
				vscode.setFrontTab(undefined);
				shared.dispose();
			}
		},
	};
	surfaces.set(contents, surface);
	contents.once('destroyed', () => surface.dispose());
	provider.resolveWebviewView(chatView);
	return surface;
}

/**
 * A window's chat closes while the application goes on (the main window closed by hand, on macOS):
 * the providers it owns the lifetime of — every other window's chat, and each chat tab, through
 * the extension's `_lifetimeOwner` — are not its to end. Its own chat tabs were closed just before;
 * what is left in its `_windows` belongs to windows that stay open, so each such tab and each other
 * provider is handed to the chat of the window that holds it (the window's own provider owns
 * itself, which keeps its saved panels at a quit: the extension reads `owner._shuttingDown`).
 */
function outliveOwner(owner: Provider): void {
	owner._windows.clear();
	const providerOf = (contents: WebContents): Provider | undefined => {
		const surface = surfaces.get(contents);
		return surface && surface.provider !== owner && !surface.provider._disposed ? surface.provider : undefined;
	};
	for (const surface of surfaces.values()) {
		if (surface.provider !== owner && surface.provider._lifetimeOwner === owner) {
			surface.provider._lifetimeOwner = surface.provider;
		}
	}
	for (const record of chatPanels.values()) {
		const held = providerOfPanel(record);
		const next = providerOf(record.view.contents);
		if (held && held._lifetimeOwner === owner && next) {
			held._lifetimeOwner = next;
			next._windows.add(record.panel as { dispose(): void });
		}
	}
}

/**
 * A project leaving a window: the chat tabs its layout carries (by identity) are pointed at the
 * window it goes to now, before the source can close, so the source's dispose — which closes every
 * chat tab still on it — passes them over, and the target's `restorePanel` finds them live.
 */
export function handOverChatTabs(from: WebContents, to: WebContents, layout: string): void {
	for (const record of chatPanels.values()) {
		if (record.view.contents === from && record.identity && layout.includes(JSON.stringify(record.identity))) {
			record.view.contents = to;
		}
	}
}

/**
 * A project moved from one window to another: its conversations go with it, live — their
 * agents keep working — and come to the front of the target's chat.
 */
export async function moveProjectChats(from: WebContents, to: WebContents, folder: string): Promise<void> {
	const [source, target] = await Promise.all([surfaceOf(from), surfaceOf(to)]);
	if (!source || !target || source === target) {
		return;
	}
	const registry = (source.provider as unknown as { _registry?: { detecting: boolean } })._registry;
	const id = tabProject(folder, undefined, false).id;
	// Its conversations, and a new one only if something was written in it: an empty one stays and
	// follows the window to its next project.
	const ofProject = source.provider._tabs.filter((tab) => source.provider._tabProjectId(tab) === id);
	const drafts = new Map(await Promise.all(ofProject.map(async (tab) => [tab, await source.provider._readTabDraft(tab).catch(() => source.provider._savedDrafts.get(tab.chat.id) ?? '')] as const)));
	// A conversation does not move while the chat looks for the agents (`_canMoveTab`), which it does
	// as it starts and again when the folder it sees changes — a window coming forward changes it.
	// So the wait comes last, and every move follows it in the same turn, with nothing awaited between.
	for (let waited = 0; registry?.detecting && waited < 20_000; waited += 100) {
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
	const moving = ofProject.filter((tab) => source.provider._tabs.includes(tab) && (tab.started || !!drafts.get(tab)?.trim()));
	const quiet = Date.now() + 3000;
	source.quietUntil = quiet;
	target.quietUntil = quiet;
	source.leftFolder = folder;
	const moved: boolean[] = [];
	for (const tab of moving) {
		// A conversation that followed the source's folder keeps this project's.
		if (tab.chat.folder === undefined && tab.started) {
			tab.chat.folder = folder;
			void tab._save?.();
		}
		moved.push(source.provider._moveTabInto(tab, target.provider, drafts.get(tab) ?? ''));
	}
	if (process.env['HOVERDECK_CHECK'] === '1') {
		((globalThis as { __hoverdeckMoves?: unknown[] }).__hoverdeckMoves ??= []).push({ folder, found: ofProject.length, moving: moving.length, moved, detecting: !!registry?.detecting, drafts: [...drafts.values()] });
	}
}

/**
 * A window closing (not the quit): its started conversations move to the main window's chat,
 * behind the one in front there, so nothing being worked on ends with the window.
 */
export function releaseWindowChats(from: WebContents, main: WebContents | undefined): void {
	const source = surfaces.get(from);
	const target = main ? surfaces.get(main) : undefined;
	if (!source || !target || source === target) {
		return;
	}
	const front = target.provider._active;
	target.quietUntil = Date.now() + 3000;
	for (const tab of [...source.provider._tabs]) {
		if (tab.started) {
			source.provider._moveTabInto(tab, target.provider, source.provider._savedDrafts.get(tab.chat.id) ?? '');
		}
	}
	if (front && target.provider._tabs.includes(front)) {
		target.provider._selectTab(front.id);
	}
}

/**
 * `owns` checks the sender is an application window's own frame; `windowOf` finds what the
 * chat needs of that window.
 */
export function registerChatIpc(owns: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean, windowOf: (contents: WebContents) => ChatWindow | undefined, parentOrigin: () => string, mainWindow: () => WebContents | undefined, quitting: () => boolean): void {
	windowOfContents = windowOf;
	isQuitting = quitting;
	mainWindowOf = mainWindow;
	serveChat(parentOrigin);
	// Answers the window's key, which names its frame's page; `false` if there is no chat for it.
	ipcMain.handle(Channel.ChatOpen, async (event) => {
		if (!owns(event)) {
			return false;
		}
		// One chat for the window, whichever project is in front: it follows the project
		// (`switchProject` in `startSurface`) rather than starting over.
		const surface = await surfaceOf(event.sender);
		return surface?.key ?? false;
	});
	ipcMain.on(Channel.ChatFromView, (event, message: unknown) => {
		if (owns(event)) {
			const surface = surfaces.get(event.sender);
			noteDrag(event.sender, message, surface?.provider);
			surface?.view.receive(message);
		}
	});
	ipcMain.on(Channel.ChatAnswer, (event, id: unknown, answer: unknown) => {
		const resolve = owns(event) && typeof id === 'number' ? answers.get(id) : undefined;
		if (resolve) {
			answers.delete(id as number);
			// A string, or a short list of indices; anything else is no answer. The shim checks
			// the indices against the items it offered.
			const indices = Array.isArray(answer) && answer.length <= 1000 && answer.every((n) => Number.isInteger(n) && n >= 0) ? answer as number[] : undefined;
			resolve(typeof answer === 'string' ? answer.slice(0, 100_000) : indices);
		}
	});
	ipcMain.on(Channel.ChatCommand, (event, id: unknown) => {
		if (!owns(event) || !(['newChat', 'history', 'allAgents', 'keepAwake', 'settings'] as unknown[]).includes(id)) {
			return;
		}
		// The renderer shows the chat (and so starts it) before it sends this; wait for the start.
		const ready = surfaces.get(event.sender) ?? starting.get(event.sender);
		void Promise.resolve(ready).then((surface) => surface?.command(id as ChatTitleCommand)).catch(() => {});
	});
	ipcMain.on(Channel.ChatSelection, (event, path: unknown, selections: unknown) => {
		const window = owns(event) ? windowOf(event.sender) : undefined;
		const folder = window?.folder();
		if (!folder || typeof path !== 'string' || path.length > 4096 || !Array.isArray(selections) || selections.length > 100) {
			return;
		}
		const absolute = resolve(folder, path);
		if (!absolute.startsWith(folder + sep)) {
			return;
		}
		const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 0;
		const read = selections.filter((s): s is ChatEditorSelection => !!s && typeof s === 'object'
			&& whole(s.anchorLine) && whole(s.anchorColumn) && whole(s.activeLine) && whole(s.activeColumn) && typeof s.text === 'string' && s.text.length <= 1_100_000);
		vscode.setEditorSelections(absolute, read);
	});
	ipcMain.on(Channel.ChatOpened, (event, request: unknown, tab: unknown) => {
		const resolve = owns(event) && typeof request === 'number' ? openings.get(request) : undefined;
		if (resolve) {
			openings.delete(request as number);
			resolve(typeof tab === 'string' && /^[\w-]{1,80}$/.test(tab) ? tab : undefined);
		}
	});
	ipcMain.on(Channel.ChatVisible, (event, visible: unknown) => {
		if (owns(event)) {
			surfaces.get(event.sender)?.view.setVisible(visible === true);
		}
	});
	registerPanelIpc(owns);
}

/**
 * A drag in a chat's strip, begun or ended. Begun: the window freezes its pages and shows where it
 * can go. Ended with nothing taking it: Chromium lets a drag from the chat's frame (a process of
 * its own) land only in frames of that process, never on the window's own page, so the window is
 * told where the pointer is and makes it a chat tab if that is over the workbench or the sidebar.
 */
function noteDrag(contents: WebContents, message: unknown, provider: Provider | undefined): void {
	const value = message as { type?: unknown; id?: unknown; kind?: unknown; dropped?: unknown } | undefined;
	if (contents.isDestroyed()) {
		return;
	}
	if (value?.type === 'beginTabDrag' || value?.type === 'beginTerminalDrag') {
		contents.send(Channel.ChatAction, { kind: 'chatDrag' } satisfies ChatAction);
		return;
	}
	if (value?.type !== 'endTabDrag') {
		return;
	}
	const window = BrowserWindow.fromWebContents(contents);
	const kind = value.kind === 'terminal' ? 'terminal' : 'chat';
	if (value.dropped !== false || !window || !provider || typeof value.id !== 'string' || value.id.length > 128) {
		contents.send(Channel.ChatAction, { kind: 'chatDragEnd' } satisfies ChatAction);
		return;
	}
	// The checks cannot move the system's pointer: they say where it is.
	const pointer = (process.env['HOVERDECK_CHECK'] === '1' ? (globalThis as { __hoverdeckPointer?: { x: number; y: number } }).__hoverdeckPointer : undefined) ?? screen.getCursorScreenPoint();
	const bounds = window.getContentBounds();
	const x = pointer.x - bounds.x;
	const y = pointer.y - bounds.y;
	const inside = x >= 0 && y >= 0 && x < bounds.width && y < bounds.height;
	contents.send(Channel.ChatAction, inside
		? { kind: 'chatDragEnd', x, y, drop: { kind, source: provider._surfaceId, id: value.id, token: provider._dragToken } } satisfies ChatAction
		: { kind: 'chatDragEnd' } satisfies ChatAction);
}

/** A chat tab of the sender's window, by key; nothing for another window's or an unknown key. */
function panelOf(event: IpcMainEvent | IpcMainInvokeEvent, key: unknown): ChatTabPanel | undefined {
	const record = typeof key === 'string' ? chatPanels.get(key) : undefined;
	return record && record.view.contents === event.sender ? record : undefined;
}

function registerPanelIpc(owns: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean): void {
	ipcMain.on(Channel.ChatPanelFromView, (event, key: unknown, message: unknown) => {
		const record = owns(event) ? panelOf(event, key) : undefined;
		if (record) {
			// Received first: the view's handler may move the tab and change the provider it is in.
			noteDrag(event.sender, message, providerOfPanel(record));
			record.view.receive(message);
		}
	});
	ipcMain.on(Channel.ChatPanelVisible, (event, key: unknown, visible: unknown) => {
		if (owns(event)) {
			panelOf(event, key)?.view.setVisible(visible === true);
		}
	});
	ipcMain.on(Channel.ChatPanelClose, (event, key: unknown) => {
		const record = owns(event) ? panelOf(event, key) : undefined;
		if (record) {
			closeChatPanel(record, false);
		}
	});
	ipcMain.handle(Channel.ChatPanelRestore, async (event, identity: unknown) => {
		if (!owns(event) || typeof identity !== 'string' || !/^[\w-]{1,80}$/.test(identity)) {
			return false;
		}
		const surface = await surfaceOf(event.sender);
		if (!surface || event.sender.isDestroyed() || [...surfaces.values()].some((s) => s.key === identity)) {
			return false;
		}
		// Live: the window's page reloaded, or its project moved here with the tab in its layout.
		const live = [...chatPanels.values()].find((record) => record.identity === identity);
		if (live) {
			live.view.contents = event.sender;
			return live.key;
		}
		// Saved at the last quit: the main window's chat keeps it pending until a layout claims it.
		const owner = mainProvider();
		const pending = owner?._pendingPanels.get(identity);
		if (!owner || !pending || pending._disposed) {
			return false;
		}
		const record = createChatPanel(event.sender, 'HoverDeck Chat', identity, false);
		record.identity = identity;
		pending._bindPanel(record.panel);
		adoptPanelProvider(record, pending);
		return record.key;
	});
	ipcMain.on(Channel.ChatPanelReturn, (event, key: unknown) => {
		const record = owns(event) ? panelOf(event, key) : undefined;
		if (record) {
			void returnChatPanel(record, event.sender);
		}
	});
	ipcMain.on(Channel.ChatDetach, (event, drop: unknown) => {
		if (owns(event)) {
			void detachFromChat(drop);
		}
	});
}

/** A chat tab dragged onto the window's chat: its conversations and terminals go there, live. */
async function returnChatPanel(record: ChatTabPanel, contents: WebContents): Promise<void> {
	const source = providerOfPanel(record);
	const target = await surfaceOf(contents);
	if (!source || !target || record.closed) {
		return;
	}
	const conversations = await Promise.all(source._tabs.map(async (tab) => [tab, await source._readTabDraft(tab).catch(() => source._savedDrafts.get(tab.chat.id) ?? '')] as const));
	await settledDetection(source);
	const front = source._active;
	const composer = new Set(source._composerTerminals.values());
	const terminals = source._terminals.tabs.filter((t) => !composer.has(t.id)).length;
	// The empty conversation a moved-out terminal was given beside it ("Move to a new tab" of a
	// terminal makes one) stays and goes with the tab; with no terminal, every conversation moves.
	for (const [tab, draft] of conversations) {
		if (source._tabs.includes(tab) && (tab.started || !!draft.trim() || !terminals)) {
			source._moveTabInto(tab, target.provider, draft);
		}
	}
	for (const terminal of [...source._terminals.tabs]) {
		if (!composer.has(terminal.id)) {
			source._moveTerminalInto(terminal.id, target.provider);
		}
	}
	if (front && target.provider._tabs.includes(front)) {
		target.provider._selectTab(front.id);
	}
	target.view.show();
	// Left with nothing it could move: the tab goes, as VS Code's would once emptied.
	if (!record.closed && !source._tabs.some((tab) => tab.started) && !source._terminals.tabs.some((t) => !composer.has(t.id)) && providerOfPanel(record) === source) {
		closeChatPanel(record, true);
	}
}

/** A conversation or a terminal dropped from a chat's strip onto the workbench: a chat tab of its own. */
async function detachFromChat(drop: unknown): Promise<void> {
	const value = drop as Partial<ChatTabDrop> | undefined;
	const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
	if (!value || (value.kind !== 'chat' && value.kind !== 'terminal') || !text(value.source) || !text(value.id) || !text(value.token)) {
		return;
	}
	const source = coreValue?.providers().find((provider) => provider._surfaceId === value.source && !provider._disposed);
	// The token is the page's, told only to it: a drop proves the drag began in that chat.
	if (!source || source._dragToken !== value.token) {
		return;
	}
	// A conversation does not move while the chat looks for its agents (`_canMoveTab`): wait for that.
	await settledDetection(source);
	if (value.kind === 'terminal') {
		if (source._terminals.tabs.some((t) => t.id === value.id)) {
			await source._detachTerminal(value.id, 'tab');
		}
		return;
	}
	const drag = source._tabDrag;
	if (drag?.id === value.id) {
		source._tabDrag = undefined;
		await source._detachTab(value.id, drag.draft, 'tab');
	}
}
