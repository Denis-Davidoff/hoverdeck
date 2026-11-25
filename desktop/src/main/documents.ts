// Text for the editor: bytes from disk into a string and back, in the file's own encoding.
// The byte order mark decides when there is one; otherwise UTF-8 when the bytes are valid
// UTF-8, and Windows-1252 as a guess when they are not, or ISO-8859-1 where Windows-1252
// would lose a byte (it leaves 0x81, 0x8D, 0x8F and 0x90 undefined), so a guessed file
// saves back byte for byte. `lossy` says when a save would change bytes nobody edited.
import iconv from 'iconv-lite';
import { encodings, type Encoding } from '../shared/api';

/** Past this a file is not opened in the editor at all. */
export const editLimit = 50 * 1024 * 1024;

/** iconv-lite's name for each encoding. */
const iconvName: Record<Encoding, string> = {
	utf8: 'utf8',
	utf8bom: 'utf8',
	utf16le: 'utf16-le',
	utf16be: 'utf16-be',
	windows1252: 'windows-1252',
	iso88591: 'iso-8859-1',
	windows1251: 'windows-1251',
	koi8r: 'koi8-r',
	shiftjis: 'shift_jis',
	gbk: 'gbk',
	big5: 'big5',
	euckr: 'euc-kr',
};

export function isEncoding(value: unknown): value is Encoding {
	return typeof value === 'string' && (encodings as readonly string[]).includes(value);
}

function bomOf(bytes: Uint8Array): Encoding | undefined {
	if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
		return 'utf8bom';
	}
	if (bytes[0] === 0xff && bytes[1] === 0xfe) {
		return 'utf16le';
	}
	if (bytes[0] === 0xfe && bytes[1] === 0xff) {
		return 'utf16be';
	}
	return undefined;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true });

export type Decoded = { text: string; encoding: Encoding; guessed?: boolean; lossy?: boolean } | { binary: true };

function roundTrips(bytes: Buffer, text: string, encoding: Encoding): boolean {
	return encode(text, encoding).equals(bytes);
}

/** The text of `bytes`, in `wanted` when given, detected otherwise. */
export function decode(bytes: Buffer, wanted?: Encoding): Decoded {
	const bom = bomOf(bytes);
	const encoding = wanted ?? bom;
	if (encoding) {
		// iconv-lite takes the mark off for UTF-8 and UTF-16 by itself.
		const text = iconv.decode(bytes, iconvName[encoding]);
		return { text, encoding, ...(roundTrips(bytes, text, encoding) ? {} : { lossy: true }) };
	}
	// A NUL in the first 8 KB is the usual sign of a binary file (UTF-16 has its mark).
	if (bytes.subarray(0, 8192).includes(0)) {
		return { binary: true };
	}
	try {
		return { text: strictUtf8.decode(bytes), encoding: 'utf8' };
	} catch {
		const text = iconv.decode(bytes, iconvName.windows1252);
		return roundTrips(bytes, text, 'windows1252')
			? { text, encoding: 'windows1252', guessed: true }
			: { text: iconv.decode(bytes, iconvName.iso88591), encoding: 'iso88591', guessed: true };
	}
}

export function encode(text: string, encoding: Encoding): Buffer {
	const addBOM = encoding === 'utf8bom' || encoding === 'utf16le' || encoding === 'utf16be';
	return iconv.encode(text, iconvName[encoding], { addBOM });
}
