import * as vscode from 'vscode';
import type { ChatTabSummary, TerminalTabSummary } from './chatProtocol';
import { ChatViewProvider } from './chatView';

/**
 * The Workspaces panel (asked for): a tree in VS Code's primary side bar of the side bar
 * chat's tabs, grouped by project — an "All workspaces" row first (every project), then each
 * project's folder at the same level, and that project's chats under each folder. Choosing a node filters the
 * chat's tab strip; choosing a chat brings it to the front. A project's row has a + for a new
 * chat in its folder and "Close All Chats" in its context menu, a chat's row an × to close it
 * (asking first while it works, in the chat). With one project the "All workspaces" row is left out.
 * What a chat is doing — thinking, waiting for an answer, agents at work, messages queued or
 * scheduled — is its row's icon and description. A pinned chat's title is drawn in the chart
 * yellow the strip pins with (a file decoration, the only way to colour a tree label), with 📌.
 * The strip's terminals are listed too: one pinned to a chat of this surface under that chat,
 * the others in a "Terminals" group after the projects. A conversation's own composer terminal
 * is never in the strip, so not here either.
 */
export const workspacesViewId = 'hoverdeck.chatWorkspaces';

type Node =
	| { readonly kind: 'root' }
	| { readonly kind: 'project'; readonly id: string; readonly name: string }
	| { readonly kind: 'tab'; readonly tab: ChatTabSummary }
	| { readonly kind: 'terminals' }
	| { readonly kind: 'terminal'; readonly terminal: TerminalTabSummary };

const root: Node = { kind: 'root' };
const terminalsGroup: Node = { kind: 'terminals' };

/** The URI a chat's row carries so the decoration provider can colour a pinned one. */
const decorationScheme = 'hoverdeck-workspaces';
const tabUri = (id: string) => vscode.Uri.from({ scheme: decorationScheme, path: `/tab/${encodeURIComponent(id)}` });

function terminalIcon(t: TerminalTabSummary): vscode.ThemeIcon {
	if (t.status === 'exited') { return new vscode.ThemeIcon('terminal', new vscode.ThemeColor('disabledForeground')); }
	if (t.unread) { return new vscode.ThemeIcon(t.agent ? 'hubot' : 'terminal', new vscode.ThemeColor('charts.blue')); }
	return new vscode.ThemeIcon(t.agent ? 'hubot' : 'terminal');
}

function terminalParts(t: TerminalTabSummary): string[] {
	const parts: string[] = [];
	if (t.status === 'exited') { parts.push(t.exitCode !== undefined ? vscode.l10n.t("Exited ({0})", t.exitCode) : vscode.l10n.t("Exited")); }
	else if (t.unread) { parts.push(vscode.l10n.t("New output")); }
	if (t.pinnedBy && t.pinMode === 'watch') { parts.push(vscode.l10n.t("Watch only")); }
	if (t.agentControl === 'paused') { parts.push(vscode.l10n.t("Agent paused")); }
	if (t.remote) { parts.push(vscode.l10n.t("Shared")); }
	return parts;
}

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
	private readonly _terminalNodes = new Map<string, Node & { kind: 'terminal' }>();

	/**
	 * The title bar's Collapse All / Expand All toggle. VS Code keeps a tree item's expansion by its id,
	 * so a toggle gives every id a new generation, and the items then open in the state asked for.
	 */
	private _collapsed = false;
	private _generation = 0;

	public constructor(private readonly _chat: ChatViewProvider) { }

	public get collapsed(): boolean { return this._collapsed; }

	public setCollapsed(collapsed: boolean): void {
		this._collapsed = collapsed;
		this._generation++;
		this.refresh();
	}

	private _id(id: string): string { return this._generation ? `${id}#${this._generation}` : id; }

	private _open(): vscode.TreeItemCollapsibleState {
		return this._collapsed ? vscode.TreeItemCollapsibleState.Collapsed : vscode.TreeItemCollapsibleState.Expanded;
	}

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

	/**
	 * The node of a chat or terminal, made from the summaries when the tree has not drawn it yet:
	 * a chat just created is revealed before VS Code asks for its project's children again.
	 */
	public tabNode(id: string): Node | undefined {
		const { tabs, terminals } = this._chat.workspaceTabs;
		const tab = tabs.find(t => t.id === id);
		if (tab) {
			const p = projectOf(tab);
			if (!this._projects.has(p.id)) { this._projects.set(p.id, { kind: 'project', id: p.id, name: p.name }); }
			const node = { kind: 'tab' as const, tab };
			this._tabs.set(id, node);
			return node;
		}
		const terminal = terminals.find(t => t.id === id);
		return terminal ? this._terminalNode(terminal) : undefined;
	}

	/** Terminals pinned to a chat of this surface go under it; the rest under "Terminals". */
	private _terminalsOf(tabId: string | undefined): readonly TerminalTabSummary[] {
		const { tabs, terminals } = this._chat.workspaceTabs;
		const own = (t: TerminalTabSummary) => !!t.pinnedBy && tabs.some(c => c.id === t.pinnedBy!.tabId);
		return terminals.filter(t => tabId === undefined ? !own(t) : own(t) && t.pinnedBy!.tabId === tabId);
	}

	private _terminalNode(terminal: TerminalTabSummary): Node {
		const next = { kind: 'terminal' as const, terminal };
		this._terminalNodes.set(terminal.id, next);
		return next;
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
			}), ...(this._terminalsOf(undefined).length ? [terminalsGroup] : [])];
		}
		if (node.kind === 'terminals') { return this._terminalsOf(undefined).map(t => this._terminalNode(t)); }
		if (node.kind === 'tab') { return this._terminalsOf(node.tab.id).map(t => this._terminalNode(t)); }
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
		if (node.kind === 'terminal') {
			const owner = node.terminal.pinnedBy?.tabId;
			return owner && this._tabs.has(owner) && this._terminalsOf(owner).some(t => t.id === node.terminal.id) ? this._tabs.get(owner) : terminalsGroup;
		}
		return undefined;
	}

	public getTreeItem(node: Node): vscode.TreeItem {
		const filter = this._chat.projectFilter;
		const tabs = this._chat.workspaceTabs.tabs;
		if (node.kind === 'root') {
			const item = new vscode.TreeItem(vscode.l10n.t("All workspaces"), vscode.TreeItemCollapsibleState.None);
			item.id = this._id('root');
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
			const item = new vscode.TreeItem(node.name, this._open());
			item.id = this._id(`project:${node.id}`);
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
		if (node.kind === 'terminals') {
			const count = this._terminalsOf(undefined).length;
			const item = new vscode.TreeItem(vscode.l10n.t("Terminals"), this._open());
			item.id = this._id('terminals');
			item.iconPath = new vscode.ThemeIcon('terminal');
			item.description = String(count);
			item.tooltip = vscode.l10n.t("Terminal tabs of the chat not pinned to a conversation");
			item.contextValue = 'hoverdeckTerminals';
			return item;
		}
		if (node.kind === 'terminal') {
			const t = node.terminal;
			const item = new vscode.TreeItem(t.name, vscode.TreeItemCollapsibleState.None);
			item.id = this._id(`terminal:${t.id}`);
			item.iconPath = terminalIcon(t);
			const parts = terminalParts(t);
			item.description = (t.id === this._chat.workspaceTabs.terminalFront ? '● ' : '') + parts.join(' · ');
			item.tooltip = [t.name, t.cwd, ...parts, t.pinnedBy ? vscode.l10n.t("Pinned to {0}", t.pinnedBy.title) : ''].filter(Boolean).join('\n');
			item.contextValue = 'hoverdeckTerminal';
			item.command = { command: 'hoverdeck.chat.workspaces.open', title: '', arguments: [node] };
			return item;
		}
		const t = node.tab;
		const hasTerminals = this._terminalsOf(t.id).length > 0;
		const item = new vscode.TreeItem(t.title, hasTerminals ? this._open() : vscode.TreeItemCollapsibleState.None);
		item.id = this._id(`tab:${t.id}`);
		// The decoration colours a pinned chat's title; the URI is only its key.
		item.resourceUri = tabUri(t.id);
		item.iconPath = statusIcon(t);
		const parts = statusParts(t);
		// The spinner says "thinking" on its own (asked for); the word stays in the tooltip.
		const shown = t.status === 'working' ? parts.slice(1) : parts;
		item.description = (t.id === this._chat.workspaceTabs.active ? '● ' : '') + (t.pinned ? '📌 ' : '') + (shown.length ? shown.join(' · ') : t.model ?? '');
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
	const view = vscode.window.createTreeView(workspacesViewId, { treeDataProvider: tree });
	const publishCollapsed = () => vscode.commands.executeCommand('setContext', 'hoverdeck.workspacesCollapsed', tree.collapsed);
	void publishCollapsed();
	let lastActive: string | undefined;
	// A pinned chat's title in the chart yellow the strip pins with.
	const decorationsChanged = new vscode.EventEmitter<vscode.Uri[] | undefined>();
	const decorations = vscode.window.registerFileDecorationProvider({
		onDidChangeFileDecorations: decorationsChanged.event,
		provideFileDecoration: (uri: vscode.Uri) => {
			if (uri.scheme !== decorationScheme || !uri.path.startsWith('/tab/')) { return undefined; }
			const id = decodeURIComponent(uri.path.slice('/tab/'.length));
			const tab = chat.workspaceTabs.tabs.find(t => t.id === id);
			return tab?.pinned ? { color: new vscode.ThemeColor('charts.yellow'), tooltip: vscode.l10n.t("Pinned") } : undefined;
		},
	});
	const sync = () => {
		tree.refresh();
		decorationsChanged.fire(undefined);
		// The chat (or terminal) in front is the one selected here, as the strip shows it.
		const active = chat.workspaceTabs.active ?? chat.workspaceTabs.terminalFront;
		if (active && active !== lastActive && view.visible) {
			lastActive = active;
			// A new chat's row may not be drawn on the first try: try again a moment later.
			const reveal = (tries: number) => setTimeout(() => {
				if (chat.workspaceTabs.active !== active && chat.workspaceTabs.terminalFront !== active) { return; }
				const node = tree.tabNode(active);
				if (!node) { return; }
				view.reveal(node, { select: true, focus: false }).then(undefined, () => { if (tries > 0) { reveal(tries - 1); } });
			}, tries === 2 ? 50 : 250);
			reveal(2);
		}
	};
	// The badge on the panel's activity bar icon: chats working now, every chat surface summed.
	const showThinking = () => {
		const n = ChatViewProvider.thinkingChats;
		view.badge = n ? { value: n, tooltip: n === 1 ? '1 chat is thinking' : `${n} chats are thinking` } : undefined;
	};
	showThinking();
	const nodeOf = (arg: unknown): Node | undefined => arg && typeof arg === 'object' && 'kind' in arg ? arg as Node : undefined;
	return vscode.Disposable.from(
		tree, view, decorations, decorationsChanged,
		chat.onDidChangeWorkspaces(sync),
		ChatViewProvider.onDidChangeThinking(showThinking),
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
			else if (node.kind === 'tab') { lastActive = node.tab.id; chat.selectTabById(node.tab.id); }
			else if (node.kind === 'terminal') { lastActive = node.terminal.id; chat.selectTerminalById(node.terminal.id); }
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
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.collapseAll', () => { tree.setCollapsed(true); void publishCollapsed(); }),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.expandAll', () => { tree.setCollapsed(false); void publishCollapsed(); }),
		vscode.commands.registerCommand('hoverdeck.chat.workspaces.closeTerminal', async (arg: unknown) => {
			const node = nodeOf(arg);
			if (node?.kind !== 'terminal') { return; }
			await chat.closeTerminalById(node.terminal.id);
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
