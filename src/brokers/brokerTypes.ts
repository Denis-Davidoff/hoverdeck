export type BrokerKind = 'postgres' | 'ssh';

export interface BrokerSummary {
	readonly id: string;
	readonly kind: BrokerKind;
	readonly name: string;
	readonly action?: string;
	/** Postgres only: the user allowed changes, so queries run in a read-write transaction that is committed. */
	readonly writes?: boolean;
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
	| (BrokerFormBase & { readonly kind: 'postgres'; readonly database: string; readonly password: string; readonly ca?: string; readonly writes?: boolean })
	| (BrokerFormBase & { readonly kind: 'ssh'; readonly fingerprint: string; readonly privateKey: string; readonly passphrase: string; readonly action: string; readonly command: string });

export const brokerFileLimit = 64 * 1024;

export type BrokerRequest =
	| { readonly type: 'brokers'; readonly action: 'load'; readonly chatId: string }
	| { readonly type: 'brokers'; readonly action: 'add'; readonly chatId: string; readonly requestId: string; readonly form: BrokerForm }
	| { readonly type: 'brokers'; readonly action: 'check' | 'remove' | 'grant' | 'revoke'; readonly chatId: string; readonly id: string };
