import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { promises as fs, readFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import { manualCommitMessage } from './gitCommit.ts';

/** `Commit in all repositories`: `_commitRepos` lifted out of chatView.ts and run against real repositories. */
function method(name: string, globals: Record<string, unknown>): (...args: any[]) => any {
	const source = readFileSync('src/chat/chatView.ts', 'utf8');
	const found = new RegExp(`(?:private |public )(?:async )?${name}\\([\\s\\S]*?\\n\\t\\}`).exec(source)?.[0];
	assert.ok(found, name);
	const code = transpileModule(`({ ${found.replace(/^(?:private|public) /, '')} })`, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText;
	return runInNewContext(code, globals)[name];
}

const git = execFileSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).trim().split('\n')[0].trim();
const run = (cwd: string, args: string[]) => execFileSync(git, ['-c', 'commit.gpgsign=false', '-c', 'user.name=T', '-c', 'user.email=t@example.invalid', ...args], { cwd, encoding: 'utf8' });

async function repos(): Promise<{ root: string; paths: string[]; done: () => Promise<void> }> {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-browser-commit-repos-'));
	const paths = ['api', 'web', 'docs'].map(n => path.join(root, n));
	for (const p of paths) {
		await fs.mkdir(p);
		run(p, ['init', '-b', 'main']);
		run(p, ['commit', '--allow-empty', '-m', 'base']);
	}
	return { root, paths, done: () => fs.rm(root, { recursive: true, force: true }) };
}

function host(root: string, paths: string[], commit: (folder: string, options: unknown) => boolean) {
	const tab = { id: 'tab-1' };
	const calls: { folder: string; scope: string; written?: string; options: unknown }[] = [];
	const posts: unknown[] = [];
	const notes: string[] = [];
	const self: Record<string, unknown> = {
		_tabs: [tab], _active: tab, _disposed: false,
		_gitCommitRepos: new Map(),
		_blocked: () => false,
		_workdir: () => root,
		_tabRepos: () => paths.map(p => ({ path: p, name: path.basename(p), kind: 'nested' })),
		_runWorkdirGit: async (_git: string, args: string[], cwd: string) => run(cwd, args),
		_commitWorkdir: async (folder: string, _tabId: string, scope: string, _push: boolean, written: string | undefined, options: unknown) => {
			calls.push({ folder, scope, written, options });
			return commit(folder, options);
		},
		_post() { posts.push(structuredClone([...(self._gitCommitRepos as Map<unknown, unknown>).values()][0])); },
		_clearCommitRepos() {},
		async _refreshWorkdirGit() {},
	};
	let uuid = 0;
	const commitRepos = method('_commitRepos', {
		gitBinary: async () => git, generateUuid: () => `id-${++uuid}`, path, manualCommitMessage,
		timedInformation: (text: string) => notes.push(text),
	});
	return { tab, calls, posts, notes, self, go: (written?: string) => commitRepos.call(self, tab.id, written) };
}

test('commits only the repositories that have changes, one at a time, and reports the result', async () => {
	const { root, paths, done } = await repos();
	try {
		await fs.writeFile(path.join(paths[0], 'a.txt'), 'a');
		await fs.writeFile(path.join(paths[2], 'b.txt'), 'b');
		const h = host(root, paths, () => true);
		await h.go();
		assert.deepEqual(h.calls.map(c => path.basename(c.folder)), ['api', 'docs']);
		assert.ok(h.calls.every(c => c.scope === 'all' && c.written === undefined && (c.options as { anyRepo: boolean; quiet: boolean }).anyRepo && (c.options as { quiet: boolean }).quiet));
		const last = (h.self._gitCommitRepos as Map<unknown, { phase: string; total: number; done: number; message: string }>).get(h.tab)!;
		assert.equal(last.phase, 'done');
		assert.equal(last.total, 2);
		assert.equal(last.done, 2);
		assert.deepEqual(h.notes, ['Committed in 2 repositories.']);
		assert.ok(h.posts.some(p => (p as { phase: string; current?: string }).phase === 'running' && (p as { current?: string }).current === 'docs'));
	} finally { await done(); }
});

test('a repository that fails is named and the rest still commit; a written message goes to every repository', async () => {
	const { root, paths, done } = await repos();
	try {
		for (const p of paths) { await fs.writeFile(path.join(p, 'x.txt'), 'x'); }
		const h = host(root, paths, folder => path.basename(folder) !== 'web');
		await h.go('fix: shared change');
		assert.equal(h.calls.length, 3);
		assert.ok(h.calls.every(c => c.written === 'fix: shared change'));
		const last = (h.self._gitCommitRepos as Map<unknown, { phase: string; message: string }>).get(h.tab)!;
		assert.equal(last.phase, 'error');
		assert.equal(last.message, 'Committed in 2 of 3 repositories. Not committed: web.');
	} finally { await done(); }
});

test('nothing to commit anywhere, a blank written message, or a single repository commit nothing', async () => {
	const { root, paths, done } = await repos();
	try {
		const clean = host(root, paths, () => true);
		await clean.go();
		assert.equal(clean.calls.length, 0);
		assert.equal((clean.self._gitCommitRepos as Map<unknown, { message: string }>).get(clean.tab)!.message, 'No repository has changes to commit.');
		await fs.writeFile(path.join(paths[0], 'a.txt'), 'a');
		const blank = host(root, paths, () => true);
		await blank.go('   ');
		assert.equal(blank.calls.length, 0);
		const one = host(root, paths.slice(0, 1), () => true);
		await one.go();
		assert.equal(one.calls.length, 0);
	} finally { await done(); }
});
