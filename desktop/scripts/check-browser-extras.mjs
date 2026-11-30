// Scripted check of step 3 (permissions, links for other applications, find, zoom,
// downloads, a page that hangs, a page that crashes) against the built application.
//
//   npm run build && node scripts/check-browser-extras.mjs
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const pages = {
	'/p': `<!doctype html><meta charset="utf-8"><title>Perm</title><body>
		<p id="out">-</p>
		<a id="mail" href="mailto:someone@example.com">mail</a>
		<a id="file" href="/file.txt">download</a>
		<button id="hang">hang</button>
		<p>needle one</p><p>needle two</p><p>needle three</p>
		<script>
			document.getElementById('hang').onclick = () => { const end = Date.now() + 60000; while (Date.now() < end) {} };
		</script>`,
};
const server = createServer((req, res) => {
	const path = new URL(req.url, 'http://x').pathname;
	if (path === '/file.txt') {
		res.writeHead(200, { 'content-type': 'text/plain', 'content-disposition': 'attachment; filename="report.txt"' }).end('downloaded body');
	} else if (pages[path]) {
		res.writeHead(200, { 'content-type': 'text/html' }).end(pages[path]);
	} else {
		res.writeHead(404).end();
	}
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
const downloadDir = mkdtempSync(join(tmpdir(), 'hoverdeck-dl-'));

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
	// Downloads go to a temporary folder, not the real Downloads.
	await app.mainEval(`process.mainModule.require('electron').app.setPath('downloads', ${JSON.stringify(downloadDir)})`);
	const command = (name) => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const clickAt = async (expression) => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		}
		await sleep(150);
	};
	const promptText = () => ui.evaluate(`[...document.querySelectorAll('.browser-prompt-text')].map(p => p.textContent).join(' | ')`);
	const promptButton = (label) => `[...document.querySelectorAll('.browser-prompt button')].find(b => b.textContent === ${JSON.stringify(label)})`;

	await command('newBrowserTab');
	await sleep(400);
	await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(`${base}/p`)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	const pageTarget = await app.waitFor((t) => t.url === `${base}/p`, 'the test page');
	const page = await connect(pageTarget);
	await sleep(500);

	// Permissions: asked in the tab, answered once, remembered.
	const asked = page.evaluate(`Notification.requestPermission()`);
	const text = await until(promptText, (t) => t.includes('notifications'));
	check('a permission is asked in a bar inside the tab', text.includes(`127.0.0.1:${server.address().port} wants to show notifications.`), text);
	check('the tab is marked while it asks', await ui.evaluate(`!!document.querySelector('.icon-tab.attention')`));
	// A link to a file starts as a navigation and turns into a download; the page, and the
	// question it asked, stay where they were.
	await page.evaluate(`document.getElementById('file').click()`);
	const status = await until(() => ui.evaluate(`document.querySelector('.download')?.className + ' ' + (document.querySelector('.download-name')?.textContent ?? '')`), (t) => t.includes('done'));
	check('a download goes to the strip and completes', status.includes('done') && status.includes('report.txt'), status);
	check('a question open in the tab survives a download', (await promptText()).includes('notifications'), await promptText());
	await clickAt(promptButton('Allow'));
	check('Allow grants it', (await asked) === 'granted');
	check('the bar goes once answered', (await until(promptText, (t) => t === '')) === '');
	check('the answer is remembered for the site', (await page.evaluate(`Notification.requestPermission()`)) === 'granted' && (await promptText()) === '');

	// Not geolocation: on macOS Chromium asks the system first, and an application without
	// NSLocationWhenInUseUsageDescription never hears back (see CLAUDE.md).
	const midi = page.evaluate(`navigator.requestMIDIAccess().then(() => 'allowed', (e) => 'denied:' + e.name)`);
	await until(promptText, (t) => t.includes('MIDI'));
	await clickAt(promptButton('Block'));
	const blocked = await midi;
	check('Block refuses it', blocked.startsWith('denied'), blocked);
	check('a blocked site is not asked again', (await page.evaluate(`navigator.requestMIDIAccess().then(() => 'allowed', (e) => 'denied')`)) === 'denied' && (await promptText()) === '');

	// A link for another application is offered, never opened by itself. Cancel, so the
	// test opens nothing.
	await page.evaluate(`document.getElementById('mail').click()`);
	const external = await until(promptText, (t) => t.includes('mailto'));
	check('a mailto: link asks before opening another application', external.includes('the application for mailto:') && external.includes('someone@example.com'), external);
	await clickAt(promptButton('Cancel'));
	check('and the page stays where it was', (await page.evaluate('location.href')) === `${base}/p`);

	// Find in page.
	await command('find');
	await sleep(200);
	check('Find opens a bar with the focus in it', await ui.evaluate(`document.activeElement?.className === 'browser-find-input'`));
	await ui.evaluate(`(() => { const i = document.activeElement; i.value = 'needle'; i.dispatchEvent(new Event('input')); })()`);
	const count = await until(() => ui.evaluate(`document.querySelector('.browser-find-count')?.textContent`), (t) => t === '1/3');
	check('matches are counted', count === '1/3', count);
	await ui.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
	const second = await until(() => ui.evaluate(`document.querySelector('.browser-find-count')?.textContent`), (t) => t === '2/3');
	check('Enter goes to the next match', second === '2/3', second);
	await ui.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
	await sleep(200);
	check('Escape closes the find bar', await ui.evaluate(`document.querySelector('.browser-find').hidden`));

	// Zoom. Read from main: a window behind others repaints late, so the page's own
	// innerWidth lags behind the zoom it already has.
	const pageZoom = () => app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)}).getZoomFactor()`);
	const appZoom = () => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()`);
	await command('zoomIn');
	const badge = await until(() => ui.evaluate(`(() => { const b = document.querySelector('.browser-zoom'); return b.hidden ? '' : b.textContent; })()`), (t) => t === '110%');
	check('Zoom In zooms the page, not the workbench', badge === '110%' && Math.abs((await pageZoom()) - 1.1) < 0.001 && (await appZoom()) === 1, `${badge}, page ${await pageZoom()}, app ${await appZoom()}`);
	await clickAt(`document.querySelector('.browser-zoom')`);
	const reset = await until(pageZoom, (z) => z === 1);
	check('the zoom badge resets it', reset === 1 && (await ui.evaluate(`document.querySelector('.browser-zoom').hidden`)));

	// Downloads (the first one ran above, while a question was open).
	const files = readdirSync(downloadDir);
	check('it is saved in the downloads folder under its own name', files.includes('report.txt') && readFileSync(join(downloadDir, 'report.txt'), 'utf8') === 'downloaded body', JSON.stringify(files));
	await page.evaluate(`document.getElementById('file').click()`);
	await until(() => readdirSync(downloadDir), (list) => list.length === 2);
	check('a second download does not overwrite the first', readdirSync(downloadDir).includes('report (1).txt'), JSON.stringify(readdirSync(downloadDir)));

	// A page that hangs is offered a way out. Chromium's own detector (input left
	// unanswered) never fired against synthetic input in 40 s, window in front or not, so
	// the check sends the event it would send and tests what the application does with it.
	void page.evaluate(`document.getElementById('hang').click()`).catch(() => {});
	await sleep(300);
	await app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)}).emit('unresponsive')`);
	const hung = await until(promptText, (t) => t.includes('not responding'));
	check('a hung page is reported in its tab', hung.includes('This page is not responding.'), hung);
	await clickAt(promptButton('Reload'));
	// Asked of main with a bound: an evaluate sent to a page that is gone never answers.
	const pageState = () => app.mainEval(`(() => { const w = process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)}); return w ? (w.isCrashed() ? 'crashed' : w.isLoading() ? 'loading' : 'ready') : 'none'; })()`);
	const alive = await until(pageState, (s) => s === 'ready', 10_000);
	const responds = await Promise.race([
		connect(await app.waitFor((t) => t.url === `${base}/p`, 'the reloaded page')).then((p) => p.evaluate('document.getElementById("hang") ? "yes" : "no"')),
		sleep(3000).then(() => 'no answer'),
	]);
	check('Reload brings it back', alive === 'ready' && responds === 'yes', `${alive}, ${responds}, bar: ${await promptText()}`);

	// A page that crashes.
	await app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)}).forcefullyCrashRenderer()`);
	const crashed = await until(() => ui.evaluate(`[...document.querySelectorAll('.browser-error')].find(e => !e.hidden)?.textContent ?? ''`), (t) => t.includes('stopped'));
	check('a crashed page shows why, in HTML where the page was', crashed.includes('The page stopped'), crashed);
	await clickAt(`[...document.querySelectorAll('.browser-error')].find(e => !e.hidden).querySelector('button')`);
	const back = await until(() => ui.evaluate(`[...document.querySelectorAll('.browser-error')].every(e => e.hidden)`), (v) => v === true, 10_000);
	check('Try again loads it again', back);

	const errors = ui.logs.filter((l) => /error|exception/i.test(l));
	check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));

	// The window's own renderer going (as after a night asleep) reloads the window, and its page
	// is the same page, laid out again; the log says why.
	const keptPage = await connect(await app.waitFor((t) => t.url === `${base}/p`, 'the page before the window goes'));
	await keptPage.evaluate('window.__kept = 7');
	const pageId = await app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)}).id`);
	await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().find(w => w.webContents.getURL().startsWith('hoverdeck://') || w.webContents.getURL().startsWith('http://localhost')).webContents.forcefullyCrashRenderer()`);
	const windowState = () => app.mainEval(`(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find(x => x.webContents.getType() === 'window' && !x.getParentWindow() && x.contentView.children.length > 0); if (!w) return 'none'; const c = w.webContents; const p = e.webContents.getAllWebContents().find(x => x.getURL() === ${JSON.stringify(`${base}/p`)}); const shown = p && w.contentView.children.some(v => v.webContents === p && v.getVisible()); return c.isCrashed() ? 'crashed' : c.isLoading() ? 'loading' : shown ? 'shown' : 'up'; })()`);
	const recovered = await until(windowState, (s) => s === 'shown', 15_000);
	check('the window\'s renderer gone, the window reloads and lays its page out again', recovered === 'shown', recovered);
	const samePage = await app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL() === ${JSON.stringify(`${base}/p`)})?.id`);
	const kept = await Promise.race([keptPage.evaluate('window.__kept'), sleep(3000).then(() => 'no answer')]);
	check('and the page is the same page, not loaded again', samePage === pageId && kept === 7, `${pageId} → ${samePage}, ${kept}`);
	const logged = await app.mainEval(`process.mainModule.require('node:fs').readFileSync(process.mainModule.require('node:path').join(process.mainModule.require('electron').app.getPath('userData'), 'logs', 'hoverdeck.log'), 'utf8')`);
	check('the log says the window\'s renderer went and the window was reloaded', /renderer gone reason=\S+/.test(logged) && /window#\d+ reload/.test(logged), logged.split('\n').slice(-4).join(' | '));
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	process.exitCode = 1;
} finally {
	app.close();
	server.close();
	rmSync(downloadDir, { recursive: true, force: true });
}
