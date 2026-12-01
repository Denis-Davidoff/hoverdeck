import { test } from 'node:test';
import * as assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { absolutePaths, clipboardFilePaths, localCandidates, matchPastedFiles, pathsFromUriList } from './clipboardFilePaths.ts';

test('a uri-list gives the local file paths, decoded, and nothing else', () => {
	const list = '# copied\r\nfile:///Users/me/big%20file%20%C3%A9.bin\r\nfile://localhost/tmp/a.txt\nhttps://example.com/x\nfile://otherhost/share/b\nfile:///bad%00name\n\n';
	assert.deepStrictEqual(pathsFromUriList(list), ['/Users/me/big file é.bin', '/tmp/a.txt']);
});

test('only plain absolute paths are kept', () => {
	assert.deepStrictEqual(absolutePaths(['/a/b', 'relative', '', 3, '/x\0y', null]), ['/a/b']);
});

test('a pasted file matches the clipboard path of the same name and size, each path once', () => {
	const candidates = [
		{ path: '/a/report.pdf', size: 10 },
		{ path: '/b/report.pdf', size: 20 },
		{ path: '/c/movie.mov', size: 30 },
	];
	assert.deepStrictEqual(matchPastedFiles([
		{ name: 'report.pdf', size: 20 },
		{ name: 'movie.mov', size: 31 },
		{ name: 'movie.mov', size: 30 },
		{ name: 'movie.mov', size: 30 },
	], candidates), ['/b/report.pdf', undefined, '/c/movie.mov', undefined]);
});

test('a decomposed name from macOS matches the composed name a browser gives', () => {
	assert.deepStrictEqual(matchPastedFiles([{ name: 'caf\u00e9.txt', size: 1 }], [{ path: '/a/cafe\u0301.txt', size: 1 }]), ['/a/cafe\u0301.txt']);
});

test('a clipboard file the OS would not measure matches by name alone, still only when it is the one', () => {
	assert.deepStrictEqual(matchPastedFiles([{ name: 'a.mov', size: 9 }], [{ path: '/Documents/a.mov' }]), ['/Documents/a.mov']);
	assert.deepStrictEqual(matchPastedFiles([{ name: 'a.mov', size: 9 }], [{ path: '/x/a.mov' }, { path: '/y/a.mov', size: 9 }]), [undefined]);
});

test('a pasted name of unknown size matches the one clipboard file of that name', () => {
	assert.deepStrictEqual(matchPastedFiles([{ name: 'a.mov', size: -1 }], [{ path: '/x/a.mov', size: 4 }, { path: '/x/b.mov', size: 4 }]), ['/x/a.mov']);
});

test('two clipboard files that both fit are no match: which one is unknown', () => {
	const candidates = [{ path: '/a/x.bin', size: 5 }, { path: '/b/x.bin', size: 5 }];
	assert.deepStrictEqual(matchPastedFiles([{ name: 'x.bin', size: 5 }], candidates), [undefined]);
});

test('local candidates are the regular files that exist, with their sizes', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-clip-'));
	try {
		const file = path.join(dir, 'f.bin');
		fs.writeFileSync(file, Buffer.alloc(7));
		assert.deepStrictEqual(await localCandidates([file, dir, path.join(dir, 'gone')]), [{ path: file, size: 7 }]);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});

// The macOS reader against a pasteboard of its own, so the user's clipboard is left alone.
test('macOS: the file URLs on a pasteboard are read as paths', { skip: process.platform !== 'darwin' }, async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aib-clip-'));
	const board = `aib-test-${process.pid}`;
	try {
		const a = path.join(dir, 'big file é.bin');
		fs.writeFileSync(a, Buffer.alloc(3));
		const write = `ObjC.import('AppKit');
function run(argv) {
	var pb = $.NSPasteboard.pasteboardWithName(argv[0]);
	pb.clearContents;
	pb.writeObjects($(argv.slice(1).map(function (p) { return $.NSURL.fileURLWithPath(p); })));
	return 'ok';
}`;
		execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', write, board, a, '/etc/hosts']);
		const paths = await clipboardFilePaths(5000, board);
		assert.deepStrictEqual(paths.map(p => path.basename(p).normalize('NFC')), ['big file é'.normalize('NFC') + '.bin', 'hosts']);
	} finally {
		fs.rmSync(dir, { recursive: true, force: true });
	}
});
