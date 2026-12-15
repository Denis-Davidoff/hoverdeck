/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The rules behind `browser_download`: whether an agent may save a file from a
 * page, where it goes, and what it is called. Leaf module, Node only (no
 * `vscode`), under test.
 *
 * The built-in browser has no download handler of its own — Electron's default
 * opens a save dialog for every download — so an agent clicking a download
 * link stopped on a dialog it cannot answer. The tool sets the download
 * behaviour over CDP for the length of one download instead, into a folder the
 * user chose (or a temporary one), and these rules decide the rest:
 * - `hoverdeck.downloads.agentDownloads`: deny / ask / allow;
 * - `hoverdeck.downloads.folder`: a fixed folder, or empty for a temporary
 *   folder per project under `~/.ai-browser`;
 * - the agent never names a path, only (optionally) a file name, which is
 *   reduced to one safe path segment.
 */

import { constants as fsConstants } from 'fs';
import * as fs from 'fs/promises';
import * as path from 'path';

export type DownloadPolicy = 'deny' | 'ask' | 'allow';

/** The setting as read; anything unreadable is the default, `ask`. */
export function readDownloadPolicy(value: unknown): DownloadPolicy {
	return value === 'deny' || value === 'allow' ? value : 'ask';
}

/** Longest file name written, in UTF-16 units — below every common file system's 255 bytes for ASCII. */
const maxNameLength = 180;

/** How long one download may take at most, and by default. */
export const maxDownloadTimeoutMs = 10 * 60_000;
export const defaultDownloadTimeoutMs = 120_000;

export function downloadTimeout(value: number | undefined): number {
	if (value === undefined || !Number.isFinite(value) || value <= 0) {
		return defaultDownloadTimeoutMs;
	}
	return Math.min(Math.max(Math.round(value), 1_000), maxDownloadTimeoutMs);
}

const windowsReserved = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/**
 * One safe path segment, or `undefined` when nothing usable is left.
 *
 * Whatever the page or the agent suggested is only a name: separators,
 * control characters and the characters Windows refuses become `_`, leading
 * dots and trailing dots or spaces go (no hidden file, no `..`), a reserved
 * Windows device name gets a `_` in front, and the length is capped with the
 * extension kept.
 */
export function safeFileName(raw: string | undefined): string | undefined {
	if (typeof raw !== 'string') {
		return undefined;
	}
	let name = raw.normalize('NFC')
		.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, '')
		.replace(/[/\\:*?"<>|]/g, '_')
		.trim()
		.replace(/^[.\s]+/, '')
		.replace(/[.\s]+$/, '');
	if (!name || /^_+$/.test(name)) {
		return undefined;
	}
	if (windowsReserved.test(name)) {
		name = `_${name}`;
	}
	if (name.length > maxNameLength) {
		const ext = path.extname(name);
		const keep = ext.length > 0 && ext.length <= 16 ? ext : '';
		// A cut inside a surrogate pair leaves half a character (#373).
		name = name.slice(0, maxNameLength - keep.length).replace(/[\ud800-\udbff]$/, '') + keep;
	}
	return name;
}

/** The last path segment of an address, decoded, as a file name candidate. */
export function nameFromUrl(address: string): string | undefined {
	try {
		const url = new URL(address);
		const last = url.pathname.split('/').filter(Boolean).pop();
		if (!last) {
			return undefined;
		}
		try { return decodeURIComponent(last); } catch { return last; }
	} catch {
		return undefined;
	}
}

/**
 * The file name a `Content-Disposition` header carries: `filename*` (RFC 5987,
 * UTF-8) first, then `filename`.
 */
export function nameFromContentDisposition(header: string | null | undefined): string | undefined {
	if (!header) {
		return undefined;
	}
	const extended = /filename\*\s*=\s*([^;]+)/i.exec(header);
	if (extended) {
		const value = extended[1].trim().replace(/^"(.*)"$/, '$1');
		const match = /^([\w-]+)'[^']*'(.*)$/.exec(value);
		if (match) {
			try { return decodeURIComponent(match[2]); } catch { /* fall through */ }
		}
	}
	const plain = /filename\s*=\s*("((?:[^"\\]|\\.)*)"|[^;]+)/i.exec(header);
	if (plain) {
		return (plain[2] !== undefined ? plain[2].replace(/\\(.)/g, '$1') : plain[1]).trim();
	}
	return undefined;
}

/**
 * The name the file is saved under: the agent's choice, else what the page
 * suggested, else the address, else `download`. A name the agent gave without
 * an extension keeps the suggested one, so `report` saves as `report.csv`.
 */
export function chooseDownloadName(requested: string | undefined, suggested: string | undefined, url: string | undefined): string {
	const fromPage = safeFileName(suggested) ?? (url ? safeFileName(nameFromUrl(url)) : undefined);
	const asked = safeFileName(requested);
	if (asked) {
		const ext = fromPage ? path.extname(fromPage) : '';
		return path.extname(asked) || !ext ? asked : asked + ext;
	}
	return fromPage ?? 'download';
}

/** `name.ext`, `name (1).ext`, `name (2).ext`, … */
export function numberedName(name: string, n: number): string {
	if (n === 0) {
		return name;
	}
	const ext = path.extname(name);
	const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
	return `${stem} (${n})${ext && ext !== name ? ext : ''}`;
}

/**
 * Moves a finished download from the staging folder to `folder`, under `name`
 * or the first free `name (n)`. Never replaces a file: the target is created
 * with a hard link (which fails on an existing name) and the staged file
 * removed afterwards; where links are not supported (FAT, some network
 * shares) the bytes are copied with `COPYFILE_EXCL` instead.
 */
export async function placeDownload(staged: string, folder: string, name: string): Promise<string> {
	for (let n = 0; n < 1000; n++) {
		const target = path.join(folder, numberedName(name, n));
		try {
			await fs.link(staged, target);
		} catch (error: any) {
			if (error?.code === 'EEXIST') {
				continue;
			}
			try {
				await fs.copyFile(staged, target, fsConstants.COPYFILE_EXCL);
			} catch (copyError: any) {
				if (copyError?.code === 'EEXIST') {
					continue;
				}
				throw copyError;
			}
		}
		await fs.rm(staged, { force: true });
		return target;
	}
	throw new Error(`Could not find a free name for "${name}" in ${folder}.`);
}

/**
 * The folder setting, resolved: `~` expanded, an absolute path kept, and
 * `undefined` for empty — which means "a temporary folder". A relative path is
 * refused: the setting is the user's (application scope), and nothing says
 * what it would be relative to.
 */
export function downloadFolderSetting(raw: unknown, home: string): string | undefined {
	if (typeof raw !== 'string' || !raw.trim()) {
		return undefined;
	}
	const value = raw.trim();
	const expanded = value === '~' || value.startsWith('~/') || value.startsWith('~\\') ? path.join(home, value.slice(1)) : value;
	if (!path.isAbsolute(expanded)) {
		throw new Error(`hoverdeck.downloads.folder must be an absolute path or start with ~ ("${value}" is neither). Leave it empty for a temporary folder.`);
	}
	return path.normalize(expanded);
}
