import * as assert from 'node:assert';
import { test } from 'node:test';
import type { ChatEntry } from '../src/chat/chatProtocol';
import { isNextPlan, pinnedPlanIndex, planProgress } from './planState.ts';

const plan = (id: string, updatedAt: number, statuses: ('pending' | 'inProgress' | 'done' | 'cancelled')[]): ChatEntry =>
	({ kind: 'plan', id, title: id, updatedAt, steps: statuses.map((status, i) => ({ id: String(i), text: `step ${i}`, status })) }) as ChatEntry;
const user = (at: number): ChatEntry => ({ kind: 'user', text: 'hi', attachments: [], at }) as ChatEntry;

test('progress counts done steps, leaves cancelled ones out, and names the step under way', () => {
	const p = planProgress([{ id: '0', text: 'a', status: 'done' }, { id: '1', text: 'b', status: 'cancelled' }, { id: '2', text: 'c', status: 'pending' }, { id: '3', text: 'd', status: 'inProgress' }]);
	assert.deepStrictEqual([p.done, p.total, p.current?.text, p.open], [1, 3, 'd', true]);
	assert.strictEqual(planProgress([{ id: '0', text: 'a', status: 'done' }]).open, false);
	assert.strictEqual(planProgress([{ id: '0', text: 'a', status: 'pending' }]).current?.text, 'a');
});

test('the newest open plan is pinned', () => {
	assert.strictEqual(pinnedPlanIndex([user(1), plan('a', 2, ['inProgress']), plan('b', 5, ['pending']), plan('c', 9, ['done'])], true), 2);
});

test('a finished plan is not pinned', () => {
	assert.strictEqual(pinnedPlanIndex([user(1), plan('a', 2, ['done', 'cancelled'])], true), undefined);
});

test('an open plan from before the latest message is pinned only while the agent works', () => {
	const entries = [user(1), plan('a', 2, ['inProgress']), user(10)];
	assert.strictEqual(pinnedPlanIndex(entries, false), undefined);
	assert.strictEqual(pinnedPlanIndex(entries, true), 1);
	assert.strictEqual(pinnedPlanIndex([user(1), plan('a', 12, ['pending']), user(10)], false), 1);
});

test('a plan hidden with × stays hidden while updated, and a new list in the same id comes back', () => {
	const hidden = ['Read the config', 'Patch the reader', 'Run the tests'];
	assert.strictEqual(isNextPlan(hidden, hidden), false);
	assert.strictEqual(isNextPlan(hidden, [...hidden, 'Update the docs']), false);
	assert.strictEqual(isNextPlan(hidden, ['Find the bug', 'Fix it']), true);
	assert.strictEqual(isNextPlan(hidden, []), false);
});
