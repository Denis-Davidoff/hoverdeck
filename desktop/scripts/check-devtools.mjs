// Scripted check of DevTools docked in a browser tab's panel.
//
//   npm run build && node scripts/check-devtools.mjs [screenshot-dir]
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = resolve(process.argv[2] ?? '.');
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><title>Inspect me</title><h1 id="target">Inspect me</h1>'));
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
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(500);
	const command = (name) => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const mouse = async (type, x, y) => ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
	const clickAt = async (expression) => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		await mouse('mousePressed', x, y);
		await mouse('mouseReleased', x, y);
		await sleep(150);
	};
	const rectOf = (selector) => ui.evaluate(`(() => { const e = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => e.offsetParent); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)]; })()`);
	const devtoolsTargets = async () => (await app.targets()).filter((t) => t.url.startsWith('devtools://'));
	// Not isDevToolsOpened(): it answers false for DevTools shown in a WebContents of our own
	// (setDevToolsWebContents). The page's devToolsWebContents is that WebContents.
	const opened = () => app.mainEval(`(() => { const w = process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL().startsWith(${JSON.stringify(base)})); const d = w && w.devToolsWebContents; return !!d && !d.isDestroyed() && d.getURL().startsWith('devtools://'); })()`);
	/** The bounds main gave each native view: [page, devtools]. */
	const viewBounds = () => app.mainEval(`(() => {
		const { BrowserWindow } = process.mainModule.require('electron');
		const views = BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible && v.getVisible() && !v.webContents.getURL().startsWith('data:'));
		return views.map(v => { const b = v.getBounds(); return [v.webContents.getURL().startsWith('devtools:') ? 'devtools' : 'page', b.x, b.y, b.width, b.height]; });
	})()`);

	await command('newBrowserTab');
	await sleep(400);
	await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(`${base}/`)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	await app.waitFor((t) => t.url.startsWith(base), 'the page');
	await sleep(500);

	check('the tab bar has a Developer Tools button', !!(await rectOf('.browser-button[title^="Developer Tools"]')));
	await clickAt(`[...document.querySelectorAll('.browser-button[title^="Developer Tools"]')].find(b => b.offsetParent)`);
	const tools = await until(devtoolsTargets, (list) => list.length === 1);
	const isOpen = await until(opened, (v) => v === true);
	check('the button opens DevTools for this page', tools.length === 1 && isOpen, `${tools.map((t) => t.url.slice(0, 40)).join()}, opened ${isOpen}`);
	check('docked in the panel, not in a window of their own', (await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().length`)) === 1);

	await sleep(800);
	const stage = await rectOf('.browser-stage');
	const pane = await rectOf('.browser-devtools-stage');
	const bounds = await until(viewBounds, (b) => b.length === 2);
	const page = bounds.find((b) => b[0] === 'page');
	const dev = bounds.find((b) => b[0] === 'devtools');
	check('the page fills its area and DevTools theirs', !!page && !!dev && page.slice(1).join() === stage.join() && dev.slice(1).join() === pane.join(), `stage ${stage} page ${page}; pane ${pane} devtools ${dev}`);
	check('the two do not overlap', page[2] + page[4] <= dev[2], `page ends ${page[2] + page[4]}, devtools start ${dev[2]}`);
	check('the DevTools button shows it is on', await ui.evaluate(`[...document.querySelectorAll('.browser-button.active')].some(b => b.title.startsWith('Developer Tools'))`));
	writeFileSync(join(shots, 'devtools-ui.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	const frontend = await connect(tools[0]);
	writeFileSync(join(shots, 'devtools-frontend.png'), Buffer.from((await frontend.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	frontend.close();

	// The splitter, dragged with the mouse.
	const split = await rectOf('.browser-splitter');
	const sx = split[0] + split[2] / 2;
	const sy = split[1] + split[3] / 2;
	await mouse('mousePressed', sx, sy);
	for (let step = 1; step <= 5; step++) {
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sx, y: sy - step * 30, button: 'left', buttons: 1 });
		await sleep(30);
	}
	await mouse('mouseReleased', sx, sy - 150);
	await sleep(400);
	const paneAfter = await rectOf('.browser-devtools-stage');
	check('dragging the splitter up makes DevTools taller', Math.abs(paneAfter[3] - pane[3] - 150) <= 3, `${pane[3]} → ${paneAfter[3]}`);
	const afterDrag = await until(viewBounds, (b) => b.length === 2);
	check('both views are shown again after the drag, at their new sizes', afterDrag.find((b) => b[0] === 'devtools')?.[4] === paneAfter[3], JSON.stringify(afterDrag));

	// Dock to the right.
	await clickAt(`[...document.querySelectorAll('.browser-devtools-head .browser-button')].find(b => b.title === 'Dock to the right')`);
	await sleep(400);
	const right = await until(viewBounds, (b) => b.length === 2 && b[0][1] !== b[1][1]);
	const rp = right.find((b) => b[0] === 'page');
	const rd = right.find((b) => b[0] === 'devtools');
	check('docked to the right, DevTools sit beside the page', rp[1] + rp[3] <= rd[1] && rp[2] + rp[4] === rd[2] + rd[4], JSON.stringify(right));
	await clickAt(`[...document.querySelectorAll('.browser-devtools-head .browser-button')].find(b => b.title === 'Dock to the bottom')`);

	// Close, then open again: each opening needs a WebContents that has never navigated.
	await clickAt(`[...document.querySelectorAll('.browser-devtools-head .browser-button')].find(b => b.title === 'Close Developer Tools')`);
	check('Close closes them', (await until(devtoolsTargets, (l) => l.length === 0)).length === 0 && !(await until(opened, (v) => v === false)));
	const full = await until(viewBounds, (b) => b.length === 1);
	check('and the page takes the whole area back', full.length === 1 && full[0].slice(1).join() === (await rectOf('.browser-stage')).join(), JSON.stringify(full));
	await command('devtools');
	check('Cmd+Alt+I opens them again', (await until(devtoolsTargets, (l) => l.length === 1)).length === 1 && (await until(opened, (v) => v === true)));
	await command('devtools');
	check('and closes them', (await until(devtoolsTargets, (l) => l.length === 0)).length === 0);

	await command('devtools');
	await until(devtoolsTargets, (l) => l.length === 1);
	await command('closeTab');
	check('closing the tab closes its DevTools', (await until(devtoolsTargets, (l) => l.length === 0)).length === 0);

	const errors = ui.logs.filter((l) => /error|exception/i.test(l));
	check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	process.exitCode = 1;
} finally {
	app.close();
	server.close();
}
