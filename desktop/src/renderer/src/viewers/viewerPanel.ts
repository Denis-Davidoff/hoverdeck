// A file in its viewer: a picture, a PDF, a recording, a table, a Markdown preview, a JSON
// tree. The tab has the editor's shape (a bar for what needs the user, the view, a status
// line), and the view itself is one of the viewers in this folder.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import type { Doc } from '../editor/documents';
import { fileIcon } from '../fileIcons';
import { codicon, type TabParams } from '../iconTab';
import { toggleMenu, type MenuEntry } from '../menu';
import { isTextKind, openPath, viewerKind, viewName } from './kinds';

export interface ViewerPanelParams {
	path: string;
}

export interface StatusItem {
	readonly text: string;
	readonly title?: string;
	readonly run?: (anchor: HTMLElement) => void;
	readonly warn?: boolean;
}

export interface BarAction {
	readonly label: string;
	readonly run: () => void;
	readonly primary?: boolean;
}

/** What a viewer may ask of its tab. */
export interface ViewerHost {
	readonly path: string;
	/** The file's `hoverdeck-file:` address, a new one each call so nothing is served from a cache. */
	url(): Promise<string | undefined>;
	setStatus(items: readonly StatusItem[]): void;
	showBar(text: string, level?: 'info' | 'warning', actions?: readonly BarAction[]): void;
	hideBar(): void;
	/** Replaces the view with a sentence: the file could not be shown. */
	showMessage(text: string): void;
	isActive(): boolean;
}

export interface Viewer {
	readonly element: HTMLElement;
	/** The file changed on disk. Viewers that follow a document need not. */
	reload?(): void;
	focus?(): void;
	/** Documents this viewer holds; closing the last holder of an unsaved one asks. */
	docs?(): Doc[];
	/** Entries for the tab's menu and the status line's "…". */
	actions?(): MenuEntry[];
	dispose(): void;
}

type ViewerFactory = (host: ViewerHost) => Viewer | Promise<Viewer>;

const factories: Partial<Record<ReturnType<typeof viewerKind> & string, () => Promise<ViewerFactory>>> = {
	image: async () => (await import('./imageViewer')).createImageViewer,
	pdf: async () => (await import('./pdfViewer')).createPdfViewer,
	audio: async () => (await import('./mediaViewer')).createMediaViewer,
	video: async () => (await import('./mediaViewer')).createMediaViewer,
	table: async () => (await import('./tableViewer')).createTableViewer,
	sheet: async () => (await import('./tableViewer')).createTableViewer,
	markdown: async () => (await import('./markdownViewer')).createMarkdownViewer,
	json: async () => (await import('./jsonViewer')).createJsonViewer,
};

const panels = new Map<string, ViewerPanel>();

export function viewerPanelId(path: string): string {
	return `view:${path}`;
}

export function viewerPanel(id: string): ViewerPanel | undefined {
	return panels.get(id);
}

export class ViewerPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly bar = document.createElement('div');
	private readonly body = document.createElement('div');
	private readonly message = document.createElement('div');
	private readonly status = document.createElement('div');
	private api: DockviewPanelApi | undefined;
	private viewer: Viewer | undefined;
	path = '';
	private disposed = false;
	private reloadTimer = 0;
	private readonly cleanup: Array<() => void> = [];
	private statusItems: readonly StatusItem[] = [];

	constructor(readonly id: string) {
		this.element.className = 'editor-panel viewer-panel';
		this.bar.className = 'editor-bar';
		this.bar.hidden = true;
		this.body.className = 'viewer-body';
		this.message.className = 'editor-message';
		this.message.hidden = true;
		this.status.className = 'editor-status';
		this.status.setAttribute('role', 'toolbar');
		this.status.setAttribute('aria-label', 'Viewer status');
		this.element.append(this.bar, this.body, this.message, this.status);
	}

	init(params: GroupPanelPartInitParameters): void {
		panels.set(this.id, this);
		this.api = params.api;
		this.path = (params.params as ViewerPanelParams).path;
		const name = this.path.split('/').pop() ?? this.path;
		this.api.setTitle(name);
		this.api.updateParameters({ icon: fileIcon(name, 'file').icon } satisfies TabParams as Record<string, unknown>);
		this.cleanup.push(
			window.hoverdeck.workspace.onFilesChanged((dirs) => {
				const parent = this.path.includes('/') ? this.path.slice(0, this.path.lastIndexOf('/')) : '';
				if (dirs.includes(parent)) {
					clearTimeout(this.reloadTimer);
					this.reloadTimer = window.setTimeout(() => this.viewer?.reload?.(), 250);
				}
			}),
		);
		const visibility = this.api.onDidVisibilityChange((event) => {
			if (event.isVisible && this.api?.isActive) {
				this.viewer?.focus?.();
			}
		});
		this.cleanup.push(() => visibility.dispose());
		this.renderStatus();
		void this.load();
	}

	private async load(): Promise<void> {
		const kind = viewerKind(this.path);
		const factory = kind ? factories[kind] : undefined;
		if (!factory) {
			this.showMessage('There is no viewer for this kind of file.');
			return;
		}
		const host: ViewerHost = {
			path: this.path,
			url: async () => {
				const url = await window.hoverdeck.workspace.fileUrl(this.path);
				return url ? `${url}?v=${Date.now()}` : undefined;
			},
			setStatus: (items) => {
				this.statusItems = items;
				this.renderStatus();
			},
			showBar: (text, level, actions) => this.showBar(text, level, actions),
			hideBar: () => {
				this.bar.hidden = true;
			},
			showMessage: (text) => this.showMessage(text),
			isActive: () => !!this.api?.isActive,
		};
		try {
			const viewer = await (await factory())(host);
			if (this.disposed) {
				viewer.dispose();
				return;
			}
			this.viewer = viewer;
			this.body.append(viewer.element);
			this.renderStatus();
			if (this.api?.isActive) {
				viewer.focus?.();
			}
		} catch (error) {
			this.showMessage(`The viewer could not open this file: ${error instanceof Error ? error.message : String(error)}`);
		}
	}

	/** Documents the viewer holds, so closing the tab asks about unsaved text it keeps alive. */
	docs(): Doc[] {
		return this.viewer?.docs?.() ?? [];
	}

	/** The tab menu's and the status line's entries for this file. */
	menuEntries(): MenuEntry[] {
		const entries: MenuEntry[] = [...(this.viewer?.actions?.() ?? [])];
		if (entries.length) {
			entries.push('separator');
		}
		if (isTextKind(this.path)) {
			entries.push({ label: 'Open in Editor', run: () => openPath(this.path, 'editor') });
		}
		entries.push(
			{ label: 'Open with Default Application', run: () => void this.openDefault() },
			{ label: window.hoverdeck.platform === 'darwin' ? 'Reveal in Finder' : 'Reveal in File Manager', run: () => window.hoverdeck.workspace.reveal(this.path) },
		);
		return entries;
	}

	private async openDefault(): Promise<void> {
		const error = await window.hoverdeck.workspace.openDefault(this.path);
		if (error) {
			this.showBar(error, 'warning');
		}
	}

	private renderStatus(): void {
		const buttons = this.statusItems.filter((item) => item.text).map((item) => {
			const button = document.createElement('button');
			button.className = `status-item${item.warn ? ' warn' : ''}`;
			button.textContent = item.text;
			if (item.title) {
				button.title = item.title;
			}
			if (item.run) {
				const run = item.run;
				button.addEventListener('click', () => run(button));
			} else {
				button.disabled = true;
			}
			return button;
		});
		if (isTextKind(this.path)) {
			const editor = document.createElement('button');
			editor.className = 'status-item';
			editor.textContent = 'Open in Editor';
			editor.title = `Open ${this.path.split('/').pop()} as text`;
			editor.addEventListener('click', () => openPath(this.path, 'editor'));
			buttons.push(editor);
		}
		const more = document.createElement('button');
		more.className = 'status-item';
		more.title = 'More Actions';
		more.setAttribute('aria-label', 'More Actions');
		more.append(codicon('ellipsis'));
		more.addEventListener('click', () => toggleMenu(more, this.menuEntries(), `${viewName(this.path)} actions`, false, 'end'));
		buttons.push(more);
		this.status.replaceChildren(...buttons);
	}

	private showBar(text: string, level: 'info' | 'warning' = 'info', actions: readonly BarAction[] = []): void {
		this.bar.hidden = false;
		this.bar.className = `editor-bar editor-bar-${level}`;
		const span = document.createElement('span');
		span.className = 'editor-bar-text';
		span.textContent = text;
		const buttons = [...actions, { label: 'Dismiss', run: () => (this.bar.hidden = true) }].map((action) => {
			const button = document.createElement('button');
			button.className = 'primary' in action && action.primary ? 'bar-button primary' : 'bar-button';
			button.textContent = action.label;
			button.addEventListener('click', action.run);
			return button;
		});
		this.bar.replaceChildren(codicon(level === 'warning' ? 'warning' : 'info'), span, ...buttons);
	}

	private showMessage(text: string): void {
		this.body.hidden = true;
		this.message.hidden = false;
		const line = document.createElement('p');
		line.textContent = text;
		const open = document.createElement('button');
		open.className = 'primary-button';
		open.append(codicon('link-external'), ' Open with Default Application');
		open.addEventListener('click', () => void this.openDefault());
		const reveal = document.createElement('button');
		reveal.className = 'primary-button';
		reveal.append(codicon('folder-opened'), window.hoverdeck.platform === 'darwin' ? ' Reveal in Finder' : ' Reveal in File Manager');
		reveal.addEventListener('click', () => window.hoverdeck.workspace.reveal(this.path));
		const actions = document.createElement('div');
		actions.className = 'welcome-actions';
		actions.append(open, reveal);
		this.message.replaceChildren(line, actions);
	}

	focus(): void {
		this.viewer?.focus?.();
	}

	dispose(): void {
		this.disposed = true;
		panels.delete(this.id);
		clearTimeout(this.reloadTimer);
		this.cleanup.forEach((fn) => fn());
		this.viewer?.dispose();
	}
}
