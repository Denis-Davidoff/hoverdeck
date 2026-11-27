// The chat's file icons in the desktop app. In VS Code the chat reads the editor's file icon theme
// (`src/chat/fileIconTheme.ts`: `workbench.iconTheme`, then the extension contributing it); here
// there is no editor, so a stand-in extension contributes the Material Icon Theme that
// `scripts/vendor-file-icons.mjs` writes beside the icons as `theme.json`, and the setting names it
// by default. The extension's loader then reads it unchanged, and the Files tab, messages and chips
// draw the same colour icons as the application's Explorer.
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { nativeTheme } from 'electron';
import * as vscode from './vscode';

const themeId = 'hoverdeck-material-icons';

/** `out/renderer/file-icons/theme.json` once built; the public folder while `npm run dev` serves it. */
function themeFile(): string | undefined {
	return [join(__dirname, '../renderer/file-icons/theme.json'), join(__dirname, '../../src/renderer/public/file-icons/theme.json')].find((path) => existsSync(path));
}

let installed = false;
export function installFileIconTheme(): void {
	if (installed) {
		return;
	}
	installed = true;
	const file = themeFile();
	if (!file) {
		return;
	}
	const folder = dirname(file);
	vscode.setStandInExtension('hoverdeck.material-icons', {
		id: 'hoverdeck.material-icons',
		isActive: true,
		extensionPath: folder,
		extensionUri: vscode.Uri.file(folder),
		exports: undefined,
		activate: async () => undefined,
		packageJSON: { name: 'material-icons', publisher: 'hoverdeck', contributes: { iconThemes: [{ id: themeId, label: 'Material Icon Theme', path: './theme.json' }] } },
	});
	vscode.setStandInDefault('workbench.iconTheme', themeId);
	// A few icons have a light variant; the table is built for the appearance in force.
	nativeTheme.on('updated', () => vscode.colorThemeChanged());
}
