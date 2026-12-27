export type BrokerKind = 'postgres' | 'ssh';

export interface BrokerSummary {
	readonly id: string;
	readonly kind: BrokerKind;
	readonly name: string;
	readonly action?: string;
	/** Postgres only: the user allowed changes, so queries run in a read-write transaction that is committed. */
	readonly writes?: boolean;
	/** Postgres only: saved with SSL/TLS off, so the password and every row travel unencrypted. `broker_list` says so too. */
	readonly noTls?: boolean;
}

/** A saved connection as the settings and the Brokers tab show it: never a credential, only where it points. */
export interface BrokerView extends BrokerSummary {
	/** `user@host:port/database` or `user@host:port`, so two connections of one name can be told apart. */
	readonly endpoint: string;
}

export interface BrokerActivity {
	readonly at: number;
	readonly connection: string;
	readonly operation: 'postgres_query' | 'ssh_action';
	readonly outcome: 'succeeded' | 'failed' | 'cancelled';
}

export interface BrokerSnapshot {
	readonly chatId: string;
	readonly activity: readonly BrokerActivity[];
	readonly connections: readonly BrokerView[];
	readonly granted: readonly { readonly id: string; readonly expires: number }[];
}

interface BrokerFormBase {
	readonly name: string;
	readonly host: string;
	readonly port: string;
	readonly username: string;
}

export type BrokerForm =
	| (BrokerFormBase & { readonly kind: 'postgres'; readonly database: string; readonly password: string; readonly ca?: string; readonly writes?: boolean; readonly removeCa?: boolean; readonly noTls?: boolean })
	| (BrokerFormBase & { readonly kind: 'ssh'; readonly fingerprint: string; readonly privateKey: string; readonly passphrase: string; readonly action: string; readonly command: string });

/**
 * One saved connection as the edit form is filled with it: every field but the password, the
 * private key, its passphrase and the CA certificate, of which only their presence is said. Sent
 * to the editor's own view only, on request (the command is not in the snapshot).
 */
export type BrokerDetails =
	| { readonly id: string; readonly kind: 'postgres'; readonly name: string; readonly host: string; readonly port: number; readonly username: string; readonly database: string; readonly writes: boolean; readonly hasCa: boolean; readonly noTls: boolean }
	| { readonly id: string; readonly kind: 'ssh'; readonly name: string; readonly host: string; readonly port: number; readonly username: string; readonly fingerprint: string; readonly action: string; readonly command: string; readonly hasPassphrase: boolean };

export const brokerFileLimit = 64 * 1024;

export type BrokerRequest =
	| { readonly type: 'brokers'; readonly action: 'load'; readonly chatId: string }
	| { readonly type: 'brokers'; readonly action: 'add'; readonly chatId: string; readonly requestId: string; readonly form: BrokerForm }
	| { readonly type: 'brokers'; readonly action: 'update'; readonly chatId: string; readonly requestId: string; readonly id: string; readonly form: BrokerForm }
	/** `requestId` comes back with the answer: one asked before the connection was edited is not about it any more. */
	| { readonly type: 'brokers'; readonly action: 'check'; readonly chatId: string; readonly id: string; readonly requestId: string }
	| { readonly type: 'brokers'; readonly action: 'remove' | 'grant' | 'revoke' | 'details'; readonly chatId: string; readonly id: string };
