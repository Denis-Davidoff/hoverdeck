// The application's browser tabs as VS Code's `browser` proposal shows them to the chat
// (`window.browserTabs` in the shim): one object per tab, the same one for the tab's whole
// life — the chat's controller keys its own tab ids on that identity — whose
// `startCDPSession` is a scoped channel over the page's debugger (`cdpProxy.ts`).
import type { TabId } from '../../shared/api';
import type { BrowserTabs } from '../browserTabs';
import { startProxySession } from './cdpProxy';
import * as vscode from './vscode';

class DesktopBrowserTab implements vscode.BrowserTabLike {
	constructor(readonly id: TabId, private readonly tabs: BrowserTabs) {}

	get url(): string {
		return this.tabs.contentsOf(this.id)?.getURL() ?? '';
	}

	get title(): string {
		return this.tabs.contentsOf(this.id)?.getTitle() ?? '';
	}

	get icon(): unknown {
		const favicon = this.tabs.faviconOf(this.id);
		return favicon && /^https?:/.test(favicon) ? vscode.Uri.parse(favicon) : new vscode.ThemeIcon('globe');
	}

	async startCDPSession(): Promise<unknown> {
		const contents = this.tabs.contentsOf(this.id);
		if (!contents) {
			throw new Error('The browser tab is closed.');
		}
		return startProxySession(contents);
	}

	async close(): Promise<void> {
		this.tabs.close(this.id);
	}
}

export interface BrowserOpener {
	/** Opens a browser tab in the window; answers its id once the renderer has made it. */
	open(url: string, background: boolean): Promise<TabId | undefined>;
}

/** Binds one window's tabs to the shim; answers what undoes it. */
export function bridgeBrowserTabs(tabs: BrowserTabs, opener: BrowserOpener): () => void {
	const objects = new Map<TabId, DesktopBrowserTab>();
	const objectOf = (id: TabId): DesktopBrowserTab => {
		let tab = objects.get(id);
		if (!tab) {
			tab = new DesktopBrowserTab(id, tabs);
			objects.set(id, tab);
		}
		return tab;
	};
	/** Tabs the chat asked for, by id: their open resolves when main has made them. */
	const waiting = new Map<TabId, (tab: DesktopBrowserTab) => void>();
	vscode.setBrowserSource({
		tabs: () => tabs.ids().map(objectOf),
		active: () => (tabs.active ? objectOf(tabs.active) : undefined),
		async open(url, options) {
			// `preserveFocus` is VS Code's "shown in front, the keyboard left where it is" (how the
			// agents' browser_navigate opens a tab), not a tab in the background.
			const id = await opener.open(url, !!options?.background);
			if (!id) {
				throw new Error('The browser tab could not be opened.');
			}
			if (tabs.contentsOf(id)) {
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
	return tabs.listen({
		opened: (id) => {
			const tab = objectOf(id);
			vscode.browserEvents.opened.fire(tab);
			waiting.get(id)?.(tab);
			waiting.delete(id);
		},
		closed: (id) => {
			const tab = objects.get(id);
			objects.delete(id);
			if (tab) {
				vscode.browserEvents.closed.fire(tab);
			}
		},
		changed: (id) => vscode.browserEvents.state.fire(objectOf(id)),
		activated: (id) => vscode.browserEvents.active.fire(id ? objectOf(id) : undefined),
	});
}
