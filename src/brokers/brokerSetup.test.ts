import * as assert from 'node:assert';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { normalizeFingerprint, setupBroker, setupFileLimit } from './brokerSetup.ts';

const fingerprint = 'SHA256:' + 'A'.repeat(43);
const ssh = { kind: 'ssh' as const, name: 'App', host: 'app.test', port: '22', username: 'deploy',
	fingerprint, privateKey: 'KEY', passphrase: '', action: 'Status', command: 'uptime' };

test('a padded fingerprint names the same key', () => {
	assert.strictEqual(normalizeFingerprint(` ${fingerprint}= `), fingerprint);
	const connection = setupBroker({ ...ssh, fingerprint: fingerprint + '=' });
	assert.ok(typeof connection !== 'string' && connection.kind === 'ssh' && connection.fingerprint === fingerprint);
});

test('a refused form says which field is wrong', () => {
	assert.match(String(setupBroker({ ...ssh, fingerprint: 'MD5:aa' })), /fingerprint/);
	assert.match(String(setupBroker({ ...ssh, port: '70000' })), /port/);
	assert.match(String(setupBroker({ ...ssh, host: 'https://app.test' })), /host name/);
	assert.match(String(setupBroker({ kind: 'postgres', name: 'Db', host: 'db.test', port: '5432', username: 'ro', database: '', password: 'x' })), /database name/);
});

test('an empty passphrase is no passphrase', () => {
	const connection = setupBroker(ssh);
	assert.ok(typeof connection !== 'string' && connection.kind === 'ssh' && connection.passphrase === undefined);
});

test('the file limit agrees with the one the view checks', () => {
	assert.match(readFileSync('src/brokers/brokerTypes.ts', 'utf8'), new RegExp(`brokerFileLimit = 64 \\* 1024`));
	assert.strictEqual(setupFileLimit, 64 * 1024);
});

test('changes are allowed only when the box was ticked', () => {
	const base = { kind: 'postgres' as const, name: 'Db', host: 'db.test', port: '5432', username: 'app', database: 'app', password: 'x' };
	const off = setupBroker(base);
	const on = setupBroker({ ...base, writes: true });
	const odd = setupBroker({ ...base, writes: 'yes' as unknown as boolean });
	assert.ok(typeof off !== 'string' && off.kind === 'postgres' && off.writes === undefined);
	assert.ok(typeof on !== 'string' && on.kind === 'postgres' && on.writes === true);
	assert.ok(typeof odd !== 'string' && odd.kind === 'postgres' && odd.writes === undefined);
});

test('an edit keeps the id and the secrets left empty', () => {
	const saved = setupBroker({ kind: 'postgres', name: 'Db', host: 'db.test', port: '5432', username: 'app', database: 'app', password: 'secret', ca: 'CA' });
	assert.ok(typeof saved !== 'string');
	const edited = setupBroker({ kind: 'postgres', name: 'Db 2', host: 'db2.test', port: '6432', username: 'app', database: 'other', password: '', writes: true }, saved);
	assert.ok(typeof edited !== 'string' && edited.kind === 'postgres');
	assert.strictEqual(edited.id, saved.id);
	assert.strictEqual(edited.password, 'secret');
	assert.strictEqual(edited.ca, 'CA');
	assert.strictEqual(edited.host, 'db2.test');
	assert.strictEqual(edited.writes, true);
	const replaced = setupBroker({ kind: 'postgres', name: 'Db', host: 'db.test', port: '5432', username: 'app', database: 'app', password: 'new', removeCa: true }, saved);
	assert.ok(typeof replaced !== 'string' && replaced.kind === 'postgres' && replaced.password === 'new' && replaced.ca === undefined);
});

test('an SSH edit keeps the key and its passphrase unless a new key comes', () => {
	const saved = setupBroker({ ...ssh, passphrase: 'pp' });
	assert.ok(typeof saved !== 'string');
	const kept = setupBroker({ ...ssh, privateKey: '', passphrase: '', command: 'df -h' }, saved);
	assert.ok(typeof kept !== 'string' && kept.kind === 'ssh' && kept.privateKey === 'KEY' && kept.passphrase === 'pp' && kept.command === 'df -h');
	const newKey = setupBroker({ ...ssh, privateKey: 'KEY2', passphrase: '' }, saved);
	assert.ok(typeof newKey !== 'string' && newKey.kind === 'ssh' && newKey.privateKey === 'KEY2' && newKey.passphrase === undefined);
	assert.match(String(setupBroker({ kind: 'postgres', name: 'Db', host: 'db.test', port: '5432', username: 'a', database: 'a', password: 'x' }, saved)), /type/);
	assert.match(String(setupBroker({ ...ssh, privateKey: '' })), /private key/);
});

test('SSL/TLS stays on unless the box was cleared, and a saved certificate outlives turning it off', () => {
	const base = { kind: 'postgres' as const, name: 'Db', host: 'db.test', port: '5432', username: 'app', database: 'app', password: 'x', ca: 'CA' };
	const on = setupBroker(base);
	const off = setupBroker({ ...base, noTls: true });
	const odd = setupBroker({ ...base, noTls: 'yes' as unknown as boolean });
	assert.ok(typeof on !== 'string' && on.kind === 'postgres' && on.noTls === undefined);
	assert.ok(typeof odd !== 'string' && odd.kind === 'postgres' && odd.noTls === undefined);
	assert.ok(typeof off !== 'string' && off.kind === 'postgres' && off.noTls === true);
	const back = setupBroker({ ...base, ca: undefined, password: '' }, off as Exclude<typeof off, string>);
	assert.ok(typeof back !== 'string' && back.kind === 'postgres' && back.noTls === undefined && back.ca === 'CA');
});
