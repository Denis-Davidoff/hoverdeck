// Scripted check of the Process Explorer: the panel opens from the command, names the
// application's processes (main, the workbench, a page by its title, a terminal's shell),
// measures a page that spins, sorts, pauses, keeps one tab, and comes back after a restart.
//
//   npm run build && node scripts/check-metrics.mjs [screenshot-dir]
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const shots = resolve(process.argv[2] ?? '.');
const pages = {
	// A page that keeps one core busy, so its row has something to show. A worker, because the
	// page is behind the Process Explorer's tab, and a hidden page's timers are throttled to
	// about one run a second (measured: a spinning `setInterval` fell from 59 % to 5 %).
	'/busy': '<!doctype html><meta charset="utf-8"><title>Busy page</title><body><h1>Busy</h1><script>new Worker(URL.createObjectURL(new Blob(["for (;;) {}"], { type: "text/javascript" })));</script>',
};
const server = createServer((req, res) => {
	const page = pages[new URL(req.url, 'http://x').pathname];
	res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '');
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
const until = async (read, ok, ms = 8000) => {
	const end = Date.now() + ms;
	let value = await read();
	while (!ok(value) && Date.now() < end) {
		await sleep(150);
		value = await read();
	}
	return value;
};

const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-metrics-'));
let app = await launch({ profile });
try {
	let ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(500);
	const electron = `process.mainModule.require('electron')`;
	const command = (name) => app.mainEval(`${electron}.BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
	const rows = () => ui.evaluate(`[...document.querySelectorAll('.metrics-row')].map((r) => ({ pid: +r.dataset.pid, kind: [...r.classList].find((c) => c.startsWith('kind-'))?.slice(5), label: r.querySelector('.metrics-label')?.textContent, cpu: +r.cells[2].textContent, depth: parseInt(r.querySelector('.metrics-name').style.paddingLeft) / 16 || 0, qos: r.querySelector('.metrics-qos')?.textContent ?? '' }))`);

	// A page that spins, opened as a user would, and a terminal.
	await command('newBrowserTab');
	await ui.evaluate(`(async () => { for (let k = 0; k < 50 && !(document.activeElement?.classList.contains('browser-address') || document.activeElement?.classList.contains('launcher-input')); k++) await new Promise((r) => setTimeout(r, 100)); const i = document.activeElement; i.value = ${JSON.stringify(base + '/busy')}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`);
	await sleep(1200);
	await command('newTerminal');
	await sleep(800);

	await command('processExplorer');
	const panel = await until(() => ui.evaluate(`!!document.querySelector('.metrics-panel .metrics-row')`), Boolean);
	check('the command opens the Process Explorer with rows', panel);
	const tabs = await ui.evaluate(`[...document.querySelectorAll('.dv-tab')].filter((t) => t.textContent.includes('Process Explorer')).length`);
	check('it is one tab, titled Process Explorer', tabs === 1, String(tabs));

	let list = await until(rows, (r) => r.some((x) => x.label === 'Busy page') && r.some((x) => x.kind === 'terminal'));
	const main = list[0];
	check('the first row is the main process, at depth 0', main?.kind === 'main' && main.label === 'Main process' && main.depth === 0, JSON.stringify(main));
	check('the workbench renderer is named', list.some((x) => x.kind === 'workbench' && x.label === 'Workbench'));
	check('the GPU process is named', list.some((x) => x.kind === 'gpu'));
	check('the page is named by its title', list.some((x) => x.kind === 'page' && x.label === 'Busy page'), list.filter((x) => x.kind === 'page').map((x) => x.label).join(', '));
	if (!list.some((x) => x.label?.startsWith('Terminal: '))) console.log('     ' + list.map((x) => `${'  '.repeat(x.depth)}${x.kind}:${x.label}`).join('\n     '));
	check('the terminal’s shell is under main', list.some((x) => x.kind === 'terminal' && x.label.startsWith('Terminal: ') && x.depth >= 1));
	if (process.platform === 'darwin') {
		check('every row with a process table entry has a priority', list.filter((x) => x.kind !== 'other').every((x) => /^\d+/.test(x.qos)), list.filter((x) => !x.qos).map((x) => x.label).join(', '));
	}

	// Two snapshots apart, the spinning page reads well above idle.
	const busy = await until(rows, (r) => (r.find((x) => x.label === 'Busy page')?.cpu ?? 0) > 20, 10000);
	check('the spinning page is measured busy', (busy.find((x) => x.label === 'Busy page')?.cpu ?? 0) > 20, String(busy.find((x) => x.label === 'Busy page')?.cpu));
	const summary = await ui.evaluate(`[...document.querySelectorAll('.metrics-chip')].map((c) => c.querySelector('.metrics-chip-label').textContent + ': ' + c.querySelector('.metrics-chip-value').textContent)`);
	check('the summary names the main loop, the heap and the cores', ['Main event loop', 'Main heap', 'Cores', 'Processes', 'CPU', 'Memory'].every((n) => summary.some((s) => s.startsWith(n))), summary.join(' | '));
	console.log(`     ${summary.join(' | ')}`);

	// Sorted by CPU, the busiest row is first and nothing is indented.
	await ui.evaluate(`document.querySelector('.metrics-order[data-order="cpu"]').click()`);
	const sorted = await rows();
	check('CPU order: descending, flat', sorted.every((x, i) => i === 0 || sorted[i - 1].cpu >= x.cpu) && sorted.every((x) => x.depth === 0));
	await ui.evaluate(`document.querySelector('.metrics-order[data-order="tree"]').click()`);

	// Paused, the table stands still.
	await ui.evaluate(`document.querySelector('.metrics-pause').click()`);
	const before = await ui.evaluate(`document.querySelector('.metrics-table tbody').innerHTML`);
	await sleep(4500);
	const after = await ui.evaluate(`document.querySelector('.metrics-table tbody').innerHTML`);
	check('pause holds the table', before === after);
	await ui.evaluate(`document.querySelector('.metrics-pause').click()`);

	// The command again brings the same tab forward rather than a second one.
	await command('newTerminal');
	await sleep(300);
	await command('processExplorer');
	await sleep(300);
	const again = await ui.evaluate(`({ count: [...document.querySelectorAll('.dv-tab')].filter((t) => t.textContent.includes('Process Explorer')).length, front: !!document.querySelector('.dv-tab.dv-active-tab')?.textContent.includes('Process Explorer') })`);
	check('the command again brings the open tab forward', again.count === 1 && again.front, JSON.stringify(again));

	const png = await ui.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(join(shots, 'metrics.png'), Buffer.from(png.result.data, 'base64'));

	// After a restart the tab comes back and draws again.
	await app.mainEval(`(${electron}.app.quit(), 1)`).catch(() => {});
	await Promise.race([app.close(), sleep(5000)]);
	app = await launch({ profile });
	ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	const restored = await until(() => ui.evaluate(`[...document.querySelectorAll('.dv-tab')].some((t) => t.textContent.includes('Process Explorer'))`), Boolean, 10000);
	check('after a restart the Process Explorer tab is back', restored);
	// dockview activates a tab on pointerdown: a real press, not .click().
	const [x, y] = await ui.evaluate(`(() => { const r = [...document.querySelectorAll('.dv-tab')].find((t) => t.textContent.includes('Process Explorer')).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
	await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
	await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
	const back = await until(() => ui.evaluate(`!!document.querySelector('.metrics-panel .metrics-row')`), Boolean);
	check('and draws its rows once in front', back);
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
