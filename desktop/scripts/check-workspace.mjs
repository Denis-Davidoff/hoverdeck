// Scripted check of the workspace (step 6): a folder reopened at start, the Explorer and its
// watching, Go to File, the command palette, a terminal in the folder, the tabs coming back
// after a restart, and paths that lead out of the folder refused.
//
//   npm run build && node scripts/check-workspace.mjs [screenshot-dir]
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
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

// A folder to work in, and a profile that remembers it as the last one open.
const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-ws-')));
const folder = join(base, 'project');
const outside = join(base, 'outside');
mkdirSync(join(folder, 'src', 'nested'), { recursive: true });
mkdirSync(join(folder, 'ignored'));
mkdirSync(join(folder, '.git'));
mkdirSync(outside);
writeFileSync(join(folder, 'README.md'), '# Project\n');
writeFileSync(join(folder, '.gitignore'), 'ignored/\n');
writeFileSync(join(folder, 'src', 'a.ts'), 'export const a = 1;\n');
writeFileSync(join(folder, 'src', 'nested', 'b.md'), '# B\n');
writeFileSync(join(folder, 'ignored', 'x.txt'), 'not listed in Go to File\n');
writeFileSync(join(folder, '.git', 'HEAD'), 'ref: refs/heads/main\n');
writeFileSync(join(outside, 'secret.txt'), 'outside the folder\n');
symlinkSync(join(outside, 'secret.txt'), join(folder, 'link-out.txt'));
const profile = join(base, 'profile');
mkdirSync(profile);
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [folder] }));

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Served</title>served'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const page = `http://127.0.0.1:${server.address().port}/served`;

/** One run of the application against the profile; `body` gets the helpers. */
async function session(body) {
	const app = await launch({ profile });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		await sleep(700);
		const electron = `process.mainModule.require('electron')`;
		const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
		const clickAt = async (expression) => {
			const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
			for (const type of ['mousePressed', 'mouseReleased']) {
				await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
			}
			await sleep(200);
		};
		const rows = () => ui.evaluate(`[...document.querySelectorAll('.explorer-row')].map(r => r.querySelector('.explorer-name').textContent).join(',')`);
		const row = (name) => `[...document.querySelectorAll('.explorer-row')].find(r => r.querySelector('.explorer-name').textContent === ${JSON.stringify(name)})`;
		const tabs = () => ui.evaluate(`[...document.querySelectorAll('.icon-tab')].map(t => t.textContent).join('|')`);
		const key = async (key, code, keyCode, text) => {
			await ui.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
			await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
			await sleep(100);
		};
		const typeIn = async (text) => {
			await ui.send('Input.insertText', { text });
			await sleep(200);
		};
		await body({ app, ui, command, clickAt, rows, row, tabs, key, typeIn, electron });
		const errors = ui.logs.filter((l) => /error|exception/i.test(l));
		check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
		// Quit as a person would, so the page gets to save its layout on the way out.
		await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
		await Promise.race([app.close(), sleep(5000)]);
	} catch (error) {
		await app.close();
		throw error;
	}
}

try {
	await session(async ({ app, ui, command, clickAt, rows, row, tabs, key, typeIn }) => {
		check('the last folder opens with the application', (await until(() => ui.evaluate('document.title'), (t) => t.startsWith('project'))).startsWith('project — HoverDeck'));
		const top = await until(rows, (r) => r.includes('src'));
		check('the Explorer lists it, folders first, without .git', top === 'ignored,src,.gitignore,link-out.txt,README.md', top);

		await clickAt(row('src'));
		check('a click opens a folder', (await until(rows, (r) => r.includes('a.ts'))).includes('nested,a.ts'), await rows());
		await clickAt(row('a.ts'));
		const text = () => ui.evaluate(`[...document.querySelectorAll('.editor-panel')].find(p => p.offsetParent)?.querySelector('.view-lines')?.innerText.replace(/\\u00a0/g, ' ') ?? ''`);
		check('a click on a file opens it in a tab', (await until(text, (t) => t.includes('export const a'), 15_000)).includes('export const a = 1;') && (await tabs()).includes('a.ts'));

		writeFileSync(join(folder, 'src', 'c.ts'), 'export const c = 3;\n');
		check('a file made on disk appears in the tree', (await until(rows, (r) => r.includes('c.ts'))).includes('c.ts'));
		writeFileSync(join(folder, 'src', 'a.ts'), 'export const a = 2;\n');
		check('a file changed on disk is shown again', (await until(text, (t) => t.includes('a = 2'))).includes('a = 2'));

		// Paths that lead out of the folder are refused by main, whatever the renderer asks.
		const escape = await ui.evaluate(`window.hoverdeck.workspace.list('../outside')`);
		const dotdot = await ui.evaluate(`window.hoverdeck.workspace.readText('src/../../outside/secret.txt')`);
		const link = await ui.evaluate(`window.hoverdeck.workspace.readText('link-out.txt')`);
		check('a path out of the folder is refused', typeof escape === 'string' && 'error' in dotdot, JSON.stringify([escape, dotdot]));
		check('so is a link that points out of it', 'error' in link && !JSON.stringify(link).includes('outside the folder\\n'), JSON.stringify(link));

		// Go to File.
		await command('quickOpen');
		check('Go to File opens the box', await until(() => ui.evaluate(`document.activeElement?.className === 'palette-input'`), (v) => v));
		await typeIn('b.md');
		const first = await until(() => ui.evaluate(`document.querySelector('.palette-item .palette-label')?.textContent`), (t) => t === 'b.md');
		check('it finds a file by name', first === 'b.md', first);
		await key('Enter', 'Enter', 13, '\r');
		check('Enter opens it', (await until(tabs, (t) => t.includes('b.md'))).includes('b.md'));
		await command('quickOpen');
		await typeIn('x.txt');
		const ignored = await until(() => ui.evaluate(`document.querySelector('.palette-note')?.textContent ?? ''`), (t) => t !== '' && t !== 'Listing files…');
		check('a file .gitignore names is not offered', ignored === 'No matching files.', ignored);
		await key('Escape', 'Escape', 27);

		// The command palette.
		await command('commandPalette');
		await typeIn('toggle side');
		const label = await until(() => ui.evaluate(`document.querySelector('.palette-item .palette-label')?.textContent`), (t) => !!t);
		check('the command palette finds a command', label === 'View: Toggle Sidebar', label);
		await key('Enter', 'Enter', 13, '\r');
		check('and runs it', await until(() => ui.evaluate(`document.body.classList.contains('sidebar-hidden')`), (v) => v));
		await command('toggleSidebar');
		check('Cmd+B shows the sidebar again', !(await ui.evaluate(`document.body.classList.contains('sidebar-hidden')`)));

		// A terminal starts in the folder.
		await command('newTerminal');
		await sleep(1200);
		await ui.send('Input.insertText', { text: 'pwd' });
		await key('Enter', 'Enter', 13, '\r');
		const screen = await until(() => ui.evaluate(`[...document.querySelectorAll('.terminal')].find(t => t.offsetParent)?.querySelector('.xterm-rows')?.textContent ?? ''`), (s) => s.includes(folder));
		check('a terminal starts in the open folder', screen.includes(folder));

		await command('newBrowserTab');
		await sleep(400);
		await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(page)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
		await app.waitFor((t) => t.url === page, 'the served page');
		await sleep(800);
		writeFileSync(join(shots, 'workspace.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
	});

	await session(async ({ app, ui, rows, tabs }) => {
		const restored = await until(tabs, (t) => t.includes('Served') && t.includes('a.ts') && t.includes('b.md'), 10_000);
		check('after a restart, the tabs come back', ['a.ts', 'b.md', 'Served'].every((t) => restored.includes(t)) && /zsh|bash|sh|Terminal|@/.test(restored), restored);
		check('the page is loaded at its address again', !!(await app.waitFor((t) => t.url === page, 'the page again').catch(() => undefined)));
		check('and the Explorer keeps its open folders', (await until(rows, (r) => r.includes('a.ts'))).includes('a.ts'));

		await ui.evaluate(`window.hoverdeck.workspace.open(null)`);
		check('Close Folder empties the Explorer', await until(() => ui.evaluate(`!!document.querySelector('.explorer-empty:not([hidden]) .explorer-recent-item')`), (v) => v));
		check('and the window goes back to the welcome tab', (await until(tabs, (t) => t === 'Welcome')) === 'Welcome', await tabs());
		const refused = await ui.evaluate(`window.hoverdeck.workspace.open('/')`);
		check('a folder that is not a recent one cannot be opened from the page', typeof refused === 'string', refused);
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
