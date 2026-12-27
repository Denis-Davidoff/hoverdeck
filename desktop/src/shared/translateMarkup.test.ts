import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dealAnswer, decodeEntities, runMarkup, type Part } from './translateMarkup.ts';

const plain = (...texts: string[]): Part[] => texts.map((text) => ({ text }));

test('one node goes as plain text and keeps its own outer whitespace', () => {
	const parts = plain('\n  Tom & Jerry <3 \n');
	assert.equal(runMarkup(parts), 'Tom &amp; Jerry &lt;3');
	assert.deepEqual(dealAnswer('Том &amp; Джерри &lt;3', parts), ['\n  Том & Джерри <3 \n']);
});

test('a sentence of several nodes is marked, the fixed one as not to be translated', () => {
	assert.equal(runMarkup([{ text: 'Use the ' }, { text: 'foo', fixed: true }, { text: '\n command.' }]), '<a i=0>Use the </a><a i=1 class="notranslate">foo</a><a i=2> command.</a>');
});

test('line breaks the page keeps are kept', () => {
	assert.equal(runMarkup(plain('a\n  b'), true), '<pre>a\n  b</pre>');
	assert.deepEqual(dealAnswer('<pre>а\n  б</pre>', plain('a\n  b')), ['а\n  б']);
});

test('an answer in the page\'s order goes node by node', () => {
	const parts: Part[] = [{ text: 'Sign in to your ' }, { text: 'account', link: true }, { text: ' now to continue.' }];
	assert.deepEqual(dealAnswer('<a i=0>Войдите в свою</a> <a i=1>учетную запись</a> <a i=2>сейчас, чтобы продолжить.</a>', parts), ['Войдите в свою ', 'учетную запись', ' сейчас, чтобы продолжить.']);
});

test('a space the service put before a full stop is taken back', () => {
	const parts: Part[] = [{ text: 'See the ' }, { text: 'guide', link: true }, { text: '.' }];
	assert.deepEqual(dealAnswer('<a i=0>См.</a> <a i=1>руководство</a> <a i=2>.</a>', parts), ['См. ', 'руководство', '.']);
});

test('text outside every mark is not lost, also beside a part that is never written', () => {
	const parts: Part[] = [{ text: 'Use the ' }, { text: 'home settings', fixed: true }, { text: ' command.' }];
	assert.deepEqual(dealAnswer('<a i=0>Используйте</a> команду <a i=1 class="notranslate">home settings</a> <a i=2>здесь.</a>', parts), ['Используйте команду ', undefined, ' здесь.']);
	assert.deepEqual(dealAnswer('<a i=0>Используйте </a> <a i=1 class="notranslate">home settings</a> <a i=2> здесь.</a>', parts), ['Используйте ', undefined, ' здесь.']);
	assert.deepEqual(dealAnswer('<a i=1>home settings</a> тут <a i=2>и всё.</a>', parts), ['', undefined, ' тут и всё.']);
});

test('a moved piece is read where the answer has it, the link keeping its own words', () => {
	// I have <b>seen</b> the <a>new house</a> yesterday. → German puts the verb last.
	const parts: Part[] = [{ text: 'I have ' }, { text: 'seen' }, { text: ' the ' }, { text: 'new house', link: true }, { text: ' yesterday.' }];
	const dealt = dealAnswer('<a i=0>Ich habe</a> gestern <a i=2>das</a> <a i=3>neue Haus</a> <a i=1>gesehen</a> <a i=4>.</a>', parts)!;
	assert.equal(dealt.join('').replace(/\s+/g, ' '), 'Ich habe gestern das neue Haus gesehen.');
	assert.equal(dealt[3]?.trim(), 'neue Haus');
});

test('two links that changed places keep their own words', () => {
	const parts: Part[] = [{ text: 'Sign in to your ' }, { text: 'account', link: true }, { text: ' with ' }, { text: 'Google', link: true }, { text: '.' }];
	const dealt = dealAnswer('<a i=3>Google</a><a i=2>で</a><a i=1>アカウント</a><a i=0>にサインインします</a><a i=4>。</a>', parts);
	assert.deepEqual(dealt, ['にサインインします', 'アカウント', 'で', 'Google', '。']);
});

test('in prose the sentence wins over a link that moved', () => {
	const tail = ' and so on'.repeat(20);
	const parts: Part[] = [{ text: 'With ' }, { text: 'people', link: true }, { text: ' the ' }, { text: 'city', link: true }, { text: tail }];
	const dealt = dealAnswer('<a i=3>Город</a> <a i=0>с</a> <a i=1>людьми</a> <a i=4>и так далее</a> <a i=2>.</a>', parts)!;
	assert.equal(dealt.join('').trim().replace(/\s+/g, ' '), 'Город с людьми и так далее.');
	assert.ok(dealt.every((text) => text !== undefined));
});

test('a link the answer dropped keeps the page\'s words', () => {
	assert.deepEqual(dealAnswer('<a i=0>Всё</a>', [{ text: 'All ' }, { text: 'of it', link: true }]), ['Всё', undefined]);
});

test('an answer with nothing in it changes nothing', () => {
	assert.equal(dealAnswer('', plain('a')), undefined);
	assert.equal(dealAnswer('no marks at all', plain('a', 'b')), undefined);
	assert.equal(dealAnswer('<a i=9>x</a>', plain('a', 'b')), undefined);
});

test('entities', () => {
	assert.equal(decodeEntities('&#39;a&#x27; &quot;&nbsp;&amp;lt; &unknown; &#0;'), '\'a\' "\u00a0&lt; &unknown; &#0;');
});
