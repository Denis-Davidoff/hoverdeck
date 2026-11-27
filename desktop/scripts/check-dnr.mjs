// declarativeNetRequest, which HoverDeck enforces itself (src/main/dnr.ts, dnrHost.ts): a local
// test extension, written into a fresh profile as if installed from the store, has a static
// ruleset that blocks a script, redirects another to a data: URL, sets a request header and a
// response header, and allows everything inside one frame; a second ruleset is switched on and
// one of its rules off again from the extension's worker; a dynamic rule added there blocks a
// script and is still in force after a restart. The same worker watches the requests with
// chrome.webRequest, which HoverDeck feeds itself (src/main/webRequestHost.ts): Electron's own
// delivers nothing once the session has listeners of its own. No network: everything is served
// on 127.0.0.1.
//
//   npm run build && node scripts/check-dnr.mjs
import { createHash, generateKeyPairSync } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const seen = [];
const server = createServer((req, res) => {
	const url = new URL(req.url, 'http://x');
	seen.push({ path: url.pathname + url.search, hdReq: req.headers['x-hd-req'] });
	const js = (body) => res.writeHead(200, { 'content-type': 'text/javascript' }).end(body);
	switch (url.pathname) {
		case '/page.html':
			return res.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><title>dnr</title>
<script src="/ok.js"></script>
<script src="/blocked.js" onerror="window.blockedFailed = 1"></script>
<script src="/redirect-me.js"></script>
<script src="/dyn.js" onerror="window.dynFailed = 1"></script>
<script src="/surrogate.js" onerror="window.surrogateFailed = 1"></script>
<iframe src="/frame.html"></iframe>
<script>window.hdr = fetch('/hdr').then(async (r) => ({ body: await r.text(), res: r.headers.get('x-hd-res') }));</script>`);
		case '/frame.html':
			return res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><script src="/blocked.js?in-frame" onerror="window.blockedFailed = 1"></script>');
		case '/ok.js': return js('window.ok = 1');
		case '/blocked.js': return js('window.blockedLoaded = 1');
		case '/redirect-me.js': return js('window.redirected = "server"');
		case '/dyn.js': return js('window.dyn = 1');
		case '/surrogate.js': return js('window.surrogate = "server"');
		case '/hdr': return res.writeHead(200, { 'content-type': 'text/plain' }).end(String(req.headers['x-hd-req'] ?? 'none'));
		default: return res.writeHead(404).end();
	}
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

let failed = false;
const check = (name, ok, detail = '') => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) failed = true;
};

// The extension, keyed so Chromium gives it the id the store would.
const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const der = publicKey.export({ type: 'spki', format: 'der' });
const id = [...createHash('sha256').update(der).digest('hex').slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-dnr-'));
const folder = join(profile, 'extensions', id, '1.0');
mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, 'manifest.json'), JSON.stringify({
	manifest_version: 3,
	name: 'DNR check',
	version: '1.0',
	key: der.toString('base64'),
	background: { service_worker: 'bg.js' },
	permissions: ['declarativeNetRequest', 'webRequest'],
	host_permissions: ['<all_urls>'],
	web_accessible_resources: [{ resources: ['noop.js'], matches: ['<all_urls>'] }],
	declarative_net_request: { rule_resources: [{ id: 'main', enabled: true, path: 'main.json' }, { id: 'extra', enabled: false, path: 'extra.json' }] },
}));
writeFileSync(join(folder, 'bg.js'), `self.ready = true;
self.wr = [];
const note = (event) => (d) => {
	if (d.url.includes('127.0.0.1')) self.wr.push({ event, path: new URL(d.url).pathname, type: d.type, tab: d.tabId > 0, status: d.statusCode, error: d.error, req: Array.isArray(d.requestHeaders), res: Array.isArray(d.responseHeaders) });
};
chrome.webRequest.onBeforeRequest.addListener(note('onBeforeRequest'), { urls: ['<all_urls>'], types: ['script', 'xmlhttprequest'] });
chrome.webRequest.onBeforeSendHeaders.addListener(note('onBeforeSendHeaders'), { urls: ['<all_urls>'] }, ['requestHeaders']);
chrome.webRequest.onHeadersReceived.addListener(note('onHeadersReceived'), { urls: ['<all_urls>'] }, ['responseHeaders']);
chrome.webRequest.onCompleted.addListener(note('onCompleted'), { urls: ['<all_urls>'] });
chrome.webRequest.onErrorOccurred.addListener(note('onErrorOccurred'), { urls: ['<all_urls>'] });
chrome.webRequest.onBeforeRequest.addListener(note('imagesOnly'), { urls: ['<all_urls>'], types: ['image'] });
const gone = (d) => self.wr.push({ event: 'removed', path: new URL(d.url).pathname });
chrome.webRequest.onCompleted.addListener(gone, { urls: ['<all_urls>'] });
chrome.webRequest.onCompleted.removeListener(gone);
`);
writeFileSync(join(folder, 'noop.js'), 'window.surrogate = "extension";');
writeFileSync(join(folder, 'main.json'), JSON.stringify([
	{ id: 1, priority: 1, condition: { urlFilter: '/blocked.js', resourceTypes: ['script'] }, action: { type: 'block' } },
	{ id: 2, priority: 1, condition: { urlFilter: '|http://127.0.0.1*/redirect-me.js' }, action: { type: 'redirect', redirect: { url: 'data:text/javascript,window.redirected%3D%22rule%22' } } },
	{ id: 3, priority: 2, condition: { urlFilter: '/frame.html', resourceTypes: ['sub_frame'] }, action: { type: 'allowAllRequests' } },
	{ id: 4, condition: { urlFilter: '/hdr', resourceTypes: ['xmlhttprequest'] }, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-HD-Req', operation: 'set', value: 'yes' }], responseHeaders: [{ header: 'X-HD-Res', operation: 'set', value: 'ok' }] } },
	{ id: 5, condition: {}, action: { type: 'nonsense' } },
	{ id: 6, condition: { urlFilter: '/surrogate.js' }, action: { type: 'redirect', redirect: { extensionPath: '/noop.js' } } },
]));
writeFileSync(join(folder, 'extra.json'), JSON.stringify([
	{ id: 1, condition: { urlFilter: '/ok.js' }, action: { type: 'block' } },
]));
writeFileSync(join(profile, 'extensions', 'extensions.json'), JSON.stringify({ version: 1, extensions: [{ id, version: '1.0', enabled: true, installedAt: Date.now() }] }));

async function run(phase) {
	const app = await launch({ profile });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		await sleep(800);
		const worker = await connect(await app.waitFor((t) => t.type === 'service_worker' && t.url.includes(id), 'the extension worker', 20_000).catch(async () => {
			await app.mainEval(`process.mainModule.require('electron').session.fromPartition('persist:browser').serviceWorkers.startWorkerForScope('chrome-extension://${id}/').then(() => 1)`);
			return app.waitFor((t) => t.type === 'service_worker' && t.url.includes(id), 'the extension worker', 10_000);
		}));
		const inWorker = (code) => worker.evaluate(`(async () => { try { return JSON.stringify(await (${code})); } catch (e) { return JSON.stringify({ error: e.message }); } })()`).then((v) => JSON.parse(v ?? 'null'));
		const open = async () => {
			await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'newBrowserTab')`);
			await sleep(400);
			const url = `${base}/page.html?${phase}-${Date.now()}`;
			await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(url)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
			const page = await connect(await app.waitFor((t) => t.url === url, 'the page', 15_000));
			await sleep(1500);
			return {
				read: (expression) => page.evaluate(expression),
				frame: async (expression) => {
					const frame = (await app.targets()).find((t) => t.url === `${base}/frame.html`);
					return frame ? (await connect(frame)).evaluate(expression) : page.evaluate(`document.querySelector('iframe').contentWindow.eval(${JSON.stringify(expression)})`);
				},
			};
		};
		if (phase === 'first') {
			check('chrome.declarativeNetRequest is HoverDeck\'s', (await inWorker(`String(chrome.declarativeNetRequest.updateDynamicRules).includes('native code')`)) === false);
			check('the manifest\'s enabled ruleset is on', JSON.stringify(await inWorker('chrome.declarativeNetRequest.getEnabledRulesets()')) === '["main"]');
			check('a malformed rule is refused with Chrome\'s words', /action\.type/.test((await inWorker(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 1, condition: {}, action: { type: 'x' } }] })`))?.error ?? ''));
			let page = await open();
			check('an ordinary script loads', (await page.read('window.ok')) === 1);
			check('a block rule stops a script', (await page.read('[window.blockedLoaded, window.blockedFailed]')).join() === ',1', JSON.stringify(seen.filter((s) => s.path.startsWith('/blocked'))));
			check('a redirect rule sends a script to a data: URL', (await page.read('window.redirected')) === 'rule', String(await page.read('window.redirected')));
			check('a redirect rule sends a script to the extension\'s own file', (await page.read('window.surrogate')) === 'extension', String(await page.read('window.surrogate')));
			const hdr = await page.read('window.hdr');
			check('a request header is set', hdr?.body === 'yes', JSON.stringify(hdr));
			check('a response header is set', hdr?.res === 'ok', JSON.stringify(hdr));
			check('allowAllRequests on a frame lets its requests through', (await page.frame('window.blockedLoaded')) === 1, JSON.stringify(seen.filter((s) => s.path.startsWith('/blocked'))));
			check('the dynamic rule is not there yet', (await page.read('window.dyn')) === 1);

			const wr = await inWorker('self.wr');
			const saw = (event, path) => wr.find((e) => e.event === event && e.path === path);
			check('chrome.webRequest is HoverDeck\'s', (await inWorker(`String(chrome.webRequest.onBeforeRequest.addListener).includes('native code')`)) === false);
			check('webRequest: onBeforeRequest sees a script of the page, in its tab', !!saw('onBeforeRequest', '/ok.js')?.tab && saw('onBeforeRequest', '/ok.js')?.type === 'script', JSON.stringify(wr.slice(0, 8)));
			check('webRequest: request and response headers when asked for', !!saw('onBeforeSendHeaders', '/ok.js')?.req && !!saw('onHeadersReceived', '/ok.js')?.res);
			check('webRequest: onCompleted with the status', saw('onCompleted', '/ok.js')?.status === 200);
			check('webRequest: a request a rule blocked ends in onErrorOccurred', /BLOCKED_BY_CLIENT/.test(saw('onErrorOccurred', '/blocked.js')?.error ?? ''), JSON.stringify(wr.filter((e) => e.path === '/blocked.js')));
			check('webRequest: a filter\'s types are honoured, and a removed listener hears nothing', !wr.some((e) => e.event === 'imagesOnly' || e.event === 'removed'));
			check('webRequest: the page itself is filtered out by types', !saw('onBeforeRequest', '/page.html') && !!saw('onCompleted', '/page.html'));

			check('a dynamic rule is added', (await inWorker(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 7, condition: { urlFilter: '/dyn.js' }, action: { type: 'block' } }] })`)) === null);
			check('and listed', JSON.stringify(await inWorker('chrome.declarativeNetRequest.getDynamicRules().then((r) => r.map((x) => x.id))')) === '[7]');
			check('a second ruleset is switched on', (await inWorker(`chrome.declarativeNetRequest.updateEnabledRulesets({ enableRulesetIds: ['extra'] }).then(() => chrome.declarativeNetRequest.getEnabledRulesets())`)).join() === 'main,extra');
			page = await open();
			check('the dynamic rule blocks', (await page.read('[window.dyn, window.dynFailed]')).join() === ',1');
			check('the second ruleset blocks', (await page.read('window.ok')) === undefined);
			await inWorker(`chrome.declarativeNetRequest.updateStaticRules({ rulesetId: 'extra', disableRuleIds: [1] })`);
			check('a static rule is switched off', JSON.stringify(await inWorker(`chrome.declarativeNetRequest.getDisabledRuleIds({ rulesetId: 'extra' })`)) === '[1]');
			page = await open();
			check('and no longer blocks', (await page.read('window.ok')) === 1);
			check('tabIds is refused outside session rules', /session-scoped/.test((await inWorker(`chrome.declarativeNetRequest.updateDynamicRules({ addRules: [{ id: 8, condition: { tabIds: [1] }, action: { type: 'block' } }] })`))?.error ?? ''));
			check('isRegexSupported answers', JSON.stringify(await inWorker(`chrome.declarativeNetRequest.isRegexSupported({ regex: '(' })`)) === '{"isSupported":false,"reason":"syntaxError"}');
		} else {
			check('after a restart the dynamic rule is kept', JSON.stringify(await inWorker('chrome.declarativeNetRequest.getDynamicRules().then((r) => r.map((x) => x.id))')) === '[7]');
			check('and the enabled rulesets', (await inWorker('chrome.declarativeNetRequest.getEnabledRulesets()')).join() === 'main,extra');
			const page = await open();
			check('and they still block', (await page.read('[window.dyn, window.dynFailed]')).join() === ',1');
			check('the switched-off rule stays off', (await page.read('window.ok')) === 1);
		}
	} finally {
		await app.close();
	}
}

try {
	await run('first');
	await run('second');
} catch (error) {
	failed = true;
	console.log('FAIL', error.message);
} finally {
	server.close();
}
process.exit(failed ? 1 : 0);
