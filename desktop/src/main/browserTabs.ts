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
import { SnapshotStore, type Snapshot } from './snapshotStore';
import { blankPage, isExternal, isOpenable, isPageNavigable, resolveInput, searchUrl } from './address';
import { adBlocker } from './adblock';
import { extensionStore } from './extensions';
import { extensionHost } from './extensionApi';
import { webStoreId } from './webStore';
import { showContextMenu } from './contextMenu';
import { Downloads } from './downloads';
import { netHooks } from './netHooks';
import { Permissions } from './permissions';
import { clip, Prompts } from './prompts';
import { exitPageFullScreen, FullScreenHint, isPlainEscape, leaveFullScreen, siteOf } from './fullScreen';

/** Every browser tab shares one persistent session, apart from the application's own. */
export const browserPartition = 'persist:browser';

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;
const maxFaviconBytes = 256 * 1024;
/** Load failures that are not failures: an aborted load (a click on another link). */
const ignoredLoadErrors = new Set([-3]);
/** How long a loading state shown (spinner or not) stays at least, and how long a load other than a navigation must last to show one (`syncLoading`). */
const loadingDwellMs = 700;
const loadingDelayMs = 500;

/** Chrome's zoom steps, in percent. */
const zoomSteps = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500];

interface Tab {
	readonly id: TabId;
	readonly view: WebContentsView;
	rect: Rect | null;
	/** When the main frame last committed a page (for judging a picture taken as it left). */
	committedAt?: number;
	/** The picture taken a moment after the page settles, in case the one on leaving fails. */
	settleTimer?: NodeJS.Timeout;
	/** The loading state shown (spinner, Stop), smoothed from `isLoading()` by `syncLoading`. */
	shownLoading?: boolean;
	loadingShownAt?: number;
	/** When the page last began loading while the spinner was off. */
	loadingSince?: number;
	loadingTimer?: NodeJS.Timeout;
	/** A main-frame navigation is under way: its spinner shows at once. */
	navigating?: boolean;
	/** When the last picture of this tab was kept. */
	pictureAt?: number;
	/** Which document each history entry was made in (a counter per tab): a step between two entries of one document is the page's own (`step`). */
	docs?: Map<number, number>;
	doc?: number;
	favicon?: string;
	faviconUrl?: string;
	error?: string;
	unresponsive?: string;
	/** One "open in another application?" question at a time; a newer one replaces it. */
	externalPrompt?: string;
	/** The Chrome Web Store page's "add to HoverDeck" bar: the extension it is for and its prompt. */
	storePrompt?: { readonly extension: string; readonly prompt: string };
	/** The renderer is being ended on purpose, to load the page again once it has gone. */
	restarting?: boolean;
	/** The page's DevTools, docked in the panel: a second view beside the page. */
	devtools?: WebContentsView;
	devtoolsRect: Rect | null;
	/** Its page is in a mini window of its own, not in this window (`popOut`). */
	mini?: MiniWindow;
	/** A page opened it (`window.open`): its blank page is that page's to write into, never an empty tab. */
	popup?: boolean;
	/** The keyboard was meant for this page while its view was hidden: given when it shows, until then. */
	focusUntil?: number;
	/** The page is in its own full screen (`requestFullscreen`): it takes the whole window. */
	fullscreen?: boolean;
	/** The window was already full screen when the page last took the screen: leaving is ours to do. */
	windowWasFull?: boolean;
	/** When the page's own full screen last ended, for a tab closed right after (`close`). */
	pageFullEndedAt?: number;
}

/** A tab on its way from one window to another (`release` / `take`); nothing to read in it. */
export interface MovingTab {
	readonly id: TabId;
}

/** A tab's WebContents, for the process list (metrics.ts). */
export interface TabProcessInfo {
	readonly id: TabId;
	readonly contentsId: number;
	readonly devtoolsId?: number;
	readonly title: string;
	readonly url: string;
	/** Its view is on screen (a tab behind another in its group, or in a project behind, is not). */
	readonly shown: boolean;
	readonly fullscreen: boolean;
	readonly mini: boolean;
}

/** Which window and tab a page's WebContents belongs to, for the session-wide handlers. */
const owners = new WeakMap<WebContents, { readonly tabs: BrowserTabs; readonly id: TabId }>();
/** Every window's tabs (the checks read their covers). */
const allTabSets = new Set<BrowserTabs>();
/** Pictures of pages left behind, for an instant back and forward (snapshotStore.ts). */
const snapshots = new SnapshotStore();
/** The cover's page: a picture filling the view; a press or a wheel on it says so in its title. */
const coverPage = `data:text/html,${encodeURIComponent('<!doctype html><meta charset=utf-8><style>html,body{margin:0;height:100%;overflow:hidden;background:transparent}img{display:block;width:100%;height:auto}</style><img id=i alt=""><script>const i=document.getElementById("i");window.show=async(src,bg)=>{document.body.style.background=bg;i.src=src;try{await i.decode()}catch{}};window.clear=()=>{i.removeAttribute("src");document.body.style.background="transparent"};let n=0;for(const t of ["pointerdown","wheel","keydown"])addEventListener(t,()=>{document.title="input-"+(++n)},{passive:true});</script>')}`;
/** Back or forward in the tab a WebContents belongs to, through its pictures when it has them. */
export function historyStep(contents: WebContents, delta: -1 | 1): void {
	const owner = owners.get(contents);
	if (owner) {
		owner.tabs.step(owner.id, delta);
	} else if (delta < 0 ? contents.navigationHistory.canGoBack() : contents.navigationHistory.canGoForward()) {
		contents.navigationHistory.goToOffset(delta);
	}
}
if (process.env['HOVERDECK_CHECK'] === '1') {
	(globalThis as { __hoverdeckSnapshots?: unknown }).__hoverdeckSnapshots = snapshots;
	(globalThis as { __hoverdeckCovers?: unknown }).__hoverdeckCovers = () => [...allTabSets].map((set) => set.coverState());
}

let browserSession: Session | undefined;
/** Downloads are session-wide; their actions come from whichever window shows them. */
let downloadActions: ((id: string, action: DownloadAction) => void) | undefined;


/** The session every tab uses, configured once. */
export function tabsSession(): Session {
	return tabSession();
}

function tabSession(): Session {
	if (browserSession) {
		return browserSession;
	}
	const ses = session.fromPartition(browserPartition);
	// The user agent is Electron's own, `Electron/…` included, on every site. A cleaned agent
	// claims Chrome while the engine is plainly not Google Chrome (client hints name only
	// `Chromium`, `window.chrome` is empty), and bot checks refuse that mismatch: Google's
	// sign-in and Cloudflare's challenge alike. See CLAUDE.md, "The user agent is Electron's own".
	// No setter: `session.setUserAgent` would not reach a WebContents already made anyway.
	// No error reports to the sites' collectors (Network Error Logging, the Reporting API): a site
	// asks for them with these headers and the network service sends them on its own, outside
	// `webRequest`, so the only way to stop them is never to take the policy. Chromium has no
	// switch for it. See CLAUDE.md, "No tracking".
	const reportingHeaders = new Set(['nel', 'report-to', 'reporting-endpoints']);
	netHooks(ses).setHeadersReceived('no-reporting', {
		urls: ['http://*/*', 'https://*/*'],
		run: (_details, headers) => {
			const names = Object.keys(headers);
			if (!names.some((name) => reportingHeaders.has(name.toLowerCase()))) {
				return undefined;
			}
			return Object.fromEntries(Object.entries(headers).filter(([name]) => !reportingHeaders.has(name.toLowerCase())));
		},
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

/** Typed or programmatic input, with one addition to `resolveInput`: an installed extension's own pages. */
function resolveTabInput(input: string): ReturnType<typeof resolveInput> {
	const trimmed = input.trim();
	if (/^chrome-extension:\/\//i.test(trimmed)) {
		return extensionStore()?.isExtensionPage(trimmed) ? { url: trimmed } : { error: 'That extension is not installed.' };
	}
	return resolveInput(input);
}

/** A page of an extension going to another page of the same extension. */
function sameExtension(from: string, to: string): boolean {
	try {
		const a = new URL(from);
		const b = new URL(to);
		return a.protocol === 'chrome-extension:' && b.protocol === 'chrome-extension:' && a.hostname === b.hostname && !!extensionStore()?.isExtensionPage(to);
	} catch {
		return false;
	}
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
	// Runs the session's preloads (the ad blocker's, an extension frame's) in iframes too. Despite
	// its name it gives no frame Node: the frames stay sandboxed, as the main frame is.
	nodeIntegrationInSubFrames: true,
	// Chromium's PDF viewer is a plugin; nothing else is.
	plugins: true,
});

/** What other parts of main (the chat's browser tools) hear of a window's tabs. */
export interface BrowserTabsListener {
	opened?(id: TabId): void;
	closed?(id: TabId): void;
	/** Taken into this window from another (`take`), its page running on. */
	attached?(id: TabId): void;
	/** Released to another window (`release`): not closed, but no longer this window's. */
	detached?(id: TabId): void;
	/** Its address, title or icon changed. */
	changed?(id: TabId): void;
	/** The browser tab in front, if the active panel is one. */
	activated?(id: TabId | undefined): void;
	/** The renderer's active panel, of any kind (a file, a viewer, a terminal), by its id. */
	panel?(id: string | undefined): void;
}

export class BrowserTabs {
	private readonly tabs = new Map<TabId, Tab>();
	/** What last took the keyboard by the user's doing: the workbench or a page that was shown. */
	private focusedBefore: Electron.WebContents | undefined;
	/** A view over a tab showing the picture of the page it is going back or forward to. */
	private cover: WebContentsView | undefined;
	private covering: { tab: Tab; timer: NodeJS.Timeout; shownAt: number } | undefined;
	/**
	 * A tab brought back from its mini window ("Open as Tab"), until the renderer has put it in
	 * front. Focusing the window hands the keyboard back to the page that was on screen, whose
	 * `focus` would bring that page back to the front over the tab just added.
	 */
	private poppingIn: { id: TabId; until: number; shown: boolean } | undefined;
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
		allTabSets.add(this);
		window.on('closed', () => this.dispose());
		window.webContents.on('focus', () => {
			this.focusedBefore = window.webContents;
		});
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

	/** Every tab's WebContents, for the process list. */
	describe(): TabProcessInfo[] {
		const list: TabProcessInfo[] = [];
		for (const tab of this.tabs.values()) {
			const wc = tab.view.webContents;
			if (wc.isDestroyed()) {
				continue;
			}
			const devtools = tab.devtools?.webContents;
			list.push({
				id: tab.id,
				contentsId: wc.id,
				devtoolsId: devtools && !devtools.isDestroyed() ? devtools.id : undefined,
				title: wc.getTitle(),
				url: wc.getURL(),
				shown: !!tab.mini || tab.view.getVisible(),
				fullscreen: !!tab.fullscreen,
				mini: !!tab.mini,
			});
		}
		return list;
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

	/** Whether `contents` is a page or its docked DevTools shown in this window (not a mini window). */
	ownsShown(contents: Electron.WebContents): boolean {
		return this.viewOf(contents) !== undefined;
	}

	/** Whether that page's view is on screen now (an overlay hides it for as long as it covers it). */
	isShownNow(contents: Electron.WebContents): boolean {
		return this.viewOf(contents)?.getVisible() ?? false;
	}

	private viewOf(contents: Electron.WebContents): WebContentsView | undefined {
		for (const tab of this.tabs.values()) {
			if (tab.mini) {
				continue;
			}
			if (tab.view.webContents === contents) {
				return tab.view;
			}
			if (tab.devtools?.webContents === contents) {
				return tab.devtools;
			}
		}
		return undefined;
	}

	faviconOf(id: TabId): string | undefined {
		return this.tabs.get(id)?.faviconUrl;
	}

	/** The window these tabs are in. */
	get browserWindow(): BrowserWindow {
		return this.window;
	}

	/** The tab whose page has this `webContents.id` (the id Chrome extensions know a tab by). */
	idOfContents(contentsId: number): TabId | undefined {
		for (const [id, tab] of this.tabs) {
			if (!tab.view.webContents.isDestroyed() && tab.view.webContents.id === contentsId) {
				return id;
			}
		}
		return undefined;
	}

	sizeOf(id: TabId): { width: number; height: number } | undefined {
		const rect = this.tabs.get(id)?.rect;
		return rect ? { width: Math.round(rect.width), height: Math.round(rect.height) } : undefined;
	}

	/**
	 * A tab an extension opens (`chrome.tabs.create`): made here and handed to the renderer as a
	 * page it adopts, so its id is known at once. `url` is a web address or the extension's page.
	 */
	openForExtension(url: string, background: boolean): TabId | undefined {
		if (!isOpenable(url) && !extensionStore()?.isExtensionPage(url)) {
			return undefined;
		}
		const id = `t-${randomUUID()}`;
		const view = new WebContentsView({ webPreferences: tabPreferences() });
		this.adopt(id, view);
		void view.webContents.loadURL(url).catch(() => {});
		this.send(Channel.Opened, { id, openerId: '', url, background } satisfies BrowserTabOpened);
		if (!background) {
			this.window.focus();
		}
		return id;
	}

	/** The keyboard back to what had it before a hidden view took it: the address bar or a page. */
	giveFocusBack(): void {
		const before = this.focusedBefore;
		if (before && !before.isDestroyed()) {
			before.focus();
		} else if (!this.window.isDestroyed()) {
			this.window.webContents.focus();
		}
	}

	/** Brings a tab to the front of its group, and its window to the front. */
	reveal(id: TabId): void {
		if (this.tabs.has(id)) {
			this.send(Channel.Focused, id);
			if (!this.window.isDestroyed()) {
				this.window.focus();
			}
		}
	}

	/** Asks the renderer to close a tab's panel; its dispose closes the tab here. */
	requestClose(id: TabId): void {
		if (this.tabs.has(id)) {
			this.send(Channel.RequestClose, id);
		}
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
			if (this.covering && this.covering.tab.id !== next) {
				this.uncover(this.covering.tab);
			}
		}
		// The renderer's own choice of another tab after it showed the popped-in one ends the hold.
		if (this.poppingIn?.shown && next !== this.poppingIn.id) {
			this.poppingIn = undefined;
		} else if (next && this.poppingIn?.id === next && !this.poppingIn.shown) {
			this.poppingIn.shown = true;
			const wc = this.tabs.get(next)!.view.webContents;
			setTimeout(() => {
				if (!wc.isDestroyed() && this.activeId === next) wc.focus();
			}, 0);
		}
	}

	create(id: TabId, input: string | undefined): void {
		if (this.tabs.has(id)) {
			return;
		}
		const view = new WebContentsView({ webPreferences: tabPreferences() });
		this.adopt(id, view);
		const resolved = resolveTabInput(input ?? '');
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
		// The window the tab belongs to now: a tab can move to another window with its project
		// (`release` / `take`), and its handlers follow it rather than the window that made it.
		const o = (): BrowserTabs => owners.get(wc)?.tabs ?? this;
		const update = (): void => o().queueState(tab.id);

		wc.setWindowOpenHandler((details) => {
			if (isExternal(details.url)) {
				o().offerExternal(tab, details.url);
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
				// It opens in a mini window: a link a page opens (target=_blank, window.open, a
				// ⌘-click) is a quick look, and only ⌘T and New Tab make a tab. "Open as Tab" in
				// the mini window takes it into the workbench.
				createWindow: (options) => {
					const childId = `t-${randomUUID()}`;
					const adopted = (options as { webContents?: WebContents }).webContents;
					const child = adopted ? new WebContentsView({ webContents: adopted }) : new WebContentsView({ webPreferences: tabPreferences() });
					const owner = o();
					owner.adopt(childId, child).popup = true;
					if (!adopted) {
						void child.webContents.loadURL(details.url || blankPage).catch(() => {});
					}
					if (!owner.popOut(childId, details.disposition === 'background-tab')) {
						owner.send(Channel.Opened, { id: childId, openerId: tab.id, url: details.url, background: details.disposition === 'background-tab' });
					}
					return child.webContents;
				},
			};
		});

		// A page may only take its own tab to another web page. A link for another
		// application is offered to the user; anything else (file:, script schemes) stops.
		wc.on('will-navigate', (event) => {
			if (isPageNavigable(event.url) || sameExtension(wc.getURL(), event.url)) {
				return;
			}
			event.preventDefault();
			if (isExternal(event.url)) {
				o().offerExternal(tab, event.url);
			}
		});
		wc.on('will-redirect', (event) => {
			if (event.isMainFrame && !isPageNavigable(event.url)) {
				event.preventDefault();
			}
		});

		wc.on('did-start-navigation', (details) => {
			if (details.isMainFrame && !details.isSameDocument) {
				tab.navigating = true;
				o().syncLoading(tab);
				// A picture of the page being left, for coming back to it (`step`).
				void o().keepPicture(tab);
			}
		});

		// Questions belong to the page that asked them, so they go when another page
		// commits. Not at `did-start-navigation`: a link to a file starts as a navigation,
		// becomes a download, and leaves the page (and its question) where they were.
		wc.on('did-navigate', (_event, url) => {
			o().prompts.dropFor(tab.id);
			tab.externalPrompt = undefined;
			tab.unresponsive = undefined;
			tab.storePrompt = undefined;
			o().offerStoreExtension(tab, url);
		});
		// The store is a single-page application: going from one extension to another is an
		// in-page navigation.
		wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
			if (isMainFrame) {
				o().offerStoreExtension(tab, url);
			}
		});
		wc.on('did-start-loading', () => {
			tab.error = undefined;
			o().syncLoading(tab);
			update();
		});
		wc.on('did-stop-loading', () => {
			tab.navigating = false;
			o().syncLoading(tab);
			update();
		});
		// The cover goes once the page it stands for is drawn, or could not load.
		wc.on('did-finish-load', () => void o().uncoverWhenDrawn(tab));
		// A picture of the page once it has settled: after it loads, and again once the user stops
		// scrolling, clicking or typing. The picture taken on leaving is often too late (a fast next
		// page commits before the capture comes back), so this is the one usually shown.
		const settle = (ms: number): void => {
			clearTimeout(tab.settleTimer);
			tab.settleTimer = setTimeout(() => void o().keepPicture(tab, false), ms);
		};
		// The main frame's load, not `did-stop-loading`: that fires for every frame's load too, and a
		// page reloading a widget or a benchmark loading a frame per test would be captured again and
		// again (a GPU read-back and a JPEG encode each time).
		wc.on('did-finish-load', () => settle(600));
		wc.on('input-event', (_event, input) => {
			if (input.type === 'mouseWheel' || input.type === 'mouseUp' || input.type === 'keyUp' || input.type === 'gestureScrollEnd') {
				settle(700);
			} else if (input.type === 'mouseDown' && Date.now() - (tab.pictureAt ?? 0) > 300) {
				// A press is often a link about to be followed: the page as it is now, before the click.
				void o().keepPicture(tab, false);
			}
		});
		// A cover whose page never loads again: a step within one document (a single-page app's own
		// history), a load that stopped without finishing, a page that kept itself (beforeunload).
		wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
			if (isMainFrame) {
				tab.docs?.set(wc.navigationHistory.getActiveIndex(), tab.doc ?? 0);
				void o().uncoverWhenDrawn(tab);
			}
		});
		wc.on('did-stop-loading', () => void o().uncoverWhenDrawn(tab));
		wc.on('will-prevent-unload', () => o().uncover(tab));
		wc.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
			if (isMainFrame && code !== -3) {
				o().uncover(tab);
			}
		});
		wc.on('did-navigate', () => {
			tab.committedAt = Date.now();
			const history = wc.navigationHistory;
			tab.doc = (tab.doc ?? 0) + 1;
			tab.docs ??= new Map();
			for (const index of tab.docs.keys()) {
				if (index >= history.length()) {
					tab.docs.delete(index);
				}
			}
			tab.docs.set(history.getActiveIndex(), tab.doc);
			snapshots.prune(String(wc.id), history.getActiveIndex(), history.length(), (index) => history.getEntryAtIndex(index)?.url);
		});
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
			o().endUnresponsive(tab);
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
			const { id, answer } = o().prompts.ask(tab.id, 'This page is not responding.', [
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
		wc.on('responsive', () => o().endUnresponsive(tab));
		wc.on('enter-html-full-screen', () => {
			const owner = tab.mini?.window ?? o().window;
			tab.windowWasFull = !owner.isDestroyed() && owner.isFullScreen();
			o().setPageFullScreen(tab, true);
		});
		// The page left its own full screen — Esc, its own button, `document.exitFullscreen()`:
		// the window goes back to what it was before. Full screen because of the page, it leaves
		// with it (Electron does that itself, and is asked again here: it did not always, seen
		// with a tab closed). Full screen before the page (the user's ⌃⌘F), it stays so. Not when
		// this application ended it (`endPageFullScreen`: a tab switch, the window leaving),
		// which clears `fullscreen` first.
		wc.on('leave-html-full-screen', () => {
			const theirs = !!tab.fullscreen;
			o().setPageFullScreen(tab, false);
			const owner = tab.mini?.window ?? o().window;
			if (theirs && tab.windowWasFull === false) {
				leaveFullScreen(owner);
			}
		});
		wc.on('before-input-event', (_event, input) => o().onKey(tab, input));
		wc.on('page-favicon-updated', (_event, urls) => void o().loadFavicon(tab, urls[0]));
		// Only a page that is shown can be chosen by focusing it. On macOS a view just added to the
		// window takes the keyboard by itself, and reading that as the user's choice brought every
		// background tab to the front (`chrome.tabs.create({ active: false })`).
		wc.on('focus', () => {
			const popping = o().poppingIn;
			if (popping && popping.id !== tab.id && Date.now() < popping.until) {
				return;
			}
			if (tab.view.getVisible() || tab.mini) {
				o().focusedBefore = wc;
				o().send(Channel.Focused, tab.id);
			} else {
				o().giveFocusBack();
			}
		});
		// DevTools closed from inside (a page navigating to devtools://, a crash): the
		// docked view goes with them.
		wc.on('devtools-closed', () => o().dropDevtools(tab));
		wc.on('found-in-page', (_event, result) => {
			if (result.finalUpdate) {
				o().send(Channel.Found, { id: tab.id, active: result.activeMatchOrdinal ?? 0, matches: result.matches ?? 0 });
			}
		});
		wc.on('zoom-changed', (_event, direction) => o().zoom(tab.id, direction === 'in' ? 'in' : 'out'));
		wc.on('context-menu', (_event, params) => {
			void showContextMenu(o().window, wc, params, {
				openInMini: (url) => void o().openInMini(url),
				step: (delta) => o().step(tab.id, delta),
				openInNewTab: (url) => o().send(Channel.OpenUrl, { openerId: tab.id, url, background: true }),
				search: (text) => void o().openInMini(searchUrl(text)),
				// Opened docked first; called on closed DevTools, `inspectElement` would
				// open Electron's own detached window instead.
				inspect: (x, y) => {
					o().showDevtools(tab, true);
					wc.inspectElement(x, y);
				},
				...(adBlocker()?.canPick(wc) ? { hide: (mode: 'element' | 'scan', x: number, y: number) => void adBlocker()?.pick(wc, mode, { x, y }) } : {}),
			}, extensionHost()?.contextMenuItems(wc, params));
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

	/**
	 * On a Chrome Web Store page about one extension, a bar offers to add it to HoverDeck.
	 * The store's own button says to switch to Chrome: it needs `chrome.webstorePrivate`, which
	 * only Chrome has, and no script of ours goes into the store's page to fake it.
	 */
	private offerStoreExtension(tab: Tab, url: string): void {
		const store = extensionStore();
		const extension = webStoreId(url);
		if (tab.storePrompt && tab.storePrompt.extension === extension) {
			return;
		}
		if (tab.storePrompt) {
			this.prompts.withdraw(tab.storePrompt.prompt);
			tab.storePrompt = undefined;
		}
		if (!store || !extension) {
			return;
		}
		const installed = store.has(extension);
		const { id, answer } = this.prompts.ask(
			tab.id,
			installed ? 'This extension is installed in HoverDeck.' : 'This extension can be added to HoverDeck.',
			installed
				? [{ id: 'dismiss', label: 'OK' }, { id: 'update', label: 'Check for Update' }]
				: [{ id: 'dismiss', label: 'Not Now' }, { id: 'add', label: 'Add to HoverDeck', primary: true }],
			installed ? undefined : 'The store’s own button asks for Google Chrome; this one installs it here.',
		);
		tab.storePrompt = { extension, prompt: id };
		void answer.then(async (choice) => {
			if (choice !== 'add' && choice !== 'update') {
				return;
			}
			const result = await store.install(extension, this.window);
			if (tab.storePrompt?.prompt !== id) {
				// The tab went on to another page meanwhile.
				return;
			}
			const text = result.ok
				? result.updated ? `Updated “${result.extension.name}” to ${result.extension.version}.` : installed ? `“${result.extension.name}” is up to date.` : `Added “${result.extension.name}”.`
				: result.cancelled ? undefined : `Could not add the extension: ${result.error}`;
			if (!text) {
				tab.storePrompt = undefined;
				return;
			}
			const done = this.prompts.ask(tab.id, clip(text), [{ id: 'ok', label: 'OK', primary: true }], result.ok && result.extension.error ? clip(`It did not load: ${result.extension.error}`) : undefined);
			tab.storePrompt = { extension, prompt: done.id };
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

	/**
	 * The spinner and the Reload/Stop button follow `isLoading()` with a lag, so a page that loads in
	 * short bursts (frames, ads, a feed polling) does not make them blink (asked for: "a delay of
	 * 0.5–1 s"). A state shown stays at least `loadingDwellMs`; a load that is not the page's own
	 * navigation must last `loadingDelayMs` before the spinner comes on. A navigation shows it at once.
	 */
	syncLoading(tab: Tab): void {
		const wc = tab.view.webContents;
		clearTimeout(tab.loadingTimer);
		tab.loadingTimer = undefined;
		if (wc.isDestroyed()) {
			return;
		}
		const actual = wc.isLoading();
		const shown = tab.shownLoading ?? false;
		const now = Date.now();
		if (actual === shown) {
			tab.loadingSince = undefined;
			return;
		}
		let wait = loadingDwellMs - (now - (tab.loadingShownAt ?? 0));
		if (actual && !tab.navigating) {
			tab.loadingSince ??= now;
			wait = Math.max(wait, loadingDelayMs - (now - tab.loadingSince));
		}
		if (wait > 0) {
			tab.loadingTimer = setTimeout(() => this.syncLoading(tab), wait);
			return;
		}
		tab.shownLoading = actual;
		tab.loadingShownAt = now;
		tab.loadingSince = undefined;
		this.queueState(tab.id);
	}

	private stateOf(tab: Tab): BrowserTabState {
		const wc = tab.view.webContents;
		const url = wc.getURL();
		// With DevTools open the blank page itself is what the user looks at.
		const empty = (!url || url === blankPage) && !tab.popup && !tab.error && !tab.devtools;
		return {
			id: tab.id,
			url,
			// A blank page's title is its address; an empty tab is "New Tab" (the renderer's word).
			title: empty ? '' : wc.getTitle(),
			favicon: tab.favicon,
			loading: tab.shownLoading ?? wc.isLoading(),
			canGoBack: wc.navigationHistory.canGoBack(),
			canGoForward: wc.navigationHistory.canGoForward(),
			error: tab.error,
			zoom: Math.round(wc.getZoomFactor() * 100),
			unresponsive: !!tab.unresponsive,
			devtools: !!tab.devtools,
			empty,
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
		if (tab.focusUntil && tab.view.getVisible()) {
			const due = Date.now() < tab.focusUntil && this.activeId === tab.id;
			tab.focusUntil = undefined;
			if (due) {
				tab.view.webContents.focus();
			}
		}
		if (this.covering?.tab === tab) {
			if (tab.view.getVisible() && tab.rect) {
				this.cover?.setBounds(tab.view.getBounds());
			} else {
				this.uncover(tab);
			}
		}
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
		const resolved = resolveTabInput(input);
		if ('error' in resolved) {
			return resolved.error;
		}
		void tab.view.webContents.loadURL(resolved.url).catch(() => {});
		return undefined;
	}

	act(id: TabId, action: 'back' | 'forward' | 'reload' | 'hardReload' | 'stop' | 'focus' | 'stopFind'): void {
		const tab = this.tabs.get(id);
		const wc = tab?.view.webContents;
		if (!tab || !wc || wc.isDestroyed()) {
			return;
		}
		switch (action) {
			case 'back':
				this.step(id, -1);
				break;
			case 'forward':
				this.step(id, 1);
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
				// A hidden view hands the keyboard straight back (`giveFocusBack`). An empty tab's is
				// hidden until its first address, so the page gets it as it comes on screen.
				if (tab.view.getVisible() || tab.mini) {
					wc.focus();
				} else {
					tab.focusUntil = Date.now() + 1000;
				}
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
	popOut(id: TabId, background = false): boolean {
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
		}, { background });
		this.queueState(id);
		return true;
	}

	/**
	 * A link opened anywhere but ⌘T and New Tab — another application (HoverDeck as the default
	 * browser), a page's context menu, a terminal, the chat, a Markdown preview: a new tab whose
	 * page opens straight into a mini window. The tab is this window's, so "Open as Tab" lands
	 * here. Only web addresses: anything else opens nothing.
	 */
	openInMini(url: string, background = false): boolean {
		if (!isOpenable(url) || this.window.isDestroyed()) {
			return false;
		}
		const id = `t-${randomUUID()}`;
		this.create(id, url);
		return this.popOut(id, background);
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
		this.poppingIn = { id, until: Date.now() + 2000, shown: false };
		this.send(Channel.Opened, { id, openerId: '', url: tab.view.webContents.getURL(), background: false } satisfies BrowserTabOpened);
		this.window.focus();
		this.queueState(id);
	}

	/**
	 * The tab taken out of this window as it is, for another window to `take`: its page keeps
	 * running and nothing reloads (a project moving to another window, its pages with it). A tab
	 * in a mini window stays where it is. Nothing is told closed: the tab goes on, elsewhere.
	 */
	release(id: TabId): MovingTab | undefined {
		const tab = this.tabs.get(id);
		if (!tab || tab.mini || tab.view.webContents.isDestroyed()) {
			return undefined;
		}
		if (tab.fullscreen) {
			this.endPageFullScreen(tab);
		}
		// The docked DevTools are a view of this window's; they open again in the new one.
		this.dropDevtools(tab);
		this.prompts.dropFor(id);
		tab.externalPrompt = undefined;
		tab.unresponsive = undefined;
		this.obscured.delete(id);
		this.tabs.delete(id);
		tab.rect = null;
		tab.devtoolsRect = null;
		if (this.activeId === id) {
			this.setActive(undefined);
		}
		if (!this.window.isDestroyed()) {
			this.window.contentView.removeChildView(tab.view);
		}
		this.emit((listener) => listener.detached?.(id));
		return tab as unknown as MovingTab;
	}

	/** A tab another window `release`d, now this window's; its panel here attaches to it (`adopted`). */
	take(moving: MovingTab): void {
		const tab = moving as unknown as Tab;
		if (this.tabs.has(tab.id) || tab.view.webContents.isDestroyed()) {
			return;
		}
		this.tabs.set(tab.id, tab);
		owners.set(tab.view.webContents, { tabs: this, id: tab.id });
		tab.view.setVisible(false);
		if (!this.window.isDestroyed()) {
			this.window.contentView.addChildView(tab.view);
		}
		this.queueState(tab.id);
		this.emit((listener) => listener.attached?.(tab.id));
		if (this.wantedActive === tab.id) {
			this.setActive(tab.id);
		}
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
		this.uncover(tab);
		clearTimeout(tab.settleTimer);
		clearTimeout(tab.loadingTimer);
		if (!tab.view.webContents.isDestroyed()) {
			snapshots.dropTab(String(tab.view.webContents.id));
		}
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

	/** Whether a tab is shown in this window's workbench, where a cover can stand over it. */
	private shownHere(tab: Tab): boolean {
		return !tab.mini && !!tab.rect && !tab.fullscreen && !this.frozen && !this.obscured.has(tab.id) && tab.view.getVisible() && !this.window.isDestroyed();
	}

	/**
	 * A picture of the page the tab is leaving, kept under its history entry. Taken only of a page
	 * on screen, and dropped if the tab committed the next page before the picture came back (the
	 * frame could already be the new page's).
	 */
	async keepPicture(tab: Tab, leaving = true): Promise<void> {
		const wc = tab.view.webContents;
		if (wc.isDestroyed() || !this.shownHere(tab) || this.covering?.tab === tab || (!leaving && wc.isLoading())) {
			return;
		}
		if (leaving) {
			clearTimeout(tab.settleTimer);
		}
		const url = wc.getURL();
		const index = wc.navigationHistory.getActiveIndex();
		// During a back or forward the active index moves before the address does: that frame is not
		// the entry's.
		if (!/^https?:/.test(url) || index < 0 || wc.navigationHistory.getEntryAtIndex(index)?.url !== url) {
			return;
		}
		const askedAt = Date.now();
		try {
			let image = await wc.capturePage();
			// Behind another window the compositor may have no frame for a moment (as in `shoot`);
			// the settled picture can wait for one, the one on leaving cannot.
			for (let attempt = 1; !leaving && image.isEmpty() && attempt < 3; attempt++) {
				await new Promise((resolve) => setTimeout(resolve, 80));
				if (wc.isDestroyed()) {
					return;
				}
				image = await wc.capturePage();
			}
			if (image.isEmpty() || wc.isDestroyed()) {
				return;
			}
			// The next page committed meanwhile: the frame is still this page's only if the commit came
			// well after the picture was asked for (the compositor answers with the frame it has then).
			const moved = wc.getURL() !== url || wc.navigationHistory.getActiveIndex() !== index;
			if (moved && (!leaving || (tab.committedAt ?? 0) - askedAt < 25)) {
				return;
			}
			const size = image.getSize();
			snapshots.put(String(wc.id), index, { url, image: image.toJPEG(78), width: size.width, height: size.height });
			tab.pictureAt = Date.now();
			// Made now, so the first Back does not wait for the cover's own page to load.
			this.ensureCover();
		} catch {
			// No picture: going back loads as before.
		}
	}

	/** Back or forward: the picture of the page it goes to is shown at once, the page loads under it. */
	step(id: TabId, delta: -1 | 1): void {
		const tab = this.tabs.get(id);
		const wc = tab?.view.webContents;
		if (!tab || !wc || wc.isDestroyed()) {
			return;
		}
		const history = wc.navigationHistory;
		const target = history.getActiveIndex() + delta;
		if (target < 0 || target >= history.length()) {
			return;
		}
		const url = history.getEntryAtIndex(target)?.url;
		// Within one document the page redraws itself at once; a picture would only stand in its way.
		const doc = tab.docs?.get(target);
		const sameDocument = doc !== undefined && doc === tab.docs?.get(target - delta);
		const picture = url && !sameDocument ? snapshots.get(String(wc.id), target, url) : undefined;
		void (async () => {
			// The page being left is pictured while the cover goes up: a capture reads the tab's own
			// surface, not the views over it. The navigation waits for both, or the picture would be of
			// the next page.
			const kept = Promise.race([this.keepPicture(tab), new Promise((resolve) => setTimeout(resolve, 120))]);
			if (picture && this.shownHere(tab)) {
				await this.showCover(tab, picture);
			}
			await kept;
			if (!wc.isDestroyed() && wc.navigationHistory.getActiveIndex() === target - delta) {
				history.goToOffset(delta);
			}
		})();
	}

	private ensureCover(): WebContentsView {
		if (!this.cover || this.cover.webContents.isDestroyed()) {
			const cover = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false } });
			// Transparent while parked (below), so the parked pixel shows nothing.
			cover.setBackgroundColor('#00000000');
			this.park(cover);
			void cover.webContents.loadURL(coverPage).catch(() => {});
			// A press, a wheel or a key on the picture: the user wants the page, not the picture.
			cover.webContents.on('page-title-updated', () => {
				if (this.covering) {
					this.uncover(this.covering.tab);
				}
			});
			// macOS gives the keyboard to a view put on top; it belongs to the page under it.
			cover.webContents.on('focus', () => {
				const under = this.covering?.tab.view.webContents;
				if (under && !under.isDestroyed()) {
					under.focus();
				}
			});
			this.cover = cover;
		}
		return this.cover;
	}

	/**
	 * Out of sight but not hidden: a hidden view's renderer draws no frames, so a picture set in it
	 * never finishes decoding (measured: `decode()` still pending after 250 ms). Parked as one pixel
	 * at the window's corner, under the workbench's own views.
	 */
	private park(cover: WebContentsView): void {
		if (this.window.isDestroyed()) {
			return;
		}
		cover.setBounds({ x: 0, y: 0, width: 1, height: 1 });
		this.window.contentView.addChildView(cover, 0);
		cover.setVisible(true);
	}

	private async showCover(tab: Tab, picture: Snapshot): Promise<void> {
		const cover = this.ensureCover();
		if (this.covering) {
			this.uncover(this.covering.tab);
		}
		const src = `data:image/jpeg;base64,${Buffer.from(picture.image).toString('base64')}`;
		const shown = async (): Promise<void> => {
			if (cover.webContents.isLoading()) {
				await new Promise<void>((resolve) => cover.webContents.once('did-finish-load', () => resolve()));
			}
			await cover.webContents.executeJavaScript(`show(${JSON.stringify(src)}, '#ffffff')`);
		};
		// Shown once the picture is decoded, so it never flashes white; a slow one is not waited for.
		await Promise.race([shown().catch(() => undefined), new Promise((resolve) => setTimeout(resolve, 250))]);
		if (!this.shownHere(tab) || cover.webContents.isDestroyed()) {
			return;
		}
		cover.setBounds(tab.view.getBounds());
		// Added again to be on top of every page view.
		this.window.contentView.addChildView(cover);
		cover.setVisible(true);
		const hadKeyboard = tab.view.webContents.isFocused();
		this.covering = { tab, shownAt: Date.now(), timer: setTimeout(() => this.uncover(tab), 3000) };
		if (hadKeyboard) {
			tab.view.webContents.focus();
		}
	}

	/** Once the page has drawn a frame of its own (two animation frames after its load), or soon anyway. */
	async uncoverWhenDrawn(tab: Tab): Promise<void> {
		if (this.covering?.tab !== tab) {
			return;
		}
		const wc = tab.view.webContents;
		await Promise.race([
			wc.executeJavaScriptInIsolatedWorld(999, [{ code: 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))' }]).catch(() => undefined),
			new Promise((resolve) => setTimeout(resolve, 400)),
		]);
		this.uncover(tab);
	}

	uncover(tab: Tab): void {
		if (this.covering?.tab !== tab) {
			return;
		}
		clearTimeout(this.covering.timer);
		this.covering = undefined;
		const cover = this.cover;
		if (cover && !cover.webContents.isDestroyed()) {
			void cover.webContents.executeJavaScript('clear()').catch(() => undefined);
			this.park(cover);
		}
	}

	/** For the checks: whether the cover is up, and over which tab. */
	coverState(): { tab: TabId | undefined; visible: boolean } {
		return { tab: this.covering?.tab.id, visible: !!this.covering };
	}

	dispose(): void {
		allTabSets.delete(this);
		if (this.covering) {
			clearTimeout(this.covering.timer);
			this.covering = undefined;
		}
		if (this.cover && !this.cover.webContents.isDestroyed()) {
			this.cover.webContents.close();
		}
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
	ipcMain.handle(Channel.OpenMini, (event, url: unknown) => {
		const tabs = window(event);
		return !!tabs && typeof url === 'string' && url.length <= 8192 && tabs.openInMini(url);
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
