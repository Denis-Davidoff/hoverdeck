// Scripted check of HTML drawn over browser tabs (step 4): a menu or a notification over a
// page hides only the pages it covers, behind their pictures, and gives them back.
//
//   npm run build && node scripts/check-overlays.mjs [screenshot-dir]
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = resolve(process.argv[2] ?? '.');
const pages = {
	'/a': '<!doctype html><meta charset="utf-8"><title>Left page</title><body style="background:#2a6"><h1>Left</h1>',
	'/b': '<!doctype html><meta charset="utf-8"><title>Right page</title><body style="background:#36c"><h1>Right</h1>',
};
const server = createServer((req, res) => {
	const page = pages[new URL(req.url, 'http://x').pathname];
	res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '');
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
const until = async (read, ok, ms = 5000) => {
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
	const electron = `process.mainModule.require('electron')`;
	// The real clipboard is left alone: what main would write is recorded instead.
	await app.mainEval(`(() => { const c = ${electron}.clipboard; globalThis.__copied = []; c.writeText = (text) => { globalThis.__copied.push(text); }; })()`);
	const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const mouse = (type, x, y, button = 'left') => ui.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
	const centre = (expression) => ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
	const clickAt = async (expression, button = 'left') => {
		const [x, y] = await centre(expression);
		await mouse('mousePressed', x, y, button);
		await mouse('mouseReleased', x, y, button);
		await sleep(150);
	};
	const key = async (key, code = key, keyCode = 0) => {
		// Enter carries its character: a button is pressed by the keypress, not the keydown.
		await ui.send('Input.dispatchKeyEvent', key === 'Enter' ? { type: 'keyDown', key, code, text: '\r', windowsVirtualKeyCode: keyCode } : { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode });
		await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
		await sleep(100);
	};
	const open = async (path) => {
		await command('newBrowserTab');
		await sleep(400);
		await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(base + path)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		await app.waitFor((t) => t.url === base + path, path);
		await sleep(500);
	};
	/** The pages main is showing, by path. */
	const shown = () => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible() && v.webContents.getURL() && !v.webContents.getURL().startsWith('data:')).map(v => new URL(v.webContents.getURL()).pathname).sort().join(',')`);
	const panel = (path) => `[...document.querySelectorAll('.browser')].find(p => p.querySelector('.browser-address').value.endsWith(${JSON.stringify(path)}))`;
	const more = (path) => `${panel(path)}.querySelector('.browser-button[aria-label="More actions"]')`;
	const menuItem = (label) => `[...document.querySelectorAll('.menu .menu-item')].find(i => i.querySelector('.menu-label').textContent.startsWith(${JSON.stringify(label)}))`;
	const picture = (path) => ui.evaluate(`(() => { const s = ${panel(path)}.querySelector('.browser-stage .browser-shot'); return !s.hidden && s.src.startsWith('data:image/'); })()`);
	const pageZoom = () => app.mainEval(`${electron}.webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/a`)}).getZoomFactor()`);

	await open('/a');
	check('the page is shown', (await shown()) === '/a');

	// A menu over the page.
	await clickAt(more('/a'));
	check('More actions opens a menu', await ui.evaluate(`!!document.querySelector('.menu[role=menu]')`));
	check('the page under it is hidden', (await until(shown, (s) => s === '')) === '');
	const pictured = await until(() => picture('/a'), (v) => v === true);
	const debug = await ui.evaluate(`(() => { const s = ${panel('/a')}.querySelector('.browser-stage .browser-shot'); return JSON.stringify({ hidden: s.hidden, src: (s.getAttribute('src') ?? '').slice(0, 30), obscured: s.parentElement.className }); })()`);
	const capture = await app.mainEval(`${electron}.webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/a`)}).capturePage().then(i => i.isEmpty() ? 'empty' : i.getSize().width + 'x' + i.getSize().height)`);
	check('and its picture is shown in its place', pictured, `${debug} capture now: ${capture}`);
	writeFileSync(join(shots, 'overlay-menu.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	await key('Escape', 'Escape', 27);
	check('Escape closes it', await ui.evaluate(`!document.querySelector('.menu')`));
	check('the page comes back', (await until(shown, (s) => s === '/a')) === '/a');
	check('and the picture goes', !(await picture('/a')));
	check('focus returns to the button', await ui.evaluate(`document.activeElement === ${more('/a')}`));

	// Keyboard: Enter opens it on its first item, arrows move, Enter runs.
	await key('Enter', 'Enter', 13);
	check('Enter on the button opens the menu at its first item', await ui.evaluate(`document.activeElement === ${menuItem('Find')}`));
	await key('ArrowDown', 'ArrowDown', 40);
	check('ArrowDown skips the separator', await ui.evaluate(`document.activeElement === ${menuItem('Zoom In')}`));
	await key('Enter', 'Enter', 13);
	check('Enter runs the item', Math.abs((await until(pageZoom, (z) => z > 1)) - 1.1) < 0.001);
	await clickAt(more('/a'));
	check('a disabled item says so, an enabled one shows the zoom', await ui.evaluate(`${menuItem('Actual Size')}.querySelector('.menu-label').textContent === 'Actual Size (now 110%)' && ${menuItem('Actual Size')}.getAttribute('aria-disabled') === null`));
	await clickAt(menuItem('Actual Size'));
	check('a click runs an item and closes the menu', (await until(pageZoom, (z) => z === 1)) === 1 && (await ui.evaluate(`!document.querySelector('.menu')`)));

	// Copy Address: confirmed under the address bar, never in a notification.
	await clickAt(more('/a'));
	await clickAt(menuItem('Copy Address'));
	check('Copy Address puts the address on the clipboard', (await app.mainEval(`globalThis.__copied.at(-1)`)) === `${base}/a`);
	check('and says so under the address bar', (await ui.evaluate(`${panel('/a')}.querySelector('.browser-hint').textContent`)) === 'Address copied.' && (await ui.evaluate(`!document.querySelector('.toast')`)));

	// Two groups: a menu over one leaves the other running.
	await open('/b');
	await clickAt(`[...document.querySelectorAll('.icon-tab')].find(t => t.textContent.includes('Right page'))`, 'right');
	check('a right click on a tab opens its menu', await ui.evaluate(`!!${menuItem('Split Right')}`));
	await clickAt(menuItem('Split Right'));
	check('Split Right puts the tab in a group of its own', (await until(() => ui.evaluate(`document.querySelectorAll('.dv-groupview').length`), (n) => n === 2)) === 2);
	check('both pages are shown side by side', (await until(shown, (s) => s === '/a,/b')) === '/a,/b');
	await clickAt(more('/a'));
	const leftOnly = await until(shown, (s) => s === '/b');
	const geometry = await ui.evaluate(`JSON.stringify({ menu: document.querySelector('.menu')?.getBoundingClientRect(), a: ${panel('/a')}.querySelector('.browser-stage').getBoundingClientRect(), b: ${panel('/b')}.querySelector('.browser-stage').getBoundingClientRect() })`);
	check('a menu over the left page hides only the left page', leftOnly === '/b', `${leftOnly} ${geometry}`);
	await clickAt(`${panel('/b')}.querySelector('.browser-address')`);
	check('a press elsewhere closes it, and both pages are back', (await ui.evaluate(`!document.querySelector('.menu')`)) && (await until(shown, (s) => s === '/a,/b')) === '/a,/b');

	// A notification: a refusal from "Open in Default Browser". The system browser is
	// replaced first, so the check opens nothing.
	await app.mainEval(`${electron}.shell.openExternal = async () => { throw new Error('refused in the check'); }`);
	await clickAt(more('/b'));
	await clickAt(menuItem('Open in Default Browser'));
	const toast = await until(() => ui.evaluate(`document.querySelector('.toast')?.textContent ?? ''`), (t) => t !== '');
	check('a refusal is a notification', toast.includes('The default browser could not be opened.'), toast);
	check('it hides only the page it covers', (await until(shown, (s) => s === '/a')) === '/a');
	await sleep(1500);
	check('the covered page says it is paused', await ui.evaluate(`getComputedStyle(${panel('/b')}.querySelector('.browser-stage'), '::after').opacity === '1'`));
	writeFileSync(join(shots, 'overlay-toast.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	const [sx, sy] = await centre(`${panel('/b')}.querySelector('.browser-stage')`);
	await mouse('mousePressed', sx, sy);
	await mouse('mouseReleased', sx, sy);
	check('a click on the picture closes the notification', (await until(() => ui.evaluate(`!document.querySelector('.toast')`), (v) => v === true)) === true);
	check('and gives the page back', (await until(shown, (s) => s === '/a,/b')) === '/a,/b');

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
