import * as assert from 'node:assert';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { claudeApproval, codexApproval, extraRoots, mainRoot, outsideProject, projectRoots } from './agentProtocol.ts';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'roots-')));
const main = path.join(base, 'app');
const extra = path.join(base, 'lib');
const elsewhere = path.join(base, 'other');
for (const dir of [main, extra, elsewhere]) { fs.mkdirSync(dir); }

test('the project comes first, the folders beside it after', () => {
	assert.deepStrictEqual(projectRoots(undefined), []);
	assert.deepStrictEqual(projectRoots(main), [main]);
	assert.deepStrictEqual(projectRoots([main, extra]), [main, extra]);
	assert.strictEqual(mainRoot([main, extra]), main);
	assert.deepStrictEqual(extraRoots([main, extra]), [extra]);
	assert.deepStrictEqual(extraRoots(main), []);
});

test('a file in any of the conversation\'s folders is inside; one beside them is not', () => {
	const roots = [main, extra];
	assert.strictEqual(outsideProject(roots, path.join(main, 'a.ts')), false);
	assert.strictEqual(outsideProject(roots, path.join(extra, 'b.ts')), false);
	assert.strictEqual(outsideProject(roots, path.join(elsewhere, 'c.ts')), true);
	// A relative name is the working folder's, not the extra folder's.
	assert.strictEqual(outsideProject(roots, 'a.ts'), false);
	assert.strictEqual(outsideProject(roots, '../lib/b.ts'), false);
	assert.strictEqual(outsideProject(roots, '../other/c.ts'), true);
	assert.strictEqual(outsideProject([], path.join(main, 'a.ts')), true);
});

test('a symlink inside an extra folder leading out of every folder is outside', () => {
	fs.symlinkSync(elsewhere, path.join(extra, 'out'));
	assert.strictEqual(outsideProject([main, extra], path.join(extra, 'out', 'x')), true);
});

test('an edit in an extra folder is filed as "Files in the project"', () => {
	const roots = [main, extra];
	assert.strictEqual(claudeApproval('1', { tool_name: 'Edit', input: { file_path: path.join(extra, 'b.ts') } }, roots).what, 'edit');
	assert.strictEqual(claudeApproval('2', { tool_name: 'Edit', input: { file_path: path.join(elsewhere, 'c.ts') } }, roots).what, 'outside');
	assert.strictEqual(claudeApproval('3', { tool_name: 'Edit', input: { file_path: path.join(extra, 'b.ts') } }, main).what, 'outside');
	const patch = (file: string) => codexApproval('4', 'item/fileChange/requestApproval', { itemId: 'x' }, [file], roots)?.what;
	assert.strictEqual(patch(path.join(extra, 'b.ts')), 'edit');
	assert.strictEqual(patch(path.join(elsewhere, 'c.ts')), 'outside');
});
