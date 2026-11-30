// The pages visited, for the New Tab box's suggestions (launcher.ts): kept in this profile's
// `localStorage` (`hoverdeck.history`), the newest 1000 addresses, http and https only. A visit is
// counted when a tab arrives at an address it was not on; the title follows the page.
//
// Each site's icon is kept beside it (`hoverdeck.favicons`), by origin, so a suggestion of a page
// no tab shows any more still has its icon: the newest 200 sites, each drawn again at 32 px as a
// PNG (a site's own icon can be a 256 KB ICO; this keeps the whole store under a megabyte).
import type { Candidate } from '../../shared/launcherSuggest';

interface Entry {
	url: string;
	title: string;
	visits: number;
	last: number;
}

const key = 'hoverdeck.history';
const max = 1000;
let entries: Entry[] | undefined;
let saveTimer = 0;

function load(): Entry[] {
	if (entries) {
		return entries;
	}
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(key) ?? '[]');
		entries = Array.isArray(parsed)
			? parsed.filter((e): e is Entry => !!e && typeof e.url === 'string' && /^https?:\/\//i.test(e.url) && typeof e.title === 'string' && typeof e.visits === 'number' && typeof e.last === 'number').slice(0, max)
			: [];
	} catch {
		entries = [];
	}
	return entries;
}

function save(): void {
	clearTimeout(saveTimer);
	saveTimer = window.setTimeout(() => {
		try {
			localStorage.setItem(key, JSON.stringify(load()));
		} catch {
			// Storage full: the history is a convenience, not data.
		}
	}, 500);
}

/** A tab now shows `url`: a new visit when `visit`, else only its title is kept up to date. */
export function recordPage(url: string, title: string, visit: boolean): void {
	if (!/^https?:\/\//i.test(url) || url.length > 4096) {
		return;
	}
	const list = load();
	const index = list.findIndex((e) => e.url === url);
	const entry = index >= 0 ? list.splice(index, 1)[0] : { url, title: '', visits: 0, last: 0 };
	if (title) {
		entry.title = title.slice(0, 300);
	}
	if (visit || index < 0) {
		entry.visits += 1;
		entry.last = Date.now();
	}
	list.unshift(entry);
	list.length = Math.min(list.length, max);
	save();
}

export function historyCandidates(): Candidate[] {
	return load().map((e) => {
		const favicon = faviconFor(e.url);
		return { kind: 'history', url: e.url, title: e.title, visits: e.visits, last: e.last, ...(favicon ? { favicon } : {}) };
	});
}

export function clearHistory(): void {
	entries = [];
	clearTimeout(saveTimer);
	localStorage.removeItem(key);
	// The sites' icons say which sites were visited too.
	icons = new Map();
	drawnFrom.clear();
	clearTimeout(iconTimer);
	localStorage.removeItem(iconKey);
}

const iconKey = 'hoverdeck.favicons';
const maxIcons = 200;
const iconSize = 32;
let icons: Map<string, string> | undefined;
/** The icon each origin was last drawn from, so the same one is not drawn again. */
const drawnFrom = new Map<string, string>();
let iconTimer = 0;

function originOf(url: string): string | undefined {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.origin : undefined;
	} catch {
		return undefined;
	}
}

function loadIcons(): Map<string, string> {
	if (icons) {
		return icons;
	}
	icons = new Map();
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(iconKey) ?? '[]');
		if (Array.isArray(parsed)) {
			for (const pair of parsed.slice(0, maxIcons)) {
				if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string' && pair[1].startsWith('data:image/png;base64,') && pair[1].length < 64 * 1024) {
					icons.set(pair[0], pair[1]);
				}
			}
		}
	} catch {
		// A store that does not read: the icons come back as pages are visited.
	}
	return icons;
}

/** The icon kept for the site of `url`, if any. */
export function faviconFor(url: string): string | undefined {
	const origin = originOf(url);
	return origin ? loadIcons().get(origin) : undefined;
}

/** A page of `url` shows `favicon` (a data URL from main): kept, small, for its site. */
export function recordFavicon(url: string, favicon: string): void {
	const origin = originOf(url);
	if (!origin || !favicon.startsWith('data:image/') || drawnFrom.get(origin) === favicon) {
		return;
	}
	drawnFrom.set(origin, favicon);
	const image = new Image();
	image.decoding = 'async';
	image.onload = () => {
		const canvas = document.createElement('canvas');
		canvas.width = iconSize;
		canvas.height = iconSize;
		const context = canvas.getContext('2d');
		if (!context || !image.naturalWidth) {
			return;
		}
		context.imageSmoothingQuality = 'high';
		context.drawImage(image, 0, 0, iconSize, iconSize);
		const small = canvas.toDataURL('image/png');
		const store = loadIcons();
		store.delete(origin);
		const fresh = new Map([[origin, small], ...store]);
		icons = new Map([...fresh].slice(0, maxIcons));
		clearTimeout(iconTimer);
		iconTimer = window.setTimeout(() => {
			try {
				localStorage.setItem(iconKey, JSON.stringify([...loadIcons()]));
			} catch {
				// Storage full: icons are a convenience.
			}
		}, 1000);
	};
	image.src = favicon;
}
