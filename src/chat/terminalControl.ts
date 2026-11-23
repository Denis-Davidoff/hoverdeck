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
