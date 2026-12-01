import { test } from 'node:test';
import * as assert from 'node:assert';
import { markdownSegments } from './markdownMarks.ts';

/** The text of each segment with its classes, for readable assertions. */
function marks(text: string, fenced = false): string[] {
	return markdownSegments(text, fenced).map(s => `${text.slice(s.start, s.end)}|${s.classes.join(' ')}`);
}

test('segments cover the whole text, in order', () => {
	const text = '# Title\nsome `code` and **bold**\n> quote';
	const segments = markdownSegments(text);
	assert.strictEqual(segments[0].start, 0);
	assert.strictEqual(segments[segments.length - 1].end, text.length);
	for (let i = 1; i < segments.length; i++) { assert.strictEqual(segments[i].start, segments[i - 1].end); }
});

test('a heading marks its line and its # as syntax, by level', () => {
	assert.deepStrictEqual(marks('## Plan'), ['## |md-h md-h2 md-mark', 'Plan|md-h md-h2']);
	assert.deepStrictEqual(marks('#hashtag'), ['#hashtag|']);
	assert.deepStrictEqual(marks('####### seven'), ['####### seven|']);
});

test('a heading\'s closing # run is syntax; a # inside a word is not', () => {
	assert.deepStrictEqual(marks('## Plan ##  '), ['## |md-h md-h2 md-mark', 'Plan|md-h md-h2', ' ##  |md-h md-h2 md-mark']);
	assert.deepStrictEqual(marks('# C#'), ['# |md-h md-h1 md-mark', 'C#|md-h md-h1']);
	assert.deepStrictEqual(marks('# ##'), ['# |md-h md-h1 md-mark', '##|md-h md-h1']);
});

test('a heading with a long run of blanks is marked in linear time', () => {
	const started = performance.now();
	markdownSegments('# Title' + ' '.repeat(200_000));
	markdownSegments('# a' + '\t'.repeat(200_000) + 'b');
	assert.ok(performance.now() - started < 500, 'took too long');
});

test('inline code takes any backtick run and is closed by the same length', () => {
	assert.deepStrictEqual(marks('run `npm test` now'), ['run |', '`|md-code md-mark', 'npm test|md-code', '`|md-code md-mark', ' now|']);
	assert.deepStrictEqual(marks('``a ` b``'), ['``|md-code md-mark', 'a ` b|md-code', '``|md-code md-mark']);
	assert.deepStrictEqual(marks('an `open tick'), ['an `open tick|']);
});

test('emphasis is not looked for inside code', () => {
	assert.deepStrictEqual(marks('`**x**`'), ['`|md-code md-mark', '**x**|md-code', '`|md-code md-mark']);
});

test('bold, italic and strikethrough', () => {
	assert.deepStrictEqual(marks('**b**'), ['**|md-bold md-mark', 'b|md-bold', '**|md-bold md-mark']);
	assert.deepStrictEqual(marks('*i*'), ['*|md-italic md-mark', 'i|md-italic', '*|md-italic md-mark']);
	assert.deepStrictEqual(marks('~~s~~'), ['~~|md-strike md-mark', 's|md-strike', '~~|md-strike md-mark']);
});

test('a delimiter beside a space, or `_` inside a word, is text', () => {
	assert.deepStrictEqual(marks('2 * 3 * 4'), ['2 * 3 * 4|']);
	assert.deepStrictEqual(marks('snake_case_name'), ['snake_case_name|']);
	assert.deepStrictEqual(marks('a ** b'), ['a ** b|']);
});

test('a quote marks its line and its >', () => {
	assert.deepStrictEqual(marks('> said'), ['> |md-quote md-mark', 'said|md-quote']);
});

test('a fence marks every line to its closing fence, and nothing inside it is parsed', () => {
	assert.deepStrictEqual(marks('```js\n# not a heading\n```\nafter'), [
		'```js|md-fence md-mark', '\n|', '# not a heading|md-fence', '\n|', '```|md-fence md-mark', '\nafter|',
	]);
	assert.deepStrictEqual(marks('**x**', true), ['**x**|md-fence']);
});

test('a long run of delimiters with nothing to close them is quick', () => {
	const text = '*a '.repeat(1300);
	const started = Date.now();
	markdownSegments(text);
	assert.ok(Date.now() - started < 500);
});

test('a web address keeps its underscores and stars', () => {
	assert.deepStrictEqual(marks('see https://ex.com/_foo_/*x* now'), ['see https://ex.com/_foo_/*x* now|']);
});

test('the inline budget bounds a whole draft of pathological lines', () => {
	const text = Array.from({ length: 40 }, () => '*a '.repeat(1300)).join('\n');
	const started = Date.now();
	markdownSegments(text);
	assert.ok(Date.now() - started < 1000);
});

test('the sent prompt and the box share the fence rule', async () => {
	const { fenceOpen, fenceCloses } = await import('./markdownMarks.ts');
	assert.strictEqual(fenceOpen('```js``` is inline'), undefined);
	assert.strictEqual(fenceOpen('    ```'), undefined);
	assert.strictEqual(fenceOpen('```ts'), '```');
	assert.strictEqual(fenceCloses('```js', '```'), false);
	assert.strictEqual(fenceCloses('````', '```'), true);
});

test('text in quotation marks is marked with its marks, an apostrophe is not a quote', () => {
	assert.deepStrictEqual(marks('say "hi there" now'), ['say |', '"hi there"|md-quoted', ' now|']);
	assert.deepStrictEqual(marks('a"asdasd"'), ['a|', '"asdasd"|md-quoted']);
	assert.deepStrictEqual(marks("it's 'x' ok"), ["it's |", "'x'|md-quoted", ' ok|']);
	assert.deepStrictEqual(marks("don't won't"), ["don't won't|"]);
	assert.deepStrictEqual(marks('«цитата» и “quote”'), ['«цитата»|md-quoted', ' и |', '“quote”|md-quoted']);
	assert.deepStrictEqual(marks('`"code"`'), ['`|md-code md-mark', '"code"|md-code', '`|md-code md-mark']);
	assert.deepStrictEqual(marks('an " open quote'), ['an " open quote|']);
});

test('a line of unmatched quotation marks is quick', () => {
	const text = Array.from({ length: 10 }, () => '"a '.repeat(1300)).join('\n');
	const started = Date.now();
	markdownSegments(text);
	assert.ok(Date.now() - started < 1000);
});

test('list items are marked through the caller\'s rule, never inside a fence or a heading', () => {
	const rule = (lines: readonly string[], index: number) => {
		const m = /^( *)(\d+\.|-)\s+\S/.exec(lines[index]);
		return m ? { indent: m[1].length, marker: m[2].length, ordered: m[2] !== '-' } : undefined;
	};
	const list = (text: string) => markdownSegments(text, false, rule).map(s => `${text.slice(s.start, s.end)}|${s.classes.join(' ')}`);
	assert.deepStrictEqual(list('1. one'), ['1.|md-li md-li-marker md-li-ordered', ' one|md-li']);
	assert.deepStrictEqual(list('  - two'), ['  |', '-|md-li md-li-marker', ' two|md-li']);
	assert.deepStrictEqual(list('```\n1. no\n```'), ['```|md-fence md-mark', '\n|', '1. no|md-fence', '\n|', '```|md-fence md-mark']);
});
