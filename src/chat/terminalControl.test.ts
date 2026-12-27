/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import { suite, test } from 'node:test';
import { ActivityTracker, AgentTypingGate, FinishTracker, activityGapMs, activityLookMs, activityMinMs, activityMissLimit, activityPollMs, activityQuietMs, UnreadTracker, agentActiveMs, finishEchoMs, finishMinBusyMs, finishQuietMs, finishStartGraceMs, typingQuietMs, unreadQuietMs } from './terminalControl.ts';

function clock(start = 1_000_000) {
	let now = start;
	return { now: () => now, advance: (ms: number) => { now += ms; } };
}

suite('AgentTypingGate', () => {
	test('agent input is allowed when the user has not typed', () => {
		const gate = new AgentTypingGate(clock().now);
		assert.deepStrictEqual(gate.checkAgentInput(), { ok: true });
	});

	test('the user typing closes the door for the quiet period, and says how long ago', () => {
		const c = clock();
		const gate = new AgentTypingGate(c.now);
		gate.userInput();
		c.advance(400);
		const verdict = gate.checkAgentInput();
		assert.strictEqual(verdict.ok, false);
		if (!verdict.ok) {
			assert.strictEqual(verdict.reason, 'user-typing');
			assert.strictEqual(verdict.userTypedMsAgo, 400);
			assert.strictEqual(verdict.retryAfterMs, typingQuietMs - 400);
			assert.match(verdict.message, /typing in this terminal/);
		}
		c.advance(typingQuietMs - 400);
		const later = gate.checkAgentInput();
		assert.strictEqual(later.ok, true);
		assert.strictEqual(gate.userTypedMsAgo(), typingQuietMs);
	});

	test('the agent\'s own typing does not lock the agent out, and is marked for three seconds', () => {
		const c = clock();
		const gate = new AgentTypingGate(c.now);
		gate.agentTyped();
		assert.strictEqual(gate.checkAgentInput().ok, true);
		assert.strictEqual(gate.agentActive(), true);
		assert.strictEqual(gate.agentActiveUntil(), c.now() + agentActiveMs);
		c.advance(agentActiveMs - 1);
		assert.strictEqual(gate.agentActive(), true);
		c.advance(1);
		assert.strictEqual(gate.agentActive(), false);
		assert.strictEqual(gate.agentActiveUntil(), undefined);
	});

	test('the emergency stop refuses everything until released, and a typist older than a minute is not reported', () => {
		const c = clock();
		const gate = new AgentTypingGate(c.now);
		gate.setAllowed(false);
		const verdict = gate.checkAgentInput();
		assert.strictEqual(verdict.ok, false);
		if (!verdict.ok) { assert.strictEqual(verdict.reason, 'paused'); }
		gate.setAllowed(true);
		assert.strictEqual(gate.checkAgentInput().ok, true);
		gate.userInput();
		c.advance(61_000);
		assert.strictEqual(gate.userTypedMsAgo(), undefined);
		assert.deepStrictEqual(gate.checkAgentInput(), { ok: true });
	});
});

suite('UnreadTracker', () => {
	test('output after a quiet spell marks a terminal that is not in front, once', () => {
		const c = clock();
		const unread = new UnreadTracker(c.now);
		assert.strictEqual(unread.output(false), true);
		assert.strictEqual(unread.unread, true);
		assert.strictEqual(unread.output(false), false);
		assert.strictEqual(unread.clear(), true);
		assert.strictEqual(unread.unread, false);
		assert.strictEqual(unread.clear(), false);
	});

	test('a stream without a pause does not mark again after it was looked at', () => {
		const c = clock();
		const unread = new UnreadTracker(c.now);
		unread.output(true);
		for (let i = 0; i < 5; i++) { c.advance(unreadQuietMs - 1); assert.strictEqual(unread.output(false), false); }
		assert.strictEqual(unread.unread, false);
		c.advance(unreadQuietMs);
		assert.strictEqual(unread.output(false), true);
	});

	test('a terminal in front is never marked', () => {
		const c = clock();
		const unread = new UnreadTracker(c.now);
		c.advance(10_000);
		assert.strictEqual(unread.output(true), false);
		assert.strictEqual(unread.unread, false);
	});
});

suite('FinishTracker', () => {
	const make = () => {
		let now = 100_000;
		let pending: { fn: () => void; at: number } | undefined;
		const tracker = new FinishTracker(() => now, (fn, ms) => { pending = { fn, at: now + ms }; return pending; }, h => { if (pending === h) { pending = undefined; } });
		let finished = 0;
		tracker.onFinish(() => finished++);
		const advance = (ms: number) => { now += ms; if (pending && now >= pending.at) { const p = pending; pending = undefined; p.fn(); } };
		return { tracker, advance, count: () => finished, armed: () => pending !== undefined };
	};

	test('a long busy spell followed by quiet finishes once', () => {
		const t = make();
		t.tracker.output();
		for (let i = 0; i < 10; i++) { t.advance(300); t.tracker.output(); }
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 1);
		t.advance(finishQuietMs * 2);
		assert.strictEqual(t.count(), 1);
	});

	test('a short burst (an echo, a prompt) says nothing', () => {
		const t = make();
		t.tracker.input('ls\r');
		t.advance(100); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 0);
		assert.ok(finishMinBusyMs > 100);
	});

	test('an Enter opens the spell: a command that prints only at its end counts from the key', () => {
		const t = make();
		t.tracker.input('\r');
		t.advance(2000); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 1);
	});

	test('output right after a start is not an operation', () => {
		const t = make();
		t.tracker.started();
		t.tracker.output();
		t.advance(1000); t.tracker.output();
		t.advance(1000); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 0);
		assert.ok(finishStartGraceMs > 2000);
	});

	test('the echo of slow typing is not work, and a quick command after it says nothing', () => {
		const t = make();
		for (let i = 0; i < 12; i++) { t.tracker.input('x'); t.advance(20); t.tracker.output(); t.advance(250); }
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 0);
		t.tracker.input('\r'); t.advance(30); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 0);
	});

	test('typing while a command runs does not end or restart its spell', () => {
		const t = make();
		t.tracker.input('\r');
		for (let i = 0; i < 8; i++) { t.advance(300); t.tracker.output(); }
		t.tracker.input('y'); t.advance(20); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 1);
	});

	test('output long after the last keystroke still opens a spell', () => {
		const t = make();
		t.tracker.input('x');
		t.advance(finishEchoMs + 10);
		t.tracker.output(); t.advance(1000); t.tracker.output(); t.advance(1000); t.tracker.output();
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 1);
	});

	test('stop drops a spell in progress', () => {
		const t = make();
		t.tracker.output(); t.advance(2000); t.tracker.output();
		t.tracker.stop();
		assert.strictEqual(t.armed(), false);
		t.advance(finishQuietMs);
		assert.strictEqual(t.count(), 0);
	});
});

suite('ActivityTracker', () => {
	/** `busy` is what the shell answers; `undefined` that it cannot be asked. */
	const make = (withProbe = true) => {
		let now = 100_000;
		let pending: { fn: () => void; at: number } | undefined;
		const tracker = new ActivityTracker(() => now, (fn, ms) => { pending = { fn, at: now + ms }; return pending; }, h => { if (pending === h) { pending = undefined; } });
		const r = { tracker, busy: false as boolean | undefined, asked: 0, changes: 0, armed: () => pending !== undefined, advance: async (ms: number) => {
			const end = now + ms;
			while (pending && pending.at <= end) { const p = pending; pending = undefined; now = Math.max(now, p.at); p.fn(); await new Promise(resolve => setImmediate(resolve)); }
			now = end;
		} };
		tracker.onChange(() => { r.changes++; });
		tracker.started(withProbe ? async () => { r.asked++; return r.busy; } : undefined);
		return r;
	};

	test('a silent command is running until the shell has the terminal back', async () => {
		const r = make();
		await r.advance(activityLookMs);
		r.tracker.input('sleep 60\r');
		r.busy = true;
		await r.advance(activityLookMs);
		assert.strictEqual(r.tracker.active, false, 'the first yes is confirmed');
		await r.advance(activityLookMs);
		assert.strictEqual(r.tracker.active, true);
		await r.advance(activityPollMs * 3);
		assert.strictEqual(r.tracker.active, true, 'quiet is not the end');
		r.busy = false;
		r.tracker.output();
		await r.advance(activityGapMs);
		assert.strictEqual(r.tracker.active, false);
		assert.strictEqual(r.changes, 2);
	});

	test('a quick command never shows, and a shell at its prompt is not asked again', async () => {
		const r = make();
		r.tracker.input('ls\r');
		r.busy = true;
		await r.advance(activityLookMs);
		r.busy = false;
		await r.advance(activityLookMs);
		assert.strictEqual(r.changes, 0);
		assert.strictEqual(r.armed(), false);
		const asked = r.asked;
		await r.advance(60_000);
		assert.strictEqual(r.asked, asked);
	});

	test('a stream of output asks at most once per gap', async () => {
		const r = make();
		r.busy = true;
		for (let i = 0; i < 100; i++) { r.tracker.output(); await r.advance(100); }
		assert.strictEqual(r.tracker.active, true);
		assert.ok(r.asked <= 10_000 / activityGapMs + 2, String(r.asked));
	});

	test('a command that ends without a word is noticed by the slow look', async () => {
		const r = make();
		r.busy = true;
		await r.advance(activityLookMs * 2);
		assert.strictEqual(r.tracker.active, true);
		r.busy = false;
		await r.advance(activityPollMs);
		assert.strictEqual(r.tracker.active, false);
	});

	test('an agent CLI is judged by its output: a redraw is nothing, a spinner is work, quiet ends it', async () => {
		const r = make(false);
		r.tracker.output(); await r.advance(100); r.tracker.output();
		await r.advance(activityQuietMs);
		assert.strictEqual(r.changes, 0);
		for (let i = 0; i <= activityMinMs / 100; i++) { r.tracker.output(); await r.advance(100); }
		assert.strictEqual(r.tracker.active, true);
		await r.advance(activityQuietMs);
		assert.strictEqual(r.tracker.active, false);
	});

	test('typing into an agent CLI is not its work', async () => {
		const r = make(false);
		for (let i = 0; i < 30; i++) { r.tracker.input('x'); r.tracker.output(); await r.advance(100); }
		assert.strictEqual(r.tracker.active, false);
	});

	test('a shell that cannot be asked falls back to its output', async () => {
		const r = make();
		r.busy = undefined;
		await r.advance(activityLookMs);
		for (let i = 0; i <= activityMinMs / 100; i++) { r.tracker.output(); await r.advance(100); }
		assert.strictEqual(r.tracker.active, true);
		assert.strictEqual(r.asked, 1);
		await r.advance(activityQuietMs);
		assert.strictEqual(r.tracker.active, false);
	});

	test('one look that failed does not end a silent command, nor the looking', async () => {
		const r = make();
		r.busy = true;
		await r.advance(activityLookMs * 2);
		assert.strictEqual(r.tracker.active, true);
		r.busy = undefined;
		await r.advance(activityPollMs);
		assert.strictEqual(r.tracker.active, true, 'still shown after a failed look');
		r.busy = true;
		await r.advance(activityPollMs * 6);
		assert.strictEqual(r.tracker.active, true);
		r.busy = false;
		await r.advance(activityPollMs);
		assert.strictEqual(r.tracker.active, false, 'the end is still seen');
	});

	test('a shell that stops answering for good is judged by its output', async () => {
		const r = make();
		await r.advance(activityLookMs);
		r.busy = undefined;
		r.tracker.output();
		await r.advance(60_000);
		assert.strictEqual(r.asked, 1 + activityMissLimit);
		assert.strictEqual(r.armed(), false);
		for (let i = 0; i <= activityMinMs / 100; i++) { r.tracker.output(); await r.advance(100); }
		assert.strictEqual(r.tracker.active, true);
	});

	test('an answer that arrives after the process ended changes nothing', async () => {
		let answer: (busy: boolean) => void = () => undefined;
		const timers: (() => void)[] = [];
		const tracker = new ActivityTracker(() => 0, fn => { timers.push(fn); return fn; }, () => undefined);
		tracker.started(() => new Promise(resolve => { answer = resolve; }));
		timers.shift()!();
		tracker.stop();
		answer(true);
		await new Promise(resolve => setImmediate(resolve));
		assert.strictEqual(tracker.active, false);
		assert.strictEqual(timers.length, 0);
	});
});
