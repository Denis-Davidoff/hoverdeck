// A small log of what happens to the application's processes and the machine's power state, so
// that a window found frozen after a night can be explained afterwards: which process went, why,
// and when the machine slept and woke. `userData/logs/hoverdeck.log`, rotated past 1 MB into
// `hoverdeck.1.log`. Never an address or a page's title: a WebContents is named by its kind and id.
import { app, powerMonitor, type WebContents } from 'electron';
import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';

const maxBytes = 1024 * 1024;
let queue: Promise<void> = Promise.resolve();

function file(): string {
	return join(app.getPath('userData'), 'logs', 'hoverdeck.log');
}

/** Appends one line, after the ones before it; never throws. */
export function logEvent(line: string): void {
	const text = `${new Date().toISOString()} ${line}\n`;
	queue = queue
		.then(async () => {
			const path = file();
			await mkdir(join(path, '..'), { recursive: true });
			const size = await stat(path).then((s) => s.size, () => 0);
			if (size > maxBytes) {
				await rename(path, path.replace(/\.log$/, '.1.log')).catch(() => {});
			}
			await appendFile(path, text, { mode: 0o600 });
		})
		.catch(() => {});
}

/** A WebContents named without anything a page chose. */
export function describeContents(contents: WebContents | undefined): string {
	if (!contents || contents.isDestroyed()) {
		return 'contents(gone)';
	}
	let scheme = '';
	try {
		scheme = new URL(contents.getURL()).protocol.replace(':', '');
	} catch {
		scheme = '?';
	}
	return `contents#${contents.id} ${contents.getType()} ${scheme}`;
}

/** Process ends and power changes, for the whole application. */
export function startDiagnosticsLog(): void {
	logEvent(`start ${app.getName()} ${app.getVersion()} electron ${process.versions.electron} pid ${process.pid}`);
	app.on('render-process-gone', (_event, contents, details) => {
		logEvent(`renderer gone ${describeContents(contents)} reason=${details.reason} exitCode=${details.exitCode}`);
	});
	app.on('child-process-gone', (_event, details) => {
		logEvent(`child gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}${details.serviceName ? ` service=${details.serviceName}` : ''}`);
	});
	for (const name of ['suspend', 'resume', 'lock-screen', 'unlock-screen', 'shutdown'] as const) {
		powerMonitor.on(name as 'suspend', () => logEvent(`power ${name}`));
	}
	app.on('before-quit', () => logEvent('quit'));
}
