import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { transpileModule, ModuleKind, ScriptTarget } from 'typescript';
import type { WorkdirGitStatus } from '../src/chat/chatProtocol.ts';
import { featureAgent } from '../src/chat/featureAi.ts';

class Node {
	children: (Node | string)[] = [];
	attrs: Record<string, string> = {};
	dataset: Record<string, string> = {};
	className = '';
	disabled = false;
	hidden = false;
	title = '';
	private text = '';
	private clickHandler: (() => void) | undefined;
	classList = { contains: (_name: string) => false, toggle: (_name: string, _on?: boolean) => {}, remove: (_name: string) => {} };
	set textContent(value: string) { this.text = value; this.children = []; }
	get textContent(): string { return this.text + this.children.map(n => typeof n === 'string' ? n : n.textContent).join(''); }
	append(...nodes: (Node | string)[]): void { this.children.push(...nodes); }
	replaceChildren(...nodes: (Node | string)[]): void { this.children = nodes; this.text = ''; }
	setAttribute(name: string, value: string): void { this.attrs[name] = value; }
	addEventListener(event: string, handler: () => void): void { if (event === 'click') { this.clickHandler = handler; } }
	click(): void { if (!this.disabled) { this.clickHandler?.(); } }
	focused = false;
	focus(): void { this.focused = true; }
}
function el(_tag: string, props: { class?: string; title?: string } = {}, ...children: (Node | string)[]): Node {
	const node = new Node(); node.className = props.class ?? ''; node.title = props.title ?? ''; node.append(...children); return node;
}
const button = (children: (Node | string)[], props: { class?: string; title?: string } = {}) => el('button', props, ...children);
function production(name: string, context: Record<string, unknown>): (...args: any[]) => void {
	const source = readFileSync(resolve('preview-src/chat.ts'), 'utf8');
	const body = new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(source)?.[0];
	assert.ok(body, name);
	return runInNewContext(transpileModule(`${body}\n${name};`, { compilerOptions: { module: ModuleKind.CommonJS, target: ScriptTarget.ES2022 } }).outputText, context);
}
function panel(staged: string[], unstaged: string[], available = true, manual?: string, extra: Record<string, unknown> = {}) {
	const actions: { kind: string; path?: string; staged?: boolean }[] = [];
	const files: WorkdirGitStatus = { staged: staged.map(path => ({ path, status: 'M' })), unstaged: unstaged.map(path => ({ path, status: 'M' })), changed: new Set([...staged, ...unstaged]).size, deleted: 0 };
	const list = new Node(), footer = new Node();
	const popup = new Node(); popup.classList.contains = () => true;
	const context = {
		gitFiles: files, gitStagedCount: new Node(), gitUnstagedCount: new Node(), gitChanged: new Node(), gitDeleted: new Node(),
		commitButton: new Node(), gitPopup: popup, gitPopupPressed: false, gitPopupShape: '', gitError: '', gitIndexPending: false, branchBusy: false,
		state: { activeTab: 'chat', workdir: {}, selection: { agent: 'codex', model: 'selected' }, agents: [{ id: 'codex', available, models: available ? [{ id: 'selected' }] : [] }], running: false },
		gitFolder: '/repo', gitPopupPinned: false,
		post: (message: { type: string; path: string; staged: boolean }) => actions.push({ kind: message.type, path: message.path, staged: message.staged }),
		readFeatureAiSettings: () => ({ commitMessage: { agent: 'auto', effort: 'medium' } }),
		featureAgent,
		gitFileIcon: () => new Node(),
		gitPopupError: new Node(), gitPopupList: list, gitPopupActions: footer, el, button, icon: () => new Node(),
		commitGitFiles: (scope: string, push?: boolean) => actions.push({ kind: push ? `${scope}+push` : scope }),
		changeGitFiles: (kind: string, path?: string) => actions.push({ kind, path }),
		gitMessage: Object.assign(new Node(), { value: manual ?? '' }), gitMessageBox: new Node(), gitManual: manual !== undefined,
		setGitManual: (on: boolean) => actions.push({ kind: on ? 'manual' : 'agent' }),
		gitRepoSummaries: [], branchState: undefined,
		gitFlow: undefined as unknown, codiconSpinner: () => new Node(), branchSearch: new Node(),
		gateButton: () => ({}),
		...extra,
	};
	(context as Record<string, unknown>).renderGitFlow = production('renderGitFlow', context);
	(context as Record<string, unknown>).renderCommitRepos = production('renderCommitRepos', Object.assign(context, { gitRepoHead: new Node(), gitOtherRepos: new Node(), repoSummary: () => undefined, repoLine: () => '' }));
	production('renderGitChanges', context)();
	return { context, actions, list, footer };
}
function nodes(node: Node, className: string): Node[] {
	return node.children.filter((child): child is Node => child instanceof Node && child.className === className);
}
/** Every button of the footer, row by row: each row is a commit and its Push. */
function footerButtons(footer: Node): Node[] {
	return nodes(footer, 'git-changes-row').flatMap(row => row.children.filter((child): child is Node => child instanceof Node));
}

test('mixed changes offer Commit staged and Commit all, each with a Push on its right', () => {
	const { footer, actions } = panel(['staged.txt'], ['unstaged.txt']);
	const choices = footerButtons(footer);
	assert.deepEqual(choices.map(c => c.textContent), ['Commit staged1', 'Push', 'Commit all2', 'Push']);
	for (const choice of choices) { choice.click(); }
	assert.deepEqual(actions, [{ kind: 'staged' }, { kind: 'staged+push' }, { kind: 'all' }, { kind: 'all+push' }]);
});

test('only staged changes offer Commit staged and its Push', () => {
	const { footer } = panel(['staged.txt'], []);
	assert.deepEqual(footerButtons(footer).map(c => c.textContent), ['Commit staged1', 'Push']);
});

test('an empty index offers staging all first and does not start a commit', () => {
	const { footer, actions } = panel([], ['unstaged.txt']);
	assert.match(footer.textContent, /Nothing staged/);
	const choices = footerButtons(footer);
	assert.equal(choices.length, 1); assert.equal(choices[0].textContent, 'Stage all files');
	choices[0].click();
	assert.deepEqual(actions, [{ kind: 'stage', path: undefined }]);
});

test('each group and each file has the correct stage or unstage action', () => {
	const { list, actions } = panel(['staged.txt'], ['unstaged.txt']);
	for (const group of nodes(list, 'git-changes-group')) { (group.children[1] as Node).click(); }
	for (const row of nodes(list, 'git-changes-file')) { (row.children.at(-1) as Node).click(); }
	assert.deepEqual(actions, [
		{ kind: 'unstage', path: undefined }, { kind: 'stage', path: undefined },
		{ kind: 'unstage', path: 'staged.txt' }, { kind: 'stage', path: 'unstaged.txt' },
	]);
});

test('clicking the file opens the correct diff without staging or unstaging', () => {
	const { list, actions } = panel(['same.txt'], ['same.txt']);
	for (const row of nodes(list, 'git-changes-file')) { (row.children[1] as Node).click(); }
	assert.deepEqual(actions, [
		{ kind: 'openGitDiff', path: 'same.txt', staged: true },
		{ kind: 'openGitDiff', path: 'same.txt', staged: false },
	]);
});

test('model unavailability explains commit restrictions while staging remains usable', () => {
	const { footer, list, actions } = panel(['staged.txt'], ['unstaged.txt'], false);
	assert.match(footer.textContent, /Choose an available agent/);
	assert.equal(footerButtons(footer).every(choice => choice.disabled), true);
	const unstaged = nodes(list, 'git-changes-file')[1];
	(unstaged.children.at(-1) as Node).click();
	assert.deepEqual(actions, [{ kind: 'stage', path: 'unstaged.txt' }]);
});

test('the combined trigger remains accessible with staged files while the chat is running or a model is unavailable', () => {
	const context: Record<string, any> = {
		gitFolder: '/repo', gitStatus: new Node(), commitButton: new Node(), commitIcon: new Node(), branchButton: new Node(),
		renderGitChanges() {}, workdirButton: new Node(), workdirMode: new Node(), workdirLocationText: new Node(),
		workdirLocation: new Node(), workdirSummary: new Node(), workdirFooter: new Node(), workdirPopup: new Node(),
		commitNotice: new Node(), commitNoticeText: new Node(), commitNoticeBody: new Node(), commitFix: new Node(),
		gitManualSent: undefined, gitManual: false, gitMessage: { value: '' },
		syncGithubFolder() {}, renderRepoButton() {}, repoSwitching: false, gitFlow: undefined,
	};
	context.followGitFlow = production('followGitFlow', context);
	context.commitButton.disabled = true;
	production('renderWorkdir', context)({
		workdir: { current: { path: '/repo' }, workspace: [{ path: '/repo' }], references: [] },
		agents: [], selection: {}, running: true,
	});
	assert.equal(context.commitButton.disabled, false);
	assert.equal(context.commitButton.title, 'Git changes and commit');
	const render = production('renderWorkdir', context);
	for (const phase of ['done', 'error']) {
		render({
			workdir: { current: { path: '/repo' }, workspace: [{ path: '/repo' }], references: [], commit: { id: 'job', phase, message: 'Commit result' } },
			agents: [], selection: {}, running: false,
		});
		assert.equal(context.commitNotice.hidden, phase !== 'error');
	}
	// The reason is shown without its "Commit failed:" prefix (the card has its own title),
	// and no model is offered to fix a missing connection.
	render({
		workdir: { current: { path: '/repo' }, workspace: [{ path: '/repo' }], references: [], commit: { id: 'job', phase: 'error', message: 'Commit failed: hook refused', network: false } },
		agents: [], selection: {}, running: false,
	});
	assert.equal(context.commitNoticeText.textContent, 'hook refused');
	assert.equal(context.commitFix.hidden, false);
	render({
		workdir: { current: { path: '/repo' }, workspace: [{ path: '/repo' }], references: [], commit: { id: 'job', phase: 'error', message: 'Commit failed: offline', network: true } },
		agents: [], selection: {}, running: false,
	});
	assert.equal(context.commitFix.hidden, true);
});

test('a message written by hand needs no agent, only text, and the footer switches between the two', () => {
	// The agent's message: the footer offers "Write message".
	const agent = panel(['a.txt'], []);
	const toggle = (footer: Node) => footer.children.flatMap(c => c instanceof Node ? c.children : []).find((c): c is Node => c instanceof Node && c.className.includes('git-message-toggle'));
	assert.equal(toggle(agent.footer)?.textContent, 'Write message');
	toggle(agent.footer)!.click();
	assert.deepEqual(agent.actions, [{ kind: 'manual' }]);
	// No agent available, an empty message: Commit waits for text.
	const empty = panel(['a.txt'], [], false, '  ');
	assert.ok(footerButtons(empty.footer).every(b => b.disabled));
	assert.equal(footerButtons(empty.footer)[0].title, 'Write a commit message first');
	assert.equal(empty.context.gitMessageBox.hidden, false);
	// With text, Commit and Push work although no agent is available.
	const written = panel(['a.txt'], [], false, 'fix: typo');
	assert.ok(footerButtons(written.footer).every(b => !b.disabled));
	assert.match(footerButtons(written.footer)[0].title, /your message/);
	assert.ok(!written.footer.textContent.includes('Choose model'));
	toggle(written.footer)!.click();
	assert.deepEqual(written.actions, [{ kind: 'agent' }]);
});

/** The flow card after a commit, with the branch as the host reports it then. */
function flowCard(phase: 'committing' | 'pushing' | 'committed' | 'pushed', branch: Record<string, unknown>) {
	const footer = new Node();
	const opened: string[] = [];
	const context: Record<string, unknown> = {
		gitFlow: { folder: '/repo', push: false, phase, seen: true, focus: true }, gitFolder: '/repo', branchState: branch, branchBusy: false,
		state: { workdir: { commit: phase === 'committing' ? { id: 'x', phase: 'generating', message: 'Generating commit message…' } : undefined } },
		gitPopupActions: footer, gitPopup: new Node(), branchSearch: new Node(), publishRemoteChoice: undefined,
		el, button, icon: () => new Node(), codiconSpinner: () => new Node(),
		composerTabShown: () => false, post: (m: { url: string }) => opened.push(m.url),
		pushFromGitFlow: (action: string) => opened.push(action), endGitFlow: () => {},
	};
	context.pullRequestAction = production('pullRequestAction', context);
	production('renderGitFlow', context)();
	const card = footer.children[0] as Node;
	const row = card ? nodes(card, 'git-changes-row')[0] : undefined;
	return { card, buttons: (row?.children ?? []) as Node[], opened };
}

test('a commit in progress shows its progress, and nothing to press', () => {
	const { card, buttons } = flowCard('committing', { current: 'feat' });
	assert.match(card.textContent, /Generating commit message/);
	assert.equal(buttons.length, 0);
});

test('after a commit the next step is Push, focused, beside Create PR in the same style', () => {
	const { card, buttons, opened } = flowCard('committed', { current: 'feat', upstream: { remote: 'origin', branch: 'feat', ahead: 1, behind: 0 }, remotes: [{ name: 'origin' }], pullRequest: 'https://github.com/o/r/pull/new/feat' });
	assert.match(card.textContent, /Committed on feat/);
	assert.deepEqual(buttons.map(b => b.textContent), ['Push1', 'Create PR']);
	assert.equal(buttons[0].className, 'git-changes-commit primary');
	assert.equal(buttons[1].className, 'git-changes-commit push');
	assert.ok(buttons[0].focused);
	for (const b of buttons) { b.click(); }
	assert.deepEqual(opened, ['push', 'https://github.com/o/r/pull/new/feat']);
});

test('an unpublished branch offers Publish after a commit', () => {
	const { buttons } = flowCard('committed', { current: 'feat', remotes: [{ name: 'origin' }] });
	assert.deepEqual(buttons.map(b => b.textContent), ['Publish branch']);
});

test('after the push, Create PR is the one next step', () => {
	const { card, buttons } = flowCard('pushed', { current: 'feat', upstream: { remote: 'origin', branch: 'feat', ahead: 0, behind: 0 }, remotes: [{ name: 'origin' }], pullRequest: 'https://github.com/o/r/pull/new/feat' });
	assert.match(card.textContent, /Pushed to origin\/feat/);
	assert.deepEqual(buttons.map(b => b.textContent), ['Create PR']);
	assert.equal(buttons[0].className, 'git-changes-commit primary');
});

/** Three repositories, two with changes: the run's button commits in both. */
const several = (commitRepos?: unknown) => ({
	state: { activeTab: 'chat', workdir: { repos: ['/w/api', '/w/web', '/w/docs'].map(path => ({ path, name: path.slice(3), kind: 'nested' })), ...(commitRepos ? { commitRepos } : {}) }, selection: { agent: 'codex', model: 'selected' }, agents: [{ id: 'codex', available: true, models: [{ id: 'selected' }] }], running: false },
	gitRepoSummaries: [{ path: '/w/api', ahead: 0, behind: 0, changes: 2 }, { path: '/w/web', ahead: 0, behind: 0, changes: 0 }, { path: '/w/docs', ahead: 0, behind: 0, changes: 1 }],
	gitFolder: '/w/api', repoLabel: () => 'repo',
});

test('with several repositories, Commit in N repositories posts one request for the tab', () => {
	const posted: unknown[] = [];
	const { footer, context } = panel(['a.txt'], [], true, undefined, several());
	(context as Record<string, unknown>).post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
	const all = footerButtons(footer).find(b => b.className.includes('git-commit-repos'));
	assert.ok(all);
	assert.equal(all.textContent, 'Commit in 2 repositories');
	all.click();
	assert.deepEqual(posted, [{ type: 'gitCommitRepos', tabId: 'chat' }]);
});

test('the run is offered from a clean repository too, and a written message goes along', () => {
	const posted: unknown[] = [];
	const { footer, context } = panel([], [], true, 'chore: bump', several());
	(context as Record<string, unknown>).post = (message: unknown) => posted.push(JSON.parse(JSON.stringify(message)));
	const all = footerButtons(footer).find(b => b.className.includes('git-commit-repos'))!;
	all.click();
	assert.deepEqual(posted, [{ type: 'gitCommitRepos', tabId: 'chat', message: 'chore: bump' }]);
});

test('while the run goes, its progress replaces every commit button', () => {
	const { footer } = panel(['a.txt'], [], true, undefined, several({ id: 'r', phase: 'running', total: 2, done: 1, current: 'docs', message: 'Committing in docs…' }));
	assert.match(footer.textContent, /Committing in docs… \(2 of 2\)/);
	assert.ok(footerButtons(footer).every(b => b.disabled || !b.className.includes('git-changes-commit')));
	assert.ok(!footerButtons(footer).some(b => b.className.includes('git-commit-repos')));
});

test('one repository, or none with changes elsewhere, shows no such button', () => {
	const one = panel(['a.txt'], []);
	assert.ok(!footerButtons(one.footer).some(b => b.className.includes('git-commit-repos')));
	const clean = { ...several(), gitRepoSummaries: [{ path: '/w/api', ahead: 0, behind: 0, changes: 0 }] };
	const none = panel([], [], true, undefined, clean);
	assert.ok(!footerButtons(none.footer).some(b => b.className.includes('git-commit-repos')));
});
