// The main half of the two-finger history swipe (preload/swipe.ts): the trackpad settings the
// page-side script needs, and the navigation it asks for. The macOS defaults are read, not
// assumed — "Swipe between pages" with two fingers (`AppleEnableSwipeNavigateWithScrolls`) and
// natural scrolling (`com.apple.swipescrolldirection`) — and both are on when unset, as in the
// system. A string read is used because a boolean read answers `false` for a key never written.
//
// Browser tabs only (and their mini windows, which are tabs): the preload is registered on the
// tabs' session, so the chat, terminals and editors never get it. Three-finger "Swipe between
// pages" (the window's `swipe` event) is not handled: it fires wherever the pointer is, over the
// chat as well.
import { ipcMain, systemPreferences, type Session } from 'electron';
import { historyStep } from './browserTabs';

const lastNavigation = new WeakMap<Electron.WebContents, number>();

function systemDefault(key: string): boolean {
	if (process.platform !== 'darwin') {
		return true;
	}
	try {
		return systemPreferences.getUserDefault(key, 'string') !== '0';
	} catch {
		return true;
	}
}

export function startSwipeNavigation(tabsSession: () => Session, preloadPath: string): void {
	if (process.platform !== 'darwin') {
		return;
	}
	const session = tabsSession();
	session.registerPreloadScript({ id: 'hoverdeck-swipe', type: 'frame', filePath: preloadPath });
	ipcMain.on('hoverdeck-swipe:config', (event) => {
		event.returnValue = event.sender.session === session
			? { enabled: systemDefault('AppleEnableSwipeNavigateWithScrolls'), natural: systemDefault('com.apple.swipescrolldirection') }
			: { enabled: false, natural: true };
	});
	ipcMain.on('hoverdeck-swipe:navigate', (event, direction: unknown) => {
		const wc = event.sender;
		if (wc.session !== session || (direction !== 'back' && direction !== 'forward')) {
			return;
		}
		// One step per gesture, even when several frames of the page report it.
		const now = Date.now();
		if (now - (lastNavigation.get(wc) ?? 0) < 700) {
			return;
		}
		const history = wc.navigationHistory;
		if (direction === 'back' ? history.canGoBack() : history.canGoForward()) {
			lastNavigation.set(wc, now);
			historyStep(wc, direction === 'back' ? -1 : 1);
		}
	});
}
