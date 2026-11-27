// The open projects, at the left of the window's title bar: one chip per project folder, the one
// in front lit. It is the window's choice of project — the Explorer, the editor layout and the
// chat all follow it — so the chat draws no project bar of its own (`projectsInTitle`).
//
// Each chip carries what the chat says of the project's conversations: how many are at work, how
// many finished unseen, one waiting for an answer, one that failed. Its colour is the folder
// colour the chat would have given it (`projectColors`, chosen in main and kept with the projects).
//
// A chip is dragged to change the order, out of the window to open the project in a window of
// its own, or onto another window's title bar to move it there; its context menu does the same.
//
// Before the chips, the left panel's toggle (⌘B), pressed while the panel is shown.
import type { ChatProjectMarks, ProjectDrag, ProjectTarget, WorkspaceState } from '../../shared/api';
import { codicon } from './iconTab';
import { keys, openMenu, type MenuEntry } from './menu';

export interface ProjectBarHost {
	/** Brings an open project to the front (unsaved editors settled first). */
	open(path: string): void;
	/** Takes a project out of the window. */
	close(path: string): void;
	/** Open Folder… as a new project. */
	add(): void;
	/** Moves a project to another window, or to a new one (at a point of the screen, if given). */
	move(path: string, target: ProjectTarget): void;
	/** A chip is being dragged: the pages hide their native views, which would take the drag. */
	dragStarted(): void;
	/** Shows or hides the left panel (the sidebar), as ⌘B does. */
	toggleSidebar(): void;
}

/** What a dragged chip carries: the folder and the window it is dragged out of. */
export const projectMime = 'application/x-hoverdeck-project';

interface DraggedProject {
	readonly folder: string;
	readonly key: string;
}

function readDragged(text: string): DraggedProject | undefined {
	try {
		const value = JSON.parse(text) as Partial<DraggedProject>;
		return typeof value.folder === 'string' && typeof value.key === 'string' ? { folder: value.folder, key: value.key } : undefined;
	} catch {
		return undefined;
	}
}

/** The chat's palette (`.pc-0` … `.pc-11` in media/chat.css), as hues. */
const hues = [4, 28, 48, 84, 135, 168, 190, 212, 236, 262, 290, 324];

export class ProjectBar {
	readonly element = document.createElement('div');
	private readonly list = document.createElement('div');
	private readonly addButton = document.createElement('button');
	private readonly sidebarButton = document.createElement('button');
	private state: WorkspaceState = { recent: [], projects: [] };
	private marks = new Map<string, ChatProjectMarks>();
	private shape = '';
	/** The chip being dragged out of this window, while it is. */
	private dragged: string | undefined;
	/** Where a drop would go: before this chip, or at the end. */
	private readonly dropMark = document.createElement('div');
	/** A chip being dragged in any window, as main tells every window (`dragProject`). */
	private external: ProjectDrag | null = null;

	constructor(private readonly host: ProjectBarHost) {
		this.element.className = 'project-tabs';
		this.list.className = 'project-tabs-list';
		this.list.setAttribute('role', 'tablist');
		this.list.setAttribute('aria-label', 'Open projects');
		this.addButton.className = 'project-tabs-add';
		this.addButton.title = 'Open Folder…';
		this.addButton.setAttribute('aria-label', 'Open Folder');
		this.addButton.append(codicon('add'));
		this.addButton.addEventListener('click', () => this.host.add());
		this.sidebarButton.className = 'project-tabs-sidebar';
		this.sidebarButton.title = `Toggle Sidebar (${keys('⌘B', 'Ctrl+B')})`;
		this.sidebarButton.setAttribute('aria-label', 'Toggle Sidebar');
		this.sidebarButton.append(codicon('layout-sidebar-left'));
		this.sidebarButton.addEventListener('click', () => this.host.toggleSidebar());
		const pressed = (): void => {
			this.sidebarButton.setAttribute('aria-pressed', String(!document.body.classList.contains('sidebar-hidden')));
		};
		pressed();
		new MutationObserver(pressed).observe(document.body, { attributes: true, attributeFilter: ['class'] });
		this.element.append(this.sidebarButton, this.list, this.addButton);
		this.list.addEventListener('keydown', (event) => this.key(event));
		this.dropMark.className = 'project-tabs-drop';
		this.element.addEventListener('dragover', (event) => this.dragOver(event));
		this.element.addEventListener('dragleave', (event) => {
			if (!this.element.contains(event.relatedTarget as Node | null)) {
				this.dropMark.remove();
				this.element.classList.remove('drop-target');
			}
		});
		// While a chip is dragged anywhere, the whole strip takes drops (`body.project-dragging`):
		// the rest of the title bar is the system's handle for moving the window, which gets no drag
		// events, so a chip from another window could otherwise only land on a chip.
		window.hoverdeck.workspace.onProjectDrag((drag) => {
			this.external = drag;
			document.body.classList.toggle('project-dragging', !!drag);
			if (!drag) {
				this.dropMark.remove();
				this.element.classList.remove('drop-target');
			}
		});
		this.element.addEventListener('drop', (event) => this.drop(event));
		window.hoverdeck.chat.onAction((action) => {
			if (action.kind === 'projects') {
				this.marks = new Map(action.marks.map((m) => [m.id, m]));
				this.render();
			}
		});
	}

	update(state: WorkspaceState): void {
		this.state = state;
		document.body.classList.toggle('has-projects', state.projects.length > 0);
		this.render();
	}

	private render(): void {
		const projects = this.state.projects;
		const shape = JSON.stringify([this.state.folder, projects, projects.map((p) => this.marks.get(p.id))]);
		if (shape === this.shape) {
			return;
		}
		this.shape = shape;
		const focused = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.project-tab')?.dataset.path;
		// Two folders of one name are told apart by their parent.
		const names = new Map<string, number>();
		for (const p of projects) {
			names.set(p.name, (names.get(p.name) ?? 0) + 1);
		}
		const chips = projects.map((project) => this.chip(project, (names.get(project.name) ?? 0) > 1));
		this.list.replaceChildren(...chips);
		if (focused) {
			this.list.querySelector<HTMLElement>(`.project-tab[data-path="${CSS.escape(focused)}"]`)?.focus();
		}
		this.list.querySelector('.project-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
	}

	private chip(project: WorkspaceState['projects'][number], ambiguous: boolean): HTMLElement {
		const active = project.path === this.state.folder;
		const chip = document.createElement('div');
		chip.className = `project-tab${active ? ' active' : ''}`;
		chip.dataset.path = project.path;
		chip.dataset.id = project.id;
		chip.tabIndex = active ? 0 : -1;
		chip.setAttribute('role', 'tab');
		chip.setAttribute('aria-selected', String(active));
		const folder = codicon('folder');
		folder.classList.add('project-tab-icon');
		folder.style.color = `hsl(${hues[project.color % hues.length]} 70% 62%)`;
		const name = document.createElement('span');
		name.className = 'project-tab-name';
		name.textContent = ambiguous ? `${project.name} — ${parentName(project.path)}` : project.name;
		chip.append(folder, name);
		const marks = this.marks.get(project.id);
		const tip = [project.path];
		if (marks) {
			if (marks.waiting) {
				chip.append(mark('waiting', '', 'waiting for an answer'));
				tip.push('waiting for your answer');
			}
			if (marks.working) {
				chip.append(mark('working', String(marks.working), `${marks.working} at work`));
				tip.push(`${marks.working} at work`);
			}
			if (marks.unread) {
				chip.append(mark('unread', String(marks.unread), `${marks.unread} finished, not read yet`));
				tip.push(`${marks.unread} unread`);
			}
			if (marks.failed) {
				chip.append(mark('failed', '', 'ended in an error'));
				tip.push('an error');
			}
		}
		chip.title = tip.join(' · ');
		const close = document.createElement('button');
		close.className = 'project-tab-close';
		close.tabIndex = -1;
		close.title = `Close ${project.name}`;
		close.setAttribute('aria-label', close.title);
		close.append(codicon('close'));
		close.addEventListener('click', (event) => {
			event.stopPropagation();
			this.host.close(project.path);
		});
		chip.append(close);
		chip.addEventListener('click', () => {
			if (!active) {
				this.host.open(project.path);
			}
		});
		chip.addEventListener('auxclick', (event) => {
			if (event.button === 1) {
				event.preventDefault();
				this.host.close(project.path);
			}
		});
		chip.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			void this.showMenu(project.path, project.name, event.clientX, event.clientY, event.button !== 2);
		});
		chip.draggable = true;
		chip.addEventListener('dragstart', (event) => {
			if (!event.dataTransfer) {
				return;
			}
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData(projectMime, JSON.stringify({ folder: project.path, key: this.state.key ?? 'main' } satisfies DraggedProject));
			event.dataTransfer.setData('text/plain', project.path);
			this.dragged = project.path;
			chip.classList.add('dragging');
			this.host.dragStarted();
			window.hoverdeck.workspace.dragProject(project.path);
		});
		chip.addEventListener('dragend', (event) => {
			chip.classList.remove('dragging');
			this.dropMark.remove();
			window.hoverdeck.workspace.dragProject(null);
			const path = this.dragged;
			this.dragged = undefined;
			// Dropped nowhere that took it, outside this window: the project gets a window of its own
			// there. A drop on another window's title bar is that window's (`drop`), and answers `move`.
			if (path && event.dataTransfer?.dropEffect === 'none' && this.outside(event.screenX, event.screenY)) {
				this.host.move(path, { kind: 'new', x: event.screenX, y: event.screenY });
			}
		});
		return chip;
	}

	/** Whether a point of the screen is outside this window (a drag let go of over the desktop). */
	private outside(x: number, y: number): boolean {
		if (x === 0 && y === 0) {
			// No position for the end of the drag: nothing to place a window at.
			return false;
		}
		return x < window.screenX || x > window.screenX + window.outerWidth || y < window.screenY || y > window.screenY + window.outerHeight;
	}

	/** The chip a drop at `x` would go before, `undefined` for the end of the list. */
	private dropBefore(x: number): HTMLElement | undefined {
		for (const chip of this.list.querySelectorAll<HTMLElement>('.project-tab')) {
			const box = chip.getBoundingClientRect();
			if (x < box.left + box.width / 2) {
				return chip;
			}
		}
		return undefined;
	}

	/** Whether a drag is a project chip's: by its data, or by main's word when the data is not readable here. */
	private isProjectDrag(event: DragEvent): boolean {
		return !!event.dataTransfer && (event.dataTransfer.types.includes(projectMime) || !!this.external);
	}

	private dragOver(event: DragEvent): void {
		if (!this.isProjectDrag(event)) {
			return;
		}
		event.preventDefault();
		event.dataTransfer!.dropEffect = 'move';
		// Another window's chip: the strip is lit as the place it would go.
		const foreign = this.external ? this.external.key !== (this.state.key ?? 'main') : false;
		this.element.classList.toggle('drop-target', foreign);
		const before = this.dropBefore(event.clientX);
		if (before) {
			this.list.insertBefore(this.dropMark, before);
		} else {
			this.list.append(this.dropMark);
		}
	}

	private drop(event: DragEvent): void {
		const dragged = readDragged(event.dataTransfer?.getData(projectMime) ?? '') ?? (this.external ? { ...this.external } : undefined);
		this.dropMark.remove();
		this.element.classList.remove('drop-target');
		if (!dragged) {
			return;
		}
		event.preventDefault();
		const own = this.state.key ?? 'main';
		const paths = this.state.projects.map((p) => p.path);
		if (dragged.key !== own) {
			// Another window's chip: that window moves the project here, where it was let go.
			const before = this.dropBefore(event.clientX)?.dataset.path;
			const at = before ? paths.indexOf(before) : paths.length;
			window.hoverdeck.workspace.requestMove(dragged.folder, dragged.key, at < 0 ? paths.length : at);
			return;
		}
		if (!paths.includes(dragged.folder)) {
			return;
		}
		const before = this.dropBefore(event.clientX)?.dataset.path;
		const order = paths.filter((p) => p !== dragged.folder);
		const at = before && before !== dragged.folder ? order.indexOf(before) : before === dragged.folder ? paths.indexOf(dragged.folder) : order.length;
		order.splice(at < 0 ? order.length : at, 0, dragged.folder);
		if (order.some((p, i) => p !== paths[i])) {
			void window.hoverdeck.workspace.reorder(order);
		}
	}

	/** Move to a new window, to another window, back to the main one; and Close. */
	private async showMenu(path: string, name: string, x: number, y: number, fromKeyboard: boolean): Promise<void> {
		const windows = await window.hoverdeck.workspace.windows();
		const entries: MenuEntry[] = [
			{ label: 'Move to New Window', icon: 'empty-window', run: () => this.host.move(path, { kind: 'new' }) },
		];
		const main = windows.find((w) => w.main);
		if (main && !this.state.main) {
			entries.push({ label: 'Move to Main Window', icon: 'window', run: () => this.host.move(path, { kind: 'window', key: main.key }) });
		}
		for (const other of windows.filter((w) => !w.main)) {
			entries.push({ label: `Move to ${other.title}`, icon: 'window', run: () => this.host.move(path, { kind: 'window', key: other.key }) });
		}
		entries.push('separator', { label: `Close ${name}`, icon: 'close', run: () => this.host.close(path) });
		openMenu({ x, y }, entries, `${name} project`, fromKeyboard);
	}

	/** ←/→ move between the chips, Enter or Space opens, Delete closes. */
	private key(event: KeyboardEvent): void {
		const chips = [...this.list.querySelectorAll<HTMLElement>('.project-tab')];
		const at = chips.indexOf(document.activeElement as HTMLElement);
		if (at < 0) {
			return;
		}
		const path = chips[at].dataset.path!;
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			event.preventDefault();
			chips[(at + (event.key === 'ArrowRight' ? 1 : chips.length - 1)) % chips.length].focus();
		} else if (event.key === 'Enter' || event.key === ' ') {
			event.preventDefault();
			if (path !== this.state.folder) {
				this.host.open(path);
			}
		} else if (event.key === 'Delete' || event.key === 'Backspace') {
			event.preventDefault();
			this.host.close(path);
		}
	}
}

function mark(kind: string, text: string, label: string): HTMLElement {
	const span = document.createElement('span');
	span.className = `project-tab-mark ${kind}`;
	span.textContent = text;
	span.setAttribute('aria-label', label);
	return span;
}

function parentName(path: string): string {
	const parts = path.split(/[\\/]/).filter(Boolean);
	return parts[parts.length - 2] ?? path;
}
