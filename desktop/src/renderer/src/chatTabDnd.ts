// Chat tabs between the chat and the workbench, by dragging. Only conversations and chat terminals
// travel this way:
//
// - Out: a conversation or a terminal dragged from a chat's strip (the side chat's, or a chat tab's)
//   and let go of over the workbench or the sidebar becomes a chat tab of its own. The drag begins
//   inside the chat's frame, a process of its own, and Chromium never lets such a drag land on this
//   page (`IsValidDragTarget`: only frames of the drag's process take it). So main says when it
//   begins (`chatDrag`: the pages become pictures, the places it can go are marked) and when it
//   ends untaken, with where the pointer is (`chatDragEnd`); this page decides by that point. The
//   `dragover` / `drop` listeners below take a drag that does reach this page (synthetic ones).
// - Back: a chat tab dragged (its dockview tab, or its row in the sidebar) shows a drop zone over
//   the side chat; let go of there, its conversations and terminals move into that chat.
//
// The drag carries only opaque identities (the chat's own `{ source, id, token }`); main checks
// the token against the chat it names.
import type { ChatTabDrop } from '../../shared/api';
import { freezeViews, thawViews } from './freeze';

/** The chat's drag types (`preview-src/tabDrag.ts`). */
const chatTabType = 'application/x-ai-browser-chat-tab';
const chatTerminalType = 'application/x-ai-browser-chat-terminal';

export interface ChatDndHost {
	/** The side chat. */
	readonly chatAside: HTMLElement;
	/** Where a conversation or terminal dragged out of a chat becomes a chat tab. */
	targets(): readonly HTMLElement[];
}

let host: ChatDndHost | undefined;
let frozen = false;
/** The chat tab being dragged back to the side chat: its key. */
let returning: string | undefined;
const zone = document.createElement('div');

function readDrop(kind: ChatTabDrop['kind'], text: string): ChatTabDrop | undefined {
	if (text.length > 1024) {
		return undefined;
	}
	try {
		const value = JSON.parse(text) as Record<string, unknown>;
		const ok = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128;
		return ok(value.source) && ok(value.id) && ok(value.token) ? { kind, source: value.source, id: value.id, token: value.token } : undefined;
	} catch {
		return undefined;
	}
}

/** Main said a chat's tab is being dragged: the pages turn into pictures until it ends. */
export function chatDragStarted(): void {
	if (!frozen) {
		frozen = true;
		freezeViews();
	}
	document.body.classList.add('chat-tab-detaching');
}

/**
 * The chat's drag ended. Nothing in a chat took it and the pointer was over this window at `x`,
 * `y`: over the workbench or the sidebar, the conversation or terminal becomes a chat tab there.
 */
export function chatDragEnded(x?: number, y?: number, drop?: ChatTabDrop): void {
	if (drop && x !== undefined && y !== undefined) {
		const element = document.elementFromPoint(x, y);
		if (element && host?.targets().some((target) => target.contains(element))) {
			window.hoverdeck.chat.detach(drop);
		}
	}
	endDetach();
}

function endDetach(): void {
	document.body.classList.remove('chat-tab-detaching');
	for (const target of host?.targets() ?? []) {
		target.classList.remove('chat-drop-target');
	}
	if (frozen) {
		frozen = false;
		thawViews();
	}
}

function targetOf(event: DragEvent): HTMLElement | undefined {
	const node = event.target instanceof Node ? event.target : undefined;
	return node ? host?.targets().find((target) => target.contains(node)) : undefined;
}

function chatKind(event: DragEvent): ChatTabDrop['kind'] | undefined {
	const types = event.dataTransfer?.types ?? [];
	return types.includes(chatTerminalType) ? 'terminal' : types.includes(chatTabType) ? 'chat' : undefined;
}

/** A chat tab of the workbench is dragged: the side chat offers to take it back. */
export function beginReturn(key: string): void {
	if (document.body.classList.contains('chat-hidden')) {
		return;
	}
	returning = key;
	zone.hidden = false;
}

function endReturn(): void {
	returning = undefined;
	zone.hidden = true;
	zone.classList.remove('over');
}

export function installChatTabDnd(given: ChatDndHost): void {
	host = given;
	zone.className = 'chat-return-zone';
	zone.hidden = true;
	const label = document.createElement('div');
	label.className = 'chat-return-label';
	label.textContent = 'Drop to move into the chat';
	zone.append(label);
	given.chatAside.append(zone);
	zone.addEventListener('dragover', (event) => {
		if (returning) {
			event.preventDefault();
			if (event.dataTransfer) {
				event.dataTransfer.dropEffect = 'move';
			}
			zone.classList.add('over');
		}
	});
	zone.addEventListener('dragleave', () => zone.classList.remove('over'));
	zone.addEventListener('drop', (event) => {
		const key = returning;
		if (key) {
			event.preventDefault();
			event.stopPropagation();
			window.hoverdeck.chat.returnPanel(key);
		}
		endReturn();
	});
	document.addEventListener('dragend', () => endReturn(), true);

	// Out of a chat's strip, onto the workbench or the sidebar.
	document.addEventListener('dragover', (event) => {
		const kind = chatKind(event);
		if (!kind) {
			return;
		}
		// Seen here first (no message yet, or a drag that came back): the pages go still now.
		chatDragStarted();
		const target = targetOf(event);
		for (const element of given.targets()) {
			element.classList.toggle('chat-drop-target', element === target);
		}
		if (target) {
			event.preventDefault();
			if (event.dataTransfer) {
				event.dataTransfer.dropEffect = 'move';
			}
		}
	}, true);
	document.addEventListener('drop', (event) => {
		const kind = chatKind(event);
		if (!kind) {
			return;
		}
		const target = targetOf(event);
		if (target && event.dataTransfer) {
			event.preventDefault();
			event.stopPropagation();
			const drop = readDrop(kind, event.dataTransfer.getData(kind === 'terminal' ? chatTerminalType : chatTabType));
			if (drop) {
				window.hoverdeck.chat.detach(drop);
			}
		}
		endDetach();
	}, true);
	// A drag that ended inside a chat's frame (dropped back on its strip) tells this page nothing:
	// the first move of the pointer here afterwards ends it. No mouse events come during a drag.
	for (const name of ['mousemove', 'pointerdown', 'keydown'] as const) {
		document.addEventListener(name, () => {
			if (frozen || document.body.classList.contains('chat-tab-detaching')) {
				endDetach();
			}
		}, true);
	}
	window.addEventListener('blur', () => {
		// The window lost the pointer to another application: nothing will be dropped here.
		setTimeout(() => {
			if (!document.hasFocus()) {
				endDetach();
			}
		}, 0);
	});
}
