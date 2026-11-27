import * as assert from 'node:assert';
import { test } from 'node:test';
import { glob, matchesAny, matchesPattern } from './matchPattern.ts';

test('match patterns follow Chrome\'s rules', () => {
	assert.ok(matchesPattern('<all_urls>', 'https://a.test/x'));
	assert.ok(!matchesPattern('<all_urls>', 'chrome-extension://abc/x'));
	assert.ok(matchesPattern('*://*/*', 'http://example.com/'));
	assert.ok(!matchesPattern('*://*/*', 'file:///etc/hosts'));
	assert.ok(matchesPattern('*://*.example.com/*', 'https://example.com/a'));
	assert.ok(matchesPattern('*://*.example.com/*', 'https://www.example.com/a'));
	assert.ok(!matchesPattern('*://*.example.com/*', 'https://notexample.com/a'));
	assert.ok(matchesPattern('https://a.test/path*', 'https://a.test/path/b?q=1'));
	assert.ok(!matchesPattern('https://a.test/path*', 'http://a.test/path'));
	assert.ok(!matchesPattern('https://a.test/path*', 'https://a.test/other'));
	assert.ok(matchesPattern('http://localhost:3000/*', 'http://localhost:3000/x'));
	assert.ok(!matchesPattern('https://*foo.com/*', 'https://xfoo.com/'));
	assert.ok(!matchesPattern('nonsense', 'https://a.test/'));
	assert.ok(matchesAny(['https://b.test/*', 'https://a.test/*'], 'https://a.test/'));
});

test('glob does not blow up on many stars', () => {
	assert.ok(glob('/a*b*c', '/axxbyyc'));
	assert.ok(!glob('/a*b*c', '/axxbyy'));
	const start = Date.now();
	assert.ok(!glob(`${'*a'.repeat(50)}b`, 'a'.repeat(5000)));
	assert.ok(Date.now() - start < 1000);
});
