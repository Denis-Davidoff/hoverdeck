import { app, BrowserWindow, net, protocol, type WebContents } from 'electron';
import { join, normalize, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserTabs, registerBrowserIpc } from './browserTabs';
import { Channel } from '../shared/api';
import { installMenu } from './menu';
import { miniWindowCount, registerMiniIpc, setMiniPage, whenMiniClosed } from './miniWindow';
import { canBeDefaultBrowser, isDefaultBrowser, linksFromArgs, listenForLinks, makeDefaultBrowser, openLinksWith, waitingLinks } from './defaultBrowser';
import { recentFolders, registerWorkspaceIpc, Workspace } from './workspace';
import { registerTerminalIpc, Terminals } from './terminals';
import { registerSpacesIpc } from './spaces';
import { appOrigin, appScheme, hardenWebContents, isAppUrl, lockToApp, rendererCsp } from './security';
import { fileScheme, serveFiles } from './fileProtocol';
import { chatSchemePrivileges, registerChatIpc } from './chat/host';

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

// Must run before 'ready': the scheme behaves like https (standard, secure, fetch allowed).
protocol.registerSchemesAsPrivileged([
	{ scheme: appScheme, privileges: { standard: true, secure: true, supportFetchAPI: true } },
	// A file's bytes for the viewers (fileProtocol.ts): `stream` lets media seek while it
	// loads, `corsEnabled` lets the renderer's workers fetch it.
	{ scheme: fileScheme, privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
	// The chat's page, a frame of its own origin in the application renderer (chat/host.ts).
	chatSchemePrivileges,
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

/**
 * `hidden`: the window is made and loads, but is not shown — a link from another application
 * opened HoverDeck, and only its mini window should appear. "Open as Tab" shows it.
 */
function createWindow(restore = false, hidden = false): BrowserWindow {
	const window = new BrowserWindow({
		width: 1400,
		height: 900,
		minWidth: 640,
		minHeight: 400,
		show: false,
		title: 'HoverDeck',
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
	// The workbench says when it listens; a reload starts it over.
	contents.ipc.on(Channel.Ready, (event) => {
		if (event.senderFrame && event.senderFrame.parent === null && isAppUrl(event.senderFrame.url, devServer)) {
			tabs.setRendererReady(true);
		}
	});
	const shells = new Terminals(window, (url) => isAppUrl(url, devServer));
	const workspace = new Workspace(window, (url) => isAppUrl(url, devServer), () => void refreshMenu());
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

/** A link from another application: a mini window, the main window left as it is (or hidden). */
function openLink(url: string): void {
	const window = mainWindows()[0] ?? createWindow(true, true);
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
	hardenWebContents(devServer);
	await refreshMenu();
	registerBrowserIpc((sender) => browserTabs.get(sender));
	registerMiniIpc();
	setMiniPage(devServer ? `${new URL(devServer).origin}/` : `${appOrigin}/`, (url) => isAppUrl(url, devServer));
	registerTerminalIpc((sender) => terminals.get(sender));
	registerWorkspaceIpc((sender) => workspaces.get(sender));
	registerSpacesIpc((event) => !!workspaces.get(event.sender)?.owns(event), () => [...workspaces.keys()]);
	registerChatIpc(
		(event) => !!workspaces.get(event.sender)?.owns(event),
		(contents) => {
			const window = BrowserWindow.fromWebContents(contents);
			const workspace = workspaces.get(contents);
			const tabs = browserTabs.get(contents);
			return window && workspace && tabs ? {
				window,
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
	);
	if (!devServer) {
		serveRenderer();
	}
	serveFiles(devServer ? [new URL(devServer).origin] : [appOrigin]);
	// Launched by a link: the main window loads hidden and only the link's mini window shows.
	createWindow(true, waitingLinks() > 0);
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
			createWindow();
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
