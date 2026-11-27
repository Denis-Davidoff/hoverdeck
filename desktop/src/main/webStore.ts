// What the Chrome Web Store speaks, as far as installing and updating needs: which page names
// which extension, and the update service's answer (the "gupdate" XML Chrome itself reads).
//
//   GET https://clients2.google.com/service/update2/crx
//       ?prodversion=<Chromium version>&acceptformat=crx3&x=id%3D<id>%26v%3D<version>%26uc
//   → <gupdate><app appid="…" status="ok"><updatecheck codebase="https://…crx"
//        version="8.0.0" hash_sha256="…" size="670658" status="ok"/></app></gupdate>
//
// Measured 2026-11-26. `status` is `noupdate` when `v` is already the latest, and the app's
// status is `error-unknownApplication` for an id the store does not have.
//
// A leaf: no imports, under `npm test`.

export const updateService = 'https://clients2.google.com/service/update2/crx';

/** The extension a store page is about, or `undefined`. */
export function webStoreId(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	if (parsed.protocol !== 'https:') {
		return undefined;
	}
	const parts = parsed.pathname.split('/').filter(Boolean);
	let rest: string[];
	if (parsed.hostname === 'chromewebstore.google.com' && parts[0] === 'detail') {
		rest = parts.slice(1);
	} else if (parsed.hostname === 'chrome.google.com' && parts[0] === 'webstore' && parts[1] === 'detail') {
		rest = parts.slice(2);
	} else {
		return undefined;
	}
	const id = rest.find((part) => /^[a-p]{32}$/.test(part));
	return id;
}

/** An id typed or pasted: the id itself, or any store page naming one. */
export function idFromInput(input: string): string | undefined {
	const text = input.trim();
	if (/^[a-p]{32}$/.test(text)) {
		return text;
	}
	return webStoreId(text) ?? webStoreId(`https://${text.replace(/^\/+/, '')}`);
}

export function updateCheckUrl(id: string, version: string, chromeVersion: string): string {
	const x = `id=${id}&v=${version}&uc`;
	const query = new URLSearchParams({ prodversion: chromeVersion, acceptformat: 'crx3', x });
	return `${updateService}?${query.toString()}`;
}

export type UpdateAnswer =
	| { readonly kind: 'update'; readonly version: string; readonly url: string; readonly sha256?: string; readonly size?: number }
	| { readonly kind: 'current' }
	| { readonly kind: 'unknown' }
	| { readonly kind: 'error'; readonly status: string };

/** Reads the gupdate answer for `id`. */
export function readUpdateAnswer(xml: string, id: string): UpdateAnswer {
	const app = new RegExp(`<app\\b([^>]*\\bappid="${id}"[^>]*)>([\\s\\S]*?)</app>`).exec(xml);
	if (!app) {
		return { kind: 'error', status: 'no answer for this extension' };
	}
	const appStatus = attribute(app[1]!, 'status');
	if (appStatus === 'error-unknownApplication') {
		return { kind: 'unknown' };
	}
	const check = /<updatecheck\b([^>]*)\/?>/.exec(app[2]!);
	if (!check) {
		return { kind: 'error', status: appStatus ?? 'no update check' };
	}
	const status = attribute(check[1]!, 'status');
	if (status === 'noupdate') {
		return { kind: 'current' };
	}
	if (status !== 'ok') {
		return { kind: 'error', status: status ?? 'unknown' };
	}
	const version = attribute(check[1]!, 'version');
	const url = attribute(check[1]!, 'codebase');
	if (!version || !url || !isVersion(version) || !isStoreDownload(url)) {
		return { kind: 'error', status: 'malformed answer' };
	}
	const sha256 = attribute(check[1]!, 'hash_sha256');
	const size = Number(attribute(check[1]!, 'size'));
	return {
		kind: 'update',
		version,
		url,
		sha256: sha256 && /^[0-9a-f]{64}$/.test(sha256) ? sha256 : undefined,
		size: Number.isSafeInteger(size) && size > 0 ? size : undefined,
	};
}

function attribute(attributes: string, name: string): string | undefined {
	const match = new RegExp(`\\b${name}="([^"]*)"`).exec(attributes);
	return match ? match[1]!.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : undefined;
}

/** An extension version: one to four dot-separated integers (Chrome's rule). */
export function isVersion(value: string): boolean {
	return /^\d{1,9}(?:\.\d{1,9}){0,3}$/.test(value);
}

/** Field by field as numbers; a missing field is 0. */
export function compareVersions(a: string, b: string): number {
	const x = a.split('.').map(Number);
	const y = b.split('.').map(Number);
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d !== 0) {
			return d < 0 ? -1 : 1;
		}
	}
	return 0;
}

/** Only Google's own hosts are fetched from, over https. */
export function isStoreDownload(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'https:' && (parsed.hostname === 'clients2.googleusercontent.com' || parsed.hostname === 'clients2.google.com' || parsed.hostname.endsWith('.gvt1.com'));
	} catch {
		return false;
	}
}
