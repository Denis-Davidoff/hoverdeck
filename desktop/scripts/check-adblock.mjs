// The built-in ad blocker (src/main/adblock.ts, preload/adblock.ts), no network: a filter list is
// served on loopback (`HOVERDECK_ADBLOCK_LISTS`, honoured only with `HOVERDECK_CHECK=1`), the
// engine is built from it in the utility process, and a page on 127.0.0.1 has an advertising
// script blocked, a script allowed by an exception, a site rule, a generic class rule (inside a
// frame from another origin too), a procedural `:has-text` and `:remove()`, a tracking parameter
// removed; the site is then allowed and nothing is touched; after a restart the engine is back at
// once from disk.
//
//   npm run build && node scripts/check-adblock.mjs
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const seen = [];
const list = `[Adblock Plus 2.0]
! test list
/adbanner.js
/allowed-ad.js
@@/allowed-ad.js
##.generic-ad
127.0.0.1##.site-ad
127.0.0.1##.promo:has-text(Sponsored)
127.0.0.1##.kill-me:remove()
$removeparam=utm_source
127.0.0.1##+js(hd-test, hdFlag)
`;
const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://x');
	seen.push(url.pathname + url.search);
	const html = (body) => res.writeHead(200, { 'content-type': 'text/html' }).end(body);
	const js = (body) => res.writeHead(200, { 'content-type': 'text/javascript' }).end(body);
	switch (url.pathname) {
		case '/list.txt': return res.writeHead(200, { 'content-type': 'text/plain' }).end(list);
		case '/page.html':
			return html(`<!doctype html><title>adblock</title>
<script>window.flagAtStart = window.hdFlag;</script>
<script src="/adbanner.js" onerror="window.bannerFailed = 1"></script>
<script src="/allowed-ad.js"></script>
<div class="site-ad" id="site">site ad</div>
<div class="generic-ad" id="generic">generic ad</div>
<div class="promo" id="sponsored">Sponsored content</div>
<div class="promo" id="plain">Plain content</div>
<div class="kill-me" id="kill">remove me</div>
<div id="normal">normal</div>
<script>
window.later = () => { const d = document.createElement('div'); d.className = 'generic-ad'; d.id = 'late'; d.textContent = 'late'; document.body.append(d); };
window.param = fetch('/track?utm_source=x&keep=1').then((r) => r.text());
</script>
<iframe src="${req.headers.host.startsWith('127') ? `http://localhost:${port}` : ''}/frame.html"></iframe>`);
		case '/frame.html': return html('<!doctype html><div class="generic-ad" id="inframe">ad in frame</div>');
		case '/adbanner.js': return js('window.banner = 1');
		case '/allowed-ad.js': return js('window.allowed = 1');
		case '/track': return res.writeHead(200, { 'content-type': 'text/plain' }).end(url.search);
		default: return res.writeHead(404).end();
	}
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
process.env.HOVERDECK_ADBLOCK_LISTS = `${base}/list.txt`;
// A scriptlet of the check's own, in adblock-rust's resource format.
const resourcesFile = join(mkdtempSync(join(tmpdir(), 'hoverdeck-adblock-res-')), 'resources.json');
writeFileSync(resourcesFile, JSON.stringify([{ name: 'hd-test.js', aliases: [], kind: { mime: 'application/javascript' }, content: Buffer.from("function hdTest(name) { window[name] = 'set'; }").toString('base64') }]));
process.env.HOVERDECK_ADBLOCK_RESOURCES = resourcesFile;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) failed = true;
};
const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-adblock-'));

async function run(phase) {
	const app = await launch({ profile });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		const blocker = (code) => app.mainEval(`(async () => JSON.stringify(await (async (b) => ${code})(globalThis.__hoverdeckAdBlocker)))()`).then((v) => JSON.parse(v ?? 'null'));
		const started = Date.now();
		let state;
		for (let k = 0; k < 200; k++) {
			state = await blocker('b.state()');
			if (state?.ready) break;
			await sleep(100);
		}
		check(phase === 'first' ? 'the engine is built from the list' : 'after a restart the engine is back from disk', state?.ready === true, JSON.stringify(state));
		if (phase === 'second') check('without waiting for the network', Date.now() - started < 3000, `${Date.now() - started} ms`);
		// Back from disk the engine is ready before the window listens to commands.
		await sleep(1000);
		const open = async () => {
			await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'newBrowserTab')`);
			await sleep(400);
			const url = `${base}/page.html?${phase}-${Date.now()}`;
			await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(url)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
			const page = await connect(await app.waitFor((t) => t.url === url, 'the page', 15_000));
			await sleep(1500);
			const hidden = (id) => page.evaluate(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return e ? getComputedStyle(e).display === 'none' : 'gone'; })()`);
			return { page, hidden, read: (e) => page.evaluate(e) };
		};
		const p = await open();
		if (phase === 'first' || phase === 'second') {
			check('an advertising script is blocked', (await p.read('[window.banner, window.bannerFailed]')).join() === ',1', JSON.stringify(seen.filter((s) => s.startsWith('/adbanner'))));
			check('an exception lets a script through', (await p.read('window.allowed')) === 1);
			check('a site rule hides its element', (await p.hidden('site')) === true);
			check('a generic class rule hides its element', (await p.hidden('generic')) === true);
			check(':has-text hides the matching element', (await p.hidden('sponsored')) === true);
			check('and leaves the other', (await p.hidden('plain')) === false);
			check(':remove() removes its element', (await p.hidden('kill')) === 'gone');
			check('an ordinary element is left alone', (await p.hidden('normal')) === false);
			await p.read('window.later()');
			await sleep(600);
			check('a generic element added later is hidden', (await p.hidden('late')) === true);
			const inframe = (await app.targets()).find((t) => t.url === `http://localhost:${port}/frame.html`);
			const frameHidden = inframe ? await (await connect(inframe)).evaluate(`getComputedStyle(document.getElementById('inframe')).display === 'none'`) : await p.read(`(() => { try { return getComputedStyle(frames[0].document.getElementById('inframe')).display === 'none'; } catch { return 'unreachable'; } })()`);
			check('inside a frame from another origin too', frameHidden === true, String(frameHidden));
			check('a scriptlet runs before the page\'s first script', (await p.read('window.flagAtStart')) === 'set', String(await p.read('window.flagAtStart')));
			check('a tracking parameter is removed', (await p.read('window.param')) === '?keep=1', String(await p.read('window.param')));
			await sleep(2200);
			const counts = JSON.parse(await app.mainEval(`(() => { const { webContents } = process.mainModule.require('electron'); const b = globalThis.__hoverdeckAdBlocker; const c = webContents.getAllWebContents().find((w) => w.getURL().includes('/page.html?${phase}')); return JSON.stringify(c ? { blocked: b.blockedIn(c.id), hidden: b.hiddenIn(c.id) } : null); })()`));
			check('the blocked requests are counted', counts?.blocked >= 1, JSON.stringify(counts));
			check('the hidden and removed elements are counted (the frame\'s too)', counts?.hidden >= 6, JSON.stringify(counts));
			const badge = await ui.evaluate(`[...document.querySelectorAll('.adblock-shield')].filter((e) => !e.hidden && e.offsetParent).map((e) => ({ badge: e.querySelector('.adblock-badge').hidden ? '' : e.querySelector('.adblock-badge').textContent, off: e.classList.contains('off'), title: e.title }))`);
			check('the shield shows the count', badge?.some((b) => b.badge === String(counts.blocked + counts.hidden) && !b.off), JSON.stringify(badge));
		}
		if (phase === 'first') {
			await blocker(`b.setAllowed('127.0.0.1', true)`);
			const q = await open();
			check('on an allowed site the script loads', (await q.read('window.banner')) === 1);
			check('and nothing is hidden', (await q.hidden('site')) === false && (await q.hidden('generic')) === false);
			await sleep(800);
			const off = await ui.evaluate(`[...document.querySelectorAll('.adblock-shield')].filter((e) => !e.hidden && e.offsetParent).map((e) => ({ off: e.classList.contains('off'), badge: !e.querySelector('.adblock-badge').hidden }))`);
			check('the shield is crossed out, with no count', off?.length > 0 && off.every((b) => b.off && !b.badge), JSON.stringify(off));
			await blocker(`b.setAllowed('127.0.0.1', false)`);
		}
	} finally {
		await app.close();
	}
}

try {
	await run('first');
	await run('second');
} catch (error) {
	failed = true;
	console.log('FAIL', error.message);
} finally {
	server.close();
}
process.exit(failed ? 1 : 0);
