// The open projects, in one dropdown at the left of the window's title bar, as wide as the left
// panel under it. The button names the project in front — the window's choice, which the Explorer,
// the editor layout and the chat all follow, so the chat draws no project bar of its own
// (`projectsInTitle`) — and its list holds one row per project folder, then Open Folder….
//
// Each row carries what the chat says of the project's conversations: how many are at work, how
// many finished unseen, one waiting for an answer, one that failed; the button carries the sum,
// so a project behind that wants something is seen with the list closed. A row's colour is the
// folder colour the chat would have given it (`projectColors`, chosen in main and kept with the
// projects).
//
// A row is dragged to change the order, out of the window to open the project in a window of its
// own, or onto another window's title bar, whose list opens under it, to move it there; its
// context menu does the same.
//
// Before the button, the left panel's toggle (⌘B), pressed while the panel is shown.
import type { ChatProjectMarks, ProjectDrag, ProjectTarget, WorkspaceState } from '../../shared/api';
import { codicon } from './iconTab';
import { keys, openMenu, type MenuEntry } from './menu';
import { trackOverlay } from './overlays';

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
	/** The dropdown's button: the project in front. */
	private readonly button = document.createElement('button');
	private readonly buttonIcon = codicon('folder');
	private readonly buttonName = document.createElement('span');
	private readonly buttonMarks = document.createElement('span');
	/** The dropdown's list. Kept in the document while closed; its rows are the open projects. */
	private readonly popup = document.createElement('div');
	private untrack: (() => void) | undefined;
	/** Opened by a drag over the title bar: it goes with the drag. */
	private sprung = false;
	/** A press inside the list: its rows are not rebuilt under it, or the click would be lost. */
	private pressed = false;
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

	constructor(titlebar: HTMLElement, private readonly host: ProjectBarHost) {
		this.element.className = 'project-tabs';
		this.button.type = 'button';
		this.button.className = 'project-current';
		this.button.setAttribute('aria-haspopup', 'menu');
		this.button.setAttribute('aria-expanded', 'false');
		this.buttonIcon.classList.add('project-tab-icon');
		this.buttonName.className = 'project-current-name';
		this.buttonMarks.className = 'project-current-marks';
		this.button.append(this.buttonIcon, this.buttonName, this.buttonMarks, codicon('chevron-down', 'project-current-chevron'));
		this.button.addEventListener('click', (event) => {
			if (!this.popup.hidden) {
				this.close(true);
			} else if (this.state.projects.length) {
				this.open(event.detail === 0);
			} else {
				this.host.add();
			}
		});
		this.button.addEventListener('keydown', (event) => {
			if (event.key === 'ArrowDown' && this.state.projects.length) {
				event.preventDefault();
				this.open(true);
			}
		});
		this.popup.className = 'project-menu';
		this.popup.hidden = true;
		this.popup.tabIndex = -1;
		this.popup.setAttribute('role', 'menu');
		this.popup.setAttribute('aria-label', 'Open projects');
		this.list.className = 'project-tabs-list';
		this.list.setAttribute('role', 'group');
		this.addButton.type = 'button';
		this.addButton.className = 'project-tabs-add';
		this.addButton.tabIndex = -1;
		this.addButton.setAttribute('role', 'menuitem');
		this.addButton.append(codicon('add'), 'Open Folder…');
		this.addButton.addEventListener('click', () => {
			this.close(false);
			this.host.add();
		});
		this.popup.append(this.list, this.addButton);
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
		this.element.append(this.sidebarButton, this.button, this.popup);
		this.popup.addEventListener('keydown', (event) => this.key(event));
		this.list.addEventListener('pointerdown', () => {
			this.pressed = true;
		});
		const released = (): void => {
			if (this.pressed) {
				// After the click that this release makes.
				setTimeout(() => {
					this.pressed = false;
					this.render();
				});
			}
		};
		window.addEventListener('pointerup', released, true);
		window.addEventListener('pointercancel', released, true);
		document.addEventListener('pointerdown', (event) => {
			if (!this.popup.hidden && event.target instanceof Node && !this.popup.contains(event.target) && !this.button.contains(event.target)) {
				this.close(false);
			}
		}, true);
		window.addEventListener('blur', () => {
			// A row being dragged to another window leaves this one: its list must outlive that.
			if (!this.dragged && !this.external) {
				this.close(false);
			}
		});
		this.dropMark.className = 'project-tabs-drop';
		// While a project is dragged in any window, the whole title bar takes it (`body.project-dragging`):
		// otherwise it is the system's handle for moving the window, which gets no drag events. Over it
		// the list opens, so the project can be put in its place there.
		titlebar.addEventListener('dragover', (event) => this.dragOver(event));
		titlebar.addEventListener('dragleave', (event) => {
			if (!titlebar.contains(event.relatedTarget as Node | null)) {
				this.dropMark.remove();
				this.element.classList.remove('drop-target');
			}
		});
		titlebar.addEventListener('drop', (event) => this.drop(event));
		window.hoverdeck.workspace.onProjectDrag((drag) => {
			this.external = drag;
			document.body.classList.toggle('project-dragging', !!drag);
			if (!drag) {
				this.dropMark.remove();
				this.element.classList.remove('drop-target');
				if (this.sprung) {
					this.close(false);
				}
			}
		});
		window.hoverdeck.chat.onAction((action) => {
			if (action.kind === 'projects') {
				this.marks = new Map(action.marks.map((m) => [m.id, m]));
				this.render();
			}
		});
	}

	update(state: WorkspaceState): void {
		this.state = state;
		this.render();
	}

	private open(fromKeyboard: boolean, sprung = false): void {
		if (!this.popup.hidden) {
			return;
		}
		this.sprung = sprung;
		this.popup.hidden = false;
		this.button.classList.add('menu-open');
		this.button.setAttribute('aria-expanded', 'true');
		// Over a page when the left panel is hidden: that page is a picture meanwhile.
		this.untrack = trackOverlay(this.popup, () => this.close(false));
		const active = this.list.querySelector<HTMLElement>('.project-tab.active');
		active?.scrollIntoView({ block: 'nearest' });
		if (!sprung) {
			(fromKeyboard ? active ?? this.addButton : this.popup).focus({ preventScroll: true });
		}
	}

	private close(restoreFocus: boolean): void {
		if (this.popup.hidden) {
			return;
		}
		this.sprung = false;
		this.popup.hidden = true;
		this.button.classList.remove('menu-open');
		this.button.setAttribute('aria-expanded', 'false');
		this.untrack?.();
		this.untrack = undefined;
		if (restoreFocus) {
			this.button.focus({ preventScroll: true });
		}
	}

	private render(): void {
		// Rebuilt under a press, a row loses its click; rebuilt while dragged, the end of its drag.
		if (this.pressed || this.dragged) {
			return;
		}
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
		this.renderButton(names);
		if (!projects.length) {
			this.close(false);
		}
	}

	/** The project in front, and what any of the open ones wants. */
	private renderButton(names: ReadonlyMap<string, number>): void {
		const front = this.state.projects.find((p) => p.path === this.state.folder);
		this.buttonIcon.style.color = front ? colorOf(front.color) : '';
		this.buttonName.textContent = !front ? 'Open Folder…' : (names.get(front.name) ?? 0) > 1 ? `${front.name} — ${parentName(front.path)}` : front.name;
		const sum = { waiting: 0, working: 0, unread: 0, failed: 0 };
		const tip = front ? [front.path] : ['Open a folder as a project'];
		for (const project of this.state.projects) {
			const marks = this.marks.get(project.id);
			if (marks) {
				sum.waiting += Number(marks.waiting);
				sum.working += marks.working;
				sum.unread += marks.unread;
				sum.failed += Number(marks.failed);
				const words = wordsOf(marks);
				if (words.length) {
					tip.push(`${project.name}: ${words.join(', ')}`);
				}
			}
		}
		this.buttonMarks.replaceChildren(...marksOf(sum));
		this.button.title = tip.join('\n');
		this.button.setAttribute('aria-label', front ? `Project ${this.buttonName.textContent}` : 'Open Folder');
	}

	private chip(project: WorkspaceState['projects'][number], ambiguous: boolean): HTMLElement {
		const active = project.path === this.state.folder;
		const chip = document.createElement('div');
		chip.className = `project-tab${active ? ' active' : ''}`;
		chip.dataset.path = project.path;
		chip.dataset.id = project.id;
		chip.tabIndex = -1;
		chip.setAttribute('role', 'menuitemradio');
		chip.setAttribute('aria-checked', String(active));
		const folder = codicon('folder');
		folder.classList.add('project-tab-icon');
		folder.style.color = colorOf(project.color);
		const name = document.createElement('span');
		name.className = 'project-tab-name';
		name.textContent = ambiguous ? `${project.name} — ${parentName(project.path)}` : project.name;
		chip.append(folder, name);
		const marks = this.marks.get(project.id);
		if (marks) {
			chip.append(...marksOf({ waiting: Number(marks.waiting), working: marks.working, unread: marks.unread, failed: Number(marks.failed) }));
		}
		chip.title = [project.path, ...(marks ? wordsOf(marks) : [])].join(' · ');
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
			this.close(false);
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
			this.pressed = false;
			this.render();
			// Dropped nowhere that took it, outside this window: the project gets a window of its own
			// there. A drop on another window's title bar is that window's (`drop`), and answers `move`.
			const outside = this.outside(event.screenX, event.screenY);
			if (outside) {
				this.close(false);
			}
			if (path && event.dataTransfer?.dropEffect === 'none' && outside) {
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

	/** The row a drop would go before, `undefined` for the end of the list (the title bar itself). */
	private dropBefore(event: DragEvent): HTMLElement | undefined {
		if (!this.overList(event)) {
			return undefined;
		}
		for (const chip of this.list.querySelectorAll<HTMLElement>('.project-tab')) {
			const box = chip.getBoundingClientRect();
			if (event.clientY < box.top + box.height / 2) {
				return chip;
			}
		}
		return undefined;
	}

	private overList(event: DragEvent): boolean {
		return event.target instanceof Node && this.popup.contains(event.target);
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
		this.open(false, true);
		// Another window's project: the dropdown is lit as the place it would go.
		const foreign = this.external ? this.external.key !== (this.state.key ?? 'main') : false;
		this.element.classList.toggle('drop-target', foreign);
		const before = this.dropBefore(event);
		if (before) {
			this.list.insertBefore(this.dropMark, before);
		} else if (foreign || this.overList(event)) {
			this.list.append(this.dropMark);
		} else {
			this.dropMark.remove();
		}
	}

	private drop(event: DragEvent): void {
		if (!this.isProjectDrag(event)) {
			return;
		}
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
			const before = this.dropBefore(event)?.dataset.path;
			const at = before ? paths.indexOf(before) : paths.length;
			window.hoverdeck.workspace.requestMove(dragged.folder, dragged.key, at < 0 ? paths.length : at);
			return;
		}
		// Its own project let go of on the title bar, not in the list: it stays where it was.
		if (!paths.includes(dragged.folder) || !this.overList(event)) {
			return;
		}
		const before = this.dropBefore(event)?.dataset.path;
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

	/** ↑/↓ move through the list, Enter or Space opens, Delete closes a project, Escape the list. */
	private key(event: KeyboardEvent): void {
		const rows = [...this.list.querySelectorAll<HTMLElement>('.project-tab'), this.addButton];
		const at = rows.indexOf(document.activeElement as HTMLElement);
		const path = rows[at]?.dataset.path;
		switch (event.key) {
			case 'ArrowDown':
				rows[(at + 1) % rows.length].focus();
				break;
			case 'ArrowUp':
				rows[at <= 0 ? rows.length - 1 : at - 1].focus();
				break;
			case 'Home':
				rows[0].focus();
				break;
			case 'End':
				rows[rows.length - 1].focus();
				break;
			case 'Enter':
			case ' ':
				if (at >= 0) {
					rows[at].click();
				}
				break;
			case 'Delete':
			case 'Backspace':
				if (path) {
					this.host.close(path);
				}
				break;
			case 'Escape':
			case 'Tab':
				this.close(true);
				break;
			default:
				return;
		}
		event.preventDefault();
		event.stopPropagation();
	}
}

const colorOf = (slot: number): string => `hsl(${hues[slot % hues.length]} 70% 62%)`;

/** What the chat says of a project, in words for a tooltip. */
function wordsOf(marks: ChatProjectMarks): string[] {
	return [
		...(marks.waiting ? ['waiting for your answer'] : []),
		...(marks.working ? [`${marks.working} at work`] : []),
		...(marks.unread ? [`${marks.unread} unread`] : []),
		...(marks.failed ? ['an error'] : []),
	];
}

function marksOf(count: { waiting: number; working: number; unread: number; failed: number }): HTMLElement[] {
	return [
		...(count.waiting ? [mark('waiting', '', 'waiting for an answer')] : []),
		...(count.working ? [mark('working', String(count.working), `${count.working} at work`)] : []),
		...(count.unread ? [mark('unread', String(count.unread), `${count.unread} finished, not read yet`)] : []),
		...(count.failed ? [mark('failed', '', 'ended in an error')] : []),
	];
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
