// Text the chat shows in a tab of its own: a tool call's input or output, an attachment's
// text, the before and after of a change. Read-only Monaco — one editor, or the diff editor for
// two texts — and plain text unless the chat names a language, for the reason the extension
// opens them as plain text: a page's words can hold `[x](command:…)`.
//
// The texts live here, in memory, by key; the panel's params hold only the key, so a layout
// saved with such a tab carries no text. After a restart the tab says the text is gone.
import type * as Monaco from 'monaco-editor';
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import { codicon, type TabParams } from '../iconTab';
import { editorFont } from './editorPanel';
import { forgetEditor, noteEditor } from './focus';
import { currentTheme, ensureGrammar, loadMonaco, languageFor } from './monaco';

export interface ChatTextParams {
	readonly key: string;
	readonly title: string;
	/** A file name the language is guessed from (`.txt` reads as plain text). */
	readonly name: string;
	/** For a comparison: the key of the text on the left. */
	readonly before?: string;
}

/** The texts, by key; the newest 50 are kept. */
const texts = new Map<string, string>();
const keep = 50;

export function rememberChatText(text: string): string {
	const key = crypto.randomUUID();
	texts.set(key, text);
	while (texts.size > keep) {
		texts.delete(texts.keys().next().value!);
	}
	return key;
}

export function chatTextPanelId(params: ChatTextParams): string {
	return `chat-text:${params.before ?? ''}:${params.key}`;
}

export function isChatTextParams(value: unknown): value is ChatTextParams {
	const v = value as Partial<ChatTextParams> | null;
	return !!v && typeof v.key === 'string' && typeof v.title === 'string' && typeof v.name === 'string' && (v.before === undefined || typeof v.before === 'string');
}

export class ChatTextPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly bar = document.createElement('div');
	private readonly host = document.createElement('div');
	private readonly message = document.createElement('div');
	private api: DockviewPanelApi | undefined;
	private editor: Monaco.editor.IStandaloneCodeEditor | undefined;
	private diff: Monaco.editor.IStandaloneDiffEditor | undefined;
	private readonly models: Monaco.editor.ITextModel[] = [];
	private readonly cleanup: Array<() => void> = [];
	private disposed = false;

	constructor(readonly id: string) {
		this.element.className = 'editor-panel';
		this.bar.className = 'editor-bar editor-bar-info';
		this.host.className = 'editor-host';
		this.message.className = 'editor-message';
		this.message.hidden = true;
		this.element.append(this.bar, this.host, this.message);
	}

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		const p = params.params as ChatTextParams;
		this.api.setTitle(p.title);
		this.api.updateParameters({ icon: p.before !== undefined ? 'diff' : 'output' } satisfies TabParams as Record<string, unknown>);
		void this.load(p);
	}

	private async load(p: ChatTextParams): Promise<void> {
		const after = texts.get(p.key);
		const before = p.before !== undefined ? texts.get(p.before) : undefined;
		if (after === undefined || (p.before !== undefined && before === undefined)) {
			this.host.hidden = true;
			this.message.hidden = false;
			this.message.textContent = 'This text came from the chat and is no longer kept. Open it from the chat again.';
			return;
		}
		const monaco = await loadMonaco();
		if (this.disposed) {
			return;
		}
		const language = languageFor(monaco, p.name);
		await ensureGrammar(language);
		if (this.disposed) {
			return;
		}
		const options = { theme: currentTheme(), fontFamily: editorFont.family, fontSize: editorFont.size, automaticLayout: false, readOnly: true, domReadOnly: true, scrollBeyondLastLine: false };
		const make = (text: string): Monaco.editor.ITextModel => {
			const model = monaco.editor.createModel(text, language);
			this.models.push(model);
			return model;
		};
		let editors: Monaco.editor.ICodeEditor[];
		if (before !== undefined) {
			const diff = monaco.editor.createDiffEditor(this.host, { ...options, renderSideBySide: true, originalEditable: false, ignoreTrimWhitespace: false });
			diff.setModel({ original: make(before), modified: make(after) });
			this.diff = diff;
			editors = [diff.getOriginalEditor(), diff.getModifiedEditor()];
			this.bar.replaceChildren(codicon('diff'), Object.assign(document.createElement('span'), { className: 'editor-bar-text', textContent: 'Left: before. Right: after. Read-only, from the chat.' }));
		} else {
			this.editor = monaco.editor.create(this.host, { ...options, model: make(after) });
			editors = [this.editor];
			this.bar.replaceChildren(codicon('output'), Object.assign(document.createElement('span'), { className: 'editor-bar-text', textContent: 'Read-only, from the chat.' }));
		}
		const resize = new ResizeObserver(() => (this.diff ?? this.editor)?.layout());
		resize.observe(this.host);
		const listeners = editors.flatMap((editor) => [editor.onDidFocusEditorText(() => noteEditor(editor)), editor.onDidBlurEditorText(() => forgetEditor(editor))]);
		this.cleanup.push(() => resize.disconnect(), () => listeners.forEach((l) => l.dispose()), () => editors.forEach(forgetEditor));
	}

	focus(): void {
		(this.diff?.getModifiedEditor() ?? this.editor)?.focus();
	}

	dispose(): void {
		this.disposed = true;
		for (const fn of this.cleanup.splice(0)) {
			fn();
		}
		this.diff?.dispose();
		this.editor?.dispose();
		this.models.forEach((model) => model.dispose());
	}
}
