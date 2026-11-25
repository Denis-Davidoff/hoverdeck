// Questions a tab asks the user. Each is drawn by the renderer as a bar inside the tab's
// panel, between the address bar and the page: HTML cannot be drawn over a page's native
// view, and a bar beside it needs nothing over it.
import { randomUUID } from 'node:crypto';
import type { BrowserPrompt, TabId } from '../shared/api';

interface Pending {
	readonly prompt: BrowserPrompt;
	readonly resolve: (actionId: string | undefined) => void;
}

const maxText = 400;

/** Cut by code point, so a cut never leaves half a surrogate pair. */
export function clip(text: string, max = maxText): string {
	const points = [...text];
	return points.length <= max ? text : `${points.slice(0, max - 1).join('')}…`;
}

export class Prompts {
	private readonly pending = new Map<string, Pending>();

	constructor(private readonly send: (channel: 'prompt' | 'done', payload: BrowserPrompt | string) => void) {}

	/**
	 * `answer` resolves with the action chosen, or `undefined` when the prompt went away
	 * unanswered; `id` lets the asker withdraw it.
	 */
	ask(tabId: TabId, text: string, actions: BrowserPrompt['actions'], detail?: string): { readonly id: string; readonly answer: Promise<string | undefined> } {
		const prompt: BrowserPrompt = { id: randomUUID(), tabId, text: clip(text), detail: detail === undefined ? undefined : clip(detail), actions };
		const answer = new Promise<string | undefined>((resolve) => this.pending.set(prompt.id, { prompt, resolve }));
		this.send('prompt', prompt);
		return { id: prompt.id, answer };
	}

	/** Only an action the prompt offered counts; anything else is ignored. */
	answer(promptId: string, actionId: string): void {
		const pending = this.pending.get(promptId);
		if (!pending || !pending.prompt.actions.some((action) => action.id === actionId)) {
			return;
		}
		this.finish(promptId, actionId);
	}

	/** The tab navigated or closed: its questions no longer apply. */
	dropFor(tabId: TabId): void {
		for (const [id, pending] of this.pending) {
			if (pending.prompt.tabId === tabId) {
				this.finish(id, undefined);
			}
		}
	}

	/** Withdraw one prompt, answering it as unanswered. */
	withdraw(promptId: string): void {
		if (this.pending.has(promptId)) {
			this.finish(promptId, undefined);
		}
	}

	private finish(id: string, actionId: string | undefined): void {
		const pending = this.pending.get(id);
		if (!pending) {
			return;
		}
		this.pending.delete(id);
		this.send('done', id);
		pending.resolve(actionId);
	}

	dispose(): void {
		for (const id of [...this.pending.keys()]) {
			this.finish(id, undefined);
		}
	}
}
