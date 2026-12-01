// Where on disk the files on the system clipboard live. A webview's paste event carries the
// bytes of a copied file and never its path, so a large file copied in Finder (Explorer,
// Nautilus) would be read whole and stored a second time. The host asks the OS clipboard for
// its file URLs instead, and a pasted file that matches one by name and size can be attached
// by its path. Leaf module: node built-ins only, so `npm test` loads it.

import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** At most this many paths are read from the clipboard. */
const maxPaths = 200;

/** macOS: the general pasteboard's file URLs, as a JSON array of paths. A pasteboard name in argv is for tests. */
const macScript = `ObjC.import('AppKit');
function run(argv) {
	var pb = argv.length ? $.NSPasteboard.pasteboardWithName(argv[0]) : $.NSPasteboard.generalPasteboard;
	var opts = $.NSDictionary.dictionaryWithObjectForKey(true, $.NSPasteboardURLReadingFileURLsOnlyKey);
	var urls = pb.readObjectsForClassesOptions($([$.NSURL]), opts);
	var out = [];
	if (urls) { for (var i = 0; i < urls.count && i < ${maxPaths}; i++) { out.push(ObjC.unwrap(urls.objectAtIndex(i).path)); } }
	return JSON.stringify(out);
}`;

/** Windows: the file drop list, one path per line, in UTF-8. */
const windowsScript = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; '
	+ '[System.Windows.Forms.Clipboard]::GetFileDropList() | ForEach-Object { $_ }';

function run(file: string, args: readonly string[], timeoutMs: number): Promise<string | undefined> {
	return new Promise(resolve => {
		execFile(file, args, { timeout: timeoutMs, maxBuffer: 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (error, stdout) => {
			resolve(error ? undefined : stdout);
		});
	});
}

/** `text/uri-list` (RFC 2483): comments skipped, `file://` URIs of this machine turned into paths. */
export function pathsFromUriList(text: string): string[] {
	const paths: string[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) { continue; }
		let url: URL;
		try { url = new URL(line); } catch { continue; }
		if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) { continue; }
		let decoded: string;
		try { decoded = decodeURIComponent(url.pathname); } catch { continue; }
		if (decoded.includes('\0')) { continue; }
		paths.push(decoded);
		if (paths.length >= maxPaths) { break; }
	}
	return paths;
}

/** Plain absolute paths out of whatever the platform tool printed; anything else is dropped. */
export function absolutePaths(list: readonly unknown[]): string[] {
	return list.filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096 && !p.includes('\0') && path.isAbsolute(p))
		.slice(0, maxPaths);
}

/** The absolute paths of the files on the system clipboard; empty when there are none or they cannot be read. */
export async function clipboardFilePaths(timeoutMs = 3000, macPasteboard?: string): Promise<string[]> {
	switch (process.platform) {
		case 'darwin': {
			const out = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macScript, ...(macPasteboard ? [macPasteboard] : [])], timeoutMs);
			if (!out) { return []; }
			try {
				const parsed = JSON.parse(out.trim());
				return Array.isArray(parsed) ? absolutePaths(parsed) : [];
			} catch {
				return [];
			}
		}
		case 'win32': {
			const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', windowsScript], timeoutMs);
			return out ? absolutePaths(out.split(/\r?\n/).map(line => line.trim())) : [];
		}
		default: {
			// Wayland first, then X11; GNOME and KDE both offer text/uri-list for copied files.
			const out = process.env.WAYLAND_DISPLAY
				? await run('wl-paste', ['--no-newline', '--type', 'text/uri-list'], timeoutMs)
				: undefined;
			const text = out ?? await run('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list', '-o'], timeoutMs);
			return text ? absolutePaths(pathsFromUriList(text)) : [];
		}
	}
}

export interface PastedFileFacts {
	readonly name: string;
	/** Negative when unknown: a paste that carried only the file's name. */
	readonly size: number;
}

export interface LocalCandidate {
	readonly path: string;
	/** Absent when the OS would not say: macOS keeps an app out of Documents, Desktop and Downloads until the user allows it. */
	readonly size?: number;
}

/**
 * Which clipboard file each pasted file is: the same name and the same size, and each candidate
 * used once. A name alone is not enough — a file renamed since it was copied, or two folders
 * holding `report.pdf` — so a pasted file that matches nothing, or matches more than one, has
 * no local copy and is attached as a file.
 */
export function matchPastedFiles(pasted: readonly PastedFileFacts[], candidates: readonly LocalCandidate[]): (string | undefined)[] {
	const used = new Set<string>();
	return pasted.map(file => {
		// Compared in NFC: macOS hands paths back decomposed (`e` + U+0301) while a browser may name the file composed.
		const name = file.name.normalize('NFC');
		const same = candidates.filter(c => !used.has(c.path) && (c.size === undefined || file.size < 0 || c.size === file.size)
			&& path.basename(c.path).normalize('NFC') === name);
		if (same.length !== 1) { return undefined; }
		used.add(same[0].path);
		return same[0].path;
	});
}

/**
 * The regular files among `paths`, with their sizes; a link is followed. A path the OS refuses to
 * look at (macOS privacy: Documents, Desktop, Downloads) is kept without a size; anything else
 * unreadable, gone or not a file is dropped.
 */
export async function localCandidates(paths: readonly string[]): Promise<LocalCandidate[]> {
	const found = await Promise.all(paths.map(async p => {
		try {
			const stat = await fs.promises.stat(p);
			return stat.isFile() ? { path: p, size: stat.size } : undefined;
		} catch (error) {
			// A file the OS keeps us out of is still where the clipboard says: it is matched by name alone.
			const code = (error as NodeJS.ErrnoException).code;
			return code === 'EPERM' || code === 'EACCES' ? { path: p } : undefined;
		}
	}));
	return found.filter((c): c is LocalCandidate => c !== undefined);
}
