// Full screen, the pieces main owns (see "Full screen" in CLAUDE.md):
//   - a page's own full screen (a video's button, `requestFullscreen`) takes the whole window, not
//     only its panel — Electron makes the window full screen and leaves the view where it was;
//   - "Press Esc to exit full screen" over the page as it goes full screen, as Chrome says it, so
//     a page cannot pass itself off as the application or the system.
// The window's own full screen (⌃⌘F, the green button) is the system's and changes nothing in it.
import { WebContentsView, type BrowserWindow, type WebContents } from 'electron';

/** How long the hint stays, as Chrome's bubble does. */
const hintMs = 3500;

/**
 * Ends a page's own full screen. Run in an isolated world, so a page that replaced
 * `document.exitFullscreen` cannot keep itself over the application.
 */
export function exitPageFullScreen(contents: WebContents): void {
	if (contents.isDestroyed()) {
		return;
	}
	void contents.executeJavaScriptInIsolatedWorld(1999, [{ code: 'document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : undefined' }], true).catch(() => {});
}

/**
 * Takes a window out of full screen, asking again once if it is still there 1.5 s later: macOS
 * drops a request that lands while Electron is still settling a page's own full screen, or while
 * the window is not in front (seen in the checks).
 */
export function leaveFullScreen(window: BrowserWindow): void {
	if (window.isDestroyed() || !window.isFullScreen()) {
		return;
	}
	// Asked again only if it never left: a window that left and was taken full screen again in
	// the meantime is the user's doing, not this request's.
	let left = false;
	const onLeave = (): void => {
		left = true;
	};
	window.once('leave-full-screen', onLeave);
	window.setFullScreen(false);
	setTimeout(() => {
		if (window.isDestroyed()) {
			return;
		}
		window.off('leave-full-screen', onLeave);
		if (!left && window.isFullScreen()) {
			window.setFullScreen(false);
		}
	}, 1500);
}

/** A plain Esc press, no modifiers, not held down. */
export function isPlainEscape(input: Electron.Input): boolean {
	return input.key === 'Escape' && !input.isAutoRepeat && !input.shift && !input.control && !input.alt && !input.meta;
}

function escapeHtml(text: string): string {
	return text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

/** The site a page is on, for the hint: its host, or nothing for a page with none. */
export function siteOf(url: string): string {
	try {
		const parsed = new URL(url);
		return /^https?:$/.test(parsed.protocol) ? parsed.host : '';
	} catch {
		return '';
	}
}

/**
 * "Press Esc to exit full screen", over the top of the page for a few seconds. A view of its own
 * (HTML cannot be drawn over a page's view), a `data:` page with no script, in the default
 * session, which allows nothing.
 */
export class FullScreenHint {
	private view: WebContentsView | undefined;
	private owner: BrowserWindow | undefined;
	private timer: NodeJS.Timeout | undefined;
	/** The page in full screen, which keeps the keyboard while the hint is over it. */
	private page: WebContents | undefined;
	private readonly onResize = (): void => this.place();

	/**
	 * `page` keeps the keyboard: a view added to a window takes it on macOS (measured: the hint's
	 * page was the focused one, and once it went nothing was), and Esc pressed then reached no
	 * page — only Chromium's press-and-hold on the window ended the full screen.
	 */
	show(window: BrowserWindow, site: string, page?: WebContents): void {
		this.hide();
		if (window.isDestroyed()) {
			return;
		}
		const text = site ? `<b>${escapeHtml(site.slice(0, 80))}</b> is now full screen` : 'This page is now full screen';
		const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;display:flex;justify-content:center;align-items:flex-start;font:13px -apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;background:transparent">`
			+ `<div style="margin-top:6px;padding:9px 16px;border-radius:9px;background:rgba(32,33,36,.92);color:#fff;box-shadow:0 4px 18px rgba(0,0,0,.35);white-space:nowrap">`
			+ `${text} &nbsp;·&nbsp; Press <kbd style="font:inherit;padding:1px 6px;border:1px solid rgba(255,255,255,.45);border-radius:4px">Esc</kbd> to exit</div>`;
		const view = new WebContentsView({ webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
		view.setBackgroundColor('#00000000');
		window.contentView.addChildView(view);
		void view.webContents.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`).catch(() => {});
		this.view = view;
		this.owner = window;
		this.page = page;
		view.webContents.on('focus', () => this.givePageTheKeyboard());
		this.givePageTheKeyboard();
		window.on('resize', this.onResize);
		this.place();
		this.timer = setTimeout(() => this.hide(), hintMs);
	}

	/** Centred at the top; again when the window changes size. */
	place(): void {
		if (!this.view || !this.owner || this.owner.isDestroyed()) {
			return;
		}
		const [width] = this.owner.getContentSize();
		const hintWidth = Math.min(width, 560);
		this.view.setBounds({ x: Math.round((width - hintWidth) / 2), y: 18, width: hintWidth, height: 56 });
	}

	hide(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		const view = this.view;
		this.view = undefined;
		if (!view) {
			return;
		}
		const hadKeyboard = !view.webContents.isDestroyed() && view.webContents.isFocused();
		if (this.owner && !this.owner.isDestroyed()) {
			this.owner.off('resize', this.onResize);
			this.owner.contentView.removeChildView(view);
		}
		if (!view.webContents.isDestroyed()) {
			view.webContents.close();
		}
		if (hadKeyboard) {
			this.givePageTheKeyboard();
		}
		this.page = undefined;
	}

	private givePageTheKeyboard(): void {
		if (this.page && !this.page.isDestroyed() && this.owner && !this.owner.isDestroyed() && this.owner.isFocused()) {
			this.page.focus();
		}
	}
}
