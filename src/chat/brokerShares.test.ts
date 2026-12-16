import { strict as assert } from 'node:assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transpileModule } from 'typescript';

const source = readFileSync('src/chat/chatView.ts', 'utf8');
function method(name: string, context: Record<string, unknown> = {}) {
	const text = new RegExp(`\\tprivate (?:async )?${name}\\([\\s\\S]*?\\n\\t\\}`).exec(source)![0].replace(/private (async )?/, '$1function ');
	return runInNewContext(transpileModule(`${text}\n${name};`, {}).outputText, context);
}

function fakeStore(granted: string[]) {
	const revoked: string[] = [];
	return { revoked, hasGrants: (id: string) => granted.includes(id) && !revoked.includes(id), revokeChat: (id: string) => { revoked.push(id); } };
}

test('picking another agent takes the shares of tabs no longer on OpenRouter back, and only theirs', () => {
	const store = fakeStore(['fresh', 'router', 'other']);
	const tabs = [{ chat: { id: 'fresh' }, agent: 'claude' }, { chat: { id: 'router' }, agent: 'openrouter' }, { chat: { id: 'other' }, agent: 'codex' }];
	const host = { _tabs: tabs, _tabAgent: (tab: { agent: string }) => tab.agent };
	method('_revokeBrokersOffOpenRouter', { brokerStore: () => store }).call(host);
	assert.deepEqual(store.revoked, ['fresh', 'other']);
});

test('only an OpenRouter tab is told to call broker_list', () => {
	const store = fakeStore(['c']);
	const context = method('_pinnedMcpContext', { brokerStore: () => store, mcpPinContext: () => '', plainInPrompt: (text: string) => text });
	const tab = { chat: { id: 'c' }, mcpPins: [] };
	assert.match(context.call({ _tabAgent: () => 'openrouter' }, tab), /broker_list/);
	assert.equal(context.call({ _tabAgent: () => 'claude' }, tab), undefined);
});

test('a broker change made inside a Chrome or website command reaches the view, never that command', async () => {
	const scope = new AsyncLocalStorage<{ chatId: string }>();
	let listener: ((chatId?: string) => void) | undefined;
	const store = {
		onChange: (fn: (chatId?: string) => void) => { listener = fn; return { dispose() {} }; },
		snapshot: async (chatId: string) => ({ chatId, connections: [], granted: [], activity: [] }),
	};
	const posted: { message: { type: string }; inCommand: boolean }[] = [];
	const host = {
		_chromeCommand: scope, _view: {}, _blocked: () => undefined, _disposed: false, _active: { chat: { id: 'c' } },
		_subscriptions: [] as unknown[], _brokersWatching: false, _context: { secrets: {}, globalState: {} },
		_postMessage(message: { type: string }) { posted.push({ message, inCommand: !!scope.getStore() }); },
	};
	const brokers = method('_brokers', { brokerStore: () => store, setupBroker: () => 'no', vscode: {} });
	await brokers.call(host, { type: 'brokers', action: 'load', chatId: 'c' });
	posted.length = 0;
	// A broker call in a turn started from Chrome: the store announces the change inside that scope.
	await scope.run({ chatId: 'c' }, async () => { listener!('c'); await new Promise(resolve => setTimeout(resolve, 10)); });
	assert.equal(posted.length, 1);
	assert.equal(posted[0].message.type, 'brokers');
	assert.equal(posted[0].inCommand, false, 'the snapshot was posted inside the remote command, which would answer it');
});
