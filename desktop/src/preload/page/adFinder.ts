// "Find Ads on This Page": what the filter lists missed, found by what advertising cannot do
// without — the label a law makes the site print, an advertising token in a link (`erid`),
// `rel="sponsored"`, a frame of a standard banner size from another site, a name that says it.
// It only proposes: the picker shows each place with its reason and hides nothing by itself.
import { adLabel, adName, sameSite } from '../../shared/pageFilters';
import { elementsOf } from './ownFilters';
import { foreignHost, suggest } from './selectors';

export interface FoundAd {
	readonly elements: Element[];
	/** Why it is taken for an advertisement. */
	readonly reason: string;
	readonly body: string;
	/** Sure enough to be ticked to begin with. */
	readonly sure: boolean;
}

const bannerSizes = new Set(['300x250', '336x280', '728x90', '970x90', '970x250', '160x600', '120x600', '300x600', '240x400', '300x500', '320x50', '320x100', '468x60', '234x60', '250x250', '200x200', '180x150', '580x400', '930x180', '980x120', '300x1050']);
/** Where a word such as "Advertising" is a link to a price list, or a word names the site's own bar. */
const siteParts = 'nav, footer, [role="navigation"], [role="contentinfo"]';
const ownBars = /cookie|consent|gdpr|header|menu|navbar|login|search/i;

/** Names of a footnote or its mark: an article about advertising is full of them. */
const notes = /^cite|(^|[_-])(cite|fn|note|footnote|reference)[_-]/i;
/** Words a site uses for its own parts as often as for advertising. */
const guesses = /banners?|bnr|promo\w*|teasers?|sponsors?(?!ed)\w*/gi;

const area = (r: DOMRect): number => r.width * r.height;
const media = 'img, picture, video, iframe, svg, canvas, object, embed';

export function shown(el: Element): boolean {
	const r = el.getBoundingClientRect();
	return r.width >= 20 && r.height >= 15 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
}

/** Too much of the page to be one advertisement. */
function tooMuch(el: Element): boolean {
	if (el === document.body || el === document.documentElement || el.matches('main, article, [role="main"]') || el.querySelector('h1, main, [role="main"]')) return true;
	const r = el.getBoundingClientRect();
	return r.height > innerHeight * 1.5 || area(r) > innerWidth * innerHeight * 0.75;
}

const textLength = (el: Element): number => (el.textContent ?? '').replace(/\s+/g, ' ').trim().length;

/** What an element takes up: a link around a picture is a line of text high by its own box. */
function extent(el: Element): number {
	let most = area(el.getBoundingClientRect());
	for (const inner of el.querySelectorAll('img, picture, video, iframe, canvas')) most = Math.max(most, area(inner.getBoundingClientRect()));
	return most;
}

/** Up through wrappers that hold nothing else, so no empty frame is left behind. */
export function widen(el: Element): Element {
	let at = el;
	for (let up = at.parentElement; up && !tooMuch(up); up = up.parentElement) {
		if (textLength(up) - textLength(at) > 40 || up.querySelectorAll(media).length > at.querySelectorAll(media).length + (at.matches(media) ? 1 : 0)) break;
		if ([...up.children].some((child) => child !== at && !child.contains(at) && extent(child) > extent(at) * 0.5)) break;
		at = up;
	}
	return at;
}

/** From a label up to the thing it labels: the nearest ancestor with a picture, a frame or a link out. */
function labelled(el: Element): Element | undefined {
	let at: Element | null = el;
	for (let steps = 0; at && steps < 8 && !tooMuch(at); steps++, at = at.parentElement) {
		if (at.querySelector('img, picture, video, iframe, a[href], canvas') && extent(at) > 4000) return at;
	}
	return undefined;
}

/** A label nobody sees is no label: "Реклама" waiting in a closed menu would name the page's header. */
function labelShown(el: Element): boolean {
	const r = el.getBoundingClientRect();
	return r.width > 1 && r.height > 1 && el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
}

/** "Advertising" as a link within the site leads to its price list, or to an article. */
function siteLink(el: Element): boolean {
	const link = el.closest('a');
	return link instanceof HTMLAnchorElement && textLength(link) <= textLength(el) + 2 && !link.querySelector(media) && (!link.href || sameSite(link.hostname, location.hostname));
}

/** Links into the site and none out of it: the place is named for advertising, and holds the site's own (gazeta.ru's `ad_branding_main` wraps its news line). */
function ownContent(el: Element): boolean {
	const links = [...el.querySelectorAll<HTMLAnchorElement>('a[href]')].filter((a) => /^https?:/.test(a.href));
	return links.length > 0 && !el.querySelector('iframe') && links.every((a) => sameSite(a.hostname, location.hostname));
}

export function findAds(): FoundAd[] {
	const seeds: { element: Element; reason: string; sure: boolean }[] = [];
	const add = (element: Element | undefined, reason: string, sure: boolean) => {
		if (element && !tooMuch(element) && shown(element)) seeds.push({ element: widen(element), reason, sure });
	};
	for (const link of document.querySelectorAll('a[href*="erid="], a[rel~="sponsored"]')) {
		if (!link.closest(siteParts)) add(link, link.matches('[href*="erid="]') ? 'Link with an advertising token (erid)' : 'Link marked as sponsored', true);
	}
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	// An article about advertising says the word everywhere.
	const title = document.title.toLowerCase();
	for (let node = walker.nextNode(), seen = 0; node && seen < 50_000; node = walker.nextNode(), seen++) {
		const text = node.nodeValue ?? '';
		if (text.length > 300 || text.length < 2) continue;
		const label = adLabel(text);
		const parent = node.parentElement;
		const word = label?.head.replace(/ ?[.:·•|]$/, '') ?? '';
		if (!label || !parent || /^(script|style|noscript|textarea|option)$/.test(parent.localName) || parent.closest(siteParts) || !labelShown(parent) || siteLink(parent) || (word.length > 3 && title.includes(word.toLowerCase()))) continue;
		add(labelled(parent), `Labelled “${word}”`, true);
	}
	for (const frame of document.querySelectorAll('iframe')) {
		const r = frame.getBoundingClientRect();
		const size = `${Math.round(r.width)}x${Math.round(r.height)}`;
		const host = foreignHost(frame);
		if (bannerSizes.has(size)) add(frame, `Banner frame ${size.replace('x', ' × ')}${host ? ` from ${host}` : ''}`, true);
		else if (host && adName(host)) add(frame, `Frame from ${host}`, true);
	}
	for (const el of document.querySelectorAll('[id], [class]')) {
		if (el === document.body || el === document.documentElement) continue;
		const names = [el.id, ...el.classList].filter((n) => n && !notes.test(n) && adName(n));
		if (!names.length || names.every((n) => ownBars.test(n)) || el.closest(siteParts) || el.closest('h1, h2, h3, h4, h5, h6')) continue;
		const sure = names.some((n) => adName(n.replace(guesses, ''))) && !ownContent(el);
		const r = el.getBoundingClientRect();
		// A guess about a mark or a line of text is not worth a row.
		if (!sure && (r.width < 100 || r.height < 40)) continue;
		add(el, `Named “${names[0]!.slice(0, 40)}”`, sure);
	}
	// The outermost of what lies within another; a sure reason outranks a guess about the same place.
	const chosen = new Map<Element, { reason: string; sure: boolean }>();
	for (const { element, reason, sure } of seeds) {
		const before = chosen.get(element);
		if (!before || (sure && !before.sure)) chosen.set(element, { reason, sure });
	}
	const places = [...chosen].filter(([el, { sure }]) => ![...chosen].some(([other, o]) => other !== el && other.contains(el) && (o.sure || !sure)));
	// Places one filter finds are one entry.
	const groups = new Map<string, FoundAd & { elements: Element[] }>();
	for (const [element, { reason, sure }] of places.slice(0, 200)) {
		const { best, list } = suggest(element);
		// "All like this one" must not take what was not found here (a video in the same player's frame).
		const exact = list.find((s) => s.id === 'exact');
		const takes = elementsOf(best.body)?.filter(shown);
		const stranger = (el: Element) => ![...chosen.keys()].some((found) => found.contains(el));
		const wrong = !takes || takes.some((el) => tooMuch(el) || (best.id === 'similar' && stranger(el)));
		const body = wrong && exact ? exact.body : best.body;
		// A label or an ad's frame may hold for more than was found: listed, outlined and counted with it.
		const elements = [...new Set([element, ...(body === best.body ? takes ?? [] : [])])];
		const group = groups.get(body);
		if (group) group.elements = [...new Set([...group.elements, ...elements])];
		else groups.set(body, { elements, reason, body, sure });
	}
	return [...groups.values()].sort((a, b) => Number(b.sure) - Number(a.sure) || a.elements[0]!.getBoundingClientRect().top - b.elements[0]!.getBoundingClientRect().top).slice(0, 40);
}
