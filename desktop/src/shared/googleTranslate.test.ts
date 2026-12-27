import assert from 'node:assert/strict';
import { test } from 'node:test';
import { batches, mainLanguage, readTranslations, sameLanguage, translateRequest } from './googleTranslate.ts';

test('a request carries every text and Google\'s own code', () => {
	const { query, body } = translateRequest(['a & b', 'c'], 'auto', 'he', 'html');
	assert.equal(query, 'client=gtx&sl=auto&tl=iw&format=html');
	assert.equal(body, 'q=a+%26+b&q=c');
	assert.match(translateRequest(['a'], 'en', 'pt-BR', 'text').query, /tl=pt&/);
});

test('both shapes of answer, and nothing else', () => {
	assert.deepEqual(readTranslations(['а', 'б'], 2), [{ text: 'а' }, { text: 'б' }]);
	assert.deepEqual(readTranslations([['а', 'en'], ['б', '<x>']], 2), [{ text: 'а', from: 'en' }, { text: 'б' }]);
	assert.equal(readTranslations(['а'], 2), undefined);
	assert.equal(readTranslations([{ a: 1 }], 1), undefined);
	assert.equal(readTranslations({ error: 1 }, 1), undefined);
});

test('requests are cut by length and by count, a long text alone', () => {
	assert.deepEqual(batches(['aa', 'bb', 'cc'], 4), [['aa', 'bb'], ['cc']]);
	assert.deepEqual(batches(['a', 'b', 'c'], 100, 2), [['a', 'b'], ['c']]);
	assert.deepEqual(batches(['a', 'long text', 'b'], 4), [['a'], ['long text'], ['b']]);
	assert.deepEqual(batches([]), []);
});

test('languages', () => {
	assert.ok(sameLanguage('en-GB', 'en') && sameLanguage('iw', 'he') && sameLanguage('zh-CN', 'zh-Hans'));
	assert.ok(!sameLanguage('zh-CN', 'zh-TW') && !sameLanguage('en', 'ru'));
	assert.equal(mainLanguage([{ from: 'en', length: 90 }, { from: 'fr', length: 10 }]), 'en');
	assert.equal(mainLanguage([{ from: 'en', length: 50 }, { from: 'fr', length: 50 }]), undefined);
	assert.equal(mainLanguage([{ length: 5 }]), undefined);
});
