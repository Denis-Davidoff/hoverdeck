// The Process Explorer: every process of the application in a tab — what it is for, its CPU,
// memory and scheduling class — with the main process's event loop and the workbench's own long
// tasks above it. Main collects (main/metrics.ts); this only draws, every two seconds while the
// tab is in front. Nothing in it acts on a process.
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import type { MetricsSnapshot, ProcessKind, ProcessQos, ProcessRow } from '../../shared/api';
import { codicon } from './iconTab';

export const metricsPanelId = 'metrics';

const refreshMs = 2000;

const kindIcons: Record<ProcessKind, string> = {
	main: 'server-process',
	workbench: 'window',
	gpu: 'circuit-board',
	service: 'gear',
	page: 'globe',
	frame: 'browser',
	devtools: 'tools',
	chat: 'comment-discussion',
	terminal: 'terminal',
	agent: 'hubot',
	command: 'symbol-event',
	other: 'question',
};

const qosNames: Record<ProcessQos, string> = {
	interactive: 'Interactive',
	default: 'Default',
	utility: 'Utility',
	background: 'Background · E-cores',
};

type Order = 'tree' | 'cpu' | 'memory';

/** The workbench renderer's own long tasks (over 50 ms) since the last snapshot. */
const longTasks = { count: 0, max: 0, total: 0 };
let watchingLongTasks = false;

function watchLongTasks(): void {
	if (watchingLongTasks || typeof PerformanceObserver === 'undefined') {
		return;
	}
	watchingLongTasks = true;
	try {
		new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				longTasks.count++;
				longTasks.total += entry.duration;
				longTasks.max = Math.max(longTasks.max, entry.duration);
			}
		}).observe({ type: 'longtask', buffered: false });
	} catch {
		// No long task timing in this engine: the line says nothing then.
	}
}

export function formatMemory(kb: number): string {
	if (kb >= 1024 * 1024) {
		return `${(kb / 1024 / 1024).toFixed(2)} GB`;
	}
	if (kb >= 1024) {
		return `${Math.round(kb / 1024)} MB`;
	}
	return `${kb} KB`;
}

export class MetricsPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly summary = document.createElement('div');
	private readonly table = document.createElement('table');
	private readonly body = document.createElement('tbody');
	private readonly note = document.createElement('div');
	private readonly pause = document.createElement('button');
	private api: DockviewPanelApi | undefined;
	private timer = 0;
	private paused = false;
	private order: Order = 'tree';
	private last: MetricsSnapshot | undefined;
	private inFlight = false;
	private readonly cleanup: Array<() => void> = [];

	constructor() {
		this.element.className = 'metrics-panel';
		watchLongTasks();
	}

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		const bar = document.createElement('div');
		bar.className = 'metrics-bar';
		const title = document.createElement('div');
		title.className = 'metrics-title';
		title.append(codicon('pulse'), ' Processes');
		const orders = document.createElement('div');
		orders.className = 'metrics-orders';
		orders.setAttribute('role', 'radiogroup');
		orders.setAttribute('aria-label', 'Order');
		for (const [value, label] of [['tree', 'Tree'], ['cpu', 'CPU'], ['memory', 'Memory']] as const) {
			const button = document.createElement('button');
			button.className = 'metrics-order';
			button.textContent = label;
			button.dataset.order = value;
			button.setAttribute('role', 'radio');
			button.addEventListener('click', () => {
				this.order = value;
				this.draw();
			});
			orders.append(button);
		}
		this.pause.className = 'metrics-pause';
		this.pause.addEventListener('click', () => {
			this.paused = !this.paused;
			this.drawPause();
			if (!this.paused) {
				void this.refresh();
			}
		});
		this.drawPause();
		bar.append(title, orders, this.pause);
		this.summary.className = 'metrics-summary';
		const head = document.createElement('thead');
		const headRow = document.createElement('tr');
		for (const [label, cls] of [['Process', 'name'], ['PID', 'pid'], ['CPU %', 'num'], ['Memory', 'num'], ['Priority', 'qos'], ['', 'detail']] as const) {
			const th = document.createElement('th');
			th.textContent = label;
			th.className = cls;
			headRow.append(th);
		}
		head.append(headRow);
		this.table.className = 'metrics-table';
		this.table.append(head, this.body);
		const scroll = document.createElement('div');
		scroll.className = 'metrics-scroll';
		scroll.append(this.table);
		this.note.className = 'metrics-note muted';
		this.note.textContent = 'CPU % is of one core over the last two seconds. Priority is macOS’s scheduling priority as ps reports it: 4 is background (efficiency cores only), 20 utility, 31 default, 46–47 an application in front.';
		this.element.append(bar, this.summary, scroll, this.note);
		const visibility = params.api.onDidVisibilityChange(() => this.schedule());
		this.cleanup.push(() => visibility.dispose());
		this.schedule();
	}

	private drawPause(): void {
		this.pause.replaceChildren(codicon(this.paused ? 'debug-start' : 'debug-pause'), this.paused ? ' Resume' : ' Pause');
		this.pause.setAttribute('aria-pressed', String(this.paused));
	}

	/** Every two seconds while the tab is shown and not paused; at once when it comes into view. */
	private schedule(): void {
		clearInterval(this.timer);
		this.timer = 0;
		if (this.api?.isVisible) {
			void this.refresh();
			this.timer = window.setInterval(() => void this.refresh(), refreshMs);
		}
	}

	private async refresh(): Promise<void> {
		if (this.paused || this.inFlight || !this.api?.isVisible) {
			return;
		}
		this.inFlight = true;
		try {
			this.last = await window.hoverdeck.metrics.snapshot();
			this.draw();
		} catch (error) {
			this.summary.textContent = `Could not read the processes: ${error instanceof Error ? error.message : String(error)}`;
		} finally {
			this.inFlight = false;
		}
	}

	private draw(): void {
		for (const button of this.element.querySelectorAll<HTMLButtonElement>('.metrics-order')) {
			button.setAttribute('aria-checked', String(button.dataset.order === this.order));
		}
		const snapshot = this.last;
		if (!snapshot) {
			return;
		}
		this.drawSummary(snapshot);
		const rows = this.order === 'tree' ? [...snapshot.rows] : [...snapshot.rows].sort((a, b) => (this.order === 'cpu' ? b.cpu - a.cpu || b.memory - a.memory : b.memory - a.memory));
		this.body.replaceChildren(...rows.map((row) => this.rowFor(row, this.order === 'tree' ? row.depth : 0)));
	}

	private drawSummary(snapshot: MetricsSnapshot): void {
		const chips: Array<[string, string, string?]> = [];
		chips.push(['Processes', String(snapshot.totals.processes)]);
		chips.push(['CPU', `${snapshot.totals.cpu.toFixed(1)} %`, snapshot.totals.cpu > 150 ? 'hot' : undefined]);
		chips.push(['Memory', formatMemory(snapshot.totals.memory)]);
		const loop = snapshot.mainLoop;
		chips.push(['Main event loop', `p50 ${loop.p50} ms · p99 ${loop.p99} ms · max ${loop.max} ms`, loop.p99 > 50 || loop.max > 200 ? 'hot' : undefined]);
		chips.push(['Main heap', `${formatMemory(snapshot.mainHeap.used)} of ${formatMemory(snapshot.mainHeap.total)}`]);
		const tasks = { ...longTasks };
		longTasks.count = 0;
		longTasks.max = 0;
		longTasks.total = 0;
		chips.push(['Workbench long tasks', tasks.count ? `${tasks.count} · max ${Math.round(tasks.max)} ms` : 'none', tasks.max > 200 ? 'hot' : undefined]);
		const { logical, performance, efficiency } = snapshot.cores;
		chips.push(['Cores', performance && efficiency ? `${logical}: ${performance} performance + ${efficiency} efficiency` : String(logical)]);
		this.summary.replaceChildren(...chips.map(([label, value, state]) => {
			const chip = document.createElement('div');
			chip.className = `metrics-chip${state ? ` ${state}` : ''}`;
			const name = document.createElement('span');
			name.className = 'metrics-chip-label';
			name.textContent = label;
			const text = document.createElement('span');
			text.className = 'metrics-chip-value';
			text.textContent = value;
			chip.append(name, text);
			return chip;
		}));
		if (snapshot.partial) {
			this.note.textContent = 'This system has no process table to read: only Electron’s own processes are listed.';
		}
	}

	private rowFor(row: ProcessRow, depth: number): HTMLTableRowElement {
		const tr = document.createElement('tr');
		tr.className = `metrics-row kind-${row.kind}${row.shown === false ? ' behind' : ''}`;
		tr.dataset.pid = String(row.pid);
		const name = document.createElement('td');
		name.className = 'name';
		const cell = document.createElement('div');
		cell.className = 'metrics-name';
		cell.style.paddingLeft = `${depth * 16}px`;
		const label = document.createElement('span');
		label.className = 'metrics-label';
		label.textContent = row.label;
		label.title = row.label;
		cell.append(codicon(kindIcons[row.kind]), label);
		name.append(cell);
		const pid = document.createElement('td');
		pid.className = 'pid';
		pid.textContent = String(row.pid);
		const cpu = document.createElement('td');
		cpu.className = `num${row.cpu >= 50 ? ' hot' : row.cpu >= 10 ? ' warm' : ''}`;
		cpu.textContent = row.cpu.toFixed(1);
		const memory = document.createElement('td');
		memory.className = 'num';
		memory.textContent = formatMemory(row.memory);
		const qos = document.createElement('td');
		qos.className = 'qos';
		if (row.priority !== undefined) {
			const badge = document.createElement('span');
			badge.className = `metrics-qos${row.qos ? ` qos-${row.qos}` : ''}`;
			badge.textContent = row.qos ? `${row.priority} · ${qosNames[row.qos]}` : `${row.priority}${row.nice ? ` · nice ${row.nice}` : ''}`;
			qos.append(badge);
		}
		const detail = document.createElement('td');
		detail.className = 'detail muted';
		detail.textContent = row.detail ?? '';
		detail.title = row.detail ?? '';
		tr.append(name, pid, cpu, memory, qos, detail);
		return tr;
	}

	dispose(): void {
		clearInterval(this.timer);
		for (const undo of this.cleanup.splice(0)) {
			undo();
		}
	}
}
