// The open projects, at the left of the window's title bar: one chip per project folder, the one
// in front lit. It is the window's choice of project — the Explorer, the editor layout and the
// chat all follow it — so the chat draws no project bar of its own (`projectsInTitle`).
//
// Each chip carries what the chat says of the project's conversations: how many are at work, how
// many finished unseen, one waiting for an answer, one that failed. Its colour is the folder
// colour the chat would have given it (`projectColors`, chosen in main and kept with the projects).
import type { ChatProjectMarks, WorkspaceState } from '../../shared/api';
import { codicon } from './iconTab';

export interface ProjectBarHost {
	/** Brings an open project to the front (unsaved editors settled first). */
	open(path: string): void;
	/** Takes a project out of the window. */
	close(path: string): void;
	/** Open Folder… as a new project. */
	add(): void;
}

/** The chat's palette (`.pc-0` … `.pc-11` in media/chat.css), as hues. */
const hues = [4, 28, 48, 84, 135, 168, 190, 212, 236, 262, 290, 324];

export class ProjectBar {
	readonly element = document.createElement('div');
	private readonly list = document.createElement('div');
	private readonly addButton = document.createElement('button');
	private state: WorkspaceState = { recent: [], projects: [] };
	private marks = new Map<string, ChatProjectMarks>();
	private shape = '';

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
		this.element.append(this.list, this.addButton);
		this.list.addEventListener('keydown', (event) => this.key(event));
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
		return chip;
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
