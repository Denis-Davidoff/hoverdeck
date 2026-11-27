// Chrome extensions from the Chrome Web Store, against the live store (not part of
// `npm run check`, like probe-google-signin.mjs: it needs the network and Google's answer).
// The store page's bar adds Dark Reader, which then darkens a local page through its content
// script and service worker; React Developer Tools is added by id; both come back after a
// restart, under the store's ids; its toolbar button shows its icon and badge and opens its
// popup in a bubble; the chrome.* APIs HoverDeck provides itself (tabs, windows, permissions,
// contextMenus, notifications) answer from its service worker; removing takes the files.
// Then AdBlock: its declarativeNetRequest rules block an advertising script and its element
// hiding hides an advertising block (the rules engine itself is check-dnr.mjs, with no network).
//
//   npm run build && node scripts/check-extensions.mjs
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const darkReader = 'eimadpbcbfnmbkopoojfekhnkhdbieeh';
const reactTools = 'fmkadmapgofadopljbjfkapdkoienihi';
const adblock = 'gighmmpiobklfepjocnamgkkbiglidom';

const server = createServer((_req, res) => {
	res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end('<!doctype html><meta charset="utf-8"><title>Plain</title><body style="background:#fff;color:#000"><h1>A white page</h1><p>Text.</p>');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) {
		failed = true;
		throw new Error(name);
	}
};
const until = async (read, ok, ms = 15_000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(200);
		value = await read();
	}
	return value;
};

const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-extensions-'));

async function session() {
	const app = await launch({ profile });
	const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(500);
	const command = (name) => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const open = async (url) => {
		await command('newBrowserTab');
		await sleep(400);
		await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(url)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	};
	const store = (expression) => app.mainEval(`(async () => { const store = globalThis.__hoverdeckExtensions; return ${expression}; })()`);
	const clickAt = async (expression) => {
		const [x, y] = await ui.evaluate(`(() => { const r = (${expression}).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
		}
	};
	const promptText = () => ui.evaluate(`[...document.querySelectorAll('.browser-prompt-text')].map(p => p.textContent).join(' | ')`);
	const promptButton = (label) => `[...document.querySelectorAll('.browser-prompt button')].find(b => b.textContent === ${JSON.stringify(label)})`;
	return { app, ui, open, store, clickAt, promptText, promptButton };
}

let s = await session();
try {
	// The store page offers the extension in a bar; the store's own button wants Chrome.
	await s.open(`https://chromewebstore.google.com/detail/dark-reader/${darkReader}`);
	// A fresh profile in the EU meets Google's consent page first (a redirect, so the tab's
	// first address is the store's); the check declines it.
	const consentOrOffer = await until(async () => (await s.promptText()).includes('HoverDeck') || (await s.app.targets()).some((t) => t.url.startsWith('https://consent.google.com/')), Boolean, 30_000);
	const consentTarget = consentOrOffer && (await s.app.targets()).find((t) => t.url.startsWith('https://consent.google.com/'));
	if (consentTarget) {
		const consent = await connect(consentTarget);
		// Pressed until the page leaves: a press before its script is ready does nothing.
		await until(async () => {
			await consent.evaluate(`(() => { if (document.readyState !== 'complete') return; const b = [...document.querySelectorAll('form button')]; (b.find((x) => /reject|отклон|ablehn|elutasít/i.test(x.textContent)) ?? b[0])?.click(); })()`).catch(() => {});
			await sleep(1000);
			return (await s.app.targets()).some((t) => t.url.startsWith('https://chromewebstore.google.com/'));
		}, Boolean, 30_000);
	}
	const offer = await until(s.promptText, (t) => t.includes('HoverDeck'), 30_000);
	check('a Chrome Web Store page offers to add the extension', offer.includes('can be added to HoverDeck'), offer || (await s.app.targets()).map((t) => t.url).join(', '));
	await s.app.mainEval(`globalThis.__hoverdeckAnswers = [0]; globalThis.__hoverdeckAsked = []`);
	await s.clickAt(s.promptButton('Add to HoverDeck'));
	const added = await until(s.promptText, (t) => /Added|Could not/.test(t), 60_000);
	check('Add to HoverDeck installs it', added.includes('Added'), added);
	const asked = await s.app.mainEval(`JSON.stringify(globalThis.__hoverdeckAsked)`);
	check('the install question named it and what it may do', asked.includes('Dark Reader') && asked.includes('every website'), asked.slice(0, 300));

	const listed = JSON.parse(await s.store(`JSON.stringify(await store.list())`));
	const dark = listed.find((e) => e.id === darkReader);
	check('it is listed, enabled and loaded, with no error', dark && dark.enabled && dark.loaded && !dark.error, JSON.stringify(dark));
	const loadedId = await s.app.mainEval(`process.mainModule.require('electron').session.fromPartition('persist:browser').extensions.getExtension(${JSON.stringify(darkReader)})?.id`);
	check('Chromium loaded it under the store\'s id', loadedId === darkReader, String(loadedId));
	check('what neither Electron nor HoverDeck provides is named, and nothing else', dark.unavailable.includes('fontSettings') && !dark.unavailable.includes('contextMenus'), JSON.stringify(dark.unavailable));

	// React Developer Tools by id, through the same install the palette uses.
	await s.app.mainEval(`globalThis.__hoverdeckAnswers = [0]`);
	const react = JSON.parse(await s.store(`JSON.stringify(await store.install(${JSON.stringify(reactTools)}))`));
	check('an extension is added by its id', react.ok && react.extension.loaded, JSON.stringify(react).slice(0, 300));

	// Dark Reader's content script asks its service worker for a theme and darkens the page.
	await s.open(`${base}/plain`);
	const page = await connect(await s.app.waitFor((t) => t.url === `${base}/plain`, 'the plain page'));
	const darkened = await until(() => page.evaluate(`!!document.querySelector('style.darkreader') && getComputedStyle(document.body).backgroundColor`), (v) => !!v && v !== 'rgb(255, 255, 255)', 20_000);
	check('its content script and service worker darken a page', !!darkened && darkened !== 'rgb(255, 255, 255)', String(darkened));

	// Its toolbar button, beside the address, for the page in front.
	const button = await until(() => s.ui.evaluate(`(() => { const b = [...document.querySelectorAll('.extension-button')].find((x) => x.offsetParent && x.dataset.extension === ${JSON.stringify(darkReader)}); return b ? [b.title, !b.querySelector('img').hidden && b.querySelector('img').naturalWidth > 0] : null; })()`), (v) => !!v && v[1], 15_000);
	check('its toolbar button shows its name and icon', !!button && button[0].startsWith('Dark Reader') && button[1], JSON.stringify(button));

	// Its service worker, through the APIs HoverDeck provides itself.
	const worker = await connect(await s.app.waitFor((t) => t.type === 'service_worker' && t.url.includes(darkReader), 'its service worker', 20_000));
	const run = async (code) => worker.evaluate(`(async () => { try { return JSON.stringify((await (${code})) ?? null); } catch (e) { return JSON.stringify('err ' + e.message); } })()`).then(JSON.parse);
	const front = await run(`chrome.tabs.query({ active: true, currentWindow: true }).then((t) => t.map((x) => [x.url, x.windowId]))`);
	check('tabs.query answers the tab in front, in a window', front.length === 1 && front[0][0] === `${base}/plain` && front[0][1] > 0, JSON.stringify(front));
	const windows = await run(`chrome.windows.getAll({ populate: true }).then((w) => w.map((x) => x.tabs.length))`);
	check('windows.getAll lists the window with its tabs', Array.isArray(windows) && windows.length === 1 && windows[0] >= 1, JSON.stringify(windows));
	const panelsBefore = await s.app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().filter((c) => c.getURL().startsWith('https://example.org')).length`);
	const created = await run(`chrome.tabs.create({ url: 'https://example.org/', active: false }).then((t) => [t.id > 0, t.windowId > 0])`);
	const opened = await until(() => s.app.mainEval(`process.mainModule.require('electron').webContents.getAllWebContents().filter((c) => c.getURL().startsWith('https://example.org')).length`), (n) => n > panelsBefore, 10_000);
	check('tabs.create opens a tab', JSON.stringify(created) === '[true,true]' && opened > panelsBefore, `${JSON.stringify(created)} ${opened}`);

	// An optional permission: asked natively, and refused without asking for a while after a no.
	await s.app.mainEval(`globalThis.__hoverdeckAnswers = [1]; globalThis.__hoverdeckAsked = []`);
	const denied = await run(`chrome.permissions.request({ permissions: ['contextMenus'] })`);
	const quiet = await run(`chrome.permissions.request({ permissions: ['contextMenus'] })`);
	const askedOnce = await s.app.mainEval(`globalThis.__hoverdeckAsked.length`);
	check('a refused optional permission is not asked again at once', denied === false && quiet === false && askedOnce === 1, `${denied} ${quiet} ${askedOnce}`);
	await s.app.mainEval(`globalThis.__hoverdeckExtensionHost.deniedAt.clear(); globalThis.__hoverdeckAnswers = [0]`);
	const granted = await run(`chrome.permissions.request({ permissions: ['contextMenus'] }).then(async (r) => [r, await chrome.permissions.contains({ permissions: ['contextMenus'] })])`);
	check('an optional permission HoverDeck provides is granted after the question', JSON.stringify(granted) === '[true,true]', JSON.stringify(granted));
	const notOptional = await run(`chrome.permissions.request({ permissions: ['debugger'] })`);
	check('a permission it did not list as optional is refused', String(notOptional).startsWith('err'), String(notOptional));

	// A context menu item, shown in the page's menu, its click back in the worker.
	await run(`new Promise((r) => { globalThis.__clicked = []; chrome.contextMenus.onClicked.addListener((info, tab) => globalThis.__clicked.push([info.menuItemId, info.selectionText, tab?.url])); chrome.contextMenus.create({ id: 'hd-check', title: 'Look up "%s"', contexts: ['selection'] }, r); })`);
	const menuItems = await s.app.mainEval(`(() => { const wc = process.mainModule.require('electron').webContents.getAllWebContents().find((c) => c.getURL() === ${JSON.stringify(`${base}/plain`)}); const items = globalThis.__hoverdeckExtensionHost.contextMenuItems(wc, { selectionText: 'Text', pageURL: wc.getURL(), frameURL: '', linkURL: '', srcURL: '', mediaType: 'none', isEditable: false }); const flat = items.flatMap((i) => i.submenu ? i.submenu : [i]); flat.find((i) => i.label === 'Look up "Text"')?.click(); return JSON.stringify(flat.map((i) => i.label)); })()`);
	const clicked = await until(() => run(`globalThis.__clicked`), (v) => Array.isArray(v) && v.length > 0, 5_000);
	check('a context menu item shows in the page\'s menu and its click reaches the worker', menuItems.includes('Look up \\"Text\\"') && JSON.stringify(clicked) === JSON.stringify([['hd-check', 'Text', `${base}/plain`]]), `${menuItems} ${JSON.stringify(clicked)}`);

	// A notification, and the badge on the toolbar button.
	const note = await run(`chrome.notifications.create('hd-check', { type: 'basic', iconUrl: '../icons/dr_active_38.png', title: 'HoverDeck check', message: 'hello' }).then(async (id) => [id, Object.keys(await chrome.notifications.getAll()), await chrome.notifications.clear(id)])`);
	check('notifications are created, listed and cleared', JSON.stringify(note) === '["hd-check",["hd-check"],true]', JSON.stringify(note));
	const ours = await run(`String(chrome.action.setBadgeText).includes('native code')`);
	check('chrome.action is HoverDeck\'s, not Electron\'s', ours === false, String(ours));
	await run(`chrome.action.setBadgeText({ text: '7' })`);
	const badge = await until(() => s.ui.evaluate(`[...document.querySelectorAll('.extension-button')].find((x) => x.offsetParent && x.dataset.extension === ${JSON.stringify(darkReader)})?.querySelector('.extension-badge')?.textContent`), (v) => v === '7', 5_000);
	check('a badge set by the worker shows on the button', badge === '7', String(badge));
	await run(`chrome.action.setBadgeText({ text: '' })`);

	// The popup, in a bubble under the button, knowing the tab it is about.
	await s.clickAt(`[...document.querySelectorAll('.extension-button')].find((x) => x.offsetParent && x.dataset.extension === ${JSON.stringify(darkReader)})`);
	const popup = await connect(await s.app.waitFor((t) => t.type === 'page' && t.url.includes(`${darkReader}/ui/popup`), 'its popup', 15_000));
	const popupText = await until(() => popup.evaluate(`document.body?.innerText ?? ''`), (t) => t.includes('127.0.0.1') && !t.startsWith('Loading, please wait\nLoading'), 15_000);
	const bubble = JSON.parse(await s.app.mainEval(`JSON.stringify(process.mainModule.require('electron').BrowserWindow.getAllWindows().filter((w) => w.getParentWindow()).map((w) => [w.getBounds(), w.isVisible()]))`));
	check('the popup opens in a bubble and shows the tab in front', popupText.includes('127.0.0.1') && bubble.length === 1 && bubble[0][1] && bubble[0][0].width > 100, `${JSON.stringify(popupText.slice(0, 80))} ${JSON.stringify(bubble)}`);
	await s.app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows().filter((w) => w.getParentWindow()).forEach((w) => w.close())`);

	// A store address that names nothing is refused with a sentence.
	const bad = JSON.parse(await s.store(`JSON.stringify(await store.install('https://example.com/'))`));
	check('a non-store address is refused', !bad.ok && /not a Chrome Web Store/.test(bad.error), bad.error);

	await s.app.close();

	// After a restart both are loaded again, before any tab.
	s = await session();
	const again = JSON.parse(await s.store(`JSON.stringify(await store.list())`));
	check('after a restart both are loaded again', again.length === 2 && again.every((e) => e.loaded && !e.error), JSON.stringify(again.map((e) => [e.name, e.loaded, e.error])));
	const kept = await s.app.mainEval(`JSON.stringify([[...(globalThis.__hoverdeckExtensionHost.menus.get(${JSON.stringify(darkReader)})?.keys() ?? [])], globalThis.__hoverdeckExtensions.optionalGranted(${JSON.stringify(darkReader)})])`);
	check('its menu items and the permission it was granted are kept', kept.includes('hd-check') && kept.includes('contextMenus'), kept);

	// Disabling unloads; removing takes the files and the data.
	const off = JSON.parse(await s.store(`JSON.stringify(await store.setEnabled(${JSON.stringify(reactTools)}, false))`));
	check('disabling unloads it', off.ok && !off.extension.loaded);
	await s.app.mainEval(`globalThis.__hoverdeckAnswers = [0]`);
	const removed = await s.store(`await store.remove(${JSON.stringify(darkReader)})`);
	check('removing takes it out of the session and off the disk', removed === true && !existsSync(join(profile, 'extensions', darkReader)) && !(await s.app.mainEval(`!!process.mainModule.require('electron').session.fromPartition('persist:browser').extensions.getExtension(${JSON.stringify(darkReader)})`)));

	// An MV3 ad blocker: its declarativeNetRequest rules are HoverDeck's to enforce (dnrHost.ts),
	// its element hiding goes through chrome.scripting, which Electron has.
	await s.app.mainEval(`globalThis.__hoverdeckAnswers = [0]`);
	const adblockAdded = JSON.parse(await s.store(`JSON.stringify(await store.install(${JSON.stringify(adblock)}))`));
	check('AdBlock installs', adblockAdded.ok, adblockAdded.error ?? '');
	const ruleCount = await until(() => s.app.mainEval(`globalThis.__hoverdeckExtensionHost.dnr.states.get(${JSON.stringify(adblock)})?.index?.size ?? 0`), (n) => n > 10_000, 30_000);
	check('its static rules are read', ruleCount > 10_000, String(ruleCount));
	await s.open(`${base}/ads`);
	const adsPage = await connect(await s.app.waitFor((t) => t.url === `${base}/ads`, 'a page', 15_000));
	const fetched = await adsPage.evaluate(`Promise.all(['https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', ${JSON.stringify(`${base}/plain`)}].map((u) => fetch(u, { mode: 'no-cors' }).then(() => 'loaded', () => 'blocked')))`);
	check('an advertising script is blocked, the page\'s own request is not', fetched.join() === 'blocked,loaded', fetched.join());
	// Element hiding, on a host AdBlock treats as a site (it leaves an IP address alone): served
	// by the check itself. An intercepted request skips webRequest, so this comes after the above.
	await s.app.mainEval(`(() => { const { session, net } = process.mainModule.require('electron'); session.fromPartition('persist:browser').protocol.handle('https', (req) => new URL(req.url).hostname === 'news.hoverdeck-check.com' ? new Response('<!doctype html><title>News</title><div class="ad-slot">advert</div><p>text</p>', { headers: { 'content-type': 'text/html' } }) : net.fetch(req, { bypassCustomProtocolHandlers: true })); return 1; })()`);
	await s.open('https://news.hoverdeck-check.com/');
	const news = await connect(await s.app.waitFor((t) => t.url === 'https://news.hoverdeck-check.com/', 'the news page', 15_000));
	// Its filter lists are parsed a while after it starts; until then it hides nothing.
	const hidden = await until(async () => {
		const display = await news.evaluate(`getComputedStyle(document.querySelector('.ad-slot')).display`).catch(() => '');
		if (display !== 'none') {
			await news.evaluate('location.reload()').catch(() => {});
			await sleep(3000);
		}
		return display;
	}, (d) => d === 'none', 60_000);
	check('an advertising block in a page is hidden', hidden === 'none', hidden);
	await s.app.mainEval(`process.mainModule.require('electron').session.fromPartition('persist:browser').protocol.unhandle('https')`);
} catch (error) {
	if (!failed) {
		console.log(`FAIL ${error?.message ?? error}`);
		failed = true;
	}
} finally {
	await s.app.close();
	server.close();
	setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
}
process.exitCode = failed ? 1 : 0;
