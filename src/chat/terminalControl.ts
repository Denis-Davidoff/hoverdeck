/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Who may type into a terminal right now: the user, or the agent of the conversation the
 * terminal is pinned to. Two writers on one shell interleave their bytes, and a pinned
 * agent must never fight the person at the keyboard, so:
 *
 * - **The user's typing closes the door for `typingQuietMs`.** Agent input in that window is
 *   refused with a message the model can act on (retry in a moment), and results carry
 *   `userTypedMsAgo` so it can tell the user is around.
 * - **The emergency stop** (`setAllowed(false)`) refuses all agent input until released. The
 *   pin stays: reading is not input.
 * - **The agent's own typing is marked** for `agentActiveMs`, which draws the "typing" dot.
 *
 * Agent input and user input go through different methods on purpose: only `userInput()`
 * feeds the gate, so the agent's own bytes never lock the agent out.
 *
 * A leaf: no `vscode`, no relative value import, an injectable clock, so `npm test` drives it.
 */

/** Agent input is refused for this long after the user last typed. */
export const typingQuietMs = 1500;
/** The "agent is typing" mark lasts this long after the agent's last input. */
export const agentActiveMs = 3000;
/** Output that arrives after this much quiet, while the terminal is not in front, marks it unread. */
export const unreadQuietMs = 2000;

export type AgentInputVerdict =
	| { readonly ok: true; readonly userTypedMsAgo?: number }
	| { readonly ok: false; readonly reason: 'paused' | 'user-typing'; readonly message: string; readonly retryAfterMs?: number; readonly userTypedMsAgo?: number };

export class AgentTypingGate {
	private _allowed = true;
	private _lastUserInput: number | undefined;
	private _lastAgentInput: number | undefined;
	private readonly _now: () => number;

	// A plain field, not a parameter property: Node strips types for `npm test` and refuses those (#49).
	constructor(now: () => number = Date.now) {
		this._now = now;
	}

	public get allowed(): boolean { return this._allowed; }

	public setAllowed(allowed: boolean): void { this._allowed = allowed; }

	/** The user typed (or pasted) into the terminal. */
	public userInput(): void { this._lastUserInput = this._now(); }

	/** Milliseconds since the user last typed here, or `undefined` if they have not (or not within a minute: not worth reporting). */
	public userTypedMsAgo(): number | undefined {
		if (this._lastUserInput === undefined) { return undefined; }
		const ago = Math.max(0, this._now() - this._lastUserInput);
		return ago > 60_000 ? undefined : ago;
	}

	/**
	 * May the agent type now? A `true` answer is not a reservation: the caller writes
	 * straight away and then calls `agentTyped()`.
	 */
	public checkAgentInput(): AgentInputVerdict {
		if (!this._allowed) {
			return { ok: false, reason: 'paused', message: 'The user paused agent control of this terminal. Do not type into it; ask the user to resume it.' };
		}
		const ago = this.userTypedMsAgo();
		if (ago !== undefined && ago < typingQuietMs) {
			return {
				ok: false, reason: 'user-typing', userTypedMsAgo: ago, retryAfterMs: typingQuietMs - ago,
				message: `The user is typing in this terminal right now (${ago} ms ago). Wait a couple of seconds, read the screen again, and retry if it is still what you want.`,
			};
		}
		return { ok: true, ...(ago !== undefined ? { userTypedMsAgo: ago } : {}) };
	}

	/** The agent's input was written: the "typing" mark starts. */
	public agentTyped(): void { this._lastAgentInput = this._now(); }

	/** Whether the agent typed within `agentActiveMs`. */
	public agentActive(): boolean {
		return this._lastAgentInput !== undefined && this._now() - this._lastAgentInput < agentActiveMs;
	}

	/** When the "typing" mark ends, for a timer that redraws the strip; `undefined` when it is off. */
	public agentActiveUntil(): number | undefined {
		return this.agentActive() ? this._lastAgentInput! + agentActiveMs : undefined;
	}
}

/**
 * The "unread" mark of a terminal that is not in front: output after at least
 * `unreadQuietMs` of quiet. A stream that never pauses marks it once, at its first
 * chunk after the last quiet spell, and a terminal the user is looking at is never
 * marked. Cleared by selecting the terminal.
 */
export class UnreadTracker {
	private _unread = false;
	private _lastOutput: number | undefined;
	private readonly _now: () => number;

	constructor(now: () => number = Date.now) {
		this._now = now;
	}

	public get unread(): boolean { return this._unread; }

	/** Output arrived. Returns whether the mark changed (the strip is to be redrawn). */
	public output(inFront: boolean): boolean {
		const now = this._now();
		const quiet = this._lastOutput === undefined || now - this._lastOutput >= unreadQuietMs;
		this._lastOutput = now;
		if (inFront || this._unread || !quiet) { return false; }
		this._unread = true;
		return true;
	}

	/** The terminal was looked at. Returns whether the mark was on. */
	public clear(): boolean {
		const was = this._unread;
		this._unread = false;
		return was;
	}
}

/** A busy spell ends after this much quiet: no output since the last chunk. */
export const finishQuietMs = 2500;
/** A spell shorter than this (an echo, a prompt redrawn) is not worth a sound. */
export const finishMinBusyMs = 1500;
/** What a process prints while it starts (a prompt, an agent CLI drawing itself) is not an operation. */
export const finishStartGraceMs = 4000;
/**
 * Output this soon after a keystroke without an Enter is its echo (or a prompt redrawing under
 * the typing) and opens no spell: typing a command slowly is not work, and a remote viewer
 * typing into a shared terminal must not make the editor say something finished.
 */
export const finishEchoMs = 1000;

/**
 * "The work in this terminal has finished", for the terminal finish sound. There is no
 * shell integration to say when a command ends (none is injected), so it is a heuristic:
 * a **busy spell** starts at an Enter (the user's, the agent's or a remote viewer's) or at
 * the first output after a quiet spell that is not the echo of typing (`finishEchoMs`), and ends once the terminal has been quiet for
 * `finishQuietMs`. A spell that lasted at least `finishMinBusyMs` (from its start to its
 * last output) is reported once. An agent's CLI works the same way: its spinner is output
 * while it thinks, and it goes quiet when it waits for the user. Output in the first
 * `finishStartGraceMs` after a process starts opens no spell. Whether the sound plays
 * (tab out of sight, setting on) is the view's decision, not this one's.
 *
 * A leaf with injectable clock and timers, so `npm test` drives it.
 */
export class FinishTracker {
	private _start: number | undefined;
	private _last: number | undefined;
	private _startedAt = Number.NEGATIVE_INFINITY;
	private _typedAt = Number.NEGATIVE_INFINITY;
	private _timer: unknown;
	private _listener: (() => void) | undefined;
	private readonly _now: () => number;
	private readonly _set: (fn: () => void, ms: number) => unknown;
	private readonly _clear: (handle: unknown) => void;

	constructor(now: () => number = Date.now,
		set: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
		clear: (handle: unknown) => void = handle => clearTimeout(handle as ReturnType<typeof setTimeout>)) {
		this._now = now; this._set = set; this._clear = clear;
	}

	/** Who hears that a spell finished (the tab, which tells its view). */
	public onFinish(listener: (() => void) | undefined): void { this._listener = listener; }

	/** A process (re)started: nothing it prints at once counts, and an old spell is forgotten. */
	public started(): void {
		this._reset();
		this._startedAt = this._now();
	}

	/**
	 * Input reached the process: an Enter opens a spell, timed from the key. Other keys only mark
	 * the output that follows as their echo (`finishEchoMs`).
	 */
	public input(data: string): void {
		const now = this._now();
		if (!/[\r\n]/.test(data)) { this._typedAt = now; return; }
		if (now - this._startedAt < finishStartGraceMs) { return; }
		if (this._start === undefined) { this._start = now; this._last = now; }
		this._arm();
	}

	/** Output arrived. */
	public output(): void {
		const now = this._now();
		if (now - this._startedAt < finishStartGraceMs) { return; }
		if (this._start === undefined) {
			// The echo of a keystroke opens nothing; a spell already open (a command running) takes it as output.
			if (now - this._typedAt < finishEchoMs) { return; }
			this._start = now;
		}
		this._last = now;
		this._arm();
	}

	/** The process ended or the tab is gone: no sound for a spell nobody can finish. */
	public stop(): void { this._reset(); }

	private _arm(): void {
		if (this._timer !== undefined) { this._clear(this._timer); }
		this._timer = this._set(() => this._quiet(), finishQuietMs);
	}

	private _quiet(): void {
		this._timer = undefined;
		const start = this._start, last = this._last;
		this._start = undefined; this._last = undefined;
		if (start === undefined || last === undefined) { return; }
		if (last - start >= finishMinBusyMs) { this._listener?.(); }
	}

	private _reset(): void {
		if (this._timer !== undefined) { this._clear(this._timer); }
		this._timer = undefined; this._start = undefined; this._last = undefined;
	}
}

/** A look at the shell this long after an Enter or output: long enough for the job to have the terminal, or for the prompt to be back. */
export const activityLookMs = 250;
/** Output that keeps coming asks for a look at most this often. */
export const activityGapMs = 1000;
/** A command is looked at again this often while it says nothing: a safety net, its end normally prints a prompt. */
export const activityPollMs = 5000;
/** A shell that has answered before may fail to this many times in a row before it is judged by its output. */
export const activityMissLimit = 3;
/** Without a way to ask: output has to keep coming this long before it is work, so a redraw is not. */
export const activityMinMs = 700;
/** Without a way to ask: this much quiet ends it. An agent's CLI animates while it works and is still when it waits. */
export const activityQuietMs = 2000;

/** Whether a job of the shell has the terminal; `undefined` where that cannot be told. */
export type ActivityProbe = () => Promise<boolean | undefined>;

/**
 * "Something is running in this terminal", which animates its tab. Two ways to know:
 *
 * - **A shell is asked** (`probe`, the terminal's foreground process group): exact, a silent
 *   `sleep` included. Asked only after an Enter or output, and every `activityPollMs` while a
 *   command runs, so a shell at its prompt costs nothing. A first yes is confirmed by a second
 *   look, or every `ls` and prompt helper would flash the tab.
 * - **An agent's own CLI has the terminal for as long as it lives**, so it is given no probe and
 *   judged by its output: it animates while it works and is still while it waits for the user.
 *   A shell that cannot be asked (Windows) falls back to the same rule.
 *
 * A leaf with injectable clock and timers, so `npm test` drives it.
 */
export class ActivityTracker {
	private _active = false;
	private _running = false;
	private _probe: ActivityProbe | undefined;
	/** Bumped by every start and stop: the answer to an older question is ignored. */
	private _token = 0;
	private _timer: unknown;
	private _timerAt = 0;
	private _asking = false;
	private _askAgain = false;
	private _askedAt = Number.NEGATIVE_INFINITY;
	private _suspected = false;
	/** Whether this shell has ever answered, and how often in a row it has not since. */
	private _answered = false;
	private _misses = 0;
	private _burstStart: number | undefined;
	private _lastOutput = Number.NEGATIVE_INFINITY;
	private _typedAt = Number.NEGATIVE_INFINITY;
	private _listener: (() => void) | undefined;
	private readonly _now: () => number;
	private readonly _set: (fn: () => void, ms: number) => unknown;
	private readonly _clear: (handle: unknown) => void;

	constructor(now: () => number = Date.now,
		set: (fn: () => void, ms: number) => unknown = (fn, ms) => setTimeout(fn, ms),
		clear: (handle: unknown) => void = handle => clearTimeout(handle as ReturnType<typeof setTimeout>)) {
		this._now = now; this._set = set; this._clear = clear;
	}

	public get active(): boolean { return this._active; }

	/** Who hears that `active` changed. Not called by `stop`, whose caller redraws anyway. */
	public onChange(listener: (() => void) | undefined): void { this._listener = listener; }

	/** A process runs in the terminal now; `probe` only for a shell. */
	public started(probe?: ActivityProbe): void {
		this.stop();
		this._running = true;
		this._probe = probe;
		if (probe) { this._look(activityLookMs); }
	}

	/** The process ended, or the tab is gone. */
	public stop(): void {
		this._token++;
		this._cancel();
		this._running = false;
		this._active = false;
		this._probe = undefined;
		this._asking = false; this._askAgain = false; this._suspected = false;
		this._answered = false; this._misses = 0;
		this._askedAt = Number.NEGATIVE_INFINITY;
		this._burstStart = undefined;
		this._lastOutput = Number.NEGATIVE_INFINITY;
		this._typedAt = Number.NEGATIVE_INFINITY;
	}

	/** Input reached the process, whoever typed it. */
	public input(data: string): void {
		if (!this._running) { return; }
		const enter = /[\r\n]/.test(data);
		this._typedAt = enter ? Number.NEGATIVE_INFINITY : this._now();
		if (enter && this._probe) { this._look(activityLookMs); }
	}

	/** Output arrived. */
	public output(): void {
		if (!this._running) { return; }
		const now = this._now();
		if (this._probe) {
			this._look(Math.max(activityLookMs, this._askedAt + activityGapMs - now));
			return;
		}
		// The echo of typing is not work; work already going on takes it as output.
		if (!this._active && now - this._typedAt < finishEchoMs) { this._burstStart = undefined; return; }
		if (this._burstStart === undefined || now - this._lastOutput >= activityQuietMs) { this._burstStart = now; }
		this._lastOutput = now;
		if (now - this._burstStart >= activityMinMs) { this._become(true); }
		if (this._active) { this._endWhenQuiet(); }
	}

	private _endWhenQuiet(): void {
		this._cancel();
		this._timer = this._set(() => { this._timer = undefined; this._burstStart = undefined; this._become(false); }, activityQuietMs);
	}

	/** Asks in `ms`, or sooner if a sooner look is already due. */
	private _look(ms: number): void {
		if (this._asking) { this._askAgain = true; return; }
		const at = this._now() + ms;
		if (this._timer !== undefined) {
			if (this._timerAt <= at) { return; }
			this._cancel();
		}
		this._timerAt = at;
		this._timer = this._set(() => { this._timer = undefined; void this._ask(); }, ms);
	}

	private async _ask(): Promise<void> {
		const probe = this._probe, token = this._token;
		if (!probe) { return; }
		this._asking = true;
		this._askedAt = this._now();
		let busy: boolean | undefined;
		try { busy = await probe(); } catch { busy = undefined; }
		if (token !== this._token) { return; }
		this._asking = false;
		const again = this._askAgain;
		this._askAgain = false;
		if (busy === undefined && this._answered && ++this._misses < activityMissLimit) {
			// One `ps` that failed or timed out on a busy machine says nothing about the command: what is shown stays.
			this._look(activityGapMs);
			return;
		}
		if (busy === undefined) {
			// It cannot be asked here: judged by its output from now on.
			this._probe = undefined;
			if (this._active) { this._endWhenQuiet(); }
			return;
		}
		this._answered = true;
		this._misses = 0;
		const sure = busy && (this._active || this._suspected);
		this._suspected = busy && !sure;
		if (this._suspected) { this._look(activityLookMs); }
		else if (again) { this._look(activityGapMs); }
		else if (busy) { this._look(activityPollMs); }
		this._become(sure);
	}

	private _become(active: boolean): void {
		if (this._active === active) { return; }
		this._active = active;
		this._listener?.();
	}

	private _cancel(): void {
		if (this._timer !== undefined) { this._clear(this._timer); }
		this._timer = undefined;
	}
}
