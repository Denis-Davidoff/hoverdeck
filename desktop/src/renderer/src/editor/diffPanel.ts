// Two texts side by side in Monaco's diff editor: a file as it is on disk against the version
// being edited (Compare with Saved, and a save that met another program's write), or two
// files of the folder. The right side is the live document: edits there are edits to the file.
import type * as Monaco from 'monaco-editor';
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import { codicon, type TabParams } from '../iconTab';
import { Doc, openDoc, releaseDoc, reloadDoc, saveDoc } from './documents';
import { editorFont } from './editorPanel';
import { forgetEditor, noteEditor } from './focus';
import { currentTheme, loadMonaco } from './monaco';

export type DiffPanelParams =
	/** The file on disk (left) against the open document (right). */
	| { readonly kind: 'disk'; readonly path: string }
	/** Two files of the folder, both editable as documents. */
	| { readonly kind: 'files'; readonly left: string; readonly right: string };

export function diffPanelId(params: DiffPanelParams): string {
	return params.kind === 'disk' ? `diff:disk:${params.path}` : `diff:files:${params.left}|${params.right}`;
}

export function isDiffParams(value: unknown): value is DiffPanelParams {
	const v = value as Partial<{ kind: string; path: unknown; left: unknown; right: unknown }> | null;
	return !!v && ((v.kind === 'disk' && typeof v.path === 'string') || (v.kind === 'files' && typeof v.left === 'string' && typeof v.right === 'string'));
}

const name = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** The tab's title: given to `addPanel` too, which sets it after `init` would. */
export function diffTitle(params: DiffPanelParams): string {
	return params.kind === 'disk' ? `${name(params.path)} (on disk ↔ yours)` : `${name(params.left)} ↔ ${name(params.right)}`;
}

const panels = new Map<string, DiffPanel>();

export function diffPanel(id: string): DiffPanel | undefined {
	return panels.get(id);
}

export class DiffPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly bar = document.createElement('div');
	private readonly host = document.createElement('div');
	private readonly message = document.createElement('div');
	private api: DockviewPanelApi | undefined;
	private params: DiffPanelParams | undefined;
	private diff: Monaco.editor.IStandaloneDiffEditor | undefined;
	/** The documents this panel holds; the right one is the one edited. */
	docs: Doc[] = [];
	private disk: Monaco.editor.ITextModel | undefined;
	private disposed = false;
	private readonly cleanup: Array<() => void> = [];
	private changes = 0;

	constructor(readonly id: string) {
		this.element.className = 'editor-panel diff-panel';
		this.bar.className = 'editor-bar editor-bar-info';
		this.host.className = 'editor-host';
		this.message.className = 'editor-message';
		this.message.hidden = true;
		this.element.append(this.bar, this.host, this.message);
	}

	init(params: GroupPanelPartInitParameters): void {
		panels.set(this.id, this);
		this.api = params.api;
		this.params = params.params as DiffPanelParams;
		const p = this.params;
		this.api.setTitle(diffTitle(p));
		this.api.updateParameters({ icon: 'diff' } satisfies TabParams as Record<string, unknown>);
		void this.load();
	}

	/** The document edited on the right. */
	get editedDoc(): Doc | undefined {
		return this.docs[this.docs.length - 1];
	}

	private async load(): Promise<void> {
		const p = this.params!;
		const monaco = await loadMonaco();
		const paths = p.kind === 'disk' ? [p.path] : [p.left, p.right];
		const opened = await Promise.all(paths.map((path) => openDoc(path)));
		const docs = opened.filter((d): d is Doc => d instanceof Doc);
		if (this.disposed || docs.length !== opened.length) {
			docs.forEach(releaseDoc);
			if (!this.disposed) {
				const failed = opened.find((d) => !(d instanceof Doc)) as { error: string };
				this.message.hidden = false;
				this.host.hidden = true;
				this.message.textContent = failed.error;
			}
			return;
		}
		this.docs = docs;
		let original: Monaco.editor.ITextModel;
		if (p.kind === 'disk') {
			const read = await window.hoverdeck.documents.read(p.path, docs[0]!.encoding);
			if (this.disposed) {
				return;
			}
			this.disk = monaco.editor.createModel('error' in read ? '' : read.text, docs[0]!.model.getLanguageId());
			original = this.disk;
			this.cleanup.push(window.hoverdeck.workspace.onFilesChanged((dirs) => {
				const parent = p.path.includes('/') ? p.path.slice(0, p.path.lastIndexOf('/')) : '';
				if (dirs.includes(parent)) {
					void this.refreshDisk();
				}
			}));
		} else {
			original = docs[0]!.model;
		}
		const diff = monaco.editor.createDiffEditor(this.host, {
			theme: currentTheme(),
			fontFamily: editorFont.family,
			fontSize: editorFont.size,
			automaticLayout: false,
			renderSideBySide: true,
			originalEditable: p.kind === 'files',
			ignoreTrimWhitespace: false,
			renderOverviewRuler: true,
		});
		diff.setModel({ original, modified: this.editedDoc!.model });
		this.diff = diff;
		const resize = new ResizeObserver(() => diff.layout());
		resize.observe(this.host);
		const both = [diff.getOriginalEditor(), diff.getModifiedEditor()];
		const listeners = [
			diff.onDidUpdateDiff(() => {
				this.changes = diff.getLineChanges()?.length ?? 0;
				this.renderBar();
			}),
			...both.flatMap((editor) => [editor.onDidFocusEditorText(() => noteEditor(editor)), editor.onDidBlurEditorText(() => forgetEditor(editor))]),
		];
		this.cleanup.push(() => resize.disconnect(), () => listeners.forEach((l) => l.dispose()), () => both.forEach(forgetEditor));
		for (const doc of docs) {
			this.cleanup.push(doc.onChange(() => this.renderBar()));
		}
		this.renderBar();
		if (this.api?.isActive) {
			diff.getModifiedEditor().focus();
		}
	}

	private async refreshDisk(): Promise<void> {
		const p = this.params;
		const doc = this.editedDoc;
		if (p?.kind !== 'disk' || !doc || !this.disk) {
			return;
		}
		const read = await window.hoverdeck.documents.read(p.path, doc.encoding);
		if (!this.disposed && !('error' in read) && this.disk.getValue() !== read.text) {
			this.disk.setValue(read.text);
		}
	}

	private renderBar(): void {
		const p = this.params!;
		const doc = this.editedDoc;
		if (!doc) {
			return;
		}
		this.api?.updateParameters({ dirty: this.docs.some((d) => d.dirty) } satisfies TabParams as Record<string, unknown>);
		const text = document.createElement('span');
		text.className = 'editor-bar-text';
		const count = this.changes === 0 ? 'No differences' : this.changes === 1 ? '1 change' : `${this.changes} changes`;
		text.textContent = p.kind === 'disk' ? `Left: the file on disk. Right: your version. ${count}.` : `${count}.`;
		const button = (label: string, run: () => void, primary = false, icon?: string): HTMLButtonElement => {
			const b = document.createElement('button');
			b.className = primary ? 'bar-button primary' : 'bar-button';
			if (icon) {
				b.append(codicon(icon));
				b.title = label;
				b.setAttribute('aria-label', label);
			} else {
				b.textContent = label;
			}
			b.addEventListener('click', run);
			return b;
		};
		const buttons: HTMLButtonElement[] = [
			button('Previous Change', () => this.diff?.goToDiff('previous'), false, 'arrow-up'),
			button('Next Change', () => this.diff?.goToDiff('next'), false, 'arrow-down'),
		];
		if (p.kind === 'disk') {
			buttons.push(
				button('Save Yours over the Disk Version', () => void saveDoc(doc, { force: true }), true),
				button('Use the Disk Version', () => void reloadDoc(doc)),
			);
		}
		this.bar.replaceChildren(codicon('diff'), text, ...buttons);
	}

	save(): Promise<unknown> {
		return Promise.all(this.docs.filter((d) => d.dirty).map((d) => saveDoc(d)));
	}

	focus(): void {
		this.diff?.getModifiedEditor().focus();
	}

	dispose(): void {
		this.disposed = true;
		for (const fn of this.cleanup.splice(0)) {
			fn();
		}
		this.diff?.dispose();
		this.disk?.dispose();
		this.docs.forEach(releaseDoc);
		this.docs = [];
		panels.delete(this.id);
	}
}
