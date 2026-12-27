// Scripted check of the sidebar (spaces, favorites, bookmarks, today's tabs): first the store
// in main — what the renderer reads and saves, what is refused, what comes back after a
// restart — then the sidebar itself, driven with real mouse and key events as a person would.
// The rules of the model are under `npm test`.
//
//   npm run build && node scripts/check-sidebar.mjs [screenshot-dir]
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) {
		failed = true;
		throw new Error(name);
	}
};

/** The same value whatever the order of its keys. */
const canon = (value) => JSON.stringify(value, (_key, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v));
const same = (a, b) => canon(a) === canon(b);

const until = async (read, ok, ms = 8000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(100);
		value = await read();
	}
	return value;
};

const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-sidebar-')));
const profile = join(base, 'profile');
mkdirSync(profile);
const store = join(profile, 'spaces.json');

async function session(body) {
	const app = await launch({ profile, layout: 'sidebar' });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		await sleep(500);
		const electron = `process.mainModule.require('electron')`;
		await body({ app, ui, electron });
		const errors = ui.logs.filter((l) => /error|exception/i.test(l));
		check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
		await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
		await Promise.race([app.close(), sleep(5000)]);
	} catch (error) {
		await app.close();
		throw error;
	}
}

const saved = {
	version: 1,
	current: 's-work',
	spaces: [
		{ id: 's-main', name: 'Main', icon: '🪐', color: '#7c6cf2', favorites: [], pinned: [], tabs: [] },
		{
			id: 's-work',
			name: 'Work',
			icon: '🛠️',
			color: '#2f9e6f',
			favorites: [{ type: 'item', id: 't-mail', kind: 'web', title: 'Mail', target: 'https://mail.example/', home: 'https://mail.example/' }],
			pinned: [{ type: 'folder', id: 'f-docs', name: 'Docs', open: true, children: [{ type: 'item', id: 'i-readme', kind: 'file', title: 'README.md', target: 'README.md', root: base }] }],
			// No tabs of today: with no panel to show them, the sidebar lets them go at start.
			tabs: [],
		},
	],
};

try {
	await session(async ({ ui }) => {
		const first = await ui.evaluate('window.hoverdeck.spaces.get()');
		check('a new profile starts with one empty space', first?.spaces?.length === 1 && first.current === first.spaces[0].id && first.spaces[0].tabs.length === 0, JSON.stringify(first));
		const kept = await ui.evaluate(`window.hoverdeck.spaces.save(${JSON.stringify(saved)})`);
		check('a state is saved as it was sent', same(kept, saved));
		const hostile = structuredClone(saved);
		hostile.spaces[1].tabs.push({ type: 'item', id: 't-js', kind: 'web', title: 'x', target: 'javascript:alert(1)' });
		hostile.spaces[1].pinned.push({ type: 'item', id: 'i-up', kind: 'file', title: 'x', target: '../../etc/passwd', root: base });
		const cleaned = await ui.evaluate(`window.hoverdeck.spaces.save(${JSON.stringify(hostile)})`);
		check('main drops what the model refuses, and answers what it kept', same(cleaned, saved));
		const big = await ui.evaluate(`window.hoverdeck.spaces.save({ version: 1, current: 's-main', spaces: [{ id: 's-main', name: 'x'.repeat(9e6), favorites: [], pinned: [], tabs: [] }] })`);
		check('a state past the size limit is refused, the last one kept', same(big, saved));
		await sleep(300);
	});
	check('it is written to the profile', existsSync(store) && JSON.parse(readFileSync(store, 'utf8')).current === 's-work');
	check('no temporary file is left behind', readdirSync(profile).every((f) => !f.includes('.tmp')));

	await session(async ({ ui }) => {
		const again = await ui.evaluate('window.hoverdeck.spaces.get()');
		check('it comes back after a restart', same(again, saved));
	});

	// A file a newer build wrote is set aside, never written over.
	writeFileSync(store, JSON.stringify({ version: 2, everything: 'else' }));
	await session(async ({ ui }) => {
		const fresh = await ui.evaluate('window.hoverdeck.spaces.get()');
		check('a file of another version is not read', fresh.spaces.length === 1 && fresh.spaces[0].tabs.length === 0);
	});
	const aside = readdirSync(profile).find((f) => f.startsWith('spaces.json.unreadable-'));
	check('and is kept aside untouched', !!aside && JSON.parse(readFileSync(join(profile, aside), 'utf8')).version === 2, aside ?? 'none');

	// ---- The sidebar itself -----------------------------------------------------------------
	// A fresh profile, a folder reopened at start, and a page served on loopback.
	const profile2 = join(base, 'profile-ui');
	const folder = join(base, 'project');
	mkdirSync(profile2);
	mkdirSync(join(folder, 'src'), { recursive: true });
	writeFileSync(join(folder, 'notes.md'), '# Notes\n');
	writeFileSync(join(folder, 'src', 'a.ts'), 'export const a = 1;\n');
	writeFileSync(join(profile2, 'workspaces.json'), JSON.stringify({ recent: [folder] }));
	const server = createServer((req, res) => {
		const title = req.url === '/other' ? 'Other Page' : req.url.startsWith('/mini') ? 'Mini Page' : 'Served';
		res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(`<title>${title}</title><a href="/other">other</a>`);
	});
	await new Promise((r) => server.listen(0, '127.0.0.1', r));
	// Never what keeps the process alive after a failure.
	server.unref();
	const origin = `http://127.0.0.1:${server.address().port}`;
	rmSync(store, { force: true });

	const uiSession = async (body) => {
		const app = await launch({ profile: profile2, layout: 'sidebar' });
		try {
			const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
			await sleep(800);
			const electron = `process.mainModule.require('electron')`;
			const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
			const point = async (expression) => ui.evaluate(`(() => { const e = (${expression}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
			const click = async (expression, button = 'left') => {
				const at = await point(expression);
				if (!at) {
					throw new Error(`nothing to click: ${expression}`);
				}
				await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at[0], y: at[1] });
				for (const type of ['mousePressed', 'mouseReleased']) {
					await ui.send('Input.dispatchMouseEvent', { type, x: at[0], y: at[1], button, clickCount: 1 });
				}
				await sleep(250);
			};
			const key = async (key, code, keyCode, text) => {
				await ui.send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: keyCode, ...(text ? { text } : {}) });
				await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: keyCode });
				await sleep(120);
			};
			const typeIn = async (text) => {
				await ui.send('Input.insertText', { text });
				await sleep(150);
			};
			const enter = () => key('Enter', 'Enter', 13, '\r');
			const row = (text, zone) => `[...document.querySelectorAll('.side-row${zone ? `[data-zone="${zone}"]` : ''}')].find(r => r.querySelector('.side-title')?.textContent === ${JSON.stringify(text)})`;
			const rows = (zone) => ui.evaluate(`[...document.querySelectorAll('.side-${zone} > .side-row[data-zone]')].map(r => r.querySelector('.side-title').textContent).join('|')`);
			const menuItem = (label) => `[...document.querySelectorAll('.menu-item')].find(i => i.textContent.includes(${JSON.stringify(label)}))`;
			const stored = () => ui.evaluate('window.hoverdeck.spaces.get()');
			const space = async () => {
				const s = await stored();
				return s.spaces.find((x) => x.id === s.current);
			};
			await body({ app, ui, electron, command, click, key, typeIn, enter, row, rows, menuItem, stored, space, point });
			const errors = ui.logs.filter((l) => /error|exception/i.test(l));
			check('the application renderer logged no errors', errors.length === 0, errors.join(' | '));
			await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
			await Promise.race([app.close(), sleep(5000)]);
		} catch (error) {
			await app.close();
			throw error;
		}
	};

	let pinnedId = '';
	await uiSession(async ({ app, ui, command, click, key, typeIn, enter, row, rows, menuItem, space, point }) => {
		check('the tab strips above the content are hidden', await ui.evaluate(`[...document.querySelectorAll('.dv-tabs-and-actions-container')].every(e => getComputedStyle(e).display === 'none')`));

		// New tab: the box in the middle of the window takes the address; Escape opens nothing.
		const rowsBefore = await rows('today');
		await command('newBrowserTab');
		const boxed = await until(() => ui.evaluate(`(() => { const b = document.querySelector('.launcher'); if (!b || document.activeElement !== b.querySelector('.launcher-input')) return ''; const r = b.getBoundingClientRect(); return Math.abs((r.left + r.width / 2) - innerWidth / 2) < 2 ? 'centred' : 'off'; })()`), (v) => v === 'centred');
		check('⌘T opens the New Tab box in the middle of the window, its field focused', boxed === 'centred', boxed);
		check('and makes no tab yet', (await rows('today')) === rowsBefore, await rows('today'));
		await key('Escape', 'Escape', 27);
		check('Escape closes it, opening nothing', await until(() => ui.evaluate(`!document.querySelector('.launcher')`), (v) => v) && (await rows('today')) === rowsBefore);
		await command('newBrowserTab');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
		check('the page has no address bar of its own, the title bar having it', await ui.evaluate(`[...document.querySelectorAll('.browser-bar')].every(b => getComputedStyle(b).display === 'none')`));
		await typeIn(`${origin}/`);
		const firstRow = await until(() => ui.evaluate(`document.querySelector('.launcher-item.active .launcher-hint')?.textContent ?? ''`), (v) => v === 'Open');
		check('an address typed is offered first, to open', firstRow === 'Open', firstRow);
		await enter();
		const titled = await until(() => rows('today'), (r) => r.split('|')[0] === 'Served');
		check('the tab is a row of today, named after its page', titled.split('|')[0] === 'Served', titled);
		const card = await until(() => ui.evaluate(`document.querySelector('.titlebar .address-field-host').textContent`), (t) => t === new URL(origin).host);
		check('the title bar shows the page\'s address', card === new URL(origin).host, card);
		check('the tab is stored in the space', (await until(space, (s) => s.tabs.some((t) => t.title === 'Served'))).tabs.some((t) => t.title === 'Served'));

		// Pin it: right-click, Pin to Sidebar.
		await click(row('Served', 'tabs'), 'right');
		await click(menuItem('Pin to Sidebar'));
		const pinned = await until(space, (s) => s.pinned.some((n) => n.title === 'Served'));
		const item = pinned.pinned.find((n) => n.title === 'Served');
		pinnedId = item?.id ?? '';
		check('Pin to Sidebar makes it a bookmark, at home on its page', !!item && item.home === `${origin}/` && pinned.tabs.length === 0, JSON.stringify(item));

		// Away from home: ↺ appears, and takes it back.
		await app.mainEval(`(() => { const c = process.mainModule.require('electron').webContents.getAllWebContents().find(w => w.getURL().startsWith(${JSON.stringify(origin)})); c.loadURL(${JSON.stringify(`${origin}/other`)}); return 1; })()`);
		const away = await until(() => ui.evaluate(`${row('Other Page', 'pinned')}?.classList.contains('away')`), (v) => v);
		check('a bookmark that moved on offers to go back', !!away);
		await click(`${row('Other Page', 'pinned')}.querySelector('.side-home')`);
		const home = await until(() => ui.evaluate(`!!${row('Served', 'pinned')} && !${row('Served', 'pinned')}.classList.contains('away')`), (v) => v);
		check('↺ goes back to the pinned page', home);

		// Close it: the bookmark stays, unloaded; a click opens it again.
		await click(`${row('Served', 'pinned')}.querySelector('.side-close')`);
		const unloaded = await until(() => ui.evaluate(`${row('Served', 'pinned')}?.classList.contains('unloaded')`), (v) => v);
		check('closing a bookmark keeps it in the sidebar', unloaded && !(await app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().some(w => w.getURL().startsWith(${JSON.stringify(origin)}))`)));
		await click(row('Served', 'pinned'));
		const reopened = await until(() => ui.evaluate(`${row('Served', 'pinned')}?.classList.contains('active')`), (v) => v);
		check('a click opens it again, as the active tab', reopened);

		// Favorites: one tile.
		await click(row('Served', 'pinned'), 'right');
		await click(menuItem('Add to Favorites'));
		const fav = await until(() => ui.evaluate(`document.querySelectorAll('.side-fav').length`), (n) => n === 1);
		check('Add to Favorites puts a tile at the top', fav === 1);
		const columns = await ui.evaluate(`getComputedStyle(document.querySelector('.side-favs')).gridTemplateColumns.split(' ').length`);
		check('one favorite is one column', columns === 1, String(columns));

		// A folder, named as it is made.
		const empty = await point(`document.querySelector('.side-scroll')`);
		await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: empty[0], y: empty[1] + 200, button: 'right', clickCount: 1 });
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: empty[0], y: empty[1] + 200, button: 'right', clickCount: 1 });
		await sleep(200);
		await click(menuItem('New Folder'));
		const naming = await until(() => ui.evaluate(`document.activeElement?.classList.contains('side-rename')`), (v) => v);
		check('New Folder asks for its name at once', naming);
		await typeIn('Work');
		await enter();
		check('the folder is named', !!(await until(() => ui.evaluate(`!!${row('Work', 'pinned')}`), (v) => v)));
		check('a folder row has neither ↺ nor ×', await ui.evaluate(`[...${row('Work', 'pinned')}.querySelectorAll('.side-row-button')].every(b => b.hidden)`));

		// The title bar: the projects in one dropdown over the sidebar and as wide, then back, reload
		// and forward, the address over the room left, the shield and extensions, the commands.
		check('there is no activity bar left of the sidebar', await ui.evaluate(`!document.getElementById('activity') && !document.querySelector('.activity-bar') && Math.round(document.getElementById('sidebar').getBoundingClientRect().left) === 0`));
		const boxOf = (selector) => ui.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), width: Math.round(r.width) }; })()`);
		const [projects, sidebarBox, field, shield, commands, chatButtons] = [await boxOf('.project-tabs'), await boxOf('#sidebar'), await boxOf('.address-field'), await boxOf('.titlebar-extensions'), await boxOf('.titlebar-commands'), await boxOf('.titlebar-actions')];
		check('the projects are over the sidebar, as wide as it', projects.left === 0 && Math.abs(projects.width - sidebarBox.width) <= 1, JSON.stringify([projects, sidebarBox]));
		const navs = await ui.evaluate(`[...document.querySelectorAll('.titlebar-nav')].map(b => b.getAttribute('aria-label') + ':' + Math.round(b.getBoundingClientRect().right)).join(',')`);
		check('back, reload and forward come before the address', /^Back:\d+,Reload:\d+,Forward:\d+$/.test(navs) && Number(navs.split(':').pop()) <= field.left, navs);
		check('the ad blocker and the settings come after it, then the chat\'s buttons', field.right <= shield.left && shield.width > 0 && shield.right <= commands.left && commands.right <= chatButtons.left, JSON.stringify([field, shield, commands, chatButtons]));
		const between = chatButtons.left - projects.right;
		check('the address has all the room between them', field.width > between - 220, `${field.width} of ${between}`);
		// The dropdown: its list opens over the sidebar, and Escape closes it.
		await click(`document.querySelector('.project-current')`);
		const menu = await until(() => ui.evaluate(`(() => { const m = document.querySelector('.project-menu'); const r = m.getBoundingClientRect(); return m.hidden ? null : { left: r.left, right: r.right, rows: m.querySelectorAll('.project-tab').length, add: m.querySelector('.project-tabs-add').textContent, active: m.querySelectorAll('.project-tab.active').length }; })()`), (v) => v);
		check('the dropdown lists the open projects and Open Folder…', !!menu && menu.rows === 1 && menu.active === 1 && menu.add === 'Open Folder…' && menu.left >= 0 && menu.right <= sidebarBox.right, JSON.stringify(menu));
		await key('Escape', 'Escape', 27);
		check('Escape closes it, its button keeping the keyboard', await until(() => ui.evaluate(`document.querySelector('.project-menu').hidden && document.activeElement?.classList.contains('project-current')`), (v) => v));
		await click(`document.querySelector('.titlebar-commands')`);
		check('it opens the command palette', await until(() => ui.evaluate(`!!document.querySelector('.palette input') && document.querySelector('.palette input').value.startsWith('>')`), (v) => v));
		await key('Escape', 'Escape', 27);
		// Every row of today, the loose ones (the welcome tab) included.
		const todayCount = await ui.evaluate(`document.querySelectorAll('.side-today > .side-row').length`);
		const badge = await ui.evaluate(`document.querySelector('.side-nav-badge').hidden ? '' : document.querySelector('.side-nav-badge').textContent`);
		check('the Tabs icon counts today\'s tabs', badge === String(todayCount), `${badge} vs ${todayCount}`);
		const zones = `[...document.querySelectorAll('.side-nav .side-mode')]`;
		await click(`${zones}[1]`);
		check('the Explorer icon shows the Explorer', await until(() => ui.evaluate(`document.body.classList.contains('side-mode-files') && ${zones}[1].classList.contains('active')`), (v) => v));
		check('with the row above it still there', await ui.evaluate(`document.querySelector('.side-nav').getBoundingClientRect().height > 20`));
		await click(`${zones}[0]`);
		check('the Tabs icon shows the tabs again', await until(() => ui.evaluate(`!document.body.classList.contains('sidebar-hidden') && document.body.classList.contains('side-mode-tabs')`), (v) => v));

		// A file from the Explorer and a terminal land in today.
		await command('focusExplorer');
		check('Files mode shows the Explorer', await until(() => ui.evaluate(`getComputedStyle(document.querySelector('.side-files')).display !== 'none' && getComputedStyle(document.querySelector('.side-tabs')).display === 'none'`), (v) => v));
		check('and the address stays in the title bar', await ui.evaluate(`document.querySelector('.titlebar .address-field').offsetParent !== null && [...document.querySelectorAll('.browser-bar')].every(b => getComputedStyle(b).display === 'none')`));
		await click(`[...document.querySelectorAll('.explorer-row')].find(r => r.textContent.includes('notes.md'))`);
		await sleep(600);
		await click(`document.querySelector('.side-mode')`);
		await command('newTerminal');
		const today = await until(() => rows('today'), (r) => r.includes('notes.md') && r.split('|').length === 2);
		check('a file and a terminal are tabs of today', today.includes('notes.md') && today.split('|').length === 2, today);
		check('a file row has the file\'s icon', await until(() => ui.evaluate(`${row('notes.md', 'tabs')}?.querySelector('.side-icon .file-icon-picture img')?.getAttribute('src') ?? ''`), (src) => src === '/file-icons/markdown.svg'));

		// Drag the file into the folder: a bookmark now, inside it.
		await ui.evaluate(`(() => {
			const from = ${row('notes.md', 'tabs')};
			const to = ${row('Work', 'pinned')};
			const data = new DataTransfer();
			const box = to.getBoundingClientRect();
			const at = { bubbles: true, cancelable: true, dataTransfer: data, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
			from.dispatchEvent(new DragEvent('dragstart', at));
			to.dispatchEvent(new DragEvent('dragover', at));
			to.dispatchEvent(new DragEvent('drop', at));
			from.dispatchEvent(new DragEvent('dragend', at));
			return 1;
		})()`);
		const moved = await until(space, (s) => s.pinned.some((n) => n.type === 'folder' && n.name === 'Work' && n.children.some((c) => c.target === 'notes.md')));
		check('a tab dragged onto a folder is pinned inside it', moved.pinned.some((n) => n.type === 'folder' && n.children.some((c) => c.target === 'notes.md')));
		check('and the views are back after the drag', !(await ui.evaluate(`document.body.querySelector('.browser-shot:not([hidden])')`)));

		// Open in Mini Window: the page leaves the tabs for a window of its own, as it is.
		await command('newBrowserTab');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
		await typeIn(`${origin}/mini`);
		await enter();
		await until(() => rows('today'), (r) => r.includes('Mini Page'));
		const pageTarget = await app.waitFor((t) => t.url === `${origin}/mini`, 'the mini page');
		const page = await connect(pageTarget, { quiet: true });
		await page.evaluate('window.__kept = 42');
		await click(row('Mini Page', 'tabs'), 'right');
		await click(menuItem('Open in Mini Window'));
		const miniTarget = await app.waitFor((t) => t.url.endsWith('/mini.html'), 'the mini window');
		const gone = await until(() => rows('today'), (r) => !r.includes('Mini Page'));
		check('Open in Mini Window takes the tab out of the list', !gone.includes('Mini Page'), gone);
		check('its page moves as it is, not loaded again', (await page.evaluate('window.__kept')) === 42);
		const geometry = JSON.parse(await app.mainEval(`JSON.stringify((() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().endsWith('/mini.html')); const a = e.screen.getDisplayMatching(w.getBounds()).workArea; const b = w.getBounds(); return { w: b.width / a.width, h: b.height / a.height, dx: Math.abs((b.x + b.width / 2) - (a.x + a.width / 2)), dy: Math.abs((b.y + b.height / 2) - (a.y + a.height / 2)) }; })())`));
		check('the mini window is centred, 70% wide and 90% high', Math.abs(geometry.w - 0.7) < 0.02 && Math.abs(geometry.h - 0.9) < 0.02 && geometry.dx <= 2 && geometry.dy <= 2, JSON.stringify(geometry));
		const bar = await connect(miniTarget, { quiet: true });
		const shown = await until(() => bar.evaluate(`document.querySelector('.mini-address')?.value ?? ''`), (v) => v === `${origin}/mini`);
		check('its bar shows the page\'s address', shown === `${origin}/mini`, shown);
		check('and is the window\'s handle', (await bar.evaluate(`getComputedStyle(document.querySelector('.mini-bar')).webkitAppRegion || getComputedStyle(document.querySelector('.mini-bar')).getPropertyValue('-webkit-app-region')`)) === 'drag');
		await bar.evaluate(`document.querySelector('.mini-to-tab').click()`);
		const back = await until(() => rows('today'), (r) => r.includes('Mini Page'));
		check('Open as Tab brings it back into the list', back.includes('Mini Page'), back);
		check('still as it was', (await page.evaluate('window.__kept')) === 42);
		check('and the mini window closes', await until(async () => !(await app.targets()).some((t) => t.url.endsWith('/mini.html')), (v) => v));
		check('in front again', await until(() => ui.evaluate(`${row('Mini Page', 'tabs')}?.classList.contains('active')`), (v) => v));
		// Out again, and the window closed: the tab goes with it.
		await click(row('Mini Page', 'tabs'), 'right');
		await click(menuItem('Open in Mini Window'));
		await app.waitFor((t) => t.url.endsWith('/mini.html'), 'the mini window again');
		await app.mainEval(`(process.mainModule.require('electron').BrowserWindow.getAllWindows().find(x => x.webContents.getURL().endsWith('/mini.html')).close(), 1)`);
		const closed = await until(async () => !(await app.targets()).some((t) => t.url === `${origin}/mini`), (v) => v);
		check('closing the mini window closes its page', closed);
		check('and the tab is not back in the list', !(await rows('today')).includes('Mini Page'));
		page.close();
		bar.close();

		// HoverDeck as the default browser: a link from another application opens in a mini window
		// and leaves the tabs alone; ⌘W there closes the window, Open as Tab makes it a tab here.
		const miniWindows = `process.mainModule.require('electron').BrowserWindow.getAllWindows().filter(x => x.webContents.getURL().endsWith('/mini.html'))`;
		const linkFromOutside = (url) => app.mainEval(`(process.mainModule.require('electron').app.emit('open-url', { preventDefault() {} }, ${JSON.stringify(url)}), 1)`);
		const pressMenu = (top, label) => app.mainEval(`(() => { const e = process.mainModule.require('electron'); const w = ${miniWindows}[0]; const item = e.Menu.getApplicationMenu().items.find(i => i.label === ${JSON.stringify(top)}).submenu.items.find(i => i.label === ${JSON.stringify(label)}); item.click(undefined, w, w.webContents); return 1; })()`);
		const before = await rows('today');
		await linkFromOutside(`${origin}/mini?from=mail`);
		const linkBar = await connect(await app.waitFor((t) => t.url.endsWith('/mini.html'), 'the link\'s mini window'), { quiet: true });
		const linkShown = await until(() => linkBar.evaluate(`document.querySelector('.mini-address')?.value ?? ''`), (v) => v.endsWith('/mini?from=mail'));
		check('a link from another application opens in a mini window', linkShown.endsWith('/mini?from=mail'), linkShown);
		check('and adds no tab', JSON.stringify(await rows('today')) === JSON.stringify(before), await rows('today'));
		await app.mainEval(`(process.mainModule.require('electron').app.emit('open-url', { preventDefault() {} }, 'javascript:alert(1)'), 1)`);
		await sleep(400);
		check('a link that is not a web address opens nothing', (await app.mainEval(`${miniWindows}.length`)) === 1);
		const pressed = await pressMenu('File', 'Close Tab');
		const left = await until(() => app.mainEval(`${miniWindows}.length`), (n) => n === 0);
		check('⌘W in a mini window closes it', left === 0, `${pressed} → ${left}`);
		check('and only it', !(await rows('today')).includes('Mini Page') && JSON.stringify(await rows('today')) === JSON.stringify(before));
		linkBar.close();
		await linkFromOutside(`${origin}/mini?from=chat`);
		const linkBar2 = await connect(await app.waitFor((t) => t.url.endsWith('/mini.html'), 'another link\'s mini window'), { quiet: true });
		await until(() => linkBar2.evaluate(`document.querySelector('.mini-address')?.value ?? ''`), (v) => v.endsWith('from=chat'));
		await linkBar2.evaluate(`document.querySelector('.mini-to-tab').click()`);
		const adopted = await until(() => rows('today'), (r) => r.includes('Mini Page'));
		check('Open as Tab puts the link into the main window as a tab', adopted.includes('Mini Page'), adopted);
		check('in front', await until(() => ui.evaluate(`${row('Mini Page', 'tabs')}?.classList.contains('active')`), (v) => v));
		linkBar2.close();
		// The adopted tab is in front: ⌘W closes it, leaving the state the restart below expects.
		await command('closeTab');
		await until(() => rows('today'), (r) => !r.includes('Mini Page'));
		check('the menu offers the default browser only from the app bundle', await app.mainEval(`(() => { const e = process.mainModule.require('electron'); const items = e.Menu.getApplicationMenu().items[0].submenu.items.map(i => i.label + ':' + i.enabled); return items.some(l => l.startsWith('Set as Default Browser… (needs') && l.endsWith(':false')); })()`));

		// The space heading, as Arc's: New Folder and "…" on hover, the space's actions in the menu.
		const heading = `document.querySelector('.side-space-title')`;
		const headingAt = await point(heading);
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: headingAt[0], y: headingAt[1] });
		await sleep(200);
		const shownActions = await ui.evaluate(`[...document.querySelectorAll('.side-space-action')].map(b => getComputedStyle(b).opacity + ':' + b.getAttribute('aria-label')).join('|')`);
		check('the space heading shows New Folder and "…" under the pointer', shownActions === '1:New Folder|1:Space Actions', shownActions);
		const foldersBefore = (await space()).pinned.filter((n) => n.type === 'folder').length;
		await click(`document.querySelector('.side-space-folder')`);
		const withFolder = await until(space, (s) => s.pinned.filter((n) => n.type === 'folder').length === foldersBefore + 1);
		check('New Folder adds a folder to the bookmarks', withFolder.pinned.filter((n) => n.type === 'folder').length === foldersBefore + 1);
		check('and names it in place', await until(() => ui.evaluate(`document.activeElement?.classList.contains('side-rename') ?? false`), (v) => v));
		await typeIn('Reading');
		await enter();
		check('the name typed is kept', (await until(space, (s) => s.pinned.some((n) => n.type === 'folder' && n.name === 'Reading'))).pinned.some((n) => n.type === 'folder' && n.name === 'Reading'));
		await click(`document.querySelector('.side-space-more')`);
		const spaceMenu = await ui.evaluate(`[...document.querySelectorAll('.menu-item')].map(i => i.textContent.trim()).join('|')`);
		check('"…" lists the space\'s actions', ['New Folder', 'Change Space Icon…', 'Rename Space…', 'Edit Theme Color…', 'New Space', 'Delete Space…'].every((label) => spaceMenu.includes(label)), spaceMenu);
		const firstSpace = (await space()).id;
		await click(menuItem('New Space'));
		const second = await until(space, (s) => s.id !== firstSpace);
		const secondHeading = await until(() => ui.evaluate(`${heading}.textContent`), (t) => /Space 2/.test(t), 3000);
		check('New Space makes another space and shows it', second.id !== firstSpace && /Space 2/.test(secondHeading), secondHeading);
		await click(`document.querySelector('.side-space-more')`);
		await click(`[...document.querySelectorAll('.menu-item')].find(i => i.getAttribute('aria-checked') === 'false')`);
		check('and the menu switches back to the first', (await until(space, (s) => s.id === firstSpace)).id === firstSpace);

		// The New Tab row's other two kinds: a terminal and a file, icons at its end.
		const icons = await ui.evaluate(`[...document.querySelectorAll('.side-newtab .side-newtab-kind')].map(b => b.getAttribute('aria-label').split(' (')[0]).join('|')`);
		check('the New Tab row offers a terminal and a file beside it', icons === 'New Terminal|New or Open File…', icons);
		const countBefore = (await rows('today')).split('|').filter(Boolean).length;
		await click(`document.querySelector('.side-newtab-terminal')`);
		const withTerminal = await until(() => ui.evaluate(`document.querySelectorAll('.dv-tab').length + ':' + [...document.querySelectorAll('.terminal-host .xterm')].length`), (v) => Number(v.split(':')[1]) > 0);
		check('its terminal icon opens a terminal tab', Number(withTerminal.split(':')[1]) > 0, withTerminal);
		check('and not a browser tab', (await rows('today')).split('|').filter(Boolean).length === countBefore + 1, await rows('today'));
		await command('closeTab');
		await until(() => rows('today'), (r) => r.split('|').filter(Boolean).length === countBefore);
		await click(`document.querySelector('.side-newtab-file')`);
		const picker = await until(() => ui.evaluate(`(() => { const p = document.querySelector('.palette'); const i = document.querySelector('.palette-input'); return !!p && p.getBoundingClientRect().width > 0 && document.activeElement === i && !i.value.startsWith('>'); })()`), (v) => v);
		check('its file icon opens Go to File', picker);
		await key('Escape', 'Escape', 27);
		check('and neither opened a browser tab', (await rows('today')).split('|').filter(Boolean).length === countBefore, await rows('today'));

		// Go to File creates: Enter with nothing typed is `Untitled`, a name no file has is that
		// file (its folders made on the way); a name that exists is opened, not offered as new.
		const firstItem = () => ui.evaluate(`[...document.querySelectorAll('.palette-item')].map(i => i.querySelector('.palette-label').textContent)[0] ?? ''`);
		const openPicker = async () => {
			await click(`document.querySelector('.side-newtab-file')`);
			await until(() => ui.evaluate(`!!document.querySelector('.palette-item')`), (v) => v);
		};
		await openPicker();
		check('with nothing typed, its first item is New File', (await firstItem()) === 'New File', await firstItem());
		await enter();
		check('Enter creates Untitled, with no extension', await until(() => existsSync(join(folder, 'Untitled')), (v) => v));
		check('and opens it as a tab', (await until(() => rows('today'), (r) => r.includes('Untitled'))).includes('Untitled'), await rows('today'));
		await command('closeTab');
		await until(() => rows('today'), (r) => !r.includes('Untitled'));
		await openPicker();
		await typeIn('docs/today.md');
		const offered = await until(firstItem, (v) => v === 'New File: today.md');
		check('a name no file has is offered as a new file, first', offered === 'New File: today.md', offered);
		await enter();
		check('Enter creates it, with its folder', await until(() => existsSync(join(folder, 'docs', 'today.md')), (v) => v));
		check('and opens it', (await until(() => rows('today'), (r) => r.includes('today.md'))).includes('today.md'), await rows('today'));
		await command('closeTab');
		await until(() => rows('today'), (r) => !r.includes('today.md'));
		await openPicker();
		await typeIn('notes.md');
		const existing = await until(() => ui.evaluate(`[...document.querySelectorAll('.palette-item .palette-label')].map(l => l.textContent).join('|')`), (v) => v.startsWith('notes.md'));
		check('a name that exists opens that file, with no New File offered', existing.startsWith('notes.md') && !existing.includes('New File'), existing);
		await key('Escape', 'Escape', 27);
		await openPicker();
		await typeIn('../outside.txt');
		await enter();
		await sleep(600);
		check('a name leading out of the folder creates nothing', !existsSync(join(base, 'outside.txt')));
		check('and says why', /cannot be a file/.test(await ui.evaluate(`document.querySelector('.toast')?.innerText ?? ''`)), await ui.evaluate(`document.querySelector('.toast')?.innerText ?? ''`));
		await ui.evaluate(`document.querySelectorAll('.toast .toast-close').forEach(b => b.click())`);

		// The New Tab box remembers: a page visited is suggested, and its address completed inline.
		await command('newBrowserTab');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
		const recent = await until(() => ui.evaluate(`[...document.querySelectorAll('.launcher-item .launcher-label')].map(l => l.textContent).join('|')`), (v) => v.includes('Served') || v.includes('Mini Page'));
		check('with nothing typed it lists the pages visited lately', recent.includes('Served') || recent.includes('Mini Page'), recent || `no rows; history: ${await ui.evaluate(`localStorage.getItem('hoverdeck.history')?.slice(0, 300) ?? 'none'`)}; rows: ${await ui.evaluate(`document.querySelectorAll('.launcher-item').length`)}`);
		check('with nothing chosen, so Enter would give an empty tab', await ui.evaluate(`!document.querySelector('.launcher-item.active')`));
		for (const ch of '127.0') {
			await ui.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
			await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
		}
		const completed = await until(() => ui.evaluate(`(() => { const i = document.querySelector('.launcher-input'); return i.value + '|' + i.value.slice(i.selectionStart, i.selectionEnd); })()`), (v) => v.startsWith('127.0.0.1'));
		const host = new URL(origin).host;
		check('typing a visited host completes it inline, the rest selected', completed === `${host}|${host.slice('127.0'.length)}`, completed);
		await key('Escape', 'Escape', 27);
		await until(() => ui.evaluate(`!document.querySelector('.launcher')`), (v) => v);

		// An empty tab: the same box in the middle of its page, the caret in it, the page's view hidden.
		await command('newBrowserTab');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
		await enter();
		const startBox = `[...document.querySelectorAll('.start-box')].find(b => b.offsetParent)`;
		const caretInStart = () => until(() => ui.evaluate(`!!document.activeElement?.classList.contains('start-input')`), (v) => v);
		check('an empty tab has the address box in its page, the caret in it', await caretInStart(), await ui.evaluate(`document.activeElement?.className`));
		check('and is called New Tab', (await until(() => rows('today'), (r) => r.split('|')[0] === 'New Tab')).split('|')[0] === 'New Tab', await rows('today'));
		const placed = await ui.evaluate(`(() => { const b = ${startBox}.getBoundingClientRect(); const s = ${startBox}.closest('.browser-stage').getBoundingClientRect(); return Math.abs((b.left + b.width / 2) - (s.left + s.width / 2)); })()`);
		check('in the middle of the panel', placed < 2, placed);
		const shownViews = () => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith('hoverdeck://')).contentView.children.filter(v => v.getVisible() && v.webContents && !v.webContents.getURL().startsWith('data:')).map(v => v.webContents.getURL()).join('|')`);
		check('and no blank page over it', (await until(shownViews, (v) => v === '')) === '', await shownViews());
		check('it lists the pages visited lately, nothing chosen', await ui.evaluate(`(() => { const b = ${startBox}; return b.querySelectorAll('.launcher-item').length > 0 && !b.querySelector('.launcher-item.active'); })()`));
		const [hx, hy] = await ui.evaluate(`(() => { const e = ${startBox}.querySelector('.launcher-item').getBoundingClientRect(); return [e.left + e.width / 2, e.top + e.height / 2]; })()`);
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx, y: hy });
		check('a row lights up under the pointer', await until(() => ui.evaluate(`!!${startBox}.querySelector('.launcher-item.active')`), (v) => v));
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hx, y: 5 });
		check('and goes out when it leaves, the caret kept', await until(() => ui.evaluate(`!${startBox}.querySelector('.launcher-item.active')`), (v) => v) && await caretInStart());
		if (process.env.START_SHOT) {
			writeFileSync(process.env.START_SHOT, Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));
		}
		const withEmpty = await rows('today');
		await command('newBrowserTab');
		await sleep(200);
		check('⌘T there keeps to that box', await ui.evaluate(`!document.querySelector('.launcher')`) && await caretInStart());
		await typeIn('tel:+123');
		await enter();
		check('an address that is not a page is refused under the field', (await until(() => ui.evaluate(`${startBox}?.querySelector('.start-note')?.textContent ?? ''`), (v) => v)).includes('Only http and https'));
		await key('Escape', 'Escape', 27);
		check('Escape empties the field and keeps the caret', await until(() => ui.evaluate(`document.activeElement?.classList.contains('start-input') && document.activeElement.value === ''`), (v) => v));
		await command('focusAddressBar');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('address-field-input')`), (v) => v);
		await key('Escape', 'Escape', 27);
		check('⌘L then Escape comes back to it', await caretInStart(), await ui.evaluate(`document.activeElement?.className`));
		const startPage = `${origin}/other?start`;
		await typeIn(startPage);
		await enter();
		check('an address typed there opens in the same tab', (await until(shownViews, (v) => v === startPage)) === startPage && (await rows('today')).split('|').length === withEmpty.split('|').length, await shownViews());
		if (await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().some(w => w.isFocused())`)) {
			const has = await until(() => app.mainEval(`process.mainModule.require('electron').webContents.getFocusedWebContents()?.getURL() ?? ''`), (v) => v === startPage);
			check('and its page has the keyboard', has === startPage, has);
		}
		await command('goBack');
		check('Back returns to the empty tab, the caret in its box', await caretInStart(), await ui.evaluate(`document.activeElement?.className`));
		await command('closeTab');
		await sleep(300);

		// ⌘L: the title bar's address, from any tab.
		await command('focusAddressBar');
		check('⌘L focuses the title bar\'s address', await until(() => ui.evaluate(`document.activeElement?.classList.contains('address-field-input')`), (v) => v));
		await key('Escape', 'Escape', 27);

		// A page with the keyboard: ⌘T and ⌘L take it into their field, Escape gives it back.
		// (A page's view is a WebContents of its own; a DOM focus here left its keys going to the page.)
		const ours = (u) => u.startsWith('hoverdeck://') || u.startsWith('http://localhost');
		const focused = () => app.mainEval(`(() => { const f = process.mainModule.require('electron').webContents.getFocusedWebContents(); return f ? f.getURL() : ''; })()`);
		const keyPage = `${origin}/?keyboard`;
		await command('newBrowserTab');
		await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
		await typeIn(keyPage);
		await enter();
		await until(() => app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().some(w => w.getURL() === ${JSON.stringify(keyPage)})`), (v) => v);
		// The window first: behind another application, a WebContents asked to take the focus does not.
		const toPage = () => app.mainEval(`(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith('hoverdeck://')); e.app.focus({ steal: true }); w.focus(); const c = e.webContents.getAllWebContents().find(x => x.getURL() === ${JSON.stringify(keyPage)}); c.focus(); return 1; })()`);
		// The window to the front again, without moving the focus inside it: another application
		// can take the foreground between two steps of a run.
		const toFront = () => app.mainEval(`(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith('hoverdeck://')); if (!w.isFocused()) { e.app.focus({ steal: true }); w.focus(); } return 1; })()`);
		await sleep(400);
		await toPage();
		// Only a window in front has a focused WebContents at all: behind another application
		// (a check run while the developer works) macOS reports none, and these steps say so.
		const inFront = await until(async () => (await toPage(), await focused()) === keyPage, (v) => v, 3000);
		if (!inFront) {
			console.log('skip the keyboard steps: the window cannot take the focus while another application is in front');
		} else {
			check('the page has the keyboard to begin with', (await until(focused, (u) => u === keyPage)) === keyPage, await focused());
			await toFront();
			await command('newBrowserTab');
			await until(() => ui.evaluate(`document.activeElement?.classList.contains('launcher-input')`), (v) => v);
			const afterT = await until(focused, ours);
			check('⌘T from a page puts the keyboard in the New Tab box', ours(afterT), afterT || 'nothing has it');
			await toFront();
			await key('Escape', 'Escape', 27);
			check('Escape gives it back to the page', (await until(focused, (u) => u === keyPage)) === keyPage, (await focused()) || await app.mainEval(`(() => { const e = process.mainModule.require('electron'); const w = e.BrowserWindow.getAllWindows().find(x => x.webContents.getURL().startsWith('hoverdeck://')); const v = w.contentView.children.find(c => c.webContents?.getURL() === ${JSON.stringify(keyPage)}); return 'nothing focused; window focused ' + w.isFocused() + ', app window contents focused ' + w.webContents.isFocused() + ', page view visible ' + v?.getVisible() + ', page focused ' + v?.webContents.isFocused(); })()`));
			await toFront();
			await command('focusAddressBar');
			const afterL = await until(focused, ours);
			check('⌘L from a page puts the keyboard in the address', ours(afterL) && await ui.evaluate(`document.activeElement?.classList.contains('address-field-input')`), afterL);
			await toFront();
			await key('Escape', 'Escape', 27);
			await toPage();
			await until(focused, (u) => u === keyPage);
			await toFront();
			await command('quickOpen');
			const afterP = await until(focused, ours);
			check('⌘P from a page puts the keyboard in the palette', ours(afterP) && await ui.evaluate(`!!document.activeElement?.closest('.palette')`), afterP);
			await toFront();
			await key('Escape', 'Escape', 27);
		}
		await command('closeTab');
		await until(() => app.mainEval(`!process.mainModule.require('electron').webContents.getAllWebContents().some(w => w.getURL() === ${JSON.stringify(keyPage)})`), (v) => v);
		await sleep(500);
	});

	await uiSession(async ({ ui, rows, space, row }) => {
		const s = await space();
		// Add to Favorites moved the bookmark: it is the favorite now.
		check('after a restart the bookmark is the favorite and the folder is there', s.favorites.length === 1 && s.favorites[0].id === pinnedId && s.pinned.some((n) => n.type === 'folder' && n.name === 'Work'), JSON.stringify({ favorites: s.favorites.map((n) => n.id), pinned: s.pinned.map((n) => n.type === 'folder' ? n.name : n.id) }));
		const today = await until(() => rows('today'), (r) => r.split('|').length >= 1 && r !== '');
		check('and today\'s terminal came back with the layout', today.split('|').length === 1, today);
		check('the folder still holds the file', await until(() => ui.evaluate(`!!${row('notes.md', 'pinned')}`), (v) => v));
	});
	server.close();
} catch (error) {
	if (!failed) {
		console.error(error);
	}
	process.exitCode = 1;
}
