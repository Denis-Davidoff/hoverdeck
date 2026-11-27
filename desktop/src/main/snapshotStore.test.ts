import * as assert from 'node:assert';
import { test } from 'node:test';
import { SnapshotStore } from './snapshotStore.ts';

const shot = (url: string, bytes = 10) => ({ url, image: new Uint8Array(bytes), width: 1, height: 1 });

test('a picture is found only for its own address and entry', () => {
	const store = new SnapshotStore();
	store.put('t', 1, shot('https://a/'));
	assert.ok(store.get('t', 1, 'https://a/'));
	assert.strictEqual(store.get('t', 2, 'https://a/'), undefined);
	assert.strictEqual(store.get('u', 1, 'https://a/'), undefined);
	// Another page at that index now: the picture is dropped.
	assert.strictEqual(store.get('t', 1, 'https://b/'), undefined);
	assert.strictEqual(store.size, 0);
});

test('an old picture is not shown', () => {
	let now = 0;
	const store = new SnapshotStore({ maxBytes: 1000, maxAgeMs: 100, reach: 5 }, () => now);
	store.put('t', 0, shot('https://a/'));
	now = 101;
	assert.strictEqual(store.get('t', 0, 'https://a/'), undefined);
});

test('the byte budget drops the least recently used first', () => {
	const store = new SnapshotStore({ maxBytes: 30, maxAgeMs: 1e9, reach: 9 });
	store.put('t', 0, shot('https://a/'));
	store.put('t', 1, shot('https://b/'));
	store.put('t', 2, shot('https://c/'));
	// Using the first makes the second the oldest.
	assert.ok(store.get('t', 0, 'https://a/'));
	store.put('u', 0, shot('https://d/'));
	assert.strictEqual(store.get('t', 1, 'https://b/'), undefined);
	assert.ok(store.get('t', 0, 'https://a/'));
	assert.ok(store.get('u', 0, 'https://d/'));
	assert.strictEqual(store.totalBytes, 30);
});

test('a picture larger than the whole budget is not kept', () => {
	const store = new SnapshotStore({ maxBytes: 5, maxAgeMs: 1e9, reach: 9 });
	store.put('t', 0, shot('https://a/', 6));
	assert.strictEqual(store.size, 0);
	assert.strictEqual(store.totalBytes, 0);
});

test('prune keeps entries within reach that the history still has', () => {
	const store = new SnapshotStore({ maxBytes: 1000, maxAgeMs: 1e9, reach: 2 });
	const urls = ['https://0/', 'https://1/', 'https://2/', 'https://3/', 'https://4/', 'https://5/'];
	urls.forEach((url, i) => store.put('t', i, shot(url)));
	// A new page after going back to 2: the history is now 0, 1, 2 and a new 3.
	const after = ['https://0/', 'https://1/', 'https://2/', 'https://new/'];
	store.prune('t', 3, after.length, (i) => after[i]);
	assert.deepStrictEqual([0, 1, 2, 3, 4, 5].filter((i) => store.get('t', i, urls[i]!)), [1, 2]);
});

test('closing a tab drops only its pictures', () => {
	const store = new SnapshotStore();
	store.put('t', 0, shot('https://a/'));
	store.put('t1', 0, shot('https://a/'));
	store.dropTab('t');
	assert.strictEqual(store.get('t', 0, 'https://a/'), undefined);
	assert.ok(store.get('t1', 0, 'https://a/'));
});
