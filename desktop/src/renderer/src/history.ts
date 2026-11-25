// The pages visited, for the New Tab box's suggestions (launcher.ts): kept in this profile's
// `localStorage` (`hoverdeck.history`), the newest 1000 addresses, http and https only. A visit is
// counted when a tab arrives at an address it was not on; the title follows the page.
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
	return load().map((e) => ({ kind: 'history', url: e.url, title: e.title, visits: e.visits, last: e.last }));
}

export function clearHistory(): void {
	entries = [];
	clearTimeout(saveTimer);
	localStorage.removeItem(key);
}
