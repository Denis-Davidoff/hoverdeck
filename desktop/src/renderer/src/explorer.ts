// The Explorer: the open folder as a tree in the sidebar. Folders are listed when they are
// first opened and listed again when main reports a change on disk; which folders were open
// is kept per folder, so the tree comes back as it was left.
import type { DirEntry, WorkspaceState } from '../../shared/api';
import { fileIcon } from './fileIcons';
import { codicon } from './iconTab';
import { keys, openMenu, type MenuEntry } from './menu';
import { isTextKind, opensInViewer, viewerKind, viewName, type OpenMode } from './viewers/kinds';

interface Node {
	readonly rel: string;
	readonly name: string;
	readonly kind: 'file' | 'dir';
	readonly link?: boolean;
	readonly depth: number;
	children?: Node[];
	error?: string;
}

export interface ExplorerActions {
	/** Opens a file the way it opens by default, or as text / in its viewer. */
	openFile(rel: string, mode?: OpenMode): void;
	newTerminal(cwd: string): void;
	/** The file picked with Select for Compare, if any; Compare with Selected diffs against it. */
	compareSelection(): string | undefined;
	selectForCompare(rel: string): void;
	compare(left: string, right: string): void;
}

const expandedKey = (folder: string): string => `hoverdeck.explorer.expanded:${folder}`;

export class Explorer {
	readonly element = document.createElement('div');
	private readonly header = document.createElement('div');
	private readonly title = document.createElement('span');
	private readonly tree = document.createElement('div');
	private readonly empty = document.createElement('div');
	private state: WorkspaceState = { recent: [], projects: [] };
	private root: Node | undefined;
	private expanded = new Set<string>();
	private rows: Node[] = [];
	private active = 0;
	private selected: string | undefined;
	/** Bumped when another folder opens, so a listing of the previous one is dropped. */
	private generation = 0;

	constructor(private readonly actions: ExplorerActions) {
		this.element.className = 'explorer';
		this.header.className = 'explorer-header';
		this.title.className = 'explorer-title';
		const tools = document.createElement('div');
		tools.className = 'explorer-tools';
		tools.append(
			this.tool('terminal', 'New Terminal in Folder', () => this.state.folder && this.actions.newTerminal(this.state.folder)),
			this.tool('refresh', 'Refresh Explorer', () => void this.refresh(true)),
			this.tool('collapse-all', 'Collapse Folders', () => this.collapseAll()),
		);
		this.header.append(this.title, tools);
		this.tree.className = 'explorer-tree';
		this.tree.tabIndex = 0;
		this.tree.setAttribute('role', 'tree');
		this.tree.setAttribute('aria-label', 'Files');
		this.tree.addEventListener('keydown', (event) => this.key(event));
		this.tree.addEventListener('focus', () => this.renderActive());
		this.empty.className = 'explorer-empty';
		this.element.append(this.header, this.tree, this.empty);
		window.hoverdeck.workspace.onFilesChanged((dirs) => void this.changed(dirs));
	}

	private tool(icon: string, label: string, run: () => void): HTMLButtonElement {
		const button = document.createElement('button');
		button.className = 'explorer-tool';
		button.title = label;
		button.setAttribute('aria-label', label);
		button.append(codicon(icon));
		button.addEventListener('click', run);
		return button;
	}

	focus(): void {
		if (this.state.folder) {
			this.tree.focus();
		} else {
			this.empty.querySelector('button')?.focus();
		}
	}

	setState(state: WorkspaceState): void {
		const changed = state.folder !== this.state.folder;
		this.state = state;
		this.title.textContent = state.name ?? 'No Folder Open';
		this.tree.hidden = !state.folder;
		this.empty.hidden = !!state.folder;
		this.header.querySelectorAll('button').forEach((b) => (b.disabled = !state.folder));
		this.renderEmpty();
		if (changed) {
			this.generation++;
			this.root = state.folder ? { rel: '', name: state.name ?? '', kind: 'dir', depth: -1 } : undefined;
			this.expanded = new Set(state.folder ? readExpanded(state.folder) : []);
			this.selected = undefined;
			this.active = 0;
			this.rows = [];
			this.tree.replaceChildren();
			void this.refresh(false);
		}
	}

	private renderEmpty(): void {
		const text = document.createElement('p');
		text.textContent = 'No folder is open.';
		const open = document.createElement('button');
		open.className = 'primary-button accent';
		open.textContent = 'Open Folder…';
		open.addEventListener('click', () => void window.hoverdeck.workspace.choose());
		const parts: HTMLElement[] = [text, open];
		if (this.state.recent.length) {
			const heading = document.createElement('p');
			heading.className = 'explorer-recent-heading';
			heading.textContent = 'Recent';
			const list = document.createElement('ul');
			list.className = 'explorer-recent';
			for (const folder of this.state.recent) {
				const item = document.createElement('li');
				const link = document.createElement('button');
				link.className = 'explorer-recent-item';
				link.title = folder;
				link.append(codicon('folder'), document.createTextNode(` ${folder.split(/[\\/]/).pop() ?? folder}`));
				link.addEventListener('click', () => void window.hoverdeck.workspace.open(folder));
				item.append(link);
				list.append(item);
			}
			parts.push(heading, list);
		}
		this.empty.replaceChildren(...parts);
	}

	/** Lists the folder and every open folder under it again. */
	private async refresh(all: boolean): Promise<void> {
		if (!this.root) {
			return;
		}
		const generation = this.generation;
		const load = async (node: Node): Promise<void> => {
			if (node.rel !== '' && !this.expanded.has(node.rel)) {
				if (all) {
					node.children = undefined;
				}
				return;
			}
			await this.load(node);
			await Promise.all((node.children ?? []).filter((c) => c.kind === 'dir').map(load));
		};
		await load(this.root);
		if (generation === this.generation) {
			this.render();
		}
	}

	private async load(node: Node): Promise<void> {
		const listing = await window.hoverdeck.workspace.list(node.rel);
		if (typeof listing === 'string') {
			node.error = listing;
			node.children = [];
			return;
		}
		node.error = undefined;
		const previous = new Map((node.children ?? []).map((c) => [c.name, c]));
		node.children = listing.map((entry: DirEntry) => {
			const old = previous.get(entry.name);
			// A folder keeps what was loaded under it; it is listed again below if open.
			return old && old.kind === entry.kind ? old : { rel: node.rel ? `${node.rel}/${entry.name}` : entry.name, name: entry.name, kind: entry.kind, link: entry.link, depth: node.depth + 1 };
		});
	}

	private async changed(dirs: string[]): Promise<void> {
		if (!this.root) {
			return;
		}
		const generation = this.generation;
		for (const rel of dirs) {
			const node = this.find(rel);
			if (node && (node === this.root || this.expanded.has(node.rel))) {
				await this.load(node);
			}
		}
		if (generation === this.generation) {
			this.render();
		}
	}

	private find(rel: string): Node | undefined {
		let node = this.root;
		for (const part of rel.split('/').filter(Boolean)) {
			node = node?.children?.find((c) => c.name === part);
		}
		return node;
	}

	private async toggle(node: Node, open = !this.expanded.has(node.rel)): Promise<void> {
		if (node.kind !== 'dir' || open === this.expanded.has(node.rel)) {
			return;
		}
		if (open) {
			this.expanded.add(node.rel);
			if (!node.children) {
				await this.load(node);
			}
		} else {
			this.expanded.delete(node.rel);
		}
		this.saveExpanded();
		this.render();
	}

	private collapseAll(): void {
		this.expanded.clear();
		this.saveExpanded();
		this.render();
	}

	private saveExpanded(): void {
		if (this.state.folder) {
			localStorage.setItem(expandedKey(this.state.folder), JSON.stringify([...this.expanded].slice(0, 500)));
		}
	}

	/** Shows `rel` in the tree: its folders opened, the row selected and scrolled to. */
	async reveal(rel: string): Promise<void> {
		const parts = rel.split('/');
		for (let i = 1; i < parts.length; i++) {
			const dir = parts.slice(0, i).join('/');
			const node = this.find(dir);
			if (node) {
				await this.toggle(node, true);
			}
		}
		this.selected = rel;
		this.active = Math.max(0, this.rows.findIndex((r) => r.rel === rel));
		this.render();
		this.tree.querySelector('.explorer-row.active')?.scrollIntoView({ block: 'nearest' });
	}

	private flatten(): Node[] {
		const out: Node[] = [];
		const walk = (node: Node): void => {
			for (const child of node.children ?? []) {
				out.push(child);
				if (child.kind === 'dir' && this.expanded.has(child.rel)) {
					walk(child);
				}
			}
		};
		if (this.root) {
			walk(this.root);
		}
		return out;
	}

	private render(): void {
		const keep = this.rows[this.active]?.rel;
		this.rows = this.flatten();
		if (keep !== undefined) {
			const index = this.rows.findIndex((r) => r.rel === keep);
			this.active = index >= 0 ? index : Math.min(this.active, this.rows.length - 1);
		}
		const scroll = this.tree.scrollTop;
		const items = this.rows.map((node, index) => this.row(node, index));
		if (this.root?.error) {
			const error = document.createElement('div');
			error.className = 'explorer-error';
			error.textContent = this.root.error;
			items.unshift(error);
		} else if (this.root?.children && this.root.children.length === 0) {
			const none = document.createElement('div');
			none.className = 'explorer-error';
			none.textContent = 'This folder is empty.';
			items.unshift(none);
		}
		this.tree.replaceChildren(...items);
		this.tree.scrollTop = scroll;
		this.renderActive();
	}

	private row(node: Node, index: number): HTMLElement {
		const row = document.createElement('div');
		row.className = 'explorer-row';
		row.id = `explorer-row-${index}`;
		row.setAttribute('role', 'treeitem');
		row.setAttribute('aria-level', String(node.depth + 1));
		row.setAttribute('aria-selected', String(node.rel === this.selected));
		row.classList.toggle('selected', node.rel === this.selected);
		row.title = node.rel + (node.link ? ' (link)' : '');
		const open = this.expanded.has(node.rel);
		if (node.kind === 'dir') {
			row.setAttribute('aria-expanded', String(open));
		}
		row.style.paddingLeft = `${8 + node.depth * 12}px`;
		const twisty = document.createElement('span');
		twisty.className = 'explorer-twisty';
		if (node.kind === 'dir') {
			twisty.append(codicon(open ? 'chevron-down' : 'chevron-right'));
		}
		const { icon, tint } = fileIcon(node.name, node.kind, open);
		const glyph = codicon(icon, 'file-icon');
		if (tint) {
			glyph.dataset.tint = tint;
		}
		const name = document.createElement('span');
		name.className = 'explorer-name';
		name.textContent = node.name;
		row.append(twisty, glyph, name);
		if (node.link) {
			row.append(codicon('link', 'explorer-link'));
		}
		if (node.error) {
			row.classList.add('failed');
			row.title = node.error;
		}
		row.addEventListener('mousedown', (event) => {
			if (event.button === 0) {
				this.active = index;
				this.renderActive();
			}
		});
		row.addEventListener('click', () => this.activate(node));
		row.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			this.active = index;
			this.renderActive();
			openMenu({ x: event.clientX, y: event.clientY }, this.menuFor(node), node.name);
		});
		return row;
	}

	private activate(node: Node): void {
		this.selected = node.rel;
		if (node.kind === 'dir') {
			void this.toggle(node);
		} else {
			this.render();
			this.actions.openFile(node.rel);
		}
	}

	private menuFor(node: Node): MenuEntry[] {
		const copy = async (relative: boolean): Promise<void> => {
			const text = relative ? node.rel : await window.hoverdeck.workspace.absolute(node.rel);
			if (text) {
				window.hoverdeck.clipboard.writeText(text);
			}
		};
		return [
			...(node.kind === 'file' ? [{ label: 'Open', icon: 'go-to-file', run: () => this.actions.openFile(node.rel) }] : []),
			// The other way to open it: a picture or a table as text, Markdown or JSON in its view.
			...(node.kind === 'file' && viewerKind(node.rel) && isTextKind(node.rel)
				? [opensInViewer(node.rel)
					? { label: 'Open in Editor', icon: 'file-code', run: () => this.actions.openFile(node.rel, 'editor') }
					: { label: `Open ${viewName(node.rel)}`, icon: 'open-preview', run: () => this.actions.openFile(node.rel, 'viewer') }]
				: []),
			...(node.kind === 'file' ? [{ label: 'Open with Default Application', icon: 'link-external', run: () => void window.hoverdeck.workspace.openDefault(node.rel) }] : []),
			...(node.kind === 'file'
				? (() => {
					const selected = this.actions.compareSelection();
					return [
						'separator' as const,
						{ label: 'Select for Compare', icon: 'diff', run: () => this.actions.selectForCompare(node.rel) },
						...(selected && selected !== node.rel
							? [{ label: `Compare with ${selected.slice(selected.lastIndexOf('/') + 1)}`, icon: 'diff-multiple', run: () => this.actions.compare(selected, node.rel) }]
							: []),
					];
				})()
				: []),
			...(node.kind === 'dir'
				? [{
					label: 'Open in Terminal',
					icon: 'terminal',
					run: () => void window.hoverdeck.workspace.absolute(node.rel).then((path) => path && this.actions.newTerminal(path)),
				}]
				: []),
			'separator',
			{ label: keys('Reveal in Finder', 'Reveal in File Manager'), icon: 'folder-opened', run: () => window.hoverdeck.workspace.reveal(node.rel) },
			{ label: 'Copy Path', run: () => void copy(false) },
			{ label: 'Copy Relative Path', run: () => void copy(true) },
		];
	}

	private renderActive(): void {
		const rows = this.tree.querySelectorAll<HTMLElement>('.explorer-row');
		rows.forEach((row, i) => row.classList.toggle('active', i === this.active && document.activeElement === this.tree));
		const current = rows[this.active];
		if (current) {
			this.tree.setAttribute('aria-activedescendant', current.id);
		} else {
			this.tree.removeAttribute('aria-activedescendant');
		}
	}

	private key(event: KeyboardEvent): void {
		const node = this.rows[this.active];
		const move = (index: number): void => {
			this.active = Math.max(0, Math.min(this.rows.length - 1, index));
			this.renderActive();
			this.tree.querySelector('.explorer-row.active')?.scrollIntoView({ block: 'nearest' });
		};
		switch (event.key) {
			case 'ArrowDown':
				move(this.active + 1);
				break;
			case 'ArrowUp':
				move(this.active - 1);
				break;
			case 'Home':
				move(0);
				break;
			case 'End':
				move(this.rows.length - 1);
				break;
			case 'ArrowRight':
				if (node?.kind === 'dir') {
					if (this.expanded.has(node.rel)) {
						move(this.active + 1);
					} else {
						void this.toggle(node, true);
					}
				}
				break;
			case 'ArrowLeft':
				if (node?.kind === 'dir' && this.expanded.has(node.rel)) {
					void this.toggle(node, false);
				} else if (node) {
					// To the folder it is in.
					const parent = node.rel.includes('/') ? node.rel.slice(0, node.rel.lastIndexOf('/')) : undefined;
					if (parent !== undefined) {
						move(this.rows.findIndex((r) => r.rel === parent));
					}
				}
				break;
			case 'Enter':
			case ' ':
				if (node) {
					this.activate(node);
				}
				break;
			default:
				return;
		}
		event.preventDefault();
	}
}

function readExpanded(folder: string): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(expandedKey(folder)) ?? '[]') as unknown;
		return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}
