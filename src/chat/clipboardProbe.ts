// What the system clipboard holds, for the Paste badge under the message box: text (which the
// host reads itself through `env.clipboard`), a link, an image, or files copied from disk.
// `env.clipboard` is text-only, so everything else is asked of the OS through a short helper
// process; the badge's question is cheap (the formats and the file paths, nothing decoded) and
// is asked again only when the text changed, the view asked for a fresh look (focus, a copy)
// or the last answer is old (`ClipboardProber`). The image itself is read only for the hover
// card (scaled down there) and for a paste.
//
// Leaf module: node built-ins only, so `npm test` loads it. The pasteboard name in argv on
// macOS is for tests, which must never touch the user's clipboard.

import { execFile } from 'node:child_process';
import * as path from 'node:path';

/** What the OS says the clipboard holds, beside the text the host reads itself. */
export interface ClipboardProbe {
	/** The OS's own names for the formats, at most 64 (`public.png`, `CF_DIB`, `image/png`). */
	readonly formats: readonly string[];
	/** Absolute paths of files and folders copied from disk. */
	readonly files: readonly string[];
	/** Whether an image can be read from it. */
	readonly image: boolean;
}

export interface ClipboardImage {
	readonly width: number;
	readonly height: number;
	/** PNG, base64. */
	readonly base64: string;
}

/** At most this many paths are read. */
const maxPaths = 200;

/** macOS: the formats, the file URLs and whether an `NSImage` can be made, without decoding it. */
const macProbe = `ObjC.import('AppKit');
function run(argv) {
	var pb = argv.length ? $.NSPasteboard.pasteboardWithName(argv[0]) : $.NSPasteboard.generalPasteboard;
	var formats = [], files = [];
	var t = pb.types;
	if (t && !t.isNil()) { for (var i = 0; i < t.count && i < 64; i++) { formats.push(ObjC.unwrap(t.objectAtIndex(i))); } }
	var opts = $.NSDictionary.dictionaryWithObjectForKey(true, $.NSPasteboardURLReadingFileURLsOnlyKey);
	var urls = pb.readObjectsForClassesOptions($([$.NSURL]), opts);
	if (urls && !urls.isNil()) { for (var j = 0; j < urls.count && j < ${maxPaths}; j++) { files.push(ObjC.unwrap(urls.objectAtIndex(j).path)); } }
	return JSON.stringify({ formats: formats, files: files, image: !!$.NSImage.canInitWithPasteboard(pb) });
}`;

/**
 * macOS: the image as PNG, scaled so its longer side is at most argv[1] pixels (0: as it is).
 * A PNG already on the pasteboard is handed over as it is when no scaling is asked.
 */
const macImage = `ObjC.import('AppKit');
function run(argv) {
	var pb = argv.length > 1 && argv[1] ? $.NSPasteboard.pasteboardWithName(argv[1]) : $.NSPasteboard.generalPasteboard;
	var side = Number(argv[0]) || 0;
	var img = $.NSImage.alloc.initWithPasteboard(pb);
	if (!img || img.isNil()) { return '{}'; }
	var reps = img.representations;
	if (!reps || reps.isNil() || !reps.count) { return '{}'; }
	var first = reps.objectAtIndex(0);
	var w = Number(first.pixelsWide), h = Number(first.pixelsHigh);
	if (!(w > 0 && h > 0)) { var size = img.size; w = Math.round(size.width); h = Math.round(size.height); }
	if (!(w > 0 && h > 0)) { return '{}'; }
	var png;
	var scale = side > 0 ? Math.min(1, side / Math.max(w, h)) : 1;
	var raw = scale === 1 ? pb.dataForType('public.png') : null;
	if (raw && !raw.isNil()) { png = raw; }
	else {
		var tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
		var rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(null, tw, th, 8, 4, true, false, $.NSCalibratedRGBColorSpace, 0, 0);
		$.NSGraphicsContext.saveGraphicsState;
		$.NSGraphicsContext.setCurrentContext($.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep));
		img.drawInRectFromRectOperationFraction($.NSMakeRect(0, 0, tw, th), $.NSZeroRect, $.NSCompositingOperationCopy, 1);
		$.NSGraphicsContext.restoreGraphicsState;
		png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
	}
	if (!png || png.isNil()) { return '{}'; }
	return JSON.stringify({ width: w, height: h, base64: ObjC.unwrap(png.base64EncodedStringWithOptions(0)) });
}`;

/** Windows: the same three facts, through Windows Forms (which needs an STA thread). */
const windowsProbe = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; '
	+ '$c = [System.Windows.Forms.Clipboard]; $d = $c::GetDataObject(); '
	+ '$f = @(); if ($c::ContainsFileDropList()) { $f = @($c::GetFileDropList()) }; '
	+ '@{ formats = @(if ($d) { $d.GetFormats() | Select-Object -First 64 } else { @() }); files = $f; image = $c::ContainsImage() } | ConvertTo-Json -Compress';

/** Windows: the image as PNG, scaled to a longer side of at most `$env:AIB_SIDE` (0: as it is). */
const windowsImage = '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; '
	+ '$i = [System.Windows.Forms.Clipboard]::GetImage(); if (-not $i) { "{}"; exit }; '
	+ '$side = [int]$env:AIB_SIDE; $s = 1.0; if ($side -gt 0) { $s = [Math]::Min(1.0, $side / [Math]::Max($i.Width, $i.Height)) }; '
	+ '$b = New-Object System.Drawing.Bitmap($i, [int][Math]::Max(1, [Math]::Round($i.Width * $s)), [int][Math]::Max(1, [Math]::Round($i.Height * $s))); '
	+ '$m = New-Object System.IO.MemoryStream; $b.Save($m, [System.Drawing.Imaging.ImageFormat]::Png); '
	+ '@{ width = $i.Width; height = $i.Height; base64 = [Convert]::ToBase64String($m.ToArray()) } | ConvertTo-Json -Compress';

function run(file: string, args: readonly string[], timeoutMs: number, maxBuffer = 4 * 1024 * 1024, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
	return new Promise(resolve => {
		execFile(file, args, { timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'utf8', env }, (error, stdout) => {
			resolve(error ? undefined : stdout);
		});
	});
}

function runBuffer(file: string, args: readonly string[], timeoutMs: number, maxBuffer: number): Promise<Buffer | undefined> {
	return new Promise(resolve => {
		execFile(file, args, { timeout: timeoutMs, maxBuffer, windowsHide: true, encoding: 'buffer' }, (error, stdout) => {
			resolve(error ? undefined : stdout);
		});
	});
}

/** A helper's JSON, kept only where it has the shape asked for. */
export function readProbe(text: string | undefined): ClipboardProbe | undefined {
	if (!text) { return undefined; }
	let parsed: unknown;
	try { parsed = JSON.parse(text.trim()); } catch { return undefined; }
	if (!parsed || typeof parsed !== 'object') { return undefined; }
	const value = parsed as { formats?: unknown; files?: unknown; image?: unknown };
	const list = (x: unknown): unknown[] => Array.isArray(x) ? x : typeof x === 'string' ? [x] : [];
	const formats = list(value.formats).filter((f): f is string => typeof f === 'string' && f.length > 0 && f.length < 200).slice(0, 64);
	const files = list(value.files).filter((p): p is string => typeof p === 'string' && p.length > 0 && p.length < 4096 && !p.includes('\0') && path.isAbsolute(p)).slice(0, maxPaths);
	return { formats, files, image: value.image === true };
}

/** A helper's image JSON, refused unless it is a PNG of a sensible size. */
export function readImage(text: string | undefined): ClipboardImage | undefined {
	if (!text) { return undefined; }
	let parsed: unknown;
	try { parsed = JSON.parse(text.trim()); } catch { return undefined; }
	const value = parsed as { width?: unknown; height?: unknown; base64?: unknown } | null;
	const width = Number(value?.width), height = Number(value?.height);
	const base64 = value?.base64;
	if (!(Number.isInteger(width) && width > 0 && width < 100_000 && Number.isInteger(height) && height > 0 && height < 100_000)) { return undefined; }
	if (typeof base64 !== 'string' || !base64.startsWith('iVBORw0KGgo') || /[^A-Za-z0-9+/=]/.test(base64)) { return undefined; }
	return { width, height, base64 };
}

/** The formats of a Linux clipboard (`wl-paste --list-types`, xclip's `TARGETS`), one per line. */
export function linuxFormats(text: string | undefined): string[] {
	return (text ?? '').split(/\r?\n/).map(line => line.trim()).filter(line => line && line.length < 200).slice(0, 64);
}

/** What the OS clipboard holds besides text; `undefined` when it cannot be asked. */
export async function probeClipboard(timeoutMs = 3000, macPasteboard?: string): Promise<ClipboardProbe | undefined> {
	switch (process.platform) {
		case 'darwin':
			return readProbe(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macProbe, ...(macPasteboard ? [macPasteboard] : [])], timeoutMs));
		case 'win32':
			return readProbe(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', windowsProbe], timeoutMs));
		default: {
			const wayland = !!process.env.WAYLAND_DISPLAY;
			const out = wayland ? await run('wl-paste', ['--list-types'], timeoutMs) : await run('xclip', ['-selection', 'clipboard', '-t', 'TARGETS', '-o'], timeoutMs);
			if (out === undefined) { return undefined; }
			const formats = linuxFormats(out);
			let files: string[] = [];
			if (formats.includes('text/uri-list')) {
				const list = wayland
					? await run('wl-paste', ['--no-newline', '--type', 'text/uri-list'], timeoutMs)
					: await run('xclip', ['-selection', 'clipboard', '-t', 'text/uri-list', '-o'], timeoutMs);
				files = pathsFromUriList(list ?? '');
			}
			// Only PNG: that is the one type `readClipboardImage` reads here, so a JPEG-only clipboard offered a paste that failed.
			return { formats, files, image: formats.includes('image/png') };
		}
	}
}

/** `text/uri-list`: `file://` URIs of this machine as paths (as `clipboardFilePaths` reads them). */
function pathsFromUriList(text: string): string[] {
	const paths: string[] = [];
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line || line.startsWith('#')) { continue; }
		let url: URL;
		try { url = new URL(line); } catch { continue; }
		if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) { continue; }
		let decoded: string;
		try { decoded = decodeURIComponent(url.pathname); } catch { continue; }
		if (decoded.includes('\0') || !path.isAbsolute(decoded)) { continue; }
		paths.push(decoded);
		if (paths.length >= maxPaths) { break; }
	}
	return paths;
}

/** The largest image a paste reads: what a pasted file may be (`pastedFileLimit`), as base64. */
const maxImageBase64 = Math.ceil(64 * 1024 * 1024 / 3) * 4;

/**
 * The clipboard's image as PNG: scaled to a longer side of `side` pixels for a preview (macOS and
 * Windows; Linux hands the PNG as it is, so a preview there is refused past 4 MB), whole for a paste.
 */
export async function readClipboardImage(side = 0, timeoutMs = 8000, macPasteboard?: string): Promise<ClipboardImage | undefined> {
	const buffer = side > 0 ? 8 * 1024 * 1024 : maxImageBase64 + 4096;
	switch (process.platform) {
		case 'darwin':
			return readImage(await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', macImage, String(side), ...(macPasteboard ? [macPasteboard] : [])], timeoutMs, buffer));
		case 'win32':
			return readImage(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-Command', windowsImage], timeoutMs, buffer, { ...process.env, AIB_SIDE: String(side) }));
		default: {
			const limit = side > 0 ? 4 * 1024 * 1024 : 64 * 1024 * 1024;
			const data = process.env.WAYLAND_DISPLAY
				? await runBuffer('wl-paste', ['--type', 'image/png'], timeoutMs, limit)
				: await runBuffer('xclip', ['-selection', 'clipboard', '-t', 'image/png', '-o'], timeoutMs, limit);
			const size = data ? pngSize(data) : undefined;
			return data && size ? { ...size, base64: data.toString('base64') } : undefined;
		}
	}
}

/** A PNG's width and height from its IHDR chunk; `undefined` for anything that is not a PNG. */
export function pngSize(data: Buffer): { width: number; height: number } | undefined {
	if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.toString('latin1', 12, 16) !== 'IHDR') { return undefined; }
	const width = data.readUInt32BE(16), height = data.readUInt32BE(20);
	return width > 0 && height > 0 ? { width, height } : undefined;
}

/** What the Paste badge offers, by what it would paste. */
export type ClipboardKind = 'text' | 'link' | 'image' | 'files';

export interface ClipboardSummary {
	readonly kind: ClipboardKind;
	/** The badge's words: "Paste image", "Paste 3 files". */
	readonly label: string;
	/** One line for the hover card: "1 240 characters · 31 lines", "report.pdf". */
	readonly detail?: string;
	/** The files' names, at most eight (a folder's ends in `/`). */
	readonly names?: readonly string[];
	/** How many files and folders, when `kind` is `files`. */
	readonly count?: number;
}

/** A single http(s) address and nothing else, which is a link rather than text. */
export function isLink(text: string): boolean {
	const t = text.trim();
	if (!t || t.length > 4000 || /\s/.test(t)) { return false; }
	try {
		const url = new URL(t);
		return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.hostname;
	} catch {
		return false;
	}
}

/**
 * What the badge says, from the text and what the OS reported, or nothing to paste:
 * files copied from disk first (a Finder copy also carries the file's name as text and its icon
 * as an image); then an image when there is no text, or the text is only its address (a browser's
 * "Copy image"); then a link or text. Text beside an image (a spreadsheet's cells and a picture of
 * them) is text. Formats nothing here can paste (a design tool's own) show no badge: a button that
 * does nothing on a press is worse than none. `folders` names the paths that are folders.
 */
export function summarizeClipboard(text: string, probe: ClipboardProbe | undefined, folders: ReadonlySet<string> = new Set(), textLimit = 1_000_000): ClipboardSummary | undefined {
	const hasText = !!text.trim() && text.length <= textLimit;
	if (probe?.files.length) {
		const count = probe.files.length;
		const names = probe.files.slice(0, 8).map(p => `${path.basename(p) || p}${folders.has(p) ? '/' : ''}`);
		const shownFolders = probe.files.filter(p => folders.has(p)).length;
		const what = shownFolders === count ? 'folder' : shownFolders === 0 ? 'file' : 'item';
		const label = count === 1 ? `Paste ${what}` : `Paste ${count} ${what}s`;
		return { kind: 'files', label, count, names, detail: count === 1 ? names[0] : `${names.slice(0, 3).join(', ')}${count > 3 ? `, +${count - 3}` : ''}` };
	}
	if (probe?.image && (!hasText || isLink(text))) {
		return { kind: 'image', label: 'Paste image' };
	}
	if (!hasText) { return undefined; }
	if (isLink(text)) {
		let host = '';
		try { host = new URL(text.trim()).hostname; } catch { /* Checked by isLink. */ }
		return { kind: 'link', label: 'Paste link', detail: host };
	}
	const lines = text.split(/\r\n|\r|\n/).length;
	const chars = Array.from(text).length;
	return { kind: 'text', label: 'Paste text', detail: `${chars.toLocaleString('en-US')} character${chars === 1 ? '' : 's'}${lines > 1 ? ` · ${lines.toLocaleString('en-US')} lines` : ''}` };
}

/**
 * Asks the OS only when it is worth it. A poll that finds the same text as last time reuses the
 * answer until it is `refreshMs` old; a fresh look (the window or the box got focus, a copy) asks
 * again once `freshMs` has passed; one question at a time, whoever asks. Windows starts
 * PowerShell for every question, so it is asked less often there.
 */
export class ClipboardProber {
	private _last: { text: string; at: number; probe: ClipboardProbe | undefined } | undefined;
	private _inflight: Promise<ClipboardProbe | undefined> | undefined;

	private readonly _probe: () => Promise<ClipboardProbe | undefined>;
	private readonly _now: () => number;
	private readonly _refreshMs: number;
	private readonly _freshMs: number;

	// No parameter properties: `npm test` loads this module with type stripping only (#49).
	constructor(
		probe: () => Promise<ClipboardProbe | undefined> = () => probeClipboard(),
		now: () => number = Date.now,
		refreshMs = process.platform === 'win32' ? 30_000 : 8_000,
		freshMs = process.platform === 'win32' ? 3_000 : 1_000,
	) {
		this._probe = probe;
		this._now = now;
		this._refreshMs = refreshMs;
		this._freshMs = freshMs;
	}

	async get(text: string, fresh = false): Promise<ClipboardProbe | undefined> {
		const last = this._last;
		if (last && last.text === text && this._now() - last.at < (fresh ? this._freshMs : this._refreshMs)) { return last.probe; }
		if (!this._inflight) {
			this._inflight = this._probe().catch(() => undefined).finally(() => { this._inflight = undefined; });
		}
		const probe = await this._inflight;
		this._last = { text, at: this._now(), probe };
		return probe;
	}

	/** Forgets the answer, so the next question asks the OS (after a paste changed nothing, a probe is still cheap). */
	forget(): void { this._last = undefined; }
}
