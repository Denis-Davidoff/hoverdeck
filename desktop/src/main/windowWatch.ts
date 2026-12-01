// The application window's own renderer, watched. When it goes (killed, crashed, out of memory)
// the window used to keep its last picture for good: nothing answered a click, nothing redrew on
// a resize, and pages opened meanwhile played where no one could see them — the renderer is what
// lays the pages out. Now the window is reloaded, which brings the workbench back with its pages
// (a reload keeps the live tabs: the restored layout finds them by id). A renderer that keeps
// going is reloaded at most `crashBudget.max` times a minute, then the user is asked.
//
// A renderer that stops answering is waited for `hangAskMs`, then a native question offers to
// reload the window (its renderer is ended first: a hung one cannot reload itself).
//
// A window can also freeze with every process alive and answering: the renderer runs, but no
// frame reaches the screen (reported after idle and sleep, with nothing gone in the log). So while
// the window is focused — and only then: an occluded window gets no frames by design — it is
// asked for one `requestAnimationFrame`. None within `frameWaitMs` is a stuck picture, and the
// window is brought back step by step: invalidate, a new GPU process, a reload of the window.
import { app, dialog, powerMonitor, screen, webContents as allContents, type BrowserWindow } from 'electron';
import { mayReloadAgain } from './crashBudget';
import { logEvent } from './diagnosticsLog';

const hangAskMs = 10_000;
/** How long a focused window may take to draw one frame before it counts as stuck. */
const frameWaitMs = 2_500;
/** How often a focused window is asked for a frame. */
const frameEveryMs = 30_000;
/** The GPU process is restarted at most once in this long, by any window. */
const gpuRestartEveryMs = 10 * 60_000;
let lastGpuRestart = 0;

/**
 * Answers whether the window's renderer produced a frame; `undefined` when it could not be asked, or
 * when no frame was due. Two answers are not a stuck picture and must not lead to a reload:
 * - a page Chromium reports hidden: a window occluded by a sleeping display, a locked screen or
 *   another window gets no frames by design, while `isFocused()` and `isVisible()` stay true;
 * - a timer that fired late: the renderer was busy in a long task, so the frame was not missed but
 *   not yet due.
 */
async function drewFrame(window: BrowserWindow): Promise<boolean | undefined> {
	// A closed window's `webContents` getter throws ("Object has been destroyed"), so ask first.
	if (window.isDestroyed()) {
		return undefined;
	}
	const contents = window.webContents;
	if (contents.isDestroyed() || contents.isLoading() || contents.isCrashed()) {
		return undefined;
	}
	const probe = `new Promise((done) => {
		if (document.visibilityState !== 'visible') { done('hidden'); return; }
		const started = performance.now();
		requestAnimationFrame(() => done(true));
		setTimeout(() => done(document.visibilityState !== 'visible' ? 'hidden' : performance.now() - started > ${frameWaitMs + 1_000} ? 'busy' : false), ${frameWaitMs});
	})`;
	const asked = contents.executeJavaScript(probe, false).then((value) => value === true ? true : value === false ? false : undefined, () => undefined);
	// A renderer that does not answer at all is the hang path's to report, not this one's.
	let timer: NodeJS.Timeout | undefined;
	const silent = new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), frameWaitMs + 2_000); });
	try {
		return await Promise.race([asked, silent]);
	} finally {
		clearTimeout(timer);
	}
}

function invalidateAll(): void {
	for (const contents of allContents.getAllWebContents()) {
		if (!contents.isDestroyed()) {
			contents.invalidate();
		}
	}
}

/** Ends the GPU process so that Chromium starts a new one; answers whether one was ended. */
function restartGpu(): boolean {
	const gpu = app.getAppMetrics().find((metric) => metric.type === 'GPU');
	if (!gpu) {
		return false;
	}
	try {
		process.kill(gpu.pid);
		return true;
	} catch {
		return false;
	}
}

function watchFrames(window: BrowserWindow, quitting: () => boolean): void {
	let checking = false;
	let pending: NodeJS.Timeout | undefined;
	let lastReload = 0;
	// Between a lock or a suspend and its end nothing is drawn by design; a check there would read
	// every missing frame as a fault and reload the window (its terminals and unsaved text with it).
	let asleep = false;

	// A check run keeps drawing occluded windows (index.ts), so there an unfocused one must draw too.
	const drawsUnfocused = process.env['HOVERDECK_CHECK'] === '1';
	const shouldCheck = (): boolean =>
		!quitting() && !asleep && !window.isDestroyed() && window.isVisible() && !window.isMinimized() && (window.isFocused() || drawsUnfocused);

	const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

	const check = async (why: string): Promise<void> => {
		if (checking || !shouldCheck()) {
			return;
		}
		checking = true;
		try {
			if ((await drewFrame(window)) !== false || !shouldCheck()) {
				return;
			}
			logEvent(`window#${window.id} no frame (${why}); invalidating`);
			invalidateAll();
			await wait(500);
			if ((await drewFrame(window)) !== false || !shouldCheck()) {
				logEvent(`window#${window.id} frames back after invalidate`);
				return;
			}
			const now = Date.now();
			if (now - lastGpuRestart > gpuRestartEveryMs && restartGpu()) {
				lastGpuRestart = now;
				logEvent(`window#${window.id} still no frame; GPU process restarted`);
				await wait(3_000);
				invalidateAll();
				if ((await drewFrame(window)) !== false || !shouldCheck()) {
					logEvent(`window#${window.id} frames back after GPU restart`);
					return;
				}
			}
			if (now - lastReload > gpuRestartEveryMs && !window.isDestroyed() && !window.webContents.isDestroyed()) {
				lastReload = now;
				logEvent(`window#${window.id} still no frame; reloading the window`);
				window.webContents.reload();
			} else {
				logEvent(`window#${window.id} still no frame; recovery already tried recently`);
			}
		} finally {
			checking = false;
		}
	};

	const soon = (why: string, delay: number): void => {
		if (pending) {
			clearTimeout(pending);
		}
		pending = setTimeout(() => {
			pending = undefined;
			void check(why);
		}, delay);
	};

	const onFocus = (): void => soon('focus', 1_000);
	const onPower = (): void => {
		asleep = false;
		soon('wake', 2_000);
	};
	const onSleep = (): void => {
		asleep = true;
		if (pending) {
			clearTimeout(pending);
			pending = undefined;
		}
	};
	const onDisplay = (): void => soon('display', 2_000);
	window.on('focus', onFocus);
	window.on('show', onFocus);
	window.on('restore', onFocus);
	powerMonitor.on('resume', onPower);
	powerMonitor.on('unlock-screen', onPower);
	powerMonitor.on('lock-screen', onSleep);
	powerMonitor.on('suspend', onSleep);
	screen.on('display-added', onDisplay);
	screen.on('display-removed', onDisplay);
	screen.on('display-metrics-changed', onDisplay);
	const timer = setInterval(() => void check('periodic'), frameEveryMs);
	window.on('closed', () => {
		clearInterval(timer);
		if (pending) {
			clearTimeout(pending);
		}
		powerMonitor.off('resume', onPower);
		powerMonitor.off('unlock-screen', onPower);
		powerMonitor.off('lock-screen', onSleep);
		powerMonitor.off('suspend', onSleep);
		screen.off('display-added', onDisplay);
		screen.off('display-removed', onDisplay);
		screen.off('display-metrics-changed', onDisplay);
	});
}

export function watchAppWindow(window: BrowserWindow, quitting: () => boolean): void {
	watchFrames(window, quitting);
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
