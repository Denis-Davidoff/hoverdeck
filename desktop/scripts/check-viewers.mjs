// Scripted check of the viewers (step 8): the `hoverdeck-file:` protocol and its limits, and
// each kind of file in its viewer — a picture, an SVG whose script must not run, a PDF in
// Chromium's viewer, a recording, a video, CSV tables small and large, a spreadsheet, a
// Markdown preview that follows its editor, a JSON tree — and a viewer tab after a restart.
//
//   npm run build && node scripts/check-viewers.mjs [screenshot-dir]
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect, launch, root, sleep } from './cdp.mjs';

const require = createRequire(import.meta.url);
const shots = resolve(process.argv[2] ?? '.');
let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) {
		failed = true;
		throw new Error(name);
	}
};
const until = async (read, ok, ms = 10_000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(120);
		value = await read();
	}
	return value;
};

// The folder and its files.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-viewers-')));
const folder = join(base, 'project');
const outside = join(base, 'outside');
mkdirSync(join(folder, 'docs'), { recursive: true });
mkdirSync(outside);
const file = (rel) => join(folder, ...rel.split('/'));
copyFileSync(join(root, '..', 'media', 'icon.png'), file('pic.png'));
writeFileSync(file('vector.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" onload="top.__svgRan = 1"><script>top.__svgRan = 2</script><rect width="120" height="80" fill="#3794ff"/></svg>\n');
writeFileSync(join(outside, 'secret.png'), readFileSync(file('pic.png')));
symlinkSync(join(outside, 'secret.png'), file('link-out.png'));
// One second of a 440 Hz tone, 8 kHz mono 16-bit PCM.
{
	const rate = 8000;
	const samples = Buffer.alloc(rate * 2);
	for (let i = 0; i < rate; i++) {
		samples.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12000), i * 2);
	}
	const header = Buffer.alloc(44);
	header.write('RIFF', 0);
	header.writeUInt32LE(36 + samples.length, 4);
	header.write('WAVE', 8);
	header.write('fmt ', 12);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(rate, 24);
	header.writeUInt32LE(rate * 2, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write('data', 36);
	header.writeUInt32LE(samples.length, 40);
	writeFileSync(file('tone.wav'), Buffer.concat([header, samples]));
}
writeFileSync(file('data.csv'), 'name,city,note\nAda,"London, UK","said ""hello""\nthen left"\nGrace,Arlington,\nLinus,Helsinki,kernel\n');
writeFileSync(file('semi.csv'), 'a;b;c\n1;2;3\n4;5;6\n');
writeFileSync(file('big.csv'), `id,value\n${Array.from({ length: 300_000 }, (_, i) => `${i + 1},v${i + 1}`).join('\n')}\n`);
{
	const XLSX = require('xlsx');
	const book = XLSX.utils.book_new();
	XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Product', 'Price'], ['Tea', 3.5], ['Coffee', 4.25]]), 'Prices');
	XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Q1', 100], ['Q2', 250]]), 'Sales');
	XLSX.writeFile(book, file('book.xlsx'));
}
writeFileSync(file('readme.md'), [
	'# Viewer test',
	'',
	'See [the other page](docs/other.md) and [the web](https://example.com).',
	'',
	'![local](pic.png)',
	'',
	'```ts',
	'const answer: number = 42;',
	'```',
	'',
	'- [x] done',
	'- [ ] not done',
	'',
	'| a | b |',
	'|---|---|',
	'| 1 | 2 |',
	'',
	'<script>top.__mdRan = 1</script>',
	'<img src="nowhere.png" onerror="top.__mdRan = 2">',
	'<a href="javascript:top.__mdRan = 3">bad</a>',
	'',
].join('\n'));
writeFileSync(file('docs/other.md'), '# Other\n');
writeFileSync(file('data.json'), '{\n\t// settings\n\t"name": "hoverdeck",\n\t"list": [1, 2, 3,],\n\t"nested": { "deep": true }\n}\n');

const profile = join(base, 'profile');
mkdirSync(profile);
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [folder] }));

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Served</title>served'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const page = `http://127.0.0.1:${server.address().port}/served`;

async function session(body) {
	const app = await launch({ profile });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		await sleep(700);
		const electron = `process.mainModule.require('electron')`;
		const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
		const key = async (key, code, keyCode, modifiers = 0, text) => {
			await ui.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}) });
			await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
			await sleep(150);
		};
		const tabs = () => ui.evaluate(`[...document.querySelectorAll('.icon-tab')].map(t => t.textContent).join('|')`);
		const activeTab = () => ui.evaluate(`document.querySelector('.dv-active-tab .icon-tab')?.textContent ?? ''`);
		const openFile = async (rel) => {
			await command('quickOpen');
			await sleep(200);
			await ui.send('Input.insertText', { text: rel });
			const name = rel.split('/').pop();
			await until(() => ui.evaluate(`document.querySelector('.palette-item .palette-label')?.textContent`), (t) => t === name);
			await key('Enter', 'Enter', 13, 0, '\r');
			await until(activeTab, (t) => t.includes(name));
			await sleep(300);
		};
		/** The visible tab's panel. */
		const visible = `[...document.querySelectorAll('.editor-panel')].find((p) => p.offsetParent)`;
		const status = () => ui.evaluate(`(${visible})?.querySelector('.editor-status')?.textContent ?? ''`);
		const bar = () => ui.evaluate(`(() => { const b = (${visible})?.querySelector('.editor-bar'); return b && !b.hidden ? b.textContent : ''; })()`);
		await body({ app, ui, command, key, tabs, activeTab, openFile, visible, status, bar, electron });
		// The test Markdown carries an `onerror` on purpose. Chromium reports the CSP refusing it
		// as soon as any parser in this window reads the attribute, inert ones (DOMPurify's
		// DOMParser) included, though nothing runs and the sanitizer removes it (CLAUDE.md).
		const errors = ui.logs.filter((l) => /error|exception/i.test(l) && !/Failed to load resource/.test(l) && !/Executing inline event handler violates/.test(l));
		check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
		await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
		await Promise.race([app.close(), sleep(5000)]);
	} catch (error) {
		await app.close();
		throw error;
	}
}

try {
	await session(async ({ app, ui, command, key, tabs, activeTab, openFile, visible, status, bar, electron }) => {
		await until(() => ui.evaluate('document.title'), (t) => t.startsWith('project'));
		// A PDF and a video, made by Chromium itself.
		await app.mainEval(`(async () => {
			const { BrowserWindow } = ${electron};
			const fs = process.mainModule.require('fs');
			const w = new BrowserWindow({ show: false, width: 320, height: 240 });
			await w.loadURL('data:text/html,<h1>Page one</h1><p style="page-break-after:always">first</p><h1>Page two</h1>');
			fs.writeFileSync(${JSON.stringify(file('doc.pdf'))}, await w.webContents.printToPDF({}));
			const video = await w.webContents.executeJavaScript(\`new Promise((done) => {
				const c = document.createElement('canvas'); c.width = 160; c.height = 120; document.body.append(c);
				const g = c.getContext('2d'); let n = 0;
				const tick = setInterval(() => { g.fillStyle = n++ % 2 ? '#e33' : '#33e'; g.fillRect(0, 0, 160, 120); }, 40);
				const rec = new MediaRecorder(c.captureStream(25), { mimeType: 'video/webm' });
				const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
				rec.onstop = async () => { clearInterval(tick); const b = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (const x of b) s += String.fromCharCode(x); done(btoa(s)); };
				rec.start(); setTimeout(() => rec.stop(), 1200);
			})\`);
			fs.writeFileSync(${JSON.stringify(file('clip.webm'))}, Buffer.from(video, 'base64'));
			w.destroy();
			return 1;
		})()`);

		// The protocol.
		const url = await ui.evaluate(`window.hoverdeck.workspace.fileUrl('pic.png')`);
		check('a file of the folder has a hoverdeck-file address', typeof url === 'string' && /^hoverdeck-file:\/\/[0-9a-f]{32}\/pic\.png$/.test(url), url);
		const served = await ui.evaluate(`fetch(${JSON.stringify(url)}).then(async (r) => [r.status, r.headers.get('content-type'), (await r.arrayBuffer()).byteLength, r.headers.get('x-content-type-options')])`);
		check('it serves the bytes with their type', served[0] === 200 && served[1] === 'image/png' && served[2] === readFileSync(file('pic.png')).length && served[3] === 'nosniff', JSON.stringify(served));
		const ranged = await ui.evaluate(`fetch(${JSON.stringify(url)}, { headers: { Range: 'bytes=0-15' } }).then(async (r) => [r.status, r.headers.get('content-range'), (await r.arrayBuffer()).byteLength])`);
		check('a range request gets those bytes', ranged[0] === 206 && /^bytes 0-15\//.test(ranged[1]) && ranged[2] === 16, JSON.stringify(ranged));
		const token = url.split('/')[2];
		const refused = await ui.evaluate(`Promise.all([
			fetch('hoverdeck-file://${token}/..%2F..%2Fetc%2Fhosts').then((r) => r.status),
			fetch('hoverdeck-file://${token}/link-out.png').then((r) => r.status),
			fetch('hoverdeck-file://${'0'.repeat(32)}/pic.png').then((r) => r.status),
			window.hoverdeck.workspace.fileUrl('../outside/secret.png'),
		])`);
		check('a path out of the folder, a link out of it and another token are refused', refused[0] === 404 && refused[1] === 404 && refused[2] === 404 && refused[3] == null, JSON.stringify(refused));
		const svgUrl = await ui.evaluate(`window.hoverdeck.workspace.fileUrl('vector.svg')`);
		const svgCsp = await ui.evaluate(`fetch(${JSON.stringify(svgUrl)}).then((r) => r.headers.get('content-security-policy'))`);
		check('a document that could run script is served sandboxed', /sandbox/.test(svgCsp ?? '') && /default-src 'none'/.test(svgCsp ?? ''), svgCsp);

		// No web page can reach the scheme: browser tabs have their own session.
		await command('newBrowserTab');
		await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(page)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		const web = await connect(await app.waitFor((t) => t.url === page, 'the served page'), { quiet: true });
		const fromWeb = await web.evaluate(`fetch(${JSON.stringify(url)}).then((r) => 'reached ' + r.status, (e) => 'refused: ' + e.message)`);
		web.close();
		check('a web page in a browser tab cannot fetch it', fromWeb.startsWith('refused'), fromWeb);

		// A picture.
		await openFile('pic.png');
		const picture = await until(() => ui.evaluate(`(() => { const i = (${visible})?.querySelector('.image-picture'); return i && i.naturalWidth ? [i.naturalWidth, i.getBoundingClientRect().width] : null; })()`), (v) => !!v);
		check('a picture opens in its viewer, fitted', !!picture && picture[0] === 512 && picture[1] <= 512, JSON.stringify(picture));
		check('the status line says its size and zoom', /512×512.*KB.*Fit/.test(await until(status, (s) => s.includes('KB'))), await status());
		await ui.evaluate(`(${visible}).querySelector('.image-viewer').focus()`);
		await key('1', 'Digit1', 49, 0, '1');
		await key('+', 'Equal', 187, 0, '+');
		const zoomed = await ui.evaluate(`(${visible}).querySelector('.image-picture').getBoundingClientRect().width`);
		check('1 shows it at 100%, + zooms in', zoomed === 512 * 1.5 && (await status()).includes('150%'), `${zoomed} ${await status()}`);
		await key('0', 'Digit0', 48, 0, '0');
		check('0 fits it again', (await status()).includes('Fit'));
		writeFileSync(join(shots, 'viewer-image.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

		await openFile('vector.svg');
		const svg = await until(() => ui.evaluate(`(${visible})?.querySelector('.image-picture')?.naturalWidth ?? 0`), (w) => w > 0);
		await sleep(300);
		check('an SVG is drawn as a picture, its script not run', svg === 120 && (await ui.evaluate('typeof window.__svgRan')) === 'undefined', String(svg));

		// A PDF in Chromium's viewer.
		await openFile('doc.pdf');
		const pdfFrames = await until(() => app.mainEval(`JSON.stringify(${electron}.BrowserWindow.getAllWindows()[0].webContents.mainFrame.framesInSubtree.map((f) => f.url))`), (f) => f.includes('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai'), 15_000);
		check('a PDF opens in Chromium\'s viewer', pdfFrames.includes('chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai') && pdfFrames.includes('doc.pdf'), pdfFrames);
		await sleep(1200);
		writeFileSync(join(shots, 'viewer-pdf.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

		// A recording and a video.
		await openFile('tone.wav');
		check('a recording plays in the audio player, its length read', (await until(status, (s) => s.includes('0:01'))).includes('0:01'), await status());
		await openFile('clip.webm');
		check('a video opens in the video player, its size read', (await until(status, (s) => s.includes('160×120'), 15_000)).includes('160×120'), await status());
		const seek = await ui.evaluate(`(async () => { const v = (${visible}).querySelector('video'); v.currentTime = 0.8; await new Promise((r) => v.addEventListener('seeked', r, { once: true })); return v.currentTime; })()`);
		check('and seeks', seek > 0.5, String(seek));

		// Tables.
		await openFile('data.csv');
		const cells = () => ui.evaluate(`[...(${visible}).querySelectorAll('.grid-header span, .grid-row span')].map((s) => s.textContent).join('|')`);
		check('a CSV opens as a table, its header row named', (await until(status, (s) => s.includes('3 rows'))).includes('3 rows × 3 columns'), await status());
		const text = await cells();
		check('quoted commas, quotes and line breaks are read as RFC 4180 says', text.includes('name|city|note') && text.includes('London, UK') && text.includes('said "hello" ⏎ then left'), text.slice(0, 200));
		check('the delimiter is named', (await status()).includes('Comma'));
		await openFile('semi.csv');
		check('a semicolon-separated file is guessed as such', (await until(status, (s) => s.includes('Semicolon'))).includes('2 rows × 3 columns'), await status());
		await openFile('big.csv');
		// Numbers are grouped as the system's locale groups them: 300,000 or 300 000.
		check('a large CSV is read whole', /300\D?000 rows × 2 columns/.test(await until(status, (s) => /300\D?000/.test(s), 20_000)), await status());
		const drawn = await ui.evaluate(`(${visible}).querySelectorAll('.grid-row').length`);
		check('only the rows in view are drawn', drawn > 5 && drawn < 120, String(drawn));
		await ui.evaluate(`(() => { const g = (${visible}).querySelector('.grid'); g.scrollTop = g.scrollHeight; })()`);
		check('scrolling to the end shows the last row', (await until(cells, (t) => t.includes('v300000'))).includes('v300000'));
		await ui.evaluate(`(${visible}).querySelector('.grid-row .grid-cell').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))`);
		check('a click chooses a cell', (await ui.evaluate(`(${visible}).querySelectorAll('.grid-cell.selected').length`)) === 1);

		await openFile('book.xlsx');
		const sheetTabs = () => ui.evaluate(`[...(${visible}).querySelectorAll('.sheet-tab')].map((t) => t.textContent + (t.classList.contains('active') ? '*' : '')).join('|')`);
		check('a spreadsheet opens with a tab per sheet', (await until(sheetTabs, (t) => t.includes('Sales'), 15_000)) === 'Prices*|Sales', await sheetTabs());
		check('its cells as they are displayed', (await cells()).includes('Coffee|4.25') && (await status()).includes('3 rows × 2 columns'), await cells());
		await ui.evaluate(`[...(${visible}).querySelectorAll('.sheet-tab')][1].click()`);
		check('another sheet is a click away', (await until(cells, (t) => t.includes('Q2'))).includes('Q2|250') && (await sheetTabs()) === 'Prices|Sales*');

		// Markdown: text first, its preview beside it, following what is typed.
		await openFile('readme.md');
		check('Markdown opens as text', (await ui.evaluate(`!!(${visible}).querySelector('.monaco-editor')`)) && (await status()).includes('Open Preview'), await status());
		await command('openPreview');
		const preview = `[...document.querySelectorAll('.markdown-body')].find((b) => b.offsetParent)`;
		await until(() => ui.evaluate(`!!(${preview})?.querySelector('h1')`), (v) => v);
		const beside = await ui.evaluate(`document.querySelectorAll('.dv-groupview').length`);
		check('Open Preview puts the preview beside the text', beside >= 2 && (await tabs()).includes('readme.md|readme.md'), `${beside} groups, ${await tabs()}`);
		const md = await until(() => ui.evaluate(`(() => { const b = ${preview}; return { h1: b.querySelector('h1')?.id, img: b.querySelector('img:not([data-local-src="nowhere.png"])')?.getAttribute('src') ?? '', loaded: b.querySelector('img')?.naturalWidth ?? 0, code: [...b.querySelectorAll('pre.md-code span')].filter((s) => s.style.color).length, tasks: b.querySelectorAll('.md-task').length, table: b.querySelectorAll('td').length, scripts: b.querySelectorAll('script').length, handlers: b.innerHTML.includes('onerror'), js: b.innerHTML.includes('javascript:') }; })()`), (v) => v.code > 0 && v.loaded > 0);
		check('the preview has headings, its picture from the folder, coloured code, tasks and tables', md.h1 === 'viewer-test' && md.img.startsWith('hoverdeck-file://') && md.loaded === 512 && md.code > 0 && md.tasks === 2 && md.table === 2, JSON.stringify(md));
		check('and no script, handler or javascript: link of the file survives', md.scripts === 0 && !md.handlers && !md.js && (await ui.evaluate('typeof window.__mdRan')) === 'undefined', JSON.stringify(md));
		writeFileSync(join(shots, 'viewer-markdown.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
		// Typing in the editor shows in the preview.
		const [x, y] = await ui.evaluate(`(() => { const r = [...document.querySelectorAll('.editor-panel')].find((p) => p.offsetParent && p.querySelector('.monaco-editor')).querySelector('.view-lines').getBoundingClientRect(); return [r.left + 40, r.top + 8]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		}
		await sleep(200);
		// To the start of the document: Cmd+Up on macOS, Ctrl+Home elsewhere.
		await (process.platform === 'darwin' ? key('ArrowUp', 'ArrowUp', 38, 4) : key('Home', 'Home', 36, 2));
		await ui.send('Input.insertText', { text: 'Live line\n\n' });
		check('the preview follows what is typed', (await until(() => ui.evaluate(`(${preview})?.textContent ?? ''`), (t) => t.includes('Live line'))).includes('Live line'));
		// A relative link opens the file.
		await ui.evaluate(`(${preview}).querySelector('a[data-href="docs/other.md"]').click()`);
		check('a relative link opens that file', (await until(activeTab, (t) => t.includes('other.md'))).includes('other.md'), await activeTab());

		// JSON with comments, as a tree.
		await openFile('data.json');
		await command('openPreview');
		const tree = `[...document.querySelectorAll('.json-viewer')].find((b) => b.offsetParent)`;
		const rows = await until(() => ui.evaluate(`[...((${tree})?.querySelectorAll('.json-row') ?? [])].map((r) => r.textContent).join('|')`), (t) => t.includes('name'));
		check('JSON with comments and trailing commas is a tree', rows.includes('{ 3 keys }') && rows.includes('name: "hoverdeck"') && rows.includes('list: [ 3 items ]') && !(await bar()), rows);
		await ui.evaluate(`[...(${tree}).querySelectorAll('.json-row')].find((r) => r.textContent.startsWith('list')).click()`);
		check('a node opens on a click', (await until(() => ui.evaluate(`(${tree}).textContent`), (t) => t.includes('2: 3'))).includes('2: 3'));

		await command('closeTab');
		await sleep(200);
		// The text typed into readme.md is not saved: quitting asks, and the check answers Don't Save.
		await app.mainEval(`(globalThis.__hoverdeckAnswers = [1], 1)`);
	});

	// A viewer tab comes back with the window.
	await session(async ({ tabs }) => {
		const restored = await until(tabs, (t) => t.includes('pic.png') && t.includes('book.xlsx'), 10_000);
		check('viewer tabs come back after a restart', restored.includes('pic.png') && restored.includes('book.xlsx') && restored.includes('doc.pdf'), restored);
	});
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	process.exitCode = 1;
} finally {
	server.close();
	setTimeout(() => rmSync(base, { recursive: true, force: true }), 500);
}
