import * as assert from 'node:assert';
import { test } from 'node:test';
import { chooseLists, languageCodes } from './adblockLists.ts';

test('languages are reduced to their codes', () => {
	assert.deepEqual(languageCodes(['ru-RU', 'en-US', 'en_GB', 'x']), ['ru', 'en']);
});

test('default lists and the system\'s regional ones are chosen from the catalogue', () => {
	const catalog = [
		{ default_enabled: true, permission_mask: 1, sources: [{ url: 'https://a.test/filters.txt', format: 'Standard' }, { url: 'https://a.test/brave-android-specific.txt' }] },
		{ default_enabled: true, platforms: ['IOS'], sources: [{ url: 'https://a.test/ios.txt' }] },
		{ default_enabled: false, langs: ['ru', 'uk'], sources: [{ url: 'https://a.test/ru.txt' }] },
		{ default_enabled: false, langs: ['de'], sources: [{ url: 'https://a.test/de.txt' }] },
		{ default_enabled: true, sources: [{ url: 'http://insecure.test/x.txt' }, { url: 'https://a.test/filters.txt' }, { url: 'https://a.test/hosts', format: 'Hosts' }] },
	];
	assert.deepEqual(chooseLists(catalog, ['ru', 'en']), [
		{ url: 'https://a.test/filters.txt', permissions: 1 },
		{ url: 'https://a.test/ru.txt', permissions: 0 },
	]);
});

test('without a catalogue the fallback is used', () => {
	const lists = chooseLists(null, ['ru']).map((l) => l.url);
	assert.ok(lists.includes('https://easylist.to/easylist/easylist.txt'));
	assert.ok(lists.includes('https://easylist-downloads.adblockplus.org/advblock.txt'));
	assert.deepEqual(chooseLists({ not: 'an array' }, []).length, 7);
});
