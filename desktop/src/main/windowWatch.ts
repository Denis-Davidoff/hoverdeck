// The application window's own renderer, watched. When it goes (killed, crashed, out of memory)
// the window used to keep its last picture for good: nothing answered a click, nothing redrew on
// a resize, and pages opened meanwhile played where no one could see them — the renderer is what
// lays the pages out. Now the window is reloaded, which brings the workbench back with its pages
// (a reload keeps the live tabs: the restored layout finds them by id). A renderer that keeps
// going is reloaded at most `crashBudget.max` times a minute, then the user is asked.
//
// A renderer that stops answering is waited for `hangAskMs`, then a native question offers to
// reload the window (its renderer is ended first: a hung one cannot reload itself).
import { app, dialog, type BrowserWindow } from 'electron';
import { mayReloadAgain } from './crashBudget';
import { logEvent } from './diagnosticsLog';

const hangAskMs = 10_000;

export function watchAppWindow(window: BrowserWindow, quitting: () => boolean): void {
	const contents = window.webContents;
	const gone: number[] = [];
	let restarting = false;
	let hangTimer: NodeJS.Timeout | undefined;
	let hangQuestion: AbortController | undefined;

	const reload = (): void => {
		setTimeout(() => {
			if (!window.isDestroyed() && !contents.isDestroyed()) {
				logEvent(`window#${window.id} reload`);
				contents.reload();
			}
		}, 300);
	};

	contents.on('render-process-gone', (_event, details) => {
		logEvent(`window#${window.id} renderer gone reason=${details.reason} exitCode=${details.exitCode}`);
		clearHang();
		if (quitting() || window.isDestroyed()) {
			return;
		}
		if (restarting) {
			restarting = false;
			reload();
			return;
		}
		if (mayReloadAgain(gone, Date.now())) {
			reload();
			return;
		}
		void dialog
			.showMessageBox(window, {
				type: 'error',
				message: 'The HoverDeck window keeps stopping.',
				detail: `Its renderer ended (${details.reason}) several times in a minute.`,
				buttons: ['Reload Window', 'Quit HoverDeck'],
				defaultId: 0,
				cancelId: 0,
			})
			.then(({ response }) => {
				if (response === 1) {
					app.quit();
				} else {
					reload();
				}
			});
	});

	function clearHang(): void {
		if (hangTimer) {
			clearTimeout(hangTimer);
			hangTimer = undefined;
		}
		hangQuestion?.abort();
		hangQuestion = undefined;
	}

	contents.on('unresponsive', () => {
		logEvent(`window#${window.id} unresponsive`);
		if (hangTimer || hangQuestion) {
			return;
		}
		hangTimer = setTimeout(() => {
			hangTimer = undefined;
			if (window.isDestroyed() || quitting()) {
				return;
			}
			hangQuestion = new AbortController();
			void dialog
				.showMessageBox(window, {
					type: 'warning',
					message: 'HoverDeck is not responding.',
					detail: 'You can wait for it, or reload the window. Your pages stay open; text not yet saved in an editor may be lost.',
					buttons: ['Wait', 'Reload Window'],
					defaultId: 0,
					cancelId: 0,
					signal: hangQuestion.signal,
				})
				.then(({ response }) => {
					hangQuestion = undefined;
					if (response === 1 && !contents.isDestroyed()) {
						logEvent(`window#${window.id} reload asked while unresponsive`);
						restarting = true;
						contents.forcefullyCrashRenderer();
					}
				})
				.catch(() => {
					hangQuestion = undefined;
				});
		}, hangAskMs);
	});

	contents.on('responsive', () => {
		if (hangTimer || hangQuestion) {
			logEvent(`window#${window.id} responsive again`);
		}
		clearHang();
	});
}
