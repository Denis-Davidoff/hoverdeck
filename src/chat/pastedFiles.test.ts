import { test } from 'node:test';
import * as assert from 'node:assert';
import { fileSizeText, pastedFileLabel, pastedFileName, pastedImageType } from './pastedFiles.ts';

test('a pasted file name keeps only its leaf and safe characters', () => {
	assert.strictEqual(pastedFileName('../../etc/passwd'), 'passwd');
	assert.strictEqual(pastedFileName('C:\\Users\\me\\a<b>.txt'), 'a_b_.txt');
	assert.strictEqual(pastedFileName('...'), 'pasted-file');
});

test('a long pasted file name is cut by code point, never inside a surrogate pair', () => {
	const name = pastedFileName('😀' + 'a'.repeat(179) + '.png');
	assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(name));
	assert.strictEqual(Array.from(name).length, 180);
	const kept = pastedFileName('😀' + 'a'.repeat(175) + '.png');
	assert.ok(kept.startsWith('😀'));
});

test('only raster formats the agents take are image input', () => {
	assert.strictEqual(pastedImageType('a.png', 'image/png'), 'image/png');
	assert.strictEqual(pastedImageType('a.svg', 'image/svg+xml'), undefined);
	assert.strictEqual(pastedImageType('a.JPG', ''), 'image/jpeg');
});

test('a pasted file name fits a file system name with the host prefix', () => {
	const name = pastedFileName('漢'.repeat(300) + '.txt');
	assert.ok(Buffer.byteLength(name) <= 200);
	assert.ok(name.endsWith('漢.txt'));
});

test('a file size reads the way a file manager writes it', () => {
	assert.strictEqual(fileSizeText(812), '812 B');
	assert.strictEqual(fileSizeText(1024), '1 KB');
	assert.strictEqual(fileSizeText(4.25 * 1024), '4.3 KB');
	assert.strictEqual(fileSizeText(120 * 1024 * 1024), '120 MB');
	assert.strictEqual(fileSizeText(1.5 * 1024 ** 3), '1.5 GB');
	assert.strictEqual(fileSizeText(-1), '');
});

test('a pasted file badge names the file, then its size, whatever the name length', () => {
	assert.strictEqual(pastedFileLabel('report.pdf', 4.25 * 1024), 'report.pdf · 4.3 KB');
	assert.strictEqual(pastedFileLabel('notes.txt', 812), 'notes.txt · 812 B');
	assert.strictEqual(pastedFileLabel('x', Number.NaN), 'x');
	const long = pastedFileLabel('a'.repeat(170) + '.png', 3 * 1024 * 1024);
	assert.ok(long.length <= 120, `${long.length}`);
	assert.ok(long.endsWith('….png · 3 MB'), long);
	const emoji = pastedFileLabel('😀'.repeat(150), 10);
	assert.ok(Array.from(emoji).length <= 120 && emoji.endsWith('… · 10 B'), emoji);
	assert.ok(!/[\ud800-\udbff](?![\udc00-\udfff])/.test(emoji), 'no lone surrogate');
});
