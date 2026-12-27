// The application menu. Its accelerators are what make Cmd+T, Cmd+W, Cmd+L and Cmd+R work
// while a page has the keyboard: key events inside a WebContentsView go to the page, never
// to the application renderer, but the menu sees them first.
import { basename } from 'node:path';
import { app, BrowserWindow, Menu, type MenuItemConstructorOptions } from 'electron';
import { Channel, type AppCommand } from '../shared/api';
import { miniCommand } from './miniWindow';

function command(label: string, accelerator: string, name: AppCommand): MenuItemConstructorOptions {
	return {
		label,
		...(accelerator ? { accelerator } : {}),
		click: (_item, window) => {
			const target = window instanceof BrowserWindow ? window : BrowserWindow.getFocusedWindow();
			if (target && !miniCommand(target, name)) {
				target.webContents.send(Channel.Command, name);
			}
		},
	};
}

export interface MenuContext {
	readonly dev: boolean;
	readonly recent: readonly string[];
	/** Opens a recent folder in the window the menu acted on. */
	readonly openRecent: (window: BrowserWindow, folder: string) => void;
	/** HoverDeck as the system's browser (defaultBrowser.ts). */
	readonly defaultBrowser: {
		/** This copy can be: on macOS, its bundle declares http and https. */
		readonly possible: boolean;
		readonly current: boolean;
		make(): void;
	};
}

export function installMenu({ dev, recent, openRecent, defaultBrowser }: MenuContext): void {
	const mac = process.platform === 'darwin';
	// Disabled with a reason in its label rather than hidden: the item is how someone learns the
	// application can be their browser, and a development copy cannot (it is Electron's bundle).
	const defaultItem: MenuItemConstructorOptions = defaultBrowser.current
		? { label: 'HoverDeck Is Your Default Browser', enabled: false }
		: defaultBrowser.possible
			? { label: 'Set as Default Browser…', click: () => defaultBrowser.make() }
			: { label: 'Set as Default Browser… (needs the HoverDeck app bundle)', enabled: false };
	const template: MenuItemConstructorOptions[] = [
		...(mac
			? [{
				label: app.name,
				submenu: [
					{ role: 'about' as const },
					{ type: 'separator' as const },
					defaultItem,
					{ type: 'separator' as const },
					{ role: 'services' as const },
					{ type: 'separator' as const },
					{ role: 'hide' as const },
					{ role: 'hideOthers' as const },
					{ role: 'unhide' as const },
					{ type: 'separator' as const },
					{ role: 'quit' as const },
				],
			}]
			: []),
		{
			label: 'File',
			submenu: [
				command('New Browser Tab', 'CmdOrCtrl+T', 'newBrowserTab'),
				// VS Code's chord for a new terminal.
				command('New Terminal', 'Ctrl+Shift+`', 'newTerminal'),
				{ type: 'separator' },
				command('Open Folder…', 'CmdOrCtrl+O', 'openFolder'),
				{
					label: 'Open Recent',
					enabled: recent.length > 0,
					submenu: recent.map((folder) => ({
						label: `${basename(folder)} — ${folder}`,
						click: (_item, window) => {
							const target = window instanceof BrowserWindow ? window : BrowserWindow.getFocusedWindow();
							if (target) {
								openRecent(target, folder);
							}
						},
					})),
				},
				command('Close Folder', '', 'closeFolder'),
				{ type: 'separator' },
				command('Save', 'CmdOrCtrl+S', 'save'),
				command('Save All', 'Alt+CmdOrCtrl+S', 'saveAll'),
				command('Revert File', '', 'revert'),
				{ type: 'separator' },
				command('Close Tab', 'CmdOrCtrl+W', 'closeTab'),
				...(mac ? [] : [{ type: 'separator' as const }, defaultItem, { type: 'separator' as const }, { role: 'quit' as const }]),
			],
		},
		// The roles are what make Cmd+C / Cmd+V work in the address bar on macOS.
		{
			label: 'Edit',
			submenu: [
				{ role: 'undo' },
				{ role: 'redo' },
				{ type: 'separator' },
				{ role: 'cut' },
				{ role: 'copy' },
				{ role: 'paste' },
				{ role: 'selectAll' },
				{ type: 'separator' },
				command('Find in Page…', 'CmdOrCtrl+F', 'find'),
				...(mac ? [command('Clear Terminal', 'Cmd+K', 'clearTerminal')] : []),
			],
		},
		{
			label: 'View',
			submenu: [
				command('Command Palette…', 'Shift+CmdOrCtrl+P', 'commandPalette'),
				command('Explorer', 'Shift+CmdOrCtrl+E', 'focusExplorer'),
				command('Toggle Sidebar', 'CmdOrCtrl+B', 'toggleSidebar'),
				command('Toggle Chat', 'CmdOrCtrl+Alt+B', 'toggleChat'),
				// A Markdown preview, a JSON tree, a CSV's table beside the text; from a view, its text.
				command('Open Preview', 'Shift+CmdOrCtrl+V', 'openPreview'),
				{ type: 'separator' },
				command('Reload Page', 'CmdOrCtrl+R', 'reload'),
				command('Reload Page Ignoring Cache', 'Shift+CmdOrCtrl+R', 'hardReload'),
				{ type: 'separator' },
				// Page zoom, never the application's: the roles would zoom the workbench.
				command('Zoom In', 'CmdOrCtrl+=', 'zoomIn'),
				{ ...command('Zoom In', 'CmdOrCtrl+Plus', 'zoomIn'), visible: false, acceleratorWorksWhenHidden: true },
				command('Zoom Out', 'CmdOrCtrl+-', 'zoomOut'),
				command('Actual Size', 'CmdOrCtrl+0', 'zoomReset'),
				{ type: 'separator' },
				// The ad blocker's own filters (adblock.ts): pointed at in the page, listed in a tab.
				command('Hide Element on Page…', 'Alt+Shift+CmdOrCtrl+H', 'hideElement'),
				command('Find Ads on Page…', '', 'findAds'),
				command('My Filters', '', 'filters'),
				{ type: 'separator' },
				command('Page Developer Tools', 'Alt+CmdOrCtrl+I', 'devtools'),
				command('Process Explorer', '', 'processExplorer'),
				{ role: 'togglefullscreen' },
				...(dev ? [{ type: 'separator' as const }, { role: 'toggleDevTools' as const, label: 'Application Developer Tools', accelerator: 'Alt+Shift+CmdOrCtrl+I' }] : []),
			],
		},
		{
			label: 'Go',
			submenu: [
				command('Back', 'CmdOrCtrl+[', 'goBack'),
				command('Forward', 'CmdOrCtrl+]', 'goForward'),
				{ type: 'separator' },
				command('Focus Address Bar', 'CmdOrCtrl+L', 'focusAddressBar'),
				command('Go to File…', 'CmdOrCtrl+P', 'quickOpen'),
			],
		},
		{ role: 'windowMenu' },
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}
