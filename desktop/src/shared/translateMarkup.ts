// A sentence of a page as Google Translate takes it, and its answer put back into the page's own
// text nodes. A leaf with no imports: the page's script (preload/page/translator.ts) and the
// tests read it.
//
// A sentence with a link or a bold word in it is several text nodes. Translated one by one they
// come back as fragments with the wrong cases and order, so the whole run goes as one string with
// each node marked `<a i=N>…</a>` — the marks Google's own page translator uses — and the answer
// is dealt back by mark.

/** One text node of a run. */
export interface Part {
	readonly text: string;
	/** Inside a link or a button: its words must stay in it. */
	readonly link?: boolean;
	/** Sent for the sentence's sake and never written: code, a name marked `translate="no"`. */
	readonly fixed?: boolean;
}

const escapeText = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const named: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'', nbsp: '\u00a0' };

export function decodeEntities(text: string): string {
	return text.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z]{2,6}));/g, (whole, decimal?: string, hex?: string, name?: string) => {
		if (name) {
			return named[name.toLowerCase()] ?? whole;
		}
		const code = decimal ? parseInt(decimal, 10) : parseInt(hex ?? '', 16);
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

/** The run as the service takes it. `lines`: the page keeps its line breaks (`white-space: pre`). */
export function runMarkup(parts: readonly Part[], lines = false): string {
	const text = (part: Part): string => escapeText(lines ? part.text : part.text.replace(/\s+/g, ' '));
	const body = parts.length === 1 && !parts[0].fixed
		? text(parts[0]).trim()
		: parts.map((part, i) => `<a i=${i}${part.fixed ? ' class="notranslate"' : ''}>${text(part)}</a>`).join('');
	return lines ? `<pre>${body}</pre>` : body;
}

interface Chunk {
	readonly at: number;
	text: string;
}

/** The answer as pieces in reading order, each with the part it is marked for; text outside every mark joins a neighbour. */
function chunksOf(answer: string, parts: readonly Part[]): Chunk[] {
	const chunks: Chunk[] = [];
	let open: number | undefined;
	let loose = '';
	for (const [token, close, attributes] of answer.matchAll(/<(\/?)a\b([^<>]*)>|<[^<>]*>|[^<]+|</g)) {
		if (attributes !== undefined) {
			const mark = /\bi\s*=\s*["']?(\d{1,4})/.exec(attributes);
			open = close || !mark || Number(mark[1]) >= parts.length ? undefined : Number(mark[1]);
			continue;
		}
		if (token.startsWith('<') && token.length > 1) {
			continue;
		}
		const text = decodeEntities(token);
		const last = chunks.at(-1);
		if (open === undefined) {
			// A fixed part is never written, so what follows it belongs to the next piece.
			if (last && !parts[last.at].fixed) {
				last.text += text;
			} else {
				loose += text;
			}
		} else if (last && last.at === open) {
			last.text += loose + text;
			loose = '';
		} else if (parts[open].fixed) {
			if (loose.trim()) {
				const before = chunks.findLast((chunk) => !parts[chunk.at].fixed);
				if (before) {
					before.text += loose;
					loose = '';
				}
			}
			chunks.push({ at: open, text });
		} else {
			chunks.push({ at: open, text: loose + text });
			loose = '';
		}
	}
	if (loose.trim()) {
		const before = chunks.findLast((chunk) => !parts[chunk.at].fixed);
		if (before) {
			before.text += loose;
		}
	}
	return chunks;
}

/** The heaviest set of pieces already in the page's order: the ones that keep their own node. */
function inOrder(chunks: readonly Chunk[], parts: readonly Part[]): Set<number> {
	const weight = (chunk: Chunk): number => (parts[chunk.at].link || parts[chunk.at].fixed ? 10_000 : 0) + chunk.text.trim().length + 1;
	const best: { sum: number; from: number }[] = [];
	let end = -1;
	for (const [k, chunk] of chunks.entries()) {
		let sum = weight(chunk);
		let from = -1;
		for (let j = 0; j < k; j++) {
			if (chunks[j].at < chunk.at && best[j].sum + weight(chunk) > sum) {
				sum = best[j].sum + weight(chunk);
				from = j;
			}
		}
		best.push({ sum, from });
		if (end < 0 || sum > best[end].sum) {
			end = k;
		}
	}
	const kept = new Set<number>();
	for (let k = end; k >= 0; k = best[k].from) {
		kept.add(k);
	}
	return kept;
}

/** A run this long is prose rather than a line of an interface. */
const prose = 200;

/** One space between two nodes, on the side the page had it, and never at a link's own edge (it would be underlined). */
function spaces(dealt: string[], parts: readonly Part[]): void {
	const filled = parts.map((_part, at) => at).filter((at) => parts[at].fixed || dealt[at]);
	for (let k = 1; k < filled.length; k++) {
		const [a, b] = [filled[k - 1], filled[k]];
		const between = /\s*$/.exec(parts[a].fixed ? '' : dealt[a])![0] + /^\s*/.exec(parts[b].fixed ? '' : dealt[b])![0];
		if (!between || between.includes('\n') || (parts[a].fixed && parts[b].fixed) || [a, b].some((at) => !parts[at].fixed && !dealt[at].trim())) {
			continue;
		}
		const toB = !parts[b].fixed && (!!parts[a].fixed || (!!parts[a].link !== !!parts[b].link ? !!parts[a].link : /^\s/.test(parts[b].text)));
		if (!parts[a].fixed) {
			dealt[a] = dealt[a].trimEnd() + (toB ? '' : between[0]);
		}
		if (!parts[b].fixed) {
			dealt[b] = (toB ? between[0] : '') + dealt[b].trimStart();
		}
	}
}

/**
 * The answer dealt out to the parts: the new text of each, `undefined` for one to leave as it is.
 * Nothing when the answer cannot be used (empty, or its marks are gone).
 *
 * The nodes cannot be moved (React holds on to them), and languages order words differently. So
 * the pieces that kept the page's order go to their own nodes and a piece that moved is read on
 * from the piece before it: the sentence reads as translated, links holding their own words.
 *
 * Two links that changed places cannot both be had. In a short run (a line of an interface: "Sign
 * in or create an account") each piece goes to its own node whatever the order, so every link is
 * there and says what it does. In prose that scrambles a long sentence (seen on the German
 * Wikipedia), so there the sentence wins: the link that moved is read as plain words.
 */
export function dealAnswer(answer: string, parts: readonly Part[]): (string | undefined)[] | undefined {
	// The run's own outer whitespace is the page's, whatever the answer has there.
	const outer = (at: number, text: string): string => {
		let result = text;
		if (at === 0) {
			result = /^\s*/.exec(parts[0].text)![0] + result.trimStart();
		}
		if (at === parts.length - 1) {
			result = result.trimEnd() + /\s*$/.exec(parts[at].text)![0];
		}
		return result;
	};
	if (parts.length === 1) {
		const text = decodeEntities(answer.replace(/<[^<>]*>/g, ''));
		return text.trim() ? [outer(0, text)] : undefined;
	}
	const chunks = chunksOf(answer, parts);
	if (!chunks.some((chunk) => !parts[chunk.at].fixed && chunk.text.trim())) {
		return undefined;
	}
	// The service puts a space between any two marks, "link</a> <a i=2>.": taken back where the
	// page had none.
	for (let k = 1; k < chunks.length; k++) {
		const before = chunks[k - 1];
		const after = chunks[k];
		if (/^\s+[.,;:!?)\]…]/.test(parts[after.at].text) || /[(\[«“]\s+$/.test(parts[before.at].text)) {
			continue;
		}
		if (/^\s*[.,;:!?)\]…]/.test(after.text) || /[(\[«“]\s*$/.test(before.text)) {
			before.text = before.text.trimEnd();
			after.text = after.text.trimStart();
		}
	}
	const kept = inOrder(chunks, parts);
	const moved = chunks.filter((chunk, k) => !kept.has(k) && (parts[chunk.at].link || parts[chunk.at].fixed));
	const lost = moved.length > 0 && parts.reduce((sum, part) => sum + part.text.length, 0) < prose;
	const dealt: string[] = parts.map(() => '');
	let slot = -1;
	let ahead = '';
	for (const [k, chunk] of chunks.entries()) {
		if (lost) {
			dealt[chunk.at] += chunk.text;
			continue;
		}
		if (kept.has(k)) {
			slot = chunk.at;
			dealt[slot] += ahead + chunk.text;
			ahead = '';
		} else if (parts[chunk.at].fixed) {
			// It stays where the page has it: said here too it would be there twice.
		} else if (slot >= 0 && !parts[slot].fixed && !parts[slot].link) {
			dealt[slot] += chunk.text;
		} else {
			// Not into a link's own words: into the plain node after it when there is one free,
			// else ahead of the next piece.
			const next = slot + 1;
			const upTo = chunks.findIndex((_c, j) => j > k && kept.has(j));
			const free = next < parts.length && !parts[next].link && !parts[next].fixed && (upTo < 0 || chunks[upTo].at > next);
			if (free) {
				slot = next;
				dealt[slot] += chunk.text;
			} else if (upTo >= 0 && !parts[chunks[upTo].at].fixed) {
				ahead += chunk.text;
			} else if (slot >= 0) {
				dealt[slot] += chunk.text;
			} else {
				dealt[chunk.at] += chunk.text;
			}
		}
	}
	spaces(dealt, parts);
	return parts.map((part, at) => {
		if (part.fixed || (part.link && !dealt[at].trim() && !moved.some((chunk) => chunk.at === at))) {
			// A link the answer dropped keeps its own words rather than vanish.
			return undefined;
		}
		return outer(at, dealt[at]);
	});
}

/** What the page's half (preload/page/translator.ts) answers main's (main/translate.ts). */
export interface PageTranslator {
	/** Starts, or starts over in another language. */
	begin(lang: string, name: string): void;
	/** Whether the page shows a translation (or is getting one). */
	state(): boolean;
	/** The next strings to translate, those on screen first. */
	take(maxChars: number): { active: boolean; items: string[] };
	/** The answers to some of them, an empty one for a string to leave as it is. */
	put(pairs: readonly (readonly [string, string])[]): void;
	/** Settles when the page has more to translate, or was put back. */
	wait(): Promise<'work' | 'stopped'>;
	done(from: string, name: string): void;
	/** Something to say instead; `restore` puts the page back first. */
	say(text: string, restore: boolean): void;
	restore(): void;
	/** The card under the selected text, waiting for its translation. */
	bubble(point: { readonly x: number; readonly y: number }): void;
	/** The translation in it. Settles with what was pressed: main does the copying. */
	answer(text: string, note: string, copy: boolean): Promise<'copy' | 'closed'>;
}
