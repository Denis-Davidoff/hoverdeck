// Scripted check of terminal tabs (step 5): a real shell in a tab, typing, resizing, a flood
// of output, paste cleaning, copy, the shell ending and starting again, and closing.
//
//   npm run build && node scripts/check-terminal.mjs [screenshot-dir]
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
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
/** A marker no other process on the machine has in its command line. */
const marker = `${Math.floor(Math.random() * 9e6) + 1e6}`;
const sleeping = () => {
	try {
		return execFileSync('pgrep', ['-f', `sleep ${marker}`], { encoding: 'utf8' }).trim();
	} catch {
		return '';
	}
};

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Linked</title>linked'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const link = `http://127.0.0.1:${server.address().port}/linked`;

const app = await launch();
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(500);
	const electron = `process.mainModule.require('electron')`;
	// The real clipboard is left alone: main's copy is recorded, its paste answered.
	await app.mainEval(`(() => { const c = ${electron}.clipboard; globalThis.__copied = []; c.writeText = (t) => { globalThis.__copied.push(t); }; c.readText = () => globalThis.__paste ?? ''; })()`);
	const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const screen = () => ui.evaluate(`(() => { const rows = [...document.querySelectorAll('.terminal')].find(t => t.offsetParent)?.querySelector('.xterm-rows'); return rows ? [...rows.children].map(r => r.textContent.replace(/\\u00a0/g, ' ').trimEnd()).join('\\n') : ''; })()`);
	const type = (text) => ui.send('Input.insertText', { text });
	const key = async (key, code, keyCode, modifiers = 0, text) => {
		await ui.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, modifiers, ...(text ? { text } : {}) });
		await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode, modifiers });
		await sleep(80);
	};
	const enter = () => key('Enter', 'Enter', 13, 0, '\r');
	const run = async (line) => {
		await type(line);
		await enter();
	};
	const clickAt = async (expression) => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		}
		await sleep(300);
	};
	const meta = process.platform === 'darwin' ? 4 : 2 | 8; // ⌘, or Ctrl+Shift

	await command('newTerminal');
	check('New Terminal opens a terminal tab', !!(await until(() => ui.evaluate(`!!document.querySelector('.terminal .xterm')`), (v) => v)));
	const title = await until(() => ui.evaluate(`[...document.querySelectorAll('.icon-tab')].map(t => t.textContent).join('|')`), (t) => !t.endsWith('|Terminal'));
	check('the tab is named after the shell', /zsh|bash|sh|fish/.test(title), title);
	check('the terminal has the keyboard', await ui.evaluate(`document.activeElement?.classList.contains('xterm-helper-textarea')`));

	await run('echo hover-$((40+2))');
	check('a command typed runs in a real shell', (await until(screen, (s) => s.includes('hover-42'))).includes('hover-42'));

	const size = await ui.evaluate(`(() => { const t = [...document.querySelectorAll('.terminal .xterm-rows')].find(r => r.offsetParent); return t.children.length; })()`);
	await run('stty size');
	const stty = (await until(screen, (s) => /^\d+ \d+$/m.test(s))).match(/^(\d+) (\d+)$/m);
	check('the shell has the size the panel shows', !!stty && Number(stty[1]) === size, `${stty?.[0]} vs ${size} rows`);

	// The width changing while a shell starts (the sidebar or the chat laid out just then): the
	// PTY must end with xterm's width, or zsh's end-of-line mark (%) and its padding wrap onto a
	// line of their own at every prompt.
	await command('newTerminal');
	await command('toggleSidebar');
	await until(() => ui.evaluate(`[...document.querySelectorAll('.terminal')].filter(t => t.offsetParent).length`), (n) => n >= 1);
	await sleep(1500);
	const shownCols = await ui.evaluate(`(() => { const t = [...document.querySelectorAll('.terminal')].find(x => x.offsetParent); const m = t.querySelector('.xterm-char-measure-element'); const w = m.getBoundingClientRect().width / m.textContent.length; return Math.floor(t.querySelector('.xterm-screen').getBoundingClientRect().width / w + 0.01); })()`);
	await run('stty size');
	const sttyCols = (await until(screen, (s) => /^\d+ \d+$/m.test(s), 15_000)).match(/^(\d+) (\d+)$/m);
	check('a width changed while the shell starts reaches the shell', !!sttyCols && Number(sttyCols[2]) === shownCols, `${sttyCols?.[0]} vs ${shownCols} columns`);
	await command('toggleSidebar');
	await command('closeTab');
	await sleep(500);

	// A flood: the shell is paused while xterm catches up, and nothing is lost.
	await run('seq 1 200000 | tail -n 1; seq 1 60000; echo flood-$((7*6))');
	const flood = await until(screen, (s) => s.includes('flood-42'), 30_000);
	check('a flood of output arrives whole and in order', flood.includes('flood-42') && flood.includes('60000'), flood.split('\n').filter(Boolean).slice(-3).join(' / '));

	// Paste: an escape sequence in the clipboard cannot end the shell's bracketed paste.
	await app.mainEval(`globalThis.__paste = 'echo pasted\\x1b[201~; echo not-run'`);
	await key(process.platform === 'darwin' ? 'v' : 'V', 'KeyV', 86, meta);
	const pasted = await until(screen, (s) => s.includes('pasted[201~'));
	check('a paste is cleaned of control characters', pasted.includes('echo pasted[201~; echo not-run') && !pasted.includes('\x1b'), pasted.split('\n').filter(Boolean).at(-1));
	check('and does not run by itself', !/^not-run$/m.test(await screen()));
	await key('c', 'KeyC', 67, 2); // Ctrl+C clears the line.

	// Copy: select all, then copy, both through the keyboard.
	await run('echo copy-me');
	await until(screen, (s) => s.includes('copy-me'));
	if (process.platform === 'darwin') {
		await key('a', 'KeyA', 65, 4);
		await key('c', 'KeyC', 67, 4);
	}
	const copied = await app.mainEval(`globalThis.__copied.at(-1) ?? ''`);
	check('copy puts the selection on the clipboard', process.platform !== 'darwin' || copied.includes('copy-me'), JSON.stringify(copied.slice(-40)));

	await command('clearTerminal');
	check('Clear Terminal clears the screen', !(await until(screen, (s) => !s.includes('copy-me'))).includes('copy-me'));

	check('and the selection with it', !(await ui.evaluate(`[...document.querySelectorAll('.terminal')].some(t => t.offsetParent && t.querySelector('.xterm-selection')?.children.length)`)));

	// An address in the output: ⌘-click (Ctrl-click) opens it in a browser tab here.
	await run(`echo ${link}`);
	await until(screen, (s) => s.includes(`\n${link}`));
	const [lx, ly] = await ui.evaluate(`(() => {
		const terminal = [...document.querySelectorAll('.terminal')].find(t => t.offsetParent);
		const rows = [...terminal.querySelector('.xterm-rows').children];
		const index = rows.findLastIndex(r => r.textContent.replace(/\\u00a0/g, ' ').trimEnd() === ${JSON.stringify(link)});
		const box = rows[index].getBoundingClientRect();
		return [box.left + 40, box.top + box.height / 2];
	})()`);
	const modifier = process.platform === 'darwin' ? 4 : 2;
	for (const x of [lx - 10, lx]) {
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y: ly, modifiers: modifier });
		await sleep(150);
	}
	await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: lx, y: ly, button: 'left', clickCount: 1, modifiers: modifier });
	await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lx, y: ly, button: 'left', clickCount: 1, modifiers: modifier });
	const opened = await app.waitFor((t) => t.url === link, 'the linked page', 8000).then(() => true, () => false);
	// A link is a quick look: a mini window, not a tab (only ⌘T and New Tab make one).
	const inMini = await until(() => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/mini.html')).length`), (n) => n === 1);
	check('a ⌘-click on an address opens it in a mini window', opened && inMini === 1, `${opened} ${inMini}`);
	await app.mainEval(`(process.mainModule.require('electron').BrowserWindow.getAllWindows().filter(w => w.webContents.getURL().endsWith('/mini.html')).forEach(w => w.close()), 1)`);
	await sleep(300);

	// The shell ends; Enter starts another.
	await run('exit 3');
	const ended = await until(screen, (s) => s.includes('exited with code 3'));
	check('the end of the shell is said, with its code', ended.includes('exited with code 3'), ended.split('\n').filter(Boolean).slice(-4).join(' / '));
	await enter();
	await run('echo again-$((1+1))');
	check('Enter starts a new shell', (await until(screen, (s) => s.includes('again-2'))).includes('again-2'));
	await run('printf "\\033[1;32mgreen\\033[0m \\033[34mblue\\033[0m plain\\n"; ls -la / | head -n 8');
	await sleep(400);
	writeFileSync(join(shots, 'terminal.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

	// Closing the tab ends the shell and the jobs it started.
	await run(`sleep ${marker} &`);
	const started = await until(sleeping, (p) => p !== '');
	check('a background job runs', started !== '');
	await command('closeTab');
	const gone = await until(sleeping, (p) => p === '');
	check('closing the tab ends the shell and its jobs', gone === '', gone);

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
	// Nothing left behind if a check failed half way.
	const left = sleeping();
	if (left) {
		execFileSync('kill', left.split('\n'));
	}
}
