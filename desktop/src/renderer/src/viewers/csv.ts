// CSV and TSV, read as RFC 4180 says: quoted fields may hold the delimiter, line breaks and
// doubled quotes; a line ends with LF, CRLF or CR. Leaf module: no DOM, no imports.

export const delimiters = [',', ';', '\t', '|'] as const;
export type Delimiter = (typeof delimiters)[number];

export const delimiterNames: Record<Delimiter, string> = { ',': 'Comma', ';': 'Semicolon', '\t': 'Tab', '|': 'Pipe' };

export interface Parsed {
	readonly rows: string[][];
	/** More rows than `maxRows` were there; the rest were not read. */
	readonly truncated: boolean;
}

export function parseCsv(text: string, delimiter: string, maxRows = Number.POSITIVE_INFINITY): Parsed {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = '';
	let quoted = false;
	let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	const length = text.length;
	const d = delimiter.charCodeAt(0);
	let truncated = false;
	const endRow = (): boolean => {
		row.push(field);
		field = '';
		rows.push(row);
		row = [];
		if (rows.length >= maxRows) {
			truncated = i < length;
			return true;
		}
		return false;
	};
	while (i < length) {
		const c = text.charCodeAt(i);
		if (quoted) {
			if (c === 34) {
				if (text.charCodeAt(i + 1) === 34) {
					field += '"';
					i += 2;
					continue;
				}
				quoted = false;
				i++;
				continue;
			}
			// Copy the run up to the next quote in one go.
			const next = text.indexOf('"', i);
			const end = next === -1 ? length : next;
			field += text.slice(i, end);
			i = end;
			continue;
		}
		if (c === 34 && field === '') {
			quoted = true;
			i++;
		} else if (c === d) {
			row.push(field);
			field = '';
			i++;
		} else if (c === 10 || c === 13) {
			i += c === 13 && text.charCodeAt(i + 1) === 10 ? 2 : 1;
			if (endRow()) {
				break;
			}
		} else {
			// Up to the next character that matters.
			let j = i + 1;
			while (j < length) {
				const k = text.charCodeAt(j);
				if (k === d || k === 10 || k === 13 || k === 34) {
					break;
				}
				j++;
			}
			field += text.slice(i, j);
			i = j;
		}
	}
	if (!truncated && (field !== '' || row.length)) {
		row.push(field);
		rows.push(row);
	}
	return { rows, truncated };
}

/**
 * The delimiter that splits the first lines most consistently into more than one field; a
 * `.tsv` file is tab-separated whatever its lines say.
 */
export function guessDelimiter(text: string, path = ''): Delimiter {
	if (/\.(tsv|tab)$/i.test(path)) {
		return '\t';
	}
	const sample = text.slice(0, 64 * 1024);
	let best: Delimiter = ',';
	let bestScore = -1;
	for (const delimiter of delimiters) {
		const { rows } = parseCsv(sample, delimiter, 40);
		const counts = rows.filter((r) => r.length > 1 || r[0] !== '').map((r) => r.length);
		if (!counts.length) {
			continue;
		}
		const tally = new Map<number, number>();
		for (const count of counts) {
			tally.set(count, (tally.get(count) ?? 0) + 1);
		}
		const [mode, times] = [...tally.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]!;
		if (mode < 2) {
			continue;
		}
		const score = (times / counts.length) * 1000 + mode;
		if (score > bestScore) {
			bestScore = score;
			best = delimiter;
		}
	}
	return best;
}

/** Spreadsheet column names: A … Z, AA … */
export function columnName(index: number): string {
	let name = '';
	let n = index + 1;
	while (n > 0) {
		const rem = (n - 1) % 26;
		name = String.fromCharCode(65 + rem) + name;
		n = Math.floor((n - 1) / 26);
	}
	return name;
}
