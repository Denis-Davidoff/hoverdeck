// Chrome's match patterns (`<all_urls>`, `*://*.example.com/*`, `https://a.test/path*`), as
// extensions write them for host permissions, content scripts and `documentUrlPatterns`.
// https://developer.chrome.com/docs/extensions/develop/concepts/match-patterns
//
// A leaf: no imports, under `npm test`.

const schemes = new Set(['http', 'https', 'file', 'ftp', 'ws', 'wss', 'urn', 'chrome-extension']);

/** Whether `url` matches `pattern`; a malformed pattern matches nothing. */
export function matchesPattern(pattern: string, url: string): boolean {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return false;
	}
	const scheme = parsed.protocol.slice(0, -1);
	if (pattern === '<all_urls>') {
		return ['http', 'https', 'file', 'ftp', 'ws', 'wss'].includes(scheme);
	}
	const match = /^(\*|[a-z][a-z0-9+.-]*):\/\/([^/]*)(\/.*)$/.exec(pattern);
	if (!match) {
		return false;
	}
	const [, wantScheme, wantHost, wantPath] = match as unknown as [string, string, string, string];
	if (wantScheme === '*') {
		if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') {
			return false;
		}
	} else if (!schemes.has(wantScheme) || wantScheme !== scheme) {
		return false;
	}
	if (scheme !== 'file') {
		const host = parsed.hostname.toLowerCase();
		const want = wantHost.toLowerCase().replace(/:\d+$/, '');
		if (want === '*') {
			// any host
		} else if (want.startsWith('*.')) {
			const base = want.slice(2);
			if (base.includes('*') || (host !== base && !host.endsWith(`.${base}`))) {
				return false;
			}
		} else if (want.includes('*') || host !== want) {
			return false;
		}
	}
	return glob(wantPath, `${parsed.pathname}${parsed.search}`);
}

export function matchesAny(patterns: readonly string[], url: string): boolean {
	return patterns.some((pattern) => matchesPattern(pattern, url));
}

/** `*` matches any run of characters; everything else is literal. Linear, no backtracking blow-up. */
export function glob(pattern: string, text: string): boolean {
	let p = 0;
	let t = 0;
	let star = -1;
	let mark = 0;
	while (t < text.length) {
		if (p < pattern.length && pattern[p] !== '*' && pattern[p] === text[t]) {
			p++;
			t++;
		} else if (p < pattern.length && pattern[p] === '*') {
			star = p++;
			mark = t;
		} else if (star >= 0) {
			p = star + 1;
			t = ++mark;
		} else {
			return false;
		}
	}
	while (pattern[p] === '*') {
		p++;
	}
	return p === pattern.length;
}
