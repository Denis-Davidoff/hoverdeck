// Scripted check of projects across windows: chips reordered by a drop, a project moved to a
// window of its own from its chip's menu with its page (not loaded again), its shell (with what
// it printed) and its conversations, moved back to the main window (which closes the emptied
// one), and the windows coming back after a restart.
//
//   npm run build && node scripts/check-windows.mjs [screenshot-dir]
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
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
const until = async (read, ok, ms = 10000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(150);
		value = await read();
	}
	return value;
};

const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-windows-')));
const alpha = join(base, 'alpha');
const beta = join(base, 'beta');
for (const folder of [alpha, beta]) {
	mkdirSync(folder);
	writeFileSync(join(folder, 'README.md'), `# ${folder}\n`);
}
const profile = join(base, 'profile');
mkdirSync(profile);
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [alpha, beta], open: [alpha, beta], active: alpha }));

// A page that remembers when it was loaded: the same number after the move means no reload.
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<title>Moving page</title><script>window.__born = Math.random()</script>moving'));
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const pageUrl = `http://127.0.0.1:${server.address().port}/moving`;

const electron = `process.mainModule.require('electron')`;
const appPages = async (app) => (await app.targets()).filter((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'));
const chips = (ui) => ui.evaluate(`[...document.querySelectorAll('.project-tab')].map((c) => (c.classList.contains('active') ? '*' : '') + c.dataset.path.split('/').pop()).join('|')`);
const born = (app) => app.mainEval(`Promise.all(${electron}.webContents.getAllWebContents().filter((w) => w.getURL() === ${JSON.stringify(pageUrl)}).map((w) => w.executeJavaScript('window.__born')))`);
const screen = (ui) => ui.evaluate(`(() => { const rows = [...document.querySelectorAll('.terminal')].find((t) => t.offsetParent)?.querySelector('.xterm-rows'); return rows ? [...rows.children].map((r) => r.textContent.replace(/\\u00a0/g, ' ').trimEnd()).join('\\n') : ''; })()`);
const typeLine = async (ui, text) => {
	await ui.send('Input.insertText', { text });
	await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
	await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};
const menuItem = async (ui, path, label) => {
	await ui.evaluate(`(() => { const c = [...document.querySelectorAll('.project-tab')].find((x) => x.dataset.path === ${JSON.stringify(path)}); const r = c.getBoundingClientRect(); c.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 10, clientY: r.top + 10, button: 2 })); })()`);
	const labels = await until(() => ui.evaluate(`[...document.querySelectorAll('.menu .menu-item .menu-label')].map((l) => l.textContent)`), (l) => l.length > 0);
	const at = labels.indexOf(label);
	if (at >= 0) {
		await ui.evaluate(`document.querySelectorAll('.menu .menu-item')[${at}].click()`);
	}
	return labels;
};

let app = await launch({ profile, layout: 'sidebar' });
try {
	const first = await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window');
	const ui = await connect(first);
	await until(() => chips(ui), (c) => c === '*alpha|beta');
	const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('hoverdeck://'))?.webContents.send('app:command', ${JSON.stringify(name)})`);

	// A page and a shell in alpha.
	await command('newBrowserTab');
	await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(pageUrl)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	const before = await until(() => born(app), (b) => b.length === 1 && typeof b[0] === 'number');
	check('a page is open in alpha', before.length === 1, JSON.stringify(before));
	await command('newTerminal');
	await until(() => ui.evaluate(`document.activeElement?.classList.contains('xterm-helper-textarea')`), Boolean);
	await sleep(800);
	await typeLine(ui, 'echo moved-$((6*7))');
	const printed = await until(() => screen(ui), (s) => s.includes('moved-42'));
	check('a shell in alpha printed its line', printed.includes('moved-42'));

	// A message being written in alpha's conversation, which goes along as a draft.
	const mainChat = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/') && t.url.includes('w=main'), 'the main window\'s chat', 20_000));
	await until(() => mainChat.evaluate(`!!document.querySelector('textarea')`), Boolean, 15000);
	await mainChat.evaluate(`document.querySelector('textarea').focus()`);
	await mainChat.send('Input.insertText', { text: 'draft for alpha' });
	await sleep(1200);

	// The dropdown's list open, dropping beta's row before alpha's puts it first.
	await ui.evaluate(`document.querySelector('.project-current').click()`);
	check('the dropdown opens its list', await ui.evaluate(`!document.querySelector('.project-menu').hidden`));
	await ui.evaluate(`(() => {
		const [a, b] = [...document.querySelectorAll('.project-tab')];
		const dt = new DataTransfer();
		dt.setData('application/x-hoverdeck-project', JSON.stringify({ folder: b.dataset.path, key: 'main' }));
		const r = a.getBoundingClientRect();
		a.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 5 }));
		document.querySelector('.project-current').click();
	})()`);
	check('a chip dropped before another moves there', (await until(() => chips(ui), (c) => c === 'beta|*alpha')) === 'beta|*alpha');

	// Move to New Window, from alpha's menu.
	const labels = await menuItem(ui, alpha, 'Move to New Window');
	check('the chip\'s menu offers a new window and Close', labels.includes('Move to New Window') && labels.some((l) => l.startsWith('Close')), labels.join(' | '));
	const second = await until(() => appPages(app), (p) => p.length === 2);
	check('a second window opens', second.length === 2);
	const other = await connect(second.find((t) => t.id !== first.id));
	check('alpha is in the new window, alone', (await until(() => chips(other), (c) => c === '*alpha')) === '*alpha');
	check('and gone from the first', (await until(() => chips(ui), (c) => c === '*beta')) === '*beta');
	const after = await until(() => born(app), (b) => b.length === 1);
	check('its page came along without loading again', after.length === 1 && after[0] === before[0], `${before} → ${after}`);
	const shown = await until(() => other.evaluate(`!!document.querySelector('.browser-panel, .browser-content, [data-browser]')`), Boolean, 4000);
	const panelIds = await other.evaluate(`[...document.querySelectorAll('.dv-tab')].map((t) => t.textContent).join('|')`);
	check('its tabs are in the new window', /Moving page/.test(panelIds) || shown, panelIds);
	// The terminal tab, in front, shows what the shell printed before the move and still answers.
	await other.evaluate(`(() => { const tab = [...document.querySelectorAll('.dv-tab')].find((t) => /zsh|bash|Terminal|sh\\b/i.test(t.textContent)); tab?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })); })()`);
	const replayed = await until(() => screen(other), (s) => s.includes('moved-42'), 6000);
	check('its shell came along with what it printed', replayed.includes('moved-42'), replayed.slice(-200));
	await other.evaluate(`document.querySelector('.terminal .xterm-helper-textarea')?.focus()`);
	await typeLine(other, 'echo still-$((5*5))');
	check('and still runs', (await until(() => screen(other), (s) => s.includes('still-25'))).includes('still-25'));
	const chats = await app.mainEval(`JSON.stringify(globalThis.__hoverdeckChat?.windows?.() ?? {})`);
	const byWindow = JSON.parse(chats);
	const keys = Object.keys(byWindow);
	check('every window has its own chat', keys.length === 2 && keys.includes('main'), keys.join(','));
	const away = keys.find((k) => k !== 'main');
	check('every conversation follows its own window\'s folder', byWindow.main.every((t) => t.cwd === beta) && byWindow[away].every((t) => t.cwd === alpha), chats);
	const awayChat = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/') && t.url.includes(`w=${away}`), 'the new window\'s chat', 20_000));
	const draft = await until(() => awayChat.evaluate(`document.querySelector('textarea')?.value ?? ''`), (v) => v.includes('draft for alpha'), 15000);
	check('alpha\'s conversation moved with it, its draft in the new window\'s chat', draft.includes('draft for alpha'), `${JSON.stringify(draft)} ${await app.mainEval('JSON.stringify(globalThis.__hoverdeckMoves)')}`);
	const left = await mainChat.evaluate(`document.querySelector('textarea')?.value ?? ''`);
	check('and not in the first window\'s', !left.includes('draft for alpha'), JSON.stringify(left));

	const png = await other.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(join(shots, 'windows-moved.png'), Buffer.from(png.result.data, 'base64'));

	// Back to the main window: the emptied window closes.
	const back = await menuItem(other, alpha, 'Move to Main Window');
	check('the moved window offers Move to Main Window', back.includes('Move to Main Window'), back.join(' | '));
	check('the emptied window closes', (await until(() => appPages(app), (p) => p.length === 1)).length === 1);
	check('alpha is back in the main window, in front', (await until(() => chips(ui), (c) => c === 'beta|*alpha')) === 'beta|*alpha');
	const home = await until(() => born(app), (b) => b.length === 1);
	check('with its page, still not loaded again', home[0] === before[0], `${before} → ${home}`);

	// Dragged out of the window and let go over the desktop: a new window there.
	const drop = await ui.evaluate(`(() => {
		const chip = [...document.querySelectorAll('.project-tab')].find((c) => c.dataset.path === ${JSON.stringify(alpha)});
		const dt = new DataTransfer();
		chip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: dt }));
		const x = window.screenX + window.outerWidth + 120, y = window.screenY + 80;
		chip.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt, screenX: x, screenY: y }));
		return [x, y];
	})()`);
	const out = await until(() => appPages(app), (p) => p.length === 2);
	check('a chip let go of outside the window opens it in a new window', out.length === 2);
	const third = await connect(out.find((t) => t.id !== first.id));
	check('with alpha in it', (await until(() => chips(third), (c) => c === '*alpha')) === '*alpha');
	// Its top at the point, its middle under it as far as the screen allows (it is kept on the screen).
	const placed = await app.mainEval(`${electron}.BrowserWindow.getAllWindows().map((w) => ({ ...w.getBounds(), area: ${electron}.screen.getDisplayMatching(w.getBounds()).workArea }))`);
	check('placed where it was let go', placed.some((b) => Math.abs(b.y - (drop[1] - 20)) <= 2 && Math.abs(b.x - Math.min(Math.max(drop[0] - b.width / 2, b.area.x), b.area.x + b.area.width - b.width)) <= 2), `${drop} in ${JSON.stringify(placed)}`);

	// Beta's chip picked up in the main window: every window's title bar takes it meanwhile.
	await ui.evaluate(`(() => {
		const chip = [...document.querySelectorAll('.project-tab')].find((c) => c.dataset.path === ${JSON.stringify(beta)});
		window.__dt = new DataTransfer();
		chip.dispatchEvent(new DragEvent('dragstart', { bubbles: true, dataTransfer: window.__dt }));
	})()`);
	check('a chip picked up opens every window\'s title bar to it', await until(() => third.evaluate(`document.body.classList.contains('project-dragging')`), Boolean));
	// Let go of in the new window, before alpha: main moves it there, in that place.
	await third.evaluate(`(() => {
		const strip = document.querySelector('.project-tabs');
		const field = document.querySelector('.address-field');
		const chip = document.querySelector('.project-tab');
		const dt = new DataTransfer();
		dt.setData('application/x-hoverdeck-project', JSON.stringify({ folder: ${JSON.stringify(beta)}, key: 'main' }));
		// Anywhere on the title bar first, the address included: the list opens under the drag.
		field.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
		window.__opened = !document.querySelector('.project-menu').hidden;
		const r = chip.getBoundingClientRect();
		chip.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 5 }));
		window.__lit = strip.classList.contains('drop-target');
		chip.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + 2, clientY: r.top + 5 }));
	})()`);
	check('a project over the title bar opens the list under it', await third.evaluate('window.__opened'));
	check('the dropdown is lit as the place it would go', await third.evaluate('window.__lit'));
	await ui.evaluate(`(() => { const chip = document.querySelector('.project-tab.dragging'); chip?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt, screenX: window.screenX + 50, screenY: window.screenY + 10 })); })()`);
	check('a chip dropped on another window goes where it was let go', (await until(() => chips(third), (c) => c === '*beta|alpha')) === '*beta|alpha');
	check('leaving the main window with none', (await until(() => chips(ui), (c) => c === '')) === '');
	check('and the title bars are the windows\' handles again', !(await until(() => third.evaluate(`document.body.classList.contains('project-dragging')`), (v) => !v)));
	check('and the list it opened is closed', await until(() => third.evaluate(`document.querySelector('.project-menu').hidden`), Boolean));
	third.close();

	// A restart: both windows come back with their projects.
	await sleep(800);
	await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
	await Promise.race([app.close(), sleep(6000)]);
	app = await launch({ profile, layout: 'sidebar' });
	const pages = await until(() => appPages(app), (p) => p.length === 2, 15000);
	check('after a restart both windows come back', pages.length === 2);
	await sleep(2500);
	const shownChips = await Promise.all(pages.map(async (p) => {
		const c = await connect(p);
		const value = await chips(c);
		c.close();
		return value;
	}));
	check('each with its projects', shownChips.sort().join(' / ') === ' / *beta|alpha', shownChips.join(' / '));
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
	}
	failed = true;
} finally {
	app.close();
	server.close();
}
process.exit(failed ? 1 : 0);
