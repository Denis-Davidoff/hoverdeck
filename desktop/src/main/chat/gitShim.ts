// VS Code's Git extension (`vscode.git`) as far as the chat uses it, done with the system's own
// `git`: `toGitUri` and the documents it names (a file as the index or HEAD holds it, for the Git
// footer's diffs), and a repository's `push` and `fetch` (Publish, Push and Pull in the Branches
// window). The chat's wrapper is `src/chat/gitExtension.ts`; the shapes are `git.d.ts`, API 1.
//
// Credentials are the user's own: a credential helper (the macOS keychain's), an ssh agent. There
// is no askpass and git never prompts (`GIT_TERMINAL_PROMPT=0`), so a remote that needs a password
// nobody stored fails with git's words, which the chat shows. VS Code would ask through its GitHub
// sign-in; that is not here yet.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { gitBinary } from '../../../../src/core/gitBinary';
import * as vscode from './vscode';

/** What a git command answered, or a `GitError`-shaped failure the chat's wrapper can read. */
function runGit(args: readonly string[], cwd: string, timeoutMs = 120_000): Promise<string> {
	return gitBinary().then((git) => new Promise((resolve, reject) => {
		if (!git) {
			reject(Object.assign(new Error('Git is not installed.'), { gitErrorCode: 'NotAGitRepository' }));
			return;
		}
		execFile(git, ['-c', 'core.fsmonitor=false', ...args], {
			cwd,
			timeout: timeoutMs,
			maxBuffer: 64 * 1024 * 1024,
			encoding: 'utf8',
			env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never', LC_ALL: 'C' },
		}, (error, stdout, stderr) => {
			if (error) {
				reject(Object.assign(new Error(stderr.trim() || error.message), { stderr, gitErrorCode: errorCode(stderr) }));
			} else {
				resolve(stdout);
			}
		});
	}));
}

/** The `gitErrorCode` VS Code's extension would give, for the ones the chat names. */
function errorCode(stderr: string): string | undefined {
	if (/failed to push some refs|\[rejected\]|\[remote rejected\]/.test(stderr)) {
		return 'PushRejected';
	}
	if (/Authentication failed|could not read Username|could not read Password|terminal prompts disabled/i.test(stderr)) {
		return 'AuthenticationFailed';
	}
	if (/Permission denied|403/.test(stderr)) {
		return 'PermissionDenied';
	}
	if (/Could not resolve host|unable to access|Connection refused|Connection timed out|Could not read from remote repository/i.test(stderr)) {
		return 'RemoteConnectionError';
	}
	if (/No configured push destination|does not appear to be a git repository/.test(stderr)) {
		return 'NoRemoteRepositorySpecified';
	}
	return undefined;
}

/** The repository holding `path`: the nearest folder above it with a `.git` (a folder or a worktree's file). */
function rootOf(path: string): string | undefined {
	for (let at = path; ; at = dirname(at)) {
		if (existsSync(join(at, '.git'))) {
			return at;
		}
		if (dirname(at) === at) {
			return undefined;
		}
	}
}

class Repository {
	readonly rootUri: vscode.Uri;

	constructor(readonly root: string) {
		this.rootUri = vscode.Uri.file(root);
	}

	async push(remoteName?: string, branchName?: string, setUpstream = false): Promise<void> {
		const args = ['push', ...(setUpstream ? ['-u'] : []), ...(remoteName ? [remoteName] : []), ...(branchName ? [branchName] : [])];
		await runGit(args, this.root, 300_000);
	}

	async fetch(options?: { remote?: string; ref?: string }): Promise<void> {
		await runGit(['fetch', '--no-recurse-submodules', ...(options?.remote ? [options.remote] : ['--all']), ...(options?.remote && options.ref ? [options.ref] : [])], this.root, 300_000);
	}
}

/** The document a `git:` address names: `{ path, ref }` in its query, `''` being the index. */
async function gitDocument(uri: vscode.Uri): Promise<string> {
	const { path, ref } = JSON.parse(uri.query) as { path?: unknown; ref?: unknown };
	if (typeof path !== 'string' || typeof ref !== 'string' || ref.startsWith('-')) {
		throw new Error('This Git address cannot be read.');
	}
	const root = rootOf(path);
	if (!root) {
		throw new Error(`${path} is not in a Git repository.`);
	}
	const inside = relative(root, path).split(sep).join('/');
	try {
		return await runGit(['show', `${ref}:${inside}`], root, 30_000);
	} catch {
		// Not in that version (a file added since): an empty side, as VS Code shows it.
		return '';
	}
}

const api = {
	state: 'initialized' as const,
	onDidChangeState: () => new vscode.Disposable(() => {}),
	// `gitBinary` asks for the extension's own git first; empty sends it to its own search.
	git: { path: '' },
	get repositories(): Repository[] {
		const folder = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
		const root = folder ? rootOf(folder) : undefined;
		return root ? [new Repository(root)] : [];
	},
	getRepository(uri: vscode.Uri): Repository | null {
		const root = rootOf(uri.fsPath);
		return root ? new Repository(root) : null;
	},
	async openRepository(uri: vscode.Uri): Promise<Repository | null> {
		const root = rootOf(uri.fsPath);
		return root ? new Repository(root) : null;
	},
	toGitUri(uri: vscode.Uri, ref: string): vscode.Uri {
		return uri.with({ scheme: 'git', query: JSON.stringify({ path: uri.fsPath, ref }) }) as vscode.Uri;
	},
};

const exports = { enabled: true, getAPI: (version: number) => (version === 1 ? api : undefined) };

/** Installs the stand-in: `getExtension('vscode.git')` and the `git:` documents. Once per process. */
let installed = false;
export function installGitShim(): void {
	if (installed) {
		return;
	}
	installed = true;
	vscode.setStandInExtension('vscode.git', { id: 'vscode.git', isActive: true, exports, activate: async () => exports, packageJSON: { name: 'git', publisher: 'vscode' } });
	vscode.workspace.registerTextDocumentContentProvider('git', { provideTextDocumentContent: (uri: vscode.Uri) => gitDocument(uri) });
}
