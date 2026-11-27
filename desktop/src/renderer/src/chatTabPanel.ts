// A chat tab of the workbench: what VS Code's chat opens as an editor tab ("Move to a new tab" of
// a conversation or a terminal), here a dockview panel holding the chat's page in a frame of its
// own (`hoverdeck-chat://view/index.html?w=<key>`, served by main/chat/host.ts). A provider of
// its own runs behind it in main: its conversations and terminals are live, as in the side chat.
//
// The panel keeps only the provider's identity in a saved layout; the key its page loads under is
// asked of main again (`restorePanel`) after a restart, a reload, or a move to another window.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';

const chatOrigin = 'hoverdeck-chat://view';

export interface ChatTabParams {
	/** The key its page loads under, while this page of the application lives. */
	readonly key?: string;
	/** The provider's identity: what a saved layout keeps. */
	readonly identity?: string;
	readonly icon?: string;
}

export function isChatTabParams(value: unknown): value is ChatTabParams {
	const params = value as ChatTabParams | undefined;
	return !!params && typeof params === 'object' && (params.identity === undefined || typeof params.identity === 'string');
}

/** The chat tabs open in this page, by the key their page loads under. */
const byKey = new Map<string, ChatTabPanel>();
/** And by dockview panel id. */
const byPanel = new Map<string, ChatTabPanel>();

export function chatTabByKey(key: string): ChatTabPanel | undefined {
	return byKey.get(key);
}

export function chatTabPanel(panelId: string): ChatTabPanel | undefined {
	return byPanel.get(panelId);
}

let installed = false;

/** Messages between the chat tabs' frames and main; installed once. */
function install(): void {
	if (installed) {
		return;
	}
	installed = true;
	window.addEventListener('message', (event) => {
		if (event.origin !== chatOrigin) {
			return;
		}
		const panel = [...byKey.values()].find((p) => p.frame.contentWindow === event.source);
		const data = event.data as { channel?: unknown; message?: unknown } | undefined;
		if (panel?.key && data?.channel === 'hoverdeck-chat') {
			window.hoverdeck.chat.postPanel(panel.key, data.message);
		}
	});
	window.hoverdeck.chat.onPanelMessage((key, message) => byKey.get(key)?.receive(message));
}

export class ChatTabPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	readonly frame = document.createElement('iframe');
	key: string | undefined;
	private api: DockviewPanelApi | undefined;
	private ready = false;
	private readonly waiting: unknown[] = [];
	private loads = 0;
	/** Let go of without ending it: its project moves to another window, which takes it up. */
	private detached = false;
	/** Closed by the chat itself (it emptied): main knows already. */
	private closedByChat = false;
	private readonly cleanup: Array<() => void> = [];

	constructor(private readonly id: string) {
		install();
		this.element.className = 'chat-tab-panel';
		this.frame.className = 'chat-frame';
		this.frame.title = 'HoverDeck chat';
		this.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
		this.frame.addEventListener('load', () => {
			this.ready = true;
			for (const message of this.waiting.splice(0)) {
				this.receive(message);
			}
		});
		this.element.append(this.frame);
		byPanel.set(id, this);
	}

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		const given = params.params as ChatTabParams | undefined;
		const visibility = params.api.onDidVisibilityChange(() => this.tellVisible());
		this.cleanup.push(() => visibility.dispose());
		if (given?.key) {
			// Opened by the chat just now: main made its page.
			this.bind(given.key);
		} else if (given?.identity) {
			void window.hoverdeck.chat.restorePanel(given.identity).then((key) => {
				if (key && this.api) {
					this.bind(key);
					this.load();
				} else {
					// The chat has no such tab any more: nothing to show.
					this.closedByChat = true;
					this.api?.close();
				}
			});
		} else {
			this.closedByChat = true;
			queueMicrotask(() => this.api?.close());
		}
	}

	private bind(key: string): void {
		this.key = key;
		byKey.set(key, this);
		this.tellVisible();
	}

	private tellVisible(): void {
		if (this.key) {
			window.hoverdeck.chat.setPanelVisible(this.key, !!this.api?.isVisible);
		}
	}

	/** Loads the page again; the address changes so nothing cached answers. */
	load(): void {
		if (!this.key) {
			return;
		}
		this.ready = false;
		this.waiting.length = 0;
		this.frame.src = `${chatOrigin}/index.html?w=${encodeURIComponent(this.key)}&v=${++this.loads}`;
	}

	/**
	 * The page says it is ready while it runs, before its `load` event: main's answers can come
	 * first, and are kept until then (a draft handed over is said once).
	 */
	receive(message: unknown): void {
		if (this.ready) {
			this.frame.contentWindow?.postMessage({ channel: 'hoverdeck-chat', message }, chatOrigin);
		} else if (this.waiting.length < 500) {
			this.waiting.push(message);
		}
	}

	focus(): void {
		this.frame.focus();
	}

	/** Its project leaves for another window, which restores it from the layout handed over. */
	detach(): void {
		this.detached = true;
	}

	reattach(): void {
		this.detached = false;
	}

	/** The chat closed it: dispose without telling main again. */
	closeFromChat(): void {
		this.closedByChat = true;
		this.api?.close();
	}

	dispose(): void {
		for (const dispose of this.cleanup.splice(0)) {
			dispose();
		}
		byPanel.delete(this.id);
		if (this.key && byKey.get(this.key) === this) {
			byKey.delete(this.key);
			// Closed by the user: its conversations end and are saved, as an editor's do in VS Code.
			if (!this.detached && !this.closedByChat) {
				window.hoverdeck.chat.closePanel(this.key);
			}
		}
	}
}
