// Terminal tabs: a shell in a pseudo-terminal per tab, drawn by xterm in the renderer. The
// PTY layer is the extension's own (`src/terminal/terminalHost.ts`, a leaf with no `vscode`):
// batching, flow control measured in UTF-16 units, the environment scrubbed, the shell chosen
// the way the editor's terminal chooses it.
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import { clipboard, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, ipcMain, type WebContents } from 'electron';
import { Channel, type TabId, type TerminalCreated } from '../shared/api';
import { defaultLoader, maxWrite, resolveShell, scrubEnv, setTerminalHostDefaults, TerminalHost, type TerminalSession } from '../../../src/terminal/terminalHost';
import { createScreenModel } from '../../../src/terminal/screenModel';

// The chat's own terminals (its Terminal tab, the strip's terminal tabs) are the extension's
// `new TerminalHost()`, which looks for node-pty staged beside the module — `out/main/vendor`
// here, which does not exist. Given this loader, they use `node_modules` as these tabs do, and
// the screen model reads through `@xterm/headless` (installed at xterm's exact version).
setTerminalHostDefaults({ loader: defaultLoader, screens: createScreenModel });

const idPattern = /^[A-Za-z0-9_-]{1,64}$/;

/** A folder to start in: the one asked for when it is a folder, else the home folder. */
function startFolder(cwd: string | undefined): string {
	if (cwd && isAbsolute(cwd)) {
		try {
			if (statSync(cwd).isDirectory()) {
				return cwd;
			}
		} catch {
			// Gone or unreadable: the home folder below.
		}
	}
	return homedir();
}

/**
 * One PTY host for every window: a shell outlives its window's `Terminals` when its project moves
 * to another window (`release` / `take`), and a host per window would end it with the window.
 */
const sharedHost = new TerminalHost(defaultLoader, false);

/** Which window's terminals a tab's shell belongs to now: its output goes there. */
const routes = new Map<TabId, Terminals>();

/** A shell on its way from one window to another; nothing to read in it. */
export interface MovingTerminal {
	readonly id: TabId;
}

interface Entry {
	readonly session: TerminalSession;
	readonly folder: string;
	readonly name: string;
}

export class Terminals {
	private readonly sessions = new Map<TabId, Entry>();
	/** Shells handed over by another window, attached by the next `create` of their tab with a replay. */
	private readonly adopted = new Set<TabId>();

	constructor(
		private readonly window: BrowserWindow,
		private readonly isAppFrame: (url: string) => boolean,
	) {}

	owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		const frame = event.senderFrame;
		return !this.window.isDestroyed() && event.sender === this.window.webContents && !!frame && frame.parent === null && this.isAppFrame(frame.url);
	}

	private send(channel: string, payload: unknown): void {
		if (!this.window.isDestroyed()) {
			this.window.webContents.send(channel, payload);
		}
	}

	/** The shells of this window's terminal tabs: process id, tab and the folder they started in. */
	describe(): Array<{ readonly pid: number; readonly id: TabId; readonly folder: string }> {
		const list: Array<{ pid: number; id: TabId; folder: string }> = [];
		for (const [id, entry] of this.sessions) {
			const pid = entry.session.pid;
			if (pid) {
				list.push({ pid, id, folder: entry.folder });
			}
		}
		return list;
	}

	/**
	 * Starts the shell of tab `id`. A shell another window handed over for this tab is attached
	 * instead, as it is, with what it last wrote (`replay`): the panel draws it and goes on.
	 */
	create(id: TabId, cols: number, rows: number, cwd: string | undefined): TerminalCreated {
		const kept = this.sessions.get(id);
		if (kept && this.adopted.delete(id) && !kept.session.disposed) {
			// The view that owed acknowledgements is gone with the other window.
			kept.session.resetAck();
			kept.session.resize(cols, rows);
			return { name: kept.name, cwd: kept.folder, replay: kept.session.replay() };
		}
		this.adopted.delete(id);
		kept?.session.dispose();
		this.sessions.delete(id);
		const shell = resolveShell(process.platform, process.env, {});
		const folder = startFolder(cwd);
		try {
			const session = sharedHost.create({
				file: shell.file,
				args: shell.args,
				cwd: folder,
				env: scrubEnv(process.env, { TERM_PROGRAM: 'HoverDeck' }),
				cols,
				rows,
				onData: (data, seq) => (routes.get(id) ?? this).send(Channel.TerminalData, { id, data, seq }),
				onExit: (code) => {
					const owner = routes.get(id) ?? this;
					if (owner.sessions.get(id)?.session === session) {
						owner.sessions.delete(id);
						owner.adopted.delete(id);
						routes.delete(id);
					}
					owner.send(Channel.TerminalExit, { id, code });
				},
			});
			this.sessions.set(id, { session, folder, name: shell.name });
			routes.set(id, this);
			return { name: shell.name, cwd: folder };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	/** The shell of tab `id` out of this window, running, for another window to `take`. */
	release(id: TabId): MovingTerminal | undefined {
		const entry = this.sessions.get(id);
		if (!entry || entry.session.disposed || entry.session.exited) {
			return undefined;
		}
		this.sessions.delete(id);
		this.adopted.delete(id);
		return { id, ...entry } as MovingTerminal;
	}

	/** A shell another window released; the next `create` of its tab here attaches to it. */
	take(moving: MovingTerminal): void {
		const entry = moving as MovingTerminal & Entry;
		this.sessions.get(entry.id)?.session.dispose();
		this.sessions.set(entry.id, { session: entry.session, folder: entry.folder, name: entry.name });
		this.adopted.add(entry.id);
		routes.set(entry.id, this);
	}

	input(id: TabId, data: string): void {
		this.sessions.get(id)?.session.write(data);
	}

	resize(id: TabId, cols: number, rows: number): void {
		this.sessions.get(id)?.session.resize(cols, rows);
	}

	ack(id: TabId, size: number): void {
		this.sessions.get(id)?.session.ack(size);
	}

	close(id: TabId): void {
		this.sessions.get(id)?.session.dispose();
		this.sessions.delete(id);
		this.adopted.delete(id);
		if (routes.get(id) === this) {
			routes.delete(id);
		}
	}

	/** Every shell of the window: its renderer reloaded or went, and their tabs with it. */
	closeAll(): void {
		for (const id of [...this.sessions.keys()]) {
			this.close(id);
		}
	}

	dispose(): void {
		this.closeAll();
	}
}

/** The IPC surface, registered once; each message is routed to its window's terminals. */
export function registerTerminalIpc(terminalsFor: (sender: WebContents) => Terminals | undefined): void {
	const route = (event: IpcMainEvent | IpcMainInvokeEvent, id: unknown): [Terminals, TabId] | undefined => {
		const terminals = terminalsFor(event.sender);
		return terminals && terminals.owns(event) && typeof id === 'string' && idPattern.test(id) ? [terminals, id] : undefined;
	};
	const size = (value: unknown, max: number): number | undefined =>
		typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max ? value : undefined;
	ipcMain.handle(Channel.TerminalCreate, (event, id: unknown, cols: unknown, rows: unknown, cwd: unknown) => {
		const target = route(event, id);
		const c = size(cols, 500);
		const r = size(rows, 200);
		if (!target || !c || !r || (cwd !== undefined && typeof cwd !== 'string')) {
			return { error: 'Not allowed.' };
		}
		return target[0].create(target[1], c, r, cwd);
	});
	ipcMain.on(Channel.TerminalInput, (event, id: unknown, data: unknown) => {
		const target = route(event, id);
		if (target && typeof data === 'string' && data.length <= maxWrite) {
			target[0].input(target[1], data);
		}
	});
	ipcMain.on(Channel.TerminalResize, (event, id: unknown, cols: unknown, rows: unknown) => {
		const target = route(event, id);
		const c = size(cols, 500);
		const r = size(rows, 200);
		if (target && c && r) {
			target[0].resize(target[1], c, r);
		}
	});
	ipcMain.on(Channel.TerminalAck, (event, id: unknown, units: unknown) => {
		const target = route(event, id);
		if (target && typeof units === 'number' && Number.isFinite(units) && units > 0) {
			target[0].ack(target[1], units);
		}
	});
	ipcMain.on(Channel.TerminalClose, (event, id: unknown) => {
		const target = route(event, id);
		target?.[0].close(target[1]);
	});
	// The system clipboard, as text, for the application's own renderer: a terminal copies
	// its selection and pastes through it. The renderer's session grants no clipboard access.
	const fromApp = (event: IpcMainEvent | IpcMainInvokeEvent): boolean => !!terminalsFor(event.sender)?.owns(event);
	ipcMain.handle(Channel.ClipboardRead, (event) => (fromApp(event) ? clipboard.readText() : ''));
	ipcMain.on(Channel.ClipboardWrite, (event, text: unknown) => {
		if (fromApp(event) && typeof text === 'string' && text.length <= 10_000_000) {
			clipboard.writeText(text);
		}
	});
}
