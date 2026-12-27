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

test('every agent of a tab with shares is told to call broker_list, by its suffix', () => {
	const store = fakeStore(['c']);
	const context = method('_pinnedMcpContext', { brokerStore: () => store, mcpPinContext: () => '', plainInPrompt: (text: string) => text, mcpServerName: () => 'hoverdeck' });
	const tab = { chat: { id: 'c' }, mcpPins: [] };
	for (const agent of ['openrouter', 'claude', 'codex', 'gemini']) {
		assert.match(context.call({ _tabAgent: () => agent }, tab), /name ends in broker_list on the hoverdeck MCP server/);
	}
	assert.equal(context.call({ _tabAgent: () => 'claude' }, { chat: { id: 'unshared' }, mcpPins: [] }), undefined);
});

test('sharing is refused while the MCP server is off, whatever the agent', async () => {
	const posted: { feedback?: string }[] = [];
	const granted: string[] = [];
	const store = {
		onChange: () => ({ dispose() {} }),
		snapshot: async (chatId: string) => ({ chatId, connections: [], granted: [], activity: [] }),
		grant: async (_chat: string, id: string) => { granted.push(id); },
	};
	const host = (server: unknown) => ({
		_chromeCommand: new AsyncLocalStorage(), _view: {}, _blocked: () => undefined, _disposed: false, _active: { chat: { id: 'c' } },
		_subscriptions: [] as unknown[], _brokersWatching: true, _context: { secrets: {}, globalState: {} },
		_browserServer: () => server, _postMessage(message: { feedback?: string }) { posted.push(message); },
	});
	const brokers = method('_brokers', { brokerStore: () => store, setupBroker: () => 'no', vscode: {}, mcpServerName: () => 'hoverdeck' });
	await brokers.call(host(undefined), { type: 'brokers', action: 'grant', chatId: 'c', id: 'db' });
	assert.deepEqual(granted, []);
	assert.match(posted.at(-1)?.feedback ?? '', /MCP server, which is off/);
	await brokers.call(host({ url: 'http://127.0.0.1:1/mcp', token: 't' }), { type: 'brokers', action: 'grant', chatId: 'c', id: 'db' });
	assert.deepEqual(granted, ['db']);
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
	const brokers = method('_brokers', { brokerStore: () => store, setupBroker: () => 'no', vscode: {}, mcpServerName: () => 'hoverdeck' });
	await brokers.call(host, { type: 'brokers', action: 'load', chatId: 'c' });
	posted.length = 0;
	// A broker call in a turn started from Chrome: the store announces the change inside that scope.
	await scope.run({ chatId: 'c' }, async () => { listener!('c'); await new Promise(resolve => setTimeout(resolve, 10)); });
	assert.equal(posted.length, 1);
	assert.equal(posted[0].message.type, 'brokers');
	assert.equal(posted[0].inCommand, false, 'the snapshot was posted inside the remote command, which would answer it');
});
