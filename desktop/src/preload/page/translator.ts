// The page half of Translate Page and Translate Selection: finds the page's sentences, writes
// their translations into the page's own text nodes, and draws the small card that says what is
// going on. The other half, which talks to Google Translate, is main/translate.ts.
//
// Not a preload: it is built beside them and put into the main frame's isolated world by main
// when the user asks for a translation, so a page that is never translated never carries it. The
// page cannot reach it, and its content policy does not apply to it (Chrome runs its own
// translator the same way).
//
// - **Only `Text.data` and four attributes are written, never the DOM's shape.** Google's own
//   element wraps text in <font>, and React then fails with "Failed to execute 'removeChild'".
// - **A sentence goes as one run** of text nodes between block boundaries (shared/translateMarkup.ts).
// - **What is on screen is handed out first**, then what is below it, then the rest.
// - **What the page adds or draws again is translated too**: a MutationObserver looks at the
//   changed places only, writes at once what it has an answer for, and wakes main for the rest.
// - Text that never stops changing (a clock) is left alone, and so is a place the page keeps
//   putting back: two observers undoing each other would freeze the tab.
// - **What may be translated is asked again at the moment of writing, and watched afterwards**: an
//   element made editable gets its own words back, or its editor would save the translation.
import { dealAnswer, runMarkup, type PageTranslator, type Part } from '../../shared/translateMarkup';

interface TextPart extends Part {
	readonly node: Text;
}
interface Run {
	readonly key: string;
	readonly holder: Element;
	readonly parts: readonly TextPart[];
	/** A run of one attribute rather than of text nodes. */
	readonly attribute?: string;
}
interface Written {
	readonly original: string;
	readonly written: string;
	/** The translation it was written for: a node away while the page was put back still carries an earlier one's. */
	readonly turn: number;
}

const never = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'FRAME', 'OBJECT', 'EMBED', 'CANVAS', 'MATH', 'TEXTAREA', 'AUDIO', 'VIDEO']);
const verbatim = new Set(['CODE', 'PRE', 'KBD', 'SAMP', 'VAR']);
const attributeNames = ['placeholder', 'title', 'alt', 'aria-label'];
/** What decides whether an element may be translated at all (`refused`). */
const controls = ['contenteditable', 'translate', 'class', 'value'];
const letter = /\p{L}/u;
/** Fonts that draw a word as a picture: translating "home" would break the icon. */
const iconFont = /^["']?[^,]*(icon|symbols|awesome|glyph)/i;
const maxRunParts = 60;
const maxRunChars = 4000;
/** One string longer than this is left as it is: the service answers slowly or not at all. */
const maxSingle = 20_000;
const quietMs = 3000;
/** Changes of one place answered before the browser gets to anything else; a page undoing ours at once makes them without end. */
const maxBurst = 20;

let active = false;
/** Whether main still takes what is found; after an error or a page too long it does not. */
let asking = false;
let turn = 0;
/** Counts the looks at the page, so that several lines of one place changed at once are one change. */
let look = 0;
let markLang: { readonly value: string | null } | undefined;
let answers = new Map<string, string>();
let pending = new Map<string, Run[]>();
/** Kept past Show Original: a node out of the page at that moment is put back when it returns (`late`). */
const texts = new WeakMap<Text, Written>();
const attributes = new WeakMap<Element, Map<string, Written>>();
let unusable = new Set<string>();
let observer: MutationObserver | undefined;
let late: MutationObserver | undefined;
const burst = new Map<Node, number>();
let observed = new WeakSet<Node>();
let givenUp = new WeakSet<Node>();
let reverts = new WeakMap<Node, { n: number; since: number }>();
let changes = new WeakMap<Element, { n: number; last: number; look: number; timer?: number }>();
let wake: ((state: 'work' | 'stopped') => void) | undefined;
let wakeTimer: number | undefined;

const tagOf = (el: Element): string => el.localName.toUpperCase();
const up = (node: Node): Element | null => {
	const parent = node.parentNode;
	return !parent ? null : parent instanceof Element ? parent : parent instanceof ShadowRoot ? parent.host : null;
};
const isInline = (style: CSSStyleDeclaration): boolean => style.display === 'inline' || style.display === 'contents' || style.display.startsWith('ruby');
const keepsLines = (style: CSSStyleDeclaration): boolean => /^(pre|preserve|break-spaces)/.test(style.getPropertyValue('white-space-collapse') || style.whiteSpace);

/** Not for a reader, or not ours to change: the page said so, or an editor would save it. */
function refused(el: Element): 'skip' | 'fixed' | undefined {
	const tag = tagOf(el);
	if (never.has(tag) || (el instanceof HTMLElement && el.isContentEditable) || el === card?.host || (tag === 'OPTION' && !el.hasAttribute('value'))) {
		return 'skip';
	}
	if (verbatim.has(tag)) {
		return 'fixed';
	}
	// On the whole page it only asks browsers not to offer; the user asked.
	if (el !== document.documentElement && el !== document.body && (el.getAttribute('translate')?.toLowerCase() === 'no' || el.classList.contains('notranslate'))) {
		return 'fixed';
	}
	return undefined;
}
function refusedAbove(el: Element | null): boolean {
	for (let at = el; at; at = up(at)) {
		if (refused(at)) {
			return true;
		}
	}
	return document.designMode === 'on';
}

/** Whether something between a run's block and one of its nodes is not to be written into. */
function refusedBelow(holder: Element, node: Text): boolean {
	for (let at = up(node); at && at !== holder; at = up(at)) {
		if (refused(at)) {
			return true;
		}
	}
	return false;
}

const sourceOf = (node: Text): string => {
	const record = texts.get(node);
	return record && record.written === node.data ? record.original : node.data;
};
const attributeSource = (el: Element, name: string): string => {
	const value = el.getAttribute(name) ?? '';
	const record = attributes.get(el)?.get(name);
	return record && record.written === value ? record.original : value;
};
const current = (record: Written | undefined, value: string | null): boolean => record?.turn === turn && record.written === value;
const isOurs = (run: Run): boolean => run.attribute
	? current(attributes.get(run.holder)?.get(run.attribute), run.holder.getAttribute(run.attribute))
	: run.parts.every((part) => part.fixed || current(texts.get(part.node), part.node.data));
/** A text area's own words are the user's, its placeholder is the page's. */
const attributesRefused = (el: Element): boolean => refusedAbove(tagOf(el) === 'TEXTAREA' ? up(el) : el);

function write(run: Run): void {
	const answer = answers.get(run.key);
	if (answer === undefined || !run.holder.isConnected) {
		return;
	}
	const dealt = dealAnswer(answer, run.parts);
	if (!dealt) {
		return;
	}
	if (run.attribute) {
		if (!attributesRefused(run.holder) && attributeSource(run.holder, run.attribute) === run.parts[0].text && dealt[0] !== undefined) {
			let records = attributes.get(run.holder);
			if (!records) {
				attributes.set(run.holder, records = new Map());
			}
			records.set(run.attribute, { original: run.parts[0].text, written: dealt[0], turn });
			run.holder.setAttribute(run.attribute, dealt[0]);
		}
		return;
	}
	// The page may have changed the sentence while its translation was on the way, or made it editable.
	if (refusedAbove(run.holder) || run.parts.some((part) => !part.fixed && refusedBelow(run.holder, part.node))) {
		return;
	}
	if (run.parts.some((part) => !part.node.isConnected || (!part.fixed && sourceOf(part.node) !== part.text) || givenUp.has(part.node))) {
		return;
	}
	for (const [at, part] of run.parts.entries()) {
		if (!part.fixed) {
			const next = dealt[at] ?? part.text;
			texts.set(part.node, { original: part.text, written: next, turn });
			if (part.node.data !== next) {
				part.node.data = next;
			}
		}
	}
}

/** A run found: written now if its answer is known, kept for the next batch if not. */
function found(run: Run, changed: boolean): void {
	if (unusable.has(run.key) || isOurs(run) || run.parts.some((part) => givenUp.has(part.node))) {
		return;
	}
	if (answers.has(run.key)) {
		write(run);
		return;
	}
	if (!asking || (changed && !settled(run.holder))) {
		return;
	}
	const same = pending.get(run.key);
	if (same) {
		same.push(run);
	} else {
		pending.set(run.key, [run]);
	}
}

/** Whether a changed place is worth asking about: one that changed a few times running waits until it is quiet. */
function settled(holder: Element): boolean {
	const now = Date.now();
	let seen = changes.get(holder);
	if (!seen || now - seen.last > quietMs * 3) {
		changes.set(holder, seen = { n: 0, last: now, look: 0 });
	}
	if (seen.look === look) {
		return seen.n <= 3;
	}
	seen.look = look;
	seen.n++;
	seen.last = now;
	if (seen.n <= 3) {
		return true;
	}
	clearTimeout(seen.timer);
	const waiting = seen;
	seen.timer = window.setTimeout(() => {
		if (active && holder.isConnected) {
			waiting.n = 0;
			look++;
			scan(holder, { changed: true, shallow: true });
			nudge();
		}
	}, quietMs);
	return false;
}

function attributesOf(el: Element, changed: boolean): void {
	for (const name of attributeNames) {
		if (el.hasAttribute(name)) {
			const text = attributeSource(el, name);
			if (letter.test(text) && text.length <= maxSingle) {
				// A detached text node only fills the shape; it is never read.
				found({ key: runMarkup([{ text }]), holder: el, attribute: name, parts: [{ text, node: blank }] }, changed);
			}
		}
	}
}
const blank = document.createTextNode('');

/** Every run under an element; `shallow`: only the runs directly in it, not those of the blocks inside. */
function scan(root: Element | ShadowRoot, options: { readonly changed?: boolean; readonly shallow?: boolean } = {}): void {
	const changed = options.changed === true;
	let run: TextPart[] = [];
	let chars = 0;
	let lines = false;
	const flush = (holder: Element): void => {
		// Code or a space at either end is no part of the sentence.
		const idle = (part: TextPart | undefined): boolean => !!part && (part.fixed === true || !part.text.trim());
		while (idle(run.at(-1))) {
			run.pop();
		}
		while (idle(run[0])) {
			run.shift();
		}
		if (run.some((part) => !part.fixed && letter.test(part.text)) && chars <= maxSingle) {
			const key = runMarkup(run, lines);
			found({ key, holder, parts: run }, changed);
		}
		run = [];
		chars = 0;
	};
	const add = (part: TextPart, holder: Element): void => {
		if (run.length && (run.length >= maxRunParts || chars + part.text.length > maxRunChars)) {
			flush(holder);
		}
		run.push(part);
		chars += part.text.length;
	};
	const children = (parent: Element | ShadowRoot, holder: Element, style: CSSStyleDeclaration, link: boolean): void => {
		const icon = iconFont.test(style.fontFamily);
		for (let node = parent.firstChild; node; node = node.nextSibling) {
			if (node instanceof Text) {
				const text = sourceOf(node);
				if (!text.trim()) {
					// Between two words of a sentence it is their space.
					const last = run.at(-1);
					if (last && text && !/\s$/.test(last.text)) {
						add({ text, node, link: false, fixed: false }, holder);
					}
				} else if (!icon) {
					lines = keepsLines(style);
					add({ text, node, ...(link ? { link } : {}) }, holder);
				}
			} else if (node instanceof Element) {
				element(node, holder, link);
			}
		}
	};
	const element = (el: Element, holder: Element, link: boolean): void => {
		const tag = tagOf(el);
		if (tag === 'BR') {
			flush(holder);
			return;
		}
		const why = refused(el);
		if (why) {
			if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'NOSCRIPT') {
				return;
			}
			const only = el.firstChild;
			// A word of code in a sentence goes with it, untouched.
			if (why === 'fixed' && only instanceof Text && !only.nextSibling && only.data.length < 200 && isInline(getComputedStyle(el))) {
				add({ text: only.data, node: only, fixed: true }, holder);
			} else {
				flush(holder);
				if (tag === 'TEXTAREA' && !attributesRefused(el)) {
					attributesOf(el, changed);
				}
			}
			return;
		}
		attributesOf(el, changed);
		const style = getComputedStyle(el);
		const inline = isInline(style);
		if (!inline) {
			flush(holder);
			if (options.shallow) {
				return;
			}
		}
		const inside = inline ? holder : el;
		if (el.shadowRoot) {
			flush(holder);
			watch(el.shadowRoot);
			children(el.shadowRoot, inside, style, false);
			flush(inside);
		}
		children(el, inside, style, link || tag === 'A' || tag === 'BUTTON');
		if (!inline) {
			flush(inside);
		}
	};
	const holder = root instanceof ShadowRoot ? root.host : root;
	if (root instanceof Element && refused(root)) {
		return;
	}
	if (root instanceof Element) {
		attributesOf(root, changed);
		if (root.shadowRoot) {
			watch(root.shadowRoot);
			children(root.shadowRoot, holder, getComputedStyle(root), false);
			flush(holder);
		}
	}
	children(root, holder, getComputedStyle(holder), !!holder.closest('a,button'));
	flush(holder);
}

/** The page's title, which is no part of the body. */
function scanTitle(changed: boolean): void {
	const node = document.head?.querySelector('title')?.firstChild;
	if (node instanceof Text && node.parentElement) {
		const text = sourceOf(node);
		if (letter.test(text)) {
			found({ key: runMarkup([{ text }]), holder: node.parentElement, parts: [{ text, node }] }, changed);
		}
	}
}

function watch(root: Node): void {
	if (observer && !observed.has(root)) {
		observed.add(root);
		observer.observe(root, { subtree: true, childList: true, characterData: true, attributes: true, attributeOldValue: true, attributeFilter: [...attributeNames, ...controls] });
	}
}

/** The block a text belongs to: its sentence may run over several inline elements. */
function blockOf(node: Node): Element | null {
	let el = node instanceof Element ? node : up(node);
	while (el && el !== document.body && isInline(getComputedStyle(el))) {
		el = up(el) ?? null;
	}
	return el;
}

/** Whether a change of one of `controls` may have changed what `refused` answers; classes change all the time. */
function switched(el: Element, name: string, before: string | null): boolean {
	switch (name) {
		case 'class': return (before ?? '').split(/\s+/).includes('notranslate') !== el.classList.contains('notranslate');
		case 'value': return tagOf(el) === 'OPTION' && (before === null) === el.hasAttribute('value');
		default: return tagOf(el) !== 'TEXTAREA';
	}
}

/** The page's own words again in everything under a node that still has ours. */
function restoreUnder(root: Node): void {
	const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
	for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
		if (node instanceof Text) {
			const record = texts.get(node);
			texts.delete(node);
			if (record && record.written === node.data && record.original !== node.data) {
				node.data = record.original;
			}
		} else if (node instanceof Element) {
			const records = attributes.get(node);
			attributes.delete(node);
			for (const [name, record] of records ?? []) {
				if (node.getAttribute(name) === record.written) {
					node.setAttribute(name, record.original);
				}
			}
			if (node.shadowRoot) {
				late?.observe(node.shadowRoot, { subtree: true, childList: true });
				restoreUnder(node.shadowRoot);
			}
		}
	}
}

function onMutations(records: readonly MutationRecord[]): void {
	if (!active) {
		return;
	}
	look++;
	const blocks = new Set<Element>();
	const added = new Set<Element>();
	const counted = new Set<Node>();
	// A page that undoes every change at once (its own observer) and this one would go on for ever,
	// and nothing else in the tab would run: whatever is undone, and however, the place is counted.
	const looping = (place: Node): boolean => {
		if (!counted.has(place)) {
			counted.add(place);
			if (!burst.size) {
				window.setTimeout(() => burst.clear());
			}
			burst.set(place, (burst.get(place) ?? 0) + 1);
		}
		return burst.get(place)! > maxBurst;
	};
	for (const record of records) {
		const target = record.target;
		if (record.type === 'characterData') {
			if (!(target instanceof Text) || !target.isConnected) {
				continue;
			}
			const written = texts.get(target);
			if (current(written, target.data) || looping(target)) {
				continue;
			}
			if (written && written.original === target.data) {
				// The page put its own words back over ours.
				const now = Date.now();
				let count = reverts.get(target);
				if (!count || now - count.since > 1000) {
					reverts.set(target, count = { n: 0, since: now });
				}
				if (++count.n > 3) {
					givenUp.add(target);
					continue;
				}
			}
			if (target.parentElement?.localName === 'title') {
				scanTitle(true);
				continue;
			}
			const block = blockOf(target);
			if (block) {
				blocks.add(block);
			}
		} else if (record.type === 'attributes') {
			const el = target as Element;
			const name = record.attributeName ?? '';
			if (!el.isConnected) {
				continue;
			}
			if (controls.includes(name)) {
				if (!switched(el, name, record.oldValue)) {
					continue;
				}
				if (refusedAbove(el)) {
					restoreUnder(el);
				}
				// The sentence around it reads differently now, with this in it or without.
				if (!looping(el)) {
					const block = blockOf(el);
					if (block === el) {
						added.add(el);
					} else if (block) {
						blocks.add(block);
					}
				}
			} else if (!current(attributes.get(el)?.get(name), el.getAttribute(name)) && !looping(el) && !attributesRefused(el)) {
				attributesOf(el, true);
			}
		} else {
			// Rows only added are new text however many come; a place emptied and filled again may be ours undone.
			if (record.removedNodes.length ? looping(target) : (burst.get(target) ?? 0) > maxBurst) {
				continue;
			}
			if (target instanceof Element && target.localName === 'title') {
				scanTitle(true);
				continue;
			}
			for (const node of record.addedNodes) {
				if (!node.isConnected || node === card?.host) {
					continue;
				}
				if (node instanceof Element && !isInline(getComputedStyle(node))) {
					added.add(node);
				} else if (node instanceof Element || (node instanceof Text && node.data.trim() && !current(texts.get(node), node.data))) {
					const block = blockOf(node);
					if (block) {
						blocks.add(block);
					}
				}
			}
		}
	}
	const inAdded = (el: Element): boolean => {
		for (let at = up(el); at; at = up(at)) {
			if (added.has(at)) {
				return true;
			}
		}
		return false;
	};
	for (const el of added) {
		if (inAdded(el)) {
			continue;
		}
		if (refusedAbove(el)) {
			// Moved into an editor with our words in it.
			restoreUnder(el);
		} else {
			// New elements are new text, not a text that keeps changing.
			scan(el);
		}
	}
	for (const el of blocks) {
		if (!added.has(el) && !inAdded(el) && !refusedAbove(el)) {
			scan(el, { changed: true, shallow: true });
		}
	}
	nudge();
}

/** Wakes main a moment later, when there is something to translate. */
function nudge(): void {
	if (!wake || !pending.size || wakeTimer !== undefined) {
		return;
	}
	wakeTimer = window.setTimeout(() => {
		wakeTimer = undefined;
		if (pending.size) {
			wake?.('work');
			wake = undefined;
		}
	}, 150);
}

/** On screen first, then below, above, and what is not laid out at all. */
function order(run: Run): number {
	const rect = run.holder.getClientRects()[0];
	return !rect ? 3 : rect.bottom < 0 ? 2 : rect.top > innerHeight ? 1 : 0;
}

function putBack(): void {
	active = false;
	observer?.disconnect();
	observer = undefined;
	late?.disconnect();
	// A view the page has taken out for now (a closed menu, another tab of it) is put back as it returns.
	late = new MutationObserver((records) => {
		for (const record of records) {
			for (const node of record.addedNodes) {
				if (node.isConnected) {
					restoreUnder(node);
				}
			}
		}
	});
	late.observe(document, { subtree: true, childList: true });
	restoreUnder(document.documentElement);
	if (markLang) {
		if (markLang.value === null) {
			document.documentElement.removeAttribute('lang');
		} else {
			document.documentElement.lang = markLang.value;
		}
		markLang = undefined;
	}
	answers = new Map();
	pending = new Map();
	unusable = new Set();
	observed = new WeakSet();
	givenUp = new WeakSet();
	reverts = new WeakMap();
	changes = new WeakMap();
	clearTimeout(wakeTimer);
	wakeTimer = undefined;
	wake?.('stopped');
	wake = undefined;
}

// ---- the card -----------------------------------------------------------------------------

const styles = `
:host { all: initial; position: fixed; inset: 0; width: 100vw; height: 100vh; margin: 0; padding: 0; border: 0; background: none; overflow: visible; pointer-events: none; z-index: 2147483647; color-scheme: light dark; }
* { box-sizing: border-box; font: 13px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
.card { position: fixed; pointer-events: auto; max-width: min(420px, calc(100vw - 24px)); padding: 10px 12px; border-radius: 10px; background: light-dark(#fff, #252629); color: light-dark(#1f2023, #ececee); border: 1px solid light-dark(#0000001f, #ffffff24); box-shadow: 0 8px 28px #0004; }
.status { top: 12px; right: 12px; display: flex; align-items: center; gap: 10px; }
.text { white-space: pre-wrap; overflow-wrap: anywhere; user-select: text; cursor: text; }
.bubble .text { max-height: 40vh; overflow: auto; font-size: 14px; }
.foot { display: flex; align-items: center; gap: 8px; margin-top: 8px; }
.from { flex: 1; color: light-dark(#6a6c72, #a0a2a8); font-size: 11px; }
button { appearance: none; border: 0; border-radius: 6px; padding: 4px 9px; background: light-dark(#0000000f, #ffffff1a); color: inherit; cursor: pointer; white-space: nowrap; }
button:hover { background: light-dark(#0000001f, #ffffff2b); }
button:focus-visible { outline: 2px solid #4d9bff; outline-offset: 1px; }
.spin { flex: none; width: 14px; height: 14px; border-radius: 50%; border: 2px solid light-dark(#0002, #fff3); border-top-color: #4d9bff; animation: spin .8s linear infinite; }
@keyframes spin { to { transform: rotate(1turn); } }
@media (prefers-reduced-motion: reduce) { .spin { animation-duration: 3s; } }
`;

let card: { readonly host: HTMLElement; close(): void } | undefined;

function openCard(kind: 'status' | 'bubble', fill: (box: HTMLElement) => void, onClose?: () => void): HTMLElement {
	card?.close();
	// A closed root in the isolated world: the page can neither read it nor press its buttons.
	// A constructed sheet: no `style-src` stops it. A popover: above the page's own dialogs.
	const host = document.createElement('div');
	host.setAttribute('popover', 'manual');
	const root = host.attachShadow({ mode: 'closed' });
	const sheet = new CSSStyleSheet();
	sheet.replaceSync(styles);
	root.adoptedStyleSheets = [sheet];
	const box = document.createElement('div');
	box.className = `card ${kind}`;
	box.setAttribute('role', kind === 'status' ? 'status' : 'dialog');
	root.append(box);
	fill(box);
	const outside = (event: Event): void => {
		if (event.isTrusted && !event.composedPath().includes(host)) {
			mine.close();
		}
	};
	const key = (event: KeyboardEvent): void => {
		if (event.isTrusted && event.key === 'Escape') {
			event.stopImmediatePropagation();
			event.preventDefault();
			mine.close();
		}
	};
	const mine = {
		host,
		close: (): void => {
			if (card === mine) {
				card = undefined;
			}
			host.remove();
			removeEventListener('pointerdown', outside, true);
			removeEventListener('keydown', key, true);
			onClose?.();
		},
	};
	card = mine;
	if (kind === 'bubble') {
		addEventListener('pointerdown', outside, true);
		addEventListener('keydown', key, true);
	}
	document.documentElement.append(host);
	try {
		host.showPopover();
	} catch {
		// Without the top layer it still has the highest z-index.
	}
	return box;
}
const element = (tag: string, className: string, text = ''): HTMLElement => {
	const el = document.createElement(tag);
	el.className = className;
	el.textContent = text;
	return el;
};
const button = (label: string, run: () => void): HTMLElement => {
	const el = element('button', '', label);
	el.addEventListener('click', (event) => {
		if (event.isTrusted) {
			run();
		}
	});
	return el;
};

let bubbleAt: { readonly left: number; readonly top: number; readonly bottom: number } | undefined;
/** The bubble still waiting for its text; closed meanwhile, the answer is not shown. */
let waitingBubble: typeof card;

function placeBubble(box: HTMLElement): void {
	const at = bubbleAt!;
	const { width, height } = box.getBoundingClientRect();
	const below = at.bottom + 8;
	const top = below + height <= innerHeight - 8 || at.top - 8 - height < 8 ? below : at.top - 8 - height;
	box.style.left = `${Math.max(12, Math.min(at.left, innerWidth - width - 12))}px`;
	box.style.top = `${Math.max(8, Math.min(top, innerHeight - height - 8))}px`;
}

const api: PageTranslator = {
	begin(lang: string, name: string): void {
		putBack();
		late?.disconnect();
		late = undefined;
		active = true;
		asking = true;
		turn++;
		observer = new MutationObserver(onMutations);
		watch(document);
		markLang = { value: document.documentElement.getAttribute('lang') };
		document.documentElement.lang = lang;
		openCard('status', (box) => box.append(element('span', 'spin'), element('span', '', `Translating into ${name}…`), button('Cancel', () => api.restore())));
		scanTitle(false);
		if (document.body) {
			scan(document.body);
		}
	},

	state(): boolean {
		return active;
	},

	take(maxChars: number): { active: boolean; items: string[] } {
		const items: string[] = [];
		let used = 0;
		const list = [...pending].map(([key, runs]) => {
			const alive = runs.filter((run) => run.holder.isConnected);
			return { key, alive, at: alive.length ? Math.min(...alive.slice(0, 20).map(order)) : 4 };
		});
		for (const { key, alive, at } of list.sort((a, b) => a.at - b.at)) {
			if (!alive.length || at === 4) {
				pending.delete(key);
				continue;
			}
			if (items.length && used + key.length > maxChars) {
				break;
			}
			items.push(key);
			used += key.length;
		}
		return { active, items };
	},

	put(pairs: readonly (readonly [string, string])[]): void {
		if (!active) {
			return;
		}
		for (const [key, answer] of pairs) {
			const runs = pending.get(key) ?? [];
			pending.delete(key);
			if (answer) {
				answers.set(key, answer);
				runs.forEach(write);
			} else {
				unusable.add(key);
			}
		}
	},

	wait(): Promise<'work' | 'stopped'> {
		return new Promise((resolve) => {
			if (!active) {
				resolve('stopped');
				return;
			}
			wake = resolve;
			nudge();
		});
	},

	done(from: string, name: string): void {
		const box = openCard('status', (into) => into.append(element('span', '', `Google Translate: ${from ? `${from} → ${name}` : name}`), button('Show Original', () => api.restore()), button('OK', () => card?.close())));
		const mine = card;
		let timer = window.setTimeout(() => leave(), 5000);
		const leave = (): void => {
			if (card === mine) {
				mine?.close();
			}
		};
		box.addEventListener('pointerenter', () => clearTimeout(timer));
		box.addEventListener('pointerleave', () => {
			timer = window.setTimeout(leave, 2500);
		});
	},

	say(text: string, restore: boolean): void {
		if (restore) {
			putBack();
		}
		// Main asks for nothing more: what the page adds would only pile up.
		asking = false;
		pending.clear();
		openCard('status', (box) => box.append(element('span', '', text), ...(active ? [button('Show Original', () => api.restore())] : []), button('OK', () => card?.close())));
	},

	restore(): void {
		putBack();
		card?.close();
	},

	bubble(point): void {
		const selection = getSelection();
		const rect = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0).getBoundingClientRect() : undefined;
		// Selected in a frame or a field the range says nothing: then where it was clicked.
		const usable = rect && rect.width > 0 && rect.bottom > 0 && rect.top < innerHeight;
		bubbleAt = usable ? { left: rect.left, top: rect.top, bottom: Math.min(rect.bottom, innerHeight - 60) } : { left: point.x, top: point.y, bottom: point.y };
		placeBubble(openCard('bubble', (box) => box.append(element('span', 'spin'))));
		waitingBubble = card;
	},

	answer(text: string, note: string, copy: boolean): Promise<'copy' | 'closed'> {
		return new Promise((resolve) => {
			if (!card || card !== waitingBubble) {
				resolve('closed');
				return;
			}
			waitingBubble = undefined;
			const box = openCard('bubble', (into) => {
				const foot = element('div', 'foot');
				foot.append(element('span', 'from', note));
				if (copy) {
					foot.append(button('Copy', () => {
						resolve('copy');
						card?.close();
					}));
				}
				into.append(element('div', 'text', text), foot);
			}, () => resolve('closed'));
			placeBubble(box);
		});
	},
};

(globalThis as unknown as { __hoverdeckTranslator?: PageTranslator }).__hoverdeckTranslator ??= api;
