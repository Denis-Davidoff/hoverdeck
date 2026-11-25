// Scripted checks of the HoverDeck chat on the right: the frame loads the chat, the host
// answers it, its origin is its own, the browser tools reach this window's tabs over the
// chat's MCP server (as an agent's client would), ⌥⌘B hides it, it moves to the content's left, and the choice survives a
// restart. Sends nothing to an agent.
//
//   npm run build && node scripts/check-chat.mjs
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

let failed = false;
function check(name, ok, detail = '') {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
	if (!ok) {
		failed = true;
		process.exitCode = 1;
	}
}
async function until(read, accept, ms = 15_000) {
	const end = Date.now() + ms;
	let value;
	while (Date.now() < end) {
		value = await read();
		if (accept(value)) {
			return value;
		}
		await sleep(150);
	}
	return value;
}

const profile = mkdtempSync(join(tmpdir(), 'hoverdeck-chat-'));
// A folder the window may open from the page: only a recent one can be.
const project = join(realpathSync(profile), 'chat-project');
mkdirSync(project);
writeFileSync(join(project, 'README.md'), '# Chat project\n');
// A one-pixel PNG, opened in the picture viewer.
writeFileSync(join(project, 'pic.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
// A repository on a branch of its own with a local remote, and a change not committed: the
// chat's Git footer diffs it and publishes the branch.
const git = (...args) => execFileSync('git', ['-C', project, ...args], { stdio: 'pipe' }).toString();
git('init', '-q', '-b', 'main');
git('add', '.');
git('-c', 'user.name=Check', '-c', 'user.email=check@example.com', 'commit', '-qm', 'first');
git('checkout', '-qb', 'feature');
writeFileSync(join(project, 'README.md'), '# Chat project\n\nChanged here.\n');
const remote = join(realpathSync(profile), 'remote.git');
execFileSync('git', ['init', '-q', '--bare', remote]);
git('remote', 'add', 'origin', remote);
// A second project, opened beside the first from the page (a recent folder can be).
const other = join(realpathSync(profile), 'other-project');
mkdirSync(other);
writeFileSync(join(other, 'notes.md'), '# Other project\n');
writeFileSync(join(profile, 'workspaces.json'), JSON.stringify({ recent: [project, other] }));

// A page with a button and a frame from another site (`localhost` against `127.0.0.1`), so
// the frame runs in a process of its own.
const server = http.createServer((request, response) => {
	response.setHeader('content-type', 'text/html');
	if (request.url === '/inner') {
		response.end('<title>Inner</title><p id="inner">Inside the frame</p>');
		return;
	}
	response.end(`<title>Chat Check</title><h1 id="heading">Hello from the page</h1>
		<button id="press" onclick="document.getElementById('heading').textContent = 'Pressed'">Press</button>
		<iframe src="http://localhost:${server.address().port}/inner"></iframe>`);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
server.unref();
const origin = `http://127.0.0.1:${server.address().port}`;

/** An MCP client, as an agent of the chat would be one. */
async function mcpClient(app) {
	const state = await until(async () => JSON.parse(await app.mainEval(`JSON.stringify((() => { const s = globalThis.__hoverdeckChat?.mcp(); return s ? { kind: s.kind, url: s.server?.url, token: s.server?.token } : null; })())`)), (s) => s?.kind === 'running', 20_000);
	if (state?.kind !== 'running') {
		return { state };
	}
	let session;
	let id = 0;
	const rpc = async (method, params) => {
		const response = await fetch(state.url, {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${state.token}`, ...(session ? { 'mcp-session-id': session } : {}) },
			body: JSON.stringify({ jsonrpc: '2.0', ...(params === undefined && method.startsWith('notifications/') ? {} : { id: ++id }), method, params }),
		});
		session ??= response.headers.get('mcp-session-id') ?? undefined;
		const text = await response.text();
		return text ? JSON.parse(text) : undefined;
	};
	await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'check', version: '1' } });
	await rpc('notifications/initialized');
	const call = async (name, args = {}) => {
		const answer = await rpc('tools/call', { name, arguments: args });
		const blocks = answer?.result?.content ?? [];
		const text = blocks.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
		const json = (() => {
			for (const block of blocks) {
				try {
					return JSON.parse(block.text);
				} catch {
					// the "this is page data" note before the result
				}
			}
			return undefined;
		})();
		return { text, json, images: blocks.filter((b) => b.type === 'image').length, error: !!answer?.result?.isError };
	};
	return { state, rpc, call };
}

async function session(run) {
	const app = await launch({ profile, layout: 'sidebar' });
	try {
		const ui = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
		await ui.send('Runtime.enable');
		await run({ app, ui });
		check('the application renderer logged no errors', !ui.logs.some((line) => /^(exception|console\.error)/.test(line)), ui.logs.filter((line) => /^(exception|console\.error)/.test(line)).join(' | '));
		await app.mainEval(`process.mainModule.require('electron').app.quit()`).catch(() => {});
		await sleep(800);
		ui.close();
	} finally {
		await app.close();
	}
}

try {
	await session(async ({ app, ui }) => {
		const frameTarget = await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/'), 'the chat frame', 20_000);
		check('the chat is shown on the right at first, in a frame of its own origin', !!frameTarget);
		const chat = await connect(frameTarget);
		await chat.send('Runtime.enable');
		const welcome = await until(() => chat.evaluate(`document.body.innerText`), (text) => /HoverDeck/.test(text) && /New chat/.test(text), 25_000);
		check('the host answers: the chat draws its tabs and the empty chat', /New chat/.test(welcome ?? ''));
		check('the composer is there', await chat.evaluate(`!!document.querySelector('textarea.input')`));
		// The chat's own terminal (the composer's Terminal tab): a real shell, the extension's
		// TerminalHost given the desktop's node-pty (setTerminalHostDefaults).
		const terminalTab = `[...document.querySelectorAll('.composer-tab')].find(b => b.textContent.trim() === 'Terminal')`;
		const shownTerminalTab = await until(() => chat.evaluate(`(() => { const b = ${terminalTab}; return !!b && !b.hidden && !!b.offsetParent; })()`), (v) => v, 15_000);
		check('the composer has its Terminal tab', shownTerminalTab);
		await chat.evaluate(`${terminalTab}.click()`);
		const ownTerminal = await until(() => chat.evaluate(`document.querySelector('.composer-terminal-panel .xterm') ? 'xterm' : document.querySelector('.composer-terminal-panel')?.innerText ?? ''`), (v) => v === 'xterm', 15_000);
		check('opening it starts the conversation\'s own terminal', ownTerminal === 'xterm', ownTerminal);
		await chat.evaluate(`document.querySelector('.composer-terminal-panel .xterm-helper-textarea')?.focus()`);
		await chat.send('Input.insertText', { text: 'echo own-$((40+2))' });
		await chat.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
		await chat.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
		const echoed = await until(() => chat.evaluate(`document.querySelector('.composer-terminal-panel .xterm-rows')?.innerText ?? ''`), (t) => t.includes('own-42'), 15_000);
		check('a command typed there runs in a shell', echoed.includes('own-42'), echoed.slice(-200));
		await chat.evaluate(`[...document.querySelectorAll('.composer-tab')].find(b => b.textContent.trim() === 'Chat').click()`);
		check('the frame cannot reach the window that holds it', await chat.evaluate(`(() => { try { return !window.parent.document; } catch { return true; } })()`));
		check('the chat gets the theme and the font', await chat.evaluate(`getComputedStyle(document.body).fontFamily.includes('system') || getComputedStyle(document.body).fontFamily.includes('BlinkMacSystemFont')`), await chat.evaluate(`getComputedStyle(document.body).fontFamily`));
		const box = await ui.evaluate(`JSON.stringify(document.getElementById('chat').getBoundingClientRect())`);
		const rect = JSON.parse(box);
		check('it sits at the right edge of the window', Math.abs(rect.right - (await ui.evaluate('window.innerWidth'))) <= 1 && rect.width >= 280, box);
		// A tool's output and a diff card, opened from the chat: read-only tabs of the window.
		const panelTitles = `[...document.querySelectorAll('.dv-tab')].map(t => t.textContent.trim()).join('|')`;
		const editorText = `[...document.querySelectorAll('.editor-panel')].map(p => p.innerText.replace(/\\u00a0/g, ' ')).join('|')`;
		await chat.evaluate(`window.aiBrowserChatHost.postMessage({ type: 'openText', name: 'tool-output', text: 'line one\\nline two' })`);
		const textTab = await until(() => ui.evaluate(editorText), (t) => t.includes('line two'));
		check('a text from the chat opens in a read-only tab', textTab.includes('line two') && textTab.includes('Read-only, from the chat'), textTab.slice(0, 160));
		check('named after it', (await ui.evaluate(panelTitles)).includes('tool-output'), await ui.evaluate(panelTitles));
		await chat.evaluate(`window.aiBrowserChatHost.postMessage({ type: 'openDiff', name: 'src/app.ts', diff: '--- a/src/app.ts\\n+++ b/src/app.ts\\n@@ -1,2 +1,2 @@\\n keep\\n-old line\\n+new line\\n' })`);
		const diffTab = await until(() => ui.evaluate(editorText), (t) => t.includes('new line') && t.includes('old line'));
		check('a diff card opens as a comparison of its two sides', diffTab.includes('old line') && diffTab.includes('new line') && diffTab.includes('Left: before'), diffTab.slice(0, 200));
		check('titled with the file and "changes"', (await ui.evaluate(panelTitles)).includes('src/app.ts (changes)'), await ui.evaluate(panelTitles));
		// The chat's QuickPick and input box, drawn where the palette is.
		const asked = (expression) => app.mainEval(`(globalThis.__hoverdeckAsked = ${expression}.then((v) => JSON.stringify(v ?? null)), 'asked')`);
		const answerOf = () => app.mainEval(`globalThis.__hoverdeckAsked`);
		const press = async (key, text) => {
			await ui.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, ...(text ? { text } : {}), windowsVirtualKeyCode: { Enter: 13, ArrowDown: 40, Escape: 27, ' ': 32 }[key] ?? 0 });
			await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
		};
		const typeText = (text) => ui.send('Input.insertText', { text });
		await asked(`globalThis.__hoverdeckChat.window.showQuickPick(['Stash & Switch', { label: 'Commit All & Switch', description: 'commit first' }, 'Cancel'], { title: 'Switch branch' })`);
		const pickShown = await until(() => ui.evaluate(`document.querySelector('.palette-question')?.innerText ?? ''`), (t) => t.includes('Commit All'));
		check('a QuickPick of the chat is drawn where the palette is', pickShown.includes('Switch branch') && pickShown.includes('Stash & Switch'), pickShown.slice(0, 120));
		await typeText('commit');
		await press('Enter', '\r');
		check('typing filters it and Enter answers the item', (await answerOf()) === JSON.stringify({ label: 'Commit All & Switch', description: 'commit first' }), await answerOf());
		await asked(`globalThis.__hoverdeckChat.window.showInputBox({ title: 'Choose a local branch name', value: 'feat', validateInput: (v) => v.includes(' ') ? 'No spaces' : undefined })`);
		await until(() => ui.evaluate(`!!document.querySelector('.palette-question input')`), (v) => v);
		await typeText(' x');
		await press('Enter', '\r');
		const refused = await until(() => ui.evaluate(`document.querySelector('.palette-question .palette-note.error')?.textContent ?? ''`), (t) => t === 'No spaces');
		check('an input box refused by validateInput asks again, saying why', refused === 'No spaces', refused);
		await ui.evaluate(`(() => { const i = document.querySelector('.palette-question input'); i.value = ''; i.dispatchEvent(new Event('input')); })()`);
		await typeText('feat-2');
		await press('Enter', '\r');
		check('and answers the value it takes', (await answerOf()) === '"feat-2"', await answerOf());
		await asked(`globalThis.__hoverdeckChat.window.showInputBox({ title: 'Connection key', password: true })`);
		await until(() => ui.evaluate(`document.querySelector('.palette-question input')?.type ?? ''`), (t) => t === 'password');
		await press('Escape');
		check('Escape answers nothing', (await until(answerOf, (v) => v === 'null')) === 'null');
		// The chat's title buttons, in the window's title bar: each opens what VS Code's view title does.
		const titleClick = async (id) => {
			const box = JSON.parse(await ui.evaluate(`JSON.stringify(document.querySelector('.titlebar [data-command="${id}"]').getBoundingClientRect())`));
			for (const type of ['mousePressed', 'mouseReleased']) {
				await ui.send('Input.dispatchMouseEvent', { type, x: box.left + box.width / 2, y: box.top + box.height / 2, button: 'left', clickCount: 1 });
			}
		};
		const opened = (selector) => until(() => chat.evaluate(`!!document.querySelector(${JSON.stringify(selector)})`), (v) => v);
		const escape = async () => {
			await chat.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Escape', windowsVirtualKeyCode: 27 });
			await chat.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', windowsVirtualKeyCode: 27 });
			await sleep(300);
		};
		const tabCount = () => chat.evaluate(`document.querySelectorAll('.tab-row .tab:not(.terminal-tab)').length`);
		const tabsBefore = await tabCount();
		await titleClick('allAgents');
		check('the title bar\'s All Agents opens the chat\'s list of agents', await opened('.all-agents-panel.open'));
		await escape();
		await titleClick('history');
		check('History opens the chat history', await opened('.history-panel.open:not(.agents-panel)'));
		await escape();
		await titleClick('keepAwake');
		check('Keep Awake opens its popup', await opened('.sleep-popup.open'));
		await escape();
		await titleClick('settings');
		check('Chat Settings opens the settings', await opened('.feature-settings.open'));
		await escape();
		await titleClick('newChat');
		check('New Chat opens a chat tab', (await until(tabCount, (n) => n > tabsBefore)) > tabsBefore);

		// The tab in front is offered to the message as a suggestion: a file, a picture, a page.
		const appCommand = (name) => app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', ${JSON.stringify(name)})`);
		const openInApp = async (rel) => {
			await appCommand('quickOpen');
			await until(() => ui.evaluate(`!!document.querySelector('.palette-input')`), (v) => v);
			await ui.send('Input.insertText', { text: rel });
			await until(() => ui.evaluate(`document.querySelector('.palette-item .palette-label')?.textContent`), (t) => t === rel);
			await press('Enter', '\r');
		};
		const suggested = () => chat.evaluate(`[...document.querySelectorAll('.chip.suggested .chip-label')].map(l => l.textContent).join('|')`);
		await openInApp('README.md');
		const fileOffer = await until(suggested, (t) => t.includes('README.md'));
		check('the file in front is offered to the message', fileOffer.includes('README.md'), fileOffer);
		await chat.evaluate(`[...document.querySelectorAll('.chip.suggested')].find(c => c.textContent.includes('README.md')).querySelector('.chip-add').click()`);
		const attachedText = await until(() => chat.evaluate(`document.querySelector('textarea.input').value`), (v) => v.includes('README.md'));
		check('a click attaches it, and the offer goes', attachedText.includes('README.md') && !(await suggested()).includes('README.md'), attachedText);
		// Text selected in the editor is offered in place of the file.
		// The visible editor: the chat's text tabs opened above are editor panels too.
		// A real click, so the focus leaves the chat's frame for the editor.
		const lines = JSON.parse(await ui.evaluate(`JSON.stringify([...document.querySelectorAll('.editor-panel')].find((p) => p.offsetParent).querySelector('.view-lines').getBoundingClientRect())`));
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x: lines.left + 40, y: lines.top + 8, button: 'left', clickCount: 1 });
		}
		await sleep(150);
		await ui.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2, commands: ['selectAll'] });
		await ui.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: process.platform === 'darwin' ? 4 : 2 });
		const selectionOffer = await until(suggested, (t) => /README\.md · lines? /.test(t));
		check('a selection in the editor is offered in its place', /README\.md · lines? 1/.test(selectionOffer), selectionOffer);
		// The Git footer: a changed file opens as a comparison of the index and the working tree,
		// through the stand-in for VS Code's Git extension (`gitShim.ts`).
		// The changes are listed once the Git window opens (its third button, the changes).
		await chat.evaluate(`document.querySelector('.git-status')?.children[2]?.click()`);
		await until(() => chat.evaluate(`[...document.querySelectorAll('.git-file-open')].some(b => b.textContent.includes('README.md'))`), (v) => v, 20_000);
		await chat.evaluate(`[...document.querySelectorAll('.git-file-open')].find(b => b.textContent.includes('README.md')).click()`);
		const gitDiff = await until(() => ui.evaluate(editorText), (t) => t.includes('Changed here.') && t.includes('Left: before'));
		check('a changed file in the Git footer opens as a diff with the index', gitDiff.includes('Changed here.') && gitDiff.includes('# Chat project'), gitDiff.slice(0, 160));
		check('titled as VS Code titles it', (await ui.evaluate(panelTitles)).includes('Index ↔ Working Tree'), await ui.evaluate(panelTitles));
		// Publish: the branch goes to the remote with the system's git.
		await chat.evaluate(`window.aiBrowserChatHost.postMessage({ type: 'gitRemoteAction', folder: ${JSON.stringify(project)}, action: 'publish', remote: 'origin' })`);
		const published = await until(() => { try { return execFileSync('git', ['--git-dir', remote, 'show-ref'], { stdio: 'pipe' }).toString(); } catch { return ''; } }, (refs) => refs.includes('refs/heads/feature'));
		check('Publish pushes the branch to its remote', published.includes('refs/heads/feature'), published.trim());
		check('and sets its upstream', git('rev-parse', '--abbrev-ref', 'feature@{upstream}').trim() === 'origin/feature');
		await openInApp('pic.png');
		const pictureOffer = await until(suggested, (t) => t.includes('pic.png'));
		check('a picture in its viewer is offered too', pictureOffer.includes('pic.png'), pictureOffer);
		check('the chat logged no errors', !chat.logs.some((line) => /^(exception|console\.error)/.test(line)), chat.logs.join(' | '));
		chat.close();

		// The browser tools, as an agent of the chat gets them.
		const mcp = await mcpClient(app);
		check('the MCP server runs beside the chat', mcp.state?.kind === 'running', mcp.state?.url);
		if (mcp.call) {
			const tools = await mcp.rpc('tools/list');
			check('it offers the browser tools', (tools?.result?.tools ?? []).some((t) => t.name === 'browser_navigate'), String(tools?.result?.tools?.length));
			const context = await mcp.call('editor_context');
			check('editor_context answers with the files open', !context.error && /README\.md/.test(context.text), context.text.slice(0, 200));
			const navigated = await mcp.call('browser_navigate', { url: `${origin}/` });
			check('browser_navigate opens a tab of this window', !navigated.error && navigated.json?.openedNewTab === true, navigated.text.slice(0, 160));
			const titled = await until(() => ui.evaluate(`[...document.querySelectorAll('.side-today > .side-row[data-zone] .side-title')].map(t => t.textContent).join('|')`), (t) => t.includes('Chat Check'));
			check('and the sidebar lists it', titled.includes('Chat Check'), titled);
			const text = await until(() => mcp.call('browser_text'), (r) => /Hello from the page/.test(r.text) && /localhost:\d+\/inner/.test(r.text));
			check('browser_text reads the page', /Hello from the page/.test(text.text));
			check('and names its frame from another site', /localhost:\d+\/inner/.test(text.text));
			const frames = await until(() => mcp.call('browser_frames'), (r) => r.json?.frames?.some((f) => f.url.endsWith('/inner') && f.readable));
			const frame = frames.json?.frames?.find((f) => f.url.endsWith('/inner'));
			check('browser_frames: the frame runs in its own process and can be read', frame?.outOfProcess === true && frame?.readable === true, JSON.stringify(frame));
			const inner = frame ? await mcp.call('browser_text', { frameId: frame.id }) : undefined;
			check('browser_text reads inside that frame', /Inside the frame/.test(inner?.text ?? ''), inner?.text.slice(-120));
			const clicked = await mcp.call('browser_click', { selector: '#press' });
			const after = await until(() => mcp.call('browser_text'), (r) => /Pressed/.test(r.text));
			check('browser_click presses a button with a real click', !clicked.error && /Pressed/.test(after.text), clicked.text.slice(0, 160));
			const shot = await mcp.call('browser_screenshot');
			check('browser_screenshot answers an image', shot.images === 1, shot.text.slice(0, 120));
			const state = await mcp.call('browser_state');
			const frameAgain = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/'), 'the chat frame'));
			const pageOffer = await until(() => frameAgain.evaluate(`[...document.querySelectorAll('.chip.suggested .chip-label')].map(l => l.textContent).join('|')`), (t) => t.includes('Chat Check'));
			check('the page in front is offered to the message', pageOffer.includes('Chat Check'), pageOffer);
			frameAgain.close();
			check('browser_state: the tab in front is the one the tools act on', state.json?.tab?.title === 'Chat Check' && state.json?.openTabs === 1, state.text.slice(0, 200));
		}

		// Several projects open: the title bar switches them, and the chat follows without
		// starting over — the conversations of each stay, the one in front is of that project.
		const frameUrl = async () => (await app.targets()).find((t) => t.url.startsWith('hoverdeck-chat://view/'))?.url;
		const pageBefore = await frameUrl();
		const chips = () => ui.evaluate(`[...document.querySelectorAll('.titlebar .project-tab')].map(c => (c.classList.contains('active') ? '*' : '') + c.querySelector('.project-tab-name').textContent).join('|')`);
		check('the title bar names the open project', (await chips()) === '*chat-project', await chips());
		const chatFrame = await connect(await app.waitFor((t) => t.url.startsWith('hoverdeck-chat://view/'), 'the chat frame'));
		const frontTab = () => chatFrame.evaluate(`document.querySelector('.tab.active:not(.terminal-tab)')?.style.getPropertyValue('--tab-identity') ?? ''`);
		const chatTabCount = () => chatFrame.evaluate(`document.querySelectorAll('.tab:not(.terminal-tab)').length`);
		const firstTab = await frontTab();
		const conversationsBefore = await chatTabCount();
		const shownTabs = () => chatFrame.evaluate(`[...document.querySelectorAll('.tab:not(.terminal-tab)')].filter(t => !t.classList.contains('project-hidden')).length`);
		await ui.evaluate(`window.hoverdeck.workspace.open(${JSON.stringify(other)})`);
		const both = await until(chips, (t) => t === 'chat-project|*other-project');
		check('opening a second folder adds it beside the first, in front', both === 'chat-project|*other-project', both);
		const followed = await until(() => app.mainEval(`globalThis.__hoverdeckChat?.folder() ?? ''`), (folder) => folder === other);
		check('the chat follows the project in front', followed === other, followed);
		const newTabs = await until(chatTabCount, (n) => n === conversationsBefore + 1);
		check('with a conversation of its own, started for it', newTabs === conversationsBefore + 1, `${conversationsBefore} → ${newTabs}`);
		const shown = await until(shownTabs, (n) => n === 1);
		check('and only that project\'s conversations are shown', shown === 1, String(shown));
		check('the chat draws no project bar of its own', (await chatFrame.evaluate(`[...document.querySelectorAll('.project-bar')].every(b => b.hidden || !b.offsetParent)`)) === true);
		check('nor does it start over', (await frameUrl()) === pageBefore, `${pageBefore} → ${await frameUrl()}`);
		// The first project's workbench stays, behind: its page is not reloaded on the way back.
		const benches = await ui.evaluate(`[...document.querySelectorAll('.workbench-project')].map(w => (w.classList.contains('workbench-hidden') ? 'hidden:' : 'shown:') + w.querySelectorAll('.dv-tab').length).join('|')`);
		check('the first project\'s workbench is kept behind, not torn down', /^hidden:\d+\|shown:\d+$/.test(benches), benches);
		await ui.evaluate(`document.querySelectorAll('.titlebar .project-tab')[0].click()`);
		const back = await until(() => app.mainEval(`globalThis.__hoverdeckChat?.folder() ?? ''`), (folder) => folder === project);
		check('the first chip brings the first project back', back === project, back);
		const again = await until(frontTab, (id) => id === firstTab);
		check('with the conversation that was in front there', again === firstTab, `${firstTab} / ${again}`);
		if (mcp.call) {
			const kept = await mcp.call('browser_text');
			check('its page comes back as it was left, not loaded again', /Pressed/.test(kept.text), kept.text.slice(0, 120));
		}
		const footer = await until(() => chatFrame.evaluate(`document.body.innerText`), (text) => text.includes('chat-project'));
		check('the chat names the folder it works in', footer.includes('chat-project'));
		await ui.evaluate(`document.querySelectorAll('.titlebar .project-tab')[1].querySelector('.project-tab-close').click()`);
		const one = await until(chips, (t) => t === '*chat-project');
		check('a project closed from its chip leaves the title bar', one === '*chat-project', one);
		check('its conversations stay in the chat', (await chatTabCount()) === conversationsBefore + 1, String(await chatTabCount()));
		chatFrame.close();
		const mcpAgain = await until(() => app.mainEval(`globalThis.__hoverdeckChat.mcp().kind`), (kind) => kind === 'running');
		check('its MCP server runs throughout', mcpAgain === 'running');

		// The chat's toggle sits in the window's top right corner.
		const corner = JSON.parse(await ui.evaluate(`JSON.stringify((() => { const r = document.querySelector('.titlebar .titlebar-toggle-chat').getBoundingClientRect(); return { right: innerWidth - r.right, top: r.top, pressed: document.querySelector('.titlebar-toggle-chat').getAttribute('aria-pressed') }; })())`));
		check('the chat toggle is in the top right corner, pressed', corner.right <= 16 && corner.top <= 8 && corner.pressed === 'true', JSON.stringify(corner));
		await ui.evaluate(`document.querySelector('.titlebar .titlebar-toggle-chat').click()`);
		const hidden = await until(() => ui.evaluate(`getComputedStyle(document.getElementById('chat')).display`), (d) => d === 'none');
		check('it hides the chat', hidden === 'none');
		check('and the chat\'s own title buttons go with it', (await ui.evaluate(`document.querySelector('.titlebar [data-command="newChat"]').offsetParent === null && !!document.querySelector('.titlebar .titlebar-toggle-chat').offsetParent`)) === true);
		await app.mainEval(`process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].webContents.send('app:command', 'toggleChat')`);
		check('⌥⌘B shows it again', (await until(() => ui.evaluate(`getComputedStyle(document.getElementById('chat')).display`), (d) => d !== 'none')) !== 'none');

		// The chat on the content's left: the toggle's context menu, the sash the other way round.
		const rects = async () => JSON.parse(await ui.evaluate(`JSON.stringify((() => { const c = document.getElementById('chat').getBoundingClientRect(); const w = document.getElementById('workbench').getBoundingClientRect(); const s = document.getElementById('chat-sash').getBoundingClientRect(); return { chatLeft: c.left, chatRight: c.right, chatWidth: c.width, benchLeft: w.left, benchRight: w.right, sash: s.left + s.width / 2, icon: document.querySelector('.titlebar-toggle-chat .codicon').className }; })())`));
		const right = await rects();
		check('the chat starts on the content\'s right', right.chatLeft >= right.benchRight - 1, JSON.stringify(right));
		const [tx, ty] = await ui.evaluate(`(() => { const r = document.querySelector('.titlebar-toggle-chat').getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
		for (const type of ['mousePressed', 'mouseReleased']) {
			await ui.send('Input.dispatchMouseEvent', { type, x: tx, y: ty, button: 'right', clickCount: 1 });
		}
		const positions = await until(() => ui.evaluate(`[...document.querySelectorAll('.menu-item')].map(i => i.textContent.trim()).join('|')`), (t) => t.includes('Chat on the Left'));
		check('the toggle\'s context menu offers the chat on either side', positions.includes('Chat on the Left') && positions.includes('Chat on the Right'), positions);
		await ui.evaluate(`[...document.querySelectorAll('.menu-item')].find(i => i.textContent.includes('Chat on the Left')).click()`);
		const left = await until(rects, (r) => r.chatRight <= r.benchLeft + 1);
		check('Chat on the Left puts it between the sidebar and the content', left.chatRight <= left.benchLeft + 1 && left.benchRight >= right.chatRight - 1, JSON.stringify(left));
		const pageViews = () => app.mainEval(`JSON.stringify(process.mainModule.require('electron').BrowserWindow.getAllWindows()[0].contentView.children.filter(v => v.getVisible() && v.webContents && /^https?:/.test(v.webContents.getURL())).map(v => v.getBounds().x))`).then(JSON.parse);
		const moved = await until(pageViews, (xs) => xs.length > 0 && xs.every((x) => x >= left.chatRight - 1));
		check('the pages move over with the content, none left under the chat', moved.length > 0 && moved.every((x) => x >= left.chatRight - 1), JSON.stringify(moved));
		check('with the same width, and the toggle\'s icon on the left', Math.abs(left.chatWidth - right.chatWidth) <= 1 && /layout-sidebar-left/.test(left.icon), JSON.stringify(left));
		// The sash on its right edge widens it to the right.
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left.sash, y: 300 });
		await ui.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: left.sash, y: 300, button: 'left', clickCount: 1 });
		for (let step = 1; step <= 6; step++) {
			await ui.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: left.sash + step * 10, y: 300, button: 'left', buttons: 1 });
		}
		await ui.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: left.sash + 60, y: 300, button: 'left', clickCount: 1 });
		const wider = await until(rects, (r) => r.chatWidth > left.chatWidth + 40);
		check('its sash, on its right edge, widens it to the right', Math.abs(wider.chatWidth - left.chatWidth - 60) <= 4 && Math.abs(wider.chatLeft - left.chatLeft) <= 1, JSON.stringify([left.chatWidth, wider.chatWidth]));
		await ui.evaluate(`document.querySelector('.titlebar .titlebar-toggle-chat').click()`);
		await until(() => ui.evaluate(`getComputedStyle(document.getElementById('chat')).display`), (d) => d === 'none');
	});

	await session(async ({ ui }) => {
		await sleep(1500);
		check('hidden, it stays hidden after a restart', (await ui.evaluate(`getComputedStyle(document.getElementById('chat')).display`)) === 'none');
		check('and stays on the left', await ui.evaluate(`document.body.classList.contains('chat-left')`));
	});
} catch (error) {
	if (!failed) {
		console.error(error);
	}
	process.exitCode = 1;
}
