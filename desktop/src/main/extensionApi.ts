// The part of `chrome.*` HoverDeck provides itself, for extensions installed from the Chrome
// Web Store (main/extensions.ts). Electron implements `runtime`, `storage`, `scripting`, `alarms`,
// `i18n`, part of `tabs`; it has no tab or window model of its own (every tab answers
// `windowId: 0, index: 0`, measured, Electron 45), draws no toolbar button, and lacks
// `contextMenus`, `notifications`, `cookies`, `tabs.create` and `windows` altogether.
//
// The preload (src/preload/extension.ts), registered on the browser tabs' session for the
// extension's service worker and its pages, installs those APIs in the extension's world; each
// call arrives here as `hoverdeck-ext:call`. Who calls is taken from the caller — the worker's
// scope, the frame's address — never from the arguments, and what an extension may see follows
// its manifest: a tab's address and title only with `tabs`, a host permission for it, or the
// user's click on its button or menu item for that tab (`activeTab`).
//
// Tab ids are the pages' `webContents.id`, the ids Electron's own `chrome.tabs.sendMessage` and
// `chrome.scripting` already use; window ids are `BrowserWindow.id`.
import { app, BrowserWindow, ipcMain, nativeImage, Notification, webFrameMain, type IpcMainInvokeEvent, type WebFrameMain, type MenuItemConstructorOptions, type ContextMenuParams, type ServiceWorkerMain, type Session, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Channel, type ExtensionButton, type Rect, type TabId } from '../shared/api';
import type { BrowserTabs } from './browserTabs';
import { isOpenable } from './address';
import { confirm, type ExtensionStore } from './extensions';
import { describeAccess, summarize } from './extensionManifest';
import { DnrHost } from './dnrHost';
import { glob, matchesAny } from './matchPattern';
import { WebRequestRelay } from './webRequestHost';

export interface WindowTabs {
	readonly window: BrowserWindow;
	readonly tabs: BrowserTabs;
}

interface Located extends WindowTabs {
	readonly id: TabId;
	readonly contents: WebContents;
}

/** Who is calling: the extension, and the page it calls from when it is not the worker. */
interface Caller {
	readonly extension: string;
	readonly frame?: WebContents;
	/** The calling page's own frame; none for the worker. */
	readonly senderFrame?: WebFrameMain;
	/** The calling script's or page's address: relative paths are relative to it, as in Chrome. */
	readonly base: string;
}

interface ActionState {
	title?: string;
	badge?: string;
	badgeColor?: string;
	badgeTextColor?: string;
	popup?: string;
	icon?: string;
	enabled?: boolean;
}

interface MenuItem {
	id: string;
	title?: string;
	type: 'normal' | 'checkbox' | 'radio' | 'separator';
	contexts: string[];
	parentId?: string;
	documentUrlPatterns?: string[];
	targetUrlPatterns?: string[];
	checked?: boolean;
	enabled: boolean;
	visible: boolean;
}

/** Optional permissions that `chrome.permissions.request` may grant: the APIs HoverDeck implements itself. */
const grantableOptional = new Set(['contextMenus', 'menus', 'notifications', 'cookies', 'tabs', 'activeTab', 'webNavigation']);
const maxMenuItems = 1000;
const menuContexts = new Set(['all', 'page', 'frame', 'selection', 'link', 'editable', 'image', 'video', 'audio', 'launcher', 'browser_action', 'page_action', 'action']);

export class ExtensionHost {
	private readonly workers = new Map<string, Set<ServiceWorkerMain>>();
	private readonly wired = new WeakSet<ServiceWorkerMain>();
	/** Extension pages that called in (popup, options, a tab of the extension), by extension. */
	/**
	 * The extension pages that called in, by frame (not by WebContents: a page that is left for a
	 * web address, or a `chrome-extension://` iframe inside a web page, shares its WebContents with
	 * a site). Checked against the extension's origin before every send.
	 */
	private readonly frames = new Map<string, Set<WebFrameMain>>();
	private readonly actions = new Map<string, { global: ActionState; tabs: Map<number, ActionState> }>();
	private readonly menus = new Map<string, Map<string, MenuItem>>();
	private readonly asking = new Set<string>();
	/** The events each extension added a listener for: a sleeping worker is woken only for those. */
	private readonly listened = new Map<string, Set<string>>();
	private readonly navigationWatched = new WeakSet<WebContents>();
	private readonly deniedAt = new Map<string, number>();
	private readonly notes = new Map<string, Notification>();
	/** Tabs an extension may read for now, because the user clicked its button or menu item there. */
	private readonly granted = new Map<string, Set<number>>();
	/** What each extension's tabs looked like last, to tell `onUpdated` what changed. */
	private readonly snapshots = new Map<number, { url: string; title: string; status: string; favIconUrl?: string }>();
	private readonly contentIds = new Map<string, number>();
	private readonly popupParents = new Map<number, BrowserWindow>();
	private popup: BrowserWindow | undefined;
	private lastFocused: BrowserWindow | undefined;
	private iconCache = new Map<string, string | undefined>();
	private menuWrite: NodeJS.Timeout | undefined;
	/** `chrome.declarativeNetRequest`, which Electron does not enforce. */
	readonly dnr: DnrHost;
	/** `chrome.webRequest`, which Electron stops delivering once the session listens itself. */
	private readonly webRequest: WebRequestRelay;

	constructor(
		private readonly store: ExtensionStore,
		private readonly session: () => Session,
		private readonly windows: () => WindowTabs[],
	) {
		this.dnr = new DnrHost(store, session, {
			permissions: (ext) => this.permissions(ext),
			mayAccess: (ext, url) => this.mayAccess(ext, url),
			tabIdOf: (contentsId) => (contentsId !== undefined && this.locate(contentsId) ? contentsId : -1),
			hasActiveTab: (ext, tabId) => !!this.granted.get(ext)?.has(tabId),
			setBadgeCount: (ext, tabId, text) => void this.setAction(ext, { tabId }, 'badge', text),
		});
		this.webRequest = new WebRequestRelay(session, {
			hasPermission: (ext) => this.permissions(ext).has('webRequest'),
			mayAccess: (ext, url) => this.mayAccess(ext, url),
			matches: (patterns, url) => matchesAny(patterns, url),
			tabOf: (contentsId) => {
				const located = contentsId === undefined ? undefined : this.locate(contentsId);
				return located ? { tabId: located.contents.id, windowId: located.window.id } : { tabId: -1, windowId: -1 };
			},
			frameIdOf: (frame) => this.frameIdOf(frame),
			parentFrameIdOf: (frame) => this.parentFrameIdOf(frame),
			send: (ext, name, args) => this.send(ext, name, args),
			isActive: (ext) => this.store.isActive(ext),
		});
	}

	/** Starts enforcing the extensions' network rules; once the installed extensions are loaded. */
	startRules(): void {
		this.dnr.start();
	}

	private get menuFile(): string {
		return join(app.getPath('userData'), 'extensions', 'menus.json');
	}

	async start(): Promise<void> {
		const ses = this.session();
		const preload = join(__dirname, '../preload/extension.cjs');
		ses.registerPreloadScript({ id: 'hoverdeck-extension-worker', type: 'service-worker', filePath: preload });
		ses.registerPreloadScript({ id: 'hoverdeck-extension-frame', type: 'frame', filePath: preload, matches: ['chrome-extension://*/*'] });
		ses.serviceWorkers.on('running-status-changed', ({ versionId }) => {
			const worker = ses.serviceWorkers.getWorkerFromVersionID(versionId);
			if (worker) {
				this.wire(worker);
			}
		});
		ipcMain.handle('hoverdeck-ext:call', (event, method: unknown, args: unknown) => this.fromFrame(event, method, args));
		ses.cookies.on('changed', (_event, cookie, cause, removed) => {
			for (const id of this.store.activeIds()) {
				if (this.permissions(id).has('cookies') && this.mayAccess(id, cookieUrl(cookie.domain ?? '', cookie.path ?? '/', cookie.secure))) {
					this.send(id, 'cookies.onChanged', [{ removed, cookie: chromeCookie(cookie), cause }]);
				}
			}
		});
		app.on('browser-window-focus', (_event, window) => {
			if (this.windows().some((entry) => entry.window === window)) {
				this.lastFocused = window;
				this.broadcast('windows.onFocusChanged', [window.id]);
			}
		});
		this.store.onChanged(() => {
			// Both maps: an extension that only made menu items never had an action state.
			let menusChanged = false;
			for (const id of new Set([...this.actions.keys(), ...this.menus.keys()])) {
				if (!this.store.has(id)) {
					this.actions.delete(id);
					menusChanged = this.menus.delete(id) || menusChanged;
				}
			}
			if (menusChanged) this.saveMenus();
			// A removed or disabled extension's listeners go; an updated one's worker registers anew.
			this.webRequest.refresh();
			this.iconCache.clear();
			this.toolbarChanged();
		});
		try {
			const saved = JSON.parse(await readFile(this.menuFile, 'utf8')) as Record<string, MenuItem[]>;
			for (const [id, items] of Object.entries(saved)) {
				if (/^[a-p]{32}$/.test(id) && Array.isArray(items)) {
					this.menus.set(id, new Map(items.filter((item) => item && typeof item.id === 'string').slice(0, maxMenuItems).map((item) => [item.id, item])));
				}
			}
		} catch {
			// none yet
		}
	}

	/** A window's tabs, followed so extensions hear of tabs opening, changing and closing. */
	attach(tabs: BrowserTabs): void {
		const window = tabs.browserWindow;
		this.lastFocused ??= window;
		const key = (id: TabId) => `${window.id}:${id}`;
		tabs.listen({
			opened: (id) => {
				const contents = tabs.contentsOf(id);
				if (contents) {
					this.watchNavigation(contents);
					this.contentIds.set(key(id), contents.id);
					this.tabEvent('tabs.onCreated', contents.id, (ext) => [this.tabInfo(ext, { window, tabs, id, contents })]);
				}
			},
			closed: (id) => {
				const contentsId = this.contentIds.get(key(id));
				this.contentIds.delete(key(id));
				if (contentsId !== undefined) {
					this.snapshots.delete(contentsId);
					for (const set of this.granted.values()) set.delete(contentsId);
					for (const state of this.actions.values()) state.tabs.delete(contentsId);
					this.broadcast('tabs.onRemoved', [contentsId, { windowId: window.id, isWindowClosing: window.isDestroyed() }]);
				}
			},
			// A tab moved with its project to another window: the same tab, now keyed under the
			// window that has it, so its close there is heard (and its state cleared), as Chrome's
			// onDetached / onAttached say.
			detached: (id) => {
				const contentsId = this.contentIds.get(key(id));
				this.contentIds.delete(key(id));
				if (contentsId !== undefined) {
					this.broadcast('tabs.onDetached', [contentsId, { oldWindowId: window.id, oldPosition: Math.max(0, tabs.ids().indexOf(id)) }]);
				}
			},
			attached: (id) => {
				const contents = tabs.contentsOf(id);
				if (!contents) return;
				this.watchNavigation(contents);
				this.contentIds.set(key(id), contents.id);
				this.broadcast('tabs.onAttached', [contents.id, { newWindowId: window.id, newPosition: Math.max(0, tabs.ids().indexOf(id)) }]);
			},
			changed: (id) => {
				const contents = tabs.contentsOf(id);
				if (!contents) return;
				const now = { url: contents.getURL(), title: contents.getTitle(), status: contents.isLoading() ? 'loading' : 'complete', favIconUrl: tabs.faviconOf(id) };
				const before = this.snapshots.get(contents.id);
				this.snapshots.set(contents.id, now);
				if (before && before.url !== now.url) {
					// A grant from a click lasts until the tab goes elsewhere, as in Chrome.
					for (const set of this.granted.values()) set.delete(contents.id);
					for (const state of this.actions.values()) state.tabs.delete(contents.id);
					this.toolbarChanged();
				}
				const change: Record<string, unknown> = {};
				for (const field of ['status', 'url', 'title', 'favIconUrl'] as const) {
					if (!before || before[field] !== now[field]) change[field] = now[field];
				}
				if (Object.keys(change).length) {
					const located = { window, tabs, id, contents };
					this.tabEvent('tabs.onUpdated', contents.id, (ext) => {
						const visible = this.mayRead(ext, contents.id, now.url);
						const info = { ...change };
						if (!visible) {
							delete info.url;
							delete info.title;
							delete info.favIconUrl;
						}
						return Object.keys(info).length ? [contents.id, info, this.tabInfo(ext, located)] : undefined;
					});
				}
			},
			activated: (id) => {
				const contents = id ? tabs.contentsOf(id) : undefined;
				if (contents) {
					this.broadcast('tabs.onActivated', [{ tabId: contents.id, windowId: window.id }]);
				}
			},
		});
	}

	// ---- who is calling -------------------------------------------------------------------

	private wire(worker: ServiceWorkerMain): void {
		if (this.wired.has(worker) || worker.isDestroyed()) {
			return;
		}
		const match = /^chrome-extension:\/\/([a-p]{32})\/$/.exec(worker.scope);
		if (!match || !this.store.isActive(match[1]!)) {
			return;
		}
		const extension = match[1]!;
		this.wired.add(worker);
		let set = this.workers.get(extension);
		if (!set) {
			set = new Set();
			this.workers.set(extension, set);
		}
		set.add(worker);
		const base = worker.scriptURL.startsWith(`chrome-extension://${extension}/`) ? worker.scriptURL : `chrome-extension://${extension}/`;
		worker.ipc.handle('hoverdeck-ext:call', (_event, method: unknown, args: unknown) => this.dispatch({ extension, base }, method, args));
	}

	private fromFrame(event: IpcMainInvokeEvent, method: unknown, args: unknown): Promise<unknown> {
		const url = event.senderFrame?.url ?? '';
		const match = /^chrome-extension:\/\/([a-p]{32})\//.exec(url);
		if (event.sender.session !== this.session() || !match || !this.store.isActive(match[1]!)) {
			return Promise.resolve({ error: 'Not allowed.' });
		}
		const extension = match[1]!;
		let set = this.frames.get(extension);
		if (!set) {
			set = new Set();
			this.frames.set(extension, set);
		}
		const frame = event.senderFrame;
		if (frame && !set.has(frame)) {
			// Pruned on every send too (`liveFrames`); a bound keeps a page that calls in from many
			// short-lived frames from growing the set.
			if (set.size >= 64) this.liveFrames(extension);
			if (set.size < 64) set.add(frame);
		}
		return this.dispatch({ extension, frame: event.sender, senderFrame: frame ?? undefined, base: url }, method, args);
	}

	private async dispatch(caller: Caller, method: unknown, args: unknown): Promise<unknown> {
		if (typeof method !== 'string' || !Array.isArray(args)) {
			return { error: 'Malformed call.' };
		}
		try {
			return { value: await this.run(caller, method, args) };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	// ---- the calls ----------------------------------------------------------------------

	private async run(caller: Caller, method: string, args: unknown[]): Promise<unknown> {
		const ext = caller.extension;
		const a0 = args[0];
		const a1 = args[1];
		if (method.startsWith('declarativeNetRequest.')) {
			return this.dnr.call(ext, method.slice('declarativeNetRequest.'.length), args);
		}
		// Chrome gives these namespaces only to an extension holding their permission; the preload
		// installs them for every extension, so the gate is here.
		if (method.startsWith('contextMenus.') && !this.mayUseMenus(ext)) throw new Error('The "contextMenus" permission is required.');
		if (method.startsWith('notifications.') && !this.permissions(ext).has('notifications')) throw new Error('The "notifications" permission is required.');
		if (method.startsWith('webRequest.')) {
			if (!this.permissions(ext).has('webRequest')) throw new Error('The "webRequest" permission is required.');
			if (method === 'webRequest.listen') return void this.webRequest.listen(ext, caller.senderFrame, args);
			if (method === 'webRequest.unlisten') return void this.webRequest.unlisten(ext, args);
			if (method === 'webRequest.handlerBehaviorChanged') return undefined;
			throw new Error(`chrome.${method} is not available in HoverDeck.`);
		}
		switch (method) {
			case 'events.listen': {
				let set = this.listened.get(ext);
				if (!set) {
					set = new Set();
					this.listened.set(ext, set);
				}
				if (typeof a0 === 'string' && set.size < 200) set.add(a0);
				return undefined;
			}

			case 'webNavigation.getFrame': {
				const details = (a0 ?? {}) as { tabId?: unknown; frameId?: unknown };
				if (!this.permissions(ext).has('webNavigation')) throw new Error('The "webNavigation" permission is required.');
				const located = this.requireTab(details.tabId);
				const frame = this.frames_(located.contents).find((f) => this.frameIdOf(f) === details.frameId);
				return frame ? { url: frame.url, parentFrameId: this.parentFrameIdOf(frame), errorOccurred: false, frameType: frame.parent ? 'sub_frame' : 'outermost_frame', documentLifecycle: 'active' } : null;
			}
			case 'webNavigation.getAllFrames': {
				const details = (a0 ?? {}) as { tabId?: unknown };
				if (!this.permissions(ext).has('webNavigation')) throw new Error('The "webNavigation" permission is required.');
				const located = this.requireTab(details.tabId);
				return this.frames_(located.contents).map((f) => ({ frameId: this.frameIdOf(f), parentFrameId: this.parentFrameIdOf(f), url: f.url, processId: f.processId, errorOccurred: false, frameType: f.parent ? 'sub_frame' : 'outermost_frame', documentLifecycle: 'active' }));
			}
			// Electron answers only for the APIs it knows, so an extension asking whether it may use
			// `contextMenus` heard "no" and never made its menu.
			case 'permissions.contains': {
				const want = (a0 ?? {}) as { permissions?: unknown; origins?: unknown };
				const have = this.permissions(ext);
				return strings(want.permissions).every((p) => have.has(p)) && strings(want.origins).every((origin) => this.hasOrigin(ext, origin));
			}
			case 'permissions.getAll':
				return { permissions: [...this.permissions(ext)], origins: [...this.hosts(ext)] };
			case 'permissions.request':
				return this.requestOptional(ext, (a0 ?? {}) as { permissions?: unknown; origins?: unknown });
			case 'permissions.remove': {
				const want = strings(((a0 ?? {}) as { permissions?: unknown }).permissions);
				const granted = this.store.optionalGranted(ext);
				const removed = want.filter((p) => granted.includes(p));
				// Chrome refuses to remove what the manifest requires.
				if (want.some((p) => !granted.includes(p) && this.permissions(ext).has(p))) throw new Error('You cannot remove required permissions.');
				if (!removed.length) return false;
				await this.store.setOptionalGranted(ext, granted.filter((p) => !removed.includes(p)));
				if (removed.some((p) => p === 'contextMenus' || p === 'menus')) {
					this.menus.delete(ext);
					this.saveMenus();
				}
				this.send(ext, 'permissions.onRemoved', [{ permissions: removed, origins: [] }]);
				return true;
			}
			case 'runtime.openOptionsPage': {
				const options = summarize(this.store.manifestOf(ext) ?? {}).options;
				if (!options) throw new Error('This extension has no options page.');
				const url = `chrome-extension://${ext}/${options}`;
				const open = this.allTabs().find((tab) => tab.contents.getURL().startsWith(url));
				if (open) open.tabs.reveal(open.id);
				else this.openTab(this.currentWindow(caller), url, false);
				return undefined;
			}

			case 'tabs.get':
				return this.tabInfo(ext, this.requireTab(a0));
			case 'tabs.getCurrent': {
				const located = caller.frame ? this.locate(caller.frame.id) : undefined;
				return located ? this.tabInfo(ext, located) : undefined;
			}
			case 'tabs.query':
				return this.query(caller, (a0 ?? {}) as Record<string, unknown>);
			case 'tabs.create': {
				const props = (a0 ?? {}) as { url?: unknown; active?: unknown; windowId?: unknown };
				const window = typeof props.windowId === 'number' && props.windowId >= 0 ? this.windowById(props.windowId) : this.currentWindow(caller);
				const url = typeof props.url === 'string' && props.url ? this.resolveUrl(caller, props.url) : 'about:blank';
				const located = this.openTab(window, url, props.active === false);
				return located ? this.tabInfo(ext, located) : undefined;
			}
			case 'tabs.update': {
				const [tabId, props] = typeof a0 === 'number' ? [a0, a1] : [undefined, a0];
				const located = tabId === undefined ? this.activeTab(this.currentWindow(caller)) : this.requireTab(tabId);
				if (!located) throw new Error('No tab.');
				const p = (props ?? {}) as { url?: unknown; active?: unknown; highlighted?: unknown; muted?: unknown };
				if (typeof p.url === 'string') {
					const url = this.resolveUrl(caller, p.url);
					if (!isOpenable(url) && !this.store.isExtensionPage(url)) throw new Error('That address cannot be opened in a tab.');
					void located.contents.loadURL(url).catch(() => {});
				}
				if (p.active === true || p.highlighted === true) located.tabs.reveal(located.id);
				if (typeof p.muted === 'boolean') located.contents.setAudioMuted(p.muted);
				return this.tabInfo(ext, located);
			}
			case 'tabs.remove': {
				const ids = Array.isArray(a0) ? a0 : [a0];
				for (const id of ids) {
					const located = this.requireTab(id);
					located.tabs.requestClose(located.id);
				}
				return undefined;
			}
			case 'tabs.duplicate': {
				const located = this.requireTab(a0);
				const copy = this.openTab(located.window, located.contents.getURL(), false);
				return copy ? this.tabInfo(ext, copy) : undefined;
			}
			case 'tabs.highlight': {
				const info = (a0 ?? {}) as { tabs?: unknown; windowId?: unknown };
				const window = typeof info.windowId === 'number' ? this.windowById(info.windowId) : this.currentWindow(caller);
				const first = Array.isArray(info.tabs) ? info.tabs[0] : info.tabs;
				const entry = this.windows().find((w) => w.window === window);
				const id = entry && typeof first === 'number' ? entry.tabs.ids()[first] : undefined;
				if (entry && id) entry.tabs.reveal(id);
				return entry ? this.windowInfo(ext, entry, true) : undefined;
			}
			case 'tabs.discard':
				return a0 === undefined ? undefined : this.tabInfo(ext, this.requireTab(a0));
			case 'tabs.move': {
				const ids = Array.isArray(a0) ? a0 : [a0];
				const moved = ids.map((id) => this.tabInfo(ext, this.requireTab(id)));
				return Array.isArray(a0) ? moved : moved[0];
			}
			case 'tabs.captureVisibleTab': {
				const windowId = typeof a0 === 'number' ? a0 : undefined;
				const options = ((typeof a0 === 'object' && a0 !== null ? a0 : a1) ?? {}) as { format?: unknown; quality?: unknown };
				const located = this.activeTab(windowId !== undefined && windowId >= 0 ? this.windowById(windowId) : this.currentWindow(caller));
				if (!located) throw new Error('No tab is in front.');
				const url = located.contents.getURL();
				if (!this.hosts(ext).includes('<all_urls>') && !this.granted.get(ext)?.has(located.contents.id) && !this.mayAccess(ext, url)) {
					throw new Error('Either the \'<all_urls>\' or \'activeTab\' permission is required.');
				}
				const image = await located.contents.capturePage();
				if (options.format === 'jpeg') {
					const quality = typeof options.quality === 'number' ? Math.max(0, Math.min(100, options.quality)) : 92;
					return `data:image/jpeg;base64,${image.toJPEG(quality).toString('base64')}`;
				}
				return image.toDataURL();
			}

			case 'windows.get':
				return this.windowInfo(ext, this.requireWindow(a0), wantsTabs(a1));
			case 'windows.getCurrent':
				return this.windowInfo(ext, this.entryOf(this.currentWindow(caller)), wantsTabs(a0));
			case 'windows.getLastFocused':
				return this.windowInfo(ext, this.entryOf(this.focusedWindow()), wantsTabs(a0));
			case 'windows.getAll':
				return this.windows().map((entry) => this.windowInfo(ext, entry, wantsTabs(a0)));
			case 'windows.create': {
				// A new window of HoverDeck is a project's window; an extension's "window" opens
				// as tabs in the window in front, and that window is answered.
				const props = (a0 ?? {}) as { url?: unknown; focused?: unknown };
				const entry = this.entryOf(this.focusedWindow());
				const urls = Array.isArray(props.url) ? props.url : props.url === undefined ? [] : [props.url];
				for (const url of urls.filter((u): u is string => typeof u === 'string').slice(0, 20)) {
					this.openTab(entry.window, this.resolveUrl(caller, url), props.focused === false);
				}
				return this.windowInfo(ext, entry, true);
			}
			case 'windows.update': {
				const entry = this.requireWindow(a0);
				const props = (a1 ?? {}) as { focused?: unknown; state?: unknown };
				if (props.focused === true) entry.window.focus();
				if (props.state === 'minimized') entry.window.minimize();
				if (props.state === 'maximized') entry.window.maximize();
				if (props.state === 'normal' && entry.window.isMaximized()) entry.window.unmaximize();
				return this.windowInfo(ext, entry, false);
			}
			case 'windows.remove':
				throw new Error('HoverDeck does not let an extension close a window.');

			case 'action.setBadgeText':
				return this.setAction(ext, a0, 'badge', typeof (a0 as { text?: unknown })?.text === 'string' ? String((a0 as { text: string }).text).slice(0, 8) : '');
			case 'action.setBadgeBackgroundColor':
				return this.setAction(ext, a0, 'badgeColor', color((a0 as { color?: unknown })?.color));
			case 'action.setBadgeTextColor':
				return this.setAction(ext, a0, 'badgeTextColor', color((a0 as { color?: unknown })?.color));
			case 'action.setTitle':
				return this.setAction(ext, a0, 'title', typeof (a0 as { title?: unknown })?.title === 'string' ? String((a0 as { title: string }).title).slice(0, 200) : undefined);
			case 'action.setPopup': {
				const popup = (a0 as { popup?: unknown })?.popup;
				return this.setAction(ext, a0, 'popup', typeof popup === 'string' ? (popup ? this.extensionPath(caller, popup) : '') : undefined);
			}
			case 'action.setIcon':
				return this.setAction(ext, a0, 'icon', this.iconFrom(caller, a0 as Record<string, unknown>));
			case 'action.enable':
				return this.setAction(ext, typeof a0 === 'number' ? { tabId: a0 } : {}, 'enabled', true);
			case 'action.disable':
				return this.setAction(ext, typeof a0 === 'number' ? { tabId: a0 } : {}, 'enabled', false);
			case 'action.getBadgeText':
				return this.actionOf(ext, tabIdOf(a0)).badge ?? '';
			case 'action.getBadgeBackgroundColor':
				return rgba(this.actionOf(ext, tabIdOf(a0)).badgeColor ?? '#666666');
			case 'action.getBadgeTextColor':
				return rgba(this.actionOf(ext, tabIdOf(a0)).badgeTextColor ?? '#ffffff');
			case 'action.getTitle':
				return this.actionOf(ext, tabIdOf(a0)).title ?? '';
			case 'action.getPopup': {
				const popup = this.actionOf(ext, tabIdOf(a0)).popup;
				return popup ? `chrome-extension://${ext}/${popup}` : '';
			}
			case 'action.isEnabled':
				return this.actionOf(ext, typeof a0 === 'number' ? a0 : undefined).enabled !== false;
			case 'action.getUserSettings':
				return { isOnToolbar: true };
			case 'action.openPopup': {
				const entry = this.entryOf(this.focusedWindow());
				const located = this.activeTab(entry.window);
				this.openPopup(ext, entry, located, undefined);
				return undefined;
			}

			case 'contextMenus.create':
				return this.menuCreate(ext, (a0 ?? {}) as Record<string, unknown>);
			case 'contextMenus.update':
				return this.menuUpdate(ext, a0, (a1 ?? {}) as Record<string, unknown>);
			case 'contextMenus.remove': {
				const items = this.menus.get(ext);
				const id = String(a0);
				if (!items?.has(id)) throw new Error(`Cannot find menu item with id ${id}`);
				const drop = (target: string): void => {
					items.delete(target);
					for (const item of [...items.values()]) if (item.parentId === target) drop(item.id);
				};
				drop(id);
				this.saveMenus();
				return undefined;
			}
			case 'contextMenus.removeAll':
				this.menus.delete(ext);
				this.saveMenus();
				return undefined;

			case 'notifications.create':
			case 'notifications.update':
				return this.notify(caller, String(a0), (a1 ?? {}) as Record<string, unknown>, method === 'notifications.update');
			case 'notifications.clear': {
				const key = `${ext}:${String(a0)}`;
				const note = this.notes.get(key);
				this.notes.delete(key);
				note?.close();
				return !!note;
			}
			case 'notifications.getAll':
				return Object.fromEntries([...this.notes.keys()].filter((key) => key.startsWith(`${ext}:`)).map((key) => [key.slice(ext.length + 1), true]));
			case 'notifications.getPermissionLevel':
				return 'granted';

			case 'cookies.get':
			case 'cookies.getAll':
			case 'cookies.set':
			case 'cookies.remove':
			case 'cookies.getAllCookieStores':
				return this.cookies(ext, method, (a0 ?? {}) as Record<string, unknown>);
		}
		throw new Error(`${method} is not available in HoverDeck.`);
	}

	// ---- tabs and windows -------------------------------------------------------------------

	private allTabs(): Located[] {
		return this.windows().flatMap(({ window, tabs }) => tabs.ids().flatMap((id) => {
			const contents = tabs.contentsOf(id);
			return contents ? [{ window, tabs, id, contents }] : [];
		}));
	}

	// ---- webNavigation ------------------------------------------------------------------
	// Chrome's events from the tab's own: frame 0 is the main frame, a frame inside it is named
	// by its frame tree node id, which stays the frame's across its navigations as Chrome's does.

	private frameIdOf(frame: WebFrameMain): number {
		return frame.parent ? frame.frameTreeNodeId : 0;
	}

	private parentFrameIdOf(frame: WebFrameMain): number {
		return !frame.parent ? -1 : frame.parent.parent ? frame.parent.frameTreeNodeId : 0;
	}

	private frames_(contents: WebContents): WebFrameMain[] {
		try {
			return contents.mainFrame.framesInSubtree.filter((f) => !f.isDestroyed() && !f.detached);
		} catch {
			return [];
		}
	}

	private watchNavigation(contents: WebContents): void {
		if (this.navigationWatched.has(contents)) return;
		this.navigationWatched.add(contents);
		const base = (frame: WebFrameMain | null | undefined, url: string): Record<string, unknown> | undefined => {
			if (!frame || frame.isDestroyed()) return undefined;
			return { tabId: contents.id, frameId: this.frameIdOf(frame), parentFrameId: this.parentFrameIdOf(frame), url, processId: frame.processId, timeStamp: Date.now(), frameType: frame.parent ? 'sub_frame' : 'outermost_frame', documentLifecycle: 'active' };
		};
		const byIds = (processId: number, routingId: number): WebFrameMain | undefined => {
			try {
				return webFrameMain.fromId(processId, routingId);
			} catch {
				return undefined;
			}
		};
		const lastUrl = new Map<number, string>();
		contents.on('did-start-navigation', (details) => {
			if (details.isSameDocument) return;
			const info = base(details.frame, details.url);
			if (info) this.navEvent('webNavigation.onBeforeNavigate', info);
		});
		contents.on('did-frame-navigate', (_event, url, _code, _text, _main, processId, routingId) => {
			const frame = byIds(processId, routingId);
			const info = base(frame, url);
			if (!info) return;
			lastUrl.set(info.frameId as number, url);
			this.navEvent('webNavigation.onCommitted', { ...info, transitionType: 'link', transitionQualifiers: [] });
		});
		contents.on('dom-ready', () => {
			const info = base(contents.mainFrame, contents.getURL());
			if (info) this.navEvent('webNavigation.onDOMContentLoaded', info);
		});
		contents.on('did-frame-finish-load', (_event, _main, processId, routingId) => {
			const frame = byIds(processId, routingId);
			const info = base(frame, frame?.url ?? '');
			if (info) this.navEvent('webNavigation.onCompleted', info);
		});
		contents.on('did-fail-load', (_event, code, description, url, _main, processId, routingId) => {
			const info = base(byIds(processId, routingId), url);
			if (info) this.navEvent('webNavigation.onErrorOccurred', { ...info, error: code === -3 ? 'net::ERR_ABORTED' : `net::${description || 'ERR_FAILED'}` });
		});
		contents.on('did-navigate-in-page', (_event, url, _main, processId, routingId) => {
			const info = base(byIds(processId, routingId), url);
			if (!info) return;
			const before = lastUrl.get(info.frameId as number);
			lastUrl.set(info.frameId as number, url);
			const sameButHash = before !== undefined && before.split('#')[0] === url.split('#')[0];
			this.navEvent(sameButHash ? 'webNavigation.onReferenceFragmentUpdated' : 'webNavigation.onHistoryStateUpdated', { ...info, transitionType: 'link', transitionQualifiers: [] });
		});
	}

	/** To each extension with the permission that listens to it, its worker woken if it sleeps. */
	private navEvent(name: string, details: Record<string, unknown>): void {
		for (const ext of this.store.activeIds()) {
			if (!this.listened.get(ext)?.has(name) || !this.permissions(ext).has('webNavigation')) continue;
			this.send(ext, name, [details], true);
		}
	}

	private locate(contentsId: number): Located | undefined {
		for (const { window, tabs } of this.windows()) {
			const id = tabs.idOfContents(contentsId);
			const contents = id ? tabs.contentsOf(id) : undefined;
			if (id && contents) return { window, tabs, id, contents };
		}
		return undefined;
	}

	private requireTab(tabId: unknown): Located {
		const located = typeof tabId === 'number' ? this.locate(tabId) : undefined;
		if (!located) throw new Error(`No tab with id: ${String(tabId)}.`);
		return located;
	}

	private windowById(id: number): BrowserWindow {
		const entry = this.windows().find((w) => w.window.id === id);
		if (!entry) throw new Error(`No window with id: ${id}.`);
		return entry.window;
	}

	private requireWindow(id: unknown): WindowTabs {
		if (id === -2 || id === undefined) return this.entryOf(this.focusedWindow());
		return this.entryOf(this.windowById(Number(id)));
	}

	private entryOf(window: BrowserWindow): WindowTabs {
		const entry = this.windows().find((w) => w.window === window) ?? this.windows()[0];
		if (!entry) throw new Error('No window is open.');
		return entry;
	}

	private focusedWindow(): BrowserWindow {
		const windows = this.windows();
		const focused = windows.find((w) => w.window.isFocused())?.window;
		if (focused) return focused;
		if (this.lastFocused && !this.lastFocused.isDestroyed() && windows.some((w) => w.window === this.lastFocused)) return this.lastFocused;
		const first = windows[0]?.window;
		if (!first) throw new Error('No window is open.');
		return first;
	}

	/** "The current window": a popup's parent, the window of an extension's tab, else the one in front. */
	private currentWindow(caller: Caller): BrowserWindow {
		if (caller.frame) {
			const parent = this.popupParents.get(caller.frame.id);
			if (parent && !parent.isDestroyed()) return parent;
			const located = this.locate(caller.frame.id);
			if (located) return located.window;
		}
		return this.focusedWindow();
	}

	private activeTab(window: BrowserWindow): Located | undefined {
		const entry = this.windows().find((w) => w.window === window);
		const id = entry?.tabs.active ?? entry?.tabs.ids().at(-1);
		const contents = id ? entry?.tabs.contentsOf(id) : undefined;
		return entry && id && contents ? { ...entry, id, contents } : undefined;
	}

	private openTab(window: BrowserWindow, url: string, background: boolean): Located | undefined {
		const entry = this.entryOf(window);
		const id = entry.tabs.openForExtension(url, background);
		const contents = id ? entry.tabs.contentsOf(id) : undefined;
		if (!id || !contents) throw new Error('That address cannot be opened in a tab.');
		return { ...entry, id, contents };
	}

	private resolveUrl(caller: Caller, url: string): string {
		if (/^[a-z][a-z0-9+.-]*:/i.test(url)) return url;
		return new URL(url, caller.base).href;
	}

	/** A path the caller gave, relative to its own address, as a path inside the extension; or undefined. */
	private extensionPath(caller: Caller, path: string): string | undefined {
		const root = `chrome-extension://${caller.extension}/`;
		let url: URL;
		try {
			url = new URL(path, caller.base);
		} catch {
			return undefined;
		}
		return url.href.startsWith(root) ? decodeURIComponent(url.pathname.replace(/^\/+/, '')) : undefined;
	}

	private query(caller: Caller, q: Record<string, unknown>): unknown[] {
		const ext = caller.extension;
		const current = (): BrowserWindow => this.currentWindow(caller);
		const windowId = q.windowId === -2 ? current().id : typeof q.windowId === 'number' ? q.windowId : undefined;
		const urls = typeof q.url === 'string' ? [q.url] : Array.isArray(q.url) ? q.url.filter((u): u is string => typeof u === 'string') : undefined;
		return this.allTabs().filter((tab) => {
			const info = this.tabInfo(ext, tab) as Record<string, unknown>;
			if (q.active !== undefined && info.active !== q.active) return false;
			if (q.highlighted !== undefined && info.highlighted !== q.highlighted) return false;
			if (q.currentWindow === true && tab.window !== current()) return false;
			if (q.currentWindow === false && tab.window === current()) return false;
			if (q.lastFocusedWindow === true && tab.window !== this.focusedWindow()) return false;
			if (windowId !== undefined && tab.window.id !== windowId) return false;
			if (typeof q.status === 'string' && info.status !== q.status) return false;
			if (typeof q.index === 'number' && info.index !== q.index) return false;
			if (typeof q.audible === 'boolean' && info.audible !== q.audible) return false;
			if (typeof q.muted === 'boolean' && (info.mutedInfo as { muted: boolean }).muted !== q.muted) return false;
			if (q.pinned === true || q.discarded === true) return false;
			// Filtering by address or title is only for what the extension may read.
			if (urls && (typeof info.url !== 'string' || !matchesAny(urls, info.url))) return false;
			if (typeof q.title === 'string' && (typeof info.title !== 'string' || !globTitle(q.title, info.title))) return false;
			return true;
		}).map((tab) => this.tabInfo(ext, tab));
	}

	private tabInfo(ext: string, tab: Located): unknown {
		const { contents, tabs, window, id } = tab;
		const url = contents.getURL();
		const visible = this.mayRead(ext, contents.id, url);
		const active = tabs.active === id;
		const size = tabs.sizeOf(id);
		return {
			id: contents.id,
			index: tabs.ids().indexOf(id),
			windowId: window.id,
			active,
			highlighted: active,
			selected: active,
			pinned: false,
			audible: contents.isCurrentlyAudible(),
			discarded: false,
			autoDiscardable: true,
			frozen: false,
			incognito: false,
			groupId: -1,
			mutedInfo: { muted: contents.isAudioMuted() },
			status: contents.isLoading() ? 'loading' : 'complete',
			width: size?.width,
			height: size?.height,
			...(visible ? { url, pendingUrl: undefined, title: contents.getTitle(), favIconUrl: tabs.faviconOf(id) } : {}),
		};
	}

	private windowInfo(ext: string, entry: WindowTabs, populate: boolean): unknown {
		const { window } = entry;
		const bounds = window.getBounds();
		return {
			id: window.id,
			focused: window.isFocused(),
			top: bounds.y,
			left: bounds.x,
			width: bounds.width,
			height: bounds.height,
			incognito: false,
			type: 'normal',
			state: window.isFullScreen() ? 'fullscreen' : window.isMinimized() ? 'minimized' : window.isMaximized() ? 'maximized' : 'normal',
			alwaysOnTop: false,
			...(populate ? { tabs: entry.tabs.ids().flatMap((id) => {
				const contents = entry.tabs.contentsOf(id);
				return contents ? [this.tabInfo(ext, { ...entry, id, contents })] : [];
			}) } : {}),
		};
	}

	// ---- what an extension may see ------------------------------------------------------------

	/** What the manifest requires, and the optional permissions the user granted. */
	private permissions(ext: string): Set<string> {
		return new Set([...summarize(this.store.manifestOf(ext) ?? {}).permissions, ...this.store.optionalGranted(ext)]);
	}

	private hasOrigin(ext: string, origin: string): boolean {
		return this.hosts(ext).some((host) => host === origin || host === '<all_urls>' || host === '*://*/*' || matchesAny([host], origin.replace(/\*/g, 'x')));
	}

	/**
	 * `chrome.permissions.request`: only the optional API permissions HoverDeck itself provides
	 * can be granted, after a native question. An origin cannot be: Chromium's own host checks
	 * (content scripts, the worker's fetch) would not know of it, so an origin not already held
	 * is refused rather than granted in name only.
	 */
	private async requestOptional(ext: string, want: { permissions?: unknown; origins?: unknown }): Promise<boolean> {
		const permissions = strings(want.permissions);
		if (!strings(want.origins).every((origin) => this.hasOrigin(ext, origin))) return false;
		const have = this.permissions(ext);
		const missing = permissions.filter((p) => !have.has(p));
		if (!missing.length) return true;
		const offered = new Set(summarize(this.store.manifestOf(ext) ?? {}).optionalPermissions);
		if (missing.some((p) => !offered.has(p))) throw new Error('Only permissions listed in optional_permissions can be requested.');
		if (missing.some((p) => !grantableOptional.has(p))) return false;
		// Chrome asks only on a user gesture; without one to test for, one question at a time and
		// a quiet spell after a refusal keep an extension from asking in a loop.
		if (this.asking.has(ext) || Date.now() - (this.deniedAt.get(ext) ?? 0) < 30_000) return false;
		const name = this.store.nameOfInstalled(ext);
		const lines = describeAccess({ ...summarize({}), permissions: missing });
		this.asking.add(ext);
		let response: number;
		try {
			response = await confirm(BrowserWindow.getFocusedWindow() ?? undefined, {
				message: `Let “${name}” do more?`,
				detail: lines.length ? `It asks to:\n• ${lines.join('\n• ')}` : `It asks for: ${missing.join(', ')}`,
				buttons: ['Allow', 'Deny'],
			});
		} finally {
			this.asking.delete(ext);
		}
		if (response !== 0) {
			this.deniedAt.set(ext, Date.now());
			return false;
		}
		await this.store.setOptionalGranted(ext, [...this.store.optionalGranted(ext), ...missing]);
		this.send(ext, 'permissions.onAdded', [{ permissions: missing, origins: [] }]);
		return true;
	}

	private hosts(ext: string): readonly string[] {
		return summarize(this.store.manifestOf(ext) ?? {}).hosts;
	}

	private mayUseMenus(ext: string): boolean {
		const permissions = this.permissions(ext);
		return permissions.has('contextMenus') || permissions.has('menus');
	}

	private mayAccess(ext: string, url: string): boolean {
		return url.startsWith(`chrome-extension://${ext}/`) || matchesAny(this.hosts(ext), url);
	}

	private mayRead(ext: string, contentsId: number, url: string): boolean {
		return this.permissions(ext).has('tabs') || this.mayAccess(ext, url) || !!this.granted.get(ext)?.has(contentsId);
	}

	private grant(ext: string, contentsId: number): void {
		if (!this.permissions(ext).has('activeTab')) return;
		let set = this.granted.get(ext);
		if (!set) {
			set = new Set();
			this.granted.set(ext, set);
		}
		set.add(contentsId);
	}

	// ---- events -------------------------------------------------------------------------

	/** To every running context of one extension; `wake` starts its worker for an event the user caused. */
	private send(ext: string, name: string, args: unknown[], wake = false): void {
		const workers = [...(this.workers.get(ext) ?? [])].filter((worker) => !worker.isDestroyed());
		this.workers.set(ext, new Set(workers));
		for (const worker of workers) worker.send('hoverdeck-ext:event', name, args);
		for (const frame of this.liveFrames(ext)) frame.send('hoverdeck-ext:event', name, args);
		if (!workers.length && wake && this.store.isActive(ext)) {
			void this.session().serviceWorkers.startWorkerForScope(`chrome-extension://${ext}/`).then((worker) => {
				this.wire(worker);
				worker.send('hoverdeck-ext:event', name, args);
			}).catch(() => {
				// No worker (a MV2 page or none at all): nothing to tell.
			});
		}
	}

	/** The extension's frames still showing one of its pages; the others are forgotten. */
	private liveFrames(ext: string): WebFrameMain[] {
		const set = this.frames.get(ext);
		if (!set) return [];
		const origin = `chrome-extension://${ext}/`;
		for (const frame of [...set]) {
			let keep = false;
			try {
				keep = !frame.isDestroyed() && !frame.detached && frame.url.startsWith(origin);
			} catch {
				keep = false;
			}
			if (!keep) set.delete(frame);
		}
		return [...set];
	}

	private broadcast(name: string, args: unknown[]): void {
		for (const ext of this.store.activeIds()) this.send(ext, name, args);
	}

	/** A tab event, shaped for each extension by what it may see; `undefined` sends nothing. */
	private tabEvent(name: string, _contentsId: number, argsFor: (ext: string) => unknown[] | undefined): void {
		for (const ext of this.store.activeIds()) {
			if (!this.workers.get(ext)?.size && !this.frames.get(ext)?.size) continue;
			const args = argsFor(ext);
			if (args) this.send(ext, name, args);
		}
	}

	// ---- the toolbar button -----------------------------------------------------------------

	private defaults(ext: string): ActionState {
		const manifest = this.store.manifestOf(ext) ?? {};
		const action = (manifest.action ?? manifest.browser_action ?? manifest.page_action ?? {}) as { default_title?: unknown; default_popup?: unknown; default_icon?: unknown };
		const icon = this.iconPath(ext, action.default_icon) ?? this.iconPath(ext, manifest.icons);
		return {
			title: typeof action.default_title === 'string' ? action.default_title : this.store.nameOfInstalled(ext),
			popup: summarize(manifest).popup,
			icon,
			badge: '',
			enabled: true,
		};
	}

	private actionOf(ext: string, contentsId: number | undefined): ActionState {
		const state = this.actions.get(ext);
		const tab = contentsId === undefined ? undefined : state?.tabs.get(contentsId);
		const merged: ActionState = { ...this.defaults(ext) };
		for (const layer of [state?.global, tab]) {
			if (!layer) continue;
			for (const [key, value] of Object.entries(layer)) {
				if (value !== undefined) (merged as Record<string, unknown>)[key] = value;
			}
		}
		return merged;
	}

	private setAction(ext: string, details: unknown, field: keyof ActionState, value: unknown): undefined {
		let state = this.actions.get(ext);
		if (!state) {
			state = { global: {}, tabs: new Map() };
			this.actions.set(ext, state);
		}
		const tabId = tabIdOf(details);
		const layer = tabId === undefined ? state.global : state.tabs.get(tabId) ?? {};
		(layer as Record<string, unknown>)[field] = value;
		if (tabId !== undefined) state.tabs.set(tabId, layer);
		this.toolbarChanged();
		return undefined;
	}

	/** An icon path from the manifest (a string or `{ "16": …, "32": … }`), the one nearest 32 px. */
	private iconPath(ext: string, icon: unknown): string | undefined {
		let path: string | undefined;
		if (typeof icon === 'string') path = icon;
		else if (icon && typeof icon === 'object') {
			const sizes = Object.entries(icon as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string').map(([size, p]) => [Number(size), p] as const).sort((a, b) => Math.abs(a[0] - 32) - Math.abs(b[0] - 32) || b[0] - a[0]);
			path = sizes[0]?.[1];
		}
		return path ? `path:${path.replace(/^\/+/, '')}` : undefined;
	}

	private iconFrom(caller: Caller, details: Record<string, unknown>): string | undefined {
		const data = details.imageData;
		if (typeof data === 'string' && data.startsWith('data:image/')) return data;
		if (data && typeof data === 'object') {
			const sizes = Object.entries(data as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string' && e[1].startsWith('data:image/')).sort((a, b) => Math.abs(Number(a[0]) - 32) - Math.abs(Number(b[0]) - 32));
			if (sizes[0]) return sizes[0][1];
		}
		const path = details.path;
		const relative = (p: unknown): string | undefined => (typeof p === 'string' ? this.extensionPath(caller, p) : undefined);
		if (typeof path === 'string') return this.iconPath(caller.extension, relative(path));
		if (path && typeof path === 'object') {
			return this.iconPath(caller.extension, Object.fromEntries(Object.entries(path as Record<string, unknown>).map(([size, p]) => [size, relative(p)])));
		}
		return undefined;
	}

	/** An icon as a `data:` URL the renderer can draw: a path is read from the extension's folder. */
	private iconUrl(ext: string, icon: string | undefined): string | undefined {
		if (!icon) return undefined;
		if (icon.startsWith('data:image/')) return icon;
		const key = `${ext}/${icon}`;
		if (this.iconCache.has(key)) return this.iconCache.get(key);
		let url: string | undefined;
		const root = this.store.pathOf(ext);
		if (root && icon.startsWith('path:')) {
			const file = resolve(root, icon.slice(5));
			if (file.startsWith(root + sep) && existsSync(file)) {
				try {
					const image = nativeImage.createFromBuffer(readFileSync(file));
					url = image.isEmpty() ? undefined : image.resize({ width: 32, height: 32, quality: 'best' }).toDataURL();
				} catch {
					url = undefined;
				}
			}
		}
		this.iconCache.set(key, url);
		return url;
	}

	toolbar(tabs: BrowserTabs, tabId: TabId | undefined): ExtensionButton[] {
		const contents = tabId ? tabs.contentsOf(tabId) : undefined;
		return this.store.activeIds().map((ext) => {
			const state = this.actionOf(ext, contents?.id);
			return {
				id: ext,
				name: this.store.nameOfInstalled(ext),
				title: state.title ?? '',
				icon: this.iconUrl(ext, state.icon),
				badge: state.badge ?? '',
				badgeColor: state.badgeColor ?? '#666666',
				badgeTextColor: state.badgeTextColor ?? '#ffffff',
				enabled: state.enabled !== false,
				popup: !!state.popup,
			};
		}).sort((a, b) => a.name.localeCompare(b.name));
	}

	/** The user pressed the extension's button: its popup, or `action.onClicked` in its worker. */
	click(tabs: BrowserTabs, ext: string, tabId: TabId | undefined, anchor: Rect | undefined): void {
		if (!this.store.isActive(ext)) return;
		const entry = this.windows().find((w) => w.tabs === tabs);
		if (!entry) return;
		const contents = tabId ? tabs.contentsOf(tabId) : undefined;
		const located = contents && tabId ? { ...entry, id: tabId, contents } : undefined;
		const state = this.actionOf(ext, contents?.id);
		if (state.enabled === false) return;
		if (located) this.grant(ext, located.contents.id);
		if (state.popup) {
			this.openPopup(ext, entry, located, anchor);
		} else if (located) {
			this.send(ext, 'action.onClicked', [this.tabInfo(ext, located)], true);
		}
	}

	private openPopup(ext: string, entry: WindowTabs, located: Located | undefined, anchor: Rect | undefined): void {
		const state = this.actionOf(ext, located?.contents.id);
		if (!state.popup) return;
		this.popup?.close();
		const parent = entry.window;
		const content = parent.getContentBounds();
		const at = anchor ?? { x: content.width - 40, y: 40, width: 0, height: 0 };
		const popup = new BrowserWindow({
			parent,
			show: false,
			frame: false,
			resizable: false,
			minimizable: false,
			maximizable: false,
			fullscreenable: false,
			skipTaskbar: true,
			width: 25,
			height: 25,
			backgroundColor: '#ffffff',
			webPreferences: { session: this.session(), sandbox: true, contextIsolation: true, nodeIntegration: false, enablePreferredSizeMode: true },
		});
		this.popup = popup;
		const contents = popup.webContents;
		this.popupParents.set(contents.id, parent);
		// Right edge under the button's right edge, as Chrome places it; kept on the window.
		const place = (width: number, height: number): void => {
			const w = Math.max(25, Math.min(800, Math.ceil(width)));
			const h = Math.max(25, Math.min(600, Math.ceil(height)));
			const x = Math.max(content.x, Math.min(content.x + at.x + at.width - w, content.x + content.width - w));
			const y = content.y + at.y + at.height + 4;
			popup.setBounds({ x: Math.round(x), y: Math.round(y), width: w, height: h });
		};
		let shown = false;
		const show = (): void => {
			if (!shown && !popup.isDestroyed()) {
				shown = true;
				popup.show();
			}
		};
		contents.on('preferred-size-changed', (_event, size) => {
			place(size.width, size.height);
			show();
		});
		setTimeout(show, 1500);
		contents.setWindowOpenHandler(({ url }) => {
			if (isOpenable(url) || this.store.isExtensionPage(url)) this.openTab(parent, url, false);
			return { action: 'deny' };
		});
		contents.on('before-input-event', (_event, input) => {
			if (input.type === 'keyDown' && input.key === 'Escape') popup.close();
		});
		popup.on('blur', () => {
			// DevTools of the popup take the focus away; the popup stays for them.
			if (!contents.isDevToolsOpened() && !popup.isDestroyed()) popup.close();
		});
		popup.on('closed', () => {
			this.popupParents.delete(contents.id);
			if (this.popup === popup) this.popup = undefined;
		});
		place(25, 25);
		void popup.loadURL(`chrome-extension://${ext}/${state.popup}`).catch(() => popup.close());
	}

	private toolbarChanged(): void {
		for (const { window } of this.windows()) {
			if (!window.isDestroyed()) window.webContents.send(Channel.ExtensionsToolbar);
		}
	}

	// ---- context menus ------------------------------------------------------------------

	private menuCreate(ext: string, props: Record<string, unknown>): undefined {
		let items = this.menus.get(ext);
		if (!items) {
			items = new Map();
			this.menus.set(ext, items);
		}
		if (items.size >= maxMenuItems) throw new Error('Too many context menu items.');
		const id = String(props.id ?? randomUUID());
		const parentId = props.parentId === undefined ? undefined : String(props.parentId);
		if (parentId !== undefined && !items.has(parentId)) throw new Error(`Cannot find menu item with id ${parentId}`);
		const type = ['normal', 'checkbox', 'radio', 'separator'].includes(String(props.type)) ? String(props.type) as MenuItem['type'] : 'normal';
		if (type !== 'separator' && typeof props.title !== 'string') throw new Error('Menu items need a title.');
		// Created again on every start of some extensions: the newer one stands.
		items.set(id, {
			id,
			type,
			title: typeof props.title === 'string' ? props.title.slice(0, 300) : undefined,
			contexts: strings(props.contexts).filter((c) => menuContexts.has(c)).length ? strings(props.contexts).filter((c) => menuContexts.has(c)) : ['page'],
			parentId,
			documentUrlPatterns: props.documentUrlPatterns === undefined ? undefined : strings(props.documentUrlPatterns),
			targetUrlPatterns: props.targetUrlPatterns === undefined ? undefined : strings(props.targetUrlPatterns),
			checked: props.checked === true,
			enabled: props.enabled !== false,
			visible: props.visible !== false,
		});
		this.saveMenus();
		return undefined;
	}

	private menuUpdate(ext: string, rawId: unknown, props: Record<string, unknown>): undefined {
		const item = this.menus.get(ext)?.get(String(rawId));
		if (!item) throw new Error(`Cannot find menu item with id ${String(rawId)}`);
		if (typeof props.title === 'string') item.title = props.title.slice(0, 300);
		if (typeof props.checked === 'boolean') item.checked = props.checked;
		if (typeof props.enabled === 'boolean') item.enabled = props.enabled;
		if (typeof props.visible === 'boolean') item.visible = props.visible;
		if (props.contexts !== undefined) item.contexts = strings(props.contexts).filter((c) => menuContexts.has(c));
		if (props.documentUrlPatterns !== undefined) item.documentUrlPatterns = props.documentUrlPatterns === null ? undefined : strings(props.documentUrlPatterns);
		if (props.targetUrlPatterns !== undefined) item.targetUrlPatterns = props.targetUrlPatterns === null ? undefined : strings(props.targetUrlPatterns);
		if (props.parentId !== undefined) item.parentId = props.parentId === null ? undefined : String(props.parentId);
		this.saveMenus();
		return undefined;
	}

	private saveMenus(): void {
		if (this.menuWrite) clearTimeout(this.menuWrite);
		this.menuWrite = setTimeout(() => {
			const data = Object.fromEntries([...this.menus].map(([id, items]) => [id, [...items.values()]]));
			const temp = `${this.menuFile}.${randomUUID()}.tmp`;
			void mkdir(join(app.getPath('userData'), 'extensions'), { recursive: true })
				.then(() => writeFile(temp, JSON.stringify(data)))
				.then(() => rename(temp, this.menuFile))
				.catch(() => {});
		}, 300);
	}

	/** The extensions' items for a page's context menu, grouped under each extension's name. */
	contextMenuItems(contents: WebContents, params: ContextMenuParams): MenuItemConstructorOptions[] {
		const located = this.locate(contents.id);
		if (!located) return [];
		const pageUrl = contents.getURL();
		const frameUrl = params.frameURL || pageUrl;
		const kinds = new Set<string>(['all']);
		if (params.isEditable) kinds.add('editable');
		if (params.selectionText.trim()) kinds.add('selection');
		if (params.linkURL) kinds.add('link');
		if (params.mediaType === 'image' || params.mediaType === 'video' || params.mediaType === 'audio') kinds.add(params.mediaType);
		if (params.frameURL && params.frameURL !== pageUrl) kinds.add('frame');
		if (kinds.size === 1) kinds.add('page');
		const target = params.linkURL || params.srcURL;
		const out: MenuItemConstructorOptions[] = [];
		for (const ext of this.store.activeIds()) {
			const items = this.menus.get(ext);
			// Items kept from before a `permissions.remove` (or an update that dropped it) stay hidden.
			if (!items?.size || !this.mayUseMenus(ext)) continue;
			const shown = (item: MenuItem): boolean => item.visible
				&& item.contexts.some((c) => kinds.has(c))
				&& (!item.documentUrlPatterns || matchesAny(item.documentUrlPatterns, frameUrl))
				&& (!item.targetUrlPatterns || !target || matchesAny(item.targetUrlPatterns, target));
			const build = (parentId: string | undefined): MenuItemConstructorOptions[] => [...items.values()].filter((item) => item.parentId === parentId && shown(item)).map((item) => {
				if (item.type === 'separator') return { type: 'separator' as const };
				const children = build(item.id);
				const label = (item.title ?? '').replace(/%s/g, params.selectionText.trim().replace(/\s+/g, ' ').slice(0, 60));
				if (children.length) return { label, submenu: children, enabled: item.enabled };
				return {
					label,
					type: item.type === 'normal' ? 'normal' as const : item.type,
					checked: item.checked,
					enabled: item.enabled,
					click: () => {
						const wasChecked = !!item.checked;
						if (item.type === 'checkbox') item.checked = !wasChecked;
						if (item.type === 'radio') {
							for (const other of items.values()) if (other.type === 'radio' && other.parentId === item.parentId) other.checked = other === item;
						}
						this.grant(ext, located.contents.id);
						const info = {
							menuItemId: item.id,
							parentMenuItemId: item.parentId,
							mediaType: params.mediaType === 'none' ? undefined : params.mediaType,
							linkUrl: params.linkURL || undefined,
							srcUrl: params.srcURL || undefined,
							pageUrl,
							frameUrl: params.frameURL || undefined,
							selectionText: params.selectionText || undefined,
							editable: params.isEditable,
							...(item.type === 'checkbox' || item.type === 'radio' ? { wasChecked, checked: item.checked } : {}),
						};
						this.send(ext, 'contextMenus.onClicked', [info, this.tabInfo(ext, located)], true);
					},
				};
			});
			const top = build(undefined);
			if (top.length === 1) out.push(top[0]!);
			else if (top.length > 1) out.push({ label: this.store.nameOfInstalled(ext), submenu: top });
		}
		return out;
	}

	// ---- notifications --------------------------------------------------------------------

	private notify(caller: Caller, id: string, options: Record<string, unknown>, update: boolean): unknown {
		const ext = caller.extension;
		const key = `${ext}:${id.slice(0, 500)}`;
		const previous = this.notes.get(key);
		if (update && !previous) return false;
		if (!Notification.isSupported()) throw new Error('Notifications are not supported on this system.');
		const text = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');
		const list = Array.isArray(options.items) ? options.items.map((item) => `${text((item as { title?: unknown }).title, 80)} ${text((item as { message?: unknown }).message, 200)}`.trim()).join('\n') : '';
		const body = [text(options.message, 1000), list, text(options.contextMessage, 200)].filter(Boolean).join('\n');
		const icon = typeof options.iconUrl === 'string' && options.iconUrl.startsWith('data:image/') ? nativeImage.createFromDataURL(options.iconUrl) : this.notificationIcon(ext, typeof options.iconUrl === 'string' ? this.extensionPath(caller, options.iconUrl) : undefined);
		const buttons = Array.isArray(options.buttons) ? options.buttons.slice(0, 2).map((button) => ({ type: 'button' as const, text: text((button as { title?: unknown }).title, 60) })) : [];
		const note = new Notification({
			title: text(options.title, 200) || this.store.nameOfInstalled(ext),
			subtitle: this.store.nameOfInstalled(ext),
			body,
			silent: options.silent === true,
			icon,
			actions: buttons,
			timeoutType: options.requireInteraction === true ? 'never' : 'default',
		});
		note.on('click', () => this.send(ext, 'notifications.onClicked', [id], true));
		note.on('action', (_event, index) => this.send(ext, 'notifications.onButtonClicked', [id, index], true));
		note.on('close', () => {
			if (this.notes.get(key) === note) {
				this.notes.delete(key);
				this.send(ext, 'notifications.onClosed', [id, true]);
			}
		});
		previous?.close();
		this.notes.set(key, note);
		note.show();
		return update ? true : id;
	}

	private notificationIcon(ext: string, relative: string | undefined): Electron.NativeImage | undefined {
		const root = this.store.pathOf(ext);
		if (!root || !relative) return undefined;
		const file = resolve(root, relative);
		return file.startsWith(root + sep) && existsSync(file) ? nativeImage.createFromPath(file) : undefined;
	}

	// ---- cookies --------------------------------------------------------------------------

	private async cookies(ext: string, method: string, details: Record<string, unknown>): Promise<unknown> {
		if (!this.permissions(ext).has('cookies')) throw new Error('The "cookies" permission is required.');
		const jar = this.session().cookies;
		if (method === 'cookies.getAllCookieStores') {
			return [{ id: '0', tabIds: this.allTabs().map((tab) => tab.contents.id) }];
		}
		const url = typeof details.url === 'string' ? details.url : undefined;
		if (url !== undefined && !this.mayAccess(ext, url)) throw new Error(`No host permission for cookies at url: "${url}".`);
		switch (method) {
			case 'cookies.get': {
				if (!url || typeof details.name !== 'string') throw new Error('A url and a name are required.');
				const found = await jar.get({ url, name: details.name });
				return found[0] ? chromeCookie(found[0]) : null;
			}
			case 'cookies.getAll': {
				const filter: Electron.CookiesGetFilter = {};
				if (url) filter.url = url;
				if (typeof details.name === 'string') filter.name = details.name;
				if (typeof details.domain === 'string') filter.domain = details.domain;
				if (typeof details.path === 'string') filter.path = details.path;
				if (typeof details.secure === 'boolean') filter.secure = details.secure;
				if (typeof details.session === 'boolean') filter.session = details.session;
				const found = await jar.get(filter);
				return found.filter((cookie) => this.mayAccess(ext, cookieUrl(cookie.domain ?? '', cookie.path ?? '/', cookie.secure))).map(chromeCookie);
			}
			case 'cookies.set': {
				if (!url) throw new Error('A url is required.');
				const set: Electron.CookiesSetDetails = { url };
				for (const field of ['name', 'value', 'domain', 'path'] as const) if (typeof details[field] === 'string') set[field] = details[field] as string;
				for (const field of ['secure', 'httpOnly'] as const) if (typeof details[field] === 'boolean') set[field] = details[field] as boolean;
				if (typeof details.expirationDate === 'number') set.expirationDate = details.expirationDate;
				if (typeof details.sameSite === 'string' && ['unspecified', 'no_restriction', 'lax', 'strict'].includes(details.sameSite)) set.sameSite = details.sameSite as Electron.CookiesSetDetails['sameSite'];
				await jar.set(set);
				const found = await jar.get({ url, name: set.name ?? '' });
				return found[0] ? chromeCookie(found[0]) : null;
			}
			case 'cookies.remove': {
				if (!url || typeof details.name !== 'string') throw new Error('A url and a name are required.');
				await jar.remove(url, details.name);
				return { url, name: details.name, storeId: '0' };
			}
		}
		return undefined;
	}
}

let host: ExtensionHost | undefined;

/** The application's one host; `undefined` until `startExtensionHost` ran. */
export function extensionHost(): ExtensionHost | undefined {
	return host;
}

export async function startExtensionHost(store: ExtensionStore, session: () => Session, windows: () => WindowTabs[]): Promise<ExtensionHost> {
	host = new ExtensionHost(store, session, windows);
	if (process.env['HOVERDECK_CHECK'] === '1') {
		(globalThis as { __hoverdeckExtensionHost?: unknown }).__hoverdeckExtensionHost = host;
	}
	await host.start();
	return host;
}

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string').slice(0, 100) : typeof value === 'string' ? [value] : [];
}

function wantsTabs(info: unknown): boolean {
	return !!info && typeof info === 'object' && (info as { populate?: unknown }).populate === true;
}

function tabIdOf(details: unknown): number | undefined {
	const id = details && typeof details === 'object' ? (details as { tabId?: unknown }).tabId : undefined;
	return typeof id === 'number' ? id : undefined;
}

/** A colour as `chrome.action` takes it: a CSS string, or `[r, g, b, a]`. */
function color(value: unknown): string | undefined {
	if (typeof value === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]{3,20})$/i.test(value)) return value;
	if (Array.isArray(value) && value.length >= 3 && value.every((n) => typeof n === 'number')) {
		const [r, g, b, a = 255] = value.map((n) => Math.max(0, Math.min(255, Math.round(n))));
		return `rgba(${r}, ${g}, ${b}, ${(a! / 255).toFixed(3)})`;
	}
	return undefined;
}

/** `#rrggbb` / `rgba(…)` back into the `[r, g, b, a]` `getBadgeBackgroundColor` answers. */
function rgba(css: string): number[] {
	const hex = /^#([0-9a-f]{6})$/i.exec(css);
	if (hex) return [0, 2, 4].map((i) => parseInt(hex[1]!.slice(i, i + 2), 16)).concat(255);
	const fn = /rgba?\(([^)]+)\)/.exec(css);
	if (fn) {
		const parts = fn[1]!.split(',').map((p) => Number(p.trim()));
		return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, Math.round((parts[3] ?? 1) * 255)];
	}
	return [102, 102, 102, 255];
}

function globTitle(pattern: string, title: string): boolean {
	return glob(pattern, title);
}

function cookieUrl(domain: string, path: string, secure: boolean | undefined): string {
	return `${secure ? 'https' : 'http'}://${domain.replace(/^\./, '')}${path || '/'}`;
}

function chromeCookie(cookie: Electron.Cookie): Record<string, unknown> {
	return {
		name: cookie.name,
		value: cookie.value,
		domain: cookie.domain,
		hostOnly: cookie.hostOnly ?? false,
		path: cookie.path ?? '/',
		secure: cookie.secure ?? false,
		httpOnly: cookie.httpOnly ?? false,
		sameSite: cookie.sameSite ?? 'unspecified',
		session: cookie.session ?? false,
		expirationDate: cookie.expirationDate,
		storeId: '0',
	};
}
