import { createHash } from 'node:crypto';
import type { BrokerSummary } from './brokerTypes';

/**
 * A refusal whose words are for the user and the agent; any other error from a driver is
 * reported generically by the store, since it can carry details of the server.
 */
export class BrokerRefusal extends Error {}

/**
 * Roles that act outside the database: `COPY … TO PROGRAM` runs a command on the server,
 * the file roles read and write its files, `pg_signal_backend` ends other sessions. A read-only
 * transaction stops none of them (measured on Postgres 18: `COPY (SELECT 1) TO PROGRAM` ran
 * inside `BEGIN READ ONLY`). Checked through `pg_roles`, so a server without one of them is fine.
 */
const privilegedRoleQuery = `SELECT r.rolsuper OR EXISTS (
	SELECT 1 FROM pg_roles p
	WHERE p.rolname IN ('pg_execute_server_program', 'pg_read_server_files', 'pg_write_server_files', 'pg_signal_backend')
	AND pg_has_role(current_user, p.oid, 'MEMBER')
) AS privileged FROM pg_roles r WHERE r.rolname = current_user`;

interface Destination {
	readonly host: string;
	readonly port: number;
	readonly username: string;
}

export type BrokerConnection =
	| (BrokerSummary & Destination & { kind: 'postgres'; database: string; password: string; ca?: string; noTls?: boolean })
	| (BrokerSummary & Destination & { kind: 'ssh'; privateKey: string; passphrase?: string; fingerprint: string; command: string; action: string });

const maxOutput = 64 * 1024;
const maxRows = 100;
const timeoutMs = 12_000;

export async function brokerPostgres(
	connection: Extract<BrokerConnection, { kind: 'postgres' }>, sql: string, signal: AbortSignal,
): Promise<{ columns: string[]; rows: unknown[][]; truncated: boolean; committed?: boolean }> {
	// Loaded on first use, not at activation: most windows never open a connection.
	const driver = await import('pg-cursor');
	const Cursor = ('default' in driver ? driver.default : driver) as typeof import('pg-cursor');
	const { Client: Postgres } = await import('pg');
	signal.throwIfAborted();
	const client = new Postgres({
		host: connection.host, port: connection.port, user: connection.username, database: connection.database,
		// TLS with the server's certificate checked, unless the user saved the connection "without SSL/TLS".
		password: connection.password, ssl: connection.noTls ? false : { rejectUnauthorized: true, ca: connection.ca },
		connectionTimeoutMillis: timeoutMs, statement_timeout: timeoutMs - 1000, application_name: 'hoverdeck-broker',
	});
	let fail!: (error: Error) => void;
	const interrupted = new Promise<never>((_resolve, reject) => { fail = reject; });
	const cancel = () => fail(new Error('Broker operation cancelled.'));
	const rejectCopy = () => fail(new Error('Postgres streaming commands are unavailable in the broker.'));
	client.on('error', fail);
	client.once('end', () => fail(new Error('Postgres connection closed.')));
	signal.addEventListener('abort', cancel, { once: true });
	try {
		await Promise.race([client.connect(), interrupted]);
		signal.throwIfAborted();
		// Read-only unless the user allowed changes on this connection; then the transaction is committed below.
		await Promise.race([client.query(connection.writes ? 'BEGIN READ WRITE' : 'BEGIN READ ONLY'), interrupted]);
		signal.throwIfAborted();
		if (!connection.writes) {
			const check = await Promise.race([client.query<{ privileged: boolean }>(privilegedRoleQuery), interrupted]);
			if (check.rows[0]?.privileged !== false) {
				throw new BrokerRefusal(`The user "${connection.username}" is a superuser or may run programs, use files or end sessions on the server, which a read-only transaction does not stop. Save the connection with a user without those rights.`);
			}
			signal.throwIfAborted();
		}
		// The driver delegates stream messages directly to the active query.
		// Give the cursor handlers that fail the operation before disconnecting.
		const cursor = client.query(Object.assign(new Cursor<unknown[]>(sql, [], { rowMode: 'array' }), {
			handleCopyInResponse: rejectCopy,
			handleCopyData: rejectCopy,
		}));
		const rows: unknown[][] = [];
		let columns: string[] | undefined;
		let bytes = 2;
		const read = async (): Promise<{ columns: string[]; rows: unknown[][]; truncated: boolean }> => {
			for (let i = 0; i <= maxRows; i++) {
				signal.throwIfAborted();
				const batch = new Promise<{ row?: unknown[]; fields: string[] }>((resolve, reject) => {
					cursor.read(1, (error, records, result) => {
						if (error) { reject(error); }
						else { resolve({ row: records[0], fields: result.fields.map(field => field.name) }); }
					});
				});
				const { row, fields } = await Promise.race([batch, interrupted]);
				if (!columns) {
					columns = fields;
					bytes += Buffer.byteLength(JSON.stringify(columns));
					if (bytes > maxOutput) { throw new Error('Postgres column metadata exceeds the result limit.'); }
				}
				if (row === undefined) { return { columns, rows, truncated: false }; }
				bytes += Buffer.byteLength(JSON.stringify(row)) + 1;
				if (i === maxRows || bytes > maxOutput) { return { columns, rows, truncated: true }; }
				rows.push(row);
			}
			return { columns: columns ?? [], rows, truncated: true };
		};
		const result = await read();
		if (!connection.writes) { return result; }
		// A statement cut off at the row limit has run only as far as the rows read, so a
		// SELECT calling a function that writes would commit part of its work. Read the rest,
		// unkept, so what is committed is the whole statement.
		if (result.truncated) {
			for (;;) {
				signal.throwIfAborted();
				const more = await Promise.race([new Promise<number>((resolve, reject) => {
					cursor.read(500, (error, records) => { if (error) { reject(error); } else { resolve(records.length); } });
				}), interrupted]);
				if (!more) { break; }
			}
		}
		// Without a COMMIT the change is rolled back when the connection ends. The portal is
		// closed first: a COMMIT cannot be sent while the cursor's statement is still open.
		await Promise.race([cursor.close(), interrupted]);
		signal.throwIfAborted();
		await Promise.race([client.query('COMMIT'), interrupted]);
		return { ...result, committed: true };
	} finally {
		signal.removeEventListener('abort', cancel);
		void client.end().catch(() => {});
	}
}

export async function brokerSsh(
	connection: Extract<BrokerConnection, { kind: 'ssh' }>, signal: AbortSignal, check = false,
): Promise<{ stdout: string; stderr: string; exitCode?: number; truncated: boolean }> {
	signal.throwIfAborted();
	const { Client: Ssh } = await import('ssh2');
	signal.throwIfAborted();
	return new Promise((resolve, reject) => {
		const client = new Ssh();
		let stdout: Buffer[] = [];
		let stderr: Buffer[] = [];
		let size = 0;
		let truncated = false;
		let settled = false;
		const finish = (error?: Error, exitCode?: number) => {
			if (settled) { return; }
			settled = true;
			signal.removeEventListener('abort', cancel);
			client.destroy();
			if (error) { reject(error); }
			else { resolve({ stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8'), exitCode, truncated }); }
			stdout = [];
			stderr = [];
		};
		const cancel = () => finish(new Error('Broker operation cancelled.'));
		const append = (target: Buffer[], chunk: Buffer) => {
			const available = maxOutput - size;
			if (chunk.length > available) { truncated = true; }
			const kept = chunk.subarray(0, available);
			if (kept.length) { target.push(Buffer.from(kept)); size += kept.length; }
		};
		signal.addEventListener('abort', cancel, { once: true });
		client.on('error', finish);
		client.once('close', () => finish(new Error('SSH connection closed.')));
		client.once('ready', () => {
			if (check) { finish(); return; }
			client.exec(connection.command, (error, stream) => {
				if (error) { finish(error); return; }
				stream.on('error', finish);
				stream.on('data', (chunk: Buffer) => append(stdout, chunk));
				stream.stderr.on('data', (chunk: Buffer) => append(stderr, chunk));
				stream.once('close', (code?: number) => finish(undefined, code));
			});
		});
		try {
			client.connect({
				host: connection.host, port: connection.port, username: connection.username,
				privateKey: connection.privateKey, passphrase: connection.passphrase, readyTimeout: timeoutMs,
				hostVerifier: (key: Buffer) => 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '') === connection.fingerprint,
			});
		} catch {
			finish(new Error('SSH connection could not be opened.'));
		}
	});
}

export function brokerSignal(signal?: AbortSignal): AbortSignal {
	const timeout = AbortSignal.timeout(timeoutMs);
	return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
