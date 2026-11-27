// The Process Explorer's numbers: every process of the application, what it is for, its memory,
// its CPU and its scheduling class. Electron's own processes come from `app.getAppMetrics()`;
// everything the application started (terminal shells, agent CLIs and what they run) from the
// system's process table, the tree under the main process. Nothing here changes a process: it
// only looks, so it can be left open while measuring.
import { execFile } from 'node:child_process';
import { cpus } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { app, ipcMain, webContents, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { Channel, type MetricsSnapshot, type ProcessKind, type ProcessQos, type ProcessRow } from '../shared/api';
import type { TabProcessInfo } from './browserTabs';

const run = promisify(execFile);

/** What main knows about one window, to name its processes. */
export interface MetricsWindow {
	readonly contents: WebContents;
	tabs(): TabProcessInfo[];
	shells(): Array<{ readonly pid: number; readonly id: string; readonly folder: string }>;
}

/** Agent CLIs by the name of their executable. */
const agentNames = new Set(['claude', 'codex', 'gemini', 'opencode', 'pi']);

interface PsRow {
	readonly pid: number;
	readonly ppid: number;
	readonly pri: number;
	readonly nice: number;
	readonly rss: number;
	/** Cumulative CPU time in seconds. */
	readonly time: number;
	readonly command: string;
}

/** `ps`'s TIME: `[[dd-]hh:]mm:ss[.ss]`. */
export function parseCpuTime(text: string): number {
	const [days, rest] = text.includes('-') ? text.split('-', 2) : ['0', text];
	const parts = rest.split(':').map(Number);
	let seconds = 0;
	for (const part of parts) {
		seconds = seconds * 60 + (Number.isFinite(part) ? part : 0);
	}
	return seconds + Number(days) * 86400;
}

/** One line of `ps -axo pid=,ppid=,pri=,nice=,rss=,time=,comm=`; the command may hold spaces. */
export function parsePsLine(line: string): PsRow | undefined {
	const match = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+|-)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
	if (!match) {
		return undefined;
	}
	return {
		pid: Number(match[1]),
		ppid: Number(match[2]),
		pri: Number(match[3]),
		nice: match[4] === '-' ? 0 : Number(match[4]),
		rss: Number(match[5]),
		time: parseCpuTime(match[6]),
		command: match[7].trim(),
	};
}

/**
 * macOS's class from `ps`'s priority, measured on this machine: `taskpolicy -b` (PRIO_DARWIN_BG,
 * the efficiency cores only) reads 4, `taskpolicy -c utility` 20, a plain process 31, and the
 * application's own processes 46–47 (an application in front is boosted).
 */
export function qosOf(priority: number): ProcessQos {
	if (priority <= 4) {
		return 'background';
	}
	if (priority <= 20) {
		return 'utility';
	}
	if (priority <= 37) {
		return 'default';
	}
	return 'interactive';
}

function baseName(command: string): string {
	const name = command.split('/').pop() ?? command;
	return name.replace(/^-/, '');
}

async function readPs(): Promise<Map<number, PsRow> | undefined> {
	if (process.platform === 'win32') {
		return undefined;
	}
	try {
		const { stdout } = await run('ps', ['-axo', 'pid=,ppid=,pri=,nice=,rss=,time=,comm='], { maxBuffer: 8 * 1024 * 1024, timeout: 3000 });
		const rows = new Map<number, PsRow>();
		for (const line of stdout.split('\n')) {
			const row = parsePsLine(line);
			if (row) {
				rows.set(row.pid, row);
			}
		}
		return rows;
	} catch {
		return undefined;
	}
}

let cores: MetricsSnapshot['cores'] | undefined;

async function readCores(): Promise<MetricsSnapshot['cores']> {
	if (cores) {
		return cores;
	}
	const logical = cpus().length;
	if (process.platform === 'darwin') {
		try {
			const { stdout } = await run('sysctl', ['-n', 'hw.perflevel0.logicalcpu', 'hw.perflevel1.logicalcpu'], { timeout: 2000 });
			const [performance, efficiency] = stdout.trim().split(/\s+/).map(Number);
			cores = { logical, performance: performance || undefined, efficiency: efficiency || undefined };
			return cores;
		} catch {
			// Intel, or no perflevels: the count alone.
		}
	}
	cores = { logical };
	return cores;
}

/** The main process's event loop, sampled from the start; read and reset by each snapshot. */
const loopResolutionMs = 10;
const loop = monitorEventLoopDelay({ resolution: loopResolutionMs });
loop.enable();

/** CPU time last seen per process, for each one's share of the interval since. */
let previous: { at: number; times: Map<string, number> } | undefined;

export class Metrics {
	constructor(private readonly windows: () => MetricsWindow[]) {}

	async snapshot(): Promise<MetricsSnapshot> {
		const at = Date.now();
		const [ps, coreInfo] = await Promise.all([readPs(), readCores()]);
		const electron = app.getAppMetrics();
		const labels = this.labels();
		const shells = new Map<number, { id: string; folder: string }>();
		for (const window of this.windows()) {
			for (const shell of window.shells()) {
				shells.set(shell.pid, shell);
			}
		}
		const mainPid = process.pid;

		// The tree under main: Electron's helpers are its children, and so is everything it ran.
		const children = new Map<number, number[]>();
		if (ps) {
			for (const row of ps.values()) {
				const list = children.get(row.ppid) ?? [];
				list.push(row.pid);
				children.set(row.ppid, list);
			}
		}
		const electronByPid = new Map(electron.map((metric) => [metric.pid, metric]));
		const times = new Map<string, number>();
		const elapsed = previous ? (at - previous.at) / 1000 : 0;
		// Percent of one core, as ps and Activity Monitor count it. From the process table when there
		// is one, for every row alike; Electron's own figure is a share of the whole machine
		// (measured: a spinning worker read 10.0 on ten cores where ps read 99), so without a table
		// it is scaled back up by the core count.
		const cpuOf = (row: PsRow | undefined, pid: number): number => {
			const metric = electronByPid.get(pid);
			if (!row) {
				return metric ? metric.cpu.percentCPUUsage * coreInfo.logical : 0;
			}
			const key = `${pid}:${row.command}`;
			times.set(key, row.time);
			const before = previous?.times.get(key);
			return before !== undefined && elapsed > 0 ? Math.max(0, ((row.time - before) / elapsed) * 100) : 0;
		};

		const rows: ProcessRow[] = [];
		const seen = new Set<number>();
		const add = (pid: number, depth: number, inherited?: { kind: ProcessKind; owner: string }): void => {
			if (seen.has(pid)) {
				return;
			}
			seen.add(pid);
			const row = ps?.get(pid);
			const metric = electronByPid.get(pid);
			const name = row ? baseName(row.command) : metric?.name ?? metric?.type ?? 'process';
			// The `ps` and `sysctl` this snapshot ran are not the application's work.
			if (row && row.ppid === mainPid && !metric && /^\(?(ps|sysctl)\)?$/.test(name)) {
				return;
			}
			let kind: ProcessKind = 'other';
			let label = name;
			let detail: string | undefined;
			let shown: boolean | undefined;
			let owner = inherited;
			if (pid === mainPid) {
				kind = 'main';
				label = 'Main process';
				detail = 'windows, pages, the chat host, MCP, git, terminals';
			} else if (metric) {
				const named = labels.get(pid);
				if (metric.type === 'GPU') {
					kind = 'gpu';
					label = 'GPU';
				} else if (metric.type === 'Utility' || metric.type === 'Zygote' || metric.type === 'Sandbox helper') {
					kind = 'service';
					label = metric.serviceName || metric.name || metric.type;
				} else if (named) {
					kind = named.kind;
					label = named.label;
					detail = named.detail;
					shown = named.shown;
				} else {
					kind = 'other';
					label = metric.name || metric.type;
				}
			} else if (shells.has(pid)) {
				const shell = shells.get(pid)!;
				kind = 'terminal';
				label = `Terminal: ${name}`;
				detail = shell.folder;
				owner = { kind: 'terminal', owner: label };
			} else if (agentNames.has(name)) {
				kind = 'agent';
				label = `Agent: ${name}`;
				owner = { kind: 'agent', owner: name };
			} else if (inherited) {
				kind = inherited.kind === 'agent' ? 'command' : inherited.kind === 'terminal' ? 'terminal' : 'command';
				detail = inherited.kind === 'agent' ? `run by ${inherited.owner}` : inherited.kind === 'terminal' ? 'in a terminal tab' : undefined;
			} else if (/^(zsh|bash|sh|fish|pwsh|nu)$/.test(name)) {
				kind = 'terminal';
				label = `Chat terminal: ${name}`;
				owner = { kind: 'terminal', owner: label };
			} else {
				kind = 'command';
			}
			const memory = metric ? metric.memory.workingSetSize : row?.rss ?? 0;
			rows.push({
				pid,
				depth,
				kind,
				label,
				detail,
				cpu: Math.round(cpuOf(row, pid) * 10) / 10,
				memory,
				priority: row?.pri,
				nice: row?.nice,
				qos: row && process.platform === 'darwin' ? qosOf(row.pri) : undefined,
				shown,
			});
			const kids = (children.get(pid) ?? []).slice().sort((a, b) => {
				// Electron's own helpers first, then what was started, each by process id.
				const ea = electronByPid.has(a) ? 0 : 1;
				const eb = electronByPid.has(b) ? 0 : 1;
				return ea - eb || a - b;
			});
			for (const child of kids) {
				add(child, depth + 1, owner);
			}
		};
		add(mainPid, 0);
		// Without a process table (Windows), or a helper whose parent is not main: Electron's own, flat.
		for (const metric of electron) {
			add(metric.pid, 1);
		}
		previous = { at, times };

		// The histogram records how long each tick of the sampling timer took, its own interval
		// included (an idle loop reads about 10 ms at a 10 ms resolution): the lag is what is over it.
		const lag = (ns: number): number => Math.max(0, Math.round((ns / 1e6 - loopResolutionMs) * 10) / 10);
		const mainLoop = { p50: lag(loop.percentile(50)), p99: lag(loop.percentile(99)), max: lag(loop.max) };
		loop.reset();
		const heap = process.memoryUsage();
		return {
			at,
			platform: process.platform,
			cores: coreInfo,
			rows,
			totals: {
				cpu: Math.round(rows.reduce((sum, row) => sum + row.cpu, 0) * 10) / 10,
				memory: rows.reduce((sum, row) => sum + row.memory, 0),
				processes: rows.length,
			},
			mainLoop,
			mainHeap: { used: Math.round(heap.heapUsed / 1024), total: Math.round(heap.heapTotal / 1024) },
			partial: !ps,
		};
	}

	/** A name for each renderer process: what its WebContents and frames are. */
	private labels(): Map<number, { kind: ProcessKind; label: string; detail?: string; shown?: boolean }> {
		const labels = new Map<number, { kind: ProcessKind; label: string; detail?: string; shown?: boolean }>();
		const put = (pid: number, entry: { kind: ProcessKind; label: string; detail?: string; shown?: boolean }): void => {
			if (!pid) {
				return;
			}
			const known = labels.get(pid);
			if (!known) {
				labels.set(pid, entry);
				return;
			}
			// Chromium puts pages of one site in one process: the row names them all.
			labels.set(pid, { ...known, label: `${known.label} + ${entry.label}`, shown: known.shown || entry.shown });
		};
		const tabs = new Map<number, { info: TabProcessInfo; devtools: boolean }>();
		const windows = this.windows();
		windows.forEach((window, index) => {
			for (const info of window.tabs()) {
				tabs.set(info.contentsId, { info, devtools: false });
				if (info.devtoolsId !== undefined) {
					tabs.set(info.devtoolsId, { info, devtools: true });
				}
			}
			if (!window.contents.isDestroyed()) {
				put(window.contents.getOSProcessId(), { kind: 'workbench', label: windows.length > 1 ? `Workbench (window ${index + 1})` : 'Workbench', detail: 'the application window: dockview, editors, terminals' });
			}
		});
		for (const contents of webContents.getAllWebContents()) {
			if (contents.isDestroyed()) {
				continue;
			}
			const pid = contents.getOSProcessId();
			const tab = tabs.get(contents.id);
			const url = contents.getURL();
			if (tab) {
				const title = tab.info.title || tab.info.url || 'New Tab';
				if (tab.devtools) {
					put(pid, { kind: 'devtools', label: `DevTools: ${title}` });
				} else {
					const state = tab.info.fullscreen ? 'full screen' : tab.info.mini ? 'mini window' : tab.info.shown ? 'on screen' : 'behind';
					put(pid, { kind: 'page', label: title, detail: `${hostOf(tab.info.url)} · ${state}`, shown: tab.info.shown });
				}
			} else if (url.startsWith('data:')) {
				put(pid, { kind: 'other', label: 'Full-screen hint' });
			} else if (url.includes('mini.html')) {
				put(pid, { kind: 'workbench', label: 'Mini window bar' });
			}
			// Frames in processes of their own: the chat's page, a page's frames from other sites.
			for (const frame of contents.mainFrame.framesInSubtree) {
				if (frame === contents.mainFrame || frame.osProcessId === pid || !frame.osProcessId) {
					continue;
				}
				if (frame.url.startsWith('hoverdeck-chat:')) {
					put(frame.osProcessId, { kind: 'chat', label: 'Chat view', detail: 'the chat’s page (its host runs in main)' });
				} else {
					const owner = tab ? tab.info.title || hostOf(tab.info.url) : 'the application';
					put(frame.osProcessId, { kind: 'frame', label: `Frame: ${hostOf(frame.url) || frame.url.slice(0, 40)}`, detail: `inside ${owner}` });
				}
			}
		}
		return labels;
	}
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return '';
	}
}

/** `app:metrics`, from the application's own frame only. */
export function registerMetricsIpc(metrics: Metrics, allowed: (event: IpcMainInvokeEvent) => boolean): void {
	ipcMain.handle(Channel.Metrics, (event) => (allowed(event) ? metrics.snapshot() : Promise.reject(new Error('Not allowed.'))));
}
