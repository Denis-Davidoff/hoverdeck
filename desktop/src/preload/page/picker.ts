// The element picker of My Filters, drawn in the page: point at what should go, widen or narrow
// it, choose what counts as "the same" and where it applies, see the result, keep it. The other
// mode lists what looks like advertising (adFinder.ts) to tick off.
//
// All of it lives in a closed shadow root made by the preload's isolated world, so the page can
// neither read it nor press its buttons; its styles are a constructed sheet, which no
// `style-src` stops; and the host is a popover, above whatever the page stacked up. Nothing
// is taken from the page as markup: text goes in as text.
import { ipcRenderer, webFrame } from 'electron';
import { normalizeDraft, parseBody, scrollBody, whereChoices, whereMatches, type FilterDraft } from '../../shared/pageFilters';
import { findAds, widen, type FoundAd } from './adFinder';
import { elementsOf } from './ownFilters';
import { foreignHost, suggest, type Suggestion } from './selectors';

export interface PickRequest {
	/** Main's number for this opening of the picker. */
	readonly serial: number;
	readonly mode: 'element' | 'scan';
	/** Where the page was right-clicked, in the view's pixels. */
	readonly x?: number;
	readonly y?: number;
}

const styles = `
:host { color-scheme: dark; }
* { box-sizing: border-box; font: 12px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
[hidden] { display: none !important; }
.catch { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; }
.box { position: fixed; pointer-events: none; border: 1.5px dashed #ff8a5c; background: rgb(255 110 60 / 16%); border-radius: 3px; }
.box.main { border: 2px solid #ff6b3d; background: rgb(255 90 40 / 24%); }
.box.off { border-color: #9aa0a6; background: rgb(150 150 150 / 10%); }
.box.lit { border: 2px solid #4da3ff; background: rgb(60 140 255 / 24%); }
.hint { position: fixed; left: 50%; top: 14px; transform: translateX(-50%); padding: 7px 14px; border-radius: 999px; background: #1f2023; color: #f1f1f1; box-shadow: 0 4px 18px rgb(0 0 0 / 45%); pointer-events: none; white-space: nowrap; }
.panel { position: fixed; bottom: 16px; right: 16px; width: 348px; max-width: calc(100vw - 16px); max-height: calc(100vh - 32px); overflow: auto; pointer-events: auto; padding: 12px; border: 1px solid #3c3e43; border-radius: 12px; background: #1f2023; color: #ececec; box-shadow: 0 10px 40px rgb(0 0 0 / 55%); cursor: default; user-select: none; }
.panel:focus { outline: none; }
.panel.left { right: auto; left: 16px; }
.head { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
.title { flex: 1; font-size: 13px; font-weight: 600; }
button { color: inherit; background: #303237; border: 1px solid #44474d; border-radius: 6px; padding: 5px 10px; cursor: pointer; }
button:hover { background: #3b3e44; }
button:focus-visible, input:focus-visible { outline: 2px solid #4da3ff; outline-offset: 1px; }
button:disabled { opacity: .45; cursor: default; }
button.icon { padding: 2px 8px; border-color: transparent; background: none; font-size: 15px; }
button.go { background: #e8562a; border-color: #e8562a; color: #fff; font-weight: 600; }
button.go:hover:not(:disabled) { background: #f0683f; }
.size { display: flex; align-items: center; gap: 6px; }
.size input { flex: 1; accent-color: #ff6b3d; }
.what { margin: 4px 0 8px; color: #a9adb3; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.caption { margin: 10px 0 4px; color: #a9adb3; font-size: 11px; }
.row { display: flex; align-items: center; gap: 8px; padding: 4px 6px; border-radius: 6px; cursor: pointer; }
.row:hover { background: #2a2c30; }
.row input { margin: 0; accent-color: #ff6b3d; flex: none; }
.row .text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.row .n { color: #a9adb3; font-variant-numeric: tabular-nums; }
.places { display: flex; gap: 4px; }
.places button { flex: 1; padding: 4px 2px; white-space: nowrap; font-size: 11px; }
.places button[aria-pressed="true"] { background: #4a332b; border-color: #ff6b3d; }
.field { width: 100%; margin-top: 4px; padding: 5px 7px; border: 1px solid #44474d; border-radius: 6px; background: #15161a; color: #ececec; font-family: ui-monospace, Menlo, Consolas, monospace; font-size: 11px; user-select: text; }
.field.bad { border-color: #e5534b; }
.status { min-height: 17px; margin: 8px 0; color: #a9adb3; }
.status.bad { color: #ff8f86; }
.foot { display: flex; gap: 6px; }
.foot .gap { flex: 1; }
.list { max-height: 40vh; overflow: auto; }
.done { display: flex; align-items: center; gap: 8px; }
.done .text { flex: 1; }
`;

function make<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] {
	const el = document.createElement(tag);
	if (className) el.className = className;
	if (text) el.textContent = text;
	return el;
}

function button(text: string, run: () => void, className = '', label = ''): HTMLButtonElement {
	const el = make('button', className, text);
	el.type = 'button';
	if (label) {
		el.title = label;
		el.setAttribute('aria-label', label);
	}
	el.addEventListener('click', run);
	return el;
}

const describe = (el: Element): string => {
	const r = el.getBoundingClientRect();
	const names = [...el.classList].slice(0, 2).map((c) => `.${c}`).join('');
	return `${el.localName}${el.id ? `#${el.id}` : ''}${names}`.slice(0, 48) + ` · ${Math.round(r.width)} × ${Math.round(r.height)}`;
};

/** The ancestors worth stopping at: each a different size, up to but not including the page itself. */
function chainOf(leaf: Element): Element[] {
	const chain: Element[] = [];
	const page = document.documentElement.scrollWidth * Math.max(document.documentElement.scrollHeight, innerHeight);
	for (let el: Element | null = leaf; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
		const r = el.getBoundingClientRect();
		const over = getComputedStyle(el).position === 'fixed' || !!el.closest('dialog');
		if (chain.length && !over && r.width * r.height > page * 0.85) break;
		const last = chain.at(-1)?.getBoundingClientRect();
		// The outer of two of one size: hiding the inner one leaves the outer's frame behind.
		if (last && Math.abs(last.width - r.width) < 3 && Math.abs(last.height - r.height) < 3) chain[chain.length - 1] = el;
		else if (r.width > 0 && r.height > 0) chain.push(el);
	}
	return chain.length ? chain : [leaf];
}

const locked = (): boolean => [document.documentElement, document.body].some((el) => !!el && /hidden|clip/.test(getComputedStyle(el).overflowY));

export class PagePicker {
	private readonly host = document.createElement('div');
	private readonly root: ShadowRoot;
	private readonly catcher = make('div', 'catch');
	private readonly boxes = make('div');
	private readonly hint = make('div', 'hint');
	private readonly panel = make('div', 'panel');
	private frame = 0;
	private closed = false;
	private doneTimer = 0;

	private stage: 'aim' | 'tune' | 'scan' | 'done' = 'aim';
	private hovered: Element | undefined;
	private chain: Element[] = [];
	private at = 0;
	private suggestions: Suggestion[] = [];
	private body = '';
	private matched: Element[] = [];
	private found: { ad: FoundAd; on: boolean }[] = [];
	private lit: Element[] = [];
	private where = '';
	private blockHost: string | undefined;
	private alsoBlock = false;
	private alsoScroll = false;
	private previewed: { el: HTMLElement; property: string; value: string; priority: string }[] = [];
	private previewing = false;
	/** Redraws what follows the state, without rebuilding what the user is pressing or typing in. */
	private update: () => void = () => undefined;

	constructor(private readonly request: PickRequest, private readonly onClose: () => void) {
		this.host.style.cssText = 'all:initial!important;display:block!important;position:fixed!important;visibility:visible!important;inset:0!important;width:100vw!important;height:100vh!important;margin:0!important;padding:0!important;border:0!important;background:none!important;overflow:visible!important;pointer-events:none!important;z-index:2147483647!important;';
		this.host.setAttribute('popover', 'manual');
		this.root = this.host.attachShadow({ mode: 'closed' });
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(styles);
		this.root.adoptedStyleSheets = [sheet];
		this.panel.setAttribute('role', 'dialog');
		this.panel.setAttribute('aria-label', 'Hide elements');
		this.panel.tabIndex = -1;
		this.root.append(this.boxes, this.catcher, this.hint, this.panel);
		this.panel.hidden = true;
		this.where = whereChoices(location.href).find((c) => c.id === 'site')?.where ?? '';
		this.settle();
		// The line that says it is done leaves by itself, but not from under the pointer.
		this.panel.addEventListener('pointerenter', () => clearTimeout(this.doneTimer));
		this.panel.addEventListener('pointerleave', () => {
			if (this.stage === 'done') this.leaveSoon();
		});
		this.catcher.addEventListener('pointermove', (event) => {
			if (this.stage === 'aim') this.hovered = this.under(event.clientX, event.clientY);
		});
		this.catcher.addEventListener('click', (event) => {
			const el = this.under(event.clientX, event.clientY);
			if (el && this.stage !== 'scan') this.choose(el);
		});
		this.catcher.addEventListener('contextmenu', (event) => event.preventDefault());
		// The page scrolls under the picker: whatever can scroll below the pointer, as it would without it.
		this.catcher.addEventListener('wheel', (event) => {
			event.preventDefault();
			let el: Element | null | undefined = this.under(event.clientX, event.clientY);
			const unit = event.deltaMode === 1 ? 16 : 1;
			for (; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
				const room = event.deltaY > 0 ? el.scrollHeight - el.clientHeight - el.scrollTop : el.scrollTop;
				if (room > 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) break;
			}
			(el && el !== document.body ? el : document.scrollingElement ?? document.documentElement).scrollBy({ left: event.deltaX * unit, top: event.deltaY * unit, behavior: 'instant' });
		}, { passive: false });
		if (request.mode === 'scan') this.scan();
		else {
			const zoom = webFrame.getZoomFactor() || 1;
			const el = request.x === undefined || request.y === undefined ? undefined : this.under(request.x / zoom, request.y / zoom);
			if (el) this.choose(el);
			else this.aim();
		}
		const draw = () => {
			if (this.closed) return;
			// A page that threw the picker out has ended it.
			if (!this.host.isConnected) {
				this.close();
				return;
			}
			// The dialog it stood in was hidden, or closed by the page.
			if (!this.host.getClientRects().length) this.settle();
			this.draw();
			this.frame = requestAnimationFrame(draw);
		};
		draw();
	}

	/** Puts the picker where it can be pressed: a modal dialog makes everything outside it inert, the top layer included. */
	private settle(): void {
		const modals = [...document.querySelectorAll('dialog:modal')].filter((d) => d.getClientRects().length);
		(modals.at(-1) ?? document.documentElement).append(this.host);
		try {
			this.host.showPopover();
		} catch {
			// the fixed position and z-index still hold
		}
		if (this.stage === 'tune' || this.stage === 'scan') this.panel.focus({ preventScroll: true });
	}

	close(): void {
		if (this.closed) return;
		this.closed = true;
		cancelAnimationFrame(this.frame);
		clearTimeout(this.doneTimer);
		this.showPreview(false);
		this.host.remove();
		ipcRenderer.send('hoverdeck-adblock:pick-end', this.request.serial);
		this.onClose();
	}

	/** Keys come from the preload's own window listener, installed before any script of the page. */
	key(event: KeyboardEvent): void {
		if (!event.isTrusted || this.stage === 'done') return;
		event.stopImmediatePropagation();
		if (event.type !== 'keydown' || event.isComposing) return;
		const active = this.root.activeElement;
		const typing = active instanceof HTMLInputElement && (active.type === 'text' || active.type === 'range');
		if (event.key === 'Escape') {
			event.preventDefault();
			// One step back, then out.
			if (this.stage === 'tune') this.aim();
			else this.close();
		} else if (event.key === 'Enter' && !(active instanceof HTMLButtonElement)) {
			event.preventDefault();
			if (this.stage === 'aim' && this.hovered) this.choose(this.hovered);
			else if (this.stage === 'tune' || this.stage === 'scan') void this.save();
		} else if (!typing && this.stage === 'tune' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
			event.preventDefault();
			this.resize(event.key === 'ArrowUp' ? 1 : -1);
		}
	}

	private under(x: number, y: number): Element | undefined {
		return document.elementsFromPoint(x, y).find((el) => el !== this.host && el !== document.documentElement && el !== document.body);
	}

	private say(text: string): void {
		this.hint.textContent = text;
		this.hint.hidden = !text;
	}

	private aim(): void {
		this.showPreview(false);
		this.stage = 'aim';
		this.panel.hidden = true;
		this.matched = [];
		this.say('Click what should go · Esc to stop');
	}

	// ---- one element ------------------------------------------------------------------------------

	private choose(leaf: Element): void {
		this.showPreview(false);
		this.stage = 'tune';
		this.say('');
		this.chain = chainOf(leaf);
		// Starts at the wrapper that holds nothing else, so no empty frame is left.
		const wide = widen(leaf);
		const index = this.chain.findIndex((el) => el === wide || el.contains(wide));
		this.at = index < 0 ? 0 : index;
		this.alsoScroll = false;
		this.build();
		this.take();
	}

	private resize(by: number): void {
		const at = Math.min(this.chain.length - 1, Math.max(0, this.at + by));
		if (at === this.at) return;
		this.at = at;
		this.take();
	}

	/** Another element of the chain: its own suggestions, the best of them chosen. */
	private take(): void {
		this.showPreview(false);
		const el = this.chain[this.at]!;
		const { list, best } = suggest(el);
		this.suggestions = list;
		const hosts = [el, ...el.querySelectorAll('iframe, script, img')].filter((e) => /^(iframe|script|img)$/.test(e.localName)).map(foreignHost);
		this.blockHost = hosts.find((h) => !!h);
		this.alsoBlock = false;
		this.setBody(best.body);
		this.rebuildChoices();
		this.panel.classList.toggle('left', el.getBoundingClientRect().left + el.getBoundingClientRect().width / 2 > innerWidth / 2);
	}

	private setBody(body: string): void {
		this.showPreview(false);
		this.body = body;
		this.matched = elementsOf(body) ?? [];
		this.update();
	}

	private rebuildChoices: () => void = () => undefined;

	private build(): void {
		const head = this.header('Hide this element');
		const slider = make('input');
		slider.type = 'range';
		slider.min = '0';
		slider.setAttribute('aria-label', 'Size of what is hidden');
		slider.addEventListener('input', () => this.resize(Number(slider.value) - this.at));
		const size = make('div', 'size');
		const less = button('−', () => this.resize(-1), 'icon', 'Smaller (↓)');
		const more = button('+', () => this.resize(1), 'icon', 'Bigger (↑)');
		size.append(less, slider, more);
		const what = make('div', 'what');
		const choices = make('div');
		choices.setAttribute('role', 'radiogroup');
		choices.setAttribute('aria-label', 'What to hide');
		const field = make('input', 'field');
		field.type = 'text';
		field.spellcheck = false;
		field.setAttribute('aria-label', 'Filter');
		field.addEventListener('input', () => this.setBody(field.value));
		const extras = make('div');
		const status = make('div', 'status');
		status.setAttribute('aria-live', 'polite');
		const place = this.places();
		const { foot, go, eye } = this.footer(true);
		this.rebuildChoices = () => {
			slider.max = String(this.chain.length - 1);
			choices.replaceChildren(...this.suggestions.map((s) => {
				const row = make('label', 'row');
				const radio = make('input');
				radio.type = 'radio';
				radio.name = 'what';
				radio.checked = s.body === this.body;
				radio.dataset.body = s.body;
				radio.addEventListener('change', () => this.setBody(s.body));
				const text = make('span', 'text', s.label);
				text.title = s.label;
				row.append(radio, text, make('span', 'n', String(elementsOf(s.body)?.length ?? 0)));
				return row;
			}));
			extras.replaceChildren();
			const extra = (text: string, on: boolean, set: (on: boolean) => void) => {
				const row = make('label', 'row');
				const box = make('input');
				box.type = 'checkbox';
				box.checked = on;
				box.addEventListener('change', () => set(box.checked));
				const words = make('span', 'text', text);
				words.title = text;
				row.append(box, words);
				extras.append(row);
			};
			if (this.blockHost) extra(`Also block everything from ${this.blockHost}`, this.alsoBlock, (on) => (this.alsoBlock = on));
			if (locked()) extra('Also let the page scroll again', this.alsoScroll, (on) => (this.alsoScroll = on));
		};
		this.update = () => {
			const el = this.chain[this.at]!;
			slider.value = String(this.at);
			less.disabled = this.at === 0;
			more.disabled = this.at === this.chain.length - 1;
			what.textContent = describe(el);
			if (field.value !== this.body) field.value = this.body;
			for (const radio of choices.querySelectorAll('input')) radio.checked = radio.dataset.body === this.body;
			place.update();
			const readable = elementsOf(this.body) !== undefined && parseBody(this.body)?.kind === 'hide';
			field.classList.toggle('bad', !readable);
			const problem = !readable ? 'This filter cannot be read.' : place.problem() ?? (normalizeDraft({ where: this.where, body: this.body }) ? undefined : 'This filter would hide the whole page.');
			const n = this.matched.length;
			status.textContent = problem ?? (n === 0 ? 'Nothing on this page matches.' : n > 1 ? `Hides ${n} elements here.` : 'Hides 1 element here.');
			status.classList.toggle('bad', !!problem);
			go.disabled = !!problem;
			eye.textContent = this.previewing ? 'Show again' : 'Preview';
		};
		this.panel.replaceChildren(head, size, what, choices, field, extras, make('div', 'caption', 'Where'), place.element, status, foot);
		this.panel.hidden = false;
		this.panel.focus({ preventScroll: true });
	}

	// ---- what looks like advertising ----------------------------------------------------------------

	private scan(): void {
		this.showPreview(false);
		this.stage = 'scan';
		this.say('');
		this.found = findAds().map((ad) => ({ ad, on: ad.sure }));
		const n = new Set(this.found.flatMap((f) => f.ad.elements)).size;
		const head = this.header(n ? `Looks like advertising: ${n}` : 'Nothing that looks like advertising');
		const list = make('div', 'list');
		for (const item of this.found) {
			const row = make('label', 'row');
			const box = make('input');
			box.type = 'checkbox';
			box.checked = item.on;
			box.addEventListener('change', () => {
				this.showPreview(false);
				item.on = box.checked;
				item.ad.elements[0]?.scrollIntoView({ block: 'center', behavior: 'instant' });
				this.update();
			});
			const text = make('span', 'text', item.ad.reason);
			text.title = `${item.ad.reason}\n${item.ad.body}`;
			row.append(box, text, make('span', 'n', item.ad.elements.length > 1 ? `× ${item.ad.elements.length}` : ''));
			row.addEventListener('pointerenter', () => (this.lit = item.ad.elements));
			row.addEventListener('pointerleave', () => (this.lit = []));
			list.append(row);
		}
		const status = make('div', 'status', n ? '' : 'Pick what is left by hand.');
		const place = this.places();
		const { foot, go, eye } = this.footer(n > 0);
		this.update = () => {
			const on = this.found.filter((f) => f.on);
			place.update();
			const problem = place.problem();
			status.textContent = problem ?? (n ? 'Untick what should stay.' : status.textContent);
			status.classList.toggle('bad', !!problem);
			go.textContent = `Hide ${this.targets().length}`;
			go.disabled = !on.length || !!problem;
			eye.textContent = this.previewing ? 'Show again' : 'Preview';
		};
		this.panel.classList.remove('left');
		this.panel.replaceChildren(head, list, ...(n ? [make('div', 'caption', 'Where'), place.element] : []), status, foot);
		this.panel.hidden = false;
		this.update();
		this.panel.focus({ preventScroll: true });
	}

	// ---- shared parts -------------------------------------------------------------------------------

	private header(title: string): HTMLElement {
		const head = make('div', 'head');
		head.append(make('div', 'title', title), button('×', () => this.close(), 'icon', 'Close (Esc)'));
		return head;
	}

	private places(): { element: HTMLElement; update(): void; problem(): string | undefined } {
		const element = make('div');
		const row = make('div', 'places');
		const field = make('input', 'field');
		field.type = 'text';
		field.spellcheck = false;
		field.title = 'A site, an address, or a pattern: * is anything';
		field.setAttribute('aria-label', 'Where the filter applies');
		const buttons = whereChoices(location.href).map((choice) => {
			const b = button(choice.label, () => {
				this.where = choice.where;
				this.update();
			}, '', choice.where === '*' ? 'Every site' : choice.where);
			b.dataset.where = choice.where;
			return b;
		});
		row.append(...buttons);
		field.addEventListener('input', () => {
			this.where = field.value;
			this.update();
		});
		element.append(row, field);
		return {
			element,
			update: () => {
				for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.where === this.where));
				if (field.value !== this.where) field.value = this.where;
			},
			problem: () => {
				const draft = normalizeDraft({ where: this.where, body: '.x' });
				const problem = !draft ? 'Where: a site, an address, or a pattern with *.' : !whereMatches(draft.where, location.href) ? 'That pattern does not cover this page.' : undefined;
				field.classList.toggle('bad', !!problem);
				return problem;
			},
		};
	}

	private footer(useful: boolean): { foot: HTMLElement; go: HTMLButtonElement; eye: HTMLButtonElement } {
		const foot = make('div', 'foot');
		const other = this.stage === 'scan' ? button('Pick by hand', () => this.aim()) : button('Find ads', () => this.scan(), '', 'List what looks like advertising on this page');
		const eye = button('Preview', () => this.showPreview(!this.previewing));
		const go = button('Hide', () => void this.save(), 'go');
		foot.append(other, make('span', 'gap'), ...(useful ? [eye, go] : []));
		return { foot, go, eye };
	}

	private targets(): Element[] {
		if (this.stage === 'tune') return this.matched;
		// Once each: two groups may hold one element, and a preview that hid it twice would keep "hidden" as what it was.
		if (this.stage === 'scan') return [...new Set(this.found.filter((f) => f.on).flatMap((f) => f.ad.elements))];
		return [];
	}

	private showPreview(on: boolean): void {
		if (on === this.previewing) return;
		this.previewing = on;
		if (on) {
			for (const el of this.targets()) {
				const style = (el as HTMLElement).style as CSSStyleDeclaration | undefined;
				if (!style) continue;
				// The dialog the picker stands in is only made invisible, with its backdrop: gone, it would take
				// "Show again" with it. The picker's own `visibility` is set on it and stays.
				const [property, gone] = el.contains(this.host) ? ['visibility', 'hidden'] : ['display', 'none'];
				this.previewed.push({ el: el as HTMLElement, property, value: style.getPropertyValue(property), priority: style.getPropertyPriority(property) });
				style.setProperty(property, gone, 'important');
			}
		} else {
			for (const { el, property, value, priority } of this.previewed) {
				if (value) el.style.setProperty(property, value, priority);
				else el.style.removeProperty(property);
				if (!el.getAttribute('style')) el.removeAttribute('style');
			}
			this.previewed = [];
		}
		this.update();
	}

	private async save(): Promise<void> {
		const drafts: FilterDraft[] = [];
		if (this.stage === 'tune') {
			const chosen = this.suggestions.find((s) => s.body === this.body);
			drafts.push({ where: this.where, body: this.body, note: chosen && (chosen.id === 'inside' || chosen.id === 'label') ? chosen.label : describe(this.chain[this.at]!) });
			if (this.alsoBlock && this.blockHost) drafts.push({ where: this.where, body: `||${this.blockHost}^`, note: 'Requests from what was hidden' });
			if (this.alsoScroll) drafts.push({ where: this.where, body: scrollBody, note: 'Lets the page scroll again' });
		} else {
			for (const { ad, on } of this.found) if (on) drafts.push({ where: this.where, body: ad.body, note: ad.reason });
		}
		if (!drafts.length || drafts.some((d) => !normalizeDraft(d))) return;
		const n = this.targets().length;
		const stage = this.stage;
		let ids: unknown;
		try {
			ids = await ipcRenderer.invoke('hoverdeck-adblock:own-add', drafts);
		} catch {
			ids = undefined;
		}
		if (this.closed || this.stage !== stage) return;
		if (!Array.isArray(ids)) {
			const status = this.panel.querySelector('.status');
			if (status) {
				status.textContent = 'The filter could not be saved.';
				status.classList.add('bad');
			}
			return;
		}
		this.showPreview(false);
		this.done(n, ids as string[]);
	}

	/** Kept: a line with a way back, which leaves by itself; the page is the user's again meanwhile. */
	private done(n: number, ids: string[]): void {
		this.stage = 'done';
		this.matched = [];
		this.catcher.hidden = true;
		this.update = () => undefined;
		const where = this.where === '*' ? 'every site' : this.where;
		const text = make('div', 'text', `${n === 1 ? '1 element' : `${n} elements`} hidden on ${where}`);
		const line = make('div', 'done');
		line.append(text, button('Undo', () => {
			void ipcRenderer.invoke('hoverdeck-adblock:own-undo', ids).catch(() => undefined).finally(() => this.close());
		}), button('Hide another', () => {
			clearTimeout(this.doneTimer);
			this.catcher.hidden = false;
			this.aim();
		}), button('×', () => this.close(), 'icon', 'Close'));
		this.panel.replaceChildren(line);
		this.leaveSoon();
	}

	/** One timer at a time: a second left running would close the picker over the next element. */
	private leaveSoon(): void {
		clearTimeout(this.doneTimer);
		this.doneTimer = window.setTimeout(() => this.close(), 8000);
	}

	// ---- the outlines ---------------------------------------------------------------------------------

	private draw(): void {
		const want: { el: Element; kind: string }[] = [];
		if (!this.previewing) {
			if (this.stage === 'aim' && this.hovered) want.push({ el: this.hovered, kind: 'main' });
			if (this.stage === 'tune') {
				const main = this.chain[this.at]!;
				for (const el of this.matched) want.push({ el, kind: el === main ? 'main' : '' });
			}
			if (this.stage === 'scan') {
				for (const { ad, on } of this.found) for (const el of ad.elements) want.push({ el, kind: this.lit.includes(el) ? 'lit' : on ? '' : 'off' });
			}
		}
		const boxes = this.boxes.children;
		let used = 0;
		for (const { el, kind } of want.slice(0, 500)) {
			const r = el.getBoundingClientRect();
			if (r.width <= 0 || r.height <= 0 || r.bottom < 0 || r.top > innerHeight || used >= 120) continue;
			const box = (boxes[used] ?? this.boxes.appendChild(make('div', 'box'))) as HTMLElement;
			used++;
			const name = `box ${kind}`;
			if (box.className !== name) box.className = name;
			const at = `${r.left},${r.top},${r.width},${r.height}`;
			if (box.dataset.at !== at) {
				box.dataset.at = at;
				box.style.left = `${r.left}px`;
				box.style.top = `${r.top}px`;
				box.style.width = `${r.width}px`;
				box.style.height = `${r.height}px`;
			}
		}
		while (boxes.length > used) boxes[boxes.length - 1]!.remove();
	}
}
