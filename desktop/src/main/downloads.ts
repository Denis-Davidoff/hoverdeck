// Downloads: saved straight into the Downloads folder under a name that does not overwrite
// anything, as Chrome does by default, and reported to the window whose tab started them.
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { app, shell, type DownloadItem, type Session, type WebContents } from 'electron';
import type { DownloadAction, DownloadState } from '../shared/api';

/**
 * Opening one of these runs it. "Open" on such a file shows it in its folder instead, so a
 * click on a download a page pushed is never the click that runs it.
 */
const runnable = new Set([
	'.app', '.command', '.tool', '.sh', '.bash', '.zsh', '.pkg', '.mpkg', '.terminal', '.scpt', '.applescript',
	'.workflow', '.jar', '.exe', '.bat', '.cmd', '.com', '.msi', '.ps1', '.vbs', '.js', '.jse', '.wsf', '.lnk',
	'.desktop', '.appimage', '.deb', '.rpm', '.run', '.py', '.pl', '.rb',
]);

function freePath(dir: string, name: string): string {
	const safe = basename(name).replace(/^\.+/, '') || 'download';
	const ext = extname(safe);
	const stem = ext ? safe.slice(0, -ext.length) : safe;
	let candidate = join(dir, safe);
	for (let n = 1; existsSync(candidate) && n < 1000; n++) {
		candidate = join(dir, `${stem} (${n})${ext}`);
	}
	return candidate;
}

interface Entry {
	readonly id: string;
	readonly item: DownloadItem;
	readonly report: (state: DownloadState) => void;
	path: string;
	lastSent: number;
}

export class Downloads {
	private readonly entries = new Map<string, Entry>();

	/** `reporterFor` names who hears about a download started by `contents`. */
	constructor(private readonly reporterFor: (contents: WebContents | undefined) => ((state: DownloadState) => void) | undefined) {}

	install(ses: Session): void {
		ses.on('will-download', (_event, item, contents) => this.start(item, contents));
	}

	private start(item: DownloadItem, contents: WebContents | undefined): void {
		const report = this.reporterFor(contents);
		if (!report) {
			item.cancel();
			return;
		}
		const path = freePath(app.getPath('downloads'), item.getFilename());
		item.setSavePath(path);
		const entry: Entry = { id: randomUUID(), item, report, path, lastSent: 0 };
		this.entries.set(entry.id, entry);
		item.on('updated', () => this.send(entry, false));
		item.once('done', () => this.send(entry, true));
		this.send(entry, true);
	}

	private send(entry: Entry, now: boolean): void {
		const time = Date.now();
		// Progress comes many times a second; four reports a second are enough to draw.
		if (!now && time - entry.lastSent < 250) {
			return;
		}
		entry.lastSent = time;
		const { item } = entry;
		const raw = item.getState();
		const state: DownloadState['state'] = raw === 'progressing' && item.isPaused() ? 'paused' : raw;
		entry.report({
			id: entry.id,
			filename: basename(item.getSavePath() || entry.path),
			received: item.getReceivedBytes(),
			total: item.getTotalBytes(),
			state,
		});
	}

	act(id: string, action: DownloadAction): void {
		const entry = this.entries.get(id);
		if (!entry) {
			return;
		}
		const path = entry.item.getSavePath() || entry.path;
		const done = entry.item.getState() === 'completed';
		switch (action) {
			case 'cancel':
				if (entry.item.getState() === 'progressing') {
					entry.item.cancel();
				}
				break;
			case 'show':
				if (done) {
					shell.showItemInFolder(path);
				}
				break;
			case 'open':
				if (done) {
					if (runnable.has(extname(path).toLowerCase())) {
						shell.showItemInFolder(path);
					} else {
						void shell.openPath(path);
					}
				}
				break;
			case 'dismiss':
				if (entry.item.getState() !== 'progressing') {
					this.entries.delete(id);
				}
				break;
		}
	}
}
