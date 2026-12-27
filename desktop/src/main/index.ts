import { app, BrowserWindow, ipcMain, net, protocol, screen, webContents, type WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { startAdBlocker } from './adblock';
import { startDiagnosticsLog } from './diagnosticsLog';
import { watchAppWindow } from './windowWatch';
import { startSwipeNavigation } from './swipeNavigation';
import { BrowserTabs, tabsSession, registerBrowserIpc, type MovingTab } from './browserTabs';
import { createExtensions, registerExtensionsIpc } from './extensions';
import { extensionHost, startExtensionHost } from './extensionApi';
import { dataSchemePrivileges } from './dataRedirect';
import { Metrics, registerMetricsIpc } from './metrics';
import { Channel, type ProjectDrag, type ProjectHandover, type ProjectTarget, type ProjectWindow, type TabId } from '../shared/api';
import { installMenu } from './menu';
import { applyDockIcon, windowIcon } from './appIcon';
import { miniWindowCount, registerMiniIpc, setMiniPage, whenMiniClosed } from './miniWindow';
import { canBeDefaultBrowser, isDefaultBrowser, linksFromArgs, listenForLinks, makeDefaultBrowser, openLinksWith, waitingLinks } from './defaultBrowser';
import { forgetWindow, mainWindowKey, recentFolders, registerWorkspaceIpc, rememberBounds, storedWindows, Workspace } from './workspace';
import { registerTerminalIpc, Terminals, type MovingTerminal } from './terminals';
import { registerSpacesIpc } from './spaces';
import { appOrigin, appScheme, hardenWebContents, isAppUrl, lockToApp, rendererCsp } from './security';
import { fileScheme, serveFiles } from './fileProtocol';
import { chatSchemePrivileges, handOverChatTabs, moveProjectChats, registerChatIpc, releaseWindowChats } from './chat/host';

const devServer = process.env['ELECTRON_RENDERER_URL'];
const rendererRoot = join(__dirname, '../renderer');
/** Each application window's browser tabs, by the window's own WebContents. */
const browserTabs = new Map<WebContents, BrowserTabs>();
/** Each application window's open folder. */
const workspaces = new Map<WebContents, Workspace>();
/** Each application window's terminal shells. */
const terminals = new Map<WebContents, Terminals>();

// A separate profile folder, for the scripted checks and for running a second copy beside
// a working one: the single-instance lock and every session live under it.
const profile = process.env['HOVERDECK_USER_DATA'];
if (profile) {
	app.setPath('userData', profile);
}

// The scripted checks run with the window behind others, and Chromium stops drawing an
// occluded window: Monaco's text, xterm's rows and every rAF wait for it to come to the
// front. The checks read what is drawn, so in a check run it keeps drawing.
if (process.env['HOVERDECK_CHECK'] === '1') {
	app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
	app.commandLine.appendSwitch('disable-renderer-backgrounding');
}

// What Chrome itself runs with and Electron does not: Chrome turns features on through its field
// trials (Finch), and Electron, which has none, keeps the code defaults. These are the trials a
// fresh Chrome 158 profile on this Mac was given (its `ChromeFeatureState`, 2026-11-27) that exist
// in Electron's Chromium and touch page speed: rendering, event dispatch, task scheduling, the
// display link. Left out on purpose: the security hardening trials (PartitionAlloc checks and
// quarantine, the UAF detector), which make Chrome slower, and everything of Chrome's own UI. See
// CLAUDE.md, "Chrome's field trials".
//
// The trials that change how frames are produced and shown (the display link in the GPU process,
// hiding the window's frame host while occluded, throttling frames with no damage, Graphite and
// the GPU resource pools) are off by default since the window was found frozen on its last
// picture after idle with every process alive (CLAUDE.md, "A window frozen with its renderers
// alive"). `HOVERDECK_GPU_TRIALS=1` turns them back on, to measure.
const gpuTrials = process.env['HOVERDECK_GPU_TRIALS'] === '1'
	? [
		'CADisplayLinkInGpu',
		'InvalidateResourcesOnSizeChange',
		'ResourcePoolPreferExactSizeReuse',
		'UseDynamicBackingAllocations',
		'ThrottleRepeatedNoDamageFrames',
		'SkiaGraphiteDrawListLayer',
		'SkiaGraphiteUsePersistentCache',
		'SendGPUChannelEarly',
		'HideDelegatedFrameHostMac',
	]
	: [];
app.commandLine.appendSwitch('enable-features', [
	'SkipPostTaskForCallbacks',
	'ShareEventArgsOnDispatch',
	'HeapVectorPromptlyFree',
	'CacheGurlSchemeIsHttpOrHttpsResult',
	'UseIcu4xNormalizer',
	'AsyncThreadPoolInit',
	'PreconnectManagerDirectFastPath',
	'EnableIntermediateDnsResults',
	...gpuTrials,
].join(','));
// No ad-tracking APIs in pages (asked for: "no tracking"). The Privacy Sandbox ad APIs — Topics,
// Protected Audience (FLEDGE: interest groups, ad auctions), Attribution Reporting, Shared Storage,
// Fenced Frames, Private State Tokens — are on in Electron's Chromium; Google wound them down and
// Chrome switches several off through its trials. Off on both sides: in Blink, so a page does not
// see them, and in the browser. Measured before: `document.browsingTopics`,
// `navigator.joinAdInterestGroup`, `navigator.runAdAuction`, `HTMLFencedFrameElement`,
// `attributionSrc` and `document.hasPrivateToken` were all there.
app.commandLine.appendSwitch('disable-blink-features', [
	'TopicsAPI',
	'Fledge',
	'AdInterestGroupAPI',
	'AttributionReporting',
	'SharedStorageAPI',
	'InterestGroupsInSharedStorageWorklet',
	'FencedFrames',
	'PrivateStateTokens',
].join(','));
app.commandLine.appendSwitch('disable-features', [
	'BrowsingTopics',
	'Fledge',
	'AdInterestGroupAPI',
	'ConversionMeasurement',
	'PrivacySandboxAdsAPIs',
	'FencedFrames',
	'PrivateStateTokens',
].join(','));
// The V8 garbage collector's heap-growth heuristic Chrome trials (`V8SqrtAllocationLimits`); its
// parameters there are V8's defaults, so the switch alone matches it. Reaches the renderers.
app.commandLine.appendSwitch('js-flags', '--sqrt-allocation-limits');

// Must run before 'ready': the scheme behaves like https (standard, secure, fetch allowed).
protocol.registerSchemesAsPrivileged([
	{ scheme: appScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
	// A file's bytes for the viewers (fileProtocol.ts): `stream` lets media seek while it
	// loads, `corsEnabled` lets the renderer's workers fetch it.
	{ scheme: fileScheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
	// The chat's page, a frame of its own origin in the application renderer (chat/host.ts).
	chatSchemePrivileges,
	// The `data:` URLs redirect rules and filters name (dataRedirect.ts).
	dataSchemePrivileges,
]);

if (!app.requestSingleInstanceLock()) {
	app.quit();
} else {
	// Links clicked in other applications while HoverDeck is the default browser
	// (defaultBrowser.ts); registered before 'ready', or the link that launched it is lost.
	listenForLinks();
}

function serveRenderer(): void {
	const csp = rendererCsp(undefined);
	protocol.handle(appScheme, async (request) => {
		const url = new URL(request.url);
		if (url.host !== 'app') {
			return new Response('Not found', { status: 404 });
		}
		const relative = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
		const file = normalize(join(rendererRoot, relative));
		// Nothing outside the renderer's own folder.
		if (file !== rendererRoot && !file.startsWith(rendererRoot + sep)) {
			return new Response('Not found', { status: 404 });
		}
		const response = await net.fetch(pathToFileURL(file).toString());
		const headers = new Headers(response.headers);
		headers.set('Content-Security-Policy', csp);
		headers.set('X-Content-Type-Options', 'nosniff');
		return new Response(response.body, { status: response.status, headers });
	});
}

interface WindowOptions {
	/** Brings back the projects this window had at the last quit. */
	readonly restore?: boolean;
	/**
	 * The window is made and loads, but is not shown — a link from another application opened
	 * HoverDeck, and only its mini window should appear. "Open as Tab" shows it.
	 */
	readonly hidden?: boolean;
	/** `main` for the first window; another window's key, kept with its projects. */
	readonly key?: string;
	/** Where it stood (a window restored), or near which point of the screen it opens (a project dropped there). */
	readonly bounds?: { x: number; y: number; width: number; height: number };
	readonly near?: { x: number; y: number };
}

/** A new window's place: its saved bounds, or centred on a point (a chip dropped there), kept on that screen. */
function placeWindow(options: WindowOptions): { x?: number; y?: number; width: number; height: number } {
	if (options.bounds) {
		const area = screen.getDisplayMatching(options.bounds).workArea;
		const visible = options.bounds.x < area.x + area.width - 50 && options.bounds.x + options.bounds.width > area.x + 50 && options.bounds.y < area.y + area.height - 50 && options.bounds.y + options.bounds.height > area.y;
		if (visible) {
			return options.bounds;
		}
	}
	if (options.near) {
		const area = screen.getDisplayNearestPoint(options.near).workArea;
		const width = Math.min(1200, area.width);
		const height = Math.min(800, area.height);
		const x = Math.round(Math.min(Math.max(options.near.x - width / 2, area.x), area.x + area.width - width));
		const y = Math.round(Math.min(Math.max(options.near.y - 20, area.y), area.y + area.height - height));
		return { x, y, width, height };
	}
	return { width: 1400, height: 900 };
}

function createWindow(options: WindowOptions = {}): BrowserWindow {
	const { restore = false, hidden = false, key = mainWindowKey } = options;
	const window = new BrowserWindow({
		...placeWindow(options),
		minWidth: 640,
		minHeight: 400,
		show: false,
		title: 'HoverDeck',
		icon: windowIcon(),
		titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
		backgroundColor: '#1e1e1e',
		webPreferences: {
			preload: join(__dirname, '../preload/index.cjs'),
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			webSecurity: true,
			spellcheck: false,
		},
	});
	const contents = window.webContents;
	lockToApp(contents, devServer);
	const tabs = new BrowserTabs(window, (url) => isAppUrl(url, devServer));
	browserTabs.set(contents, tabs);
	extensionHost()?.attach(tabs);
	// The workbench says when it listens; a reload starts it over.
	contents.ipc.on(Channel.Ready, (event) => {
		if (event.senderFrame && event.senderFrame.parent === null && isAppUrl(event.senderFrame.url, devServer)) {
			tabs.setRendererReady(true);
		}
	});
	// A field of the workbench is being focused: the keys must stop going to a page's view. The
	// page it took them from gets them back if the field's overlay closes with nothing done.
	let keyboardFrom: Electron.WebContents | undefined;
	contents.ipc.on(Channel.TakeKeyboard, (event) => {
		if (!event.senderFrame || event.senderFrame.parent !== null || !isAppUrl(event.senderFrame.url, devServer)) {
			return;
		}
		const focused = webContents.getFocusedWebContents();
		keyboardFrom = focused && focused !== contents && tabs.ownsShown(focused) ? focused : undefined;
		if (!contents.isFocused()) {
			contents.focus();
		}
	});
	contents.ipc.on(Channel.ReturnKeyboard, (event) => {
		const from = keyboardFrom;
		keyboardFrom = undefined;
		if (!event.senderFrame || event.senderFrame.parent !== null || !isAppUrl(event.senderFrame.url, devServer)) {
			return;
		}
		// The overlay that closed still hides the page for a frame or two, and a hidden view that
		// takes the keyboard gives it back at once (`giveFocusBack`): wait until it is shown.
		// And an overlay closed as soon as it opened (a frame or so) hides the page only after it was
		// given the keyboard, which leaves it with nobody: watched for a moment, and given again.
		const started = Date.now();
		let given = false;
		const give = (): void => {
			if (!from || from.isDestroyed() || !tabs.ownsShown(from) || keyboardFrom) {
				return;
			}
			const lost = given && window.isFocused() && !webContents.getFocusedWebContents();
			if (given ? !lost && !from.isFocused() : !contents.isFocused()) {
				return;
			}
			if (!from.isFocused() && tabs.isShownNow(from)) {
				from.focus();
				given = true;
			}
			if (Date.now() - started < (given && !lost ? 300 : 1000)) {
				setTimeout(give, 30);
			}
		};
		give();
	});
	const shells = new Terminals(window, (url) => isAppUrl(url, devServer));
	const workspace = new Workspace(window, (url) => isAppUrl(url, devServer), () => void refreshMenu(), key);
	workspaces.set(contents, workspace);

	terminals.set(contents, shells);
	// A reloaded or crashed renderer has lost the tabs its shells belonged to.
	contents.on('did-start-navigation', (details) => {
		if (details.isMainFrame && !details.isSameDocument) {
			shells.closeAll();
			tabs.setRendererReady(false);
		}
	});
	contents.on('render-process-gone', () => shells.closeAll());
	// A renderer that goes is replaced (the window reloads), one that hangs is asked about.
	watchAppWindow(window, () => quitting);
	if (key !== mainWindowKey) {
		// Where it stood, for the next start; closed rather than quit, it is not restored, and its
		// conversations go to the first window's chat rather than stop.
		window.on('close', () => void rememberBounds(key, window.getBounds()));
		window.on('closed', () => {
			if (!quitting) {
				void forgetWindow(key);
			}
		});
	}
	contents.once('destroyed', () => {
		if (!quitting) {
			releaseWindowChats(contents, mainContents());
		}
	});
	window.on('closed', () => {
		browserTabs.delete(contents);
		shells.dispose();
		terminals.delete(contents);
		workspace.dispose();
		workspaces.delete(contents);
	});
	window.once('ready-to-show', () => {
		if (!hidden) {
			window.show();
		}
	});
	guardUnsaved(window, workspace);
	// The folder the last window had open comes back with the application, opened before the
	// page loads so the page starts with its tabs rather than switching to them.
	void (async () => {
		// The first window brings back every project of the last session; another starts empty.
		if (restore) {
			await workspace.restoreProjects();
		}
		// The checks written before the tab sidebar ask for the classic defaults (see
		// `launch` in scripts/cdp.mjs); the renderer reads them from the fragment.
		const classic = process.env['HOVERDECK_LAYOUT'] === 'classic' ? '#layout=classic' : '';
		await window.loadURL(`${devServer ?? `${appOrigin}/index.html`}${classic}`);
	})().catch(() => {});
	return window;
}

/**
 * Closing a window (or quitting) with unsaved editors asks first. Save All has the renderer
 * save and waits for it to report nothing dirty; a save that fails or meets a conflict
 * leaves the window open.
 */
let quitting = false;
app.on('before-quit', () => {
	quitting = true;
});

function guardUnsaved(window: BrowserWindow, workspace: Workspace): void {
	let settled = false;
	window.on('close', (event) => {
		if (settled || workspace.dirty === 0) {
			return;
		}
		event.preventDefault();
		// Held up: the quit, if this was one, does not go on unless the answer lets it.
		const wasQuitting = quitting;
		quitting = false;
		void (async () => {
			const count = workspace.dirty;
			const answer = await workspace.ask({
				message: count === 1 ? 'Do you want to save the changes you made to 1 file?' : `Do you want to save the changes you made to ${count} files?`,
				detail: 'Your changes will be lost if you do not save them.',
				buttons: ['Save All', 'Don\'t Save', 'Cancel'],
				cancelId: 2,
			});
			if (answer === 2 || window.isDestroyed()) {
				return;
			}
			if (answer === 0) {
				window.webContents.send(Channel.Command, 'saveAll');
				const deadline = Date.now() + 10_000;
				while (workspace.dirty > 0 && Date.now() < deadline && !window.isDestroyed()) {
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
				if (workspace.dirty > 0) {
					return;
				}
			}
			settled = true;
			window.close();
			// ⌘Q was what asked: the close it held up was part of quitting.
			if (wasQuitting) {
				app.quit();
			}
		})();
	});
}

/** The application menu, built again when the recent folders change. */
/** What the menu last said about being the default browser. */
let menuSaysDefault = false;

async function refreshMenu(): Promise<void> {
	installMenu({
		dev: !!devServer,
		recent: await recentFolders(),
		// The renderer opens it once its unsaved files are settled (`onOpenRequest`).
		openRecent: (window, folder) => window.webContents.send(Channel.WorkspaceOpenRequest, folder),
		defaultBrowser: {
			possible: canBeDefaultBrowser(),
			current: (menuSaysDefault = isDefaultBrowser()),
			make: () => {
				makeDefaultBrowser();
				// macOS asks the user first, and answers before they have; look again a moment later.
				void refreshMenu();
				setTimeout(() => void refreshMenu(), 5000);
			},
		},
	});
}

/** The application windows (not mini windows), the focused one first. */
function mainWindows(): BrowserWindow[] {
	const all = BrowserWindow.getAllWindows().filter((window) => browserTabs.has(window.webContents));
	const focused = BrowserWindow.getFocusedWindow();
	return focused && all.includes(focused) ? [focused, ...all.filter((window) => window !== focused)] : all;
}

/** The first window's WebContents, while it is open. */
function mainContents(): WebContents | undefined {
	for (const [contents, workspace] of workspaces) {
		if (workspace.key === mainWindowKey && !contents.isDestroyed()) {
			return contents;
		}
	}
	return undefined;
}

function workspaceByKey(key: string): [WebContents, Workspace] | undefined {
	for (const entry of workspaces) {
		if (entry[1].key === key && !entry[0].isDestroyed()) {
			return entry;
		}
	}
	return undefined;
}

// A project is open in one window only: opening it in another brings this one forward.
Workspace.holder = (folder, asking) => {
	for (const workspace of workspaces.values()) {
		if (workspace !== asking && workspace.projectPaths.includes(folder)) {
			return workspace;
		}
	}
	return undefined;
};

const tabIdPattern = /^[A-Za-z0-9_-]{1,64}$/;

/** What a window hands over with a project, checked: a layout of reasonable size and tab ids. */
function readHandover(value: unknown): ProjectHandover | undefined {
	const h = value as Partial<ProjectHandover> | null;
	const ids = (list: unknown): TabId[] | undefined => (Array.isArray(list) && list.length <= 200 && list.every((id) => typeof id === 'string' && tabIdPattern.test(id)) ? list as TabId[] : undefined);
	const browsers = ids(h?.browsers);
	const terminals = ids(h?.terminals);
	if (!h || typeof h.layout !== 'string' || h.layout.length > 4_000_000 || !browsers || !terminals) {
		return undefined;
	}
	return { layout: h.layout, browsers, terminals };
}

function readTarget(value: unknown): ProjectTarget | undefined {
	const t = value as { kind?: unknown; key?: unknown; x?: unknown; y?: unknown } | null;
	const coordinate = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000;
	if (t?.kind === 'new') {
		return coordinate(t.x) && coordinate(t.y) ? { kind: 'new', x: t.x, y: t.y } : { kind: 'new' };
	}
	if (t?.kind === 'window' && typeof t.key === 'string' && /^[\w-]{1,64}$/.test(t.key)) {
		const at = (t as { at?: unknown }).at;
		return Number.isInteger(at) && (at as number) >= 0 && (at as number) <= 100 ? { kind: 'window', key: t.key, at: at as number } : { kind: 'window', key: t.key };
	}
	return undefined;
}

/**
 * A project out of one window into another: its running pages and shells go as they are (the
 * tabs `release`d here and `take`n there, attached by the panels its layout brings back), its
 * conversations move to that window's chat, and the source window lets it go.
 */
async function moveProject(sourceContents: WebContents, folder: string, target: ProjectTarget, handover: ProjectHandover): Promise<string | undefined> {
	const source = workspaces.get(sourceContents);
	if (!source || !source.projectPaths.includes(folder)) {
		return 'That project is not open in this window.';
	}
	let into: [WebContents, Workspace] | undefined;
	if (target.kind === 'new') {
		const from = source.browserWindow.getBounds();
		const window = createWindow({
			key: randomUUID(),
			...(target.x !== undefined && target.y !== undefined ? { near: { x: target.x, y: target.y } } : { bounds: { x: from.x + 32, y: from.y + 32, width: from.width, height: from.height } }),
		});
		into = [window.webContents, workspaces.get(window.webContents)!];
	} else {
		into = workspaceByKey(target.key);
		if (!into || into[1] === source) {
			return 'That window is not open any more.';
		}
	}
	const [targetContents, workspace] = into;
	const fromTabs = browserTabs.get(sourceContents);
	const toTabs = browserTabs.get(targetContents);
	const fromShells = terminals.get(sourceContents);
	const toShells = terminals.get(targetContents);
	const browsers: TabId[] = [];
	const shells: TabId[] = [];
	for (const id of handover.browsers) {
		const tab: MovingTab | undefined = fromTabs?.release(id);
		if (tab && toTabs) {
			toTabs.take(tab);
			browsers.push(id);
		}
	}
	for (const id of handover.terminals) {
		const shell: MovingTerminal | undefined = fromShells?.release(id);
		if (shell && toShells) {
			toShells.take(shell);
			shells.push(id);
		}
	}
	workspace.handOver(folder, { layout: handover.layout, browsers, terminals: shells });
	// Its chat tabs too, before the source window can close and take them with it.
	handOverChatTabs(sourceContents, targetContents, handover.layout);
	await moveProjectChats(sourceContents, targetContents, folder);
	await source.closeProject(folder);
	// Dropped between two chips of the target: it goes there, not at the end.
	if (target.kind === 'window' && target.at !== undefined) {
		workspace.insertProject(folder, target.at);
	}
	await workspace.open(folder);
	await workspace.bringForward(folder);
	// A window other than the main one, left with no project: it closes, as an emptied browser window does.
	if (source.key !== mainWindowKey && source.projectPaths.length === 0 && !source.browserWindow.isDestroyed()) {
		source.browserWindow.close();
	}
	return undefined;
}

/** A link from another application: a mini window, the main window left as it is (or hidden). */
function openLink(url: string): void {
	const window = mainWindows()[0] ?? createWindow({ restore: true, hidden: true });
	browserTabs.get(window.webContents)?.openInMini(url);
}

app.on('second-instance', (_event, argv) => {
	// A link given to a second instance (Windows, Linux) opens here, without bringing the
	// main window forward.
	if (linksFromArgs(argv)) {
		return;
	}
	const [window] = mainWindows();
	if (window) {
		if (window.isMinimized()) {
			window.restore();
		}
		window.focus();
	}
});

app.whenReady().then(async () => {
	startDiagnosticsLog();
	applyDockIcon();
	hardenWebContents(devServer);
	await refreshMenu();
	registerBrowserIpc((sender) => browserTabs.get(sender));
	registerMiniIpc();
	setMiniPage(devServer ? `${new URL(devServer).origin}/` : `${appOrigin}/`, (url) => isAppUrl(url, devServer));
	registerTerminalIpc((sender) => terminals.get(sender));
	registerWorkspaceIpc((sender) => workspaces.get(sender));
	const owner = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): Workspace | undefined => {
		const workspace = workspaces.get(event.sender);
		return workspace?.owns(event) ? workspace : undefined;
	};
	ipcMain.handle(Channel.WorkspaceWindows, (event): ProjectWindow[] => {
		const self = owner(event);
		if (!self) {
			return [];
		}
		return [...workspaces.entries()]
			.filter(([contents, workspace]) => workspace !== self && !contents.isDestroyed())
			.map(([, workspace]) => ({ key: workspace.key, title: workspace.title, main: workspace.key === mainWindowKey }));
	});
	ipcMain.handle(Channel.WorkspaceMove, async (event, folder: unknown, target: unknown, handover: unknown) => {
		const read = readHandover(handover);
		const where = readTarget(target);
		if (!owner(event) || typeof folder !== 'string' || !read || !where) {
			return 'Not allowed.';
		}
		return moveProject(event.sender, folder, where, read);
	});
	// A chip dropped on this window: the window it came from is asked to let it go (its unsaved
	// files settled there, its layout handed over), which moves it here.
	ipcMain.on(Channel.WorkspaceRequestMove, (event, folder: unknown, from: unknown, at: unknown) => {
		const self = owner(event);
		const source = typeof from === 'string' ? workspaceByKey(from) : undefined;
		if (self && source && source[1] !== self && typeof folder === 'string' && source[1].projectPaths.includes(folder)) {
			const target = readTarget({ kind: 'window', key: self.key, at });
			if (target) {
				source[0].send(Channel.WorkspaceMoveRequest, { folder, target } satisfies { folder: string; target: ProjectTarget });
			}
		}
	});
	// A chip dragged in one window: every window takes a drop anywhere on its title bar meanwhile,
	// which is otherwise the system's handle for moving the window and gets no drag events.
	let dragging: ProjectDrag | null = null;
	let dragEnd: ReturnType<typeof setTimeout> | undefined;
	const tellDrag = (): void => {
		for (const contents of workspaces.keys()) {
			if (!contents.isDestroyed()) {
				contents.send(Channel.WorkspaceProjectDrag, dragging);
			}
		}
	};
	ipcMain.on(Channel.WorkspaceDragProject, (event, folder: unknown) => {
		const self = owner(event);
		if (!self) {
			return;
		}
		clearTimeout(dragEnd);
		if (typeof folder === 'string' && self.projectPaths.includes(folder)) {
			dragging = { folder, key: self.key };
			tellDrag();
			// A drag that never reports its end (the window closed under it) does not hold every title bar.
			dragEnd = setTimeout(() => {
				dragging = null;
				tellDrag();
			}, 60_000);
		} else if (dragging?.key === self.key) {
			dragging = null;
			tellDrag();
		}
	});
	registerSpacesIpc((event) => !!workspaces.get(event.sender)?.owns(event), () => [...workspaces.keys()]);
	registerMetricsIpc(
		new Metrics(() => [...browserTabs.entries()].map(([contents, tabs]) => ({
			contents,
			tabs: () => tabs.describe(),
			shells: () => terminals.get(contents)?.describe() ?? [],
		}))),
		(event) => !!workspaces.get(event.sender)?.owns(event),
	);
	registerChatIpc(
		(event) => !!workspaces.get(event.sender)?.owns(event),
		(contents) => {
			const window = BrowserWindow.fromWebContents(contents);
			const workspace = workspaces.get(contents);
			const tabs = browserTabs.get(contents);
			return window && workspace && tabs ? {
				window,
				key: workspace.key,
				main: workspace.key === mainWindowKey,
				folder: () => workspace.path,
				tabs,
				onFolderChange: (listener) => workspace.onFolderChange(listener),
				// The renderer opens it once its unsaved files are settled, as Open Recent does.
				followProject: (folder) => {
					workspace.addProject(folder);
					contents.send(Channel.WorkspaceOpenRequest, folder);
				},
			} : undefined;
		},
		() => (devServer ? new URL(devServer).origin : `${appScheme}://app`),
		mainContents,
		() => quitting,
	);
	if (!devServer) {
		serveRenderer();
	}
	serveFiles(devServer ? [new URL(devServer).origin] : [appOrigin]);
	// Before any tab: an extension's content scripts apply to pages loaded after it is.
	const extensions = createExtensions(tabsSession);
	const allowedWindow = (event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent): boolean => !!workspaces.get(event.sender)?.owns(event);
	registerExtensionsIpc(extensions, allowedWindow, () => [...browserTabs.keys()]);
	const host = await startExtensionHost(extensions, tabsSession, () => [...browserTabs.values()].filter((tabs) => !tabs.browserWindow.isDestroyed()).map((tabs) => ({ window: tabs.browserWindow, tabs })));
	// After the host: it registers the preload the extensions' workers must start with.
	await extensions.start();
	host.startRules();
	// The built-in ad blocker, on the same session, before any tab loads.
	const adblock = startAdBlocker(tabsSession);
	startSwipeNavigation(tabsSession, join(__dirname, '../preload/swipe.cjs'));
	const windowsOf = () => [...browserTabs.entries()].filter(([contents]) => !contents.isDestroyed());
	adblock.onCounts((contentsId) => {
		for (const [contents, tabs] of windowsOf()) {
			const id = tabs.idOfContents(contentsId);
			if (id) contents.send(Channel.AdblockChanged, id);
		}
	});
	adblock.onState(() => {
		for (const [contents] of windowsOf()) contents.send(Channel.AdblockChanged, null);
	});
	ipcMain.handle(Channel.AdblockState, (event, tabId: unknown) => {
		const tabs = browserTabs.get(event.sender);
		const contents = allowedWindow(event) && tabs && typeof tabId === 'string' ? tabs.contentsOf(tabId) : undefined;
		return adblock.state(contents);
	});
	ipcMain.handle(Channel.AdblockEnable, async (event, enabled: unknown) => {
		if (allowedWindow(event) && typeof enabled === 'boolean') await adblock.setEnabled(enabled);
	});
	ipcMain.handle(Channel.AdblockSite, async (event, tabId: unknown, allowed: unknown) => {
		const tabs = browserTabs.get(event.sender);
		const contents = allowedWindow(event) && tabs && typeof tabId === 'string' ? tabs.contentsOf(tabId) : undefined;
		const host = contents ? adblock.state(contents).host : '';
		if (!contents || !host || typeof allowed !== 'boolean') return;
		await adblock.setAllowed(host, allowed);
		// Hidden elements and blocked scripts come back only with the page loaded again.
		contents.reload();
	});
	ipcMain.handle(Channel.AdblockUpdate, async (event) => {
		if (allowedWindow(event)) await adblock.update(true);
	});
	ipcMain.handle(Channel.AdblockPick, async (event, tabId: unknown, mode: unknown) => {
		const tabs = browserTabs.get(event.sender);
		const contents = allowedWindow(event) && tabs && typeof tabId === 'string' ? tabs.contentsOf(tabId) : undefined;
		if (!tabs || !contents || (mode !== 'element' && mode !== 'scan') || !adblock.canPick(contents)) return false;
		// The menu it was chosen in still hides the page for a frame or two: a hidden page gives the
		// keyboard back at once, and may have no size for the scan to measure.
		for (let waited = 0; waited < 1000 && !contents.isDestroyed() && !tabs.isShownNow(contents); waited += 30) {
			await new Promise((resolve) => setTimeout(resolve, 30));
		}
		return adblock.pick(contents, mode);
	});
	ipcMain.handle(Channel.AdblockFilters, (event) => (allowedWindow(event) ? [...adblock.own.all()] : []));
	ipcMain.handle(Channel.AdblockFilterSave, (event, id: unknown, draft: unknown) => {
		const d = draft as { where?: unknown; body?: unknown; enabled?: unknown } | null;
		if (!allowedWindow(event) || (id !== null && typeof id !== 'string') || typeof d?.where !== 'string' || typeof d.body !== 'string') return 'This filter cannot be read.';
		return adblock.own.save(id ?? undefined, { where: d.where, body: d.body, enabled: d.enabled !== false });
	});
	ipcMain.handle(Channel.AdblockFilterRemove, (event, ids: unknown) => {
		if (allowedWindow(event) && Array.isArray(ids)) adblock.own.remove(ids.filter((id): id is string => typeof id === 'string'));
	});
	ipcMain.handle(Channel.AdblockFiltersText, (event, text: unknown, known: unknown) => {
		if (!allowedWindow(event) || typeof text !== 'string' || text.length > 4_000_000 || !Array.isArray(known)) throw new Error('The filters could not be read.');
		return adblock.own.replaceText(text, known.filter((id): id is string => typeof id === 'string'));
	});
	ipcMain.handle(Channel.ExtensionsToolbarGet, (event, tabId: unknown) => {
		const tabs = browserTabs.get(event.sender);
		return allowedWindow(event) && tabs ? host.toolbar(tabs, typeof tabId === 'string' ? tabId : undefined) : [];
	});
	ipcMain.on(Channel.ExtensionsClick, (event, extensionId: unknown, tabId: unknown, anchor: unknown) => {
		const tabs = browserTabs.get(event.sender);
		const rect = anchor as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | null;
		const valid = !!rect && ['x', 'y', 'width', 'height'].every((k) => typeof rect[k as keyof typeof rect] === 'number' && Number.isFinite(rect[k as keyof typeof rect] as number));
		if (allowedWindow(event) && tabs && typeof extensionId === 'string') {
			host.click(tabs, extensionId, typeof tabId === 'string' ? tabId : undefined, valid ? rect as Electron.Rectangle : undefined);
		}
	});
	// Launched by a link: the main window loads hidden and only the link's mini window shows.
	createWindow({ restore: true, hidden: waitingLinks() > 0 });
	// The other windows of the last session, each with its projects.
	for (const stored of await storedWindows()) {
		if (stored.open.length) {
			createWindow({ restore: true, key: stored.key, bounds: stored.bounds });
		} else {
			void forgetWindow(stored.key);
		}
	}
	openLinksWith(openLink);
	whenMiniClosed(() => {
		// The last mini window closed and the main window was never shown: on Windows and Linux
		// nothing would be left on screen to quit from, so the application quits.
		if (process.platform !== 'darwin' && miniWindowCount() === 0 && mainWindows().every((window) => !window.isVisible())) {
			app.quit();
		}
	});
	app.on('activate', () => {
		const windows = mainWindows();
		if (windows.length === 0) {
			createWindow({ key: mainContents() ? randomUUID() : mainWindowKey });
		} else if (!windows.some((window) => window.isVisible())) {
			windows[0].show();
		}
	});
	// The menu's "Set as Default Browser…" follows a change made in System Settings.
	app.on('browser-window-focus', () => {
		if (isDefaultBrowser() !== menuSaysDefault) {
			void refreshMenu();
		}
	});
});

app.on('window-all-closed', () => {
	if (process.platform !== 'darwin') {
		app.quit();
	}
});
