import * as assert from 'node:assert';
import { test } from 'node:test';
import { filterTakes, headerList, isWebRequestEvent, readExtraInfoSpec, readListenerId, readRequestFilter } from './webRequestEvents.ts';

test('a request filter is read as Chrome reads it', () => {
	assert.deepStrictEqual(readRequestFilter({ urls: ['<all_urls>'], types: ['script', 'image'], tabId: 3 }), { urls: ['<all_urls>'], types: ['script', 'image'], tabId: 3, windowId: undefined });
	assert.throws(() => readRequestFilter({}), /urls/);
	assert.throws(() => readRequestFilter({ urls: ['*://*/*'], types: ['scripts'] }), /types/);
	assert.throws(() => readRequestFilter({ urls: ['*://*/*'], tabId: 1.5 }), /tabId/);
});

test('extra info is per event, and an unknown entry is refused', () => {
	assert.deepStrictEqual(readExtraInfoSpec('onHeadersReceived', ['responseHeaders', 'responseHeaders']), ['responseHeaders']);
	assert.deepStrictEqual(readExtraInfoSpec('onCompleted', undefined), []);
	assert.throws(() => readExtraInfoSpec('onCompleted', ['requestBody']), /argument 3/);
	assert.ok(isWebRequestEvent('onErrorOccurred'));
	assert.ok(!isWebRequestEvent('onBeforeNavigate'));
});

test('a filter takes a request by type, tab, window and address', () => {
	const matches = (patterns: readonly string[], url: string) => patterns.includes('<all_urls>') || patterns.some((p) => url.startsWith(p.replace('*', '')));
	const request = { url: 'https://a.test/x.js', type: 'script', tabId: 7, windowId: 1 };
	assert.ok(filterTakes({ urls: ['<all_urls>'] }, request, matches));
	assert.ok(!filterTakes({ urls: ['<all_urls>'], types: ['image'] }, request, matches));
	assert.ok(!filterTakes({ urls: ['<all_urls>'], tabId: 8 }, request, matches));
	assert.ok(!filterTakes({ urls: ['<all_urls>'], windowId: 2 }, request, matches));
	assert.ok(!filterTakes({ urls: ['https://b.test/'] }, request, matches));
});

test('headers become one entry per value, and listener ids are checked', () => {
	assert.deepStrictEqual(headerList({ 'Set-Cookie': ['a=1', 'b=2'], Host: 'x' }), [{ name: 'Set-Cookie', value: 'a=1' }, { name: 'Set-Cookie', value: 'b=2' }, { name: 'Host', value: 'x' }]);
	assert.deepStrictEqual(readListenerId('abc123def:4'), { id: 'abc123def:4', context: 'abc123def' });
	assert.strictEqual(readListenerId('x:1'), undefined);
	assert.strictEqual(readListenerId('abc123def:4; drop'), undefined);
});
