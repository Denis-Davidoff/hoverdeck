// The application's browser tabs as VS Code's `browser` proposal shows them to the chat
// (`window.browserTabs` in the shim): one object per tab, the same one for the tab's whole
// life — the chat's controller keys its own tab ids on that identity — whose
// `startCDPSession` is a scoped channel over the page's debugger (`cdpProxy.ts`).
//
// Every window's tabs, in one list: the chat's agents work across windows, and a tab moved to
// another window with its project (`BrowserTabs.release` / `take`) is the same object, found
// in its new window by its id.
import type { TabId } from '../../shared/api';
import type { BrowserTabs } from '../browserTabs';
import { startProxySession } from './cdpProxy';
import * as vscode from './vscode';

/** What the bridge needs of the windows: each one's tabs, and which window the chat acts in now. */
export interface BrowserWindows {
	/** Every window's tabs, in window order. */
	all(): readonly BrowserTabs[];
	/** The window the chat acts in now (focused, else the last focused). */
	current(): BrowserTabs | undefined;
	/** Opens a browser tab in the current window; answers its id once the renderer has made it. */
	open(url: string, background: boolean): Promise<TabId | undefined>;
}

class DesktopBrowserTab implements vscode.BrowserTabLike {
	constructor(readonly id: TabId, private readonly owner: (id: TabId) => BrowserTabs | undefined) {}

	private get contents() {
		return this.owner(this.id)?.contentsOf(this.id);
	}

	get url(): string {
		return this.contents?.getURL() ?? '';
	}

	get title(): string {
		return this.contents?.getTitle() ?? '';
	}

	get icon(): unknown {
		const favicon = this.owner(this.id)?.faviconOf(this.id);
		return favicon && /^https?:/.test(favicon) ? vscode.Uri.parse(favicon) : new vscode.ThemeIcon('globe');
	}

	async startCDPSession(): Promise<unknown> {
		const contents = this.contents;
		if (!contents) {
			throw new Error('The browser tab is closed.');
		}
		return startProxySession(contents);
	}

	async close(): Promise<void> {
		this.owner(this.id)?.close(this.id);
	}
}

/** The bridge: set as the shim's browser source; `watch` each window's tabs once it exists. */
export interface BrowserBridge {
	/** Follows one window's tabs; answers what undoes it. Watching twice is a no-op. */
	watch(tabs: BrowserTabs): () => void;
	dispose(): void;
}

export function bridgeBrowserWindows(windows: BrowserWindows): BrowserBridge {
	const objects = new Map<TabId, DesktopBrowserTab>();
	const ownerOf = (id: TabId): BrowserTabs | undefined => windows.all().find((tabs) => !!tabs.contentsOf(id));
	const objectOf = (id: TabId): DesktopBrowserTab => {
		let tab = objects.get(id);
		if (!tab) {
			tab = new DesktopBrowserTab(id, ownerOf);
			objects.set(id, tab);
		}
		return tab;
	};
	/** Tabs the chat asked for, by id: their open resolves when main has made them. */
	const waiting = new Map<TabId, (tab: DesktopBrowserTab) => void>();
	const watched = new Map<BrowserTabs, () => void>();
	vscode.setBrowserSource({
		tabs: () => windows.all().flatMap((tabs) => tabs.ids()).map(objectOf),
		active: () => {
			const active = windows.current()?.active;
			return active ? objectOf(active) : undefined;
		},
		async open(url, options) {
			// `preserveFocus` is VS Code's "shown in front, the keyboard left where it is" (how the
			// agents' browser_navigate opens a tab), not a tab in the background.
			const id = await windows.open(url, !!options?.background);
			if (!id) {
				throw new Error('The browser tab could not be opened.');
			}
			if (ownerOf(id)) {
				return objectOf(id);
			}
			return new Promise<DesktopBrowserTab>((resolve, reject) => {
				const timer = setTimeout(() => {
					waiting.delete(id);
					reject(new Error('The browser tab did not open in time.'));
				}, 10_000);
				waiting.set(id, (tab) => {
					clearTimeout(timer);
					resolve(tab);
				});
			});
		},
	});
	return {
		watch(tabs) {
			if (watched.has(tabs)) {
				return () => {};
			}
			const unlisten = tabs.listen({
				opened: (id) => {
					const fresh = !objects.has(id);
					const tab = objectOf(id);
					if (fresh) {
						vscode.browserEvents.opened.fire(tab);
					}
					waiting.get(id)?.(tab);
					waiting.delete(id);
				},
				closed: (id) => {
					// A tab another window still holds was moved, not closed.
					if (ownerOf(id)) {
						return;
					}
					const tab = objects.get(id);
					objects.delete(id);
					if (tab) {
						vscode.browserEvents.closed.fire(tab);
					}
				},
				changed: (id) => vscode.browserEvents.state.fire(objectOf(id)),
				activated: (id) => {
					if (tabs === windows.current()) {
						vscode.browserEvents.active.fire(id ? objectOf(id) : undefined);
					}
				},
			});
			const undo = (): void => {
				if (watched.delete(tabs)) {
					unlisten();
				}
			};
			watched.set(tabs, undo);
			return undo;
		},
		dispose() {
			for (const undo of [...watched.values()]) {
				undo();
			}
			objects.clear();
		},
	};
}
