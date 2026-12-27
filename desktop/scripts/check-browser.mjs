// Scripted check of browser tabs (step 2) against the built application and a loopback
// test server. Prints one line per check and exits 1 on the first failure.
//
//   npm run build && node scripts/check-browser.mjs [screenshot-dir]
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = resolve(process.argv[2] ?? '.');

const pages = {
	'/a': `<!doctype html><title>Page A</title><body style="margin:0;background:#cfe8ff;font:20px sans-serif">
		<h1>Page A</h1><a id="blank" href="/b" target="_blank">open B in a new tab</a>
		<button id="popup">window.open</button>
		<script>document.getElementById('popup').onclick = () => { window.popupRef = window.open('/b?popup', '_blank', 'width=400,height=300'); };</script>`,
	'/b': `<!doctype html><title>Page B</title><body style="margin:0;background:#ffe3c7;font:20px sans-serif">
		<h1>Page B</h1><p id="opener"></p><script>document.getElementById('opener').textContent = 'opener:' + (window.opener ? 'yes' : 'no');</script>`,
	'/favicon.ico': null,
};
const server = createServer((req, res) => {
	const path = new URL(req.url, 'http://x').pathname;
	const body = pages[path];
	if (body) {
		res.writeHead(200, { 'content-type': 'text/html' }).end(body);
	} else {
		res.writeHead(404).end();
	}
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

const app = await launch();
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(500);
	/** A real mouse click at the centre of the element an expression names. */
	const clickAt = async (expression) => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		}
		await sleep(150);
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
	const tabTitles = () => ui.evaluate('[...document.querySelectorAll(".dv-tab")].map(t => t.textContent)');
	const type = (text) => ui.evaluate(`(() => {
		const input = document.activeElement?.matches('.browser-address, .start-input') ? document.activeElement : [...document.querySelectorAll('.browser-address')].find(i => i.offsetParent);
		input.focus(); input.value = ${JSON.stringify(text)};
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	})()`);

	await ui.evaluate(`document.querySelector('.new-browser-tab').click()`);
	await sleep(400);
	check('a new tab shows its address box in the page, the caret in it', await ui.evaluate(`(() => { const i = document.activeElement; return !!i?.classList.contains('start-input') && !!i.closest('.browser-stage') && i.getBoundingClientRect().width > 100; })()`), await ui.evaluate(`document.activeElement?.className`));

	await type('127.0.0.1:' + base.split(':').pop() + '/a');
	const a = await app.waitFor((t) => t.type !== 'page' || !t.url.startsWith('hoverdeck://') ? t.url.startsWith(`${base}/a`) : false, 'page A');
	check('a typed address without a scheme loads over http', true, a.url);
	await sleep(500);
	check('the tab takes the page title', (await tabTitles()).includes('Page A'), JSON.stringify(await tabTitles()));

	const pageA = await connect(a);
	const geometry = await ui.evaluate(`(() => { const r = [...document.querySelectorAll('.browser-stage')].find(s => s.offsetParent).getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)]; })()`);
	const inner = await pageA.evaluate('[innerWidth, innerHeight]');
	check('the view is exactly where the panel is', Math.abs(geometry[0] - inner[0]) <= 1 && Math.abs(geometry[1] - inner[1]) <= 1, `stage ${geometry} page ${inner}`);
	writeFileSync(join(shots, 'step2-page-a.png'), Buffer.from((await pageA.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

	await pageA.evaluate(`location.href = 'file:///etc/hosts'`);
	await sleep(400);
	check('a page cannot navigate its tab to file:', (await pageA.evaluate('location.href')).startsWith(`${base}/a`));

	// A page's popup and its target=_blank link open in mini windows, not tabs: only ⌘T and New
	// Tab make a tab (main/browserTabs.ts, setWindowOpenHandler).
	const minis = () => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/mini.html')).length`);
	await pageA.evaluate(`document.getElementById('popup').click()`);
	const popup = await app.waitFor((t) => t.url.startsWith(`${base}/b?popup`), 'the window.open page');
	await sleep(500);
	const popupPage = await connect(popup);
	const openerText = await popupPage.evaluate(`new Promise((resolve) => {
		const read = () => document.getElementById('opener')?.textContent;
		const tick = () => read() ? resolve(read()) : setTimeout(tick, 50);
		tick();
		setTimeout(() => resolve(read() ?? 'never loaded: ' + location.href), 4000);
	})`);
	check('window.open keeps window.opener', openerText === 'opener:yes', openerText);
	check('the opener can reach the page it opened', await pageA.evaluate(`!!window.popupRef && !window.popupRef.closed`));
	check('window.open opens a mini window, not a tab', (await minis()) === 1 && !(await tabTitles()).includes('Page B'), `${await minis()} ${JSON.stringify(await tabTitles())}`);
	popupPage.close();

	await pageA.evaluate(`document.getElementById('blank').click()`);
	await app.waitFor((t) => t.url === `${base}/b`, 'the target=_blank page');
	await sleep(400);
	check('target=_blank opens a mini window too', (await minis()) === 2 && !(await tabTitles()).includes('Page B'), `${await minis()} ${JSON.stringify(await tabTitles())}`);
	await app.mainEval(`(process.mainModule.require('electron').BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/mini.html')).forEach(w => w.close()), 1)`);
	const gone = await until(minis, (n) => n === 0);
	check('closing the mini windows closes their pages', gone === 0 && !(await app.targets()).some((t) => t.url.startsWith(`${base}/b`)));

	// New Tab still makes a tab.
	await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'newBrowserTab')`);
	await sleep(400);
	await ui.evaluate(`(() => {
		const input = document.querySelector('.launcher-input');
		input.focus(); input.value = ${JSON.stringify(`${base}/b`)};
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	})()`);
	await app.waitFor((t) => t.url === `${base}/b`, 'page B in a new tab');
	await sleep(400);
	check('⌘T opens a tab', (await tabTitles()).filter((t) => t === 'Page B').length === 1, JSON.stringify(await tabTitles()));

	// Back to tab A, then address bar errors and navigation.
	await clickAt(`[...document.querySelectorAll('.dv-tab')].find(t => t.textContent === 'Page A')`);
	await sleep(300);
	await type('tel:+123');
	await sleep(200);
	const hint = await ui.evaluate(`[...document.querySelectorAll('.browser-hint')].find(h => !h.hidden)?.textContent ?? ''`);
	check('a non-web address is refused under the bar', hint.includes('Only http and https'), hint);

	await type(`${base}/b`);
	await app.waitFor((t) => t.id === a.id && t.url === `${base}/b`, 'tab A on page B');
	await sleep(300);
	check('back is enabled after a navigation', await ui.evaluate(`![...document.querySelectorAll('.browser-button[title="Back"]')].find(b => b.offsetParent).disabled`));
	await clickAt(`[...document.querySelectorAll('.browser-button[title="Back"]')].find(b => b.offsetParent)`);
	await app.waitFor((t) => t.id === a.id && t.url === `${base}/a`, 'tab A back on page A');
	check('back returns to the previous page', true);

	// Asked of main, not of the page: document.visibilityState follows the window's own
	// occlusion on macOS too, so a page reads "hidden" behind another application whatever
	// its tab does.
	const views = () => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible() && !v.webContents.getURL().startsWith('data:')).map(v => { const u = new URL(v.webContents.getURL()); return u.pathname + u.search; }).sort().join(' ')`);
	check('a tab behind another in its group is hidden', !(await views()).split(' ').includes('/b'), await views());
	await clickAt(`[...document.querySelectorAll('.dv-tab')].filter(t => t.textContent === 'Page B')[0]`);
	await sleep(300);
	const front = await views();
	check('the tab brought to the front is shown, and only it', front.split(' ').length === 1 && front.startsWith('/b'), front);
	check('and the one it covered is hidden', !front.split(' ').includes('/a'));
	await clickAt(`[...document.querySelectorAll('.dv-tab')].find(t => t.textContent === 'Page A')`);
	await sleep(300);

	writeFileSync(join(shots, 'step2-workbench.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

	const before = (await app.targets()).filter((t) => t.url.startsWith(base)).length;
	await clickAt(`[...document.querySelectorAll('.dv-tab')].find(t => t.textContent === 'Page A').querySelector('.dv-default-tab-action')`);
	await sleep(600);
	const after = (await app.targets()).filter((t) => t.url.startsWith(base)).length;
	check('closing a tab ends its page', after === before - 1, `${before} → ${after}`);

	const errors = ui.logs.filter((l) => /error|exception/i.test(l));
	check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
	pageA.close();
	ui.close();
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	console.log('targets:', JSON.stringify((await app.targets()).map((t) => [t.id.slice(0, 6), t.url])));
	process.exitCode = 1;
} finally {
	app.close();
	server.close();
}
