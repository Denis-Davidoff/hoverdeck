import type { Memento, SecretStorage } from 'vscode';
import { BrokerRefusal, brokerPostgres, brokerSignal, brokerSsh, type BrokerConnection } from './brokerConnections';
import type { BrokerActivity, BrokerKind, BrokerSnapshot, BrokerSummary, BrokerView } from './brokerTypes';

const activityKey = 'hoverdeck.brokers.activity';
const activityLimit = 200;

interface ActivityEntry extends BrokerActivity { readonly chatId: string }

const secretKey = 'hoverdeck.brokers.connections';
const grantDurationMs = 60 * 60 * 1000;

interface Grant {
	readonly expires: number;
	readonly controller: AbortController;
	readonly timer: ReturnType<typeof setTimeout>;
	busy: boolean;
}

function summary(connection: BrokerConnection): BrokerSummary {
	const { id, name, kind, action } = connection;
	return { id, name, kind, action, ...(connection.kind === 'postgres' && connection.writes ? { writes: true } : {}) };
}

/** What the settings and the Brokers tab show: the summary and where it points, never a password, key or command. */
function view(connection: BrokerConnection): BrokerView {
	const host = connection.host.includes(':') ? `[${connection.host}]` : connection.host;
	const endpoint = `${connection.username}@${host}:${connection.port}` + (connection.kind === 'postgres' ? `/${connection.database}` : '');
	return { ...summary(connection), endpoint };
}

export class BrokerStore {
	private readonly grants = new Map<string, Map<string, Grant>>();
	private pending: Promise<unknown> = Promise.resolve();
	private readonly listeners = new Set<(chatId?: string) => void>();

	private readonly activity: ActivityEntry[];
	private activityWrite: PromiseLike<unknown> = Promise.resolve();

	constructor(
		private readonly secrets: Pick<SecretStorage, 'get' | 'store'>,
		private readonly state?: Pick<Memento, 'get' | 'update'>,
	) {
		this.activity = (state?.get<ActivityEntry[]>(activityKey) ?? []).slice(-activityLimit);
	}

	private recordActivity(chatId: string, entry: BrokerActivity): void {
		this.activity.push({ chatId, ...entry });
		if (this.activity.length > activityLimit) { this.activity.shift(); }
		const state = this.state;
		if (state) {
			const snapshot = this.activity.slice();
			this.activityWrite = this.activityWrite.then(
				() => state.update(activityKey, snapshot),
				() => state.update(activityKey, snapshot),
			);
			void this.activityWrite.then(undefined, () => {});
		}
		this.changed(chatId);
	}

	onChange(listener: (chatId?: string) => void): { dispose(): void } {
		this.listeners.add(listener);
		return { dispose: () => { this.listeners.delete(listener); } };
	}

	private changed(chatId?: string): void {
		for (const listener of this.listeners) { listener(chatId); }
	}

	private async read(): Promise<BrokerConnection[]> {
		const value = await this.secrets.get(secretKey);
		return value ? JSON.parse(value) : [];
	}

	async snapshot(chatId: string): Promise<BrokerSnapshot> {
		const connections = (await this.read()).map(view);
		const granted = [...(this.grants.get(chatId) ?? [])]
			.filter(([, grant]) => grant.expires > Date.now())
			.map(([id, grant]) => ({ id, expires: grant.expires }));
		const activity = this.activity.filter(entry => entry.chatId === chatId)
			.map(({ at, connection, operation, outcome }) => ({ at, connection, operation, outcome }))
			.reverse();
		return { chatId, connections, granted, activity };
	}

	private hasGrant(chatId: string, id: string): boolean {
		const grant = this.grants.get(chatId)?.get(id);
		return !!grant && grant.expires > Date.now();
	}

	hasGrants(chatId: string): boolean {
		for (const grant of this.grants.get(chatId)?.values() ?? []) {
			if (grant.expires > Date.now()) { return true; }
		}
		return false;
	}

	async list(chatId: string): Promise<BrokerSummary[]> {
		return (await this.read()).filter(connection => this.hasGrant(chatId, connection.id)).map(summary);
	}

	private write(update: (connections: BrokerConnection[]) => BrokerConnection[]): Promise<void> {
		const job = this.pending.catch(() => {}).then(async () => {
			await this.secrets.store(secretKey, JSON.stringify(update(await this.read())));
		});
		this.pending = job;
		return job;
	}

	async add(connection: BrokerConnection): Promise<void> {
		await this.write(connections => [...connections, connection]);
		this.changed();
	}

	async remove(id: string): Promise<void> {
		await this.write(connections => connections.filter(connection => connection.id !== id));
		for (const chatId of this.grants.keys()) { this.revoke(chatId, id); }
		this.changed();
	}

	async check(id: string): Promise<void> {
		const connection = (await this.read()).find(entry => entry.id === id);
		if (!connection) { throw new Error('Broker connection is unavailable.'); }
		try {
			const signal = brokerSignal();
			if (connection.kind === 'postgres') { await brokerPostgres(connection, 'SELECT 1', signal); }
			else { await brokerSsh(connection, signal, true); }
		} catch (error) {
			if (error instanceof BrokerRefusal) { throw error; }
			throw new Error('Connection failed. Check the address, server identity and credentials.');
		}
	}

	async grant(chatId: string, id: string, isCurrent: () => boolean): Promise<void> {
		await this.pending.catch(() => {});
		if (!(await this.read()).some(connection => connection.id === id) || !isCurrent()) { return; }
		if (this.hasGrant(chatId, id)) { return; }
		this.revoke(chatId, id);
		const grants = this.grants.get(chatId) ?? new Map<string, Grant>();
		const timer = setTimeout(() => this.revoke(chatId, id), grantDurationMs);
		timer.unref();
		grants.set(id, { expires: Date.now() + grantDurationMs, controller: new AbortController(), timer, busy: false });
		this.grants.set(chatId, grants);
		this.changed(chatId);
	}

	revoke(chatId: string, id: string): void {
		const grants = this.grants.get(chatId);
		const grant = grants?.get(id);
		if (!grants || !grant) { return; }
		clearTimeout(grant.timer);
		grant.controller.abort();
		grants.delete(id);
		if (!grants.size) { this.grants.delete(chatId); }
		this.changed(chatId);
	}

	revokeChat(chatId: string): void {
		for (const id of this.grants.get(chatId)?.keys() ?? []) { this.revoke(chatId, id); }
	}

	async run(chatId: string, id: string, kind: BrokerKind, input: string, signal?: AbortSignal): Promise<unknown> {
		const grant = this.grants.get(chatId)?.get(id);
		if (!grant || grant.expires <= Date.now()) { throw new Error('This connection has not been shared with this chat.'); }
		if (grant.busy) { throw new Error('This chat already has an operation running on that connection.'); }
		grant.busy = true;
		try {
			const connection = (await this.read()).find(entry => entry.id === id);
			if (!connection || connection.kind !== kind) { throw new Error('Broker connection is unavailable.'); }
			if (kind === 'postgres' && (!input.trim() || input.length > 16_000)) { throw new Error('Provide a SQL statement of at most 16,000 characters.'); }
			if (connection.kind === 'ssh' && input !== connection.action) { throw new Error('Select the action shown by broker_list.'); }
			const operation = brokerSignal(AbortSignal.any([grant.controller.signal, ...(signal ? [signal] : [])]));
			const at = Date.now();
			let outcome: BrokerActivity['outcome'] = 'failed';
			try {
				if (connection.kind === 'postgres') {
					const result = await brokerPostgres(connection, input, operation);
					outcome = 'succeeded';
					return result;
				}
				const result = await brokerSsh(connection, operation);
				if (result.exitCode === 0) { outcome = 'succeeded'; }
				return result;
			} catch (error) {
				if (operation.aborted) { outcome = 'cancelled'; }
				if (error instanceof BrokerRefusal) { throw error; }
				throw new Error(operation.aborted ? 'Broker operation cancelled or timed out.' : 'Broker operation failed. Check the query or the connection settings.');
			} finally {
				this.recordActivity(chatId, { at, connection: connection.name,
					operation: kind === 'postgres' ? 'postgres_query' : 'ssh_action', outcome });
			}
		} finally {
			grant.busy = false;
		}
	}
}

// The extension host owns the store and the grants. No state is installed in the agent.
let store: BrokerStore | undefined;

export function brokerStore(secrets?: SecretStorage, state?: Memento): BrokerStore | undefined {
	if (!store && secrets) { store = new BrokerStore(secrets, state); }
	return store;
}

