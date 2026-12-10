import { promises as fs } from 'node:fs';
import * as path from 'node:path';

/** Git is injected so the same workflow can be exercised against temporary repositories. */
export type CommitGit = (args: readonly string[]) => Promise<string>;
export type CommitScope = 'smart' | 'staged' | 'all';

/** The first `limit` UTF-16 units, never ending inside a surrogate pair (written twice: `headUnits` in featureAi.ts, leaf rule). */
function headUnits(text: string, limit: number): string {
	if (text.length <= limit) { return text; }
	const end = /[\uD800-\uDBFF]/.test(text[limit - 1] ?? '') ? limit - 1 : limit;
	return text.slice(0, Math.max(0, end));
}

/** The last `limit` UTF-16 units, never starting inside a surrogate pair (written twice: `tailUnits` in featureAi.ts, leaf rule). */
function tailUnits(text: string, limit: number): string {
	if (text.length <= limit) { return text; }
	let start = text.length - limit;
	if (/[\uDC00-\uDFFF]/.test(text[start] ?? '')) { start++; }
	return text.slice(start);
}

export function commitContext(files: string, diff: string, history: string, branch = '', conversation = ''): string {
	const limit = 120_000;
	// The branch is where a task ID usually is (feature/ABC-123-…); it is data, like the rest.
	const branchLine = branch.trim() ? `Branch: ${branch.trim().split('\n')[0].slice(0, 200)}\n\n` : '';
	// The chat explains why; it goes before the diff so a long diff cannot push it out.
	// Its newest end is kept, where a reply's summary is, as the branch-name path does.
	const talk = conversation.trim() ? `Recent conversation (intent only; describe the diff):\n${tailUnits(conversation.trim(), 12_000)}\n\n` : '';
	const header = `${branchLine}${talk}Recent commit subjects (style and task IDs only):\n${headUnits(history, 2000)}\n\nStaged files:\n${headUnits(files, 20_000)}\n\nStaged diff:\n`;
	const room = limit - header.length - 80;
	return header + headUnits(diff, room) + (diff.length > room ? '\n[Diff truncated; summarize only the changes shown.]' : '');
}

/** The longest message the user may write by hand, in UTF-16 units. */
export const manualCommitMessageLimit = 20_000;

/**
 * A message the user wrote in the Commit window, as it will be committed:
 * line endings made `\n`, trailing spaces off each line, blank lines off both
 * ends. `undefined` for one that is empty, too long or holds a NUL (which
 * `git commit -m` cannot carry). Comment lines are kept: `--cleanup=verbatim`.
 */
export function manualCommitMessage(text: unknown): string | undefined {
	if (typeof text !== 'string' || text.length > manualCommitMessageLimit * 2 || text.includes('\0')) { return undefined; }
	const lines = text.replace(/\r\n?/g, '\n').split('\n').map(line => line.trimEnd());
	// Blank lines off both ends, without a backtracking pattern over a run of them.
	let start = 0, end = lines.length;
	while (start < end && !lines[start]) { start++; }
	while (end > start && !lines[end - 1]) { end--; }
	const message = lines.slice(start, end).join('\n');
	return message.trim() && message.length <= manualCommitMessageLimit ? message : undefined;
}

/** Unmerged status codes (`git status` porcelain v1): both sides changed or added the file. */
const textConflict = new Set(['UU', 'AA']);
/**
 * A line git writes to open or close a conflict (`<<<<<<< HEAD`, `>>>>>>> branch`); `=======` alone is also a Markdown heading.
 * `size` is the file's `conflict-marker-size` (7 unless set): git writes markers that long, shorter or longer, and a line
 * with at least that many is taken for one.
 */
function conflictMarker(size: number): RegExp {
	return new RegExp(`^(?:<{${size},}|>{${size},})(?: |\\r?$)`, 'm');
}

/** A `conflict-marker-size` attribute value as git reads it; 7 for anything else. */
function markerSize(value: string | undefined): number {
	const size = value && /^\d{1,4}$/.test(value) ? Number(value) : 0;
	return size > 0 ? size : 7;
}

/** One file of a merge in progress that is not settled, and why. */
export interface UnresolvedConflict { readonly path: string; readonly reason: 'markers' | 'binary' | 'deleted' | 'added' | 'unreadable' | 'oneSide' | 'notFile' }

/** `merge` attribute values under which git writes conflict markers into the file. */
const markingMerge = new Set(['unspecified', 'set', 'text', 'union']);

/**
 * The files of a merge (rebase, cherry-pick) still unmerged in the index, split into those the
 * user has finished — conflict markers gone from the working file — and the rest. Git counts a
 * conflict as resolved only once the file is staged, so a file fixed in the editor and never
 * `git add`-ed blocked the commit with "resolve conflicts" (reported). Only a text conflict both
 * sides changed (`UU`, `AA`) can be judged by its markers: a binary file holds one side with no
 * marker at all, and a file deleted on one side needs `git add` or `git rm`, a choice we do not make.
 */
export async function unmergedFiles(git: CommitGit, top: string): Promise<{ resolved: string[]; unresolved: UnresolvedConflict[] }> {
	const candidates: { readonly file: string; readonly text: string }[] = [];
	const unresolved: UnresolvedConflict[] = [];
	const records = (await git(['status', '--porcelain=v1', '-z', '--untracked-files=no'])).split('\0');
	for (let i = 0; i < records.length; i++) {
		const record = records[i];
		if (record.length < 4) { continue; }
		const code = record.slice(0, 2);
		if (record[0] === 'R' || record[0] === 'C') { i++; }
		if (!/^(?:DD|AU|UD|UA|DU|AA|UU)$/.test(code)) { continue; }
		const file = record.slice(3);
		if (!textConflict.has(code)) { unresolved.push({ path: file, reason: code.includes('D') ? 'deleted' : 'added' }); continue; }
		// A symlink conflict leaves no markers: the working tree holds one side's target.
		try { if (!(await fs.lstat(path.join(top, file))).isFile()) { unresolved.push({ path: file, reason: 'notFile' }); continue; } } catch { unresolved.push({ path: file, reason: 'unreadable' }); continue; }
		let data: Buffer;
		try { data = await fs.readFile(path.join(top, file)); } catch { unresolved.push({ path: file, reason: 'unreadable' }); continue; }
		if (data.subarray(0, 8000).includes(0)) { unresolved.push({ path: file, reason: 'binary' }); continue; }
		// A text file past V8's string limit (about 512 MB) throws on decoding; it cannot be judged.
		let text: string;
		try { text = data.toString('utf8'); } catch { unresolved.push({ path: file, reason: 'unreadable' }); continue; }
		candidates.push({ file, text });
	}
	const resolved: string[] = [];
	if (!candidates.length) {
		return { resolved, unresolved };
	}
	// A path whose `merge` attribute is unset (`-merge`), `binary` or a custom driver gets no
	// markers on a conflict: git leaves one side in the file. Read as "markers gone", it was
	// staged and committed, the other side lost without a word. Such a file stays the user's.
	// `conflict-marker-size` is read in the same call: markers shorter than 7 are git's too.
	const attrs = new Map<string, Map<string, string>>();
	for (let i = 0; i < candidates.length; i += 200) {
		const out = await git(['-C', top, 'check-attr', '-z', 'merge', 'conflict-marker-size', '--', ...candidates.slice(i, i + 200).map(c => c.file)]);
		const parts = out.split('\0');
		for (let j = 0; j + 2 < parts.length; j += 3) {
			const of = attrs.get(parts[j]) ?? new Map<string, string>();
			of.set(parts[j + 1], parts[j + 2]);
			attrs.set(parts[j], of);
		}
	}
	// With no `merge` attribute git uses `merge.default` when the user set one, which
	// `check-attr` still reports as `unspecified`: `binary` there keeps one side as well.
	let fallback: string | undefined;
	try { fallback = (await git(['-C', top, 'config', '--get', 'merge.default'])).trim() || undefined; } catch { fallback = undefined; }
	const marked: { readonly file: string; readonly text: string }[] = [];
	for (const candidate of candidates) {
		const of = attrs.get(candidate.file);
		let merge = of?.get('merge') ?? 'unspecified';
		if (merge === 'unspecified' && fallback) { merge = fallback; }
		if (!markingMerge.has(merge)) { unresolved.push({ path: candidate.file, reason: 'oneSide' }); continue; }
		if (conflictMarker(markerSize(of?.get('conflict-marker-size'))).test(candidate.text)) { unresolved.push({ path: candidate.file, reason: 'markers' }); continue; }
		marked.push(candidate);
	}
	// Git merges a file as binary — one side kept, no markers — when any of the three versions
	// is binary, not only the working file: ours text and theirs binary leaves our text there.
	const binary = await binaryInIndex(git, top, marked.map(c => c.file));
	for (const { file } of marked) {
		if (binary.has(file)) { unresolved.push({ path: file, reason: 'binary' }); } else { resolved.push(file); }
	}
	return { resolved, unresolved };
}

/**
 * The files among `files` whose unmerged versions in the index (base, ours, theirs) include a
 * binary one, as git's merge decides it: a NUL in the first 8000 bytes, the test `git diff`
 * applies to two blobs given without a path (no attributes, so content alone).
 */
async function binaryInIndex(git: CommitGit, top: string, files: readonly string[]): Promise<Set<string>> {
	const binary = new Set<string>();
	const stages = new Map<string, string[]>();
	for (let i = 0; i < files.length; i += 200) {
		const out = await git(['-C', top, '--literal-pathspecs', 'ls-files', '-u', '-z', '--', ...files.slice(i, i + 200)]);
		for (const record of out.split('\0')) {
			const tab = record.indexOf('\t');
			const meta = tab > 0 ? /^\d+ ([0-9a-f]{40}|[0-9a-f]{64}) [123]$/.exec(record.slice(0, tab)) : null;
			if (!meta) { continue; }
			const file = record.slice(tab + 1);
			stages.set(file, [...(stages.get(file) ?? []), meta[1]]);
		}
	}
	for (const [file, blobs] of stages) {
		for (const other of blobs.slice(1)) {
			const out = await git(['-C', top, 'diff', '--numstat', '--no-ext-diff', '--no-textconv', '--no-color', blobs[0], other]);
			if (out.startsWith('-\t-\t')) { binary.add(file); break; }
		}
	}
	return binary;
}

/** What the Commit window says about the files a merge still has to settle. */
export function conflictMessage(unresolved: readonly UnresolvedConflict[]): string {
	const why = { markers: 'conflict markers left', binary: 'binary — keep one version and stage it', deleted: 'deleted on one side — stage it or remove it with git rm', added: 'added on one side — stage it or remove it with git rm', unreadable: 'could not be read', oneSide: 'git kept one version without markers — check it and stage it yourself', notFile: 'not a regular file — pick a version and stage it yourself' };
	const shown = unresolved.slice(0, 5).map(c => `${c.path} (${why[c.reason]})`);
	const more = unresolved.length > shown.length ? `, and ${unresolved.length - shown.length} more` : '';
	return `Resolve merge conflicts before committing: ${shown.join(', ')}${more}.`;
}

/** Stages the conflicts the user has finished, or throws naming the ones left; nothing is staged if any are left. */
async function stageResolvedConflicts(git: CommitGit, top: string): Promise<void> {
	const { resolved, unresolved } = await unmergedFiles(git, top);
	if (unresolved.length) { throw new Error(conflictMessage(unresolved)); }
	// Literal pathspecs: a file named `:(glob)*` or `*.ts` is that file and nothing else.
	// Run from the top: `git status` names files from there, and a pathspec is read from
	// the current directory, so from a working folder below the root `a.txt` would stage
	// `sub/a.txt` — another file, perhaps with edits the user never staged.
	for (let i = 0; i < resolved.length; i += 200) {
		await git(['-C', top, '--literal-pathspecs', 'add', '--', ...resolved.slice(i, i + 200)]);
	}
}

/** Commit Staged, or stage all when the index is empty. Never include unstaged edits in a staged commit. */
export async function commitChanges(git: CommitGit, generate: (context: string) => Promise<string>, guard: () => void, phase: (phase: 'generating' | 'committing') => void, scope: CommitScope = 'smart', conversation = ''): Promise<{ message: string; hash: string }> {
	guard();
	const top = (await git(['rev-parse', '--show-toplevel'])).replace(/\r?\n$/, '');
	await stageResolvedConflicts(git, top);
	let files = await git(['diff', '--cached', '--no-relative', '--name-status', '--no-renames', '--no-ext-diff', '--no-textconv']);
	if (scope === 'all' || (!files && scope === 'smart')) {
		guard();
		await git(['add', '--all', '--', ':/']);
		files = await git(['diff', '--cached', '--no-relative', '--name-status', '--no-renames', '--no-ext-diff', '--no-textconv']);
	}
	if (!files.trim()) { throw new Error(scope === 'staged' ? 'No staged changes to commit.' : 'No changes to commit.'); }
	const tree = (await git(['write-tree'])).trim();
	const head = async () => {
		const ref = await git(['symbolic-ref', '--quiet', 'HEAD']).catch(() => '');
		const hash = await git(['rev-parse', '--verify', '--quiet', 'HEAD']).catch(() => '');
		return `${ref.trim()}\n${hash.trim()}`;
	};
	const originalHead = await head();
	const [diff, history, branch] = await Promise.all([
		git(['diff', '--cached', '--no-relative', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=3']),
		git(['log', '-5', '--format=%s']).catch(() => ''),
		git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => ''),
	]);
	guard();
	if ((await git(['write-tree'])).trim() !== tree) { throw new Error('The staged files changed while reading the diff. Press Commit again.'); }
	phase('generating');
	const message = await generate(commitContext(files, diff, history, branch, conversation));
	guard();
	if ((await git(['write-tree'])).trim() !== tree || await head() !== originalHead) {
		throw new Error('The staged files or branch changed while the message was being generated. Review the changes and press Commit again.');
	}
	guard();
	phase('committing');
	// Message is a single execFile argument, never a shell command. Git still runs its normal commit checks.
	await git(['commit', '--cleanup=verbatim', '-m', message]);
	const hash = (await git(['rev-parse', '--short', 'HEAD'])).trim();
	return { message, hash };
}
