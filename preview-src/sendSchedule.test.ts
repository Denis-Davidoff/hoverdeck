import { test } from 'node:test';
import * as assert from 'node:assert';
import { formatSendTime, limitMarginMs, limitResets, localInputValue, parseLocalInput, schedulePresets, untilLabel, untilSend, whenFree } from './sendSchedule.ts';

const wed = new Date(2026, 10, 11, 10, 0); // Wednesday 11 Nov 2026, 10:00

test('presets: minutes ahead, the evening while it is ahead, tomorrow morning', () => {
	const labels = schedulePresets(wed).map(p => p.label);
	assert.deepStrictEqual(labels, ['In 15 minutes', 'In 30 minutes', 'In 1 hour', 'In 2 hours', 'This evening', 'Tomorrow morning']);
	const tomorrow = schedulePresets(wed).find(p => p.label === 'Tomorrow morning')!;
	assert.strictEqual(localInputValue(tomorrow.at), '2026-11-12T09:00');
});

test('no evening once it is close; Monday from a Friday', () => {
	const friday = new Date(2026, 10, 13, 17, 0);
	const labels = schedulePresets(friday).map(p => p.label);
	assert.ok(!labels.includes('This evening'));
	const monday = schedulePresets(friday).find(p => p.label === 'Monday morning')!;
	assert.strictEqual(localInputValue(monday.at), '2026-11-16T09:00');
	// Sunday: tomorrow is Monday, so it is not offered twice.
	const sunday = new Date(2026, 10, 15, 12, 0);
	assert.ok(!schedulePresets(sunday).some(p => p.label === 'Monday morning'));
});

test('a send time as a person reads it', () => {
	assert.strictEqual(formatSendTime(new Date(2026, 10, 11, 14, 30).getTime(), wed), '14:30');
	assert.strictEqual(formatSendTime(new Date(2026, 10, 12, 9, 0).getTime(), wed), 'Tomorrow 09:00');
	assert.strictEqual(formatSendTime(new Date(2026, 10, 14, 9, 0).getTime(), wed), 'Sat 09:00');
	assert.strictEqual(formatSendTime(new Date(2026, 11, 3, 9, 5).getTime(), wed), '3 Dec 09:05');
});

test('how long until it goes', () => {
	const now = wed.getTime();
	assert.strictEqual(untilSend(now - 1, now), 'now');
	assert.strictEqual(untilSend(now + 25 * 60_000, now), 'in 25 min');
	assert.strictEqual(untilSend(now + 125 * 60_000, now), 'in 2 h 5 min');
	assert.strictEqual(untilSend(now + 120 * 60_000, now), 'in 2 h');
	assert.strictEqual(untilSend(now + 3 * 24 * 3600_000, now), 'in 3 days');
});

test('datetime-local round trip, and impossible dates refused', () => {
	const t = new Date(2026, 1, 3, 7, 9).getTime();
	assert.strictEqual(parseLocalInput(localInputValue(t)), t);
	assert.strictEqual(parseLocalInput('2026-02-31T09:00'), undefined);
	assert.strictEqual(parseLocalInput('tomorrow'), undefined);
	assert.strictEqual(parseLocalInput(''), undefined);
});

test('limitResets lists the limits still to reset, soonest first, with the margin', () => {
	const now = 1_000_000;
	const rows = limitResets([
		{ label: 'Weekly limit', usedPercent: 40, resetsAt: now + 5_000_000 },
		{ label: '5-hour limit', usedPercent: 97, resetsAt: now + 60_000 },
		{ label: 'Old', usedPercent: 100, resetsAt: now - 1 },
		{ label: 'No reset', usedPercent: 50 },
	], now);
	assert.deepStrictEqual(rows.map(r => r.label), ['5-hour limit', 'Weekly limit']);
	assert.strictEqual(rows[0].at, now + 60_000 + limitMarginMs);
	assert.deepStrictEqual(limitResets(undefined, now), []);
});

test('whenFree is now, the latest binding reset, or unknown', () => {
	const now = 1_000_000;
	const windows = [
		{ label: '5-hour limit', usedPercent: 30, resetsAt: now + 1_000 },
		{ label: 'Weekly limit', usedPercent: 15, resetsAt: now + 9_000 },
	];
	assert.deepStrictEqual(whenFree(windows, 60, now), { kind: 'now' });
	assert.deepStrictEqual(whenFree(windows, 80, now), { kind: 'at', at: now + 1_000 + limitMarginMs });
	assert.deepStrictEqual(whenFree(windows, 90, now), { kind: 'at', at: now + 9_000 + limitMarginMs });
	assert.deepStrictEqual(whenFree([{ label: 'X', usedPercent: 100 }], 50, now), { kind: 'unknown', label: 'X' });
	// A limit whose reset has passed is the next period's: nothing to wait for.
	assert.deepStrictEqual(whenFree([{ label: 'X', usedPercent: 100, resetsAt: now - 5 }], 50, now), { kind: 'now' });
});

test('untilLabel reads as a sentence', () => {
	assert.strictEqual(untilLabel({ reset: 'Weekly limit' }), 'When the weekly limit resets');
	assert.strictEqual(untilLabel({ reset: '5-hour limit' }), 'When the 5-hour limit resets');
	assert.strictEqual(untilLabel({ reset: 'GPT-6 weekly' }), 'When the GPT-6 weekly resets');
	assert.strictEqual(untilLabel({ free: 90 }), 'When 90% of the limit is free');
	assert.strictEqual(untilLabel({ free: 100 }), 'When every limit has reset');
});
