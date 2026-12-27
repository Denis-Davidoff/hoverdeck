// From an element the user points at to filters that will find it again tomorrow. Class names made
// up by a build (`x1Y2z`) change with the site's next release, so what is looked for is, in this
// order of worth: a name that says advertising, what is inside (an ad server's frame, a link with
// an advertising token), the label a law makes the site print ("Реклама", "Sponsored"), and only
// then the element's place in the page.
import { adLabel, adName, sameSite, stableName } from '../../shared/pageFilters';
import { elementsOf } from './ownFilters';

export interface Suggestion {
	readonly id: 'similar' | 'inside' | 'label' | 'exact';
	readonly label: string;
	readonly body: string;
}

const quote = (text: string): string => `"${text.replace(/["\\]/g, '\\$&')}"`;
const tagOf = (el: Element): string => CSS.escape(el.localName);

/** Layout helpers and utility classes: on half the page's elements, so they tell nothing. */
const generic = /^(row|rows|col|cols|column|columns|col-.*|container.*|wrap|wrapper|inner|outer|content|block|item|box|card|grid|flex|inline.*|clearfix|relative|absolute|static|overflow-.*|[mp][trblxyse]?-\w+|w-.*|h-.*|min-.*|max-.*|text-.*|font-.*|bg-.*|items-.*|justify-.*|self-.*|gap-.*|space-.*|rounded.*|border.*|shadow.*|order-.*|z-.*|d-.*|left|right|top|bottom|center|small|medium|large|full)$/i;

/** The host an element loads from or leads to, when it is another site's. */
export function foreignHost(el: Element): string | undefined {
	return foreignUrl(el)?.hostname;
}

function foreignUrl(el: Element): URL | undefined {
	const raw = el.getAttribute('src') ?? el.getAttribute('data-src') ?? el.getAttribute('href') ?? '';
	try {
		const url = new URL(raw, document.baseURI);
		return /^https?:$/.test(url.protocol) && url.hostname && !sameSite(url.hostname, location.hostname) ? url : undefined;
	} catch {
		return undefined;
	}
}

const adLink = 'a[href*="erid="], a[rel~="sponsored"]';

/** What an element is by itself, in names and addresses that last; nothing when it has none. */
function ownPart(el: Element): { css: string; ad: boolean } | undefined {
	const tag = tagOf(el);
	const names = [...el.classList].filter((c) => !generic.test(c)).map(stableName).filter((n) => !!n);
	const ads = names.filter((n) => adName(n.text));
	const id = el.id ? stableName(el.id) : undefined;
	if (id && adName(id.text) && !ads.length) return { css: id.whole ? `#${CSS.escape(id.text)}` : `${tag}[id^=${quote(id.text)}]`, ad: true };
	const use = ads.length ? ads.slice(0, 2) : names.slice(0, 3);
	if (use.length) return { css: tag + use.map((n) => (n.whole ? `.${CSS.escape(n.text)}` : `[class*=${quote(n.text)}]`)).join(''), ad: ads.length > 0 };
	const data = [...el.attributes].find((a) => a.name.startsWith('data-') && adName(a.name.slice(5)));
	if (data) return { css: `${tag}[${CSS.escape(data.name)}]`, ad: true };
	if (el.matches(adLink)) return { css: el.matches('[rel~="sponsored"]') ? 'a[rel~="sponsored"]' : 'a[href*="erid="]', ad: true };
	// With its port: this is looked for in the attribute as written.
	const host = foreignUrl(el)?.host;
	if (host) return { css: `${tag}[${el.hasAttribute('src') ? 'src' : el.hasAttribute('data-src') ? 'data-src' : 'href'}*=${quote(`//${host}/`)}]`, ad: el.localName === 'iframe' };
	if (id) return { css: id.whole ? `#${CSS.escape(id.text)}` : `${tag}[id^=${quote(id.text)}]`, ad: false };
	const test = el.getAttribute('data-testid') ?? el.getAttribute('data-test-id');
	if (test && stableName(test)?.whole) return { css: `${tag}[${el.hasAttribute('data-testid') ? 'data-testid' : 'data-test-id'}=${quote(test)}]`, ad: false };
	return undefined;
}

function depthBelow(el: Element, top: Element): number {
	let depth = 0;
	for (let up: Element | null = el; up && up !== top; up = up.parentElement) depth++;
	return depth;
}

/** By an ad's frame or link inside: the wrapper's own names may be made up, what it holds is not. */
function insidePart(el: Element): { css: string; words: string } | undefined {
	const holds = (seed: Element, css: string, words: string) => {
		const depth = depthBelow(seed, el);
		return depth > 0 && depth <= 6 ? { css: `${tagOf(el)}:has(> ${'* > '.repeat(depth - 1)}${css})`, words } : undefined;
	};
	const link = el.querySelector(adLink);
	const byLink = link && holds(link, link.matches('[rel~="sponsored"]') ? 'a[rel~="sponsored"]' : 'a[href*="erid="]', 'a link marked as advertising');
	if (byLink) return byLink;
	const frame = [...el.querySelectorAll('iframe')].find((f) => foreignHost(f));
	const url = frame && foreignUrl(frame);
	return frame && url ? holds(frame, `iframe[${frame.hasAttribute('src') ? 'src' : 'data-src'}*=${quote(`//${url.host}/`)}]`, `a frame from ${url.hostname}`) : undefined;
}

/** The element inside (or itself) whose own text is an advertising label. */
export function labelIn(el: Element): { element: Element; head: string; exact: boolean } | undefined {
	const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	for (let node = walker.nextNode(), seen = 0; node && seen < 400; node = walker.nextNode(), seen++) {
		const parent = node.parentElement;
		if (!parent || /^(script|style|noscript|textarea)$/.test(parent.localName)) continue;
		const label = adLabel(node.nodeValue ?? '');
		if (label) return { element: parent, ...label };
	}
	return undefined;
}

/** The label found anywhere, and the ancestor as far above it as here. */
function labelPart(el: Element): { css: string; words: string } | undefined {
	const label = labelIn(el);
	if (!label || label.head.includes('"')) return undefined;
	const depth = depthBelow(label.element, el);
	if (depth > 12) return undefined;
	const text = label.exact ? `text()[normalize-space()="${label.head}"]` : `text()[starts-with(normalize-space(),"${label.head}")]`;
	const up = depth ? `/ancestor::*[${depth}][self::${el.localName}]` : '';
	if (!/^[a-z][a-z0-9]*$/.test(el.localName)) return undefined;
	return { css: `:xpath(//*[${text}]${up})`, words: label.head.replace(/ ?[.:·•|]$/, '') };
}

/** One element: its id, or the shortest path of children that leads to it alone. */
function exactPath(el: Element): string {
	const only = (css: string): boolean => {
		try {
			const found = document.querySelectorAll(css);
			return found.length === 1 && found[0] === el;
		} catch {
			return false;
		}
	};
	const parts: string[] = [];
	for (let node: Element | null = el; node && node !== document.documentElement; node = node.parentElement) {
		const id = node.id ? stableName(node.id) : undefined;
		if (id?.whole) {
			parts.unshift(`#${CSS.escape(id.text)}`);
			if (only(parts.join(' > '))) break;
			parts.shift();
		}
		const names = [...node.classList].map(stableName).filter((n) => n?.whole).slice(0, 2);
		let part = tagOf(node) + names.map((n) => `.${CSS.escape(n!.text)}`).join('');
		const siblings = node.parentElement ? [...node.parentElement.children] : [];
		if (siblings.filter((s) => s.matches(part)).length > 1) {
			part += `:nth-of-type(${siblings.filter((s) => s.localName === node.localName).indexOf(node) + 1})`;
		}
		parts.unshift(part);
		if (only(parts.join(' > '))) break;
	}
	return parts.join(' > ');
}

const count = (css: string): number => {
	try {
		return document.querySelectorAll(css).length;
	} catch {
		return 0;
	}
};

/** The filters offered for an element, the one to start with first named by `best`. */
export function suggest(el: Element): { list: Suggestion[]; best: Suggestion } {
	const list: Suggestion[] = [];
	// A filter that does not find the very element it was made for is not offered.
	const finds = (part: { css: string } | undefined) => !!part && !!elementsOf(part.css)?.includes(el);
	const part = ownPart(el);
	const own = finds(part) ? part : undefined;
	if (own) list.push({ id: 'similar', label: count(own.css) > 1 ? 'All like this one' : 'This one, by its name', body: own.css });
	const inside = insidePart(el);
	if (inside && finds(inside)) list.push({ id: 'inside', label: `Everything holding ${inside.words}`, body: inside.css });
	const label = labelPart(el);
	if (label && finds(label)) list.push({ id: 'label', label: `Everything labelled “${label.words}”`, body: label.css });
	const exact: Suggestion = { id: 'exact', label: 'Only this one', body: exactPath(el) };
	if (exact.body !== own?.css) list.push(exact);
	const by = (id: Suggestion['id']) => list.find((s) => s.id === id);
	const similar = own ? count(own.css) : 0;
	const best = (own?.ad ? by('similar') : undefined) ?? by('inside') ?? by('label') ?? (similar && similar <= 12 ? by('similar') : undefined) ?? by('exact') ?? list[0]!;
	return { list, best };
}
