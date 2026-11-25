// A CSV, TSV or spreadsheet as a table. A CSV's text is read like an editor reads it (its
// encoding guessed safely) and parsed in a worker, its delimiter guessed and changeable; a
// spreadsheet's bytes are read by SheetJS in the worker, one tab per sheet. Read-only.
import { toggleMenu, type MenuEntry } from '../menu';
import { delimiterNames, delimiters, type Delimiter } from './csv';
import { Grid } from './grid';
import { formatBytes, viewerKind } from './kinds';
import type { TableReply, TableRequest, TableSheet } from './tableWorker';
import type { Viewer, ViewerHost } from './viewerPanel';

/** Whether a CSV's first row names its columns, per file, as the user last chose. */
const headerKey = 'hoverdeck.table.headerRow';

function headerChoices(): Record<string, boolean> {
	try {
		return JSON.parse(localStorage.getItem(headerKey) ?? '{}') as Record<string, boolean>;
	} catch {
		return {};
	}
}

export function createTableViewer(host: ViewerHost): Viewer {
	const sheet = viewerKind(host.path) === 'sheet';
	const element = document.createElement('div');
	element.className = 'table-viewer';
	const grid = new Grid();
	const tabs = document.createElement('div');
	tabs.className = 'sheet-tabs';
	tabs.setAttribute('role', 'tablist');
	tabs.hidden = true;
	element.append(grid.element, tabs);

	let worker: Worker | undefined;
	let sheets: TableSheet[] = [];
	let active = 0;
	let delimiter: Delimiter | undefined;
	let chosenDelimiter: Delimiter | undefined;
	let size: number | undefined;
	let headerRow = sheet ? false : (headerChoices()[host.path] ?? true);
	let loading = 0;

	const run = (request: TableRequest): Promise<TableReply> =>
		new Promise((resolve) => {
			worker?.terminate();
			worker = new Worker(new URL('./tableWorker.ts', import.meta.url), { type: 'module' });
			worker.addEventListener('message', (event: MessageEvent<TableReply>) => resolve(event.data), { once: true });
			worker.addEventListener('error', (event) => resolve({ error: event.message || 'The table could not be read.' }), { once: true });
			worker.postMessage(request);
		});

	const renderStatus = (): void => {
		const current = sheets[active];
		const rows = current ? Math.max(0, current.rows.length - (headerRow ? 1 : 0)) : 0;
		host.setStatus([
			{ text: current ? `${rows.toLocaleString()} rows × ${grid.columnCount.toLocaleString()} columns` : 'Reading…', warn: !!current?.truncated, title: current?.truncated ? 'Only the first rows were read' : undefined },
			...(sheet
				? []
				: [
						{ text: delimiter ? delimiterNames[delimiter] : '', title: 'Delimiter', run: (anchor: HTMLElement) => toggleMenu(anchor, delimiterEntries(), 'Delimiter', false, 'end') },
						{ text: headerRow ? 'Header Row' : 'No Header Row', title: 'Whether the first row names the columns', run: () => setHeaderRow(!headerRow) },
					]),
			{ text: size !== undefined ? formatBytes(size) : '', title: 'File size' },
		]);
	};

	const delimiterEntries = (): MenuEntry[] =>
		delimiters.map((d) => ({ label: delimiterNames[d], checked: d === delimiter, run: () => {
			chosenDelimiter = d;
			void load();
		} }));

	const setHeaderRow = (value: boolean): void => {
		headerRow = value;
		const choices = headerChoices();
		choices[host.path] = value;
		localStorage.setItem(headerKey, JSON.stringify(choices));
		show(active);
	};

	const show = (index: number): void => {
		active = Math.max(0, Math.min(sheets.length - 1, index));
		const current = sheets[active];
		grid.setData({ rows: current?.rows ?? [], headerRow: !sheet && headerRow });
		for (const [i, tab] of [...tabs.children].entries()) {
			tab.classList.toggle('active', i === active);
			tab.setAttribute('aria-selected', String(i === active));
		}
		if (current?.truncated) {
			host.showBar(`Only the first ${current.rows.length.toLocaleString()} rows were read.`, 'warning');
		}
		renderStatus();
	};

	const renderTabs = (): void => {
		tabs.hidden = !sheet || sheets.length < 1;
		tabs.replaceChildren(
			...sheets.map((s, i) => {
				const tab = document.createElement('button');
				tab.className = `sheet-tab${s.hidden ? ' hidden-sheet' : ''}`;
				tab.setAttribute('role', 'tab');
				tab.textContent = s.name;
				if (s.hidden) {
					tab.title = 'A hidden sheet';
				}
				tab.addEventListener('click', () => show(i));
				return tab;
			}),
		);
	};

	const load = async (): Promise<void> => {
		const attempt = ++loading;
		renderStatus();
		let reply: TableReply;
		if (sheet) {
			const url = await host.url();
			if (!url) {
				host.showMessage('This file is gone, or outside the open folder.');
				return;
			}
			try {
				const head = await fetch(url, { method: 'HEAD' });
				size = Number(head.headers.get('content-length')) || 0;
			} catch {
				size = undefined;
			}
			reply = await run({ kind: 'sheet', url });
		} else {
			const read = await window.hoverdeck.documents.read(host.path);
			if ('error' in read) {
				host.showMessage(read.error);
				return;
			}
			size = read.size;
			reply = await run({ kind: 'csv', text: read.text, path: host.path, delimiter: chosenDelimiter });
		}
		if (attempt !== loading) {
			return;
		}
		if ('error' in reply) {
			host.showMessage(`This table could not be read: ${reply.error}`);
			return;
		}
		sheets = reply.sheets;
		delimiter = reply.delimiter as Delimiter | undefined;
		renderTabs();
		show(active);
	};

	void load();
	return {
		element,
		reload: () => void load(),
		focus: () => grid.element.focus({ preventScroll: true }),
		actions: () => (sheet ? [] : [...delimiterEntries(), 'separator', { label: 'First Row Is a Header', checked: headerRow, run: () => setHeaderRow(!headerRow) }]),
		dispose: () => {
			loading++;
			worker?.terminate();
			grid.dispose();
		},
	};
}
