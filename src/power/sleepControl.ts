import { connect, type Socket } from 'node:net';
import { fork } from 'node:child_process';
import { mkdirSync, chmodSync, lstatSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { validSleepChoice, type SleepChoice, type SleepState } from './sleepProtocol';

/** Window-local selection; only the boolean vote crosses the process boundary. */
export class SleepControl {
	public state: SleepState = { mode: 'off', active: false };
	private socket?: Socket;
	private timer: ReturnType<typeof setInterval>;
	private retry?: ReturnType<typeof setTimeout>;
	private disposed = false;
	private wanted = false;
	/** What was last sent to the daemon: `false`, `true` or `display`. */
	private vote = 'false';
	private osActive = false;
	private connecting = false;
	private endpoint = '';
	private armedAt = 0;
	/**
	 * `working(tabId)`: whether that tab still works — or, with no id, any tab of the window.
	 * `displayOn`: the "keep the display on" preference, read at every update — it is one for every
	 * window, and the daemon keeps the display on while any window votes for it, so a window must
	 * not go on voting with a value another window has since changed.
	 */
	constructor(private readonly working: (tabId?: string) => boolean, private readonly changed: () => void, private readonly unavailable?: string,
		private readonly displayOn?: () => boolean) {
		this.timer = setInterval(() => this.update(), 1000);
	}
	public choose(choice: SleepChoice): void {
		if (!validSleepChoice(choice)) { return; }
		this.armedAt = Date.now();
		this.state = { mode: choice.mode, active: false, ...this.kept(),
			...(choice.mode === 'timer' ? { minutes: choice.minutes, until: Date.now() + choice.minutes * 60000 } : {}),
			...(choice.mode === 'agents' ? (choice.scope === 'tab' ? { scope: 'tab' as const, tabId: choice.tabId } : { scope: 'window' as const }) : {}) };
		const sent = this.vote;
		this.update();
		// Sent even when the vote is unchanged (a changed one `update` has just sent): a refusal from
		// the OS sticks in the daemon until a window votes again, so choosing again is what retries it.
		if (this.vote === sent) { this.socket?.write(`${this.vote}\n`); }
		this.changed();
	}
	/** Keep the display on too while the computer is held awake; for a control made without `displayOn`, whose read would overrule it. */
	public setDisplay(enabled: boolean): void {
		this.state.display = enabled || undefined;
		this.update();
		this.changed();
	}
	/** The preferences a new choice, or a hold running out, leaves as they were. */
	private kept(): Partial<SleepState> {
		return { ...(this.state.automatic ? { automatic: true } : {}), ...(this.state.display ? { display: true } : {}) };
	}
	public setAutomatic(enabled: boolean): void {
		this.state.automatic = enabled;
		this.update();
		this.changed();
	}
	/** A new remote viewer renews the timer, without shortening an existing hold. */
	public connected(minutes: number): void {
		if (minutes === 0 || this.state.mode === 'forever') { return; }
		if (minutes === -1) { this.choose({ mode: 'forever' }); return; }
		if (!validSleepChoice({ mode: 'timer', minutes })) { return; }
		if (this.state.mode === 'timer' && this.state.until! >= Date.now() + minutes * 60000) { return; }
		this.choose({ mode: 'timer', minutes });
	}
	public update(): void {
		if (this.disposed) { return; }
		const before = JSON.stringify(this.state);
		if (this.displayOn) { this.state.display = this.displayOn() || undefined; }
		if ((this.state.mode === 'timer' && Date.now() >= this.state.until!) ||
			(this.state.mode === 'agents' && !this.working(this.state.scope === 'tab' ? this.state.tabId : undefined) && Date.now() - this.armedAt > 500)) {
			this.state = { mode: 'off', active: false, ...this.kept() };
		}
		const automaticActive = this.state.automatic === true && this.working();
		if (this.state.automatic !== undefined) { this.state.automaticActive = automaticActive; }
		const wanted = this.state.mode !== 'off' || automaticActive;
		if (wanted && this.unavailable) { this.state.error = this.unavailable; }
		if (wanted && !this.unavailable && !this.socket && !this.connecting) { this.start(); }
		this.wanted = wanted;
		const vote = !wanted ? 'false' : this.state.display ? 'display' : 'true';
		if (vote !== this.vote) { this.vote = vote; this.socket?.write(`${vote}\n`); }
		this.state.active = wanted && this.osActive;
		if (!wanted) { this.state.error = undefined; }
		if (JSON.stringify(this.state) !== before) { this.changed(); }
	}
	private start(): void {
		this.connecting = true;
		try {
			const uid = process.platform === 'win32' ? userInfo().username.replace(/[^a-zA-Z0-9_-]/g, '_') : String(process.getuid!());
			const directory = join(tmpdir(), `ai-browser-wake-${uid}`);
			// v2: the vote can be `display`, which a v1 daemon (an older build still running) refuses.
			if (process.platform === 'win32') { this.endpoint = `\\\\.\\pipe\\ai-browser-wake-${uid}-v2`; }
			else { mkdirSync(directory, { recursive: true, mode: 0o700 });
				const info = lstatSync(directory);
				if (!info.isDirectory() || info.uid !== process.getuid!()) { throw new Error('Unsafe sleep coordinator directory.'); }
				chmodSync(directory, 0o700); this.endpoint = join(directory, 'v2.sock'); }
			this.open(true);
		} catch (err) { this.connecting = false; this.state.error = String(err); }
	}
	private open(launch: boolean): void {
		const socket = connect(this.endpoint);
		let buffer = '';
		socket.once('connect', () => {
			if (this.disposed) { socket.destroy(); return; }
			this.connecting = false; this.socket = socket;
			socket.write(`${this.vote}\n`);
		});
		socket.on('data', data => {
			buffer += String(data);
			let end: number;
			while ((end = buffer.indexOf('\n')) >= 0) {
				try {
					const response = JSON.parse(buffer.slice(0, end));
					this.osActive = response.active === true;
					this.state.error = this.wanted && typeof response.error === 'string' ? response.error : undefined;
					this.state.active = this.wanted && this.osActive;
					this.changed();
				} catch { /* incomplete/invalid response cannot claim an assertion */ }
				buffer = buffer.slice(end + 1);
			}
		});
		socket.once('error', (err: NodeJS.ErrnoException) => {
			if (this.disposed) { return; }
			if (launch && (err.code === 'ENOENT' || err.code === 'ECONNREFUSED')) {
				const child = fork(join(__dirname, 'sleepDaemon.js'), [this.endpoint], { detached: true, stdio: 'ignore', execArgv: [], env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
				child.on('error', failure => { this.state.error = failure.message; this.changed(); });
				child.unref();
				this.retry = setTimeout(() => { if (!this.disposed) { this.open(false); } }, 350);
			} else { this.connecting = false; this.state.error = err.message; this.changed(); }
		});
		socket.once('close', () => {
			if (this.socket === socket) { this.socket = undefined; this.osActive = false; this.state.active = false; this.changed(); }
		});
	}
	public dispose(): void {
		this.disposed = true;
		clearInterval(this.timer); clearTimeout(this.retry);
		this.socket?.destroy();
	}
}
