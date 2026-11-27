// Scripted check of chat tabs in the workbench: a conversation moved out of the side chat into a
// tab of its own (the chat's "Move to a new tab"), with its draft; brought back by dropping it on
// the side chat; dragged out of the chat's strip onto the workbench; a chat terminal dragged onto
// the sidebar and back; and a chat tab coming back after a restart.
//
//   npm run build && node scripts/check-chattabs.mjs [screenshot-dir]
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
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

const base = realpathSync(mkdtempSync(join(tmpdir(), 'hoverdeck-chattabs-')));
const alpha = join(base, 'alpha');
mkdirSync(alpha);
writeFileSync(join(alpha, 'README.md'), '# alpha\n');
const profile = join(base, 'profile');
mkdirSync(profile);
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [alpha], open: [alpha], active: alpha }));

const hook = (app, call) => app.mainEval(`JSON.stringify(globalThis.__hoverdeckChat?.${call} ?? null)`).then((v) => JSON.parse(v));
const post = (frame, message) => frame.evaluate(`window.aiBrowserChatHost.postMessage(${JSON.stringify(message)})`);
const dockTabs = (ui) => ui.evaluate(`[...document.querySelectorAll('.chat-tab-panel')].length`);
/** A drop of the chat's drag data on an element of the workbench, as a drag out of the chat's frame ends. */
const dropOn = (ui, selector, type, data) => ui.evaluate(`(() => {
	const target = document.querySelector(${JSON.stringify(selector)});
	const dt = new DataTransfer();
	dt.setData(${JSON.stringify(type)}, ${JSON.stringify(JSON.stringify(data))});
	const r = target.getBoundingClientRect();
	const at = { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
	target.dispatchEvent(new DragEvent('dragover', at));
	const lit = target.classList.contains('chat-drop-target');
	target.dispatchEvent(new DragEvent('drop', at));
	return lit;
})()`);

let app = await launch({ profile, layout: 'sidebar' });
try {
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	const mainChat = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/') && t.url.includes('w=main'), 'the chat', 20_000));
	await until(() => mainChat.evaluate(`!!document.querySelector('textarea')`), Boolean, 15000);
	const tabs = await until(() => hook(app, 'tabs()'), (t) => t?.length >= 1);
	const moving = tabs.find((t) => t.front).id;
	const movingChat = tabs.find((t) => t.front).chat;
	// A conversation does not move while the chat looks for its agents, at its start.
	await until(() => hook(app, 'detecting()'), (d) => d === false, 30_000);

	// "Move to a new tab", as the tab's menu sends it, with the draft being written.
	await post(mainChat, { type: 'moveTabToNew', id: moving, draft: 'moving draft', location: 'tab' });
	const panels = await until(() => hook(app, 'panels()'), (p) => p?.length === 1 && p[0].tabs.some((t) => t.id === moving) && !!p[0].identity);
	if (!panels.length) {
		console.log('debug', await ui.evaluate(`[document.querySelector('.chat-status')?.textContent, [...document.querySelectorAll('.toast')].map((t) => t.textContent).join(' / ')].join(' || ')`));
	}
	check('Move to a new tab makes a chat tab with the conversation', panels.length === 1 && panels[0].tabs.some((t) => t.id === moving), JSON.stringify(panels));
	check('it is a tab of the workbench', (await until(() => dockTabs(ui), (n) => n === 1)) === 1);
	check('and the side chat no longer holds it', !(await hook(app, 'tabs()')).some((t) => t.id === moving));
	const tabFrame = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/') && t.url.includes(`w=${panels[0].key}`), 'the chat tab\'s page', 20_000));
	const draft = await until(() => tabFrame.evaluate(`document.querySelector('textarea')?.value ?? ''`), (v) => v.includes('moving draft'), 15000);
	check('its page shows the conversation with its draft', draft.includes('moving draft'), JSON.stringify(draft));
	const title = await ui.evaluate(`[...document.querySelectorAll('.dv-tab')].map((t) => t.textContent).join('|')`);
	check('the tab is named after the conversation, not the surface', !/HoverDeck #/.test(title) && title.length > 0, title);
	writeFileSync(join(shots, 'chattab.png'), Buffer.from((await ui.send('Page.captureScreenshot', { format: 'png' })).result.data, 'base64'));

	// Back: dropped on the side chat (what the drop zone over it does).
	const zone = await ui.evaluate(`(() => { const z = document.querySelector('.chat-return-zone'); return !!z && z.hidden; })()`);
	check('the side chat has a drop zone, hidden until a chat tab is dragged', zone);
	await ui.evaluate(`window.hoverdeck.chat.returnPanel(${JSON.stringify(panels[0].key)})`);
	check('dropped on the side chat, the conversation goes back', (await until(() => hook(app, 'tabs()'), (t) => t.some((x) => x.id === moving))).some((t) => t.id === moving));
	check('and its tab closes', (await until(() => dockTabs(ui), (n) => n === 0)) === 0 && (await until(() => hook(app, 'panels()'), (p) => p.length === 0)).length === 0);

	// Dragged out of the chat's strip and let go of over the left panel. Chromium delivers no drop
	// from the chat's frame to this page: the chat says the drag ended untaken, main reads the
	// pointer (the check says where it is) and the page decides by that point.
	const drag = await hook(app, 'drag()');
	const pointAt = (selector) => ui.evaluate(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })()`)
		.then((p) => app.mainEval(`(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith('hoverdeck://')); const b = w.getContentBounds(); globalThis.__hoverdeckPointer = { x: b.x + ${p.x}, y: b.y + ${p.y} }; return 1; })()`));
	await post(mainChat, { type: 'beginTabDrag', id: moving, draft: '' });
	const frozen = await until(() => ui.evaluate(`document.body.classList.contains('chat-tab-detaching')`), Boolean, 3000);
	check('a drag in the chat\'s strip freezes the pages and marks where it can go', frozen);
	await pointAt('#sidebar');
	await post(mainChat, { type: 'endTabDrag', id: moving, kind: 'chat', dropped: false });
	check('let go of over the left panel, the conversation becomes a chat tab', (await until(() => hook(app, 'panels()'), (p) => p.length === 1 && p[0].tabs.some((t) => t.id === moving))).length === 1);
	check('and the pages are live again', !(await ui.evaluate(`document.body.classList.contains('chat-tab-detaching')`)));
	const row = await until(() => ui.evaluate(`!!document.querySelector('#sidebar [data-panel^="chat-tab-"]')`), Boolean);
	check('the left panel lists it as a tab', row);

	// Back: its row in the left panel dragged onto the chat (the drop zone over it takes it).
	const zoneShown = await ui.evaluate(`(() => {
		const row = document.querySelector('#sidebar [data-panel^="chat-tab-"]');
		window.__dt = new DataTransfer();
		row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
		return !document.querySelector('.chat-return-zone').hidden;
	})()`);
	check('dragging its row shows the drop zone over the chat', zoneShown);
	await ui.evaluate(`(() => {
		const zone = document.querySelector('.chat-return-zone');
		zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
		zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: window.__dt }));
		document.querySelector('#sidebar [data-panel^="chat-tab-"]')?.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: window.__dt }));
	})()`);
	check('dropped on the chat, the conversation is back in the chat\'s tabs', (await until(() => hook(app, 'tabs()'), (t) => t.some((x) => x.id === moving))).some((t) => t.id === moving));
	check('and its row and tab are gone', (await until(() => hook(app, 'panels()'), (p) => p.length === 0)).length === 0 && !(await ui.evaluate(`!!document.querySelector('#sidebar [data-panel^="chat-tab-"]')`)));

	// Let go of over the chat itself (nothing took it there): nothing moves.
	await post(mainChat, { type: 'beginTabDrag', id: moving, draft: '' });
	await pointAt('#chat');
	await post(mainChat, { type: 'endTabDrag', id: moving, kind: 'chat', dropped: false });
	await sleep(800);
	check('let go of over the chat, it stays', (await hook(app, 'panels()')).length === 0);

	// Out again, for the restart below; the drop path that does reach this page (synthetic) too.
	await post(mainChat, { type: 'beginTabDrag', id: moving, draft: '' });
	const lit = await dropOn(ui, '#workbench', 'application/x-ai-browser-chat-tab', { source: drag.source, id: moving, token: drag.token });
	check('the workbench is lit as the place it would go', lit);
	check('dropped on the workbench, it becomes a chat tab', (await until(() => hook(app, 'panels()'), (p) => p.length === 1 && p[0].tabs.some((t) => t.id === moving))).length === 1);
	const forged = await dropOn(ui, '#workbench', 'application/x-ai-browser-chat-tab', { source: drag.source, id: (await hook(app, 'tabs()'))[0].id, token: 'not-the-token' });
	await sleep(800);
	check('a drop with a forged token moves nothing', (await hook(app, 'panels()')).length === 1, String(forged));

	// A chat terminal, onto the sidebar, then back.
	await post(mainChat, { type: 'newTerminal' });
	const terminals = await until(() => hook(app, 'terminals()'), (t) => t.length === 1, 15000);
	check('a chat terminal is open in the side chat', terminals.length === 1);
	await post(mainChat, { type: 'beginTerminalDrag', id: terminals[0] });
	await pointAt('#sidebar');
	await post(mainChat, { type: 'endTabDrag', id: terminals[0], kind: 'terminal', dropped: false });
	const withTerminal = await until(() => hook(app, 'panels()'), (p) => p.some((x) => x.terminals.includes(terminals[0])));
	check('let go of over the left panel, the terminal becomes a chat tab', withTerminal.some((x) => x.terminals.includes(terminals[0])), JSON.stringify(withTerminal));
	check('and leaves the side chat', (await hook(app, 'terminals()')).length === 0);
	// Back by its row in the left panel, dragged onto the chat.
	await ui.evaluate(`(() => {
		const rows = [...document.querySelectorAll('#sidebar [data-panel^="chat-tab-"]')];
		const row = rows.find((r) => /zsh|bash|sh|Terminal/i.test(r.textContent)) ?? rows[rows.length - 1];
		const dt = new DataTransfer();
		row.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
		const zone = document.querySelector('.chat-return-zone');
		zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
		zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
		row.dispatchEvent(new DragEvent('dragend', { bubbles: true, dataTransfer: dt }));
	})()`);
	check('its row dropped on the chat, the terminal goes back', (await until(() => hook(app, 'terminals()'), (t) => t.length === 1)).length === 1);
	check('with its tab closed, the empty conversation beside it gone', (await until(() => hook(app, 'panels()'), (p) => p.length === 1)).length === 1);

	// A restart: the chat tab comes back with its conversation.
	await sleep(800);
	await app.mainEval(`(process.mainModule.require('electron').app.quit(), 1)`).catch(() => {});
	await Promise.race([app.close(), sleep(6000)]);
	app = await launch({ profile, layout: 'sidebar' });
	const ui2 = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window again'));
	const back = await until(() => hook(app, 'panels()'), (p) => p?.length === 1 && p[0].tabs.some((t) => t.chat === movingChat), 20_000);
	check('after a restart the chat tab comes back with its conversation', back?.length === 1 && back[0].tabs.some((t) => t.chat === movingChat), JSON.stringify(back));
	check('and the side chat does not hold it too', !(await hook(app, 'tabs()')).some((t) => t.chat === movingChat));
	check('as a tab of the workbench', (await until(() => dockTabs(ui2), (n) => n === 1)) === 1);
	await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/') && t.url.includes(`w=${back[0].key}`), 'the restored tab\'s page', 20_000);
	check('and its page', true);
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
	}
	failed = true;
} finally {
	app.close();
}
process.exit(failed ? 1 : 0);
