// The bytes of a file in the open folder, for the viewers: an image's `<img>`, a video's
// `<video>`, the PDF viewer's frame, a spreadsheet read by a worker. Served under
// `hoverdeck-file://<token>/<path>`:
//
// - the token is random and belongs to one window's folder; a new folder gets a new one, so
//   an address handed out before stops working;
// - the path is resolved by the window's `Workspace`, so it stays inside the folder by its real
//   path, as every other read does;
// - the scheme is registered on the default session only. Browser tabs use their own
//   (`persist:browser`), so no web page can reach it, whatever address it tries.
//
// Range requests are answered (a video seeks with them). A document that could run script
// if a frame were pointed at it (HTML, SVG, XML) is sent with a sandboxing CSP; the viewers
// show SVG through `<img>`, where script never runs anyway.
import { randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { Readable } from 'node:stream';
import { protocol } from 'electron';

export const fileScheme = 'hoverdeck-file';

/** What a token stands for: the path of a file inside one window's folder, or nothing. */
export type Resolver = (rel: string) => Promise<string | undefined>;

const resolvers = new Map<string, Resolver>();

export function mintToken(resolve: Resolver): string {
	const token = randomBytes(16).toString('hex');
	resolvers.set(token, resolve);
	return token;
}

export function retireToken(token: string | undefined): void {
	if (token) {
		resolvers.delete(token);
	}
}

export function fileUrl(token: string, rel: string): string {
	return `${fileScheme}://${token}/${rel.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`;
}

const types: Record<string, string> = {
	'.png': 'image/png',
	'.apng': 'image/apng',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.jfif': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.avif': 'image/avif',
	'.bmp': 'image/bmp',
	'.ico': 'image/x-icon',
	'.svg': 'image/svg+xml',
	'.pdf': 'application/pdf',
	'.mp3': 'audio/mpeg',
	'.wav': 'audio/wav',
	'.ogg': 'audio/ogg',
	'.oga': 'audio/ogg',
	'.opus': 'audio/ogg',
	'.flac': 'audio/flac',
	'.m4a': 'audio/mp4',
	'.aac': 'audio/aac',
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.mov': 'video/quicktime',
	'.webm': 'video/webm',
	'.ogv': 'video/ogg',
	'.csv': 'text/csv; charset=utf-8',
	'.tsv': 'text/tab-separated-values; charset=utf-8',
	'.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
	'.xls': 'application/vnd.ms-excel',
	'.ods': 'application/vnd.oasis.opendocument.spreadsheet',
};

/** Anything a frame would run as a document. */
const scriptable = /^(?:text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml)/;

export function contentType(path: string): string {
	return types[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

/** `bytes=a-b`, `bytes=a-`, `bytes=-n`; one range only. */
export function parseRange(header: string | null, size: number): { start: number; end: number } | 'invalid' | undefined {
	if (!header) {
		return undefined;
	}
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match || (!match[1] && !match[2])) {
		return 'invalid';
	}
	let start: number;
	let end: number;
	if (!match[1]) {
		const suffix = Number(match[2]);
		start = Math.max(0, size - suffix);
		end = size - 1;
	} else {
		start = Number(match[1]);
		end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
	}
	return start > end || start >= size ? 'invalid' : { start, end };
}

/**
 * Registered once the app is ready. `allowedOrigins` are the renderer's own origins: a worker
 * there reads a spreadsheet with `fetch`, which is a cross-origin request to this scheme.
 */
export function serveFiles(allowedOrigins: readonly string[]): void {
	protocol.handle(fileScheme, async (request) => {
		const cors: Record<string, string> = {};
		const origin = request.headers.get('origin');
		if (origin && allowedOrigins.includes(origin)) {
			cors['Access-Control-Allow-Origin'] = origin;
			cors['Vary'] = 'Origin';
		}
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response('Not allowed', { status: 405, headers: cors });
		}
		const url = new URL(request.url);
		const resolve = resolvers.get(url.host);
		let rel: string;
		try {
			rel = url.pathname.split('/').filter(Boolean).map(decodeURIComponent).join('/');
		} catch {
			return new Response('Not found', { status: 404, headers: cors });
		}
		const path = resolve && rel ? await resolve(rel) : undefined;
		let size: number;
		try {
			const info = path ? await stat(path) : undefined;
			if (!info?.isFile()) {
				return new Response('Not found', { status: 404, headers: cors });
			}
			size = info.size;
		} catch {
			return new Response('Not found', { status: 404, headers: cors });
		}
		const type = contentType(path!);
		const headers: Record<string, string> = {
			...cors,
			'Content-Type': type,
			'Accept-Ranges': 'bytes',
			'Cache-Control': 'no-store',
			'X-Content-Type-Options': 'nosniff',
		};
		if (scriptable.test(type)) {
			headers['Content-Security-Policy'] = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox";
		}
		const range = parseRange(request.headers.get('range'), size);
		if (range === 'invalid') {
			return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } });
		}
		const start = range?.start ?? 0;
		const end = range?.end ?? size - 1;
		headers['Content-Length'] = String(size === 0 ? 0 : end - start + 1);
		if (range) {
			headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
		}
		const status = range ? 206 : 200;
		if (request.method === 'HEAD' || size === 0) {
			return new Response(null, { status, headers });
		}
		const body = Readable.toWeb(createReadStream(path!, { start, end })) as ReadableStream<Uint8Array>;
		return new Response(body, { status, headers });
	});
}
