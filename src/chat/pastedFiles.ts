/** Bound the in-memory clipboard transfer, including files reported without a MIME type. */
export const pastedFileLimit = 64 * 1024 * 1024;

/** Above this, a pasted file that was copied from disk is offered as a link to it rather than a copy (`hoverdeck.chat.pastedFiles: ask`). */
export const pastedLinkThreshold = 1024 * 1024;

/** A size the way a file manager writes it: `812 B`, `4.2 KB`, `120 MB`, `1.5 GB` (powers of 1024). */
export function fileSizeText(bytes: number): string {
	if (!Number.isFinite(bytes) || bytes < 0) { return ''; }
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let value = bytes;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
	return unit === 0 ? `${value} B` : `${value < 10 ? value.toFixed(1).replace(/\.0$/, '') : Math.round(value)} ${units[unit]}`;
}

/**
 * A pasted file's badge label: its name, then its size — `report.pdf · 4.3 KB`. A badge keeps 120
 * characters (`attachmentToken`), so a long name is shortened in the middle, its extension kept,
 * rather than letting the cut take the size off the end.
 */
export function pastedFileLabel(name: string, bytes: number): string {
	const size = fileSizeText(bytes);
	if (!size) { return name; }
	const suffix = ` · ${size}`;
	const room = 120 - suffix.length;
	const points = Array.from(name);
	if (points.length <= room) { return name + suffix; }
	const dot = name.lastIndexOf('.');
	const extension = dot > 0 && name.length - dot <= 12 ? Array.from(name.slice(dot)) : [];
	const head = points.slice(0, Math.max(1, room - 1 - extension.length));
	return `${head.join('')}…${extension.join('')}${suffix}`;
}

export function pastedFileName(name: string): string {
	const leaf = name.split(/[\\/]/).pop() ?? '';
	const clean = leaf.replace(/[\x00-\x1f\x7f<>:"|?*]/g, '_').replace(/^\.+|[. ]+$/g, '');
	// Cut by code point: a UTF-16 slice can leave half of an emoji, and the
	// path handed to the agent then names a file that is not the one written.
	// And by bytes: a name is at most 255 bytes on most file systems, and the
	// host prefixes a 37-byte UUID, so 180 CJK characters (540 bytes) failed
	// with ENAMETOOLONG. The end is kept, extension included.
	const points = Array.from(clean).slice(-180);
	// `TextEncoder`, not `Buffer`: the webview imports this module too.
	const bytes = (text: string) => new TextEncoder().encode(text).length;
	while (points.length && bytes(points.join('')) > 200) {
		points.shift();
	}
	return points.join('') || 'pasted-file';
}

/** SVG and other formats stay files; only agent-supported raster formats are image input. */
export function pastedImageType(name: string, mime: string): string | undefined {
	const type = mime.toLowerCase();
	if (['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(type)) { return type; }
	if (type && type !== 'application/octet-stream') { return undefined; }
	return ({ png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' } as Record<string, string>)[name.split('.').pop()?.toLowerCase() ?? ''];
}
