// Translate Page and Translate Selection (src/main/translate.ts, src/preload/page/translator.ts),
// no network: a stand-in for Google Translate on loopback, asked through the page's own
// right-click menu. A sentence with a link goes whole, code and editors are left alone, what the
// page adds or draws again follows, a clock and a page that puts its words back end it well,
// Show Original puts everything back; the card for a selection, its copy, errors, a restart.
//
//   npm run build && node scripts/check-translate.mjs [folder for screenshots]
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = process.argv[2];
const asked = [];
let refuse = 0;
/** Holds the answers back while it is unsettled. */
let held = Promise.resolve();
/** "Translates" by capitals, a space around every mark as the real one puts, `ich`-like reordering left out. */
const answer = (q, sl, tl) => {
	const text = (tl === 'de' ? '+' : '') + q.replace(/<a i=\d+ class="notranslate">.*?<\/a>|<[^>]+>|&\w+;|[^<&]+/g, (t) => (/^[<&]/.test(t) ? t : t.toUpperCase())).replace(/ ?<\/a><a/g, '</a> <a');
	return sl === 'auto' ? [text, /[а-я]/i.test(q) ? 'ru' : 'en'] : text;
};
const csp = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self'; require-trusted-types-for 'script'";
const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://x');
	const html = (body) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': csp }).end(`<!doctype html>${body}`);
	if (url.pathname === '/translate') {
		let body = '';
		req.on('data', (d) => body += d).on('end', async () => {
			const q = new URLSearchParams(body).getAll('q');
			asked.push({ q, sl: url.searchParams.get('sl'), tl: url.searchParams.get('tl'), headers: req.headers });
			await held;
			if (refuse) return res.writeHead(refuse).end();
			res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(q.map((t) => answer(t, url.searchParams.get('sl'), url.searchParams.get('tl')))));
		});
		return;
	}
	if (url.pathname === '/list.txt') return res.writeHead(200, { 'content-type': 'text/plain' }).end('||nothing.invalid^\n');
	if (url.pathname === '/russian.html') return html('<title>страница</title><p>Эта страница уже на русском языке, и переводить её незачем.</p>');
	if (url.pathname === '/page.html') {
		return html(`<html lang="en"><title>the page title</title><body>
<h1 id="h">A heading of the page</h1>
<p id="p">Sign in to your <a href="/x" id="link">account</a> now, with <code id="code">git push</code> after it.</p>
<p id="br">first line<br>second line</p>
<p id="no" translate="no">a brand name</p>
<p id="edit" contenteditable="true">text being written</p>
<input id="in" placeholder="search here" value="my own words"><textarea id="area" placeholder="a message">typed text</textarea>
<select id="sel"><option id="o1">no value here</option><option id="o2" value="2">has a value</option></select>
<ul id="list"><li>same words</li><li>same words</li></ul>
<p>It is <span id="clock">now</span></p>
<p id="war">words the page keeps</p>
<p id="war2">text the page sets again</p>
<p id="war3" title="a hint the page keeps">hinted</p>
<p id="turned">edited a little later</p>
<p id="renamed">Made by <b id="brand">brand people</b> with care</p>
<p id="lines">to be filled</p>
<div id="stage"><p id="away" title="a hint taken out">words taken out</p></div>
<div id="shadow"></div>
<div id="tall"></div><p id="far">far below the screen</p>
<script>
tall.style.height = '3000px';
shadow.attachShadow({mode:'open'}).append(Object.assign(document.createElement('p'), {textContent:'inside a shadow root'}));
window.nodes = [p.firstChild, link.firstChild, p.lastChild];
window.add = () => { const li = document.createElement('li'); li.textContent = 'a new row'; list.append(li); };
window.addKnown = () => { const li = document.createElement('li'); li.textContent = 'same words'; list.append(li); };
window.redraw = () => { h.firstChild.data = 'Another heading now'; };
window.startClock = () => { let n = 0; setInterval(() => { clock.firstChild.data = 'second number ' + 'abcdefghijklmnopqrstuvwxyz'[n++ % 26] + n; }, 200); };
window.fights = 0;
window.fight = () => new MutationObserver(() => { if (war.textContent !== 'words the page keeps') { window.fights++; war.firstChild.data = 'words the page keeps'; } }).observe(war, { characterData: true, subtree: true });
// Ends by itself far past what is allowed, so that a failure is one and not a tab that hangs.
window.fights2 = window.fights3 = 0;
window.fight2 = () => new MutationObserver(() => { if (war2.textContent !== 'text the page sets again' && window.fights2 < 3000) { window.fights2++; war2.textContent = 'text the page sets again'; } }).observe(war2, { childList: true, characterData: true, subtree: true });
window.fight3 = () => new MutationObserver(() => { if (war3.title !== 'a hint the page keeps' && window.fights3 < 3000) { window.fights3++; war3.title = 'a hint the page keeps'; } }).observe(war3, { attributes: true });
window.fill = () => lines.replaceChildren(...Array.from({ length: 12 }, (_, i) => ['line ' + 'abcdefghijkl'[i] + ' of many', document.createElement('br')]).flat());
window.late = () => stage.append(Object.assign(document.createElement('p'), { id: 'racing', textContent: 'edited on its way' }));
</script></body>`);
	}
	res.writeHead(404).end();
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;
process.env.HOVERDECK_TRANSLATE_URL = `${base}/translate`;
process.env.HOVERDECK_ADBLOCK_LISTS = `${base}/list.txt`;
const resourcesFile = join(mkdtempSync(join(tmpdir(), 'hoverdeck-translate-res-')), 'resources.json');
writeFileSync(resourcesFile, '[]');
process.env.HOVERDECK_ADBLOCK_RESOURCES = resourcesFile;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
	if (!ok) failed = true;
};
const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-translate-'));

async function start() {
	const app = await launch({ profile });
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	// A native menu cannot be pressed over CDP: what would be shown is kept, and its items pressed.
	await app.mainEval(`(() => { const { Menu } = process.mainModule.require('electron'); const build = Menu.buildFromTemplate.bind(Menu); Menu.buildFromTemplate = (items) => { if (items.some((i) => i.label === 'Inspect Element')) { globalThis.__menu = items; return { popup() {} }; } return build(items); }; })()`);
	let n = 0;
	const open = async (path) => {
		await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'newBrowserTab')`);
		const url = `${base}${path}?${++n}`;
		await ui.evaluate(`(async () => { const field = () => { const a = document.activeElement; return a?.classList.contains('browser-address') || a?.classList.contains('launcher-input') ? a : undefined; }; for (let k = 0; k < 50 && !field(); k++) await new Promise((r) => setTimeout(r, 100)); const a = field(); a.value = ${JSON.stringify(url)}; a.dispatchEvent(new Event('input', { bubbles: true })); a.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); a.form?.requestSubmit(); })()`);
		const page = await connect(await app.waitFor((t) => t.url === url, 'the page', 15_000));
		await sleep(600);
		const menu = async (x, y) => {
			// A tab just opened may not take its first press yet.
			for (let attempt = 0; attempt < 3; attempt++) {
				await app.mainEval('globalThis.__menu = undefined');
				for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x, y, button: 'right', buttons: 2, clickCount: 1 });
				for (let k = 0; k < 15; k++) {
					const labels = JSON.parse(await app.mainEval('JSON.stringify(globalThis.__menu?.map((i) => i.label ?? "-") ?? null)'));
					if (labels) return labels;
					await sleep(100);
				}
			}
			return [];
		};
		const press = (start) => app.mainEval(`globalThis.__menu.find((i) => i.label?.startsWith(${JSON.stringify(start)})).click()`);
		const into = (label) => app.mainEval(`globalThis.__menu.find((i) => i.submenu).submenu.find((i) => i.label.startsWith(${JSON.stringify(label)})).click()`);
		/** The card in its closed root, as only DevTools sees it. */
		const card = async () => {
			const { result } = await page.send('DOM.getDocument', { depth: -1, pierce: true });
			const found = [];
			const text = (node) => (node.nodeValue ?? '') + (node.children ?? []).map(text).join('|');
			const walk = (node, inside) => {
				if (inside && node.nodeType === 1) found.push({ id: node.nodeId, name: node.localName, text: text(node) });
				for (const child of node.children ?? []) walk(child, inside);
				for (const root of node.shadowRoots ?? []) walk(root, root.shadowRootType === 'closed');
			};
			walk(result.root, false);
			return found;
		};
		const cardButton = async (label) => {
			const node = (await card()).find((e) => e.name === 'button' && e.text === label);
			const { result } = await page.send('DOM.getBoxModel', { nodeId: node.id });
			const [x, y, , , x2, y2] = result.model.content;
			for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: (x + x2) / 2, y: (y + y2) / 2, button: 'left', buttons: 1, clickCount: 1 });
			await sleep(200);
		};
		const until = async (code, ms = 6000) => {
			for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await page.evaluate(code)) return true;
			return false;
		};
		const shot = async (name) => {
			if (!shots) return;
			const { result } = await page.send('Page.captureScreenshot', { format: 'png' });
			writeFileSync(join(shots, name), Buffer.from(result.data, 'base64'));
		};
		return { page, read: (e) => page.evaluate(e), menu, press, into, card, cardButton, until, shot };
	};
	return { app, open };
}
const textOf = async (t) => (await t.card()).map((e) => e.text).join(' ');

try {
	let { app, open } = await start();
	try {
		const t = await open('/page.html');
		let labels = await t.menu(500, 300);
		check('the page\'s menu offers a translation and other languages', labels.some((l) => l.startsWith('Translate Page into ')) && labels.includes('Translate Page into'), labels);
		check('nothing is sent before it is asked for', asked.length === 0);
		const original = await t.read('document.documentElement.outerHTML');
		await t.into('Russian');
		check('the page is translated', await t.until(`h.textContent === 'A HEADING OF THE PAGE' && far.textContent === 'FAR BELOW THE SCREEN'`), await t.read('document.body.innerText'));
		check('a sentence with a link in it went as one', asked.some((a) => a.q.includes('<a i=0>Sign in to your </a><a i=1>account</a><a i=2> now, with </a><a i=3 class="notranslate">git push</a><a i=4> after it.</a>')), asked.flatMap((a) => a.q));
		check('and came back node by node, code untouched', await t.read('p.textContent') === 'SIGN IN TO YOUR ACCOUNT NOW, WITH git push AFTER IT.' && await t.read('link.textContent.trim()') === 'ACCOUNT', await t.read('p.innerHTML'));
		check('in the page\'s own nodes', await t.read('nodes[0] === p.firstChild && nodes[1] === link.firstChild && nodes[2] === p.lastChild'));
		check('what is on screen went first', asked[0].q.length > 0 && asked[0].tl === 'ru' && asked[0].sl === 'auto', asked[0]);
		check('no cookie, no referrer, no address of the page', asked.every((a) => !a.headers.cookie && !a.headers.referer && !JSON.stringify(a.q).includes('127.0.0.1')));
		check('attributes, the title, a shadow root and lang', await t.read(`document.getElementById('in').placeholder === 'SEARCH HERE' && area.placeholder === 'A MESSAGE' && document.title === 'THE PAGE TITLE' && shadow.shadowRoot.textContent === 'INSIDE A SHADOW ROOT' && document.documentElement.lang === 'ru'`));
		check('a line break parts two sentences', await t.read(`br.innerHTML`) === 'FIRST LINE<br>SECOND LINE');
		check('names, editors, values and an option\'s own value are left', await t.read(`no.textContent + edit.textContent + document.getElementById('in').value + area.value + o1.textContent + o2.textContent`) === 'a brand nametext being writtenmy own wordstyped textno value hereHAS A VALUE', await t.read('sel.innerHTML'));
		check('the same words are asked for once', asked.flatMap((a) => a.q).filter((q) => q === 'same words').length === 1);
		check('a card says what was done', /Google Translate: English → Russian/.test(await textOf(t)), await textOf(t));
		await t.shot('translate-page.png');

		const before = asked.length;
		await t.read('addKnown()');
		await sleep(50);
		check('words already known are written at once', await t.read(`list.lastChild.textContent`) === 'SAME WORDS' && asked.length === before);
		await t.read('add(); redraw()');
		check('what the page adds and draws again is translated', await t.until(`list.lastChild.textContent === 'A NEW ROW' && h.textContent === 'ANOTHER HEADING NOW'`), await t.read('list.textContent + h.textContent'));

		await t.read('startClock(); fight(); war.firstChild.data = "words the page keeps"; 0');
		await sleep(3000);
		const settled = asked.length;
		await sleep(2500);
		check('a clock is not asked about for ever', asked.length === settled, `${settled} → ${asked.length}`);
		await t.read(`war.firstChild.data = 'other words'; 0`);
		await sleep(1000);
		const fights = await t.read('fights');
		await sleep(700);
		check('a page putting its words back is let be', fights > 0 && fights < 20 && await t.read('fights') === fights && await t.read('war.textContent') === 'words the page keeps', fights);

		await t.read(`fight2(); fight3(); war2.textContent = 'text the page sets again'; war3.title = 'a hint the page keeps'; 0`);
		await sleep(500);
		const more = await t.read('[fights2, fights3, war2.textContent, war3.title]');
		check('nor does one that sets the text or a hint anew go on for ever', more[0] > 0 && more[0] < 50 && more[1] > 0 && more[1] < 50 && more[2] === 'text the page sets again' && more[3] === 'a hint the page keeps', more);

		await t.read(`turned.contentEditable = 'true'; 0`);
		await sleep(100);
		check('made editable, a text is the page\'s own again', await t.read('turned.textContent') === 'edited a little later', await t.read('turned.textContent'));
		await t.read(`turned.contentEditable = 'false'; 0`);
		check('and translated when it no longer is', await t.until(`turned.textContent === 'EDITED A LITTLE LATER'`), await t.read('turned.textContent'));
		await t.read(`brand.classList.add('notranslate'); 0`);
		check('a name marked later is put back, the sentence around it kept', await t.until(`renamed.textContent === 'MADE BY brand people WITH CARE'`), await t.read('renamed.textContent'));
		let letGo;
		held = new Promise((resolve) => letGo = resolve);
		await t.read('late()');
		for (let k = 0; k < 40 && !asked.some((a) => a.q.includes('edited on its way')); k++) await sleep(50);
		await t.read(`racing.contentEditable = 'true'; 0`);
		letGo();
		await sleep(500);
		check('nor is an answer written into what became editable meanwhile', asked.some((a) => a.q.includes('edited on its way')) && await t.read('racing.textContent') === 'edited on its way', await t.read('racing.textContent'));
		await t.read('fill()');
		check('many lines filled in at once are one change', await t.until(`lines.textContent.includes('LINE A OF MANY') && lines.textContent.includes('LINE L OF MANY')`, 2000), await t.read('lines.textContent'));
		await t.read(`window.kept = away; away.remove(); 0`);

		labels = await t.menu(500, 300);
		check('the menu then offers the original', labels.includes('Show Original'), labels);
		await t.press('Show Original');
		await sleep(300);
		check('and puts it back', await t.read(`[p, br, sel, no].map((e) => e.innerHTML).every((x) => ${JSON.stringify(original)}.includes(x)) && document.title === 'the page title' && document.documentElement.lang === 'en' && area.placeholder === 'a message' && shadow.shadowRoot.textContent === 'inside a shadow root' && list.firstChild.textContent === 'same words' && h.textContent === 'Another heading now'`), await t.read('document.body.innerText'));
		await t.read('stage.append(kept); 0');
		await sleep(100);
		check('what was out of the page then is put back as it returns', await t.read(`away.textContent + '|' + away.title`) === 'words taken out|a hint taken out', await t.read('away.outerHTML'));
		labels = await t.menu(500, 300);
		check('the language chosen is the one offered next', labels.includes('Translate Page into Russian'), labels);

		// A selection.
		await t.read(`getSelection().selectAllChildren(br)`);
		const at = await t.read(`(() => { const r = br.getBoundingClientRect(); return { x: r.left + 20, y: r.top + 8 }; })()`);
		labels = await t.menu(at.x, at.y);
		check('selected text has its own item', labels.some((l) => /^Translate “first line second line” into Russian$/.test(l)), labels);
		await t.press('Translate “');
		for (let k = 0; k < 30 && !/SECOND/.test(await textOf(t)); k++) await sleep(100);
		check('a card shows its translation', /FIRST LINE\s+SECOND LINE/.test(await textOf(t)) && /English → Russian/.test(await textOf(t)), await textOf(t));
		await t.shot('translate-selection.png');
		check('and the page cannot see into it', await t.read(`[...document.querySelectorAll('[popover]')].every((e) => e.shadowRoot === null && !e.textContent)`));
		await app.mainEval(`process.mainModule.require('electron').clipboard.writeText('-')`);
		await t.cardButton('Copy');
		check('Copy copies it and closes the card', /FIRST LINE/.test(await app.mainEval(`process.mainModule.require('electron').clipboard.readText()`)) && !(await t.card()).length);

		refuse = 429;
		await t.menu(500, 300);
		await t.press('Translate Page into Russian');
		for (let k = 0; k < 30 && !/too many/.test(await textOf(t)); k++) await sleep(100);
		check('a refusal is said, the page left as it was', /too many requests/.test(await textOf(t)) && await t.read('p.textContent') === 'Sign in to your account now, with git push after it.', await textOf(t));
		refuse = 0;
		await t.menu(500, 300);
		await t.into('Russian');
		check('and trying again works', await t.until(`p.textContent.startsWith('SIGN IN')`));
		await t.until(`away.textContent === 'WORDS TAKEN OUT'`);
		await t.read(`away.remove(); 0`);
		await t.menu(500, 300);
		await t.into('German');
		check('another language starts from the page\'s own words', await t.until(`h.textContent === '+ANOTHER HEADING NOW'`), await t.read('h.textContent'));
		await t.read('stage.append(kept); 0');
		check('and what comes back in the one before follows', await t.until(`away.textContent === '+WORDS TAKEN OUT' && away.title === '+A HINT TAKEN OUT'`), await t.read('away.outerHTML'));
		await t.menu(500, 300);
		await t.into('Russian');
		await t.until(`h.textContent === 'ANOTHER HEADING NOW'`);
		const many = asked.length;
		await t.page.send('Page.reload', {});
		await sleep(1200);
		check('a page loaded again is the original, and nothing more is asked', await t.read('p.textContent.startsWith("Sign in")') && asked.length === many);

		const ru = await open('/russian.html');
		await ru.menu(500, 300);
		await ru.into('Russian');
		for (let k = 0; k < 30 && !/already/.test(await textOf(ru)); k++) await sleep(100);
		check('a page already in that language is said to be', /already in Russian/.test(await textOf(ru)) && await ru.read('document.querySelector("p").textContent.startsWith("Эта страница")'), await textOf(ru));
		check('no errors in the pages', ![...t.page.logs, ...ru.page.logs].some((l) => /exception|Trusted|Refused|violat/i.test(l)), [...t.page.logs, ...ru.page.logs].join(' | ').slice(0, 600));
	} finally {
		await app.close();
	}
	check('the language is kept in the profile', JSON.parse(readFileSync(join(profile, 'translate.json'), 'utf8')).target === 'ru');
} catch (error) {
	failed = true;
	console.log('FAIL', error.stack);
} finally {
	server.close();
}
process.exit(failed ? 1 : 0);
