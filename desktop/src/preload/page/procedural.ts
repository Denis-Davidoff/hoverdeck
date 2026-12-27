// uBlock Origin's procedural operators, run in the page: for the filter lists' filters
// (adblock.ts) and the user's own (ownFilters.ts). Nothing here parses markup; selectors go to
// `querySelectorAll` / `matches`, which refuse what they cannot read.
import type { Operator } from '../../shared/pageFilters';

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

/** The elements a chain of operators comes to; none when one of them cannot be read. */
export function select(ops: readonly Operator[]): Element[] {
	let elements: Element[] = [];
	ops.forEach((op, index) => {
		if (index && !elements.length) return;
		try {
			elements = step(elements, op, index === 0);
		} catch {
			elements = [];
		}
	});
	return elements;
}
