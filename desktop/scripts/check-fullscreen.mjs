// Scripted check of full screen: the window's own (the workbench stays as it is, Esc is the
// page's) and a page's own (`requestFullscreen`: the whole window, the hint, the keyboard kept,
// Esc, a tab switch, the window leaving full screen, a page that refuses to leave, a page in a
// mini window, its tab closed).
//
// The window really goes full screen, so on macOS it takes the screen to a Space of its own a few
// times while this runs.
//
//   npm run build && node scripts/check-fullscreen.mjs
import { createServer } from 'node:http';
import { connect, launch, sleep } from './cdp.mjs';

const page = (title, color) => `<!doctype html><title>${title}</title><body style="margin:0;background:${color};font:20px sans-serif"><h1>${title}</h1>`;
const pages = { '/a': page('Page A', '#cfe8ff'), '/b': page('Page B', '#ffe3c7'), '/c': page('Page C', '#d9f7d0') };
const server = createServer((req, res) => {
	const body = pages[new URL(req.url, 'http://x').pathname];
	res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) {
		failed = true;
		throw new Error(name);
	}
};
const until = async (read, ok, ms = 8000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(100);
		value = await read();
	}
	return value;
};

const app = await launch();
const E = `process.mainModule.require('electron')`;
const W = `${E}.BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('hoverdeck://'))`;
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(600);
	const command = (name) => app.mainEval(`(${W}.webContents.send('app:command', ${JSON.stringify(name)}), 1)`);
	const isFull = () => app.mainEval(`${W}.isFullScreen()`);
	const body = (cls) => ui.evaluate(`document.body.classList.contains(${JSON.stringify(cls)})`);
	const shown = (selector) => ui.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return !!e && getComputedStyle(e).display !== 'none' && e.getBoundingClientRect().width > 0; })()`);
	/** The view of the tab showing `url`, in whichever window holds it: its bounds and whether it is shown. */
	const view = (url) => app.mainEval(`(() => {
		for (const w of ${E}.BrowserWindow.getAllWindows()) {
			const v = w.contentView.children.find(c => c.webContents && !c.webContents.isDestroyed() && c.webContents.getURL() === ${JSON.stringify(url)});
			if (v) return JSON.stringify({ ...v.getBounds(), visible: v.getVisible(), size: w.getContentSize() });
		}
		return 'null';
	})()`).then(JSON.parse);
	const fills = (v) => !!v && v.visible && v.x === 0 && v.y === 0 && v.width === v.size[0] && v.height === v.size[1];
	// The focused webContents: a real key goes there (`sendInputEvent` goes to the page named).
	const focusedUrl = () => app.mainEval(`(() => { const f = ${E}.webContents.getFocusedWebContents(); return f ? f.getURL() : ''; })()`);
	// By its words: the back/forward picture's parked view is a `data:` page too.
	const hint = () => app.mainEval(`${W}.contentView.children.some(c => c.webContents && !c.webContents.isDestroyed() && /^data:text\\/html.*full%20screen/.test(c.webContents.getURL()))`);
	const openTab = async (url) => {
		await command('newBrowserTab');
		await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(url)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		const target = await app.waitFor((t) => t.url === url, url).catch(async (error) => {
			console.log('  debug', await ui.evaluate(`document.activeElement?.className + ' | ' + document.hasFocus() + ' | ' + !!document.querySelector('.launcher')`), JSON.stringify((await app.targets()).map((t) => t.url)));
			throw error;
		});
		await sleep(400);
		return connect(target, { quiet: true });
	};
	const key = async (key, code, keyCode, modifiers = 0) => {
		await ui.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers });
		await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
		await sleep(120);
	};
	const requestFull = (target) => target.send('Runtime.evaluate', { expression: 'document.documentElement.requestFullscreen().then(() => "ok", (e) => String(e))', userGesture: true, awaitPromise: true });
	const pageFull = (target) => target.evaluate('!!document.fullscreenElement');
	/** A real Escape, through Chromium's input path (CDP's Input.dispatchKeyEvent goes around it). */
	const escapeIn = (url) => app.mainEval(`(() => { const wc = ${E}.webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(url)}); wc.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' }); return 1; })()`);
	/** The window full screen again, brought forward first (macOS refuses an application behind others). */
	const enterFull = async () => {
		for (let attempt = 0; attempt < 4 && !(await isFull()); attempt++) {
			await app.mainEval(`(${E}.app.focus({ steal: true }), ${W}.show(), ${W}.focus(), 1)`);
			await sleep(attempt * 700);
			await ui.evaluate(`window.hoverdeck.fullScreen.toggle(true)`);
			await until(isFull, (v) => v, 4000);
		}
		await sleep(300);
	};
	const leaveWindowFull = async () => {
		await app.mainEval(`(${W}.setFullScreen(false), 1)`);
		await until(isFull, (v) => !v, 6000);
		await sleep(400);
	};

	const pageA = await openTab(`${base}/a`);
	const pageB = await openTab(`${base}/b`);
	// Two groups: B split to the right of A.
	await command('commandPalette');
	await ui.send('Input.insertText', { text: 'split tab right' });
	await sleep(200);
	await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
	await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
	check('the workbench is split in two groups', await until(() => ui.evaluate(`document.querySelectorAll('.dv-groupview').length`), (n) => n === 2) === 2);
	// The split settled: B in the right half.
	await sleep(600);
	const before = await until(() => view(`${base}/b`), (v) => v.visible && v.x > v.size[0] / 3);

	// --- The window's own full screen: the workbench stays as it is. ---
	// macOS can refuse a window of an application that is not in front (the checks run behind
	// the developer's own): `enterFull` brings it forward and asks again.
	const parts = ['.titlebar', '.sidebar', '.chat-aside'];
	const shownBefore = await Promise.all(parts.map(shown));
	const barsBefore = await ui.evaluate(`document.querySelectorAll('.browser-bar, .dv-tabs-and-actions-container').length`);
	await enterFull();
	check('View: Toggle Full Screen takes the window full screen', await until(isFull, (v) => v, 6000));
	check('the renderer is told', await until(() => body('window-full-screen'), (v) => v, 3000));
	const shownFull = await Promise.all(parts.map(shown));
	check('the title bar, sidebar and chat stay as they were', JSON.stringify(shownFull) === JSON.stringify(shownBefore) && shownFull[0], JSON.stringify([shownBefore, shownFull]));
	check('and so do the address bars and tab strips', (await ui.evaluate(`document.querySelectorAll('.browser-bar, .dv-tabs-and-actions-container').length`)) === barsBefore);
	const inset = await ui.evaluate(`getComputedStyle(document.body).getPropertyValue('--titlebar-inset').trim()`);
	check('the title bar gives up the room of the hidden traffic lights', process.platform !== 'darwin' || inset === '8px', inset);
	const splitFull = await until(() => view(`${base}/b`), (v) => v.visible && v.x > v.size[0] / 3);
	check('the split stays: page B in its half, page A shown too', splitFull.visible && !fills(splitFull) && (await view(`${base}/a`)).visible, JSON.stringify(splitFull));
	await sleep(700);
	const saved = await ui.evaluate(`Object.keys(localStorage).filter(k => k.startsWith('hoverdeck.layout:')).map(k => JSON.parse(localStorage.getItem(k))).some(l => l?.grid?.maximizedNode)`);
	check('no group is maximized for it', !saved && !(await ui.evaluate(`!!document.querySelector('.dv-groupview') && document.querySelectorAll('.dv-groupview').length !== 2`)));

	// Esc is the page's and the workbench's: the window's full screen is left like any macOS one.
	await pageA.evaluate(`window.__keys = []; addEventListener('keydown', (e) => __keys.push(e.key)); 1`);
	await escapeIn(`${base}/a`);
	check('Esc in a page reaches the page', (await until(() => pageA.evaluate('__keys.join()'), (v) => v === 'Escape', 2000)) === 'Escape');
	await sleep(800);
	check('and the window stays full screen', await isFull());
	await app.mainEval(`(${W}.webContents.focus(), 1)`);
	await ui.evaluate(`document.activeElement?.blur(), 1`);
	await key('Escape', 'Escape', 27);
	await sleep(800);
	check('Esc in the workbench leaves it full screen too', await isFull());

	// --- A page's own full screen inside the window's: the page alone, then the window as it was. ---
	await requestFull(pageA);
	const inside = [await until(() => pageFull(pageA), (v) => v), await isFull()];
	check('a page\'s own full screen keeps the window full screen', inside[0] && inside[1], JSON.stringify(inside));
	const insideView = await until(() => view(`${base}/a`), fills, 4000);
	check('and the page takes the whole window', fills(insideView), JSON.stringify(insideView));
	await escapeIn(`${base}/a`);
	check('Esc ends the page\'s, the window stays full screen', await until(() => pageFull(pageA), (v) => !v) === false && await isFull());
	const backInPanel = await until(() => view(`${base}/a`), (v) => v.visible && !fills(v));
	check('with the page back in its panel', backInPanel.visible && !fills(backInPanel), JSON.stringify(backInPanel));
	await requestFull(pageA);
	await until(() => pageFull(pageA), (v) => v);
	await pageA.evaluate('document.exitFullscreen()');
	check('the page leaving it itself (its own button, exitFullscreen) leaves the window full screen', await until(() => pageFull(pageA), (v) => !v) === false && await isFull());
	await sleep(400);

	// The window leaves full screen while a page has it, and the page would rather not leave.
	await pageA.evaluate(`Document.prototype.exitFullscreen = () => Promise.resolve(); document.exitFullscreen = () => Promise.resolve(); 1`);
	await requestFull(pageA);
	await until(() => pageFull(pageA), (v) => v);
	await leaveWindowFull();
	check('leaving full screen ends a page\'s own, even one that refuses', await until(() => pageFull(pageA), (v) => !v) === false);
	check('and the workbench is as it was', !(await until(() => body('window-full-screen'), (v) => !v, 3000)) && await shown('.titlebar') && (await ui.evaluate(`document.querySelectorAll('.dv-groupview').length`)) === 2);
	const restored = await until(() => view(`${base}/b`), (v) => v.visible && v.x === before.x && v.width === before.width);
	check('the split pages are where they were', restored.x === before.x && restored.width === before.width, JSON.stringify([before, restored]));
	await pageA.evaluate('location.reload()');
	await sleep(800);
	const pageA2 = await connect(await app.waitFor((t) => t.url === `${base}/a`, 'page A again'), { quiet: true });

	// --- A page's own full screen from a window that is not: the whole window, not the panel. ---
	await requestFull(pageA2);
	const whole = await until(() => view(`${base}/a`), fills, 6000);
	check('a page\'s own full screen takes the whole window, not its panel', fills(whole), JSON.stringify(whole));
	check('"Press Esc to exit full screen" is shown over it once the window is full screen', await until(hint, (v) => v, 5000));
	check('the page keeps the keyboard under the hint (a real Esc reaches it)', await focusedUrl() === `${base}/a`, await focusedUrl());
	check('and goes after a few seconds', await until(hint, (v) => !v, 6000) === false);
	check('and the page still has the keyboard after it', await focusedUrl() === `${base}/a`, await focusedUrl());
	await escapeIn(`${base}/a`);
	check('Esc ends it, and the window leaves full screen with it', await until(isFull, (v) => !v, 6000) === false && !(await pageFull(pageA2)));
	check('the page is back in its panel', await until(() => view(`${base}/a`), (v) => v.visible && !fills(v) && v.width < v.size[0]));

	// A tab brought forward ends the page's full screen: it would hide the tab now in front.
	await requestFull(pageA2);
	await until(() => pageFull(pageA2), (v) => v);
	await until(isFull, (v) => v, 6000);
	await app.mainEval(`(${W}.webContents.send('browser:focused', ${JSON.stringify(await ui.evaluate(`[...document.querySelectorAll('.browser[data-tab]')].map(e => e.dataset.tab)[1]`))}), 1)`);
	check('bringing another tab forward ends a page\'s full screen', await until(() => pageFull(pageA2), (v) => !v) === false);
	await until(isFull, (v) => !v, 6000);

	// --- A page in a mini window. ---
	const pageC = await openTab(`${base}/c`);
	const [tx, ty] = await until(() => ui.evaluate(`(() => { const t = [...document.querySelectorAll('.dv-tab')].find(t => t.textContent.includes('Page C')); if (!t) return null; const r = t.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`), (v) => !!v);
	for (const type of ['mousePressed', 'mouseReleased']) {
		await ui.send('Input.dispatchMouseEvent', { type, x: tx, y: ty, button: 'right', clickCount: 1 });
	}
	await sleep(300);
	await ui.evaluate(`[...document.querySelectorAll('.menu-item')].find(i => i.textContent.includes('Open in Mini Window')).click()`);
	check('Open in Mini Window moves it out', await until(() => app.mainEval(`${E}.BrowserWindow.getAllWindows().length`), (n) => n === 2) === 2);
	await sleep(1200);
	const inMini = await view(`${base}/c`);
	check('the page sits under the mini window\'s bar', inMini.y === 40, JSON.stringify(inMini));
	await requestFull(pageC);
	const miniFull = await until(() => view(`${base}/c`), fills, 6000);
	check('its own full screen takes the mini window whole, bar included', fills(miniFull), JSON.stringify(miniFull));
	await escapeIn(`${base}/c`);
	check('and Esc puts the bar back', (await until(() => view(`${base}/c`), (v) => v.y === 40, 6000)).y === 40);

	// A tab closed while its page has the screen: the window does not stay full screen for it.
	// The mini window goes (its tab with it), and the main window comes forward again.
	await until(() => app.mainEval(`${E}.BrowserWindow.getAllWindows().some(w => w.isFullScreen())`), (v) => !v, 6000);
	await app.mainEval(`(${E}.BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().includes('mini.html')).forEach(w => w.close()), 1)`);
	await sleep(800);
	await app.mainEval(`(${E}.app.focus({ steal: true }), ${W}.focus(), 1)`);
	await until(() => ui.evaluate('document.hasFocus()'), (v) => v, 4000);
	const pageD = await openTab(`${base}/a?d`);
	await requestFull(pageD);
	await until(isFull, (v) => v, 6000);
	check('a page in a new tab goes full screen', await pageFull(pageD));
	await command('closeTab');
	check('closing its tab takes the window out of full screen', await until(isFull, (v) => !v, 6000) === false);
	check('and the renderer is told', await until(() => body('window-full-screen'), (v) => !v, 3000) === false);

	const errors = ui.logs.filter((l) => /error|exception/i.test(l));
	check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	process.exitCode = 1;
} finally {
	await app.mainEval(`(${E}.BrowserWindow.getAllWindows().forEach(w => w.isFullScreen() && w.setFullScreen(false)), 1)`).catch(() => {});
	await app.close();
	server.close();
}
