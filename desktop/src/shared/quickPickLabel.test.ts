import * as assert from 'node:assert';
import { test } from 'node:test';
import { quickPickLabel } from './quickPickLabel.ts';

test('a leading codicon is the row\'s icon, the rest is text', () => {
	assert.deepStrictEqual(quickPickLabel('$(account) alice@example.com'), { icon: 'account', parts: ['alice@example.com'] });
	assert.deepStrictEqual(quickPickLabel('$(sync~spin) Fetching'), { icon: 'sync', parts: ['Fetching'] });
});

test('a codicon inside the label is drawn where it stands', () => {
	assert.deepStrictEqual(quickPickLabel('main $(arrow-up) 2'), { parts: ['main ', { codicon: 'arrow-up' }, ' 2'] });
});

test('anything that is not a codicon name stays text', () => {
	assert.deepStrictEqual(quickPickLabel('$(Not An Icon) x'), { parts: ['$(Not An Icon) x'] });
	assert.deepStrictEqual(quickPickLabel('plain'), { parts: ['plain'] });
	assert.deepStrictEqual(quickPickLabel(''), { parts: [] });
});
