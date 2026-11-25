// Parses a table off the renderer's thread: a CSV's text, or a spreadsheet's bytes fetched
// from its `hoverdeck-file:` address and read by SheetJS. Answers every sheet as rows of
// strings (a spreadsheet's cells as they are displayed: its number formats applied).
import { guessDelimiter, parseCsv } from './csv';

export const maxRows = 2_000_000;

export type TableRequest = { kind: 'csv'; text: string; path: string; delimiter?: string } | { kind: 'sheet'; url: string };

export interface TableSheet {
	readonly name: string;
	readonly rows: string[][];
	readonly truncated: boolean;
	readonly hidden?: boolean;
}

export type TableReply = { sheets: TableSheet[]; delimiter?: string } | { error: string };

self.addEventListener('message', async (event: MessageEvent<TableRequest>) => {
	const request = event.data;
	try {
		if (request.kind === 'csv') {
			const delimiter = request.delimiter ?? guessDelimiter(request.text, request.path);
			const { rows, truncated } = parseCsv(request.text, delimiter, maxRows);
			(self as unknown as Worker).postMessage({ sheets: [{ name: 'Sheet', rows, truncated }], delimiter } satisfies TableReply);
			return;
		}
		const response = await fetch(request.url);
		if (!response.ok) {
			throw new Error('The file could not be read.');
		}
		const bytes = new Uint8Array(await response.arrayBuffer());
		const XLSX = await import('xlsx');
		const book = XLSX.read(bytes, { type: 'array', dense: true, cellDates: true, cellFormula: false, cellHTML: false });
		const sheets: TableSheet[] = book.SheetNames.map((name, index) => {
			const sheet = book.Sheets[name]!;
			const all = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, raw: false, defval: '', blankrows: true });
			const truncated = all.length > maxRows;
			const rows = (truncated ? all.slice(0, maxRows) : all).map((row) => row.map((cell) => (cell === null || cell === undefined ? '' : String(cell))));
			const hidden = !!book.Workbook?.Sheets?.[index]?.Hidden;
			return { name, rows, truncated, hidden };
		});
		(self as unknown as Worker).postMessage({ sheets } satisfies TableReply);
	} catch (error) {
		(self as unknown as Worker).postMessage({ error: error instanceof Error ? error.message : String(error) } satisfies TableReply);
	}
});
