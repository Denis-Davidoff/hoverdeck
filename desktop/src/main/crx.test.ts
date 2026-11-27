import * as assert from 'node:assert';
import { generateKeyPairSync, sign } from 'node:crypto';
import { test } from 'node:test';
import { crc32, deflateRawSync } from 'node:zlib';
import { CrxError, extensionIdFromKey, parseCrx } from './crx.ts';
import { readZip, safeEntryName, ZipError } from './zipRead.ts';
import { compareVersions, idFromInput, readUpdateAnswer, updateCheckUrl, webStoreId } from './webStore.ts';

interface FileSpec { name: string; data?: string | Buffer; deflate?: boolean; mode?: number }

function zipOf(files: FileSpec[]): Buffer {
	const locals: Buffer[] = [];
	const centrals: Buffer[] = [];
	let offset = 0;
	for (const file of files) {
		const raw = Buffer.from(file.data ?? '');
		const body = file.deflate ? deflateRawSync(raw) : raw;
		const name = Buffer.from(file.name, 'utf8');
		const local = Buffer.alloc(30);
		local.writeUInt32LE(0x04034b50, 0);
		local.writeUInt16LE(20, 4);
		local.writeUInt16LE(0x800, 6);
		local.writeUInt16LE(file.deflate ? 8 : 0, 8);
		local.writeUInt32LE(crc32(raw) >>> 0, 14);
		local.writeUInt32LE(body.length, 18);
		local.writeUInt32LE(raw.length, 22);
		local.writeUInt16LE(name.length, 26);
		locals.push(local, name, body);
		const central = Buffer.alloc(46);
		central.writeUInt32LE(0x02014b50, 0);
		central.writeUInt16LE(file.mode === undefined ? 20 : (3 << 8) | 20, 4);
		central.writeUInt16LE(0x800, 8);
		central.writeUInt16LE(file.deflate ? 8 : 0, 10);
		central.writeUInt32LE(crc32(raw) >>> 0, 16);
		central.writeUInt32LE(body.length, 20);
		central.writeUInt32LE(raw.length, 24);
		central.writeUInt16LE(name.length, 28);
		central.writeUInt32LE(file.mode === undefined ? 0 : (file.mode << 16) >>> 0, 38);
		central.writeUInt32LE(offset, 42);
		centrals.push(central, name);
		offset += 30 + name.length + body.length;
	}
	const directory = Buffer.concat(centrals);
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0);
	end.writeUInt16LE(files.length, 8);
	end.writeUInt16LE(files.length, 10);
	end.writeUInt32LE(directory.length, 12);
	end.writeUInt32LE(offset, 16);
	return Buffer.concat([...locals, directory, end]);
}

function varint(n: number): Buffer {
	const out: number[] = [];
	while (n >= 0x80) {
		out.push((n % 0x80) | 0x80);
		n = Math.floor(n / 0x80);
	}
	out.push(n);
	return Buffer.from(out);
}

function field(number: number, bytes: Buffer): Buffer {
	return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
}

function keyPair(kind: 'rsa' | 'ec' = 'rsa') {
	const pair = kind === 'rsa'
		? generateKeyPairSync('rsa', { modulusLength: 2048 })
		: generateKeyPairSync('ec', { namedCurve: 'P-256' });
	return { privateKey: pair.privateKey, der: pair.publicKey.export({ type: 'spki', format: 'der' }) as Buffer };
}

function crxOf(zip: Buffer, options: { signers?: ReturnType<typeof keyPair>[]; idKey?: Buffer; tamper?: boolean; version?: number } = {}): Buffer {
	const signers = options.signers ?? [keyPair()];
	const idKey = options.idKey ?? signers[0]!.der;
	const crxId = Buffer.from(extensionIdFromKey(idKey).split('').map((c) => (c.charCodeAt(0) - 97).toString(16)).join(''), 'hex');
	const signedData = field(1, crxId);
	const length = Buffer.alloc(4);
	length.writeUInt32LE(signedData.length);
	const message = Buffer.concat([Buffer.from('CRX3 SignedData\x00', 'binary'), length, signedData, zip]);
	const proofs = signers.map((signer) => {
		const signature = sign('sha256', message, signer.privateKey);
		const isRsa = signer.privateKey.asymmetricKeyType === 'rsa';
		return field(isRsa ? 2 : 3, Buffer.concat([field(1, signer.der), field(2, signature)]));
	});
	const header = Buffer.concat([...proofs, field(10000, signedData)]);
	const prefix = Buffer.alloc(12);
	prefix.write('Cr24', 0, 'ascii');
	prefix.writeUInt32LE(options.version ?? 3, 4);
	prefix.writeUInt32LE(header.length, 8);
	const body = Buffer.from(zip);
	if (options.tamper) {
		body[body.length - 30] ^= 1;
	}
	return Buffer.concat([prefix, header, body]);
}

const manifest = JSON.stringify({ manifest_version: 3, name: 'Test', version: '1.0' });

test('a CRX3 signed by its key is read, and its id is Chrome\'s', () => {
	const zip = zipOf([{ name: 'manifest.json', data: manifest, deflate: true }, { name: 'js/', data: '' }, { name: 'js/a.js', data: 'x()' }]);
	const signer = keyPair();
	const crx = parseCrx(crxOf(zip, { signers: [signer] }));
	assert.strictEqual(crx.id, extensionIdFromKey(signer.der));
	assert.match(crx.id, /^[a-p]{32}$/);
	assert.ok(crx.publicKey.equals(signer.der));
	const entries = readZip(crx.zip);
	assert.deepStrictEqual(entries.map((e) => [e.name, e.directory]), [['manifest.json', false], ['js', true], ['js/a.js', false]]);
	assert.strictEqual(entries[0]!.data().toString(), manifest);
});

test('an ECDSA developer key verifies too, beside a second (store) proof', () => {
	const zip = zipOf([{ name: 'manifest.json', data: manifest }]);
	const developer = keyPair('ec');
	const store = keyPair();
	assert.strictEqual(parseCrx(crxOf(zip, { signers: [developer, store], idKey: developer.der })).id, extensionIdFromKey(developer.der));
});

test('a tampered archive, a foreign id and a missing developer proof are refused', () => {
	const zip = zipOf([{ name: 'manifest.json', data: manifest }]);
	assert.throws(() => parseCrx(crxOf(zip, { tamper: true })), CrxError);
	const signer = keyPair();
	assert.throws(() => parseCrx(crxOf(zip, { signers: [signer] }), 'a'.repeat(32)), /not a{32}/);
	assert.throws(() => parseCrx(crxOf(zip, { signers: [signer], idKey: keyPair().der })), /belongs to its id/);
	assert.throws(() => parseCrx(crxOf(zip, { version: 2 })), /version 2/);
	assert.throws(() => parseCrx(Buffer.from('PK\x03\x04')), /Not a CRX/);
});

test('every proof present must hold', () => {
	const zip = zipOf([{ name: 'manifest.json', data: manifest }]);
	const developer = keyPair();
	const file = crxOf(zip, { signers: [developer, keyPair()], idKey: developer.der });
	// Flip a byte inside the second proof's signature, which ends just before signed_header_data.
	const header = file.subarray(12, 12 + file.readUInt32LE(8));
	const broken = Buffer.from(file);
	broken[12 + header.length - 40] ^= 0xff;
	assert.throws(() => parseCrx(broken), CrxError);
});

test('zip entry names that could lead out are refused', () => {
	for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'a\\b', 'C:x', 'a//b', './a', '']) {
		assert.strictEqual(safeEntryName(bad), false, bad);
	}
	for (const good of ['a', 'a/b.js', 'dir/', '_locales/en/messages.json']) {
		assert.strictEqual(safeEntryName(good), true, good);
	}
	assert.throws(() => readZip(zipOf([{ name: '../evil', data: 'x' }])), ZipError);
	assert.throws(() => readZip(zipOf([{ name: 'link', data: '/etc', mode: 0o120777 }])), /symbolic link/);
	assert.throws(() => readZip(zipOf([{ name: 'A.js' }, { name: 'a.js' }])), /twice/);
	assert.throws(() => readZip(zipOf([{ name: 'a', data: 'x'.repeat(100) }]), { maxEntries: 10, maxTotal: 10 }), /too much/);
});

test('a damaged entry is reported when read', () => {
	const zip = zipOf([{ name: 'a.txt', data: 'hello world' }]);
	zip[30 + 5] ^= 1; // inside the stored data
	const [entry] = readZip(zip);
	assert.throws(() => entry!.data(), /damaged/);
});

test('store pages name their extension', () => {
	const id = 'fmkadmapgofadopljbjfkapdkoienihi';
	assert.strictEqual(webStoreId(`https://chromewebstore.google.com/detail/react-developer-tools/${id}`), id);
	assert.strictEqual(webStoreId(`https://chromewebstore.google.com/detail/${id}?hl=en`), id);
	assert.strictEqual(webStoreId(`https://chrome.google.com/webstore/detail/x/${id}`), id);
	assert.strictEqual(webStoreId(`http://chromewebstore.google.com/detail/x/${id}`), undefined);
	assert.strictEqual(webStoreId(`https://evil.example/detail/x/${id}`), undefined);
	assert.strictEqual(webStoreId('https://chromewebstore.google.com/category/extensions'), undefined);
	assert.strictEqual(idFromInput(` ${id} `), id);
	assert.strictEqual(idFromInput(`chromewebstore.google.com/detail/x/${id}`), id);
	assert.strictEqual(idFromInput('hello'), undefined);
});

test('the update check URL carries the id, version and Chromium version', () => {
	const url = new URL(updateCheckUrl('fmkadmapgofadopljbjfkapdkoienihi', '1.2', '142.0.0.0'));
	assert.strictEqual(url.searchParams.get('x'), 'id=fmkadmapgofadopljbjfkapdkoienihi&v=1.2&uc');
	assert.strictEqual(url.searchParams.get('prodversion'), '142.0.0.0');
	assert.strictEqual(url.searchParams.get('acceptformat'), 'crx3');
});

test('the gupdate answer is read', () => {
	const id = 'fmkadmapgofadopljbjfkapdkoienihi';
	const ok = `<?xml version="1.0"?><gupdate><app appid="${id}" status="ok"><updatecheck codebase="https://clients2.googleusercontent.com/crx/blobs/X/A_8_0_0_0.crx" hash_sha256="${'d'.repeat(64)}" size="670658" status="ok" version="8.0.0"/></app></gupdate>`;
	assert.deepStrictEqual(readUpdateAnswer(ok, id), { kind: 'update', version: '8.0.0', url: 'https://clients2.googleusercontent.com/crx/blobs/X/A_8_0_0_0.crx', sha256: 'd'.repeat(64), size: 670658 });
	assert.deepStrictEqual(readUpdateAnswer(`<gupdate><app appid="${id}" status="ok"><updatecheck status="noupdate"/></app></gupdate>`, id), { kind: 'current' });
	assert.deepStrictEqual(readUpdateAnswer(`<gupdate><app appid="${id}" status="error-unknownApplication"><updatecheck status="error-unknownApplication"/></app></gupdate>`, id), { kind: 'unknown' });
	const foreignHost = ok.replace('clients2.googleusercontent.com', 'evil.example');
	assert.strictEqual(readUpdateAnswer(foreignHost, id).kind, 'error');
	assert.strictEqual(readUpdateAnswer(ok, 'a'.repeat(32)).kind, 'error');
});

test('versions compare by number', () => {
	assert.strictEqual(compareVersions('1.10', '1.9'), 1);
	assert.strictEqual(compareVersions('1.0.0', '1'), 0);
	assert.strictEqual(compareVersions('2.0', '2.0.1'), -1);
});
