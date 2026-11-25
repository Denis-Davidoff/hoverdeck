// Scripted check of editor tabs (step 7): Monaco with TextMate colours, typing and saving,
// a file another program changes (clean and with edits of its own), a save that meets a
// conflict, Compare with Saved and two files compared, encodings, line endings, binary and
// large files, closing a tab or the window with unsaved changes.
//
//   npm run build && node scripts/check-editor.mjs [screenshot-dir]
//
// Native questions cannot be answered over CDP: the check answers them through the main
// process's seam (`globalThis.__hoverdeckAnswers`, see Workspace.ask) and reads what was asked.
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = resolve(process.argv[2] ?? '.');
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

const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-editor-')));
const folder = join(base, 'project');
mkdirSync(join(folder, 'src'), { recursive: true });
const file = (rel) => join(folder, ...rel.split('/'));
writeFileSync(file('src/a.ts'), '// A comment\nexport function greet(name: string): string {\n\treturn `Hello, ${name}!`;\n}\nconst n = 42;\n');
writeFileSync(file('src/b.ts'), 'export const b = 1;\n');
writeFileSync(file('crlf.txt'), 'one\r\ntwo\r\n');
writeFileSync(file('utf16.txt'), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('héllo\n', 'utf16le')]));
// "Привет" in Windows-1251: not valid UTF-8, so the encoding is guessed.
writeFileSync(file('ru.txt'), Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a]));
writeFileSync(file('image.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 1, 2, 3]));
writeFileSync(file('pairs.ts'), 'foo(bar("((", [1, { a: 2 }]));\n// (( [\n');
writeFileSync(file('pairs.toml'), 'x = [1, [2, {a = 3}]]\n');
writeFileSync(file('big.log'), 'x'.repeat(99) + '\n'.repeat(1) + ('line of a large log file\n').repeat(260_000));
const profile = join(base, 'profile');
mkdirSync(profile);
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [folder] }));

const app = await launch({ profile });
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(700);
	const electron = `process.mainModule.require('electron')`;
	const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const answer = (...answers) => app.mainEval(`(globalThis.__hoverdeckAnswers = ${JSON.stringify(answers)}, globalThis.__hoverdeckAsked = [], 1)`);
	const asked = () => app.mainEval(`JSON.stringify((globalThis.__hoverdeckAsked ?? []).map((a) => a.message))`).then((v) => JSON.parse(v ?? '[]'));
	const click = async (expression, button = 'left') => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button, clickCount: 1 });
		}
		await sleep(200);
	};
	const key = async (key, code, keyCode, modifiers = 0, text) => {
		await ui.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}) });
		await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
		await sleep(150);
	};
	const meta = process.platform === 'darwin' ? 4 : 2;
	const openFile = async (rel) => {
		await command('quickOpen');
		await sleep(200);
		await ui.send('Input.insertText', { text: rel });
		await until(() => ui.evaluate(`document.querySelector('.palette-item .palette-label')?.textContent`), (t) => t === rel.split('/').pop());
		await key('Enter', 'Enter', 13, 0, '\r');
		await until(() => ui.evaluate(`!!document.querySelector('.dv-active-tab') && document.querySelector('.dv-active-tab').textContent.includes(${JSON.stringify(rel.split('/').pop())})`), (v) => v);
	};
	/** The visible panel's parts. */
	const visible = `[...document.querySelectorAll('.editor-panel')].find((p) => p.offsetParent)`;
	const text = () => ui.evaluate(`(${visible})?.querySelector('.view-lines')?.innerText.replace(/\\u00a0/g, ' ') ?? ''`);
	const bar = () => ui.evaluate(`(() => { const b = (${visible})?.querySelector('.editor-bar'); return b && !b.hidden ? b.textContent : ''; })()`);
	const status = () => ui.evaluate(`(${visible})?.querySelector('.editor-status')?.textContent ?? ''`);
	const message = () => ui.evaluate(`(() => { const m = (${visible})?.querySelector('.editor-message'); return m && !m.hidden ? m.textContent : ''; })()`);
	const dirtyTab = () => ui.evaluate(`!!document.querySelector('.dv-active-tab .icon-tab.dirty')`);
	const typeAtEnd = async (insert) => {
		await click(`(${visible}).querySelector('.view-lines')`);
		// To the end of the document: Cmd+Down on macOS, Ctrl+End elsewhere.
		await (meta === 4 ? key('ArrowDown', 'ArrowDown', 40, 4) : key('End', 'End', 35, 2));
		await ui.send('Input.insertText', { text: insert });
		await sleep(200);
	};

	// Monaco and the colours.
	await openFile('src/a.ts');
	await until(text, (t) => t.includes('greet'), 15_000);
	await sleep(800);
	const colours = await ui.evaluate(`new Set([...(${visible}).querySelectorAll('.view-lines span span')].map((s) => getComputedStyle(s).color)).size`);
	check('a TypeScript file opens in Monaco with TextMate colours', colours >= 6, `${colours} colours`);
	check('the status line names position, indentation, encoding, line ends and language', /Ln 1, Col 1.*Tab Size: 4.*UTF-8.*LF.*TypeScript/.test(await status()), await status());
	check('a clean tab shows its close button, not the unsaved dot', !(await dirtyTab()) && (await ui.evaluate(`getComputedStyle(document.querySelector('.dv-active-tab .icon-tab-dirty')).display`)) === 'none');

	// Typing and saving.
	await typeAtEnd('const added = 1;');
	check('typing marks the tab as unsaved', await until(dirtyTab, (v) => v));
	// Text inserted over CDP arrives a word at a time, each its own undo step.
	for (let i = 0; i < 10 && (await dirtyTab()); i++) {
		await key('z', 'KeyZ', 90, meta);
	}
	check('Cmd+Z is the editor\'s undo', (await until(dirtyTab, (v) => !v)) === false && !(await text()).includes('added'), JSON.stringify((await text()).slice(-30)));
	await typeAtEnd('const added = 1;');
	await command('save');
	check('Save writes the file', (await until(() => readFileSync(file('src/a.ts'), 'utf8'), (t) => t.includes('const added = 1;'))).endsWith('const n = 42;\nconst added = 1;'));
	check('and the tab is clean again', !(await until(dirtyTab, (v) => !v)));

	// Another program writes the file.
	writeFileSync(file('src/a.ts'), '// rewritten elsewhere\n');
	check('a clean editor follows a change on disk', (await until(text, (t) => t.includes('rewritten elsewhere'))).includes('rewritten elsewhere'), JSON.stringify([await text(), await bar(), await dirtyTab()]));
	await key('z', 'KeyZ', 90, meta);
	check('and that reload can be undone', (await until(text, (t) => t.includes('greet'))).includes('greet'));
	await command('save');
	await until(() => readFileSync(file('src/a.ts'), 'utf8'), (t) => t.includes('greet'));
	await typeAtEnd('// mine');
	writeFileSync(file('src/a.ts'), '// theirs\n');
	check('an editor with changes of its own keeps them and says so', (await until(bar, (t) => t.includes('changed on disk'))).includes('changed on disk') && (await text()).includes('// mine'));
	await answer(2);
	await command('save');
	check('saving over it asks first', (await until(asked, (a) => a.length > 0))[0]?.includes('has changed on disk since you opened it'), JSON.stringify(await asked()));
	check('and Cancel leaves the disk alone', readFileSync(file('src/a.ts'), 'utf8') === '// theirs\n');
	await answer(1);
	await command('save');
	check('Compare opens the two side by side', (await until(() => ui.evaluate(`document.querySelector('.dv-active-tab')?.textContent ?? ''`), (t) => t.includes('on disk'))).includes('on disk ↔ yours'));
	const diffBar = await until(() => ui.evaluate(`[...document.querySelectorAll('.diff-panel')].find((p) => p.offsetParent)?.querySelector('.editor-bar')?.textContent ?? ''`), (t) => /change/.test(t));
	check('the comparison counts its changes', /Left: the file on disk.*\d+ changes?/.test(diffBar), diffBar);
	await click(`[...document.querySelectorAll('.diff-panel')].find((p) => p.offsetParent).querySelector('.bar-button.primary')`);
	check('Save Yours over the Disk Version writes it', (await until(() => readFileSync(file('src/a.ts'), 'utf8'), (t) => t.includes('// mine'))).includes('// mine'));
	await command('closeTab');
	await sleep(300);

	// Closing a tab with unsaved changes.
	await openFile('src/b.ts');
	await until(text, (t) => t.includes('export const b'));
	await typeAtEnd('// unsaved');
	await answer(2);
	await command('closeTab');
	check('closing an unsaved tab asks', (await until(asked, (a) => a.length > 0))[0] === 'Do you want to save the changes you made to b.ts?');
	check('and Cancel keeps it open', (await ui.evaluate(`document.querySelector('.dv-active-tab')?.textContent ?? ''`)).includes('b.ts'));
	await answer(1);
	await command('closeTab');
	check('Don\'t Save closes it and leaves the file', !(await until(() => ui.evaluate(`[...document.querySelectorAll('.icon-tab')].some((t) => t.textContent.includes('b.ts'))`), (v) => !v)) && readFileSync(file('src/b.ts'), 'utf8') === 'export const b = 1;\n');

	// Two files compared, through the Explorer.
	await click(`[...document.querySelectorAll('.explorer-row')].find((r) => r.textContent === 'src')`);
	await until(() => ui.evaluate(`[...document.querySelectorAll('.explorer-row')].some((r) => r.textContent === 'b.ts')`), (v) => v);
	await click(`[...document.querySelectorAll('.explorer-row')].find((r) => r.textContent === 'a.ts')`, 'right');
	await click(`[...document.querySelectorAll('.menu-item')].find((i) => i.textContent.includes('Select for Compare'))`);
	await click(`[...document.querySelectorAll('.explorer-row')].find((r) => r.textContent === 'b.ts')`, 'right');
	await click(`[...document.querySelectorAll('.menu-item')].find((i) => i.textContent.includes('Compare with a.ts'))`);
	check('Explorer → Compare with Selected opens a comparison', (await until(() => ui.evaluate(`document.querySelector('.dv-active-tab')?.textContent ?? ''`), (t) => t.includes('↔'))).includes('a.ts ↔ b.ts'));
	await command('closeTab');

	// Encodings and line endings.
	await openFile('crlf.txt');
	await until(text, (t) => t.includes('two'));
	check('a CRLF file says CRLF', (await status()).includes('CRLF'));
	await typeAtEnd('three');
	await command('save');
	check('and is saved with CRLF', (await until(() => readFileSync(file('crlf.txt'), 'latin1'), (t) => t.includes('three'))) === 'one\r\ntwo\r\nthree');
	await openFile('utf16.txt');
	await until(text, (t) => t.includes('héllo'));
	check('a UTF-16 file is read by its byte order mark', (await status()).includes('UTF-16 LE'), await status());
	await typeAtEnd('!');
	await command('save');
	const utf16 = await until(() => readFileSync(file('utf16.txt')), (b) => b.length > 14);
	check('and saved in UTF-16 with its mark', utf16[0] === 0xff && utf16[1] === 0xfe && utf16.subarray(2).toString('utf16le') === 'héllo\n!');
	await openFile('ru.txt');
	check('a file that is not UTF-8 says its encoding was guessed', (await until(bar, (t) => t.includes('not UTF-8'))).includes('Western (Windows 1252)'), await bar());
	await click(`(${visible}).querySelector('.editor-bar .bar-button')`);
	await click(`[...document.querySelectorAll('.menu-item')].find((i) => i.textContent.includes('Cyrillic (Windows 1251)'))`);
	check('Reopen with Encoding reads it again', (await until(text, (t) => t.includes('Привет'))).includes('Привет') && (await status()).includes('Windows 1251'), await status());
	await typeAtEnd('мир');
	await command('save');
	check('and saving keeps that encoding', (await until(() => readFileSync(file('ru.txt')), (b) => b.length > 7)).equals(Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2, 0x0a, 0xec, 0xe8, 0xf0])));

	// Files the editor does not take.
	await openFile('image.bin');
	check('a binary file is not opened as text', (await until(message, (t) => t.length > 0)).includes('not text'));
	await openFile('big.log');
	check('a large file opens as plain text, highlighting off', (await until(bar, (t) => t.includes('large file'))).includes('highlighting and the minimap are off') && (await status()).includes('Plain Text'), await status());

	writeFileSync(join(shots, 'editor.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	// Bracket pair colouring: the grammar's strings and comments are left out of the pairs, and a
	// language that comes with a grammar only still has brackets.
	const pairs = () => ui.evaluate(`[...(${visible}).querySelectorAll('.view-line')].sort((a, b) => parseFloat(a.style.top) - parseFloat(b.style.top)).map((l) => [...l.querySelectorAll('span span')].map((s) => { const c = [...s.classList].find((c) => c.startsWith('bracket-highlighting-')); return c ? '<' + s.textContent + c.slice(21) + '>' : s.textContent; }).join('')).join('\\n').replace(/\\u00a0/g, ' ')`);
	await openFile('pairs.ts');
	const ts = await until(pairs, (t) => t.includes('<(0>'), 15_000);
	check('brackets are coloured by depth, and those in strings and comments are left out', ts.startsWith('foo<(0>bar<(1>"((", <[2>1, <{3> a: 2 <}3><]2><)1><)0>;') && ts.includes('// (( ['), ts);
	await openFile('pairs.toml');
	const toml = await until(pairs, (t) => t.includes('<[0>'), 15_000);
	check('a language with a grammar only has its brackets coloured too', toml.startsWith('x = <[0>1, <[1>2, <{2>a = 3<}2><]1><]0>'), toml);

	const errors = ui.logs.filter((l) => /error|exception/i.test(l));
	check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));

	// Closing the window with unsaved changes.
	await openFile('src/b.ts');
	await until(text, (t) => t.includes('export const b'));
	await typeAtEnd('// saved on the way out');
	await answer(2);
	await app.mainEval(`(${electron}.BrowserWindow.getAllWindows()[0].close(), 1)`);
	check('closing the window with unsaved changes asks', (await until(asked, (a) => a.length > 0))[0] === 'Do you want to save the changes you made to 1 file?');
	check('and Cancel keeps it open', (await app.mainEval(`${electron}.BrowserWindow.getAllWindows().length`)) === 1);
	await answer(0);
	await app.mainEval(`(${electron}.BrowserWindow.getAllWindows()[0].close(), 1)`);
	check('Save All saves, then closes', (await until(() => readFileSync(file('src/b.ts'), 'utf8'), (t) => t.includes('on the way out'))).includes('on the way out')
		&& (await until(() => app.mainEval(`${electron}.BrowserWindow.getAllWindows().length`), (n) => n === 0)) === 0);
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error.message}`);
	}
	process.exitCode = 1;
} finally {
	await app.close();
	setTimeout(() => rmSync(base, { recursive: true, force: true }), 500);
}
