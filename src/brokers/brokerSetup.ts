import { randomUUID } from 'node:crypto';
import type { BrokerConnection } from './brokerConnections';
import type { BrokerForm } from './brokerTypes';

/**
 * `brokerFileLimit` of brokerTypes.ts, written twice: a relative value import would keep this leaf
 * out of `npm test` (breaks-silently #49). brokerSetup.test.ts checks the two agree.
 */
export const setupFileLimit = 64 * 1024;

function field(value: unknown, limit: number, trim = true): string | undefined {
	if (typeof value !== 'string' || value.length > limit || value.includes('\0')) { return undefined; }
	return trim ? value.trim() : value;
}

function file(value: unknown): string | undefined {
	const contents = field(value, setupFileLimit, false);
	return contents?.trim() && Buffer.byteLength(contents) <= setupFileLimit ? contents : undefined;
}

/**
 * `ssh-keygen -lf` prints the fingerprint without base64 padding and some tools add it back;
 * both name the same key, so a trailing `=` is dropped before the shape is checked.
 */
export function normalizeFingerprint(value: string): string {
	return value.trim().replace(/=+$/, '');
}

/**
 * The connection a form describes, or the sentence saying which field is wrong. The view checks
 * the same rules first; this is the host's own check, since the form arrives from the webview.
 *
 * With `existing` the form edits that connection: it keeps its id and kind, and a secret left
 * empty (the password, the private key, the passphrase while the key is kept, the CA unless
 * `removeCa`) keeps the saved one — the edit form is never given them back.
 */
export function setupBroker(form: BrokerForm, existing?: BrokerConnection): BrokerConnection | string {
	if (!form || typeof form !== 'object') { return 'Check the connection fields and try again.'; }
	if (existing && form.kind !== existing.kind) { return 'A connection cannot change its type. Add a new one instead.'; }
	const name = field(form.name, 120);
	if (!name) { return 'Enter a connection name of up to 120 characters.'; }
	const host = field(form.host, 253);
	if (!host || !/^[a-zA-Z0-9._:-]+$/.test(host)) { return 'Enter a host name or IP address, without a scheme, path or port.'; }
	const port = field(form.port, 5);
	if (!port || !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) { return 'Enter a port from 1 to 65535.'; }
	const username = field(form.username, 128);
	if (!username) { return form.kind === 'postgres' ? 'Enter the database role.' : 'Enter the SSH username.'; }
	const base = { id: existing?.id ?? randomUUID(), name, host, port: Number(port), username };
	if (form.kind === 'postgres') {
		const saved = existing?.kind === 'postgres' ? existing : undefined;
		const database = field(form.database, 128);
		if (!database) { return 'Enter the database name.'; }
		const typed = field(form.password, 4096, false);
		if (typed === undefined) { return 'The password is too long.'; }
		const password = typed || saved?.password;
		if (!password) { return 'Enter the role\'s password.'; }
		const chosen = form.ca === undefined ? undefined : file(form.ca);
		if (form.ca !== undefined && !chosen) { return 'Choose a non-empty CA certificate of up to 64 KB.'; }
		const ca = chosen ?? (form.removeCa === true ? undefined : saved?.ca);
		// Without TLS a certificate means nothing; one kept from before comes back if TLS is turned on again.
		const noTls = form.noTls === true;
		return { ...base, kind: form.kind, database, password, ca, ...(form.writes === true ? { writes: true } : {}), ...(noTls ? { noTls: true } : {}) };
	}
	if (form.kind !== 'ssh') { return 'Check the connection fields and try again.'; }
	const fingerprint = normalizeFingerprint(field(form.fingerprint, 60) ?? '');
	if (!/^SHA256:[A-Za-z0-9+/]{43}$/.test(fingerprint)) { return 'Enter the host key fingerprint as SHA256: followed by 43 characters.'; }
	const saved = existing?.kind === 'ssh' ? existing : undefined;
	const newKey = typeof form.privateKey === 'string' && form.privateKey !== '' ? file(form.privateKey) : undefined;
	if (form.privateKey && !newKey) { return 'Choose a private key file of up to 64 KB.'; }
	const privateKey = newKey ?? saved?.privateKey;
	if (!privateKey) { return 'Choose a private key file of up to 64 KB.'; }
	const typedPassphrase = field(form.passphrase, 4096, false);
	if (typedPassphrase === undefined) { return 'The key passphrase is too long.'; }
	// A new key comes with its own passphrase (empty is none); the kept key keeps its own unless one is typed.
	const passphrase = newKey || !saved ? typedPassphrase : typedPassphrase || saved.passphrase || '';
	const action = field(form.action, 120);
	if (!action) { return 'Enter an action name of up to 120 characters.'; }
	const command = field(form.command, 4096, false);
	if (!command?.trim()) { return 'Enter the command the action runs.'; }
	return { ...base, kind: form.kind, fingerprint, privateKey, passphrase: passphrase || undefined, action, command };
}
