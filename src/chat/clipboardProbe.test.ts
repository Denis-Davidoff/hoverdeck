import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { ClipboardProber, isLink, pngSize, readImage, readProbe, summarizeClipboard, type ClipboardProbe } from './clipboardProbe.ts';

const none: ClipboardProbe = { formats: [], files: [], image: false };

test('files copied from disk come first, even beside their name as text and their icon as an image', () => {
	const probe = { formats: ['public.file-url', 'public.tiff'], files: ['/a/report.pdf'], image: true };
	assert.deepEqual(summarizeClipboard('report.pdf', probe), { kind: 'files', label: 'Paste file', count: 1, names: ['report.pdf'], detail: 'report.pdf' });
	assert.equal(summarizeClipboard('', { ...probe, files: ['/a/src'] }, new Set(['/a/src']))?.label, 'Paste folder');
	assert.equal(summarizeClipboard('', { ...probe, files: ['/a/x', '/a/y'] })?.label, 'Paste 2 files');
	assert.equal(summarizeClipboard('', { ...probe, files: ['/a/x', '/a/src'] }, new Set(['/a/src']))?.label, 'Paste 2 items');
	const many = summarizeClipboard('', { ...probe, files: Array.from({ length: 12 }, (_, i) => `/f/${i}.txt`) });
	assert.equal(many?.names?.length, 8);
	assert.equal(many?.detail, '0.txt, 1.txt, 2.txt, +9');
});

test('an image is pasted when there is no text, or the text is only its address', () => {
	const probe = { formats: ['public.png'], files: [], image: true };
	assert.equal(summarizeClipboard('', probe)?.kind, 'image');
	assert.equal(summarizeClipboard('https://example.com/cat.png', probe)?.kind, 'image');
	assert.equal(summarizeClipboard('A1\tB1\nA2\tB2', probe)?.kind, 'text', 'a spreadsheet copies its cells and a picture of them');
});

test('text, a link, and nothing that can be pasted', () => {
	assert.deepEqual(summarizeClipboard('https://example.com/a?b=1', none), { kind: 'link', label: 'Paste link', detail: 'example.com' });
	assert.deepEqual(summarizeClipboard('one\ntwo', none), { kind: 'text', label: 'Paste text', detail: '7 characters · 2 lines' });
	assert.equal(summarizeClipboard('x', undefined)?.detail, '1 character', 'with the OS unreachable the text still counts');
	assert.equal(summarizeClipboard('   ', none), undefined);
	assert.equal(summarizeClipboard('', { formats: ['com.figma.private'], files: [], image: false }), undefined, 'no badge for formats nothing here can paste');
	assert.equal(summarizeClipboard('x'.repeat(11), none, new Set(), 10), undefined, 'text past the limit is not offered');
	assert.equal(isLink('see https://example.com'), false);
	assert.equal(isLink('javascript:alert(1)'), false);
	assert.equal(isLink('ftp://example.com'), false);
});

test('the helpers\u2019 answers are kept only where they have the shape asked for', () => {
	assert.deepEqual(readProbe('{"formats":["public.png",3],"files":["/a","rel",""],"image":true}'), { formats: ['public.png'], files: ['/a'], image: true });
	assert.deepEqual(readProbe('{"formats":"CF_DIB","files":"C:\\\\a.txt"}')?.formats, ['CF_DIB'], 'PowerShell writes a one-item array as a value');
	assert.equal(readProbe('nope'), undefined);
	assert.equal(readImage('{"width":2,"height":3,"base64":"iVBORw0KGgoAAAA="}')?.width, 2);
	assert.equal(readImage('{"width":2,"height":3,"base64":"R0lGODlh"}'), undefined, 'only a PNG');
	assert.equal(readImage('{"width":0,"height":3,"base64":"iVBORw0KGgo="}'), undefined);
	const png = Buffer.alloc(24);
	png.writeUInt32BE(0x89504e47, 0); png.write('IHDR', 12, 'latin1'); png.writeUInt32BE(640, 16); png.writeUInt32BE(480, 20);
	assert.deepEqual(pngSize(png), { width: 640, height: 480 });
	assert.equal(pngSize(Buffer.from('not a png at all, really not')), undefined);
});

test('the OS is asked again only when the text changed, a fresh look is due, or the answer is old', async () => {
	let now = 0;
	let asked = 0;
	const prober = new ClipboardProber(async () => { asked++; return none; }, () => now, 8000, 1000);
	await prober.get('a');
	await prober.get('a');
	assert.equal(asked, 1, 'a poll with the same text reuses the answer');
	now = 500;
	await prober.get('a', true);
	assert.equal(asked, 1, 'a fresh look within a second reuses it too');
	now = 1500;
	await prober.get('a', true);
	assert.equal(asked, 2);
	await prober.get('b');
	assert.equal(asked, 3, 'other text: the OS is asked');
	now = 9600;
	await prober.get('b');
	assert.equal(asked, 4, 'an old answer is renewed');
	await Promise.all([prober.get('c'), prober.get('d')]);
	assert.equal(asked, 5, 'one question at a time');
	prober.forget();
	await prober.get('d');
	assert.equal(asked, 6);
});
