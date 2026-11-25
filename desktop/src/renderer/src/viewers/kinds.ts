// Which viewer shows a file, and whether a file opens in it or in the editor first. A file
// that is a picture, a document or a recording opens in its viewer; text that has a better
// view (Markdown, JSON, a CSV's table) opens as text or as that view, and either reaches the
// other (`Open Preview`, `Open in Editor`).

export type ViewerKind = 'image' | 'pdf' | 'audio' | 'video' | 'table' | 'sheet' | 'markdown' | 'json';

const byExtension: Record<string, ViewerKind> = {
	png: 'image',
	apng: 'image',
	jpg: 'image',
	jpeg: 'image',
	jfif: 'image',
	gif: 'image',
	webp: 'image',
	avif: 'image',
	bmp: 'image',
	ico: 'image',
	svg: 'image',
	pdf: 'pdf',
	mp3: 'audio',
	wav: 'audio',
	ogg: 'audio',
	oga: 'audio',
	opus: 'audio',
	flac: 'audio',
	m4a: 'audio',
	aac: 'audio',
	mp4: 'video',
	m4v: 'video',
	mov: 'video',
	webm: 'video',
	ogv: 'video',
	csv: 'table',
	tsv: 'table',
	tab: 'table',
	xlsx: 'sheet',
	xlsm: 'sheet',
	xls: 'sheet',
	ods: 'sheet',
	md: 'markdown',
	markdown: 'markdown',
	mdown: 'markdown',
	mkd: 'markdown',
	json: 'json',
	jsonc: 'json',
	geojson: 'json',
	webmanifest: 'json',
};

export function viewerKind(path: string): ViewerKind | undefined {
	const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase();
	const dot = name.lastIndexOf('.');
	return dot > 0 ? byExtension[name.slice(dot + 1)] : undefined;
}

/** Kinds that open in their viewer; the rest open as text, their view a step away. */
const viewFirst = new Set<ViewerKind>(['image', 'pdf', 'audio', 'video', 'table', 'sheet']);

export function opensInViewer(path: string): boolean {
	const kind = viewerKind(path);
	return !!kind && viewFirst.has(kind);
}

/** Kinds whose file is text the editor can open too. */
export function isTextKind(path: string): boolean {
	const kind = viewerKind(path);
	return kind === 'table' || kind === 'markdown' || kind === 'json' || path.toLowerCase().endsWith('.svg');
}

/** What `Open Preview` calls a file's view, in menus and tooltips. */
export function viewName(path: string): string {
	switch (viewerKind(path)) {
		case 'markdown':
			return 'Preview';
		case 'json':
			return 'Tree';
		case 'table':
			return 'Table';
		case 'image':
			return 'Image';
		default:
			return 'Viewer';
	}
}

export type OpenMode = 'editor' | 'viewer';

/**
 * Opens a file as text or in its viewer; set by the window (main.ts), used by viewers and
 * editors to reach each other without importing the window.
 */
let opener: ((path: string, mode?: OpenMode, toSide?: boolean) => void) | undefined;
export function setOpener(handler: (path: string, mode?: OpenMode, toSide?: boolean) => void): void {
	opener = handler;
}
export function openPath(path: string, mode?: OpenMode, toSide = false): void {
	opener?.(path, mode, toSide);
}

/** Opens an address in a browser tab; set by the window. */
let linkOpener: ((url: string) => void) | undefined;
export function setLinkOpener(handler: (url: string) => void): void {
	linkOpener = handler;
}
export function openLink(url: string): void {
	linkOpener?.(url);
}

/** A path relative to the folder, from a link written relative to a file's own folder. */
export function resolveRelative(from: string, target: string): string | undefined {
	if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
		return undefined;
	}
	const base = target.startsWith('/') ? [] : from.split('/').slice(0, -1);
	for (const part of target.split('/')) {
		if (part === '' || part === '.') {
			continue;
		}
		if (part === '..') {
			if (!base.length) {
				return undefined;
			}
			base.pop();
		} else {
			base.push(part);
		}
	}
	return base.length ? base.join('/') : undefined;
}

export function formatBytes(size: number): string {
	if (size < 1024) {
		return `${size} B`;
	}
	const units = ['KB', 'MB', 'GB'];
	let value = size / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}
