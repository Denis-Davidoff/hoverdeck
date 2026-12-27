// A page's context menu. Native, on purpose: a native menu is drawn above every view,
// where an HTML menu could not reach over the page.
import { clipboard, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { isOpenable } from './address';
import { clip } from './prompts';
import { pageTranslateItems, selectionTranslateItem } from './translate';

export interface ContextMenuActions {
	/** A link the user opens from the page: a mini window, as a link the page opens itself. */
	openInMini(url: string): void;
	openInNewTab(url: string): void;
	search(text: string): void;
	inspect(x: number, y: number): void;
	/** Back or forward, through the tab's pictures (browserTabs.ts `step`). */
	step(delta: -1 | 1): void;
	/** Opens the ad blocker's picker on what is under the pointer, or on what looks like advertising; absent where it cannot. */
	hide?(mode: 'element' | 'scan', x: number, y: number): void;
}

export async function showContextMenu(window: BrowserWindow, contents: WebContents, params: ContextMenuParams, actions: ContextMenuActions, extensions: MenuItemConstructorOptions[] = []): Promise<void> {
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
			{ label: 'Open Link in Mini Window', click: () => actions.openInMini(params.linkURL) },
			{ label: 'Open Link in New Tab', click: () => actions.openInNewTab(params.linkURL) },
			{ label: 'Copy Link Address', click: () => clipboard.writeText(params.linkURL) },
		]);
	}

	if (params.mediaType === 'image' && params.srcURL) {
		section([
			...(isOpenable(params.srcURL) ? [{ label: 'Open Image in Mini Window', click: () => actions.openInMini(params.srcURL) }, { label: 'Open Image in New Tab', click: () => actions.openInNewTab(params.srcURL) }] : []),
			{ label: 'Copy Image', click: () => contents.copyImageAt(params.x, params.y) },
			{ label: 'Save Image As…', click: () => contents.downloadURL(params.srcURL) },
		]);
	}

	const selected = params.selectionText.trim();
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
			...(selected && params.formControlType !== 'input-password' ? selectionTranslateItem(contents, selected, params.x, params.y) : []),
		]);
	} else if (selected) {
		const text = selected;
		section([
			{ label: 'Copy', click: () => contents.copy() },
			{ label: `Search Google for “${clip(text.replace(/\s+/g, ' '), 30)}”`, click: () => actions.search(text) },
			...selectionTranslateItem(contents, text, params.x, params.y),
		]);
	}

	if (!params.linkURL && params.mediaType === 'none' && !params.isEditable && !selected) {
		const history = contents.navigationHistory;
		section([
			{ label: 'Back', enabled: history.canGoBack(), click: () => actions.step(-1) },
			{ label: 'Forward', enabled: history.canGoForward(), click: () => actions.step(1) },
			{ label: 'Reload', click: () => contents.reload() },
		]);
		section(await pageTranslateItems(contents));
	}

	const hide = actions.hide;
	if (hide) {
		section([
			{ label: 'Hide Element…', click: () => hide('element', params.x, params.y) },
			{ label: 'Find Ads on This Page…', click: () => hide('scan', params.x, params.y) },
		]);
	}

	// Chrome extensions' own items (`chrome.contextMenus`), as Chrome puts them.
	section(extensions);
	section([{ label: 'Inspect Element', click: () => actions.inspect(params.x, params.y) }]);
	// Asking the page took a moment: it, or its window, may have gone meanwhile.
	if (window.isDestroyed() || contents.isDestroyed()) {
		return;
	}
	Menu.buildFromTemplate(items).popup({ window, frame: params.frame ?? undefined });
}
