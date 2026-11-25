// Which Monaco editor has the keyboard, for commands that arrive from the application menu
// (Undo, Select All) and must act on it rather than on the page's focused element.
import type * as Monaco from 'monaco-editor';

let focused: Monaco.editor.ICodeEditor | undefined;

export function noteEditor(editor: Monaco.editor.ICodeEditor): void {
	focused = editor;
}

export function forgetEditor(editor: Monaco.editor.ICodeEditor): void {
	if (focused === editor) {
		focused = undefined;
	}
}

/** The editor whose text has the focus now, if any. */
export function focusedEditor(): Monaco.editor.ICodeEditor | undefined {
	return focused?.hasTextFocus() ? focused : undefined;
}
