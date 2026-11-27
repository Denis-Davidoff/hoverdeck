// A terminal tab: xterm in the panel, the shell in main (`src/main/terminals.ts`). Output
// arrives with a running count and is acknowledged once xterm has drawn it, so a flood
// pauses the shell instead of filling memory. Keys, pastes and links follow the rules the
// extension's chat terminals already settled (`preview-src/terminal*.ts`).
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { TabId } from '../../shared/api';
import { terminalKeyAction, terminalPlatform } from '../../../../preview-src/terminalKeys';
import { sanitizePaste, splitInput, terminalPasteLimit } from '../../../../preview-src/terminalPaste';
import { linkableUrl } from '../../../../preview-src/terminalLinks';
import type { TabParams } from './iconTab';
import { notify } from './toasts';

export interface TerminalPanelParams {
	/** The folder to start in; the home folder when absent or gone. */
	readonly cwd?: string;
}

const live = new Map<TabId, TerminalPanel>();
/** Where a link clicked in a terminal opens: a browser tab of this application. */
let openLink: ((url: string) => void) | undefined;
export function setTerminalLinkHandler(handler: (url: string) => void): void {
	openLink = handler;
}

export function terminalPanel(id: TabId): TerminalPanel | undefined {
	return live.get(id);
}

window.hoverdeck.terminal.onData((output) => live.get(output.id)?.receive(output.data, output.seq));
window.hoverdeck.terminal.onExit((exit) => live.get(exit.id)?.exited(exit.code));

const platform = terminalPlatform(navigator.platform, navigator.userAgent);
/** Acknowledgements are sent in batches, not once per chunk. */
const ackEvery = 32 * 1024;
const ackDelayMs = 50;

/** VS Code's default terminal colours, dark and light. */
const darkTheme: ITheme = {
	background: '#1e1e1e', foreground: '#cccccc', cursor: '#cccccc', selectionBackground: '#264f78',
	black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510', blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
	brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543', brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
};
const lightTheme: ITheme = {
	background: '#ffffff', foreground: '#333333', cursor: '#333333', selectionBackground: '#add6ff',
	black: '#000000', red: '#cd3131', green: '#107c10', yellow: '#949800', blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
	brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00', brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
};
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
scheme.addEventListener('change', () => {
	for (const panel of live.values()) {
		panel.applyTheme();
	}
});

export class TerminalPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	/** Output that came while the shell was being started or attached. */
	private held: Array<{ data: string; seq: number }> | undefined;
	private readonly host = document.createElement('div');
	private readonly term: Terminal;
	private readonly fit = new FitAddon();
	private api: DockviewPanelApi | undefined;
	private params: TerminalPanelParams = {};
	/** The folder the shell started in, once it has. */
	private startedIn: string | undefined;
	private started = false;
	private running = false;
	private name = 'Terminal';
	private title = '';
	private size = '';
	private frame = 0;
	private owed = 0;
	private ackTimer = 0;
	private readonly observer = new ResizeObserver(() => this.scheduleFit());
	private readonly disposers: Array<() => void> = [];

	constructor(readonly id: TabId) {
		this.element.className = 'terminal';
		this.host.className = 'terminal-host';
		this.element.append(this.host);
		this.term = new Terminal({
			fontFamily: 'Menlo, Monaco, "SF Mono", Consolas, "DejaVu Sans Mono", monospace',
			fontSize: 13,
			scrollback: 5000,
			cursorBlink: true,
			allowProposedApi: false,
			// The shell's own Option+arrow word moves come from terminalKeys; Option as Meta
			// would take away the characters it types on a non-English layout.
			macOptionIsMeta: false,
			theme: scheme.matches ? darkTheme : lightTheme,
		});
		this.term.loadAddon(this.fit);
		// A click on an address opens it in a browser tab here, never in another program.
		this.term.loadAddon(new WebLinksAddon((event, uri) => {
			const url = linkableUrl(uri);
			if (url && (platform === 'mac' ? event.metaKey : event.ctrlKey)) {
				openLink?.(url);
			}
		}));
	}

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		this.params = params.params as TerminalPanelParams;
		live.set(this.id, this);
		this.term.open(this.host);
		this.term.attachCustomKeyEventHandler((event) => this.key(event));
		this.term.onData((data) => this.send(data));
		this.term.onTitleChange((title) => {
			this.title = title.trim();
			this.renderTitle();
		});
		// A paste through the Edit menu or the context menu arrives as a paste event: cleaned
		// the same way as Cmd+V, before xterm sees it.
		this.host.addEventListener('paste', (event) => {
			event.preventDefault();
			event.stopImmediatePropagation();
			this.paste(event.clipboardData?.getData('text/plain') ?? '');
		}, true);
		this.observer.observe(this.host);
		const visibility = params.api.onDidVisibilityChange(() => this.scheduleFit());
		// dockview activates a tab on pointerdown, before the panel is shown and before the
		// mouse's own default focus change; focusing there lost the keys about one time in
		// three. Focus on the next frame, once the panel is visible.
		const active = params.api.onDidActiveChange((event) => {
			if (event.isActive) {
				requestAnimationFrame(() => {
					if (params.api.isActive && params.api.isVisible) {
						this.focus();
					}
				});
			}
		});
		this.disposers.push(() => visibility.dispose(), () => active.dispose());
		this.setTab({ icon: 'terminal' });
		this.renderTitle();
		this.scheduleFit();
	}

	/** The folder the shell started in, else the one it was asked for. */
	get cwd(): string | undefined {
		return this.startedIn ?? this.params.cwd;
	}

	focus(): void {
		this.term.focus();
	}

	clear(): void {
		this.term.clearSelection();
		this.term.clear();
	}

	applyTheme(): void {
		this.term.options.theme = scheme.matches ? darkTheme : lightTheme;
	}

	/** Starts the shell once the panel has a size, so it starts at the right one. */
	private async start(): Promise<void> {
		this.started = true;
		// The size the PTY is made with; `size` from now on means "what the PTY has".
		this.size = `${this.term.cols}x${this.term.rows}`;
		// Output that arrives before the answer is held: for a shell attached from another window
		// it may already be in the replay.
		this.held = [];
		const created = await window.hoverdeck.terminal.create(this.id, this.term.cols, this.term.rows, this.params.cwd);
		const held = this.held;
		this.held = undefined;
		if (!live.has(this.id)) {
			window.hoverdeck.terminal.close(this.id);
			return;
		}
		if ('error' in created) {
			this.term.write(`\x1b[31m${created.error.replace(/[\x00-\x1f\x7f]/g, ' ')}\x1b[0m\r\n`);
			this.setTab({ icon: 'terminal', attention: true });
			return;
		}
		this.running = true;
		// A running shell whose project came from another window: what it wrote, then what came since.
		const after = created.replay?.seq ?? 0;
		if (created.replay?.data) {
			this.term.write(created.replay.data);
		}
		for (const output of held) {
			if (output.seq > after) {
				this.receive(output.data, output.seq);
			}
		}
		this.name = created.name;
		this.startedIn = created.cwd;
		this.renderTitle();
		this.setTab({ icon: 'terminal', attention: false });
		// The panel may have changed size while the shell started (the chat beside it laid out):
		// a resize then was not sent, and a PTY wider than xterm makes zsh's end-of-line mark (%)
		// and its padding wrap onto a line of their own at every prompt.
		this.scheduleFit();
	}

	receive(data: string, seq: number): void {
		if (this.held) {
			this.held.push({ data, seq });
			return;
		}
		this.term.write(data, () => {
			this.owed += data.length;
			if (this.owed >= ackEvery) {
				this.flushAck();
			} else if (!this.ackTimer) {
				this.ackTimer = window.setTimeout(() => this.flushAck(), ackDelayMs);
			}
		});
	}

	private flushAck(): void {
		clearTimeout(this.ackTimer);
		this.ackTimer = 0;
		if (this.owed > 0) {
			window.hoverdeck.terminal.ack(this.id, this.owed);
			this.owed = 0;
		}
	}

	exited(code: number | undefined): void {
		this.running = false;
		this.flushAck();
		const how = code === undefined ? 'ended' : `exited with code ${code}`;
		this.term.write(`\r\n\x1b[2m[The shell ${how}. Press Enter to start a new one.]\x1b[0m\r\n`);
		this.setTab({ icon: 'terminal', attention: code !== undefined && code !== 0 });
	}

	private send(data: string): void {
		if (!this.running) {
			// After the shell ended, Enter starts another; other keys go nowhere.
			if (this.started && data === '\r') {
				this.term.reset();
				void this.start();
			}
			return;
		}
		for (const slice of splitInput(data)) {
			window.hoverdeck.terminal.input(this.id, slice);
		}
	}

	private paste(text: string): void {
		if (!text) {
			return;
		}
		if (text.length > terminalPasteLimit) {
			notify('That is too much to paste into a terminal at once.', { level: 'warning', detail: `${text.length.toLocaleString()} characters; the limit is ${terminalPasteLimit.toLocaleString()}.` });
			return;
		}
		// No escape or control characters: an ESC[201~ inside the text would end the shell's
		// bracketed paste early, and the rest would run as typed commands.
		this.term.paste(sanitizePaste(text));
	}

	/** Which keys are xterm's, which are the application's, and which are copy and paste. */
	private key(event: KeyboardEvent): boolean {
		const action = terminalKeyAction(event, platform, this.term.hasSelection());
		switch (action.kind) {
			case 'xterm':
				return true;
			case 'passthrough':
				return false;
			case 'send':
				if (event.type === 'keydown') {
					event.preventDefault();
					this.send(action.data);
				}
				return false;
			case 'copy':
			case 'paste':
			case 'selectAll':
				// Done here, and stopped, so the Edit menu's own copy or paste does not run too.
				if (event.type === 'keydown') {
					event.preventDefault();
					event.stopPropagation();
					if (action.kind === 'copy') {
						const text = this.term.getSelection();
						if (text) {
							window.hoverdeck.clipboard.writeText(text);
						}
					} else if (action.kind === 'paste') {
						void window.hoverdeck.clipboard.readText().then((text) => this.paste(text));
					} else {
						this.term.selectAll();
					}
				}
				return false;
		}
	}

	private renderTitle(): void {
		// The title a program sets (OSC 0/2), else the shell's name.
		this.api?.setTitle(this.title || this.name);
	}

	private setTab(params: TabParams): void {
		this.api?.updateParameters(params as Record<string, unknown>);
	}

	private scheduleFit(): void {
		if (this.frame) {
			return;
		}
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			if (!this.api?.isVisible || this.host.clientWidth < 10 || this.host.clientHeight < 10) {
				return;
			}
			this.fit.fit();
			const size = `${this.term.cols}x${this.term.rows}`;
			if (!this.started) {
				void this.start();
			} else if (size !== this.size && this.running) {
				// Recorded only when sent: a change while the shell starts is caught up after it.
				window.hoverdeck.terminal.resize(this.id, this.term.cols, this.term.rows);
				this.size = size;
			}
		});
	}

	dispose(): void {
		cancelAnimationFrame(this.frame);
		clearTimeout(this.ackTimer);
		this.observer.disconnect();
		for (const dispose of this.disposers.splice(0)) {
			dispose();
		}
		live.delete(this.id);
		window.hoverdeck.terminal.close(this.id);
		this.term.dispose();
	}
}
