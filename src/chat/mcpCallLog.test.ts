/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import { suite, test } from 'node:test';
import type { ChatEntry } from './chatProtocol';
import { mcpCalls, mcpLogSignature, mcpLogTextLimit, newestCalls, splitMcpName } from './mcpCallLog.ts';

const where = { tabId: 't1', chatId: 'c1', chatTitle: 'Chat' };
const mcp = (id: string, name: string, startedAt: number, more: Partial<Extract<ChatEntry, { kind: 'tool' }>> = {}): ChatEntry =>
	({ kind: 'tool', id, tool: 'mcp', name, status: 'done', startedAt, ...more });

suite('mcpCallLog', () => {
	test('splits server and tool as the readers write them', () => {
		assert.deepStrictEqual(splitMcpName('hoverdeck · browser_click'), { server: 'hoverdeck', tool: 'browser_click' });
		assert.deepStrictEqual(splitMcpName('claude.ai Slack · slack_send_message'), { server: 'claude.ai Slack', tool: 'slack_send_message' });
		assert.deepStrictEqual(splitMcpName('browser_state'), { tool: 'browser_state' });
		assert.deepStrictEqual(splitMcpName(' · x'), { tool: ' · x' });
	});

	test('takes MCP rows only, with their arguments, result and times', () => {
		const entries: ChatEntry[] = [
			{ kind: 'user', text: 'hi', attachments: [] },
			{ kind: 'tool', id: 'b', tool: 'command', name: 'Bash', status: 'done', startedAt: 1 },
			mcp('m1', 'hoverdeck · browser_click', 2, { input: '{"selector":"#a"}', output: 'ok', endedAt: 5 }),
			mcp('m2', 'github · search', 3, { status: 'failed', blocks: [{ type: 'text', text: 'x' }] as never }),
		];
		const calls = mcpCalls(entries, where);
		assert.deepStrictEqual(calls.map(c => c.id), ['m1', 'm2']);
		assert.deepStrictEqual(calls[0], { id: 'm1', tabId: 't1', chatId: 'c1', chatTitle: 'Chat', server: 'hoverdeck', tool: 'browser_click', input: '{"selector":"#a"}', output: 'ok', status: 'done', startedAt: 2, endedAt: 5 });
		assert.strictEqual(calls[1].status, 'failed');
		assert.strictEqual(calls[1].blocks, 1);
	});

	test('cuts long text without splitting a surrogate pair', () => {
		const long = 'a'.repeat(mcpLogTextLimit - 1) + '😀' + 'b';
		const [call] = mcpCalls([mcp('m', 's · t', 1, { input: long })], where);
		assert.strictEqual(call.cut, true);
		assert.strictEqual(call.input?.length, mcpLogTextLimit - 1);
		assert.doesNotThrow(() => encodeURIComponent(call.input ?? ''));
	});

	test('merges conversations newest first and caps the count', () => {
		const a = mcpCalls([mcp('a1', 's · t', 10), mcp('a2', 's · t', 30)], where);
		const b = mcpCalls([mcp('b1', 's · t', 20), mcp('b2', 's · t', 30)], { tabId: 't2', chatId: 'c2' });
		const { calls, total } = newestCalls([a, b], 3);
		assert.strictEqual(total, 4);
		assert.deepStrictEqual(calls.map(c => c.id), ['b2', 'a2', 'b1']);
	});
	test('the signature moves with what the log shows, and only with it', () => {
		const calls = mcpCalls([mcp('a', 's · t', 1, { status: 'running' }), mcp('b', 's · u', 2)], where);
		const base = mcpLogSignature(calls, 2);
		assert.strictEqual(mcpLogSignature(mcpCalls([mcp('a', 's · t', 1, { status: 'running' }), mcp('b', 's · u', 2)], where), 2), base);
		assert.notStrictEqual(mcpLogSignature(mcpCalls([mcp('a', 's · t', 1, { status: 'done', endedAt: 5 }), mcp('b', 's · u', 2)], where), 2), base);
		assert.notStrictEqual(mcpLogSignature(mcpCalls([mcp('a', 's · t', 1, { status: 'running', output: 'x' }), mcp('b', 's · u', 2)], where), 2), base);
		assert.notStrictEqual(mcpLogSignature(calls, 3), base);
		assert.notStrictEqual(mcpLogSignature(mcpCalls([mcp('a', 's · t', 1, { status: 'running' }), mcp('b', 's · u', 2)], { ...where, chatId: 'c2' }), 2), base);
	});
});
