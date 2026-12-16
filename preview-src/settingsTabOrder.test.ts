import { test } from 'node:test';
import * as assert from 'node:assert';
import { mergeOrder, readTabOrder, savedOrder, shownOrder } from './settingsTabOrder.ts';

test('mergeOrder places missing keys after their reference predecessor', () => {
	assert.deepStrictEqual(mergeOrder(['c', 'a'], ['a', 'b', 'c', 'd']), ['c', 'd', 'a', 'b']);
	assert.deepStrictEqual(mergeOrder([], ['a', 'b']), ['a', 'b']);
	assert.deepStrictEqual(mergeOrder(['b'], ['a', 'b']), ['a', 'b']);
	assert.deepStrictEqual(mergeOrder(['a', 'a'], ['a']), ['a']);
});

test('shownOrder ignores stored keys that are absent and adds new tabs by default position', () => {
	assert.deepStrictEqual(shownOrder(['sound', 'gone', 'ai'], ['ai', 'video', 'sound']), ['sound', 'ai', 'video']);
	assert.deepStrictEqual(shownOrder([], ['ai', 'video']), ['ai', 'video']);
});

test('savedOrder keeps tabs gated on this surface where they were', () => {
	const all = ['ai', 'video', 'logins', 'sound'];
	// 'logins' is not shown here; it stays after 'video', as stored.
	assert.deepStrictEqual(savedOrder(['sound', 'ai', 'video'], ['ai', 'video', 'logins', 'sound'], all), ['sound', 'ai', 'video', 'logins']);
	// A key from an older build that no tab has is dropped.
	assert.deepStrictEqual(savedOrder(['video', 'ai'], ['old', 'ai'], ['ai', 'video']), ['video', 'ai']);
});

test('readTabOrder reads entry by entry', () => {
	assert.deepStrictEqual(readTabOrder(null), []);
	assert.deepStrictEqual(readTabOrder('{'), []);
	assert.deepStrictEqual(readTabOrder('{"a":1}'), []);
	assert.deepStrictEqual(readTabOrder('["ai", 3, "", "sound"]'), ['ai', 'sound']);
});
