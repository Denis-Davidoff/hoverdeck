// What the New Tab box (renderer/launcher.ts) suggests for what is typed: open tabs, bookmarks
// and history, ranked, and the address to complete inline, as Chrome's omnibox does. A leaf with
// no imports (`npm test`), so its rules are tested without a window.

export type CandidateKind = 'tab' | 'bookmark' | 'history';

export interface Candidate {
	readonly kind: CandidateKind;
	readonly url: string;
	readonly title: string;
	/** A tab's panel id, to switch to it. */
	readonly id?: string;
	/** A `data:` icon, when known. */
	readonly favicon?: string;
	/** History only: how often and when last visited (ms since the epoch). */
	readonly visits?: number;
	readonly last?: number;
}

/** The address as people type it: no scheme, no `www.`, no trailing slash. */
export function stripUrl(url: string): string {
	return url.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '').replace(/^www\./i, '').replace(/\/$/, '');
}

const kindBoost: Record<CandidateKind, number> = { tab: 15, bookmark: 10, history: 0 };

/** How well a candidate matches `query` (lower case, trimmed); `undefined` when it does not. */
function matchScore(candidate: Candidate, query: string): number | undefined {
	const stripped = stripUrl(candidate.url).toLowerCase();
	const host = stripped.split('/')[0];
	const title = candidate.title.toLowerCase();
	if (host.startsWith(query)) {
		return 100;
	}
	if (stripped.startsWith(query)) {
		return 90;
	}
	if (host.includes('.' + query)) {
		return 70;
	}
	if (title.split(/[\s\-–—:|·/]+/).some((word) => word.startsWith(query))) {
		return 60;
	}
	if (stripped.includes(query)) {
		return 40;
	}
	if (title.includes(query)) {
		return 30;
	}
	const words = query.split(/\s+/).filter(Boolean);
	if (words.length > 1 && words.every((word) => title.includes(word) || stripped.includes(word))) {
		return 20;
	}
	return undefined;
}

function usage(candidate: Candidate, now: number): number {
	const visits = candidate.visits ?? 0;
	const recent = candidate.last !== undefined && now - candidate.last < 24 * 3600_000 ? 5 : 0;
	return Math.min(10, Math.log2(visits + 1) * 3) + recent;
}

/**
 * The candidates to show for `query`, best first, one per address (an open tab wins over the
 * same page in history). With nothing typed: the history visited last.
 */
export function rankSuggestions(query: string, candidates: readonly Candidate[], now: number, limit = 8): Candidate[] {
	const q = query.trim().toLowerCase();
	const best = new Map<string, { candidate: Candidate; score: number }>();
	for (const candidate of candidates) {
		if (!candidate.url || !/^https?:\/\//i.test(candidate.url)) {
			continue;
		}
		let score: number;
		if (q) {
			const match = matchScore(candidate, q);
			if (match === undefined) {
				continue;
			}
			score = match + kindBoost[candidate.kind] + usage(candidate, now);
		} else {
			if (candidate.kind !== 'history') {
				continue;
			}
			score = (candidate.last ?? 0) / 1e12;
		}
		const key = stripUrl(candidate.url).toLowerCase();
		const held = best.get(key);
		if (!held || score > held.score || (score === held.score && kindBoost[candidate.kind] > kindBoost[held.candidate.kind])) {
			best.set(key, { candidate, score });
		}
	}
	return [...best.values()].sort((a, b) => b.score - a.score).slice(0, limit).map((entry) => entry.candidate);
}

/**
 * What to complete `typed` to, inline: the host of the best page whose host starts with what is
 * typed (`git` → `github.com`), or, once a `/` is typed, the best address that starts with it.
 * `text` begins with `typed` exactly as typed; `url` is the address to open.
 */
export function inlineCompletion(typed: string, candidates: readonly Candidate[], now: number): { text: string; url: string } | undefined {
	if (!typed || /\s/.test(typed) || /^[a-z][a-z0-9+.-]*:/i.test(typed)) {
		return undefined;
	}
	const q = typed.toLowerCase().replace(/^www\./, '');
	const lead = typed.slice(0, typed.length - q.length);
	let found: { text: string; url: string; score: number } | undefined;
	for (const candidate of candidates) {
		if (!/^https?:\/\//i.test(candidate.url)) {
			continue;
		}
		const stripped = stripUrl(candidate.url);
		const host = stripped.split('/')[0];
		let text: string | undefined;
		let url: string | undefined;
		if (!q.includes('/') && host.toLowerCase().startsWith(q) && host.length > q.length) {
			text = host;
			try {
				url = new URL(candidate.url).origin + '/';
			} catch {
				continue;
			}
		} else if (q.includes('/') && stripped.toLowerCase().startsWith(q) && stripped.length > q.length) {
			text = stripped;
			url = candidate.url;
		}
		if (text === undefined || url === undefined) {
			continue;
		}
		const score = kindBoost[candidate.kind] + usage(candidate, now);
		if (!found || score > found.score) {
			found = { text: lead + typed.slice(lead.length) + text.slice(q.length), url, score };
		}
	}
	return found ? { text: found.text, url: found.url } : undefined;
}

/** Whether the box's first row should say "open" rather than "search": it looks like an address. */
export function looksLikeAddress(input: string): boolean {
	const value = input.trim();
	if (!value || /\s/.test(value)) {
		return false;
	}
	return /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^localhost(:\d+)?(\/|$)/i.test(value) || /^[\w-]+(\.[\w-]+)+(:\d+)?(\/.*)?$/.test(value) || /^\d{1,3}(\.\d{1,3}){3}(:\d+)?(\/.*)?$/.test(value);
}
