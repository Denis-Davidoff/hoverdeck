/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import { test } from 'node:test';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
	chooseDownloadName, downloadFolderSetting, downloadTimeout, nameFromContentDisposition, nameFromUrl,
	numberedName, placeDownload, readDownloadPolicy, safeFileName,
} from './fileDownload.ts';

test('the policy defaults to ask', () => {
	assert.strictEqual(readDownloadPolicy('deny'), 'deny');
	assert.strictEqual(readDownloadPolicy('allow'), 'allow');
	assert.strictEqual(readDownloadPolicy('ask'), 'ask');
	assert.strictEqual(readDownloadPolicy(undefined), 'ask');
	assert.strictEqual(readDownloadPolicy('ALLOW'), 'ask');
	assert.strictEqual(readDownloadPolicy(true), 'ask');
});

test('a file name is one safe segment', () => {
	assert.strictEqual(safeFileName('report 2026.csv'), 'report 2026.csv');
	assert.strictEqual(safeFileName('../../.ssh/authorized_keys'), '_.._.ssh_authorized_keys');
	assert.strictEqual(safeFileName('..'), undefined);
	assert.strictEqual(safeFileName('.bashrc'), 'bashrc');
	assert.strictEqual(safeFileName('a\u0000b\nc.txt'), 'abc.txt');
	assert.strictEqual(safeFileName('C:\\Windows\\x.exe'), 'C__Windows_x.exe');
	assert.strictEqual(safeFileName('name.txt. . '), 'name.txt');
	assert.strictEqual(safeFileName('evil\u202eexe.txt'), 'evilexe.txt');
	assert.strictEqual(safeFileName('con.txt'), '_con.txt');
	assert.strictEqual(safeFileName('/'), undefined);
	assert.strictEqual(safeFileName('   '), undefined);
	assert.strictEqual(safeFileName(undefined), undefined);
	const long = safeFileName('a'.repeat(400) + '.pdf')!;
	assert.ok(long.length <= 180 && long.endsWith('.pdf'));
	const emoji = safeFileName('😀'.repeat(200))!;
	assert.ok(!/[\ud800-\udbff]$/.test(emoji));
});

test('names from an address and from Content-Disposition', () => {
	assert.strictEqual(nameFromUrl('https://x.example/files/Q3%20report.pdf?sig=1'), 'Q3 report.pdf');
	assert.strictEqual(nameFromUrl('https://x.example/'), undefined);
	assert.strictEqual(nameFromUrl('not a url'), undefined);
	assert.strictEqual(nameFromContentDisposition('attachment; filename="report 2026.csv"'), 'report 2026.csv');
	assert.strictEqual(nameFromContentDisposition('attachment; filename=plain.txt'), 'plain.txt');
	assert.strictEqual(nameFromContentDisposition('attachment; filename="a.txt"; filename*=UTF-8\'\'%D0%BE%D1%82%D1%87%D1%91%D1%82.txt'), 'отчёт.txt');
	assert.strictEqual(nameFromContentDisposition('attachment; filename="q\\"x.txt"'), 'q"x.txt');
	assert.strictEqual(nameFromContentDisposition('inline'), undefined);
	assert.strictEqual(nameFromContentDisposition(null), undefined);
});

test('the saved name: asked, else suggested, else the address', () => {
	assert.strictEqual(chooseDownloadName(undefined, 'report.csv', 'https://x/y.bin'), 'report.csv');
	assert.strictEqual(chooseDownloadName('june', 'report.csv', undefined), 'june.csv');
	assert.strictEqual(chooseDownloadName('june.xlsx', 'report.csv', undefined), 'june.xlsx');
	assert.strictEqual(chooseDownloadName('../june', undefined, 'https://x/a.pdf'), '_june.pdf');
	assert.strictEqual(chooseDownloadName(undefined, '', 'https://x/a.pdf'), 'a.pdf');
	assert.strictEqual(chooseDownloadName(undefined, undefined, 'https://x/'), 'download');
});

test('numbered names keep the extension', () => {
	assert.strictEqual(numberedName('a.csv', 0), 'a.csv');
	assert.strictEqual(numberedName('a.csv', 2), 'a (2).csv');
	assert.strictEqual(numberedName('README', 1), 'README (1)');
	assert.strictEqual(numberedName('a.tar.gz', 1), 'a.tar (1).gz');
});

test('timeouts are clamped', () => {
	assert.strictEqual(downloadTimeout(undefined), 120_000);
	assert.strictEqual(downloadTimeout(-5), 120_000);
	assert.strictEqual(downloadTimeout(10), 1_000);
	assert.strictEqual(downloadTimeout(10 ** 9), 600_000);
});

test('the folder setting', () => {
	assert.strictEqual(downloadFolderSetting('', '/home/u'), undefined);
	assert.strictEqual(downloadFolderSetting('  ', '/home/u'), undefined);
	assert.strictEqual(downloadFolderSetting(undefined, '/home/u'), undefined);
	assert.strictEqual(downloadFolderSetting('~/Downloads/agents', '/home/u'), path.join('/home/u', 'Downloads/agents'));
	assert.strictEqual(downloadFolderSetting('/data/dl/', '/home/u'), path.normalize('/data/dl/'));
	assert.throws(() => downloadFolderSetting('downloads', '/home/u'), /absolute/);
});

test('placing a download never replaces a file', async () => {
	const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hd-place-'));
	try {
		const staging = await fs.mkdtemp(path.join(dir, '.hoverdeck-download-'));
		await fs.writeFile(path.join(dir, 'a.csv'), 'old');
		await fs.writeFile(path.join(staging, 'guid1'), 'new');
		const placed = await placeDownload(path.join(staging, 'guid1'), dir, 'a.csv');
		assert.strictEqual(placed, path.join(dir, 'a (1).csv'));
		assert.strictEqual(await fs.readFile(path.join(dir, 'a.csv'), 'utf8'), 'old');
		assert.strictEqual(await fs.readFile(placed, 'utf8'), 'new');
		assert.deepStrictEqual(await fs.readdir(staging), []);
	} finally {
		await fs.rm(dir, { recursive: true, force: true });
	}
});
