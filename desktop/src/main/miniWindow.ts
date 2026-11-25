// A mini window: one browser tab's page in a window of its own, for a quick look. It opens in
// the middle of the screen at 70% of its size, with a bar on top — back, forward, reload, the
// address, and "Open as Tab" at the right, which puts the page back into the main window as a
// tab. The bar is the window's handle: it is dragged by it.
//
// The page is the tab's own `WebContentsView`, moved here from the main window as it is: nothing
// reloads, and the tab stays one of `BrowserTabs`' (the chat's agents still see it). Closing the
// window closes the tab. The bar is a page of the application (`mini.html`), with a preload of
// its own that offers only the bar's few messages (`preload/mini.ts`).
import { BrowserWindow, ipcMain, screen, type IpcMainEvent, type WebContents, type WebContentsView } from 'electron';
import { join } from 'node:path';
import { Channel, type AppCommand, type MiniAction, type MiniState } from '../shared/api';
import { exitPageFullScreen } from './fullScreen';

/** The bar's height in CSS pixels, as `mini.html` draws it. */
const barHeight = 40;
/** The share of the screen's free area the window takes, each way. */
const share = 0.7;

export interface MiniHost {
	navigate(input: string): void;
	act(action: 'back' | 'forward' | 'reload' | 'stop' | 'focus'): void;
	/** "Open as Tab": the page goes back into the main window. */
	toTab(): void;
	/** The window was closed: the tab closes with it. */
	closed(): void;
	/** The bar's page loaded: it is told the page's state again (what was sent before was lost). */
	refresh(): void;
}

let page: { url: string; isAppFrame: (url: string) => boolean } | undefined;

/** Where the bar's page is served from: the application's origin, or the dev server. */
export function setMiniPage(url: string, isAppFrame: (url: string) => boolean): void {
	page = { url, isAppFrame };
}

const windows = new Map<WebContents, MiniWindow>();
let afterClose: (() => void) | undefined;

/** Called after any mini window has closed (index.ts: a hidden main window may be all that is left). */
export function whenMiniClosed(listener: () => void): void {
	afterClose = listener;
}

export function miniWindowCount(): number {
	return windows.size;
}

export class MiniWindow {
	readonly window: BrowserWindow;
	/** Let go of on purpose (Open as Tab, the tab closed): the window's close is not the tab's. */
	private released = false;
	/** The page is in its own full screen: it takes the whole window, the bar never shows. */
	private pageFullScreen = false;

	/**
	 * `owner` is the main window the tab belongs to; the window opens on its screen, or, when the
	 * owner is not on screen (a link from another application, the main window still hidden), on
	 * the screen the pointer is on.
	 */
	constructor(owner: BrowserWindow, private readonly view: WebContentsView, private readonly host: MiniHost) {
		const display = owner.isVisible() ? screen.getDisplayMatching(owner.getBounds()) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
		const area = display.workArea;
		const width = Math.max(480, Math.round(area.width * share));
		const height = Math.max(360, Math.round(area.height * share));
		this.window = new BrowserWindow({
			x: Math.round(area.x + (area.width - width) / 2),
			y: Math.round(area.y + (area.height - height) / 2),
			width,
			height,
			minWidth: 360,
			minHeight: 240,
			show: false,
			title: view.webContents.getTitle() || 'HoverDeck',
			titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
			trafficLightPosition: { x: 14, y: 13 },
			backgroundColor: '#1e1e1e',
			webPreferences: {
				preload: join(__dirname, '../preload/mini.cjs'),
				contextIsolation: true,
				sandbox: true,
				nodeIntegration: false,
				webSecurity: true,
				spellcheck: false,
			},
		});
		const bar = this.window.webContents;
		windows.set(bar, this);
		// The bar's page only: it navigates nowhere else.
		bar.on('will-navigate', (event) => {
			if (!page?.isAppFrame(event.url)) {
				event.preventDefault();
			}
		});
		view.setVisible(true);
		this.window.contentView.addChildView(view);
		this.place();
		this.window.on('resize', () => this.place());
		// The window's own full screen keeps the bar; leaving it ends a page's own full screen.
		this.window.on('leave-full-screen', () => {
			// Electron leaves a page in its own full screen thinking it still has the screen.
			if (this.pageFullScreen) {
				exitPageFullScreen(view.webContents);
				this.pageFullScreen = false;
			}
			this.place();
		});
		bar.on('did-finish-load', () => this.host.refresh());
		this.window.once('ready-to-show', () => {
			this.window.show();
			view.webContents.focus();
		});
		this.window.on('page-title-updated', (event) => event.preventDefault());
		this.window.on('closed', () => {
			windows.delete(bar);
			if (!this.released) {
				this.released = true;
				this.host.closed();
			}
			afterClose?.();
		});
		void this.window.loadURL(page ? new URL('mini.html', page.url).toString() : 'about:blank').catch(() => {});
	}

	/**
	 * The page under the bar, filling the rest of the window; in the page's own full screen the
	 * page alone.
	 */
	private place(): void {
		if (this.window.isDestroyed()) {
			return;
		}
		const [width, height] = this.window.getContentSize();
		const bar = this.pageFullScreen ? 0 : barHeight;
		this.view.setBounds({ x: 0, y: bar, width, height: Math.max(0, height - bar) });
	}

	/** The page's own full screen began or ended (BrowserTabs keeps the state). */
	setPageFullScreen(on: boolean): void {
		this.pageFullScreen = on;
		this.place();
	}

	/** The page's address and title, for the bar. */
	state(state: MiniState): void {
		if (this.window.isDestroyed()) {
			return;
		}
		this.window.setTitle(state.title || state.url || 'HoverDeck');
		this.window.webContents.send(Channel.MiniState, state);
	}

	/** Gives the page back (to the main window, or to be closed) and closes this window. */
	release(): void {
		if (this.released) {
			return;
		}
		this.released = true;
		if (!this.window.isDestroyed()) {
			this.window.contentView.removeChildView(this.view);
			this.window.close();
		}
	}

	focus(): void {
		if (!this.window.isDestroyed()) {
			this.window.focus();
		}
	}

	receive(action: MiniAction): void {
		switch (action) {
			case 'toTab':
				this.host.toTab();
				return;
			case 'close':
				this.window.close();
				return;
			case 'focusPage':
				this.host.act('focus');
				return;
			default:
				this.host.act(action);
		}
	}

	navigate(input: string): void {
		this.host.navigate(input);
	}
}

/**
 * A menu command while a mini window is in front (the menu's accelerators reach it first, as in
 * the main window): the few that mean something for one page are done here, the rest are not
 * the mini window's and do nothing. Answers whether the window was a mini window.
 */
export function miniCommand(window: BrowserWindow, command: AppCommand): boolean {
	const mini = windows.get(window.webContents);
	if (!mini) {
		return false;
	}
	switch (command) {
		case 'closeTab':
			mini.window.close();
			break;
		case 'reload':
		case 'hardReload':
			mini.receive('reload');
			break;
		case 'goBack':
			mini.receive('back');
			break;
		case 'goForward':
			mini.receive('forward');
			break;
		case 'focusAddressBar':
			mini.window.webContents.send(Channel.MiniFocusAddress);
			break;
	}
	return true;
}

/** The bars' messages; each goes to the window whose bar sent it, from its own page only. */
export function registerMiniIpc(): void {
	const from = (event: IpcMainEvent): MiniWindow | undefined => {
		const mini = windows.get(event.sender);
		const frame = event.senderFrame;
		return mini && frame && frame.parent === null && page?.isAppFrame(frame.url) ? mini : undefined;
	};
	ipcMain.on(Channel.MiniNavigate, (event, input: unknown) => {
		if (typeof input === 'string' && input.length <= 8192) {
			from(event)?.navigate(input);
		}
	});
	ipcMain.on(Channel.MiniAction, (event, action: unknown) => {
		const actions: readonly unknown[] = ['back', 'forward', 'reload', 'stop', 'toTab', 'close', 'focusPage'];
		if (actions.includes(action)) {
			from(event)?.receive(action as MiniAction);
		}
	});
}
