import type { ChatViewState, ViewToHost } from '../src/chat/chatProtocol';
import type { McpListing } from '../src/chat/mcpServers';
import type { McpCallLog } from '../src/chat/mcpCallLog';

/** The MCP composer tab against the real bundle: asks the host, lists by group, attaches, shows the chip, detaches. */
export async function checkMcpTab(frame: HTMLIFrameElement, initial: ChatViewState, received: ViewToHost[]): Promise<void> {
	const doc = frame.contentDocument!;
	const win = frame.contentWindow!;
	const wait = (ms = 100) => new Promise(resolve => setTimeout(resolve, ms));
	const check = (value: unknown, message: string) => { if (!value) { throw new Error(`MCP tab: ${message}`); } };
	const base: ChatViewState = {
		...initial, running: false, entries: [], visualizations: {}, attachments: [],
		agents: [{ id: 'claude', name: 'Claude Code', available: true, models: [{ id: 'test', label: 'Test', efforts: [], isDefault: true }] }],
		selection: { agent: 'claude', model: 'test' },
	};
	const show = async (state: ChatViewState) => { win.postMessage({ type: 'state', state }, location.origin); await wait(); };
	await show(base);
	const tab = [...doc.querySelectorAll<HTMLButtonElement>('.composer-tab')].find(b => b.textContent?.startsWith('MCP'));
	check(tab && !tab.hidden, 'the tab is missing');
	const asked = received.length;
	tab!.click();
	await wait();
	const ask = received.slice(asked).find(m => m.type === 'listMcp');
	check(ask && ask.type === 'listMcp' && ask.tabId === base.activeTab, 'opening it did not ask the host');
	const panel = doc.querySelector<HTMLElement>('.composer-mcp')!;
	check(!panel.hidden && panel.textContent?.includes('Asking the agent'), 'no waiting line while the host answers');
	const listing: McpListing = {
		tabId: base.activeTab, agent: 'claude', at: Date.now(), servers: [
			{ id: 'claude.ai Slack', name: 'claude.ai Slack', title: 'Slack', source: 'claudeai', status: 'connected', tools: [{ name: 'slack_search_public', readOnly: true }], toolCount: 19 },
			{ id: 'claude.ai Linear', name: 'claude.ai Linear', title: 'Linear', source: 'claudeai', status: 'needsAuth', tools: [], toolCount: 0 },
			{ id: 'github', name: 'github', title: 'github', source: 'user', status: 'connected', tools: [{ name: 'list_prs' }], toolCount: 3, host: 'api.githubcopilot.com', definedIn: '~/.claude.json (your settings)' },
			{ id: 'hoverdeck', name: 'hoverdeck', title: 'HoverDeck', source: 'dynamic', status: 'connected', tools: [], toolCount: 60, builtIn: true },
			{ id: 'ai-browser', name: 'ai-browser', title: 'ai-browser', source: 'project', status: 'failed', tools: [], toolCount: 0, legacy: true, definedIn: '.mcp.json', definedInProject: true },
		],
	};
	win.postMessage({ type: 'mcpServers', listing }, location.origin);
	await wait();
	const heads = [...panel.querySelectorAll('.cl-head-title')].map(h => h.textContent);
	check(heads[0] === 'Built in' && heads.includes('Connectors · claude.ai') && heads.includes('Your settings') && heads.at(-1) === 'Left by AI Browser', `groups: ${heads.join(' | ')}`);
	const top = panel.querySelector('.mcp-top');
	check(Boolean(top?.querySelector('.inline-search-input')) && Boolean(top?.querySelector('.inline-search .mcp-refresh')) && !top?.querySelector('.cl-head'), 'the pinned top is not the filter with refresh at its end');
	check((top?.querySelector('.inline-search-input') as HTMLInputElement | null)?.placeholder === 'Filter Claude Code’s MCP servers', 'the filter does not name the agent');
	const pill = (title: string) => [...panel.querySelectorAll<HTMLButtonElement>('.mcp-pill')].find(p => p.querySelector('.mcp-pill-title')?.textContent === title)!;
	check(!panel.querySelector('.mcp-row') && pill('Slack') && !pill('Slack').classList.contains('inert'), 'Slack is not a clickable badge');
	check(pill('Linear').classList.contains('inert') === false && pill('Linear').dataset.tip?.includes('claude.ai'), 'a sign-in badge does not lead to its sign-in');
	check(pill('HoverDeck').classList.contains('inert') && pill('ai-browser').classList.contains('inert'), 'the built-in or a leftover badge is clickable');
	// The server's own menu: right-click lists what that server allows; Delete asks first.
	const W = win as Window & typeof globalThis;
	const menuItems = () => [...doc.querySelectorAll<HTMLButtonElement>('.menu.open .menu-item')];
	const menuRows = () => menuItems().map(b => b.querySelector('.menu-label')?.textContent ?? '');
	const row = (label: string) => menuItems().find(b => b.querySelector('.menu-label')?.textContent === label)!;
	const rightClick = (target: HTMLElement) => { const r = target.getBoundingClientRect(); target.dispatchEvent(new W.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: r.left + 4, clientY: r.bottom })); };
	const escape = () => doc.dispatchEvent(new W.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	rightClick(pill('github'));
	await wait();
	for (const label of ['Attach to This Chat', 'Go to Definition', 'Show Tools (3)', 'Copy Name', 'Reconnect', 'Sign In Again…', 'Sign Out…', 'Turn Off for This Project…', 'Delete…']) {
		check(menuRows().includes(label), `the menu lacks "${label}": ${menuRows().join(' | ')}`);
	}
	const beforeReveal = received.length;
	row('Go to Definition').click();
	await wait();
	const reveal = received.slice(beforeReveal).find(m => m.type === 'mcpAction');
	check(reveal && reveal.type === 'mcpAction' && reveal.action === 'reveal' && reveal.id === 'github', 'Go to Definition did not post reveal');
	rightClick(pill('github'));
	await wait();
	const beforeDelete = received.length;
	row('Delete…').click();
	await wait();
	check(!received.slice(beforeDelete).some(m => m.type === 'mcpAction'), 'Delete ran without asking');
	const popover = doc.querySelector<HTMLElement>('.params-popup.open');
	check(popover?.textContent?.includes('Delete github?') && popover.querySelector('button.primary')?.textContent === 'Cancel', 'Delete did not ask, with Cancel as the default');
	[...popover!.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Delete')!.click();
	await wait();
	const removed = received.slice(beforeDelete).find(m => m.type === 'mcpAction');
	check(removed && removed.type === 'mcpAction' && removed.action === 'remove', 'confirming Delete did not post remove');
	// The built-in server: no Delete, only its settings; a claude.ai connector: managed on claude.ai, never deleted.
	rightClick(pill('HoverDeck'));
	await wait();
	check(menuRows().includes('MCP Settings…') && !menuRows().includes('Delete…'), `the built-in server's menu: ${menuRows().join(' | ')}`);
	escape();
	rightClick(pill('Slack'));
	await wait();
	check(menuRows().includes('Manage on claude.ai') && !menuRows().includes('Delete…') && !menuRows().includes('Go to Definition'), `a connector's menu: ${menuRows().join(' | ')}`);
	escape();
	// A leftover written from another editor carries that editor's token, so the cleanup misses it: Delete is offered too.
	rightClick(pill('ai-browser'));
	await wait();
	check(['Go to Definition', 'Delete…', 'Remove AI Browser Entries…'].every(l => menuRows().includes(l)) && !menuRows().includes('Attach to This Chat'), `a leftover's menu: ${menuRows().join(' | ')}`);
	escape();
	await wait();
	const signed = received.length;
	pill('HoverDeck').click();
	pill('ai-browser').click();
	await wait();
	check(!received.slice(signed).some(m => m.type === 'pinMcp'), 'an inert badge posted pinMcp');
	pill('Linear').click();
	await wait();
	check(received.slice(signed).some(m => m.type === 'openLink') && !received.slice(signed).some(m => m.type === 'pinMcp'), 'a sign-in badge attached instead of opening the sign-in');
	const slack = pill('Slack');
	const before = received.length;
	slack.click();
	await wait();
	const pin = received.slice(before).find(m => m.type === 'pinMcp');
	check(pin && pin.type === 'pinMcp' && pin.id === 'claude.ai Slack' && pin.pinned, 'Attach did not post pinMcp');
	await show({ ...base, mcpPins: [{ id: 'claude.ai Slack', agent: 'claude', name: 'claude.ai Slack', title: 'Slack', source: 'claudeai', tools: ['slack_search_public'], toolCount: 19 }] });
	check(pill('Slack').classList.contains('attached') && pill('Slack').getAttribute('aria-pressed') === 'true', 'the badge does not show it attached');
	const toggled = received.length;
	pill('Slack').click();
	await wait();
	const off1 = received.slice(toggled).find(m => m.type === 'pinMcp');
	check(off1 && off1.type === 'pinMcp' && !off1.pinned, 'a click on an attached badge did not detach');
	const chip = doc.querySelector<HTMLElement>('.input-wrap > .attachments .chip-mcp');
	check(chip?.textContent?.includes('Slack'), 'no chip under the message box');
	check(doc.querySelector('.composer-tab-count.mcp')?.textContent === '1', 'the tab does not count the attached server');
	const off = received.length;
	chip!.querySelector<HTMLButtonElement>('.chip-remove')!.click();
	await wait();
	const unpin = received.slice(off).find(m => m.type === 'pinMcp');
	check(unpin && unpin.type === 'pinMcp' && !unpin.pinned, '× did not detach');
	await show(base);
	check(!doc.querySelector('.chip-mcp'), 'the chip stayed after detaching');
	// The log: the toggle beside the filter asks the host, a row opens to its arguments and result.
	const toggle = panel.querySelector<HTMLButtonElement>('.mcp-top .mcp-view-seg[data-view="log"]');
	const serversHeight = panel.getBoundingClientRect().height;
	check(toggle?.textContent?.startsWith('Log') && toggle.getAttribute('aria-pressed') === 'false', 'no Log half in the switch beside the filter');
	const beforeLog = received.length;
	toggle!.click();
	await wait();
	const askLog = received.slice(beforeLog).find(m => m.type === 'listMcpLog');
	check(askLog && askLog.type === 'listMcpLog' && askLog.tabId === base.activeTab && !askLog.all, 'opening the log did not ask the host');
	// An answer for a chat the tab held before is not this chat's log.
	win.postMessage({ type: 'mcpLog', log: { tabId: base.activeTab, chatId: 'another-chat', scope: 'chat', total: 1, at: Date.now(), signature: 'x-1', calls: [
		{ id: 'old', tabId: base.activeTab, chatId: 'another-chat', tool: 'stale_tool', status: 'done', startedAt: Date.now() - 9000 }] } }, location.origin);
	await wait();
	check(!panel.textContent?.includes('stale_tool'), 'a log for the chat the tab held before was shown');
	check(Math.abs(panel.getBoundingClientRect().height - serversHeight) < 1, `the panel changed height from Servers to Log: ${serversHeight} → ${panel.getBoundingClientRect().height}`);
	const log: McpCallLog = { tabId: base.activeTab, chatId: base.chatId, scope: 'chat', total: 2, at: Date.now(), signature: 'abc-2', calls: [
		{ id: 'm2', tabId: base.activeTab, chatId: base.chatId, server: 'github', tool: 'search', input: '{"q":"x"}', status: 'failed', output: 'boom', startedAt: Date.now() - 1000, endedAt: Date.now() - 500 },
		{ id: 'm1', tabId: base.activeTab, chatId: base.chatId, server: 'hoverdeck', tool: 'browser_click', input: '{\n  "selector": "#go"\n}', output: 'clicked', status: 'done', startedAt: Date.now() - 5000, endedAt: Date.now() - 4900 },
	] };
	win.postMessage({ type: 'mcpLog', log }, location.origin);
	await wait();
	check(panel.querySelector('.mcp-view-seg[data-view="log"] .mcp-view-count')?.textContent === '2', 'the Log half does not count the calls');
	check(Math.abs(panel.getBoundingClientRect().height - serversHeight) < 1, 'the panel changed height once the calls came');
	// A refresh sends back what it holds, and "unchanged" keeps the rows.
	const refreshAt = received.length;
	panel.querySelector<HTMLButtonElement>('.mcp-refresh')!.click();
	await wait();
	const again = received.slice(refreshAt).find(m => m.type === 'listMcpLog');
	check(again && again.type === 'listMcpLog' && again.known === 'abc-2', 'a refresh did not send the signature it holds');
	win.postMessage({ type: 'mcpLog', log: { ...log, calls: [], unchanged: true } }, location.origin);
	await wait();
	const calls = [...panel.querySelectorAll<HTMLButtonElement>('.mcp-call')];
	check(calls.length === 2 && calls[0].textContent?.includes('search') && calls[1].textContent?.includes('selector: #go'), `the log rows: ${calls.map(c => c.textContent).join(' | ')}`);
	calls[1].focus();
	calls[1].click();
	await wait();
	const body = [...panel.querySelectorAll('.mcp-call-body')].map(b => b.textContent);
	check(body.includes('{\n  "selector": "#go"\n}') && body.includes('clicked'), `an opened call does not show its arguments and result: ${body.join(' | ')}`);
	check(calls[1].isConnected && doc.activeElement === calls[1] && calls[1].getAttribute('aria-expanded') === 'true', 'opening a call rebuilt the list or took the focus off its row');
	// A state post that changes nothing the log shows keeps the opened call and its focus.
	await show({ ...base });
	check(calls[1].isConnected && doc.activeElement === calls[1], 'a state post rebuilt the log');
	calls[1].click();
	await wait();
	check(!calls[1].closest('.mcp-call-item')?.querySelector('.mcp-call-detail') && doc.activeElement === calls[1], 'closing a call did not close it in place');
	const scope = received.length;
	[...panel.querySelectorAll<HTMLButtonElement>('.mcp-scope .mcp-view-seg')].find(b => b.textContent === 'All chats')!.click();
	await wait();
	check(received.slice(scope).some(m => m.type === 'listMcpLog' && m.all === true), 'All open chats did not ask for every chat');
	panel.querySelector<HTMLButtonElement>('.mcp-top .mcp-view-seg[data-view="servers"]')!.click();
	await wait();
	check(Boolean(pill('Slack')), 'Servers did not bring the badges back');
	check(panel.querySelector('.mcp-view-seg[data-view="servers"]')?.getAttribute('aria-pressed') === 'true', 'the Servers tab is not shown as the one in view');
	[...doc.querySelectorAll<HTMLButtonElement>('.composer-tab')].find(b => b.textContent?.startsWith('Chat'))?.click();
	await wait();
}
