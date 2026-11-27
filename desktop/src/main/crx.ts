// CRX3, the package format of the Chrome Web Store, read and verified without Chromium.
//
//   "Cr24" | version 3 (uint32 LE) | header size (uint32 LE) | CrxFileHeader (protobuf) | zip
//
//   message CrxFileHeader {
//     repeated AsymmetricKeyProof sha256_with_rsa   = 2;
//     repeated AsymmetricKeyProof sha256_with_ecdsa = 3;
//     optional bytes signed_header_data             = 10000;   // a SignedData
//   }
//   message AsymmetricKeyProof { optional bytes public_key = 1; optional bytes signature = 2; }
//   message SignedData         { optional bytes crx_id = 1; }   // sha256(public key)[0..16]
//
// Each signature covers "CRX3 SignedData\0" | uint32 LE length of signed_header_data |
// signed_header_data | the zip. The extension's id is the crx_id written with the letters a–p
// for the hex digits 0–f, and the one proof whose key hashes to that id must verify: that is
// what binds the package to the id the caller asked for. Chromium's own reader is
// components/crx_file/crx_verifier.cc.
//
// A leaf: node built-ins only, under `npm test`.
import { createHash, verify } from 'node:crypto';

export interface CrxPackage {
	/** The extension's id, as Chrome computes it. */
	readonly id: string;
	/** The developer key (SubjectPublicKeyInfo, DER) the id comes from. */
	readonly publicKey: Buffer;
	/** The zip archive inside. */
	readonly zip: Buffer;
}

export class CrxError extends Error {}

const magic = Buffer.from('Cr24', 'ascii');
const signedPrefix = Buffer.from('CRX3 SignedData\x00', 'binary');
/** A header larger than this is not a header (Chromium caps it lower still). */
const maxHeader = 1 << 20;

/** `sha256(key)[0..16]` with each hex digit 0–f written as a–p. */
export function extensionIdFromKey(publicKey: Buffer): string {
	return idFromBytes(createHash('sha256').update(publicKey).digest().subarray(0, 16));
}

function idFromBytes(bytes: Buffer): string {
	let id = '';
	for (const byte of bytes) {
		id += String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15));
	}
	return id;
}

export function isExtensionId(value: unknown): value is string {
	return typeof value === 'string' && /^[a-p]{32}$/.test(value);
}

/** Reads and verifies a CRX3 file; throws `CrxError` for anything it will not vouch for. */
export function parseCrx(file: Buffer, expectedId?: string): CrxPackage {
	if (file.length < 12 || !file.subarray(0, 4).equals(magic)) {
		throw new CrxError('Not a CRX file.');
	}
	const version = file.readUInt32LE(4);
	if (version !== 3) {
		throw new CrxError(`CRX version ${version} is not supported (only CRX3).`);
	}
	const headerSize = file.readUInt32LE(8);
	if (headerSize > maxHeader || 12 + headerSize > file.length) {
		throw new CrxError('The CRX header is malformed.');
	}
	const header = file.subarray(12, 12 + headerSize);
	const zip = file.subarray(12 + headerSize);

	const proofs: { key: Buffer; signature: Buffer; kind: 'rsa' | 'ecdsa' }[] = [];
	let signedData: Buffer | undefined;
	for (const field of readFields(header)) {
		if ((field.number === 2 || field.number === 3) && field.bytes) {
			let key: Buffer | undefined;
			let signature: Buffer | undefined;
			for (const inner of readFields(field.bytes)) {
				if (inner.number === 1 && inner.bytes) key = inner.bytes;
				if (inner.number === 2 && inner.bytes) signature = inner.bytes;
			}
			if (key && signature) {
				proofs.push({ key, signature, kind: field.number === 2 ? 'rsa' : 'ecdsa' });
			}
		} else if (field.number === 10000 && field.bytes) {
			signedData = field.bytes;
		}
	}
	if (!signedData) {
		throw new CrxError('The CRX carries no signed header data.');
	}
	let crxId: Buffer | undefined;
	for (const field of readFields(signedData)) {
		if (field.number === 1 && field.bytes) crxId = field.bytes;
	}
	if (!crxId || crxId.length !== 16) {
		throw new CrxError('The CRX does not name its id.');
	}
	const id = idFromBytes(crxId);
	if (expectedId !== undefined && id !== expectedId) {
		throw new CrxError(`The package is for ${id}, not ${expectedId}.`);
	}

	const length = Buffer.alloc(4);
	length.writeUInt32LE(signedData.length);
	const message = Buffer.concat([signedPrefix, length, signedData, zip]);
	const developer = proofs.find((proof) => extensionIdFromKey(proof.key) === id);
	if (!developer) {
		throw new CrxError('No signature in the CRX belongs to its id.');
	}
	// Every proof present must hold, as in Chromium: one that does not is a tampered file.
	for (const proof of proofs) {
		let ok = false;
		try {
			ok = verify('sha256', message, { key: proof.key, format: 'der', type: 'spki' }, proof.signature);
		} catch {
			ok = false;
		}
		if (!ok) {
			throw new CrxError('A CRX signature does not verify.');
		}
	}
	return { id, publicKey: developer.key, zip };
}

interface Field {
	readonly number: number;
	readonly bytes?: Buffer;
}

/** The fields of one protobuf message, length-delimited ones with their bytes. */
function* readFields(buffer: Buffer): Generator<Field> {
	let at = 0;
	const varint = (): number => {
		let result = 0;
		let shift = 0;
		for (;;) {
			if (at >= buffer.length || shift > 49) {
				throw new CrxError('The CRX header is malformed.');
			}
			const byte = buffer[at++]!;
			result += (byte & 0x7f) * 2 ** shift;
			if (byte < 0x80) {
				return result;
			}
			shift += 7;
		}
	};
	while (at < buffer.length) {
		const tag = varint();
		const number = Math.floor(tag / 8);
		switch (tag % 8) {
			case 0:
				varint();
				yield { number };
				break;
			case 1:
				at += 8;
				yield { number };
				break;
			case 2: {
				const size = varint();
				if (at + size > buffer.length) {
					throw new CrxError('The CRX header is malformed.');
				}
				yield { number, bytes: buffer.subarray(at, at + size) };
				at += size;
				break;
			}
			case 5:
				at += 4;
				yield { number };
				break;
			default:
				throw new CrxError('The CRX header is malformed.');
		}
		if (at > buffer.length) {
			throw new CrxError('The CRX header is malformed.');
		}
	}
}
