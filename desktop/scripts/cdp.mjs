// Helpers for the scripted checks: start the built application with a loopback DevTools
// port and talk to its targets. Development only; nothing here ships.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
export const root = dirname(dirname(fileURLToPath(import.meta.url)));
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Starts the built application. `profile` is a profile folder to use (and leave in place) instead
 * of a fresh one: a check that restarts the application passes the same one twice. `layout`
 * `'classic'` (the default) starts a fresh profile with dockview's tab strips shown and the
 * sidebar on the Explorer, the surface the checks written before the tab sidebar drive;
 * `'sidebar'` starts it as a user gets it.
 */
export async function launch({ profile: given, layout = 'classic' } = {}) {
	const port = 9300 + Math.floor(Math.random() * 500);
	// A shell started from an Electron app's extension host inherits ELECTRON_RUN_AS_NODE=1,
	// and Electron then runs the main script as plain Node (see CLAUDE.md).
	const env = { ...process.env };
	delete env.ELECTRON_RUN_AS_NODE;
	delete env.ELECTRON_RENDERER_URL;
	// A profile of its own: the checks neither meet a running copy's single-instance lock
	// nor touch the real profile's cookies and permissions.
	const profile = given ?? mkdtempSync(join(tmpdir(), 'hoverdeck-check-'));
	env.HOVERDECK_USER_DATA = profile;
	// Keeps drawing while the window is behind others (see the switch in src/main/index.ts).
	env.HOVERDECK_CHECK = '1';
	env.HOVERDECK_LAYOUT = layout;
	const inspect = port + 500;
	const child = spawn(require('electron'), [`--inspect=127.0.0.1:${inspect}`, root, `--remote-debugging-port=${port}`], { stdio: ['ignore', 'ignore', 'pipe'], env });
	// The inspector announces itself on stderr; everything else there is passed through.
	child.stderr.on('data', (chunk) => {
		const text = String(chunk).split('\n').filter((line) => line && !/Debugger listening|For help, see|DevTools listening/.test(line)).join('\n');
		if (text) {
			process.stderr.write(`${text}\n`);
		}
	});
	const targets = async () => {
		try {
			return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
		} catch {
			return [];
		}
	};
	const waitFor = async (predicate, what, ms = 10_000) => {
		const end = Date.now() + ms;
		while (Date.now() < end) {
			const found = (await targets()).find(predicate);
			if (found) {
				return found;
			}
			await sleep(100);
		}
		throw new Error(`Timed out waiting for ${what}`);
	};
	let main;
	/** Evaluate in the main process (Node, CommonJS): `electron` is `process.mainModule.require('electron')`. */
	const mainEval = async (expression) => {
		if (!main) {
			let list = [];
			// An answer can be an empty list while the inspector starts, so every round waits.
			for (let i = 0; i < 150 && !list.length; i++) {
				try {
					list = await (await fetch(`http://127.0.0.1:${inspect}/json/list`)).json();
				} catch {
					// not listening yet
				}
				if (!list.length) {
					await sleep(100);
				}
			}
			if (!list.length) {
				throw new Error(`The main process inspector did not answer on port ${inspect}`);
			}
			main = await connect(list[0], { quiet: true });
		}
		return main.evaluate(expression);
	};
	// SIGTERM first, so a check that quits gracefully still can; then SIGKILL, because an
	// application with unsaved editors answers SIGTERM with a native question nobody presses.
	const close = () => {
		main?.close();
		const exited = new Promise((done) => (child.exitCode !== null || child.signalCode !== null ? done() : child.once('exit', done)));
		child.kill();
		const force = setTimeout(() => child.kill('SIGKILL'), 2000);
		return exited.then(() => {
			clearTimeout(force);
			if (!given) {
				setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
			}
		});
	};
	return { child, targets, waitFor, mainEval, close };
}

export async function connect(target, { quiet = false } = {}) {
	const ws = new WebSocket(target.webSocketDebuggerUrl);
	await new Promise((ok, fail) => {
		ws.onopen = ok;
		ws.onerror = fail;
	});
	let id = 0;
	const pending = new Map();
	const logs = [];
	ws.onmessage = (event) => {
		const msg = JSON.parse(event.data);
		if (msg.id && pending.has(msg.id)) {
			pending.get(msg.id)(msg);
			pending.delete(msg.id);
		} else if (msg.method === 'Runtime.consoleAPICalled') {
			logs.push(`console.${msg.params.type}: ${msg.params.args.map((a) => a.value ?? a.description).join(' ')}`);
		} else if (msg.method === 'Runtime.exceptionThrown') {
			logs.push(`exception: ${msg.params.exceptionDetails.exception?.description ?? msg.params.exceptionDetails.text}`);
		} else if (msg.method === 'Log.entryAdded') {
			logs.push(`log.${msg.params.entry.level}: ${msg.params.entry.text}`);
		}
	};
	const send = (method, params = {}) => new Promise((ok) => {
		pending.set(++id, ok);
		ws.send(JSON.stringify({ id, method, params }));
	});
	const evaluate = async (expression) => {
		const reply = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
		if (reply.result?.exceptionDetails) {
			throw new Error(reply.result.exceptionDetails.exception?.description ?? reply.result.exceptionDetails.text);
		}
		return reply.result?.result?.value;
	};
	if (!quiet) {
		await send('Runtime.enable');
		await send('Log.enable');
	}
	return { send, evaluate, logs, close: () => ws.close() };
}
