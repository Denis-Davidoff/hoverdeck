// The user's own page filters ("My Filters"): what an element picked on a page becomes. One
// filter is a place it applies (`where`) and what it does there (`body`), both plain text:
//
//   where   *                     every site
//           example.com           a site and its subdomains
//           example.*             a site under any ending
//           example.com/news/*    addresses matching a pattern (`*` is anything)
//           example.com/a/b       that page alone (its query does not count unless `?` is written)
//   body    a cosmetic filter in uBlock Origin's syntax: a CSS selector, `:has-text(…)`,
//           `:upward(…)`, `:xpath(…)`, `:matches-path(…)`, `:matches-attr(…)`,
//           `:min-text-length(…)`
//           ||ads.example^        every request to that host and its subdomains
//           body:style(overflow:auto!important)   the page scrolls again (a wall that locked it)
//
// Leaf module, read by main, the page's preload and the renderer: no imports, under test.

export interface PageFilter {
	readonly id: string;
	readonly where: string;
	readonly body: string;
	readonly enabled: boolean;
	readonly createdAt: number;
	/** What it was made for, in words ("Labelled “Реклама”"). */
	readonly note?: string;
	/** The last time it hid or blocked something (kept to the hour). */
	readonly usedAt?: number;
}

/** A filter as written, before it has an id. */
export interface FilterDraft {
	readonly where: string;
	readonly body: string;
	readonly note?: string;
	readonly enabled?: boolean;
}

export interface Operator {
	type: string;
	arg: string;
}

export type FilterAction = { readonly kind: 'hide'; readonly ops: Operator[] } | { readonly kind: 'block'; readonly host: string } | { readonly kind: 'scroll' };

/** Undoes the scroll lock a wall leaves behind when it is hidden. The one `:style()` there is. */
export const scrollBody = 'body:style(overflow:auto!important)';

export const maxFilters = 5000;
const maxBody = 2000;
const maxWhere = 1000;

// ---- where --------------------------------------------------------------------------------------

/** `*` is any run of characters. Two pointers, never a regular expression: linear on any input. */
export function globMatch(pattern: string, text: string): boolean {
	let p = 0;
	let t = 0;
	let star = -1;
	let mark = 0;
	while (t < text.length) {
		if (pattern[p] === '*') {
			star = p++;
			mark = t;
		} else if (p < pattern.length && pattern[p] === text[t]) {
			p++;
			t++;
		} else if (star >= 0) {
			p = star + 1;
			t = ++mark;
		} else {
			return false;
		}
	}
	while (pattern[p] === '*') p++;
	return p === pattern.length;
}

/** A place as typed or pasted (an address will do), in the one spelling kept; nothing when it is not one. */
export function normalizeWhere(input: string): string | undefined {
	let text = input.trim();
	if (!text || text.length > maxWhere || /\s/.test(text)) return undefined;
	text = text.replace(/^(https?|\*):\/\//i, '').replace(/#.*$/, '');
	if (text === '*' || text === '*/*') return '*';
	const cut = text.search(/[/?]/);
	const hostPart = cut < 0 ? text : text.slice(0, cut);
	const path = cut < 0 ? '' : text[cut] === '?' ? `/${text.slice(cut)}` : text.slice(cut);
	let host = '*';
	if (hostPart !== '*') {
		if (/[@\\%]/.test(hostPart)) return undefined;
		try {
			// Chromium writes a host's `*` as `%2A`, Node leaves it (and `%` as typed was refused above).
			host = new URL(`http://${hostPart}/`).hostname.replace(/%2a/gi, '*').replace(/^(\*\.|www\.)+/, '').replace(/\.$/, '');
		} catch {
			return undefined;
		}
		if (!/^(\[[0-9a-f:.]+\]|[a-z0-9_*-]+(\.[a-z0-9_*-]+)*)$/.test(host) || /^\*+$/.test(host)) return undefined;
	}
	// `example.com/*` is the site, and so is `*` with it.
	if (/^\/\*+$/.test(path) || !path) return host;
	// Spelled as an address spells it (`/новости` is `/%D0%BD…`), which is what it is compared with.
	try {
		const url = new URL(`http://x${path}`);
		return host + url.pathname + url.search;
	} catch {
		return undefined;
	}
}

function splitWhere(where: string): { host: string; path: string } {
	const cut = where.indexOf('/');
	return cut < 0 ? { host: where, path: '' } : { host: where.slice(0, cut), path: where.slice(cut) };
}

/** Whether `where` covers a host, whatever the path. */
export function whereCoversHost(where: string, hostname: string): boolean {
	const { host } = splitWhere(where);
	if (host === '*') return true;
	let name = hostname.toLowerCase().replace(/\.$/, '');
	const glob = host.includes('*');
	for (;;) {
		if (glob ? globMatch(host, name) : host === name) return true;
		const dot = name.indexOf('.');
		if (dot < 0) return false;
		name = name.slice(dot + 1);
	}
}

export function whereMatches(where: string, url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	if (!/^https?:$/.test(parsed.protocol) || !whereCoversHost(where, parsed.hostname)) return false;
	const { path } = splitWhere(where);
	if (!path) return true;
	return globMatch(path, path.includes('?') ? parsed.pathname + parsed.search : parsed.pathname);
}

export interface WhereChoice {
	readonly id: 'page' | 'section' | 'site' | 'all';
	readonly label: string;
	readonly where: string;
}

/** The places offered for a page: itself, its section, its site, every site. */
export function whereChoices(url: string): WhereChoice[] {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return [];
	}
	const site = normalizeWhere(parsed.hostname);
	if (!site) return [];
	const out: WhereChoice[] = [{ id: 'page', label: 'This page', where: site + parsed.pathname }];
	const parent = parsed.pathname.slice(0, parsed.pathname.lastIndexOf('/'));
	if (parent) out.push({ id: 'section', label: 'This section', where: `${site}${parent}/*` });
	out.push({ id: 'site', label: 'Whole site', where: site }, { id: 'all', label: 'Every site', where: '*' });
	return out;
}

// ---- body ---------------------------------------------------------------------------------------

const procedural = /^:(has-text|upward|xpath|matches-path|matches-attr|min-text-length)\(/;
/** uBlock Origin's own operators and actions this does not apply: a filter with one is refused, not half applied. */
const unsupported = /:(-abp-[a-z-]+|contains|matches-css(-before|-after)?|matches-media|matches-prop|nth-ancestor|others|remove|remove-attr|remove-class|shadow|style|watch-attr)\(/;

/** The index just past the parenthesis closing the one before `from`; -1 when it never closes. */
function closing(text: string, from: number, quotes: boolean): number {
	let depth = 1;
	let quote = '';
	for (let k = from; k < text.length; k++) {
		const c = text[k]!;
		if (quote) {
			if (c === quote) quote = '';
		} else if (c === '\\' && !quotes) k++;
		else if (quotes && (c === '"' || c === '\'')) quote = c;
		else if (c === '(') depth++;
		else if (c === ')' && --depth === 0) return k + 1;
	}
	return -1;
}

/** Where the CSS part starting at `from` ends: the next procedural operator, or the end. -1 for one nested in another selector. */
function cssEnd(text: string, from: number): number {
	let depth = 0;
	let quote = '';
	for (let k = from; k < text.length; k++) {
		const c = text[k]!;
		if (c === '\\') {
			k++;
			continue;
		}
		if (quote) {
			if (c === quote) quote = '';
			continue;
		}
		if (c === '"' || c === '\'') quote = c;
		else if (c === '(' || c === '[') depth++;
		else if (c === ')' || c === ']') depth--;
		else if (c === ':' && procedural.test(text.slice(k, k + 20))) return depth ? -1 : k;
		if (depth < 0) return -1;
	}
	return depth || quote ? -1 : text.length;
}

/** What a body does; nothing when it is not a filter this applies. */
export function parseBody(body: string): FilterAction | undefined {
	const text = body.trim();
	if (!text || text.length > maxBody || /[\r\n]/.test(text)) return undefined;
	const net = /^\|\|(localhost|[a-z0-9_-]+(?:\.[a-z0-9_-]+)+)\^?$/i.exec(text);
	if (net) return { kind: 'block', host: net[1]!.toLowerCase() };
	if (text.replace(/\s/g, '') === scrollBody) return { kind: 'scroll' };
	const ops: Operator[] = [];
	for (let at = 0; at < text.length; ) {
		const op = procedural.exec(text.slice(at, at + 20));
		if (op) {
			const start = at + op[0].length;
			// Quotes are syntax in an XPath and ordinary characters in a text.
			const end = closing(text, start, op[1] === 'xpath');
			if (end < 0) return undefined;
			const arg = text.slice(start, end - 1);
			if (!arg.trim() || (!ops.length && op[1] !== 'xpath')) return undefined;
			ops.push({ type: op[1]!, arg });
			at = end;
			continue;
		}
		const end = cssEnd(text, at);
		if (end < 0) return undefined;
		const css = text.slice(at, end);
		// It goes into a stylesheet: nothing that could end the rule or open a comment.
		if (/[{}]|\/\*/.test(css) || unsupported.test(css)) return undefined;
		// `##+js(…)` is a scriptlet, and `||…` that is no host is not a selector either.
		if (!ops.length && /^\s*[+>~|]/.test(css)) return undefined;
		// After an operator only a combinator reads one way.
		if (ops.length && !/^\s*[ >+~]/.test(css)) return undefined;
		ops.push({ type: 'css-selector', arg: ops.length ? css : css.trim() });
		at = end;
	}
	return { kind: 'hide', ops };
}

/** The selector alone, when the filter is one: it goes into the page's stylesheet whole. */
export function plainSelector(action: FilterAction): string | undefined {
	return action.kind === 'hide' && action.ops.length === 1 && action.ops[0]!.type === 'css-selector' ? action.ops[0]!.arg : undefined;
}

/** A draft checked and in its one spelling; nothing when either half cannot be read. */
export function normalizeDraft(draft: FilterDraft): FilterDraft | undefined {
	const body = draft.body.trim();
	const action = parseBody(body);
	let where = normalizeWhere(draft.where);
	if (!action || !where) return undefined;
	// Requests are judged by site: which page of it asked is not always known.
	if (action.kind === 'block') where = splitWhere(where).host;
	// A bare tag everywhere, or the page itself, would empty whole sites.
	const css = plainSelector(action);
	if (css && /^(\*|html|body|:root|main)$/i.test(css)) return undefined;
	const written = action.kind === 'block' ? `||${action.host}^` : action.kind === 'scroll' ? scrollBody : body;
	const note = draft.note?.replace(/\s+/g, ' ').trim().slice(0, 120);
	return { where, body: written, enabled: draft.enabled !== false, ...(note ? { note } : {}) };
}

export const filterKey = (filter: { where: string; body: string }): string => `${filter.where}##${filter.body}`;

// ---- the list as text -------------------------------------------------------------------------------

const offMark = '!off ';

/** One filter a line. Uses our own `where` before `##`, so a pattern survives the round trip. */
export function filterLine(filter: FilterDraft): string {
	const line = filter.body.startsWith('||')
		? filter.where === '*' ? filter.body : `${filter.body}$domain=${filter.where}`
		: `${filter.where === '*' ? '' : filter.where}##${filter.body}`;
	return filter.enabled === false ? offMark + line : line;
}

/** The same filter for uBlock Origin, AdGuard or Brave, which put a path into the body. */
export function ublockLine(filter: FilterDraft): string {
	const { host, path } = splitWhere(filter.where);
	if (filter.body.startsWith('||') || !path) return filterLine({ ...filter, enabled: true });
	const pattern = path.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('.*');
	return `${host === '*' ? '' : host}##${filter.body}:matches-path(/^${pattern}${path.includes('?') || path.endsWith('*') ? '' : '(\\?|$)'}/)`;
}

export interface ParsedFilters {
	readonly filters: FilterDraft[];
	/** Lines that are not filters this applies, with their numbers from 1. */
	readonly refused: { readonly line: number; readonly text: string }[];
}

/** Filters as text: ours, or a uBlock Origin list ("My filters" pasted from it). */
export function parseFilterText(text: string): ParsedFilters {
	const filters: FilterDraft[] = [];
	const refused: { line: number; text: string }[] = [];
	const seen = new Set<string>();
	text.split(/\r?\n/).forEach((raw, index) => {
		let line = raw.trim();
		const enabled = !line.startsWith(offMark);
		if (!enabled) line = line.slice(offMark.length).trim();
		// A list's header, `[Adblock Plus 2.0]`; `[::1]/##[data-ad]` has the same ends and is a filter.
		if (!line || line.startsWith('!') || /^\[[^#]*\]$/.test(line) || /^#( |$)/.test(line)) return;
		let places: string[] = [];
		let body = '';
		const net = /^(\|\|[^$/^]+\^?)(?:\$(.*))?$/.exec(line);
		const cut = /#\??#/.exec(line);
		if (net) {
			body = net[1]!;
			places = ['*'];
			for (const option of (net[2] ?? '').split(',').filter(Boolean)) {
				if (option.startsWith('domain=')) places = option.slice(7).split('|');
				else if (!/^(third-party|3p|important|all)$/.test(option)) places = [];
			}
		} else if (cut) {
			const before = line.slice(0, cut.index);
			body = line.slice(cut.index + cut[0].length);
			// A path may hold a comma, so a place with one stands alone.
			places = !before ? ['*'] : before.includes('/') ? [before] : before.split(',');
		}
		const drafts = places.map((where) => (where.startsWith('~') ? undefined : normalizeDraft({ where, body, enabled })));
		if (!drafts.length || drafts.some((d) => !d) || filters.length + drafts.length > maxFilters) {
			refused.push({ line: index + 1, text: line.slice(0, 200) });
			return;
		}
		for (const draft of drafts as FilterDraft[]) {
			if (!seen.has(filterKey(draft))) {
				seen.add(filterKey(draft));
				filters.push(draft);
			}
		}
	});
	return { filters, refused };
}

/** Whether two hosts belong to one site, near enough to tell an ad server from the page's own. */
export function sameSite(a: string, b: string): boolean {
	const base = (host: string): string => {
		const parts = host.toLowerCase().split('.');
		// `example.co.uk`, `example.com.br`: three labels, where the last two are a registry.
		const take = parts.length > 2 && parts.at(-1)!.length === 2 && /^(co|com|org|net|gov|edu|ac|or|ne)$/.test(parts.at(-2)!) ? 3 : 2;
		return parts.slice(-take).join('.');
	};
	return /^[\d.]+$/.test(a) || /^[\d.]+$/.test(b) ? a === b : base(a) === base(b);
}

// ---- names on a page -------------------------------------------------------------------------------

/** A piece of a name a build tool made up (`x1Y2z`, `bdVaJa`, `482913`), which the next release changes. */
export function looksHashed(part: string): boolean {
	if (part.length < 4) return false;
	if (/^\d+$/.test(part)) return true;
	if (/^[a-z]*\d+x\d+$/i.test(part)) return false;
	if (/\d/.test(part)) return !/^[a-z]+\d{1,3}$/i.test(part) || !/[aeiouy]/i.test(part);
	if (part.length >= 5 && /^[a-z]+$/i.test(part) && !/[aeiouy]/i.test(part)) return true;
	// Capitals that do not begin words: `bdVaJa`, not `adBlockTop`.
	const words = part.split(/(?=[A-Z])/);
	return words.length > 2 && !/^[A-Z]+$/.test(part) && words.filter((w) => w.length < 3).length > words.length / 2;
}

const passing = /^(active|hover(ed)?|focus(ed)?|open(ed)?|close(d)?|show(n)?|visible|hidden|hide|loaded|loading|lazy(load(ed)?)?|selected|current|first|last|odd|even|in-?view(port)?|is-.*|has-.*|js-.*|ng-.*|animate.*|fade.*|sticky|stuck|fixed)$/i;

/** A class or id that will still be there tomorrow, whole; or the part of it that will, with a mark. */
export function stableName(name: string): { readonly text: string; readonly whole: boolean } | undefined {
	if (name.length < 3 || name.length > 80 || passing.test(name) || /[^\w-]/.test(name.replace(/[\u0080-\uffff]/g, ''))) return undefined;
	const pieces = name.split(/(?<=[_-])(?=[^_-])/);
	const bad = pieces.findIndex((piece) => looksHashed(piece.replace(/[_-]+$/, '')));
	if (bad < 0) return { text: name, whole: true };
	const stem = pieces.slice(0, bad).join('');
	// `css-`, `sc-`, `jsx-` begin every class of a page built with those tools.
	return stem.replace(/[_-]/g, '').length >= 4 || (stem.length > 2 && adName(stem)) ? { text: stem, whole: false } : undefined;
}

const adWords = /^(ad|ads|adv|advs|advert|adverts|adverti[sz]\w*|adbox|adblock|adslot|adunit|adfox|adriver|adsense|adsbygoogle|adwrap(per)?|adcontainer|admixer|banner|banners|bnr|dfp|gpt|promo|promoted|sponsor|sponsors|sponsored|reklama|reklam|werbung|anzeige|publicite|publicidad|taboola|outbrain|mgid|teaser|teasers|rtb|yaads|criteo|marketgid)$/i;

/**
 * A name that says it is advertising: `top-ad`, `AdSlot`, `yandex_rtb_1`; not `header`, `shadow`,
 * `upload`. Two letters turn up by chance in a generated name (`mwAdQ` on every Wikipedia page,
 * `…VX7AdZo1`, a UUID's `43ad`), so those are left out before the words are read.
 */
export function adName(name: string): boolean {
	const readable = name.replace(/[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/gi, ' ').replace(/\d+x\d+/gi, ' ');
	return readable.split(/[^\p{L}\d]+/u).some((chunk) => {
		const stem = chunk.replace(/\d+$/, '');
		if (adWords.test(stem)) return true;
		if (looksHashed(chunk)) return false;
		const words = stem.replace(/([a-z])([A-Z])/g, '$1-$2').split(/[^\p{L}]+/u).filter(Boolean);
		return words.some((word) => adWords.test(word) && (word.length > 3 || words.every((w) => w.length > 2 || /[aeiouy]/i.test(w))));
	});
}

const labels = [
	'реклама', 'на правах рекламы', 'рекламный материал', 'рекламное объявление', 'спонсорский материал', 'спонсорский контент', 'спонсорский пост', 'партнёрский материал', 'партнерский материал', 'партнёрский проект', 'партнерский проект',
	'advertisement', 'advertising', 'advertorial', 'ad', 'ads', 'sponsored', 'sponsored post', 'sponsored content', 'promoted', 'promoted post', 'paid post', 'paid content', 'paid promotion', 'paid partnership',
	'anzeige', 'werbung', 'gesponsert', 'publicité', 'sponsorisé', 'contenu sponsorisé', 'publicidad', 'anuncio', 'patrocinado', 'contenido patrocinado', 'publicidade', 'pubblicità', 'annuncio', 'sponsorizzato', 'contenuto sponsorizzato',
	'reklama', 'sponsorowane', 'materiał sponsorowany', 'artykuł sponsorowany', 'advertentie', 'gesponsord', 'annons', 'annonse', 'mainos', 'reklam', 'реклама 18+', '広告', '광고', '广告', '廣告',
];

/**
 * The words that say "this is an advertisement", as an element's own text carries them: the label
 * alone, or the label with a separator and more ("Реклама. ООО «Ромашка», erid: …"). `head` is what
 * a filter should look for; `exact`, whether that is the whole text.
 */
export function adLabel(text: string): { readonly head: string; readonly exact: boolean } | undefined {
	const t = text.replace(/\s+/g, ' ').trim();
	if (!t || t.length > 300) return undefined;
	const lower = t.toLowerCase();
	for (const label of labels) {
		if (lower === label) return { head: t, exact: true };
		if (label.length > 3 && lower.startsWith(label) && /^ ?[.:·•|]/.test(lower.slice(label.length))) {
			return { head: t.slice(0, label.length + (lower[label.length] === ' ' ? 2 : 1)), exact: false };
		}
	}
	return undefined;
}
