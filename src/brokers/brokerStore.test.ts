import * as assert from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { ModuleKind, transpileModule } from 'typescript';
import type { BrokerStore as Store } from './brokerStore.ts';

const ran: { host: string; writes?: boolean }[] = [];
/** The real store; only the drivers, which would open sockets, are replaced. */
const { BrokerStore } = (() => {
	const code = transpileModule(readFileSync('src/brokers/brokerStore.ts', 'utf8'), { compilerOptions: { module: ModuleKind.CommonJS, target: 9 } }).outputText;
	const real = createRequire(resolve('src/brokers/brokerStore.ts'));
	const drivers = {
		BrokerRefusal: class extends Error {}, brokerSignal: (signal?: AbortSignal) => signal ?? new AbortController().signal,
		brokerPostgres: async (connection: { host: string; writes?: boolean }) => { ran.push({ host: connection.host, writes: connection.writes }); return { rows: [] }; },
		brokerSsh: async () => ({ exitCode: 0 }),
	};
	const module = { exports: {} as { BrokerStore: typeof Store } };
	new Function('require', 'module', 'exports', code)((id: string) => id === './brokerConnections' ? drivers : real(id), module, module.exports);
	return module.exports;
})();

const connection = { id: 'db', name: 'Db', kind: 'postgres' as const, host: 'db.test', port: 5432, username: 'ro', database: 'app', password: 'p' };

/** Two windows: one saved list, and a store with shares of its own in each. */
async function windows() {
	let saved: string | undefined;
	const secrets = { get: async () => saved, store: async (_key: string, value: string) => { saved = value; } };
	const a = new BrokerStore(secrets), b = new BrokerStore(secrets);
	await a.add(connection);
	await a.grant('chatA', 'db', () => true);
	await b.grant('chatB', 'db', () => true);
	ran.length = 0;
	return { a, b };
}

test('an edit in one window stops the shares of every window', async () => {
	const { a, b } = await windows();
	await b.run('chatB', 'db', 'postgres', 'SELECT 1');
	assert.deepStrictEqual(ran.map(r => r.host), ['db.test']);
	await a.update('db', existing => ({ ...existing, host: 'other.test', writes: true } as typeof existing));
	await assert.rejects(b.run('chatB', 'db', 'postgres', 'DELETE FROM t'), /edited after it was shared/);
	assert.strictEqual(ran.length, 1, 'nothing reached the edited connection');
	assert.strictEqual(b.hasGrants('chatB'), false);
	// Shared again by the user, it is the connection as it is now.
	await b.grant('chatB', 'db', () => true);
	await b.run('chatB', 'db', 'postgres', 'DELETE FROM t');
	assert.deepStrictEqual(ran.at(-1), { host: 'other.test', writes: true });
});

test('neither the agent nor the Brokers tab is shown a share of what was edited or removed elsewhere', async () => {
	const { a, b } = await windows();
	assert.strictEqual((await b.list('chatB')).length, 1);
	await a.update('db', existing => ({ ...existing, name: 'Renamed' }));
	assert.deepStrictEqual(await b.list('chatB'), []);
	await b.grant('chatB', 'db', () => true);
	await a.remove('db');
	assert.deepStrictEqual((await b.snapshot('chatB')).granted, []);
	assert.strictEqual(b.hasGrants('chatB'), false);
});

test('another connection edited or added leaves a share alone', async () => {
	const { a, b } = await windows();
	await a.add({ ...connection, id: 'second' });
	await a.update('second', existing => ({ ...existing, port: 1 }));
	assert.strictEqual((await b.list('chatB')).length, 1);
	assert.strictEqual(b.hasGrants('chatB'), true);
});
