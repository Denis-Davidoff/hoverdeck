// A page's context menu. Native, on purpose: a native menu is drawn above every view,
// where an HTML menu could not reach over the page.
import { clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { isOpenable } from './address';
import { clip } from './prompts';

export interface ContextMenuActions {
	openInNewTab(url: string): void;
	search(text: string): void;
	inspect(x: number, y: number): void;
}

export function showContextMenu(window: BrowserWindow, contents: WebContents, params: ContextMenuParams, actions: ContextMenuActions): void {
	const items: MenuItemConstructorOptions[] = [];
	const section = (entries: MenuItemConstructorOptions[]): void => {
		if (entries.length) {
			if (items.length) {
				items.push({ type: 'separator' });
			}
			items.push(...entries);
		}
	};

	if (params.misspelledWord) {
		section([
			...params.dictionarySuggestions.slice(0, 5).map((word) => ({ label: word, click: () => contents.replaceMisspelling(word) })),
			{ label: 'Add to Dictionary', click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord) },
		]);
	}

	if (params.linkURL && isOpenable(params.linkURL)) {
		section([
			{ label: 'Open Link in New Tab', click: () => actions.openInNewTab(params.linkURL) },
			{ label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) },
		]);
	}

	if (params.mediaType === 'image' && params.srcURL) {
		section([
			...(isOpenable(params.srcURL) ? [{ label: 'Open Image in New Tab', click: () => actions.openInNewTab(params.srcURL) }] : []),
			{ label: 'Copy Image', click: () => contents.copyImageAt(params.x, params.y) },
			{ label: 'Save Image As…', click: () => contents.downloadURL(params.srcURL) },
		]);
	}

	const flags = params.editFlags;
	if (params.isEditable) {
		section([
			{ label: 'Undo', enabled: flags.canUndo, click: () => contents.undo() },
			{ label: 'Redo', enabled: flags.canRedo, click: () => contents.redo() },
			{ type: 'separator' },
			{ label: 'Cut', enabled: flags.canCut, click: () => contents.cut() },
			{ label: 'Copy', enabled: flags.canCopy, click: () => contents.copy() },
			{ label: 'Paste', enabled: flags.canPaste, click: () => contents.paste() },
			{ label: 'Select All', enabled: flags.canSelectAll, click: () => contents.selectAll() },
		]);
	} else if (params.selectionText.trim()) {
		const text = params.selectionText.trim();
		section([
			{ label: 'Copy', click: () => contents.copy() },
			{ label: `Search Google for “${clip(text.replace(/\s+/g, ' '), 30)}”`, click: () => actions.search(text) },
		]);
	}

	if (!params.linkURL && params.mediaType === 'none' && !params.isEditable && !params.selectionText.trim()) {
		const history = contents.navigationHistory;
		section([
			{ label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
			{ label: 'Forward', enabled: history.canGoForward(), click: () => history.goForward() },
			{ label: 'Reload', click: () => contents.reload() },
		]);
	}

	section([{ label: 'Inspect Element', click: () => actions.inspect(params.x, params.y) }]);
	Menu.buildFromTemplate(items).popup({ window, frame: params.frame ?? undefined });
}
