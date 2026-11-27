import * as assert from 'node:assert';
import { test } from 'node:test';
import { accessAdded, describeAccess, localizedName, manifestWithKey, parseManifest, stripJsonComments, summarize } from './extensionManifest.ts';

test('comments and trailing commas are read as Chrome reads them, strings untouched', () => {
	const text = '﻿{ // the name\n "name": "a // b, }", /* x */ "list": [1, 2,], "o": {"k": "/*v*/",},\n}';
	assert.deepStrictEqual(parseManifest(text), { name: 'a // b, }', list: [1, 2], o: { k: '/*v*/' } });
	assert.strictEqual(stripJsonComments('"a\\"//b"'), '"a\\"//b"');
	assert.throws(() => parseManifest('[]'), /not an object/);
});

test('the developer key goes into the manifest', () => {
	const out = JSON.parse(manifestWithKey('{"name":"x", // c\n"key":"old"}', 'AAAA'));
	assert.deepStrictEqual(out, { name: 'x', key: 'AAAA' });
});

test('a localized name is resolved from the user\'s language, then the default locale', () => {
	const files: Record<string, string> = {
		en: '{"extName":{"message":"Dark Reader"}}',
		ru: '{"EXTNAME":{"message":"Тёмный режим"}}',
	};
	const manifest = { name: '__MSG_extName__', default_locale: 'en' };
	assert.strictEqual(localizedName(manifest, (l) => files[l], ['ru-RU']), 'Тёмный режим');
	assert.strictEqual(localizedName(manifest, (l) => files[l], ['de']), 'Dark Reader');
	assert.strictEqual(localizedName({ name: 'Plain' }, () => undefined, []), 'Plain');
	assert.strictEqual(localizedName({ name: '__MSG_missing__' }, () => undefined, []), 'Unnamed extension');
});

test('what an extension may do is summarized for the install question', () => {
	const mv3 = summarize({
		manifest_version: 3,
		version: '1.2',
		permissions: ['storage', 'tabs', 'cookies'],
		host_permissions: ['<all_urls>'],
		action: { default_popup: 'popup.html' },
		options_ui: { page: '/options.html' },
	});
	assert.strictEqual(mv3.allSites, true);
	assert.strictEqual(mv3.popup, 'popup.html');
	assert.strictEqual(mv3.options, 'options.html');
	assert.deepStrictEqual(describeAccess(mv3), ['Read and change everything on every website you visit', 'See your open tabs and their addresses', 'Read and change cookies']);

	const mv2 = summarize({
		manifest_version: 2,
		permissions: ['https://example.com/*', 'storage'],
		content_scripts: [{ matches: ['https://a.test/*'] }],
		browser_action: { default_popup: '../escape.html' },
		options_page: 'javascript:alert(1)',
	});
	assert.deepStrictEqual(mv2.hosts, ['https://example.com/*', 'https://a.test/*']);
	assert.deepStrictEqual(mv2.permissions, ['storage']);
	assert.strictEqual(mv2.popup, undefined);
	assert.strictEqual(mv2.options, undefined);
	assert.deepStrictEqual(describeAccess(mv2), ['Read and change your data on https://example.com/*, https://a.test/*']);
});

test('optional permissions are listed apart from required ones', () => {
	const summary = summarize({ manifest_version: 3, permissions: ['storage'], optional_permissions: ['contextMenus', 'storage', 'https://a.test/*'], host_permissions: ['*://*/*'] });
	assert.deepStrictEqual(summary.permissions, ['storage']);
	assert.deepStrictEqual(summary.optionalPermissions, ['contextMenus']);
	assert.deepStrictEqual(summarize({}).optionalPermissions, []);
});

test('an update that asks for more is told apart from one that does not', () => {
	const v1 = summarize({ manifest_version: 3, permissions: ['storage'], host_permissions: ['https://a.test/*'] });
	assert.strictEqual(accessAdded(v1, summarize({ manifest_version: 3, permissions: ['storage'], host_permissions: ['https://a.test/*'] })), undefined);
	assert.strictEqual(accessAdded(v1, summarize({ manifest_version: 3, permissions: [], host_permissions: [] })), undefined);
	const more = accessAdded(v1, summarize({ manifest_version: 3, permissions: ['storage', 'cookies'], host_permissions: ['https://a.test/*', 'https://b.test/*'] }));
	assert.deepStrictEqual([more?.permissions, more?.hosts, more?.allSites], [['cookies'], ['https://b.test/*'], false]);
	const all = accessAdded(v1, summarize({ manifest_version: 3, host_permissions: ['<all_urls>'] }));
	assert.strictEqual(all?.allSites, true);
	assert.match(describeAccess(all!)[0]!, /every website/);
	const wide = summarize({ manifest_version: 3, host_permissions: ['<all_urls>'] });
	assert.strictEqual(accessAdded(wide, summarize({ manifest_version: 3, host_permissions: ['<all_urls>', 'https://c.test/*'] })), undefined);
});
