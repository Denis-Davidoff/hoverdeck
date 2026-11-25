import { test } from 'node:test';
import * as assert from 'node:assert';
import { inlineCompletion, looksLikeAddress, rankSuggestions, stripUrl, type Candidate } from './launcherSuggest.ts';

const now = Date.UTC(2026, 10, 24);
const history = (url: string, title: string, visits = 1, last = now - 3600_000): Candidate => ({ kind: 'history', url, title, visits, last });

test('an address is written as typed', () => {
	assert.strictEqual(stripUrl('https://www.github.com/'), 'github.com');
	assert.strictEqual(stripUrl('http://localhost:3000/a/'), 'localhost:3000/a');
});

test('nothing typed: the history visited last, history only', () => {
	const list = rankSuggestions('', [
		history('https://a.com/', 'A', 1, now - 5000),
		history('https://b.com/', 'B', 1, now - 1000),
		{ kind: 'tab', url: 'https://c.com/', title: 'C', id: 't1' },
	], now);
	assert.deepStrictEqual(list.map((c) => c.url), ['https://b.com/', 'https://a.com/']);
});

test('a host that starts with what is typed comes before a title that contains it', () => {
	const list = rankSuggestions('git', [
		history('https://example.com/about-git', 'About git'),
		history('https://github.com/', 'GitHub'),
	], now);
	assert.strictEqual(list[0].url, 'https://github.com/');
});

test('an open tab wins over the same page in history', () => {
	const list = rankSuggestions('gith', [
		history('https://github.com/', 'GitHub', 40),
		{ kind: 'tab', url: 'https://github.com', title: 'GitHub', id: 't1' },
	], now);
	assert.strictEqual(list.length, 1);
	assert.strictEqual(list[0].kind, 'tab');
});

test('non-web addresses are never suggested', () => {
	assert.deepStrictEqual(rankSuggestions('file', [history('file:///etc/passwd', 'file'), history('javascript:alert(1)', 'file')], now), []);
});

test('inline completion: the host first, keeping what was typed', () => {
	const done = inlineCompletion('Git', [history('https://github.com/anthropics/x', 'X', 5)], now);
	assert.deepStrictEqual(done, { text: 'Github.com', url: 'https://github.com/' });
});

test('inline completion: after a slash, the whole address', () => {
	const done = inlineCompletion('github.com/an', [history('https://github.com/anthropics/x', 'X')], now);
	assert.deepStrictEqual(done, { text: 'github.com/anthropics/x', url: 'https://github.com/anthropics/x' });
});

test('inline completion: www. typed is kept', () => {
	const done = inlineCompletion('www.goo', [history('https://www.google.com/', 'Google')], now);
	assert.deepStrictEqual(done, { text: 'www.google.com', url: 'https://www.google.com/' });
});

test('no completion for a search, a scheme, or what is already whole', () => {
	const list = [history('https://github.com/', 'GitHub')];
	assert.strictEqual(inlineCompletion('git hub', list, now), undefined);
	assert.strictEqual(inlineCompletion('https://git', list, now), undefined);
	assert.strictEqual(inlineCompletion('github.com', list, now), undefined);
});

test('what looks like an address', () => {
	for (const yes of ['github.com', 'localhost:3000', 'http://x', 'a.b/c', '127.0.0.1:8080']) {
		assert.ok(looksLikeAddress(yes), yes);
	}
	for (const no of ['', 'hello', 'how to cook', 'what is a.b c']) {
		assert.ok(!looksLikeAddress(no), no);
	}
});
