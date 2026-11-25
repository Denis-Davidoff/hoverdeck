// What a browser tab may open, and what typed address bar input means. Main decides this,
// never the renderer: the renderer only forwards what was typed.
import { localHosts, normalizeAddress } from '../../../src/core/webUrl';

export const blankPage = 'about:blank';
const maxInput = 8192;

/** Only these leave the address bar or a page's navigation as a page load. */
export function isOpenable(url: string): boolean {
	if (url === blankPage) {
		return true;
	}
	try {
		const { protocol } = new URL(url);
		return protocol === 'http:' || protocol === 'https:';
	} catch {
		return false;
	}
}

/** Never handed to another application, whatever a page asks. */
const neverExternal = new Set([
	'http:', 'https:', 'about:', 'blob:', 'data:', 'file:', 'filesystem:', 'javascript:', 'vbscript:', 'view-source:',
	'chrome:', 'chrome-extension:', 'chrome-untrusted:', 'devtools:', 'ws:', 'wss:', 'ftp:', 'hoverdeck:',
]);

/**
 * A link for another application (`mailto:`, `slack:`, `zoommtg:`): offered to the user,
 * who decides whether it opens. `file:` and script schemes are never offered.
 */
export function isExternal(url: string): boolean {
	try {
		const { protocol } = new URL(url);
		return /^[a-z][a-z0-9+.-]*:$/.test(protocol) && !neverExternal.has(protocol);
	} catch {
		return false;
	}
}

/** Where a page may take its own tab: the web, its own `blob:` documents, a blank page. */
export function isPageNavigable(url: string): boolean {
	return isOpenable(url) || url.startsWith('blob:');
}

export function searchUrl(query: string): string {
	return `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

/**
 * A single word with no dot, port or path is a search, as in every browser address bar:
 * `normalizeAddress('hello')` answers `https://hello`, right for a programmatic caller and
 * wrong for someone typing.
 */
function looksLikeSearch(input: string): boolean {
	if (/\s/.test(input)) {
		return true;
	}
	if (/[.:/]/.test(input)) {
		return false;
	}
	return !localHosts.has(input.toLowerCase());
}

export type Resolved = { readonly url: string } | { readonly error: string };

export function resolveInput(raw: string): Resolved {
	const input = raw.trim();
	if (!input) {
		return { url: blankPage };
	}
	if (input.length > maxInput) {
		return { error: 'That address is too long.' };
	}
	if (looksLikeSearch(input)) {
		return { url: searchUrl(input) };
	}
	const url = normalizeAddress(input);
	if (url === undefined) {
		return { url: searchUrl(input) };
	}
	if (!isOpenable(url)) {
		return { error: 'Only http and https addresses open in a browser tab.' };
	}
	return { url };
}
