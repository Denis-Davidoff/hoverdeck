// The user's own filters at work in a page (shared/pageFilters.ts). Unlike the lists' filters they
// change while the page is open — one added by the picker, one switched off in My Filters — so all
// they do can be undone: selectors go into a user stylesheet that is taken out again, and elements
// found by the procedural ones carry a mark of a random name that a rule hides.
import { ipcRenderer, webFrame } from 'electron';
import { parseBody, plainSelector, whereMatches, type Operator } from '../../shared/pageFilters';
import { select } from './procedural';

export interface OwnFilter {
	readonly id: string;
	readonly where: string;
	readonly body: string;
}

/** The elements a filter's body comes to on this page now; nothing when it cannot be read. */
export function elementsOf(body: string): Element[] | undefined {
	const action = parseBody(body);
	if (!action) return undefined;
	if (action.kind !== 'hide') return [];
	const css = plainSelector(action);
	if (css === undefined) return select(action.ops);
	try {
		return [...document.querySelectorAll(css)];
	} catch {
		return undefined;
	}
}

export class OwnFilters {
	private readonly mark = `data-${Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('')}`;
	private list: readonly OwnFilter[] = [];
	private applied = '';
	private sheet: string | undefined;
	private marking = false;
	/** The filter that lets the page scroll again, when one is at work. */
	private scroll: string | undefined;
	private css: { id: string; selector: string }[] = [];
	private chains: { id: string; ops: Operator[] }[] = [];
	private marked = new Map<Element, string>();
	private observer: MutationObserver | undefined;
	private scheduled = false;
	private last = 0;
	private cost = 0;
	private readonly told = new Set<string>();
	/** Modal dialogs closed because a filter hides them, with how often: one the page keeps opening is left at last. */
	private readonly released = new Map<HTMLDialogElement, number>();
	private dialogs: MutationObserver | undefined;

	/** `changed` hears that what is hidden may have changed; `whenShown` waits for the page to be on screen. */
	constructor(private readonly changed: () => void, private readonly whenShown: (run: () => void) => void) {
		// A single-page application goes to another address without loading: filters for a path follow it.
		const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
		navigation?.addEventListener('currententrychange', () => {
			if (this.list.some((f) => f.where.includes('/'))) this.apply();
		});
	}

	set(list: readonly OwnFilter[]): void {
		this.list = list;
		this.apply();
	}

	private apply(): void {
		const active = this.list.filter((f) => whereMatches(f.where, location.href));
		const signature = active.map((f) => `${f.id} ${f.body}`).join('\n');
		if (signature === this.applied) return;
		this.applied = signature;
		this.css = [];
		this.chains = [];
		this.scroll = undefined;
		for (const { id, body } of active) {
			const action = parseBody(body);
			if (action?.kind === 'scroll') this.scroll = id;
			if (action?.kind !== 'hide') continue;
			const selector = plainSelector(action);
			if (selector === undefined) this.chains.push({ id, ops: action.ops });
			else this.css.push({ id, selector });
		}
		const before = this.sheet;
		// One rule each, so a selector this browser cannot read drops only itself.
		const rules = this.css.map((f) => `${f.selector}{display:none!important}`);
		if (this.scroll) rules.push('html,body{overflow:auto!important}');
		this.sheet = rules.length ? webFrame.insertCSS(rules.join('\n'), { cssOrigin: 'user' }) : undefined;
		// The old one goes after the new one is in: what both hide never shows in between.
		if (before) webFrame.removeInsertedCSS(before);
		if (this.chains.length) {
			if (!this.marking) {
				this.marking = true;
				webFrame.insertCSS(`[${this.mark}]{display:none!important}`, { cssOrigin: 'user' });
			}
			this.run();
			this.watch();
		} else {
			this.observer?.disconnect();
			this.observer = undefined;
			this.put(new Map());
		}
		this.release();
		this.restore();
		this.watchDialogs();
		this.changed();
	}

	/**
	 * A dialog opened with `showModal()` keeps the rest of the page inert while it is open, seen or
	 * not: hidden by a rule alone it leaves a page that answers no click. So it is closed too.
	 */
	private release(): void {
		for (const dialog of document.querySelectorAll<HTMLDialogElement>('dialog:modal')) {
			const times = this.released.get(dialog) ?? 0;
			if (times >= 5 || !this.hides(dialog)) continue;
			this.released.set(dialog, times + 1);
			dialog.close();
		}
	}

	/** A dialog no filter hides any more is opened again, as everything else comes back. */
	private restore(): void {
		for (const dialog of [...this.released.keys()]) {
			if (this.hides(dialog)) continue;
			this.released.delete(dialog);
			try {
				if (dialog.isConnected && !dialog.open) dialog.showModal();
			} catch {
				// the page took it for something else meanwhile
			}
		}
	}

	private hides(el: Element): boolean {
		if (el.closest(`[${this.mark}]`)) return true;
		return this.css.some(({ selector }) => {
			try {
				return !!el.closest(selector);
			} catch {
				return false;
			}
		});
	}

	/** `showModal()` sets `open`: that is when a site's wall arrives, on this load and the next. */
	private watchDialogs(): void {
		if (!this.css.length && !this.chains.length) {
			this.dialogs?.disconnect();
			this.dialogs = undefined;
		} else if (!this.dialogs) {
			this.dialogs = new MutationObserver(() => this.release());
			this.dialogs.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] });
		}
	}

	private watch(): void {
		if (this.observer) return;
		this.observer = new MutationObserver(() => this.schedule());
		this.observer.observe(document, { childList: true, subtree: true, characterData: true });
	}

	/** Soon after a change, less often where a run costs (ten times its own time between two); not in the background. */
	private schedule(): void {
		if (this.scheduled) return;
		this.scheduled = true;
		setTimeout(() => this.whenShown(() => {
			this.scheduled = false;
			this.run();
		}), Math.max(0, Math.max(80, this.cost * 10) - (Date.now() - this.last)));
	}

	private run(): void {
		const started = performance.now();
		const found = new Map<Element, string>();
		for (const { id, ops } of this.chains) {
			for (const el of select(ops)) {
				if (el !== document.documentElement && el !== document.body && !found.has(el)) found.set(el, id);
			}
		}
		if (this.put(found)) this.changed();
		this.release();
		this.last = Date.now();
		this.cost = performance.now() - started;
	}

	private put(found: Map<Element, string>): boolean {
		let changed = false;
		for (const el of this.marked.keys()) {
			if (!found.has(el)) {
				el.removeAttribute(this.mark);
				changed = true;
			}
		}
		for (const el of found.keys()) {
			// Put back when the page rewrote the element's attributes.
			if (!el.hasAttribute(this.mark)) {
				el.setAttribute(this.mark, '');
				changed = true;
			}
		}
		this.marked = found;
		return changed;
	}

	/** Adds what these filters hide now to `found`, and tells main which of them did something. */
	collect(found: Set<Element>): void {
		// One named or marked only after it opened.
		this.release();
		const used: string[] = [];
		const note = (id: string) => {
			if (!this.told.has(id)) {
				this.told.add(id);
				used.push(id);
			}
		};
		if (this.scroll) note(this.scroll);
		for (const { id, selector } of this.css) {
			try {
				const list = document.querySelectorAll(selector);
				if (list.length) note(id);
				list.forEach((el) => found.add(el));
			} catch {
				// not a selector this browser reads
			}
		}
		for (const [el, id] of this.marked) {
			note(id);
			found.add(el);
		}
		if (used.length) ipcRenderer.send('hoverdeck-adblock:own-used', used);
	}
}
