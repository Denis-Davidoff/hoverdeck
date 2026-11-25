// A table of any size: only the rows and columns in view are in the document, drawn again on
// every scroll frame. The header row and the row numbers stay in place. A cell is chosen by a
// click or the arrow keys, and ⌘C/Ctrl+C copies it.
import { columnName } from './csv';

const rowHeight = 22;
const charWidth = 7.2;
const minWidth = 44;
const maxWidth = 420;
/** Rows and columns drawn beyond the edges, so a fast scroll shows no gap. */
const overscan = 6;

export interface GridData {
	readonly rows: readonly (readonly string[])[];
	/** The first row names the columns; otherwise they are A, B, C… */
	readonly headerRow: boolean;
}

export class Grid {
	readonly element = document.createElement('div');
	private readonly sizer = document.createElement('div');
	private readonly header = document.createElement('div');
	private readonly body = document.createElement('div');
	private data: GridData = { rows: [], headerRow: false };
	private widths: number[] = [];
	/** Where each column starts, after the row numbers. */
	private lefts: number[] = [];
	private numberWidth = 48;
	private total = 0;
	private frame = 0;
	private selected: { row: number; col: number } | undefined;
	onSelect: ((row: number, col: number, value: string) => void) | undefined;

	constructor() {
		this.element.className = 'grid';
		this.element.tabIndex = 0;
		this.element.setAttribute('role', 'grid');
		this.sizer.className = 'grid-sizer';
		this.header.className = 'grid-header';
		this.body.className = 'grid-body';
		this.sizer.append(this.header, this.body);
		this.element.append(this.sizer);
		this.element.addEventListener('scroll', () => this.schedule());
		new ResizeObserver(() => this.schedule()).observe(this.element);
		this.element.addEventListener('mousedown', (event) => this.click(event));
		this.element.addEventListener('keydown', (event) => this.key(event));
	}

	/** Data rows: the rows below the header. */
	get rowCount(): number {
		return Math.max(0, this.data.rows.length - (this.data.headerRow ? 1 : 0));
	}

	get columnCount(): number {
		return this.widths.length;
	}

	setData(data: GridData): void {
		this.data = data;
		this.selected = undefined;
		this.measure();
		this.element.scrollTop = 0;
		this.element.scrollLeft = 0;
		this.render();
	}

	private row(index: number): readonly string[] {
		return this.data.rows[index + (this.data.headerRow ? 1 : 0)] ?? [];
	}

	private measure(): void {
		const rows = this.data.rows;
		let columns = 0;
		for (const row of rows) {
			if (row.length > columns) {
				columns = row.length;
			}
		}
		const sample = Math.min(rows.length, 1000);
		const lengths = new Array<number>(columns).fill(1);
		for (let r = 0; r < sample; r++) {
			const row = rows[r]!;
			for (let c = 0; c < row.length; c++) {
				const cell = row[c]!;
				const line = cell.length > 80 ? 80 : cell.indexOf('\n') === -1 ? cell.length : cell.indexOf('\n');
				if (line > lengths[c]!) {
					lengths[c] = line;
				}
			}
		}
		this.widths = lengths.map((length, c) => Math.min(maxWidth, Math.max(minWidth, Math.round(Math.max(length, this.data.headerRow ? 0 : columnName(c).length) * charWidth + 16))));
		this.numberWidth = Math.max(40, String(this.rowCount).length * charWidth + 20);
		this.lefts = [];
		let x = this.numberWidth;
		for (const width of this.widths) {
			this.lefts.push(x);
			x += width;
		}
		this.total = x;
		this.sizer.style.width = `${this.total}px`;
		this.sizer.style.height = `${(this.rowCount + 1) * rowHeight}px`;
	}

	private schedule(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.render();
			});
		}
	}

	/** First and last column in view. */
	private visibleColumns(): [number, number] {
		const left = this.element.scrollLeft + this.numberWidth;
		const right = this.element.scrollLeft + this.element.clientWidth;
		let first = 0;
		let lo = 0;
		let hi = this.lefts.length - 1;
		while (lo <= hi) {
			const mid = (lo + hi) >> 1;
			if (this.lefts[mid]! + this.widths[mid]! <= left) {
				lo = mid + 1;
			} else {
				first = mid;
				hi = mid - 1;
			}
		}
		let last = first;
		while (last < this.lefts.length - 1 && this.lefts[last + 1]! < right) {
			last++;
		}
		return [Math.max(0, first - 2), Math.min(this.lefts.length - 1, last + 2)];
	}

	private render(): void {
		const [firstCol, lastCol] = this.widths.length ? this.visibleColumns() : [0, -1];
		const top = this.element.scrollTop;
		const firstRow = Math.max(0, Math.floor(top / rowHeight) - overscan);
		const lastRow = Math.min(this.rowCount - 1, Math.ceil((top + this.element.clientHeight) / rowHeight) + overscan);
		const offset = firstCol <= lastCol ? this.lefts[firstCol]! - this.numberWidth : 0;

		const head = document.createDocumentFragment();
		head.append(this.cell('grid-corner', '', this.numberWidth));
		head.append(this.spacer(offset));
		for (let c = firstCol; c <= lastCol; c++) {
			const text = this.data.headerRow ? (this.data.rows[0]?.[c] ?? '') : columnName(c);
			head.append(this.cell('grid-column', text, this.widths[c]!));
		}
		this.header.replaceChildren(head);
		this.header.style.width = `${this.total}px`;

		const body = document.createDocumentFragment();
		for (let r = firstRow; r <= lastRow; r++) {
			const line = document.createElement('div');
			line.className = 'grid-row';
			line.style.top = `${(r + 1) * rowHeight}px`;
			line.style.width = `${this.total}px`;
			line.dataset.row = String(r);
			line.append(this.cell('grid-number', String(r + 1), this.numberWidth));
			line.append(this.spacer(offset));
			const values = this.row(r);
			for (let c = firstCol; c <= lastCol; c++) {
				const cell = this.cell('grid-cell', values[c] ?? '', this.widths[c]!);
				cell.dataset.col = String(c);
				if (this.selected && this.selected.row === r && this.selected.col === c) {
					cell.classList.add('selected');
				}
				line.append(cell);
			}
			body.append(line);
		}
		this.body.replaceChildren(body);
	}

	private cell(className: string, text: string, width: number): HTMLElement {
		const cell = document.createElement('span');
		cell.className = className;
		cell.style.width = `${width}px`;
		const shown = text.length > 500 ? `${text.slice(0, 500)}…` : text;
		cell.textContent = shown.replace(/\r?\n/g, ' ⏎ ');
		if (text.length > 20 && className !== 'grid-number') {
			cell.title = text.length > 2000 ? `${text.slice(0, 2000)}…` : text;
		}
		return cell;
	}

	private spacer(width: number): HTMLElement {
		const spacer = document.createElement('span');
		spacer.className = 'grid-spacer';
		spacer.style.width = `${width}px`;
		return spacer;
	}

	private click(event: MouseEvent): void {
		const cell = (event.target as HTMLElement).closest<HTMLElement>('.grid-cell');
		const line = cell?.closest<HTMLElement>('.grid-row');
		if (cell && line) {
			this.select(Number(line.dataset.row), Number(cell.dataset.col));
		}
	}

	select(row: number, col: number): void {
		if (!this.rowCount || !this.widths.length) {
			return;
		}
		row = Math.max(0, Math.min(this.rowCount - 1, row));
		col = Math.max(0, Math.min(this.widths.length - 1, col));
		this.selected = { row, col };
		this.reveal(row, col);
		this.render();
		this.onSelect?.(row, col, this.row(row)[col] ?? '');
	}

	private reveal(row: number, col: number): void {
		const top = (row + 1) * rowHeight;
		if (top - rowHeight < this.element.scrollTop) {
			this.element.scrollTop = top - rowHeight;
		} else if (top + rowHeight > this.element.scrollTop + this.element.clientHeight) {
			this.element.scrollTop = top + rowHeight - this.element.clientHeight;
		}
		const left = this.lefts[col]! - this.numberWidth;
		const right = this.lefts[col]! + this.widths[col]!;
		if (left < this.element.scrollLeft) {
			this.element.scrollLeft = left;
		} else if (right > this.element.scrollLeft + this.element.clientWidth) {
			this.element.scrollLeft = right - this.element.clientWidth;
		}
	}

	private key(event: KeyboardEvent): void {
		const copy = (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'c';
		if (copy) {
			if (this.selected) {
				window.hoverdeck.clipboard.writeText(this.row(this.selected.row)[this.selected.col] ?? '');
				event.preventDefault();
			}
			return;
		}
		if (event.metaKey || event.ctrlKey || event.altKey) {
			return;
		}
		const at = this.selected ?? { row: 0, col: 0 };
		const page = Math.max(1, Math.floor(this.element.clientHeight / rowHeight) - 1);
		const moves: Record<string, [number, number]> = {
			ArrowUp: [at.row - 1, at.col],
			ArrowDown: [at.row + 1, at.col],
			ArrowLeft: [at.row, at.col - 1],
			ArrowRight: [at.row, at.col + 1],
			PageUp: [at.row - page, at.col],
			PageDown: [at.row + page, at.col],
			Home: [at.row, 0],
			End: [at.row, this.widths.length - 1],
		};
		const move = moves[event.key];
		if (move) {
			event.preventDefault();
			this.select(this.selected ? move[0] : 0, this.selected ? move[1] : 0);
		}
	}

	dispose(): void {
		cancelAnimationFrame(this.frame);
	}
}
