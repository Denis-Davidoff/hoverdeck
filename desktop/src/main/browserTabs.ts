// Browser tabs: one WebContentsView per tab, laid over the application window where the
// renderer's panel is, the way VS Code's built-in browser does it. The renderer owns the
// layout (which tab, which group, where); this file owns the pages and decides what they
// may open, use and download.
import { randomUUID } from 'node:crypto';
import {
	BrowserWindow,
	WebContentsView,
	clipboard,
	ipcMain,
	session,
	shell,
	type IpcMainEvent,
	type IpcMainInvokeEvent,
	type Session,
	type WebContents,
} from 'electron';
import { Channel, type BrowserTabOpened, type BrowserTabState, type DownloadAction, type Rect, type TabId } from '../shared/api';
import { MiniWindow } from './miniWindow';
import { blankPage, isExternal, isOpenable, isPageNavigable, resolveInput, searchUrl } from './address';
import { showContextMenu } from './contextMenu';
import { Downloads } from './downloads';
import { Permissions } from './permissions';
import { clip, Prompts } from './prompts';
import { exitPageFullScreen, FullScreenHint, isPlainEscape, leaveFullScreen, siteOf } from './fullScreen';

/** Every browser tab shares one persistent session, apart from the application's own. */
export const browserPartition = 'persist:browser';

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const maxFaviconBytes = 256 * 1024;
/** Load failures that are not failures: an aborted load (a click on another link). */
const ignoredLoadErrors = new Set([-3]);
/** Chrome's zoom steps, in percent. */
const zoomSteps = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

interface Tab {
	readonly id: TabId;
	readonly view: WebContentsView;
	rect: Rect | null;
	favicon?: string;
	faviconUrl?: string;
	error?: string;
	unresponsive?: string;
	/** One "open in another application?" question at a time; a newer one replaces it. */
	externalPrompt?: string;
	/** The renderer is being ended on purpose, to load the page again once it has gone. */
	restarting?: boolean;
	/** The page's DevTools, docked in the panel: a second view beside the page. */
	devtools?: WebContentsView;
	devtoolsRect: Rect | null;
	/** Its page is in a mini window of its own, not in this window (`popOut`). */
	mini?: MiniWindow;
	/** The page is in its own full screen (`requestFullscreen`): it takes the whole window. */
	fullscreen?: boolean;
	/** The window was already full screen when the page last took the screen: leaving is ours to do. */
	windowWasFull?: boolean;
	/** When the page's own full screen last ended, for a tab closed right after (`close`). */
	pageFullEndedAt?: number;
	/** An Esc press held back while the page is asked whether it is its own (`onKey`). */
}

/** Which window and tab a page's WebContents belongs to, for the session-wide handlers. */
const owners = new WeakMap<WebContents, { readonly tabs: BrowserTabs; readonly id: TabId }>();

let browserSession: Session | undefined;
/** Downloads are session-wide; their actions come from whichever window shows them. */
let downloadActions: ((id: string, action: DownloadAction) => void) | undefined;


/**
 * Google's sign-in hosts. Google refuses a browser whose user agent says Chrome while its
 * engine is plainly not Google Chrome (measured: the cleaned agent went to
 * `/v3/signin/rejected` four times in four), and lets Electron's own, honest agent through
 * to its `WebLiteSignIn` flow (three in three); see CLAUDE.md. Every other site keeps the
 * cleaned agent, since some refuse "Electron".
 */
const signInHosts = new Set(['accounts.google.com', 'accounts.youtube.com']);
let honestAgent = '';
let cleanAgent = '';

export function isSignInPage(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'https:' && signInHosts.has(parsed.hostname);
	} catch {
		return false;
	}
}

/** The agent a tab presents for the page it is going to. */
function presentAgentFor(contents: WebContents, url: string): void {
	const agent = isSignInPage(url) ? honestAgent : cleanAgent;
	if (agent && contents.getUserAgent() !== agent) {
		contents.setUserAgent(agent);
	}
}

/** The session every tab uses, configured once. */
function tabSession(): Session {
	if (browserSession) {
		return browserSession;
	}
	const ses = session.fromPartition(browserPartition);
	// Sites that refuse "Electron" in the user agent (Google sign-in among them) see the
	// Chromium it is. The application's own token goes too.
	honestAgent = ses.getUserAgent();
	cleanAgent = honestAgent.replace(/ Electron\/\S+/, '').replace(/ (?:HoverDeck|hoverdeck-desktop)\/\S+/i, '');
	ses.setUserAgent(cleanAgent);
	// The requests themselves, the first navigation and the page's own fetches included; the
	// tab's `navigator.userAgent` follows in `presentAgentFor`.
	ses.webRequest.onBeforeSendHeaders({ urls: [...signInHosts].map((host) => `https://${host}/*`) }, (details, callback) => {
		callback({ requestHeaders: { ...details.requestHeaders, 'User-Agent': honestAgent } });
	});
	new Permissions(async (contents, question, detail) => {
		const owner = owners.get(contents);
		if (!owner) {
			return undefined;
		}
		const { answer } = owner.tabs.prompts.ask(owner.id, question, [
			{ id: 'block', label: 'Block' },
			{ id: 'allow', label: 'Allow', primary: true },
		], detail);
		const choice = await answer;
		return choice === 'allow' ? 'allow' : choice === 'block' ? 'block' : undefined;
	}).install(ses);
	const downloads = new Downloads((contents) => {
		const owner = contents && owners.get(contents);
		return owner ? (state) => owner.tabs.send(Channel.Download, state) : undefined;
	});
	downloads.install(ses);
	downloadActions = (id, action) => downloads.act(id, action);
	browserSession = ses;
	return ses;
}

function validId(value: unknown): value is TabId {
	return typeof value === 'string' && idPattern.test(value);
}

function validRect(value: unknown): value is Rect {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const r = value as Record<string, unknown>;
	return ['x', 'y', 'width', 'height'].every((k) => typeof r[k] === 'number' && Number.isFinite(r[k]) && Math.abs(r[k] as number) < 100_000);
}

const tabPreferences = (): Electron.WebPreferences => ({
	session: tabSession(),
	sandbox: true,
	contextIsolation: true,
	nodeIntegration: false,
	webSecurity: true,
	safeDialogs: true,
	// Chromium's PDF viewer is a plugin; nothing else is.
	plugins: true,
});

/** What other parts of main (the chat's browser tools) hear of a window's tabs. */
export interface BrowserTabsListener {
	opened?(id: TabId): void;
	closed?(id: TabId): void;
	/** Its address, title or icon changed. */
	changed?(id: TabId): void;
	/** The browser tab in front, if the active panel is one. */
	activated?(id: TabId | undefined): void;
	/** The renderer's active panel, of any kind (a file, a viewer, a terminal), by its id. */
	panel?(id: string | undefined): void;
}

export class BrowserTabs {
	private readonly tabs = new Map<TabId, Tab>();
	private readonly listeners = new Set<BrowserTabsListener>();
	private activeId: TabId | undefined;
	private wantedActive: TabId | undefined;
	private frozen = false;
	/** Tabs whose views are hidden behind a picture because HTML is drawn over them. */
	private obscured = new Set<TabId>();
	private readonly pendingState = new Set<TabId>();
	private stateQueued = false;
	readonly prompts: Prompts;
	private readonly hint = new FullScreenHint();
	/**
	 * Until when the window is to leave full screen as soon as it gets there: a page that asked
	 * for it was closed while macOS was still taking the window full screen (`close`).
	 */
	private leaveOnEnterUntil = 0;

	constructor(
		private readonly window: BrowserWindow,
		private readonly isAppFrame: (url: string) => boolean,
	) {
		this.prompts = new Prompts((kind, payload) => this.send(kind === 'prompt' ? Channel.Prompt : Channel.PromptDone, payload));
		window.on('closed', () => this.dispose());
		// The window going full screen or back: the workbench stays as it is (the renderer only
		// gives up the title bar's room for the traffic lights). Leaving it ends a page's own full
		// screen too: Electron leaves the page thinking it still has the screen (measured,
		// Electron 45).
		window.on('enter-full-screen', () => {
			// Arriving for a page already gone: straight back out.
			if (Date.now() < this.leaveOnEnterUntil && !this.pageFullScreen()) {
				this.leaveOnEnterUntil = 0;
				leaveFullScreen(window);
				return;
			}
			this.sendFullScreen();
		});
		window.on('leave-full-screen', () => {
			for (const tab of this.tabs.values()) {
				if (tab.fullscreen && !tab.mini) {
					this.endPageFullScreen(tab);
				}
			}
			this.sendFullScreen();
		});
		window.on('resize', () => {
			for (const tab of this.tabs.values()) {
				if (tab.fullscreen) {
					this.place(tab);
				}
			}
		});
	}

	/** Whether a page of this window (not of a mini window) has the screen to itself. */
	private pageFullScreen(): boolean {
		return [...this.tabs.values()].some((tab) => tab.fullscreen && !tab.mini);
	}

	isFullScreen(): boolean {
		return !this.window.isDestroyed() && this.window.isFullScreen() && !this.pageFullScreen();
	}

	private sendFullScreen(): void {
		this.send(Channel.FullScreen, this.isFullScreen());
	}

	toggleFullScreen(on?: boolean): void {
		if (!this.window.isDestroyed()) {
			this.window.setFullScreen(on ?? !this.window.isFullScreen());
		}
	}

	/**
	 * Esc in a page in its own full screen: Chromium ends it before the page sees the key (measured
	 * on YouTube, whose player binds Esc too). Ended here as well, in case a page ever gets the key
	 * first and keeps it. Esc anywhere else is the page's: the window's own full screen is the
	 * system's, left with ⌃⌘F or the green button, as in any macOS application.
	 */
	private onKey(tab: Tab, input: Electron.Input): void {
		if (tab.fullscreen && input.type === 'keyDown' && isPlainEscape(input)) {
			exitPageFullScreen(tab.view.webContents);
		}
	}

	/** A page leaves its own full screen, whether or not it agrees: it goes back to its panel. */
	private endPageFullScreen(tab: Tab): void {
		exitPageFullScreen(tab.view.webContents);
		this.setPageFullScreen(tab, false);
	}

	private setPageFullScreen(tab: Tab, on: boolean): void {
		if (!!tab.fullscreen === on) {
			return;
		}
		tab.fullscreen = on;
		if (!on) {
			tab.pageFullEndedAt = Date.now();
		}
		if (on) {
			// The others leave theirs: one page has the screen at a time.
			for (const other of this.tabs.values()) {
				if (other !== tab && other.fullscreen) {
					this.endPageFullScreen(other);
				}
			}
		}
		if (tab.mini) {
			tab.mini.setPageFullScreen(on);
		} else {
			if (on && !this.window.isDestroyed()) {
				// Re-adding a view puts it above the others — and takes the keyboard from it on
				// macOS (measured: no page was focused afterwards, so a short Esc reached nothing).
				// The page asked with a user gesture, so it had the keyboard: it gets it back.
				this.window.contentView.addChildView(tab.view);
				tab.view.webContents.focus();
			}
			this.place(tab);
		}
		// The hint once the window has finished going full screen, as Chrome's bubble comes.
		const owner = tab.mini?.window ?? this.window;
		let shown = false;
		const show = (): void => {
			if (!shown && tab.fullscreen && this.tabs.get(tab.id) === tab) {
				shown = true;
				this.hint.show(owner, siteOf(tab.view.webContents.getURL()), tab.view.webContents);
			}
		};
		if (!on) {
			this.hint.hide();
		} else if (owner.isFullScreen()) {
			show();
		} else {
			// Or a moment later, should the window not get there (macOS can refuse a window that is
			// not in front): the page fills the window all the same.
			owner.once('enter-full-screen', show);
			setTimeout(show, 1500);
		}
		this.queueState(tab.id);
	}

	/** True when an IPC message came from this window's application frame. */
	owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		const frame = event.senderFrame;
		return !this.window.isDestroyed() && event.sender === this.window.webContents && !!frame && frame.parent === null && this.isAppFrame(frame.url);
	}

	listen(listener: BrowserTabsListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private emit(run: (listener: BrowserTabsListener) => void): void {
		for (const listener of [...this.listeners]) {
			try {
				run(listener);
			} catch (error) {
				console.error(error);
			}
		}
	}

	/** Every tab, in the order they were opened. */
	ids(): TabId[] {
		return [...this.tabs.keys()];
	}

	contentsOf(id: TabId): WebContents | undefined {
		const contents = this.tabs.get(id)?.view.webContents;
		return contents && !contents.isDestroyed() ? contents : undefined;
	}

	faviconOf(id: TabId): string | undefined {
		return this.tabs.get(id)?.faviconUrl;
	}

	get active(): TabId | undefined {
		return this.activeId;
	}

	private activePanel: string | undefined;

	/** The renderer's active panel, whatever it shows: `file:<path>`, `view:<path>`, a tab id… */
	get panel(): string | undefined {
		return this.activePanel;
	}

	setPanel(id: string | undefined): void {
		if (id !== this.activePanel) {
			this.activePanel = id;
			// Another tab brought forward (a key, the chat's agent): the page that had the
			// screen gives it up, as Chrome's does, or it would hide the tab now in front.
			for (const tab of this.tabs.values()) {
				if (tab.fullscreen && !tab.mini && tab.id !== id) {
					this.endPageFullScreen(tab);
				}
			}
			this.emit((listener) => listener.panel?.(id));
		}
	}

	/** The renderer's active panel, when it is a browser tab. */
	setActive(id: TabId | undefined): void {
		// A panel is active before main has made its view; it becomes active when it is made.
		this.wantedActive = id;
		const next = id && this.tabs.has(id) ? id : undefined;
		if (next !== this.activeId) {
			this.activeId = next;
			this.emit((listener) => listener.activated?.(next));
		}
	}

	create(id: TabId, input: string | undefined): void {
		if (this.tabs.has(id)) {
			return;
		}
		const view = new WebContentsView({ webPreferences: tabPreferences() });
		this.adopt(id, view);
		const resolved = resolveInput(input ?? '');
		void view.webContents.loadURL('url' in resolved ? resolved.url : blankPage).catch(() => {});
	}

	private adopt(id: TabId, view: WebContentsView): Tab {
		const tab: Tab = { id, view, rect: null, devtoolsRect: null };
		this.tabs.set(id, tab);
		owners.set(view.webContents, { tabs: this, id });
		view.setVisible(false);
		view.setBackgroundColor('#ffffff');
		this.window.contentView.addChildView(view);
		this.wire(tab);
		this.queueState(id);
		this.emit((listener) => listener.opened?.(id));
		if (this.wantedActive === id) {
			this.setActive(id);
		}
		return tab;
	}

	private wire(tab: Tab): void {
		const wc = tab.view.webContents;
		const update = (): void => this.queueState(tab.id);

		wc.setWindowOpenHandler((details) => {
			if (isExternal(details.url)) {
				this.offerExternal(tab, details.url);
				return { action: 'deny' };
			}
			// A popup starts blank and navigates itself (OAuth windows do); anything else must
			// be a page address.
			if (details.url && details.url !== blankPage && !isOpenable(details.url)) {
				return { action: 'deny' };
			}
			return {
				action: 'allow',
				outlivesOpener: true,
				// The page's own WebContents goes into a tab, so `window.opener` keeps working.
				createWindow: (options) => {
					const childId = `t-${randomUUID()}`;
					const adopted = (options as { webContents?: WebContents }).webContents;
					const child = adopted ? new WebContentsView({ webContents: adopted }) : new WebContentsView({ webPreferences: tabPreferences() });
					this.adopt(childId, child);
					if (!adopted) {
						void child.webContents.loadURL(details.url || blankPage).catch(() => {});
					}
					this.send(Channel.Opened, { id: childId, openerId: tab.id, url: details.url, background: details.disposition === 'background-tab' });
					return child.webContents;
				},
			};
		});

		// A page may only take its own tab to another web page. A link for another
		// application is offered to the user; anything else (file:, script schemes) stops.
		wc.on('will-navigate', (event) => {
			if (isPageNavigable(event.url)) {
				return;
			}
			event.preventDefault();
			if (isExternal(event.url)) {
				this.offerExternal(tab, event.url);
			}
		});
		wc.on('will-redirect', (event) => {
			if (event.isMainFrame && !isPageNavigable(event.url)) {
				event.preventDefault();
			}
		});

		wc.on('did-start-navigation', (details) => {
			if (details.isMainFrame && !details.isSameDocument) {
				presentAgentFor(wc, details.url);
			}
		});

		// Questions belong to the page that asked them, so they go when another page
		// commits. Not at `did-start-navigation`: a link to a file starts as a navigation,
		// becomes a download, and leaves the page (and its question) where they were.
		wc.on('did-navigate', () => {
			this.prompts.dropFor(tab.id);
			tab.externalPrompt = undefined;
			tab.unresponsive = undefined;
		});
		wc.on('did-start-loading', () => {
			tab.error = undefined;
			update();
		});
		wc.on('did-stop-loading', update);
		wc.on('did-navigate', update);
		wc.on('did-navigate-in-page', update);
		wc.on('page-title-updated', update);
		wc.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
			if (isMainFrame && !ignoredLoadErrors.has(code)) {
				tab.error = description || `Error ${code}`;
				update();
			}
		});
		wc.on('render-process-gone', (_event, details) => {
			this.endUnresponsive(tab);
			if (tab.restarting) {
				tab.restarting = false;
				// Not in this event: the WebContents is still being torn down here.
				setImmediate(() => {
					if (!wc.isDestroyed()) {
						wc.reload();
					}
				});
				return;
			}
			if (details.reason !== 'clean-exit') {
				tab.error = `The page stopped (${details.reason}). Reload to try again.`;
				update();
			}
		});
		wc.on('unresponsive', () => {
			if (tab.unresponsive) {
				return;
			}
			const { id, answer } = this.prompts.ask(tab.id, 'This page is not responding.', [
				{ id: 'wait', label: 'Wait' },
				{ id: 'reload', label: 'Reload', primary: true },
			]);
			tab.unresponsive = id;
			update();
			void answer.then((choice) => {
				if (tab.unresponsive === id) {
					tab.unresponsive = undefined;
					update();
				}
				if (choice === 'reload' && !wc.isDestroyed()) {
					// A page stuck in a script does not reload: its renderer is busy. It is
					// ended, and loaded again once it has gone (`render-process-gone`); a
					// reload sent at once lands on the dying renderer and is lost.
					tab.restarting = true;
					wc.forcefullyCrashRenderer();
				}
			});
		});
		wc.on('responsive', () => this.endUnresponsive(tab));
		wc.on('enter-html-full-screen', () => {
			const owner = tab.mini?.window ?? this.window;
			tab.windowWasFull = !owner.isDestroyed() && owner.isFullScreen();
			this.setPageFullScreen(tab, true);
		});
		// The page left its own full screen — Esc, its own button, `document.exitFullscreen()`:
		// the window goes back to what it was before. Full screen because of the page, it leaves
		// with it (Electron does that itself, and is asked again here: it did not always, seen
		// with a tab closed). Full screen before the page (the user's ⌃⌘F), it stays so. Not when
		// this application ended it (`endPageFullScreen`: a tab switch, the window leaving),
		// which clears `fullscreen` first.
		wc.on('leave-html-full-screen', () => {
			const theirs = !!tab.fullscreen;
			this.setPageFullScreen(tab, false);
			const owner = tab.mini?.window ?? this.window;
			if (theirs && tab.windowWasFull === false) {
				leaveFullScreen(owner);
			}
		});
		wc.on('before-input-event', (_event, input) => this.onKey(tab, input));
		wc.on('page-favicon-updated', (_event, urls) => void this.loadFavicon(tab, urls[0]));
		wc.on('focus', () => this.send(Channel.Focused, tab.id));
		// DevTools closed from inside (a page navigating to devtools://, a crash): the
		// docked view goes with them.
		wc.on('devtools-closed', () => this.dropDevtools(tab));
		wc.on('found-in-page', (_event, result) => {
			if (result.finalUpdate) {
				this.send(Channel.Found, { id: tab.id, active: result.activeMatchOrdinal ?? 0, matches: result.matches ?? 0 });
			}
		});
		wc.on('zoom-changed', (_event, direction) => this.zoom(tab.id, direction === 'in' ? 'in' : 'out'));
		wc.on('context-menu', (_event, params) => {
			showContextMenu(this.window, wc, params, {
				openInNewTab: (url) => this.send(Channel.OpenUrl, { openerId: tab.id, url, background: true }),
				search: (text) => this.send(Channel.OpenUrl, { openerId: tab.id, url: searchUrl(text), background: false }),
				// Opened docked first; called on closed DevTools, `inspectElement` would
				// open Electron's own detached window instead.
				inspect: (x, y) => {
					this.showDevtools(tab, true);
					wc.inspectElement(x, y);
				},
			});
		});
	}

	private endUnresponsive(tab: Tab): void {
		if (tab.unresponsive) {
			this.prompts.withdraw(tab.unresponsive);
		}
	}

	private offerExternal(tab: Tab, url: string): void {
		if (tab.externalPrompt) {
			this.prompts.withdraw(tab.externalPrompt);
		}
		let scheme = 'another application';
		try {
			scheme = `the application for ${new URL(url).protocol}`;
		} catch {
			// isExternal already parsed it
		}
		const { id, answer } = this.prompts.ask(tab.id, `This page wants to open ${scheme}.`, [
			{ id: 'cancel', label: 'Cancel' },
			{ id: 'open', label: 'Open', primary: true },
		], clip(url, 300));
		tab.externalPrompt = id;
		void answer.then((choice) => {
			if (tab.externalPrompt === id) {
				tab.externalPrompt = undefined;
			}
			if (choice === 'open') {
				void shell.openExternal(url).catch(() => {});
			}
		});
	}

	private async loadFavicon(tab: Tab, url: string | undefined): Promise<void> {
		if (!url || url === tab.faviconUrl) {
			return;
		}
		tab.faviconUrl = url;
		let favicon: string | undefined;
		try {
			if (url.startsWith('data:image/')) {
				favicon = url.length <= maxFaviconBytes * 1.4 ? url : undefined;
			} else if (/^https?:/.test(url)) {
				const response = await tabSession().fetch(url);
				const type = response.headers.get('content-type') ?? '';
				const body = Buffer.from(await response.arrayBuffer());
				if (response.ok && type.startsWith('image/') && body.length <= maxFaviconBytes) {
					favicon = `data:${type.split(';')[0]};base64,${body.toString('base64')}`;
				}
			}
		} catch {
			favicon = undefined;
		}
		// The page may have moved on while the icon was fetched.
		if (tab.faviconUrl === url && this.tabs.get(tab.id) === tab) {
			tab.favicon = favicon;
			this.queueState(tab.id);
		}
	}

	/** State changes come in bursts; one post per tab per task. */
	private queueState(id: TabId): void {
		this.pendingState.add(id);
		if (this.stateQueued) {
			return;
		}
		this.stateQueued = true;
		setImmediate(() => {
			this.stateQueued = false;
			for (const pending of this.pendingState) {
				const tab = this.tabs.get(pending);
				if (tab && !tab.view.webContents.isDestroyed()) {
					const state = this.stateOf(tab);
					this.send(Channel.State, state);
					tab.mini?.state({ url: state.url, title: state.title, loading: state.loading, canGoBack: state.canGoBack, canGoForward: state.canGoForward });
					this.emit((listener) => listener.changed?.(pending));
				}
			}
			this.pendingState.clear();
		});
	}

	private stateOf(tab: Tab): BrowserTabState {
		const wc = tab.view.webContents;
		return {
			id: tab.id,
			url: wc.getURL(),
			title: wc.getTitle(),
			favicon: tab.favicon,
			loading: wc.isLoading(),
			canGoBack: wc.navigationHistory.canGoBack(),
			canGoForward: wc.navigationHistory.canGoForward(),
			error: tab.error,
			zoom: Math.round(wc.getZoomFactor() * 100),
			unresponsive: !!tab.unresponsive,
			devtools: !!tab.devtools,
		};
	}

	send(channel: string, payload: unknown): void {
		if (!this.window.isDestroyed()) {
			this.window.webContents.send(channel, payload);
		}
	}

	layout(id: TabId, rect: Rect | null, devtools: Rect | null): void {
		const tab = this.tabs.get(id);
		if (!tab) {
			return;
		}
		const usable = (r: Rect | null): Rect | null => (r && r.width > 0 && r.height > 0 ? r : null);
		tab.rect = usable(rect);
		tab.devtoolsRect = usable(devtools);
		this.place(tab);
	}

	private place(tab: Tab): void {
		// A page in a mini window is placed by that window.
		if (tab.mini) {
			return;
		}
		// A page in its own full screen takes the whole window, above everything, menus and
		// pictures included: nothing of the application is drawn while it has the screen.
		if (tab.fullscreen && !this.window.isDestroyed()) {
			const [width, height] = this.window.getContentSize();
			tab.view.setBounds({ x: 0, y: 0, width, height });
			tab.view.setVisible(true);
			tab.devtools?.setVisible(false);
			return;
		}
		const put = (view: WebContentsView | undefined, rect: Rect | null): void => {
			if (!view) {
				return;
			}
			if (!rect || this.frozen || this.obscured.has(tab.id)) {
				view.setVisible(false);
				return;
			}
			view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) });
			view.setVisible(true);
		};
		put(tab.view, tab.rect);
		// DevTools are shown only beside a page that is shown.
		put(tab.devtools, tab.rect ? tab.devtoolsRect : null);
	}

	/**
	 * DevTools in a second view of their own, docked in the panel the way Chrome docks them.
	 * `setDevToolsWebContents` takes a WebContents that has never navigated, so each
	 * opening makes a fresh view, and closing destroys it (Electron leaves that to us).
	 */
	showDevtools(tab: Tab, show: boolean): void {
		const wc = tab.view.webContents;
		if (wc.isDestroyed() || show === !!tab.devtools) {
			return;
		}
		if (!show) {
			wc.closeDevTools();
			this.dropDevtools(tab);
			return;
		}
		if (wc.isDevToolsOpened()) {
			wc.closeDevTools();
		}
		const view = new WebContentsView();
		view.setVisible(false);
		view.setBackgroundColor('#202124');
		this.window.contentView.addChildView(view);
		tab.devtools = view;
		wc.setDevToolsWebContents(view.webContents);
		wc.openDevTools({ mode: 'detach', activate: false });
		view.webContents.on('focus', () => this.send(Channel.Focused, tab.id));
		this.place(tab);
		this.queueState(tab.id);
	}

	private dropDevtools(tab: Tab): void {
		const view = tab.devtools;
		if (!view) {
			return;
		}
		tab.devtools = undefined;
		tab.devtoolsRect = null;
		if (!this.window.isDestroyed()) {
			this.window.contentView.removeChildView(view);
		}
		if (!view.webContents.isDestroyed()) {
			view.webContents.close();
		}
		this.queueState(tab.id);
	}

	devtools(id: TabId, show: boolean | 'toggle'): void {
		const tab = this.tabs.get(id);
		// DevTools dock in the main window's panel: a page in a mini window has none.
		if (tab && !tab.mini) {
			this.showDevtools(tab, show === 'toggle' ? !tab.devtools : show);
		}
	}

	navigate(id: TabId, input: string): string | undefined {
		const tab = this.tabs.get(id);
		if (!tab) {
			return 'That tab is closed.';
		}
		const resolved = resolveInput(input);
		if ('error' in resolved) {
			return resolved.error;
		}
		void tab.view.webContents.loadURL(resolved.url).catch(() => {});
		return undefined;
	}

	act(id: TabId, action: 'back' | 'forward' | 'reload' | 'hardReload' | 'stop' | 'focus' | 'stopFind'): void {
		const wc = this.tabs.get(id)?.view.webContents;
		if (!wc || wc.isDestroyed()) {
			return;
		}
		switch (action) {
			case 'back':
				if (wc.navigationHistory.canGoBack()) {
					wc.navigationHistory.goBack();
				}
				break;
			case 'forward':
				if (wc.navigationHistory.canGoForward()) {
					wc.navigationHistory.goForward();
				}
				break;
			case 'reload':
				wc.reload();
				break;
			case 'hardReload':
				wc.reloadIgnoringCache();
				break;
			case 'stop':
				wc.stop();
				break;
			case 'focus':
				wc.focus();
				break;
			case 'stopFind':
				wc.stopFindInPage('clearSelection');
				break;
		}
	}

	find(id: TabId, text: string, forward: boolean, next: boolean): void {
		const wc = this.tabs.get(id)?.view.webContents;
		if (!wc || wc.isDestroyed()) {
			return;
		}
		if (!text) {
			wc.stopFindInPage('clearSelection');
			this.send(Channel.Found, { id, active: 0, matches: 0 });
			return;
		}
		wc.findInPage(text, { forward, findNext: next });
	}

	zoom(id: TabId, change: 'in' | 'out' | 'reset'): void {
		const tab = this.tabs.get(id);
		const wc = tab?.view.webContents;
		if (!tab || !wc || wc.isDestroyed()) {
			return;
		}
		const current = Math.round(wc.getZoomFactor() * 100);
		let target = 100;
		if (change === 'in') {
			target = zoomSteps.find((step) => step > current) ?? zoomSteps[zoomSteps.length - 1];
		} else if (change === 'out') {
			target = [...zoomSteps].reverse().find((step) => step < current) ?? zoomSteps[0];
		}
		wc.setZoomFactor(target / 100);
		// Chromium zooms per site: every tab showing the same host follows.
		for (const other of this.tabs.values()) {
			this.queueState(other.id);
		}
	}

	/** A picture of a view, or nothing when there is none to take. */
	private async shoot(view: WebContentsView): Promise<string | undefined> {
		// While the window is behind another one the compositor may have no frame to give
		// (UnknownVizError); one comes a moment later.
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				if (view.webContents.isDestroyed()) {
					return undefined;
				}
				const image = await view.webContents.capturePage();
				if (!image.isEmpty()) {
					return `data:image/jpeg;base64,${image.toJPEG(80).toString('base64')}`;
				}
			} catch {
				// Tried again below.
			}
			await new Promise((resolve) => setTimeout(resolve, 80));
		}
		return undefined;
	}

	/** Pictures of a tab's page and DevTools, keyed `id` and `id:devtools`, when shown. */
	private async shootTab(tab: Tab, shots: Record<string, string>): Promise<void> {
		const take = async (key: string, view: WebContentsView): Promise<void> => {
			const shot = await this.shoot(view);
			if (shot) {
				shots[key] = shot;
			}
		};
		await Promise.all([
			take(tab.id, tab.view),
			...(tab.devtools && tab.devtoolsRect ? [take(`${tab.id}:devtools`, tab.devtools)] : []),
		]);
	}

	async freeze(): Promise<Record<TabId, string>> {
		this.frozen = true;
		const shots: Record<TabId, string> = {};
		// A tab already obscured is hidden: its picture is the one the renderer has.
		await Promise.all([...this.tabs.values()].filter((tab) => tab.rect && !tab.fullscreen && !this.obscured.has(tab.id)).map((tab) => this.shootTab(tab, shots)));
		// Checked again: a thaw may have arrived while the pictures were taken.
		if (this.frozen) {
			for (const tab of this.tabs.values()) {
				if (tab.mini || tab.fullscreen) {
					continue;
				}
				tab.view.setVisible(false);
				tab.devtools?.setVisible(false);
			}
		}
		return shots;
	}

	/**
	 * The tabs HTML is drawn over (a menu, a notification), as the whole set: each is hidden
	 * behind a picture, every other tab is shown again. Answers the pictures of the tabs that
	 * were not obscured before; the renderer keeps the rest.
	 */
	async obscure(ids: readonly TabId[]): Promise<Record<string, string>> {
		const wanted = new Set(ids.filter((id) => this.tabs.has(id)));
		const shots: Record<string, string> = {};
		if (!this.frozen) {
			await Promise.all([...wanted].filter((id) => !this.obscured.has(id)).map((id) => {
				const tab = this.tabs.get(id);
				return tab?.rect ? this.shootTab(tab, shots) : undefined;
			}));
		}
		this.obscured = wanted;
		for (const tab of this.tabs.values()) {
			this.place(tab);
		}
		return shots;
	}

	/**
	 * The tab's page into a mini window of its own, as it is: the view moves, nothing reloads.
	 * The renderer closes the tab's panel without closing the tab. Answers whether it moved.
	 */
	popOut(id: TabId): boolean {
		const tab = this.tabs.get(id);
		if (!tab || tab.mini || this.window.isDestroyed() || tab.view.webContents.isDestroyed()) {
			return false;
		}
		if (tab.fullscreen) {
			this.endPageFullScreen(tab);
		}
		this.dropDevtools(tab);
		this.obscured.delete(id);
		tab.rect = null;
		this.window.contentView.removeChildView(tab.view);
		tab.mini = new MiniWindow(this.window, tab.view, {
			navigate: (input) => void this.navigate(id, input),
			act: (action) => this.act(id, action),
			toTab: () => this.popIn(id),
			refresh: () => this.queueState(id),
			closed: () => {
				// The window went with its page: the tab goes too.
				if (this.tabs.get(id)?.mini) {
					this.tabs.get(id)!.mini = undefined;
					this.close(id);
				}
			},
		});
		this.queueState(id);
		return true;
	}

	/**
	 * A link from another application (HoverDeck as the default browser): a new tab whose page
	 * opens straight into a mini window. The tab is this window's, so "Open as Tab" lands here.
	 */
	openInMini(url: string): boolean {
		const id = `t-${randomUUID()}`;
		this.create(id, url);
		return this.popOut(id);
	}

	/** Whether any page of this window is in a mini window. */
	hasMini(): boolean {
		return [...this.tabs.values()].some((tab) => tab.mini);
	}

	/**
	 * Whether the renderer listens (`app:ready`): a tab handed to it before then is lost, so "Open
	 * as Tab" waits for it — a link that opened the application finds the window still loading.
	 */
	setRendererReady(ready: boolean): void {
		this.rendererReady = ready;
		if (ready) {
			for (const id of this.waitingPopIns.splice(0)) {
				this.popIn(id);
			}
		}
	}

	private rendererReady = false;
	private readonly waitingPopIns: TabId[] = [];

	/** "Open as Tab": the page back into this window, as a tab the renderer adopts. */
	private popIn(id: TabId): void {
		const tab = this.tabs.get(id);
		if (!tab?.mini || this.window.isDestroyed()) {
			return;
		}
		// A window kept hidden behind the mini windows (a link opened the application) shows now.
		if (!this.window.isVisible()) {
			this.window.show();
		}
		if (!this.rendererReady) {
			if (!this.waitingPopIns.includes(id)) {
				this.waitingPopIns.push(id);
			}
			return;
		}
		if (tab.fullscreen) {
			this.endPageFullScreen(tab);
		}
		const mini = tab.mini;
		tab.mini = undefined;
		mini.release();
		tab.view.setVisible(false);
		this.window.contentView.addChildView(tab.view);
		this.send(Channel.Opened, { id, openerId: '', url: tab.view.webContents.getURL(), background: false } satisfies BrowserTabOpened);
		this.window.focus();
		this.queueState(id);
	}

	/** The page's address on the clipboard; answers what was copied. */
	copyAddress(id: TabId): string | undefined {
		const url = this.tabs.get(id)?.view.webContents.getURL();
		if (!url || url === blankPage) {
			return undefined;
		}
		clipboard.writeText(url);
		return url;
	}

	/** The page in the system's default browser; answers an error sentence when refused. */
	async openExternal(id: TabId): Promise<string | undefined> {
		const url = this.tabs.get(id)?.view.webContents.getURL();
		if (!url || !/^https?:/i.test(url)) {
			return 'Only http and https pages open in the default browser.';
		}
		try {
			await shell.openExternal(url);
			return undefined;
		} catch {
			return 'The default browser could not be opened.';
		}
	}

	thaw(): void {
		this.frozen = false;
		for (const tab of this.tabs.values()) {
			this.place(tab);
		}
	}

	close(id: TabId): void {
		const tab = this.tabs.get(id);
		if (!tab) {
			return;
		}
		this.tabs.delete(id);
		this.obscured.delete(id);
		if (this.activeId === id) {
			this.setActive(undefined);
		}
		this.emit((listener) => listener.closed?.(id));
		this.prompts.dropFor(id);
		// A tab closed while its page has the screen, or just after it gave it up (closing the tab
		// brought another forward, which ended it): Electron does not always take the window out
		// of the full screen the page put it in — its page is gone before it can (seen in the
		// checks). Done here, unless the window was full screen before the page.
		const pageMadeIt = tab.windowWasFull === false && !tab.mini && (tab.fullscreen || Date.now() - (tab.pageFullEndedAt ?? 0) < 3000);
		if (tab.fullscreen) {
			tab.fullscreen = false;
			this.hint.hide();
		}
		if (pageMadeIt) {
			// The window may still be on its way into full screen (it takes macOS most of a second):
			// it leaves on arrival then.
			this.leaveOnEnterUntil = Date.now() + 3000;
			setTimeout(() => {
				if (!this.window.isDestroyed() && this.window.isFullScreen() && !this.pageFullScreen()) {
					this.leaveOnEnterUntil = 0;
					leaveFullScreen(this.window);
				}
			}, 400);
		}
		this.dropDevtools(tab);
		if (tab.mini) {
			const mini = tab.mini;
			tab.mini = undefined;
			mini.release();
		} else if (!this.window.isDestroyed()) {
			this.window.contentView.removeChildView(tab.view);
		}
		if (!tab.view.webContents.isDestroyed()) {
			tab.view.webContents.close();
		}
	}

	dispose(): void {
		this.hint.hide();
		this.prompts.dispose();
		for (const id of [...this.tabs.keys()]) {
			this.close(id);
		}
	}
}

/** The IPC surface, registered once; each message is routed to its window's tabs. */
export function registerBrowserIpc(tabsFor: (sender: WebContents) => BrowserTabs | undefined): void {
	const route = (event: IpcMainEvent | IpcMainInvokeEvent, id: unknown): [BrowserTabs, TabId] | undefined => {
		const tabs = tabsFor(event.sender);
		return tabs && tabs.owns(event) && validId(id) ? [tabs, id] : undefined;
	};
	const window = (event: IpcMainEvent | IpcMainInvokeEvent): BrowserTabs | undefined => {
		const tabs = tabsFor(event.sender);
		return tabs && tabs.owns(event) ? tabs : undefined;
	};
	ipcMain.handle(Channel.Create, (event, id: unknown, input: unknown) => {
		const target = route(event, id);
		if (target && (input === undefined || typeof input === 'string')) {
			target[0].create(target[1], input);
		}
	});
	ipcMain.handle(Channel.Navigate, (event, id: unknown, input: unknown) => {
		const target = route(event, id);
		if (!target || typeof input !== 'string') {
			return 'Not allowed.';
		}
		return target[0].navigate(target[1], input);
	});
	ipcMain.on(Channel.Layout, (event, id: unknown, rect: unknown, devtools: unknown) => {
		const target = route(event, id);
		if (target && (rect === null || validRect(rect)) && (devtools === null || devtools === undefined || validRect(devtools))) {
			target[0].layout(target[1], rect, devtools ?? null);
		}
	});
	ipcMain.on(Channel.DevTools, (event, id: unknown, show: unknown) => {
		const target = route(event, id);
		if (target && (show === true || show === false || show === 'toggle')) {
			target[0].devtools(target[1], show);
		}
	});
	ipcMain.on(Channel.Active, (event, id: unknown) => {
		const tabs = window(event);
		// Any panel's id: a browser tab's makes it the active one; every id is kept as the panel
		// in front, which the chat offers to attach (a file's path is in it).
		if (tabs && (id === null || (typeof id === 'string' && id.length <= 4096 && !id.includes('\0')))) {
			tabs.setPanel(id ?? undefined);
			tabs.setActive(validId(id) ? id : undefined);
		}
	});
	ipcMain.on(Channel.Close, (event, id: unknown) => {
		const target = route(event, id);
		target?.[0].close(target[1]);
	});
	const actions = [
		[Channel.Back, 'back'],
		[Channel.Forward, 'forward'],
		[Channel.Stop, 'stop'],
		[Channel.Focus, 'focus'],
		[Channel.StopFind, 'stopFind'],
	] as const;
	for (const [channel, action] of actions) {
		ipcMain.on(channel, (event, id: unknown) => {
			const target = route(event, id);
			target?.[0].act(target[1], action);
		});
	}
	ipcMain.on(Channel.Reload, (event, id: unknown, ignoreCache: unknown) => {
		const target = route(event, id);
		target?.[0].act(target[1], ignoreCache === true ? 'hardReload' : 'reload');
	});
	ipcMain.on(Channel.Find, (event, id: unknown, text: unknown, forward: unknown, next: unknown) => {
		const target = route(event, id);
		if (target && typeof text === 'string' && text.length <= 1000) {
			target[0].find(target[1], text, forward !== false, next === true);
		}
	});
	ipcMain.on(Channel.Zoom, (event, id: unknown, change: unknown) => {
		const target = route(event, id);
		if (target && (change === 'in' || change === 'out' || change === 'reset')) {
			target[0].zoom(target[1], change);
		}
	});
	ipcMain.on(Channel.Answer, (event, promptId: unknown, actionId: unknown) => {
		const tabs = window(event);
		if (tabs && typeof promptId === 'string' && typeof actionId === 'string') {
			tabs.prompts.answer(promptId, actionId);
		}
	});
	ipcMain.on(Channel.DownloadAction, (event, downloadId: unknown, action: unknown) => {
		if (window(event) && typeof downloadId === 'string' && (action === 'cancel' || action === 'show' || action === 'open' || action === 'dismiss')) {
			downloadActions?.(downloadId, action);
		}
	});
	ipcMain.handle(Channel.Freeze, async (event) => window(event)?.freeze() ?? {});
	ipcMain.handle(Channel.Obscure, async (event, ids: unknown) => {
		const tabs = window(event);
		if (!tabs || !Array.isArray(ids) || ids.length > 500 || !ids.every(validId)) {
			return {};
		}
		return tabs.obscure(ids);
	});
	ipcMain.handle(Channel.PopOut, (event, id: unknown) => {
		const target = route(event, id);
		return target ? target[0].popOut(target[1]) : false;
	});
	ipcMain.handle(Channel.CopyAddress, (event, id: unknown) => {
		const target = route(event, id);
		return target?.[0].copyAddress(target[1]);
	});
	ipcMain.handle(Channel.OpenExternal, async (event, id: unknown) => {
		const target = route(event, id);
		return target ? target[0].openExternal(target[1]) : 'Not allowed.';
	});
	ipcMain.on(Channel.Thaw, (event) => window(event)?.thaw());
	ipcMain.handle(Channel.FullScreenGet, (event) => window(event)?.isFullScreen() ?? false);
	ipcMain.on(Channel.FullScreenToggle, (event, on: unknown) => window(event)?.toggleFullScreen(typeof on === 'boolean' ? on : undefined));
}
