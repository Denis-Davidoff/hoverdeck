// The user's own page filters (src/main/ownFilters.ts, preload/page/, renderer/src/filtersPanel.ts),
// no network: an advertisement the lists do not know is right-clicked away in the picker, stays
// away after a reload and on pages built with other class names, and comes back when its filter is
// switched off; places (page, section, site), undo, the scan, a frame's host blocked, a scroll
// lock lifted, a page forging the picker's messages, My Filters, a restart.
//
//   npm run build && node scripts/check-filters.mjs [folder for screenshots]
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = process.argv[2];
const seen = [];
let builds = 0;
const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://x');
	seen.push(url.pathname);
	const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': "default-src 'self' 'unsafe-inline' http://localhost:* http://*.localhost:*; style-src 'self' 'unsafe-inline'; require-trusted-types-for 'script'" }).end(body);
	// Each load is a new "build": every class name is another.
	const c = `x${(++builds).toString(36)}Q7z${builds}`;
	if (url.pathname === '/list.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('||nothing.invalid^\n');
	if (url.pathname === '/frame.html') return html('<!doctype html><body style="background:#fc6">creative</body>');
	if (url.pathname === '/wall.html') {
		return html(`<!doctype html><title>wall</title><html style="overflow:hidden"><body style="height:4000px"><p>text</p><div id="wall" class="paywall-shade" style="position:fixed;inset:0;background:#000c;color:#fff">Subscribe</div></body>`);
	}
	if (url.pathname === '/dialog.html') {
		return html(`<!doctype html><title>dialog</title><body><h1>Text</h1><button id="under" style="position:fixed;left:20px;top:20px;width:120px;height:40px" onclick="window.pressed = (window.pressed ?? 0) + 1">Read</button><dialog id="gate" class="subscribe-gate" style="width:400px;height:200px">Subscribe to read on</dialog><script>document.getElementById('gate').showModal();</script></body>`);
	}
	if (url.pathname === '/player.html') {
		return html(`<!doctype html><title>player</title><body style="margin:0"><h1>Watch</h1><p>${'words '.repeat(40)}</p><div><iframe class="player" id="banner" src="/frame.html" width="300" height="250" style="border:0"></iframe></div><p>${'words '.repeat(40)}</p><div><iframe class="player" id="video" src="/frame.html" width="640" height="300" style="border:0"></iframe></div></body>`);
	}
	// The first is found by its sponsored link, the second by its label, and that label's filter takes the first as well.
	if (url.pathname === '/overlap.html') {
		const ad = (id, rel) => `<p>${'words '.repeat(40)}</p><div id="${id}" style="width:400px"><span>Реклама</span><a href="https://shop.invalid/" rel="${rel}"><img width="400" height="90" style="background:#c33" alt=""></a></div>`;
		return html(`<!doctype html><title>overlap</title><body style="margin:0"><h1>Text</h1>${ad('one', 'sponsored')}${ad('two', 'noopener')}<p>${'words '.repeat(40)}</p></body>`);
	}
	if (url.pathname.startsWith('/news/') || url.pathname === '/other.html') {
		return html(`<!doctype html><title>news</title><style>body{margin:0;font:16px sans-serif} .story{height:120px;margin:10px;background:#eef} [data-k]{margin:10px;width:400px}</style>
<nav><a href="/ads">Реклама</a></nav>
<h1>News</h1>
<div class="story" id="story1"><a href="/a">Story one</a><img width="80" height="60" alt=""></div>
<div class="${c}a" data-k id="labelled"><div class="${c}b"><span class="${c}c">Реклама</span></div><a href="https://shop.invalid/"><img width="400" height="90" style="background:#c33" alt=""></a></div>
<div class="story" id="story2">Story two</div>
<div class="${c}d" data-k id="erid"><a class="${c}e" href="https://go.invalid/?erid=2VtzqxAbC"><img width="400" height="90" style="background:#3c3" alt=""></a></div>
<div class="${c}f" data-k id="framed"><iframe src="http://localhost:${port}/frame.html" width="300" height="250" style="border:0"></iframe></div>
<div class="side-teaser" data-k id="teaser" style="height:60px;background:#ddd">Read also</div>
<div class="bar" data-k id="bar"><a href="/x">Site</a><img alt="" width="200" height="60"><ul style="display:none"><li>Реклама</li></ul></div>
<p data-k id="mwAdQ" style="height:60px"><a href="/advertising">Advertising</a> is a practice.</p>
<footer>Реклама</footer>
<script>window.keys = []; addEventListener('keydown', (e) => window.keys.push(e.key), true);</script>`);
	}
	res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;
process.env.HOVERDECK_ADBLOCK_LISTS = `${base}/list.txt`;
const resourcesFile = join(mkdtempSync(join(tmpdir(), 'hoverdeck-filters-res-')), 'resources.json');
writeFileSync(resourcesFile, '[]');
process.env.HOVERDECK_ADBLOCK_RESOURCES = resourcesFile;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) failed = true;
};
const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-filters-'));

async function run(phase) {
	const app = await launch({ profile });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		const blocker = (code) => app.mainEval(`(async () => JSON.stringify((await (async (b, electron) => ${code})(globalThis.__hoverdeckAdBlocker, process.mainModule.require('electron'))) ?? null))()`).then((v) => JSON.parse(v ?? 'null'));
		const filters = () => blocker('b.own.all()');
		for (let k = 0; k < 200 && !(await blocker('b.state()'))?.ready; k++) await sleep(100);
		const command = (name) => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
		let n = 0;
		const open = async (path) => {
			await command('newBrowserTab');
			await sleep(400);
			const url = `${base}${path}?${phase}-${++n}`;
			await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(url)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
			const page = await connect(await app.waitFor((t) => t.url === url, 'the page', 15_000));
			await sleep(1000);
			const read = (e) => page.evaluate(e);
			const hidden = (id) => read(`(() => { const e = document.getElementById(${JSON.stringify(id)}); return e ? getComputedStyle(e).display === 'none' : 'gone'; })()`);
			const key = async (k, code = k) => {
				const vk = { Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, j: 74 }[k];
				await page.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code, windowsVirtualKeyCode: vk });
				if (k === 'Enter') await page.send('Input.dispatchKeyEvent', { type: 'char', key: k, code, text: '\r', windowsVirtualKeyCode: vk });
				await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
				await sleep(120);
			};
			const pick = async (id, mode = 'element') => {
				const p = id ? await read(`(() => { const r = document.getElementById(${JSON.stringify(id)}); r.scrollIntoView({ block: 'center' }); return r.getBoundingClientRect(); })()`) && await read(`(() => { const r = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height - 20 }; })()`) : undefined;
				const ok = await blocker(`b.pick(electron.webContents.getAllWebContents().find((c) => c.getURL() === ${JSON.stringify(url)}), ${JSON.stringify(mode)}, ${JSON.stringify(p)})`);
				await sleep(300);
				return ok;
			};
			// The picker's own tree, through its closed root, as only DevTools sees it.
			const nodes = async () => {
				const { result } = await page.send('DOM.getDocument', { depth: -1, pierce: true });
				const out = [];
				const text = (node) => (node.nodeValue ?? '') + (node.children ?? []).map(text).join('');
				const walk = (node, inside) => {
					if (inside && node.nodeType === 1) out.push({ id: node.nodeId, name: node.localName, text: text(node), attrs: Object.fromEntries((node.attributes ?? []).reduce((a, v, i, all) => (i % 2 ? a : [...a, [v, all[i + 1]]]), [])) });
					for (const child of node.children ?? []) walk(child, inside);
					for (const root of node.shadowRoots ?? []) walk(root, inside || root.shadowRootType === 'closed');
				};
				walk(result.root, false);
				return out;
			};
			const press = async (match) => {
				const node = (await nodes()).find(match);
				if (!node) throw new Error(`Nothing to press: ${match}`);
				const quad = (await page.send('DOM.getContentQuads', { nodeId: node.id })).result.quads[0];
				const at = { x: (quad[0] + quad[4]) / 2, y: (quad[1] + quad[5]) / 2 };
				await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
				await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...at });
				await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...at });
				await sleep(250);
			};
			const shot = async (name) => {
				if (shots) writeFileSync(join(shots, name), Buffer.from((await page.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
			};
			return { page, url, read, hidden, key, pick, nodes, press, shot };
		};
		const buttonOf = (text) => (node) => node.name === 'button' && node.text.trim() === text;

		if (phase === 'second') {
			const p = await open('/news/9.html');
			check('after a restart the filters are at work', (await p.hidden('labelled')) === true && (await filters()).length > 0, JSON.stringify(await filters()));
			return;
		}

		const a = await open('/news/1.html');
		check('the advertisement is there to begin with', (await a.hidden('labelled')) === false);
		check('the picker opens on what is under the pointer', (await a.pick('labelled')) === true && (await a.nodes()).some((x) => x.attrs.role === 'dialog' && !('hidden' in x.attrs)));
		check('the page cannot see into it', (await a.read(`[...document.documentElement.children].filter((e) => e.hasAttribute('popover')).map((e) => e.shadowRoot === null && e.textContent === '').join()`)) === 'true');
		await a.shot('picker.png');
		await a.key('j');
		check('its keys do not reach the page', (await a.read('window.keys.length')) === 0);
		await a.press(buttonOf('Preview'));
		check('the preview hides it, and nothing is kept yet', (await a.hidden('labelled')) === true && (await filters()).length === 0);
		await a.press(buttonOf('Show again'));
		check('and shows it again', (await a.hidden('labelled')) === false);
		await a.press(buttonOf('Hide'));
		await sleep(300);
		let list = await filters();
		check('hidden by its label, on the whole site', (await a.hidden('labelled')) === true && list.length === 1 && list[0].where === '127.0.0.1' && list[0].body.includes('Реклама'), JSON.stringify(list));
		check('stories, the menu and the footer stay', (await a.read(`[...document.querySelectorAll('.story, nav, footer, #erid')].every((e) => getComputedStyle(e).display !== 'none')`)) === true);
		await a.shot('done.png');
		await a.press(buttonOf('Undo'));
		check('Undo brings it back and forgets the filter', (await a.hidden('labelled')) === false && (await filters()).length === 0);

		// Two in a row: Undo is for the last, and the first Hide's own timer does not close the picker meanwhile.
		const move = (x, y) => a.page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
		await a.pick('teaser');
		await a.press(buttonOf('Hide'));
		await move(30, 30);
		await sleep(200);
		await a.press(buttonOf('Hide another'));
		await sleep(8500);
		check('the picker stays while the next element is looked for', (await a.nodes()).some((x) => x.attrs.class === 'hint' && !('hidden' in x.attrs)));
		await a.read(`document.getElementById('story2').scrollIntoView({ block: 'center' })`);
		const story = await a.read(`(() => { const r = document.getElementById('story2').getBoundingClientRect(); return { x: r.left + 20, y: r.top + 60 }; })()`);
		await move(story.x, story.y);
		await a.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...story });
		await a.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...story });
		await sleep(250);
		await a.press(buttonOf('Hide'));
		await sleep(300);
		const two = (await filters()).length;
		await a.press(buttonOf('Undo'));
		check('Undo after a second one brings back that one alone', two === 2 && (await filters()).length === 1 && (await a.hidden('teaser')) === true && (await a.hidden('story2')) === false, JSON.stringify(await filters()));
		await blocker(`b.own.remove(b.own.all().map((f) => f.id))`);

		await a.pick('labelled');
		await a.key('Enter');
		await sleep(300);
		check('Enter keeps it too', (await a.hidden('labelled')) === true && (await filters()).length === 1);
		const b = await open('/news/2.html');
		check('hidden on a page built with other class names', (await b.hidden('labelled')) === true);
		const id = (await filters())[0].id;
		await blocker(`b.own.save(${JSON.stringify(id)}, { ...b.own.all()[0], enabled: false })`);
		await sleep(300);
		check('switched off, it is back in every open page at once', (await a.hidden('labelled')) === false && (await b.hidden('labelled')) === false);
		await blocker(`b.own.save(${JSON.stringify(id)}, { ...b.own.all()[0], enabled: true })`);
		await sleep(300);
		check('and gone again when switched on', (await a.hidden('labelled')) === true);

		// A place narrower than the site.
		await b.pick('teaser');
		await b.press(buttonOf('This section'));
		await b.press(buttonOf('Hide'));
		await sleep(300);
		const other = await open('/other.html');
		check('a filter for a section leaves the rest of the site', (await b.hidden('teaser')) === true && (await a.hidden('teaser')) === true && (await other.hidden('teaser')) === false, JSON.stringify((await filters()).at(-1)));
		await other.read(`history.pushState(null, '', '/news/spa')`);
		await sleep(300);
		check('and follows a page that changes its address without loading', (await other.hidden('teaser')) === true);

		// The scan.
		await b.pick(undefined, 'scan');
		const rows = (await b.nodes()).filter((x) => x.name === 'label').map((x) => x.text);
		await b.shot('scan.png');
		check('the scan finds the link with a token and the banner frame, not the stories or the menu', rows.length === 2 && rows.some((r) => r.includes('erid')) && rows.some((r) => r.includes('300 × 250')), JSON.stringify(rows));
		await b.press((x) => x.name === 'button' && /^Hide \d/.test(x.text));
		await sleep(300);
		check('and hides what was ticked, the stories left', (await b.hidden('erid')) === true && (await b.hidden('framed')) === true && (await b.read(`[...document.querySelectorAll('.story')].every((e) => getComputedStyle(e).display !== 'none')`)) === true, JSON.stringify((await filters()).map((f) => f.body)));
		const c = await open('/news/3.html');
		check('on the next page as well', (await c.hidden('erid')) === true && (await c.hidden('framed')) === true && (await c.hidden('labelled')) === true);

		// A real right click: the native menu cannot be pressed over CDP, so its template is taken and its item clicked.
		await app.mainEval(`(() => { const { Menu } = process.mainModule.require('electron'); const build = Menu.buildFromTemplate; Menu.buildFromTemplate = (template) => { globalThis.__menu = template; return { popup() {} }; }; globalThis.__menuBack = () => { Menu.buildFromTemplate = build; }; })()`);
		await blocker(`b.own.all().filter((f) => f.body.includes('iframe')).forEach((f) => b.own.remove([f.id]))`);
		const rightClick = async (tab, id, zoom) => blocker(`(async () => {
			const c = electron.webContents.getAllWebContents().find((x) => x.getURL() === ${JSON.stringify(tab.url)});
			c.setZoomFactor(${zoom}); await new Promise((r) => setTimeout(r, 400));
			const p = await c.executeJavaScript(${JSON.stringify(`(() => { const e = document.getElementById('${id}'); e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.left + 40, y: r.top + 50 }; })()`)});
			globalThis.__menu = undefined;
			const at = { x: Math.round(p.x * ${zoom}), y: Math.round(p.y * ${zoom}), button: 'right', clickCount: 1 };
			c.sendInputEvent({ type: 'mouseDown', ...at }); c.sendInputEvent({ type: 'mouseUp', ...at });
			for (let k = 0; k < 30 && !globalThis.__menu; k++) await new Promise((r) => setTimeout(r, 100));
			const item = globalThis.__menu?.find((i) => i.label === 'Hide Element…');
			item?.click(); await new Promise((r) => setTimeout(r, 400));
			return globalThis.__menu?.map((i) => i.label ?? '-');
		})()`);
		const items = await rightClick(c, 'framed', 1.5);
		await c.shot('frame-zoom.png');
		const what = (await c.nodes()).find((x) => x.attrs.class === 'what')?.text;
		check('a right click inside an ad\'s own frame, the page zoomed, picks the frame\'s box', !!what?.startsWith('div#framed'), `${what} — ${JSON.stringify(items)}`);
		await c.press((x) => x.name === 'label' && x.text.includes('Also block everything from localhost'));
		await c.press(buttonOf('Hide'));
		await sleep(300);
		check('and hides it, its host blocked with it', (await c.hidden('framed')) === true && (await filters()).some((f) => f.body === '||localhost^'), JSON.stringify((await filters()).slice(-2).map((f) => f.body)));
		await blocker(`b.own.all().filter((f) => f.body === '||localhost^').forEach((f) => b.own.remove([f.id]))`);
		await app.mainEval('globalThis.__menuBack()');
		await blocker(`electron.webContents.getAllWebContents().forEach((x) => x.getURL().startsWith('http') && x.setZoomFactor(1))`);

		// The shield's menu.
		const labels = await ui.evaluate(`(async () => { const s = [...document.querySelectorAll('.adblock-shield')].find((e) => !e.hidden && e.offsetParent && !e.classList.contains('off')); s.click(); await new Promise((r) => setTimeout(r, 200)); const out = [...document.querySelectorAll('.menu .menu-label')].map((e) => e.textContent); (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await new Promise((r) => setTimeout(r, 200)); return [...out, 'open:' + document.querySelectorAll('.menu').length]; })()`);
		check('the shield leads to the picker, the scan and the list', ['Hide an Element…', 'Find Ads on This Page…'].every((l) => labels.includes(l)) && labels.some((l) => /^My Filters \(\d on this page\)$/.test(l)), JSON.stringify(labels));

		// Requests.
		const ask = `fetch('http://frames.localhost:${port}/frame.html', { mode: 'no-cors' }).then(() => 'loaded', () => 'blocked')`;
		check('a host is asked while no filter names it', (await c.read(ask)) === 'loaded');
		const before = seen.filter((s) => s === '/frame.html').length;
		await blocker(`b.own.add([{ where: '127.0.0.1', body: '||frames.localhost^' }]).length`);
		const status = await c.read(ask);
		check('a host blocked by a filter is not asked', status === 'blocked' && seen.filter((s) => s === '/frame.html').length === before, status);

		// A wall that locked the page.
		const w = await open('/wall.html');
		await w.pick('wall');
		await w.press((x) => x.name === 'label' && x.text.includes('scroll again'));
		await w.press(buttonOf('Hide'));
		await sleep(300);
		check('a wall is hidden and the page scrolls again', (await w.hidden('wall')) === true && (await w.read(`getComputedStyle(document.documentElement).overflowY`)) === 'auto', JSON.stringify((await filters()).slice(-2)));

		// A modal dialog, which keeps the page from answering for as long as it is open.
		const d = await open('/dialog.html');
		const under = async () => {
			await d.page.send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: 60, y: 40 });
			await d.page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: 60, y: 40 });
			await sleep(150);
			return (await d.read('window.pressed ?? 0'));
		};
		check('a modal dialog keeps the page from answering', (await under()) === 0);
		await d.pick('gate');
		await d.press(buttonOf('Preview'));
		check('its preview leaves the picker to go back with', (await d.read(`getComputedStyle(document.getElementById('gate')).visibility`)) === 'hidden');
		await d.press(buttonOf('Show again'));
		check('and shows it again', (await d.read(`getComputedStyle(document.getElementById('gate')).visibility`)) === 'visible');
		await d.press(buttonOf('Hide'));
		await sleep(400);
		check('hidden, the page answers again', (await d.hidden('gate')) === true && (await under()) === 1);
		await d.press(buttonOf('Undo'));
		check('Undo opens it again', (await d.read(`document.getElementById('gate').matches(':modal')`)) === true && (await d.hidden('gate')) === false);
		await d.pick('gate');
		await d.press(buttonOf('Hide'));
		await sleep(300);
		const d2 = await open('/dialog.html');
		check('and on the next load it is not in the way', (await d2.hidden('gate')) === true && (await d2.read(`document.querySelector('dialog:modal') === null`)) === true);
		await blocker(`b.own.all().filter((f) => /gate/.test(f.body)).forEach((f) => b.own.remove([f.id]))`);

		// The scan, chosen in the shield's menu, which hides the page while it is open.
		const v = await open('/player.html');
		await ui.evaluate(`(async () => { const s = [...document.querySelectorAll('.adblock-shield')].find((e) => !e.hidden && e.offsetParent && !e.classList.contains('off')); s.click(); await new Promise((r) => setTimeout(r, 600)); [...document.querySelectorAll('.menu .menu-item')].find((e) => e.textContent.includes('Find Ads')).click(); })()`);
		await sleep(1200);
		const banner = (await v.nodes()).filter((x) => x.name === 'label').map((x) => x.text);
		check('the scan from the shield\'s menu finds the banner', banner.length === 1 && banner[0].includes('300 × 250'), JSON.stringify(banner));
		await v.press((x) => x.name === 'button' && /^Hide \d/.test(x.text));
		await sleep(300);
		check('and leaves the video made with the same class', (await v.read(`['banner', 'video'].map((id) => document.getElementById(id).getClientRects().length).join()`)) === '0,1', JSON.stringify((await filters()).at(-1)));
		await blocker(`b.own.remove([b.own.all().at(-1).id])`);

		// Two groups that share an element: it is hidden once, and comes back.
		const o = await open('/overlap.html');
		await o.pick(undefined, 'scan');
		const groups = (await o.nodes()).filter((x) => x.name === 'label').map((x) => x.text);
		const go = (await o.nodes()).find((x) => x.name === 'button' && /^Hide \d/.test(x.text))?.text;
		check('an element in two groups is counted once', groups.length === 2 && go === 'Hide 2', `${go} — ${JSON.stringify(groups)}`);
		await o.press(buttonOf('Preview'));
		check('the preview hides both', (await o.hidden('one')) === true && (await o.hidden('two')) === true);
		await o.press(buttonOf('Show again'));
		check('and shows both again', (await o.hidden('one')) === false && (await o.hidden('two')) === false, await o.read(`[one, two].map((e) => e.getAttribute('style')).join(' | ')`));
		await o.key('Escape');

		// Escape, twice.
		const count = (await filters()).length;
		await w.pick(undefined);
		await w.key('Escape');
		check('Esc puts the picker away', !(await w.nodes()).some((x) => x.attrs.role === 'dialog') && (await filters()).length === count);
		const refused = await blocker(`(() => { const c = electron.webContents.getAllWebContents().find((x) => x.getURL() === ${JSON.stringify(w.url)}); try { b.addPicked({ sender: c, senderFrame: c.mainFrame }, [{ where: '*', body: 'p' }]); return 'taken'; } catch (e) { return e.message; } })()`);
		check('a page without an open picker can add nothing', refused === 'No element is being picked here.' && (await filters()).length === count, refused);

		// My Filters.
		await command('filters');
		await sleep(600);
		const panel = (code) => ui.evaluate(`(async () => { const p = document.querySelector('.filters-panel'); ${code} })()`);
		check('My Filters lists them', (await panel(`return p.querySelectorAll('.filter-row').length`)) === count, await panel(`return p.querySelector('.filters-summary').textContent`));
		check('and says which have worked', (await panel(`return [...p.querySelectorAll('.filter-note')].filter((n) => n.textContent.includes('Worked today')).length`)) >= 3, await panel(`return [...p.querySelectorAll('.filter-note')].map((n) => n.textContent).join(' | ')`));
		if (shots) writeFileSync(join(shots, 'my-filters.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
		await panel(`const f = p.querySelector('.filters-add'); f.querySelector('.filter-where').value = '127.0.0.1'; f.querySelector('.filter-body').value = '..bad'; f.requestSubmit(); await new Promise((r) => setTimeout(r, 200));`);
		check('a selector that is none is refused in words', (await panel(`return p.querySelector('.filters-summary').textContent`)) === 'This is not a CSS selector.' && (await filters()).length === count);
		await panel(`const f = p.querySelector('.filters-add'); f.querySelector('.filter-body').value = '#story2'; f.requestSubmit(); await new Promise((r) => setTimeout(r, 400));`);
		check('one written by hand works in the open pages', (await c.hidden('story2')) === true);
		await panel(`[...p.querySelectorAll('.filters-button')].find((b) => b.textContent.includes('As Text')).click(); await new Promise((r) => setTimeout(r, 200)); const t = p.querySelector('textarea'); t.value = t.value.replace(/.*#story2\\n/, '') + 'a.example,b.example##.x\\nexample.com##+js(nope)\\n'; [...p.querySelectorAll('.filters-button')].find((b) => b.textContent.trim() === 'Save').click(); await new Promise((r) => setTimeout(r, 500));`);
		list = await filters();
		check('edited as text: one gone, two pasted in, one line named as not understood', (await c.hidden('story2')) === false && list.length === count + 2 && (await panel(`return p.querySelector('.filters-text-status').textContent`)).includes('+js(nope)'), await panel(`return p.querySelector('.filters-text-status').textContent`));

		// One the picker adds while the text is open is not in it: saving twice keeps it.
		await blocker(`b.own.add([{ where: 'c.example', body: '.meanwhile' }]).length`);
		await panel(`const t = p.querySelector('textarea'); const save = [...p.querySelectorAll('.filters-button')].find((b) => b.textContent.trim() === 'Save'); save.click(); await new Promise((r) => setTimeout(r, 400)); t.value = t.value.replace(/.*js\\(nope\\)\\n/, ''); save.click(); await new Promise((r) => setTimeout(r, 500));`);
		check('a filter added while the text was open outlives saving it twice', (await panel(`return p.querySelector('.filters-text').hidden`)) === true && (await filters()).some((f) => f.body === '.meanwhile') && (await filters()).length === list.length + 1);
		await panel(`const f = p.querySelector('.filters-add'); f.querySelector('.filter-where').value = 'google.*'; f.querySelector('.filter-body').value = '.wild'; f.requestSubmit(); await new Promise((r) => setTimeout(r, 400));`);
		check('a site under any ending is taken', (await filters()).some((f) => f.where === 'google.*' && f.body === '.wild'), await panel(`return p.querySelector('.filters-summary').textContent`));
		list = await filters();

		await blocker(`b.setAllowed('127.0.0.1', true)`);
		await sleep(300);
		check('with the blocker off on the site nothing of theirs is hidden, and there is no picker', (await c.hidden('labelled')) === false && (await c.pick('labelled')) === false);
		await blocker(`b.setAllowed('127.0.0.1', false)`);
		await blocker('b.own.flushed()');
		check('the file holds them', JSON.parse(readFileSync(join(profile, 'adblock', 'my-filters.json'), 'utf8')).filters.length === list.length);
		check('no errors in the page', !a.page.logs.concat(b.page.logs, c.page.logs, w.page.logs).some((l) => /exception|preload|Trusted/i.test(l)), a.page.logs.concat(b.page.logs, w.page.logs).join(' | ').slice(0, 300));
	} finally {
		await app.close();
	}
}

try {
	await run('first');
	await run('second');
} catch (error) {
	failed = true;
	console.log('FAIL', error.stack);
} finally {
	server.close();
}
process.exit(failed ? 1 : 0);
