// The HoverDeck chat beside the content: on its right (the default) or on its left, between the
// sidebar and the content (`setSide`, kept with its width). Its page is a frame of its own origin
// (`hoverdeck-chat://view/`, served by main/chat/host.ts); this module only places the
// frame, passes messages between it and main, and does what the chat asks of the window.
// Nothing the frame sends is drawn here as markup.
import type { ChatAction } from '../../shared/api';
import { freezeViews, thawViews } from './freeze';
import { relayoutBrowsers } from './browserPanel';
import { notify } from './toasts';
import { askQuestion } from './palette';
import { chatDragEnded, chatDragStarted } from './chatTabDnd';

const chatOrigin = 'hoverdeck-chat://view';
const storageKey = 'hoverdeck.chat';
const minWidth = 280;
const maxWidth = 900;
const defaultWidth = 400;

/** Which side of the content the chat stands on. */
export type ChatSide = 'left' | 'right';

interface ChatPanelState {
	readonly shown: boolean;
	readonly width: number;
	readonly side: ChatSide;
}

export interface ChatPanelHost {
	/** Answers the new tab's id. */
	openBrowser(url?: string, background?: boolean): string;
	openFile(path: string): void;
	/** Read-only text in a tab; with `before`, the two compared. */
	openText(title: string, name: string, text: string, before?: string): void;
	/** A chat tab of the workbench: opened, named, reloaded, shown or closed. */
	panel(action: Extract<ChatAction, { kind: `panel${string}` }>): void;
}

export class ChatPanel {
	private readonly frame = document.createElement('iframe');
	/** Confirmations go by here, at the chat's foot: a notification would cover a page. */
	private readonly status = document.createElement('div');
	private statusTimer = 0;
	private started = false;
	private loads = 0;
	/** The window's key, which names its chat's page; told by main with the page. */
	private key = 'main';
	private ready = false;
	private readonly waiting: unknown[] = [];

	constructor(private readonly aside: HTMLElement, sash: HTMLElement, private readonly host: ChatPanelHost, private readonly shownByDefault: boolean) {
		this.frame.className = 'chat-frame';
		this.frame.title = 'HoverDeck chat';
		// Scripts and its own storage (drafts, its state); nothing else. Its origin is its own,
		// so it reaches nothing of this page.
		this.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals');
		this.status.className = 'chat-status';
		this.status.setAttribute('role', 'status');
		this.status.hidden = true;
		this.aside.append(this.frame, this.status);
		window.addEventListener('message', (event) => {
			if (event.source !== this.frame.contentWindow || event.origin !== chatOrigin) {
				return;
			}
			const data = event.data as { channel?: unknown; message?: unknown } | undefined;
			if (data?.channel === 'hoverdeck-chat') {
				window.hoverdeck.chat.post(data.message);
			}
		});
		this.frame.addEventListener('load', () => {
			this.ready = true;
			for (const message of this.waiting.splice(0)) {
				this.frame.contentWindow?.postMessage({ channel: 'hoverdeck-chat', message }, chatOrigin);
			}
		});
		// The page says it is ready while it runs, before its `load` event: answers that come first
		// are kept until then, or a message said once (a draft handed over) would be lost.
		window.hoverdeck.chat.onMessage((message) => {
			if (this.ready) {
				this.frame.contentWindow?.postMessage({ channel: 'hoverdeck-chat', message }, chatOrigin);
			} else if (this.waiting.length < 500) {
				this.waiting.push(message);
			}
		});
		window.hoverdeck.chat.onReload((key) => {
			this.key = key;
			this.load();
		});
		window.hoverdeck.chat.onReveal(() => this.show(true));
		window.hoverdeck.chat.onAction((action) => this.act(action));
		this.installSash(sash);
		const state = this.read();
		document.body.classList.toggle('chat-left', state.side === 'left');
		this.apply(state.shown, state.width);
	}

	get shown(): boolean {
		return !document.body.classList.contains('chat-hidden');
	}

	toggle(): void {
		this.show(!this.shown);
	}

	get side(): ChatSide {
		return document.body.classList.contains('chat-left') ? 'left' : 'right';
	}

	/** The chat to the content's left or right; shown, since that is what is being arranged. */
	setSide(side: ChatSide): void {
		document.body.classList.toggle('chat-left', side === 'left');
		this.apply(true, this.read().width);
	}

	show(shown: boolean): void {
		this.apply(shown, this.read().width);
		if (shown) {
			this.frame.focus();
		}
	}

	private apply(shown: boolean, width: number): void {
		document.body.classList.toggle('chat-hidden', !shown);
		document.documentElement.style.setProperty('--chat-width', `${width}px`);
		localStorage.setItem(storageKey, JSON.stringify({ shown, width, side: this.side }));
		relayoutBrowsers();
		window.hoverdeck.chat.setVisible(shown);
		if (shown && !this.started) {
			this.started = true;
			void window.hoverdeck.chat.open().then((key) => {
				if (!key) {
					this.started = false;
					return;
				}
				this.key = key;
				// Started before this page listened (a window a project moved into): load it now.
				if (!this.loads) {
					this.load();
				}
			});
		}
	}

	private read(): ChatPanelState {
		try {
			const value = JSON.parse(localStorage.getItem(storageKey) ?? '{}') as { shown?: unknown; width?: unknown; side?: unknown };
			return {
				shown: typeof value.shown === 'boolean' ? value.shown : this.shownByDefault,
				width: typeof value.width === 'number' && value.width >= minWidth && value.width <= maxWidth ? value.width : defaultWidth,
				side: value.side === 'left' ? 'left' : 'right',
			};
		} catch {
			return { shown: this.shownByDefault, width: defaultWidth, side: 'right' };
		}
	}

	/** Loads the page again; the address changes so nothing cached answers. */
	private load(): void {
		this.ready = false;
		this.waiting.length = 0;
		this.frame.src = `${chatOrigin}/index.html?w=${encodeURIComponent(this.key)}&v=${++this.loads}`;
	}

	private act(action: ChatAction): void {
		switch (action.kind) {
			case 'openBrowser': {
				const id = this.host.openBrowser(action.url, action.background);
				if (action.request !== undefined) {
					window.hoverdeck.chat.opened(action.request, id);
				}
				return;
			}
			case 'openFile':
				this.host.openFile(action.path);
				return;
			case 'status':
				this.say(action.text);
				return;
			case 'openText':
				this.host.openText(action.title, action.name, action.text, action.before);
				return;
			case 'context':
			case 'projects':
				return;
			case 'panelOpen':
			case 'panelIdentity':
			case 'panelTitle':
			case 'panelReload':
			case 'panelReveal':
			case 'panelClose':
				this.host.panel(action);
				return;
			case 'chatDrag':
				chatDragStarted();
				return;
			case 'chatDragEnd':
				chatDragEnded(action.x, action.y, action.drop);
				return;
			case 'ask':
				void askQuestion(action.question).then((answer) => window.hoverdeck.chat.answer(action.id, answer));
				return;
			case 'notify': {
				let answered = false;
				const answer = (item: string | undefined): void => {
					if (!answered) {
						answered = true;
						window.hoverdeck.chat.answer(action.id, item);
					}
				};
				notify(action.message, {
					level: action.level,
					actions: action.items.map((label) => ({ label, run: () => answer(label) })),
					onClose: () => answer(undefined),
				});
			}
		}
	}

	private say(text: string): void {
		this.status.textContent = text;
		this.status.hidden = false;
		clearTimeout(this.statusTimer);
		this.statusTimer = window.setTimeout(() => {
			this.status.hidden = true;
		}, 4000);
	}

	/**
	 * The sash on the chat's edge towards the content (its left on the right, its right on the
	 * left); pages are frozen while it moves, as for the sidebar.
	 */
	private installSash(sash: HTMLElement): void {
		sash.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) {
				return;
			}
			event.preventDefault();
			sash.setPointerCapture(event.pointerId);
			sash.classList.add('dragging');
			// The frame would take the pointer as it crosses it.
			this.frame.style.pointerEvents = 'none';
			freezeViews();
			const move = (e: PointerEvent): void => {
				const width = this.side === 'left' ? e.clientX - this.aside.getBoundingClientRect().left : window.innerWidth - e.clientX;
				this.apply(true, Math.round(Math.min(maxWidth, Math.max(minWidth, width))));
			};
			const up = (): void => {
				sash.removeEventListener('pointermove', move);
				sash.classList.remove('dragging');
				this.frame.style.pointerEvents = '';
				thawViews();
			};
			sash.addEventListener('pointermove', move);
			sash.addEventListener('pointerup', up, { once: true });
			sash.addEventListener('pointercancel', up, { once: true });
		});
		sash.addEventListener('dblclick', () => this.apply(true, defaultWidth));
	}
}
