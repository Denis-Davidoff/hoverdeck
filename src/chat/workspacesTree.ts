import * as vscode from 'vscode';
import type { ChatTabSummary } from './chatProtocol';
import type { ChatViewProvider } from './chatView';

/**
 * The Workspaces panel (asked for): a tree in VS Code's primary side bar of the side bar
 * chat's tabs, grouped by project — an "All workspaces" row first (every project), then each
 * project's folder at the same level, and that project's chats under each folder. Choosing a node filters the
 * chat's tab strip; choosing a chat brings it to the front. A project's row has a + for a new
 * chat in its folder and "Close All Chats" in its context menu, a chat's row an × to close it
 * (asking first while it works, in the chat). With one project the "All workspaces" row is left out.
 * What a chat is doing — thinking, waiting for an answer, agents at work, messages queued or
 * scheduled — is its row's icon and description.
 */
export const workspacesViewId = 'hoverdeck.chatWorkspaces';

type Node =
	| { readonly kind: 'root' }
	| { readonly kind: 'project'; readonly id: string; readonly name: string }
	| { readonly kind: 'tab'; readonly tab: ChatTabSummary };

const root: Node = { kind: 'root' };

/** A tab's project as the strip groups it (`projectOf` in `tabProjects.ts`). */
function projectOf(t: ChatTabSummary): { id: string; name: string } {
	return t.project ?? { id: '', name: vscode.l10n.t("No folder") };
}

function statusIcon(t: ChatTabSummary): vscode.ThemeIcon {
	switch (t.status) {
		case 'working': return new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('charts.green'));
		case 'waiting': return new vscode.ThemeIcon('bell-dot', new vscode.ThemeColor('charts.yellow'));
		case 'unread': return new vscode.ThemeIcon('check', new vscode.ThemeColor('charts.blue'));
		case 'failed': return new vscode.ThemeIcon('error', new vscode.ThemeColor('charts.orange'));
		default:
			if (t.scheduled) { return new vscode.ThemeIcon('clock', new vscode.ThemeColor('charts.purple')); }
			if (t.queued) { return new vscode.ThemeIcon('watch', new vscode.ThemeColor('charts.yellow')); }
			return new vscode.ThemeIcon('comment');
	}
}

/** One line of what the chat is doing, for the row's description and tooltip. */
function statusParts(t: ChatTabSummary): string[] {
	const parts: string[] = [];
	if (t.status === 'working') { parts.push(vscode.l10n.t("Thinking…")); }
	else if (t.status === 'waiting') { parts.push(vscode.l10n.t("Waiting for you")); }
	else if (t.status === 'unread') { parts.push(vscode.l10n.t("Done, unread")); }
	else if (t.status === 'failed') { parts.push(vscode.l10n.t("Failed")); }
	const agents = t.agents + (t.skillRuns ?? 0);
	if (agents) { parts.push(agents === 1 ? vscode.l10n.t("1 agent") : vscode.l10n.t("{0} agents", agents)); }
	const scheduled = t.scheduled ?? 0;
	const later = Math.max(0, t.queued - scheduled);
	if (later) { parts.push(vscode.l10n.t("{0} queued", later)); }
	if (scheduled) { parts.push(vscode.l10n.t("{0} scheduled", scheduled)); }
	return parts;
}

class WorkspacesTree implements vscode.TreeDataProvider<Node> {
	private readonly _onDidChange = new vscode.EventEmitter<Node | undefined>();
	public readonly onDidChangeTreeData = this._onDidChange.event;
	/** Project nodes kept by id, so a refresh keeps their identity (expansion, selection). */
	private readonly _projects = new Map<string, Node & { kind: 'project' }>();
	private readonly _tabs = new Map<string, Node & { kind: 'tab' }>();

	public constructor(private readonly _chat: ChatViewProvider) { }

	public refresh(): void {
		this._onDidChange.fire(undefined);
	}

	public dispose(): void {
		this._onDidChange.dispose();
	}

	private _groups(): { id: string; name: string; tabs: ChatTabSummary[] }[] {
		const groups = new Map<string, { id: string; name: string; tabs: ChatTabSummary[] }>();
		for (const t of this._chat.workspaceTabs.tabs) {
			const p = projectOf(t);
			const group = groups.get(p.id) ?? { id: p.id, name: p.name, tabs: [] };
			group.tabs.push(t);
			groups.set(p.id, group);
		}
		return [...groups.values()];
	}

	public tabNode(id: string): Node | undefined {
		return this._tabs.get(id);
	}

	public getChildren(node?: Node): Node[] {
		if (!node) {
			const groups = this._groups();
			// One project: "All workspaces" would say the same as its folder (asked for).
			return [...(groups.length > 1 ? [root] : []), ...groups.map(g => {
				const existing = this._projects.get(g.id);
				const next = existing && existing.name === g.name ? existing : { kind: 'project' as const, id: g.id, name: g.name };
				this._projects.set(g.id, next);
				return next;
			})];
		}
		if (node.kind === 'project') {
			return this._chat.workspaceTabs.tabs.filter(t => projectOf(t).id === node.id).map(tab => {
				const next = { kind: 'tab' as const, tab };
				this._tabs.set(tab.id, next);
				return next;
			});
		}
		return [];
	}

	public getParent(node: Node): Node | undefined {
		if (node.kind === 'tab') { return this._projects.get(projectOf(node.tab).id); }
		return undefined;
	}

	public getTreeItem(node: Node): vscode.TreeItem {
		const filter = this._chat.projectFilter;
		const tabs = this._chat.workspaceTabs.tabs;
		if (node.kind === 'root') {
			const item = new vscode.TreeItem(vscode.l10n.t("All workspaces"), vscode.TreeItemCollapsibleState.None);
			item.id = 'root';
			item.iconPath = new vscode.ThemeIcon(filter === undefined ? 'layers-active' : 'layers');
			item.description = [filter === undefined ? vscode.l10n.t("All") : '', tabs.length === 1 ? vscode.l10n.t("1 chat") : vscode.l10n.t("{0} chats", tabs.length)]
				.filter(Boolean).join(' · ');
			item.tooltip = vscode.l10n.t("Show the chats of every project");
			item.contextValue = 'hoverdeckWorkspaces';
			item.command = { command: 'hoverdeck.chat.workspaces.open', title: '', arguments: [node] };
			return item;
		}
		if (node.kind === 'project') {
			const own = tabs.filter(t => projectOf(t).id === node.id);
			const item = new vscode.TreeItem(node.name, vscode.TreeItemCollapsibleState.Expanded);
			item.id = `project:${node.id}`;
			const on = filter === node.id;
			const busy = own.some(t => t.status === 'working');
			const waits = own.some(t => t.status === 'waiting');
			item.iconPath = new vscode.ThemeIcon(on ? 'folder-active' : 'folder',
				waits ? new vscode.ThemeColor('charts.yellow') : busy ? new vscode.ThemeColor('charts.green') : undefined);
			const unread = own.filter(t => t.status === 'unread').length;
			// The folder's path after the title (asked for); working chats show their spinner below.
			const where = node.id ? this._chat.projectPath(node.id) : undefined;
			item.description = [where ?? '', on ? vscode.l10n.t("Shown") : '', String(own.length),
				unread ? vscode.l10n.t("{0} unread", unread) : ''].filter(Boolean).join(' · ');
			item.tooltip = [vscode.l10n.t("Show only {0}'s chats", node.name), where ?? ''].filter(Boolean).join('\n');
			item.contextValue = node.id ? 'hoverdeckProject' : 'hoverdeckProjectNoFolder';
			item.command = { command: 'hoverdeck.chat.workspaces.open', title: '', arguments: [node] };
			return item;
		}
		const t = node.tab;
		const item = new vscode.TreeItem(t.title, vscode.TreeItemCollapsibleState.None);
		item.id = `tab:${t.id}`;
		item.iconPath = statusIcon(t);
		const parts = statusParts(t);
		// The spinner says "thinking" on its own (asked for); the word stays in the tooltip.
		const shown = t.status === 'working' ? parts.slice(1) : parts;
		item.description = (t.id === this._chat.workspaceTabs.active ? '● ' : '') + (shown.length ? shown.join(' · ') : t.model ?? '');
		// Plain text: a title is the user's or a model's words, never Markdown to render.
		item.tooltip = [t.title, t.model, ...parts, t.pinned ? vscode.l10n.t("Pinned") : ''].filter(Boolean).join('\n');
		item.contextValue = 'hoverdeckChatTab';
		item.command = { command: 'hoverdeck.chat.workspaces.open', title: '', arguments: [node] };
		return item;
	}
}

/** Registers the panel and its commands; `revealChat` shows the side bar chat. */
export function registerWorkspacesTree(chat: ChatViewProvider, revealChat: () => Thenable<unknown>): vscode.Disposable {
	const tree = new WorkspacesTree(chat);
	const view = vscode.window.createTreeView(workspacesViewId, { treeDataProvider: tree, showCollapseAll: true });
	let lastActive: string | undefined;
	const sync = () => {
		tree.refresh();
		// The chat in front is the one selected here, as the strip shows it.
		const active = chat.workspaceTabs.active;
		if (active && active !== lastActive && view.visible) {
			lastActive = active;
			setTimeout(() => {
				const node = tree.tabNode(active);
				if (node) { view.reveal(node, { select: true, focus: false }).then(undefined, () => { /* not drawn yet */ }); }
			}, 50);
		}
	};
	const nodeOf = (arg: unknown): Node | undefined => arg && typeof arg === 'object' && 'kind' in arg ? arg as Node : undefined;
	return vscode.Disposable.from(
		tree, view,
		chat.onDidChangeWorkspaces(sync),
		view.onDidChangeVisibility(() => {
			if (!view.visible) { return; }
			lastActive = undefined;
			// Nothing posted yet (the chat not opened this session): ask for the tabs once.
			if (!chat.workspaceTabs.tabs.length) { chat.requestWorkspaces(); } else { sync(); }
		}),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.open', async (arg: unknown) => {
			const node = nodeOf(arg);
			if (!node) { return; }
			await revealChat();
			if (node.kind === 'root') { chat.setProjectFilter(undefined); }
			else if (node.kind === 'project') { chat.setProjectFilter(node.id); }
			else { lastActive = node.tab.id; chat.selectTabById(node.tab.id); }
		}),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.newChat', async (arg: unknown) => {
			const node = nodeOf(arg);
			await revealChat();
			if (node?.kind === 'project') { chat.newChatInProject(node.id); } else { await chat.newChat('here'); }
		}),
		// The title bar's and the "All workspaces" row's +: a new chat, no project of its own.
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.newChatHere', async () => {
			await revealChat();
			await chat.newChat('here');
		}),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.closeTab', async (arg: unknown) => {
			const node = nodeOf(arg);
			if (node?.kind !== 'tab') { return; }
			await revealChat();
			chat.askCloseTab(node.tab.id);
		}),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.closeProject', async (arg: unknown) => {
			const node = nodeOf(arg);
			if (node?.kind !== 'project') { return; }
			const ids = chat.workspaceTabs.tabs.filter(t => projectOf(t).id === node.id).map(t => t.id);
			if (!ids.length) { return; }
			await revealChat();
			chat.askCloseTabs(ids);
		}),
		vscode.commands.registerCommand('hoverdeck.chat.showWorkspaces', () => vscode.commands.executeCommand(`${workspacesViewId}.focus`)),
	);
}
