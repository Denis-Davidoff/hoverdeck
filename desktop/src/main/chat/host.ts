// The HoverDeck chat beside the workbench: the extension's own `ChatViewProvider`, run in
// main over the `vscode` shim (`./vscode.ts`), drawing into a frame of the application
// renderer served from `hoverdeck-chat://view/`.
//
// The frame is what a VS Code webview is: a page of its own origin, talking to its host by
// messages. Here the host is two hops away — frame → application renderer → main — and back.
// The frame is told `window.aiBrowserChatHost` by a script we put first in its page, so the
// chat's own renderer (`preview-src/chat.ts`) runs unchanged.
import { ipcMain, protocol, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, relative, resolve, sep } from 'node:path';
import { tabProject } from '../../../../src/chat/chatProject';
import { groupStrip } from '../../../../preview-src/tabProjects';
import { Channel, type ChatAction, type ChatAnswer, type ChatEditorSelection, type ChatProjectMarks, type ChatTitleCommand, type TabId } from '../../shared/api';
import type { BrowserTabs } from '../browserTabs';
import { bridgeBrowserTabs } from './browserBridge';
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

	constructor(readonly contents: WebContents) {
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
				owner.contents.send(Channel.ChatReload);
			},
			onDidReceiveMessage: owner.received.event,
			postMessage: async (message: unknown): Promise<boolean> => {
				if (owner.contents.isDestroyed()) {
					return false;
				}
				owner.contents.send(Channel.ChatToView, message);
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
	readonly view: ChatWebview;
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
function bootstrap(parentOrigin: string): string {
	return `(() => {
	const parent = window.parent;
	const parentOrigin = ${JSON.stringify(parentOrigin)};
	const stateKey = 'hoverdeck.chat.webviewState';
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
		const surface = [...surfaces.values()][0];
		if (url.host !== 'view' || !surface) {
			return new Response('Not found', { status: 404 });
		}
		if (url.pathname === '/index.html') {
			const html = surface.view.html;
			const nonce = /'nonce-([^']+)'/.exec(html)?.[1] ?? '';
			const head = `<style nonce="${nonce}">${themeVariables()}</style><script nonce="${nonce}">${bootstrap(parentOrigin())}</script>`;
			const page = html.replace(/<head>/i, `<head>${head}`);
			return new Response(page, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' } });
		}
		if (url.pathname.startsWith('/r/')) {
			const path = normalize(decodeURIComponent(url.pathname.slice(2)));
			if (!surface.view.allows(path)) {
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
		openBrowser: (url) => act({ kind: 'openBrowser', url }),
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
	readonly chat: { folder?: string; copy?: unknown };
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

/** The chat for one window, in its folder: the provider, its MCP server and its browser bridge. */
async function startSurface(contents: WebContents, window: ChatWindow): Promise<ChatSurface> {
	const chatFolder = { value: window.folder() };
	vscode.setShimHost(windowHost(contents, window, chatFolder));
	installGitShim();
	// The panel in front, which the chat offers to attach: a file, a picture, a page.
	const showFront = (): void => vscode.setFrontTab(frontOf(window.tabs.panel, window.folder(), window.tabs));
	showFront();
	const unfront = window.tabs.listen({ panel: showFront, changed: (id) => id === window.tabs.panel && showFront() });
	const unbridge = bridgeBrowserTabs(window.tabs, {
		open: (url, background) => new Promise((resolve) => {
			if (contents.isDestroyed()) {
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
	const provider = new ChatViewProvider(context as never, browser, () => {
		const state = mcp.state;
		const url = state.kind === 'running' ? state.server.url : undefined;
		return state.kind === 'running' && url ? { url, token: state.server.token } : undefined;
	}) as unknown as {
		resolveWebviewView(view: unknown): void;
		dispose(): void;
		newChat(where?: 'here' | 'tab' | 'window'): Promise<void>;
		showHistory(): void;
		showAllAgents(): void;
		showKeepAwake(): void;
		showSettings(): void;
	};
	const tabsOf = provider as unknown as ProviderTabs;
	chatPort.target = ChatViewProvider.mcpControl();
	// The scripted checks reach the MCP server as an agent would (scripts/check-chat.mjs).
	if (process.env['HOVERDECK_CHECK'] === '1') {
		(globalThis as { __hoverdeckChat?: unknown }).__hoverdeckChat = {
			mcp: () => mcp.state,
			folder: () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath,
			// The chat's own QuickPick and input box, as its code calls them.
			window: vscode.window,
			// Its conversations and the folder each works in.
			tabs: () => tabsOf._tabs.map((t) => ({ id: t.id, cwd: t.cwd, folder: t.chat.folder, started: t.started, front: t === tabsOf._active })),
		};
	}
	const chatView = new ChatWebview(contents);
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
		// is not undone by the state that comes before its own tab is forward.
		if (active === frontShown || switching) {
			frontShown = active;
			return;
		}
		frontShown = active;
		const folder = tab && !tab.chat.copy ? tab.cwd : undefined;
		if (folder && folder !== chatFolder.value && existsSync(folder) && tabsOf._tabProjectId(tab!) !== 'home') {
			window.followProject(folder);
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
		if (before) {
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
		vscode.notifyFoldersChanged();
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
		view: chatView,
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
			// The view first, as when VS Code closes one: its conversations end and are saved.
			chatView.dispose();
			provider.dispose();
			reapply.dispose();
			mcp.dispose();
			browser.dispose();
			unbridge();
			unfront();
			unfolder();
			vscode.setFrontTab(undefined);
			void vscode.flushContext(context);
		},
	};
	surfaces.set(contents, surface);
	provider.resolveWebviewView(chatView);
	return surface;
}

/**
 * `owns` checks the sender is an application window's own frame; `windowOf` finds what the
 * chat needs of that window.
 */
export function registerChatIpc(owns: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean, windowOf: (contents: WebContents) => ChatWindow | undefined, parentOrigin: () => string): void {
	serveChat(parentOrigin);
	ipcMain.handle(Channel.ChatOpen, async (event) => {
		if (!owns(event)) {
			return false;
		}
		const contents = event.sender;
		if (surfaces.has(contents) || starting.has(contents)) {
			return true;
		}
		const window = windowOf(contents);
		if (!window) {
			return false;
		}
		const start = startSurface(contents, window).finally(() => starting.delete(contents));
		starting.set(contents, start);
		await start;
		// One chat for the window, whichever project is in front: it follows the project
		// (`switchProject` in `startSurface`) rather than starting over.
		contents.once('destroyed', () => {
			surfaces.get(contents)?.dispose();
		});
		return true;
	});
	ipcMain.on(Channel.ChatFromView, (event, message: unknown) => {
		if (owns(event)) {
			surfaces.get(event.sender)?.view.receive(message);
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
}
