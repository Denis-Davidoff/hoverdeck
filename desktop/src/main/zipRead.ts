// A zip reader for the archive inside a CRX: stored and deflated entries, read from the
// central directory, every name checked before it can become a path. Zip64, encryption and
// symbolic links are refused rather than half supported.
//
// A leaf: node built-ins only, under `npm test`.
import { crc32, inflateRawSync } from 'node:zlib';

export interface ZipEntry {
	/** The entry's path inside the archive, `/`-separated, never absolute or leading out. */
	readonly name: string;
	readonly directory: boolean;
	/** Unix permission bits, when the archive recorded them. */
	readonly mode?: number;
	readonly data: () => Buffer;
}

export interface ZipLimits {
	readonly maxEntries: number;
	readonly maxTotal: number;
}

export class ZipError extends Error {}

const defaultLimits: ZipLimits = { maxEntries: 20_000, maxTotal: 512 * 1024 * 1024 };

/** Whether `name` may be written under a folder: relative, no `..`, no backslash, no drive. */
export function safeEntryName(name: string): boolean {
	if (!name || name.length > 1024 || name.includes('\\') || name.includes('\0') || name.startsWith('/') || /^[A-Za-z]:/.test(name)) {
		return false;
	}
	const parts = name.replace(/\/$/, '').split('/');
	return parts.every((part) => part !== '' && part !== '.' && part !== '..');
}

export function readZip(zip: Buffer, limits: ZipLimits = defaultLimits): ZipEntry[] {
	const end = findEnd(zip);
	const count = zip.readUInt16LE(end + 10);
	const size = zip.readUInt32LE(end + 12);
	const offset = zip.readUInt32LE(end + 16);
	if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
		throw new ZipError('Zip64 archives are not supported.');
	}
	if (count > limits.maxEntries) {
		throw new ZipError('The archive has too many entries.');
	}
	if (offset + size > end) {
		throw new ZipError('The archive is malformed.');
	}
	const entries: ZipEntry[] = [];
	const seen = new Set<string>();
	let total = 0;
	let at = offset;
	for (let i = 0; i < count; i++) {
		if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) {
			throw new ZipError('The archive is malformed.');
		}
		const madeBy = zip.readUInt16LE(at + 4) >> 8;
		const flags = zip.readUInt16LE(at + 8);
		const method = zip.readUInt16LE(at + 10);
		const crc = zip.readUInt32LE(at + 16);
		const compressed = zip.readUInt32LE(at + 20);
		const uncompressed = zip.readUInt32LE(at + 24);
		const nameLength = zip.readUInt16LE(at + 28);
		const extraLength = zip.readUInt16LE(at + 30);
		const commentLength = zip.readUInt16LE(at + 32);
		const external = zip.readUInt32LE(at + 38);
		const local = zip.readUInt32LE(at + 42);
		const name = zip.subarray(at + 46, at + 46 + nameLength).toString(flags & 0x800 ? 'utf8' : 'latin1');
		at += 46 + nameLength + extraLength + commentLength;

		if (flags & 1) {
			throw new ZipError('Encrypted archives are not supported.');
		}
		if (!safeEntryName(name)) {
			throw new ZipError(`The archive holds an unsafe path: ${JSON.stringify(name.slice(0, 120))}.`);
		}
		const key = name.replace(/\/$/, '').toLowerCase();
		if (seen.has(key)) {
			throw new ZipError(`The archive holds ${JSON.stringify(name.slice(0, 120))} twice.`);
		}
		seen.add(key);
		const mode = madeBy === 3 ? (external >>> 16) & 0o177777 : undefined;
		if (mode !== undefined && (mode & 0o170000) === 0o120000) {
			throw new ZipError('The archive holds a symbolic link.');
		}
		const directory = name.endsWith('/');
		total += uncompressed;
		if (total > limits.maxTotal) {
			throw new ZipError('The archive unpacks to too much data.');
		}
		if (method !== 0 && method !== 8) {
			throw new ZipError(`Compression method ${method} is not supported.`);
		}
		if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) {
			throw new ZipError('The archive is malformed.');
		}
		const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
		if (start + compressed > zip.length) {
			throw new ZipError('The archive is malformed.');
		}
		entries.push({
			name: name.replace(/\/$/, ''),
			directory,
			mode: mode === undefined ? undefined : mode & 0o777,
			data: () => {
				const raw = zip.subarray(start, start + compressed);
				const data = method === 0 ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(uncompressed, 1) });
				if (data.length !== uncompressed || (crc32(data) >>> 0) !== crc) {
					throw new ZipError(`${name} is damaged in the archive.`);
				}
				return data;
			},
		});
	}
	return entries;
}

/** The end-of-central-directory record, searched from the end past a comment of up to 64 KB. */
function findEnd(zip: Buffer): number {
	const stop = Math.max(0, zip.length - 22 - 0xffff);
	for (let at = zip.length - 22; at >= stop; at--) {
		if (zip.readUInt32LE(at) === 0x06054b50) {
			return at;
		}
	}
	throw new ZipError('Not a zip archive.');
}
