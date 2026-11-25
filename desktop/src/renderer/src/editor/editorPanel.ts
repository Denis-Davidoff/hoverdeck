// A file of the open folder in Monaco. Above the editor, a bar for what the user has to know
// (the file changed on disk, was deleted, is not in the encoding it seems to be); below it,
// the status line: position, indentation, encoding, line endings, language.
import type * as Monaco from 'monaco-editor';
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import { encodings, type Encoding } from '../../../shared/api';
import { fileIcon } from '../fileIcons';
import { codicon, type TabParams } from '../iconTab';
import { keys, openMenu, type MenuEntry } from '../menu';
import { openPath, viewerKind, viewName } from '../viewers/kinds';
import { Doc, encodingLabel, encodingLabels, largeFile, openDoc, releaseDoc, reloadDoc, saveDoc, settleUnsaved } from './documents';
import { currentTheme, languageName, loadMonaco, type MonacoApi } from './monaco';
import { forgetEditor, noteEditor } from './focus';

export interface EditorPanelParams {
	/** Relative to the open folder, `/`-separated. */
	readonly path: string;
}

/** The panel id of a file: one tab per file. */
export function editorPanelId(path: string): string {
	return `file:${path}`;
}

const panels = new Map<string, EditorPanel>();

export function editorPanel(id: string): EditorPanel | undefined {
	return panels.get(id);
}

/** Every editor panel, for Save All and for the compare handler. */
export function editorPanels(): EditorPanel[] {
	return [...panels.values()];
}

/** Cursor and scroll of each file, per folder, kept across restarts. */
const viewStateKey = 'hoverdeck.editor.viewState';
const viewStateLimit = 200;

function readViewStates(): Record<string, unknown> {
	try {
		const value = JSON.parse(localStorage.getItem(viewStateKey) ?? '{}') as unknown;
		return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** View states are keyed by folder and file: the same path in two folders keeps two places. */
let viewStateFolder = '';
export function setEditorFolder(folder: string | undefined): void {
	viewStateFolder = folder ?? '';
}

/** "UTF-8", "Windows 1251": the status line's word for an encoding. */
function shortEncoding(encoding: Encoding): string {
	const label = encodingLabel(encoding);
	return /\(([^)]+)\)$/.exec(label)?.[1] ?? label;
}

export const editorFont = {
	family: 'Menlo, Monaco, "SF Mono", Consolas, "Courier New", monospace',
	size: 12,
};

/** The actions a panel's bar offers; the workbench answers the ones that open tabs. */
let compareWithDisk: ((path: string) => void) | undefined;
export function setCompareWithDisk(handler: (path: string) => void): void {
	compareWithDisk = handler;
}

export class EditorPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly bar = document.createElement('div');
	private readonly host = document.createElement('div');
	private readonly status = document.createElement('div');
	private readonly message = document.createElement('div');
	private api: DockviewPanelApi | undefined;
	private monaco: MonacoApi | undefined;
	private editor: Monaco.editor.IStandaloneCodeEditor | undefined;
	doc: Doc | undefined;
	path = '';
	private disposed = false;
	private readonly cleanup: Array<() => void> = [];
	/** The bar's message the user closed, until the state behind it changes. */
	private dismissed = '';
	private stateKey = '';

	constructor(readonly id: string) {
		this.element.className = 'editor-panel';
		this.bar.className = 'editor-bar';
		this.bar.hidden = true;
		this.host.className = 'editor-host';
		this.status.className = 'editor-status';
		this.status.setAttribute('role', 'toolbar');
		this.status.setAttribute('aria-label', 'Editor status');
		this.message.className = 'editor-message';
		this.message.hidden = true;
		this.element.append(this.bar, this.host, this.message, this.status);
	}

	init(params: GroupPanelPartInitParameters): void {
		panels.set(this.id, this);
		this.api = params.api;
		this.path = (params.params as EditorPanelParams).path;
		const name = this.path.split('/').pop() ?? this.path;
		this.api.setTitle(name);
		this.api.updateParameters({ icon: fileIcon(name, 'file').icon } satisfies TabParams as Record<string, unknown>);
		this.stateKey = `${this.path}`;
		const visibility = this.api.onDidVisibilityChange((event) => {
			if (event.isVisible) {
				this.editor?.layout();
			} else {
				this.saveViewState();
			}
		});
		this.cleanup.push(() => visibility.dispose());
		void this.load();
	}

	get editorWidget(): Monaco.editor.IStandaloneCodeEditor | undefined {
		return this.editor;
	}

	private async load(): Promise<void> {
		const [monaco, result] = await Promise.all([loadMonaco(), openDoc(this.path)]);
		this.monaco = monaco;
		if (this.disposed) {
			if (result instanceof Doc) {
				releaseDoc(result);
			}
			return;
		}
		if (!(result instanceof Doc)) {
			this.showMessage(result.error, result.binary || result.tooLarge);
			return;
		}
		this.doc = result;
		this.editor = monaco.editor.create(this.host, {
			model: result.model,
			theme: currentTheme(),
			fontFamily: editorFont.family,
			fontSize: editorFont.size,
			automaticLayout: false,
			renderWhitespace: 'selection',
			scrollBeyondLastLine: true,
			minimap: { enabled: result.model.getValueLength() < largeFile },
			smoothScrolling: true,
			stickyScroll: { enabled: true },
			bracketPairColorization: { enabled: true },
			guides: { bracketPairs: 'active', indentation: true },
			fixedOverflowWidgets: false,
		});
		const editor = this.editor;
		const resize = new ResizeObserver(() => editor.layout());
		resize.observe(this.host);
		this.cleanup.push(() => resize.disconnect());
		this.restoreViewState();
		const listeners = [
			editor.onDidFocusEditorText(() => noteEditor(editor)),
			editor.onDidBlurEditorText(() => forgetEditor(editor)),
			editor.onDidChangeCursorPosition(() => this.renderStatus()),
			editor.onDidChangeModelOptions(() => this.renderStatus()),
			editor.onDidChangeCursorSelection(() => {
				this.scheduleViewState();
				this.scheduleSelection();
			}),
			editor.onDidScrollChange(() => this.scheduleViewState()),
		];
		this.cleanup.push(() => listeners.forEach((l) => l.dispose()));
		this.cleanup.push(result.onChange(() => this.refresh()));
		this.refresh();
		this.reportSelection();
		if (this.api?.isActive) {
			editor.focus();
		}
	}

	private selectionTimer = 0;

	private scheduleSelection(): void {
		clearTimeout(this.selectionTimer);
		this.selectionTimer = window.setTimeout(() => this.reportSelection(), 120);
	}

	/** The cursors and what they select, for the chat (`ChatApi.selection`); at most ~1 MB of text. */
	private reportSelection(): void {
		const editor = this.editor;
		const model = editor?.getModel();
		if (!editor || !model) {
			return;
		}
		let budget = 1_100_000;
		const selections = (editor.getSelections() ?? []).slice(0, 100).map((s) => {
			const text = s.isEmpty() ? '' : model.getValueInRange(s).slice(0, Math.max(0, budget));
			budget -= text.length;
			// Monaco counts from 1, VS Code's `Selection` from 0.
			return { anchorLine: s.selectionStartLineNumber - 1, anchorColumn: s.selectionStartColumn - 1, activeLine: s.positionLineNumber - 1, activeColumn: s.positionColumn - 1, text };
		});
		window.hoverdeck.chat.selection(this.path, selections);
	}

	private showMessage(text: string, withReveal = false): void {
		this.host.hidden = true;
		this.status.hidden = true;
		this.message.hidden = false;
		this.message.replaceChildren();
		const line = document.createElement('p');
		line.textContent = text;
		this.message.append(line);
		if (withReveal) {
			const reveal = document.createElement('button');
			reveal.className = 'primary-button';
			reveal.append(codicon('folder-opened'), window.hoverdeck.platform === 'darwin' ? ' Reveal in Finder' : ' Reveal in File Manager');
			reveal.addEventListener('click', () => window.hoverdeck.workspace.reveal(this.path));
			this.message.append(reveal);
		}
	}

	/** Everything that follows the document: the tab's dot, the bar, the status line. */
	private refresh(): void {
		const doc = this.doc;
		if (!doc) {
			return;
		}
		this.api?.updateParameters({ dirty: doc.dirty } satisfies TabParams as Record<string, unknown>);
		this.renderBar();
		this.renderStatus();
	}

	private renderBar(): void {
		const doc = this.doc!;
		const actions: Array<{ label: string; run: () => void; primary?: boolean }> = [];
		let text = '';
		let level: 'info' | 'warning' = 'info';
		if (doc.disk === 'changed') {
			level = 'warning';
			text = 'This file changed on disk while you were editing it.';
			actions.push(
				{ label: 'Compare', primary: true, run: () => compareWithDisk?.(doc.path) },
				{ label: 'Use the Disk Version', run: () => void reloadDoc(doc) },
				{ label: 'Keep Mine', run: () => this.dismiss(text) },
			);
		} else if (doc.disk === 'deleted') {
			level = 'warning';
			text = 'This file was deleted from disk. Saving puts it back.';
		} else if (doc.lossy) {
			level = 'warning';
			text = `${encodingLabel(doc.encoding)} cannot hold every byte of this file: saving would change them.`;
			actions.push({ label: 'Reopen with Encoding…', primary: true, run: () => this.encodingMenu(this.bar, 'reopen') });
		} else if (doc.guessed) {
			text = `This file is not UTF-8. It was opened as ${encodingLabel(doc.encoding)}.`;
			actions.push({ label: 'Reopen with Encoding…', run: () => this.encodingMenu(this.bar, 'reopen') }, { label: 'Dismiss', run: () => this.dismiss(text) });
		} else if (doc.model.getLanguageId() === 'plaintext' && doc.model.getValueLength() >= largeFile) {
			text = 'A large file: highlighting and the minimap are off.';
			actions.push({ label: 'Dismiss', run: () => this.dismiss(text) });
		}
		if (!text || text === this.dismissed) {
			this.bar.hidden = true;
			return;
		}
		this.bar.hidden = false;
		this.bar.className = `editor-bar editor-bar-${level}`;
		const icon = codicon(level === 'warning' ? 'warning' : 'info');
		const span = document.createElement('span');
		span.className = 'editor-bar-text';
		span.textContent = text;
		const buttons = actions.map((action) => {
			const button = document.createElement('button');
			button.className = action.primary ? 'bar-button primary' : 'bar-button';
			button.textContent = action.label;
			button.addEventListener('click', action.run);
			return button;
		});
		this.bar.replaceChildren(icon, span, ...buttons);
	}

	private dismiss(text: string): void {
		this.dismissed = text;
		this.bar.hidden = true;
		this.editor?.focus();
	}

	private renderStatus(): void {
		const doc = this.doc;
		const editor = this.editor;
		const monaco = this.monaco;
		if (!doc || !editor || !monaco || doc.model.isDisposed()) {
			return;
		}
		const position = editor.getPosition();
		const options = doc.model.getOptions();
		const eol = doc.model.getEOL() === '\r\n' ? 'CRLF' : 'LF';
		const items: Array<{ text: string; title: string; run?: (anchor: HTMLElement) => void; cls?: string }> = [
			{ text: position ? `Ln ${position.lineNumber}, Col ${position.column}` : '', title: 'Go to Line', run: () => {
				editor.focus();
				void editor.getAction('editor.action.gotoLine')?.run();
			} },
			{ text: options.insertSpaces ? `Spaces: ${options.indentSize}` : `Tab Size: ${options.tabSize}`, title: 'Indentation', run: (a) => this.indentMenu(a) },
			{ text: shortEncoding(doc.encoding), title: `Encoding: ${encodingLabel(doc.encoding)}`, run: (a) => this.encodingMenu(a), cls: doc.guessed || doc.lossy ? 'warn' : undefined },
			{ text: eol, title: 'End of Line Sequence', run: (a) => this.eolMenu(a) },
			{ text: languageName(monaco, doc.model.getLanguageId()), title: 'Language' },
			// Markdown's preview, JSON's tree, a CSV's table, an SVG's picture, beside the text.
			...(viewerKind(doc.path) ? [{ text: `Open ${viewName(doc.path)}`, title: `Open ${viewName(doc.path)} to the Side (${keys('⇧⌘V', 'Ctrl+Shift+V')})`, run: () => openPath(doc.path, 'viewer', true) }] : []),
		];
		this.status.replaceChildren(...items.filter((i) => i.text).map((item) => {
			const button = document.createElement('button');
			button.className = `status-item${item.cls ? ` ${item.cls}` : ''}`;
			button.textContent = item.text;
			button.title = item.title;
			if (item.run) {
				const run = item.run;
				button.addEventListener('click', () => run(button));
			} else {
				button.disabled = true;
			}
			return button;
		}));
	}

	private indentMenu(anchor: HTMLElement): void {
		const model = this.doc!.model;
		const options = model.getOptions();
		const entries: MenuEntry[] = [
			...[2, 4, 8].map((size) => ({ label: `Spaces: ${size}`, checked: options.insertSpaces && options.indentSize === size, run: () => model.updateOptions({ insertSpaces: true, tabSize: size, indentSize: size }) })),
			'separator' as const,
			...[2, 4, 8].map((size) => ({ label: `Tabs, Size ${size}`, checked: !options.insertSpaces && options.tabSize === size, run: () => model.updateOptions({ insertSpaces: false, tabSize: size, indentSize: size }) })),
			'separator' as const,
			{ label: 'Convert Indentation to Spaces', run: () => void this.editor?.getAction('editor.action.indentationToSpaces')?.run() },
			{ label: 'Convert Indentation to Tabs', run: () => void this.editor?.getAction('editor.action.indentationToTabs')?.run() },
		];
		openMenu({ anchor, align: 'end' }, entries, 'Indentation');
	}

	private eolMenu(anchor: HTMLElement): void {
		const model = this.doc!.model;
		const monaco = this.monaco!;
		const crlf = model.getEOL() === '\r\n';
		openMenu({ anchor, align: 'end' }, [
			{ label: 'LF', checked: !crlf, run: () => model.pushEOL(monaco.editor.EndOfLineSequence.LF) },
			{ label: 'CRLF', checked: crlf, run: () => model.pushEOL(monaco.editor.EndOfLineSequence.CRLF) },
		], 'End of line sequence');
	}

	/** Reopen reads the file again in another encoding; Save writes it in one. */
	encodingMenu(anchor: HTMLElement, mode?: 'reopen' | 'save'): void {
		const doc = this.doc!;
		if (!mode) {
			openMenu({ anchor, align: 'end' }, [
				{ label: 'Reopen with Encoding…', run: () => this.encodingMenu(anchor, 'reopen') },
				{ label: 'Save with Encoding…', run: () => this.encodingMenu(anchor, 'save') },
			], 'Encoding');
			return;
		}
		const entries: MenuEntry[] = encodings.map((encoding) => ({
			label: encodingLabels[encoding],
			checked: encoding === doc.encoding,
			run: () => void (mode === 'reopen' ? this.reopenWith(encoding) : this.saveWith(encoding)),
		}));
		openMenu({ anchor, align: 'end' }, entries, mode === 'reopen' ? 'Reopen with encoding' : 'Save with encoding');
	}

	private async reopenWith(encoding: Encoding): Promise<void> {
		const doc = this.doc!;
		if (doc.dirty && !(await settleUnsaved([doc], 'it is read again'))) {
			return;
		}
		await reloadDoc(doc, encoding);
	}

	private async saveWith(encoding: Encoding): Promise<void> {
		await saveDoc(this.doc!, { encoding, force: false });
	}

	save(): Promise<unknown> {
		return this.doc ? saveDoc(this.doc) : Promise.resolve();
	}

	async revert(): Promise<void> {
		if (this.doc) {
			await reloadDoc(this.doc, this.doc.guessed ? undefined : this.doc.encoding);
		}
	}

	/** Runs one of Monaco's own actions on this editor (find, font zoom, …). */
	run(action: string): void {
		const editor = this.editor;
		if (editor) {
			editor.focus();
			void editor.getAction(action)?.run();
		}
	}

	private viewStateTimer = 0;

	private scheduleViewState(): void {
		clearTimeout(this.viewStateTimer);
		this.viewStateTimer = window.setTimeout(() => this.saveViewState(), 800);
	}

	private saveViewState(): void {
		const state = this.editor?.saveViewState();
		if (!state) {
			return;
		}
		const all = readViewStates();
		const key = `${viewStateFolder}|${this.stateKey}`;
		delete all[key];
		all[key] = state;
		const keys = Object.keys(all);
		for (const old of keys.slice(0, Math.max(0, keys.length - viewStateLimit))) {
			delete all[old];
		}
		try {
			localStorage.setItem(viewStateKey, JSON.stringify(all));
		} catch {
			// A full store loses where the cursor was, nothing more.
		}
	}

	private restoreViewState(): void {
		const state = readViewStates()[`${viewStateFolder}|${this.stateKey}`];
		if (state && typeof state === 'object') {
			try {
				this.editor?.restoreViewState(state as Monaco.editor.ICodeEditorViewState);
			} catch {
				// A view state from another version of the file or of Monaco.
			}
		}
	}

	focus(): void {
		this.editor?.focus();
	}

	dispose(): void {
		this.disposed = true;
		clearTimeout(this.viewStateTimer);
		clearTimeout(this.selectionTimer);
		if (this.editor) {
			window.hoverdeck.chat.selection(this.path, []);
		}
		this.saveViewState();
		for (const fn of this.cleanup.splice(0)) {
			fn();
		}
		if (this.editor) {
			forgetEditor(this.editor);
			this.editor.dispose();
		}
		if (this.doc) {
			releaseDoc(this.doc);
		}
		panels.delete(this.id);
	}
}
