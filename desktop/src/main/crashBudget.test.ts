import * as assert from 'node:assert';
import { test } from 'node:test';
import { mayReloadAgain } from './crashBudget.ts';

test('a window is reloaded by itself up to the budget, then the user is asked', () => {
	const times: number[] = [];
	const budget = { max: 3, windowMs: 60_000 };
	assert.ok(mayReloadAgain(times, 0, budget));
	assert.ok(mayReloadAgain(times, 1_000, budget));
	assert.ok(mayReloadAgain(times, 2_000, budget));
	assert.ok(!mayReloadAgain(times, 3_000, budget));
});

test('renderers that went long ago no longer count', () => {
	const times: number[] = [];
	const budget = { max: 2, windowMs: 10_000 };
	assert.ok(mayReloadAgain(times, 0, budget));
	assert.ok(mayReloadAgain(times, 5_000, budget));
	assert.ok(mayReloadAgain(times, 12_000, budget));
	assert.deepStrictEqual(times, [5_000, 12_000]);
});
