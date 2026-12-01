/**
 * Markdown as marks over the text, never a rewrite of it: every character keeps its place, and each
 * stretch of the text gets the classes of the constructs it belongs to. The message box's mirror draws
 * them with nothing that changes a glyph's width (its caret is the textarea's), and a sent prompt
 * draws them as Markdown — headings, code, quotes — with the syntax characters hidden but still in the
 * text, so the prompt's `textContent` is what was sent. Leaf module, under test.
 *
 * Covered: ATX headings (`#` to `######`), block quotes (`>`), fenced code (``` and ~~~), inline code
 * (any backtick run, closed by a run of the same length), bold (`**`, `__`), italic (`*`, `_`) and
 * strikethrough (`~~`); and, not Markdown but asked for, text in quotation marks (`md-quoted`). Every scan is linear or O(n log n), and bounded per text: the text is the user's and can be long.
 */

export interface MarkdownSegment {
	readonly start: number;
	readonly end: number;
	/** Class names, `md-…`; empty for plain text. */
	readonly classes: readonly string[];
}

interface Range { start: number; end: number; cls: string }

/** Inline marks are looked for only in lines up to this long, as the reply reader does. */
const inlineLineLimit = 4000;

/**
 * And in at most this many characters of one text: the message box is read again on every keystroke,
 * and twenty pathological 4 000-character lines took 1.5 s. Lines past the budget keep their line marks.
 */
const inlineTextBudget = 40_000;

/**
 * Which lines are list items, asked of the caller (the list rules live in `composerFormatting.ts`, which
 * a leaf may not import): the item's indent and marker lengths for line `index` of `lines`, or nothing.
 * Asked only for lines outside a fence that are not headings.
 */
export type ListLine = (lines: readonly string[], index: number) => { readonly indent: number; readonly marker: number; readonly ordered: boolean } | undefined;

/** The segments of `text`, in order and covering all of it. `fenced`: the text is a line inside a code fence. */
export function markdownSegments(text: string, fenced = false, listLine?: ListLine): MarkdownSegment[] {
	const ranges: Range[] = [];
	let fence: string | undefined = fenced ? '```' : undefined;
	let at = 0;
	const budget = { left: inlineTextBudget };
	const lines = text.split('\n');
	lines.forEach((line, index) => {
		const plain = lineMarks(line, at, ranges, () => fence, value => { fence = value; }, fenced, budget);
		const item = plain && listLine ? listLine(lines, index) : undefined;
		if (item) {
			const start = at + item.indent;
			ranges.push({ start, end: at + line.length, cls: 'md-li' },
				{ start, end: start + item.marker, cls: item.ordered ? 'md-li-marker md-li-ordered' : 'md-li-marker' });
		}
		at += line.length + 1;
	});
	return toSegments(text.length, ranges);
}

/**
 * The fence a line opens: three or more backticks or tildes after at most three spaces, and for
 * backticks no backtick in the info string after them (that line is inline code). The one rule for
 * the message box and the sent prompt, which drew the same text differently while each had its own.
 */
export function fenceOpen(line: string): string | undefined {
	const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
	if (!match || (match[1][0] === '`' && match[2].includes('`'))) { return undefined; }
	return match[1];
}

/** The length of a line's quote marker (`>`, `> >`, after at most three spaces); 0 for none. */
export function quoteMarker(line: string): number {
	return /^(?: {0,3}>[ \t]?)+/.exec(line)?.[0].length ?? 0;
}

/** Whether `line` closes the fence `open`: the same character, at least as many, nothing after them. */
export function fenceCloses(line: string, open: string): boolean {
	const match = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
	return !!match && match[1][0] === open[0] && match[1].length >= open.length;
}

/** Marks one line; answers whether it may be a list item (not in or opening a fence, not a heading). */
function lineMarks(line: string, at: number, ranges: Range[], fence: () => string | undefined, setFence: (value: string | undefined) => void, fenced: boolean, budget: { left: number }): boolean {
	const end = at + line.length;
	if (fenced) {
		ranges.push({ start: at, end, cls: 'md-fence' });
		return false;
	}
	const open = fence();
	if (open) {
		ranges.push({ start: at, end, cls: 'md-fence' });
		if (fenceCloses(line, open)) {
			ranges.push({ start: at, end, cls: 'md-mark' });
			setFence(undefined);
		}
		return false;
	}
	const opens = fenceOpen(line);
	if (opens) {
		ranges.push({ start: at, end, cls: 'md-fence' }, { start: at, end, cls: 'md-mark' });
		setFence(opens);
		return false;
	}
	let content = 0;
	const heading = /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(line);
	if (heading) {
		ranges.push({ start: at, end, cls: 'md-h' }, { start: at, end, cls: `md-h${heading[1].length}` });
		// A closing run of `#` is syntax too.
		const closing = closingHashes(line);
		content = heading[0].length;
		ranges.push({ start: at, end: at + content, cls: 'md-mark' });
		if (closing >= content) { ranges.push({ start: at + closing, end, cls: 'md-mark' }); }
	} else {
		const quote = quoteMarker(line);
		if (quote) {
			ranges.push({ start: at, end, cls: 'md-quote' }, { start: at, end: at + quote, cls: 'md-mark' });
			content = quote;
		}
	}
	if (line.length <= inlineLineLimit && budget.left >= line.length) {
		budget.left -= line.length;
		inlineMarks(line, content, at, ranges);
	}
	return !heading;
}

/** Code spans first; emphasis and strikethrough in what lies between them. */
/**
 * Where a heading's closing `#` run starts, with the blanks before it, or -1. Walked from the end:
 * `/[ \t]+#+[ \t]*$/` backtracks from every blank of a long run and was quadratic in it, on a line
 * no length limit covers (#400's shape).
 */
function closingHashes(line: string): number {
	const blank = (index: number) => line[index] === ' ' || line[index] === '\t';
	let end = line.length;
	while (end > 0 && blank(end - 1)) { end--; }
	let hashes = end;
	while (hashes > 0 && line[hashes - 1] === '#') { hashes--; }
	if (hashes === end || hashes === 0 || !blank(hashes - 1)) { return -1; }
	let start = hashes - 1;
	while (start > 0 && blank(start - 1)) { start--; }
	return start;
}

function inlineMarks(line: string, from: number, at: number, ranges: Range[]): void {
	let plainStart = from;
	let i = from;
	while (i < line.length) {
		if (line[i] !== '`') { i++; continue; }
		let run = 1;
		while (line[i + run] === '`') { run++; }
		const close = closingRun(line, i + run, run);
		if (close < 0) { i += run; continue; }
		emphasis(line, plainStart, i, at, ranges);
		ranges.push(
			{ start: at + i, end: at + close + run, cls: 'md-code' },
			{ start: at + i, end: at + i + run, cls: 'md-mark' },
			{ start: at + close, end: at + close + run, cls: 'md-mark' });
		i = plainStart = close + run;
	}
	emphasis(line, plainStart, line.length, at, ranges);
}

/** Where a backtick run of exactly `run` starts, from `from` on; -1 for none. */
function closingRun(line: string, from: number, run: number): number {
	let i = from;
	while (i < line.length) {
		if (line[i] !== '`') { i++; continue; }
		let length = 1;
		while (line[i + length] === '`') { length++; }
		if (length === run) { return i; }
		i += length;
	}
	return -1;
}

const wordChar = /[\p{L}\p{N}]/u;

/** `**bold**`, `__bold__`, `~~strike~~`, then `*italic*` and `_italic_` (`_` only at word edges). */
function emphasis(line: string, from: number, to: number, at: number, ranges: Range[]): void {
	if (to - from < 3) { return; }
	// `taken` holds web addresses and the emphasis delimiters already paired; quotation marks consult it
	// for the addresses only, since no quotation mark is an emphasis delimiter.
	const taken = new Array<boolean>(to - from).fill(false);
	// A web address keeps its `_` and `*`: emphasis cut out of one broke the link in a sent prompt.
	// The same shape `composerLinks` finds (`composerFormatting.ts`), written here as a leaf may not import it.
	for (const url of line.slice(from, to).matchAll(/\b(?:https?:\/{1,2}|www\.)[^\s<>"'`]+/gi)) {
		taken.fill(true, url.index!, url.index! + url[0].length);
	}
	const pair = (delimiter: string, cls: string, wordEdges: boolean) => {
		const size = delimiter.length;
		const isDelimiter = (k: number) => line.startsWith(delimiter, k)
			&& !(size === 1 && (line[k + 1] === delimiter || line[k - 1] === delimiter));
		// Where a run may close, found once: closing depends only on the text and on what earlier
		// delimiters took, so each opener finds its closer by a binary search instead of a scan, which
		// was quadratic on a line of openers with nothing usable to close them.
		const closers: number[] = [];
		for (let k = from + 1; k + size <= to; k++) {
			if (isDelimiter(k) && !taken[k - from] && !/\s/.test(line[k - 1])
				&& !(wordEdges && wordChar.test(line[k + size] ?? ''))) { closers.push(k); }
		}
		let i = from;
		while (i <= to - size * 2 - 1) {
			if (taken[i - from] || !isDelimiter(i) || /\s/.test(line[i + size] ?? ' ') || (wordEdges && wordChar.test(line[i - 1] ?? ''))) { i++; continue; }
			let lo = 0, hi = closers.length;
			while (lo < hi) { const mid = (lo + hi) >> 1; if (closers[mid] < i + size + 1) { lo = mid + 1; } else { hi = mid; } }
			// Closers lie only further right: an opener with none means none for every later opener either.
			if (lo >= closers.length) { return; }
			const close = closers[lo];
			ranges.push(
				{ start: at + i, end: at + close + size, cls },
				{ start: at + i, end: at + i + size, cls: 'md-mark' },
				{ start: at + close, end: at + close + size, cls: 'md-mark' });
			for (const k of [i, i + size - 1, close, close + size - 1]) { taken[k - from] = true; }
			i = close + size;
		}
	};
	pair('**', 'md-bold', false);
	pair('__', 'md-bold', true);
	pair('~~', 'md-strike', false);
	pair('*', 'md-italic', false);
	pair('_', 'md-italic', true);
	quoted(line, from, to, at, ranges, taken);
}

/**
 * Quotation marks and the text between them (asked for: not Markdown, but read as a quoted name or
 * phrase). The marks stay visible and are part of the range. `'` and `‘’` count only at word edges,
 * so an apostrophe (`don't`) opens nothing.
 */
const quotePairs: readonly (readonly [open: string, close: string, wordEdges: boolean])[] = [
	['"', '"', false], ['«', '»', false], ['“', '”', false], ['„', '“', false], ["'", "'", true], ['‘', '’', true],
];

function quoted(line: string, from: number, to: number, at: number, ranges: Range[], taken: readonly boolean[]): void {
	const used = new Set<number>();
	for (const [open, close, wordEdges] of quotePairs) {
		// Closers found once, each opener's by a binary search: a line of openers stays O(n log n).
		const closers: number[] = [];
		for (let k = from + 1; k < to; k++) {
			if (line[k] === close && !taken[k - from] && !used.has(k) && !/\s/.test(line[k - 1])
				&& !(wordEdges && wordChar.test(line[k + 1] ?? ''))) { closers.push(k); }
		}
		let i = from;
		while (i < to - 2) {
			if (line[i] !== open || taken[i - from] || used.has(i) || /\s/.test(line[i + 1] ?? ' ')
				|| (wordEdges && wordChar.test(line[i - 1] ?? ''))) { i++; continue; }
			let lo = 0, hi = closers.length;
			while (lo < hi) { const mid = (lo + hi) >> 1; if (closers[mid] < i + 2) { lo = mid + 1; } else { hi = mid; } }
			if (lo >= closers.length) { break; }
			const close = closers[lo];
			ranges.push({ start: at + i, end: at + close + 1, cls: 'md-quoted' });
			used.add(i);
			used.add(close);
			i = close + 1;
		}
	}
}

function toSegments(length: number, ranges: readonly Range[]): MarkdownSegment[] {
	if (!ranges.length) { return length ? [{ start: 0, end: length, classes: [] }] : []; }
	const cuts = new Set<number>([0, length]);
	for (const range of ranges) { cuts.add(range.start); cuts.add(range.end); }
	const points = [...cuts].filter(p => p >= 0 && p <= length).sort((a, b) => a - b);
	// Ranges sorted by start, kept open while they cover the interval: linear in practice.
	const sorted = [...ranges].sort((a, b) => a.start - b.start);
	const open: Range[] = [];
	const segments: MarkdownSegment[] = [];
	let next = 0;
	for (let p = 0; p < points.length - 1; p++) {
		const start = points[p], end = points[p + 1];
		while (next < sorted.length && sorted[next].start <= start) { open.push(sorted[next++]); }
		for (let k = open.length - 1; k >= 0; k--) { if (open[k].end <= start) { open.splice(k, 1); } }
		const classes = [...new Set(open.filter(r => r.start <= start && r.end >= end).map(r => r.cls))];
		const last = segments[segments.length - 1];
		if (last && last.classes.join(' ') === classes.join(' ')) { segments[segments.length - 1] = { start: last.start, end, classes }; }
		else { segments.push({ start, end, classes }); }
	}
	return segments;
}
