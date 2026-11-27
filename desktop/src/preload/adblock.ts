// The page half of the built-in ad blocker (main/adblock.ts), a preload of every http(s) frame of
// the browser tabs' session. It runs in the preload's isolated world: the page cannot see it, and
// it offers the page nothing. What it does:
//
// - at document start, asks main (synchronously, a fraction of a millisecond) for the page's
//   element-hiding rules and inserts them as a *user* stylesheet, which outranks the page's own
//   `!important`;
// - as classes and ids appear, asks for the generic rules matching them (uBlock Origin's and
//   Brave's way: the generic list is far too long to insert whole);
// - applies the page's procedural filters (`:has-text`, `:upward`, `:remove()`, `:style()`, …) on
//   load and after changes, a few times a second at most.
//
// Nothing here parses markup; selectors go to `querySelectorAll` / `matches`, which refuse what
// they cannot read.
import { ipcRenderer, webFrame } from 'electron';

interface Cosmetic {
	css: string;
	script: string;
	procedural: string[];
	generichide: boolean;
	exceptions: string[];
}

interface Operator {
	type: string;
	arg: string;
}

interface Procedural {
	selector: Operator[];
	action?: { type: 'remove' | 'style' | 'remove-attr' | 'remove-class'; arg?: string } | null;
}

function start(): void {
	if (!/^https?:$/.test(location.protocol)) return;
	let rules: Cosmetic | null = null;
	try {
		rules = ipcRenderer.sendSync('hoverdeck-adblock:cosmetic', location.href) as Cosmetic | null;
	} catch {
		return;
	}
	if (!rules) return;
	if (rules.css) hide(rules.css);
	if (rules.script) void webFrame.executeJavaScript(rules.script).catch(() => undefined);
	if (!rules.generichide) watchGeneric(rules.exceptions);
	const procedural = rules.procedural.map(parse).filter((p): p is Procedural => !!p);
	if (procedural.length) runProcedural(procedural);
	watchCount();
}

// ---- what is hidden, counted for the toolbar's shield -------------------------------------------

const selectors: string[] = [];
let proceduralHits = 0;
let reported = -1;
let counting = false;
let lastCount = 0;

/** Inserts the rules (`selector{display:none!important}`, one per line) and remembers the selectors. */
function hide(css: string): void {
	webFrame.insertCSS(css, { cssOrigin: 'user' });
	for (const line of css.split('\n')) {
		const end = line.lastIndexOf('{display:none!important}');
		if (end > 0) selectors.push(line.slice(0, end));
	}
	scheduleCount();
}

let countCost = 0;

/**
 * Counted when the page is idle and on screen, the elements matched now plus those the procedural
 * filters hid or removed: at most every 2 s, and less often on a page where counting costs (eight
 * times the last count's own time between two).
 */
function scheduleCount(): void {
	if (counting) return;
	counting = true;
	const wait = Math.max(0, Math.max(2000, countCost * 8) - (Date.now() - lastCount));
	setTimeout(() => whenShown(() => requestIdleCallback(count, { timeout: 2000 })), wait);
}

/** Runs `run` now if the page is on screen, else when it comes back. */
function whenShown(run: () => void): void {
	if (document.visibilityState !== 'hidden') {
		run();
		return;
	}
	document.addEventListener('visibilitychange', function shown() {
		if (document.visibilityState === 'hidden') return;
		document.removeEventListener('visibilitychange', shown);
		run();
	});
}

function count(): void {
	counting = false;
	const started = performance.now();
	lastCount = Date.now();
	if (!document.documentElement) return;
	const found = new Set<Element>();
	const take = (selector: string) => document.querySelectorAll(selector).forEach((el) => found.add(el));
	for (let k = 0; k < selectors.length; k += 200) {
		const chunk = selectors.slice(k, k + 200);
		try {
			take(`:is(${chunk.join(',')})`);
		} catch {
			// One selector this browser cannot read spoils the list; then each on its own.
			for (const selector of chunk) {
				try {
					take(selector);
				} catch {
					// skipped
				}
			}
		}
	}
	const total = found.size + proceduralHits;
	countCost = performance.now() - started;
	if (total !== reported) {
		reported = total;
		ipcRenderer.send('hoverdeck-adblock:hidden', total);
	}
}

function watchCount(): void {
	const begin = () => {
		new MutationObserver(scheduleCount).observe(document.documentElement, { childList: true, subtree: true });
		scheduleCount();
	};
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin, { once: true });
	else begin();
	addEventListener('load', scheduleCount, { once: true });
}

// ---- generic rules, by the classes and ids on the page ----------------------------------------

function watchGeneric(exceptions: string[]): void {
	const seenClasses = new Set<string>();
	const seenIds = new Set<string>();
	let classes: string[] = [];
	let ids: string[] = [];
	let queued = false;
	let pending = 0;
	const flush = () => {
		queued = false;
		if (!classes.length && !ids.length) return;
		const c = classes;
		const i = ids;
		classes = [];
		ids = [];
		pending++;
		void ipcRenderer.invoke('hoverdeck-adblock:generic', c, i, exceptions).then((css: unknown) => {
			if (typeof css === 'string' && css) hide(css);
		}, () => undefined).finally(() => {
			pending--;
		});
	};
	const queue = () => {
		if (queued) return;
		queued = true;
		// The first batch goes at once (the page's first paint), the rest gathered.
		setTimeout(flush, pending ? 100 : 0);
	};
	const note = (el: Element) => {
		const id = el.id;
		if (id && id.length <= 200 && !seenIds.has(id)) {
			seenIds.add(id);
			ids.push(id);
		}
		const list = el.classList;
		for (let k = 0; k < list.length; k++) {
			const name = list[k]!;
			if (name.length <= 200 && !seenClasses.has(name)) {
				seenClasses.add(name);
				classes.push(name);
			}
		}
	};
	const scan = (root: Element) => {
		note(root);
		const found = root.querySelectorAll('[id],[class]');
		for (let k = 0; k < found.length && seenClasses.size + seenIds.size < 100_000; k++) note(found[k]!);
	};
	const observer = new MutationObserver((records) => {
		for (const record of records) {
			if (record.type === 'attributes') {
				if (record.target instanceof Element) note(record.target);
				continue;
			}
			record.addedNodes.forEach((node) => {
				if (node instanceof Element) scan(node);
			});
		}
		if (classes.length || ids.length) queue();
	});
	const begin = () => {
		const root = document.documentElement;
		if (!root) return false;
		scan(root);
		observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'id'] });
		if (classes.length || ids.length) queue();
		return true;
	};
	if (!begin()) {
		const wait = new MutationObserver(() => {
			if (begin()) wait.disconnect();
		});
		wait.observe(document, { childList: true });
	}
}

// ---- procedural filters -------------------------------------------------------------------------

function parse(json: string): Procedural | undefined {
	try {
		const value = JSON.parse(json) as Procedural;
		if (!Array.isArray(value.selector) || !value.selector.length) return undefined;
		return value;
	} catch {
		return undefined;
	}
}

/** `/re/flags` as a RegExp, anything else as a plain substring test. */
function textTest(arg: string): (text: string) => boolean {
	const m = /^\/(.+)\/([imsu]*)$/.exec(arg);
	if (m) {
		try {
			const re = new RegExp(m[1]!, m[2]);
			return (text) => re.test(text);
		} catch {
			return () => false;
		}
	}
	return (text) => text.includes(arg);
}

function step(elements: Element[], op: Operator, first: boolean): Element[] {
	const out: Element[] = [];
	const add = (el: Element | null | undefined) => {
		if (el && !out.includes(el)) out.push(el);
	};
	switch (op.type) {
		case 'css-selector': {
			if (first) return [...document.querySelectorAll(op.arg)];
			const arg = op.arg.trim();
			for (const el of elements) {
				if (arg.startsWith('+') || arg.startsWith('~')) {
					const rest = arg.slice(1).trim();
					for (let s = el.nextElementSibling; s; s = s.nextElementSibling) {
						if (s.matches(rest)) add(s);
						if (arg.startsWith('+')) break;
					}
				} else {
					el.querySelectorAll(`:scope ${arg}`).forEach(add);
				}
			}
			return out;
		}
		case 'has-text': {
			const test = textTest(op.arg);
			return elements.filter((el) => test(el.textContent ?? ''));
		}
		case 'min-text-length': {
			const min = Number(op.arg);
			return elements.filter((el) => (el.textContent ?? '').length >= min);
		}
		case 'matches-attr': {
			const m = /^"?(.+?)"?(?:="?(.*?)"?)?$/.exec(op.arg);
			if (!m) return [];
			const name = textTest(m[1]!);
			const value = m[2] === undefined ? undefined : textTest(m[2]);
			return elements.filter((el) => [...el.attributes].some((a) => name(a.name) && (!value || value(a.value))));
		}
		case 'matches-path': {
			const test = textTest(op.arg);
			return test(location.pathname + location.search) ? elements : [];
		}
		case 'upward': {
			const n = Number(op.arg);
			for (const el of elements) {
				if (Number.isInteger(n) && n > 0) {
					let up: Element | null = el;
					for (let k = 0; k < n && up; k++) up = up.parentElement;
					add(up);
				} else {
					add(el.parentElement?.closest(op.arg));
				}
			}
			return out;
		}
		case 'xpath': {
			const roots = first ? [document] : elements;
			for (const root of roots) {
				const result = document.evaluate(op.arg, root, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
				for (let k = 0; k < result.snapshotLength; k++) {
					const node = result.snapshotItem(k);
					if (node instanceof Element) add(node);
				}
			}
			return out;
		}
		default:
			// matches-css(-before/-after) need computed styles of every candidate: not applied.
			return [];
	}
}

function select(filter: Procedural): Element[] {
	let elements: Element[] = [];
	filter.selector.forEach((op, index) => {
		if (index && !elements.length) return;
		try {
			elements = step(elements, op, index === 0);
		} catch {
			elements = [];
		}
	});
	return elements;
}

const safeStyle = /^[^{}<>\\]*$/;

function apply(filter: Procedural, el: Element): void {
	const action = filter.action;
	if (!action) {
		(el as HTMLElement).style?.setProperty('display', 'none', 'important');
		return;
	}
	switch (action.type) {
		case 'remove':
			el.remove();
			break;
		case 'style':
			if (action.arg && safeStyle.test(action.arg)) (el as HTMLElement).style.cssText += `;${action.arg}`;
			break;
		case 'remove-attr':
			if (action.arg) el.removeAttribute(action.arg);
			break;
		case 'remove-class':
			if (action.arg) el.classList.remove(action.arg);
			break;
	}
}

function runProcedural(filters: Procedural[]): void {
	const done = new WeakMap<Element, Set<Procedural>>();
	let scheduled = false;
	let last = 0;
	let cost = 0;
	const run = () => {
		scheduled = false;
		last = Date.now();
		const started = performance.now();
		for (const filter of filters) {
			for (const el of select(filter)) {
				let applied = done.get(el);
				if (!applied) done.set(el, (applied = new Set()));
				// A style or attribute action is kept applied; hiding once is enough.
				if (applied.has(filter) && (!filter.action || filter.action.type === 'remove')) continue;
				if (!applied.size) {
					proceduralHits++;
					scheduleCount();
				}
				applied.add(filter);
				apply(filter, el);
			}
		}
		cost = performance.now() - started;
	};
	// After changes, at most four times a second, and less often where a run costs (ten times its
	// own time between two); a page in the background waits until it is shown.
	const schedule = () => {
		if (scheduled) return;
		scheduled = true;
		setTimeout(() => whenShown(run), Math.max(0, Math.max(250, cost * 10) - (Date.now() - last)));
	};
	const begin = () => {
		run();
		new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
	};
	if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', begin, { once: true });
	else begin();
}

// Hyperlink auditing (`<a ping>`): a click on such a link also posts to the addresses in `ping`,
// which is all it is for. Taken off the link before the click's default action; Chromium's switch
// for it (`--no-pings`) is Chrome's, not Electron's. Runs whether the blocker is on or not: it is
// tracking, not an ad.
for (const type of ['click', 'auxclick']) {
	addEventListener(type, (event) => {
		for (const node of event.composedPath()) {
			if (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) {
				node.removeAttribute('ping');
				break;
			}
		}
	}, { capture: true });
}

start();
