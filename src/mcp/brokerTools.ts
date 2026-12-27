import { brokerStore } from '../brokers/brokerStore';
import { schema, string, textArgument, type Caller, type Tool } from './mcpProtocol';

export function brokerTools(openChat: (id: string) => boolean): Tool[] {
	const visibleTo = (caller: Caller) => !!caller.chatId && openChat(caller.chatId);
	const chat = (caller: Caller) => {
		if (!caller.chatId || !openChat(caller.chatId)) { throw new Error('Broker tools require an authenticated open Hoverdeck chat.'); }
		return caller.chatId;
	};
	const store = () => {
		const value = brokerStore();
		if (!value) { throw new Error('Brokers are unavailable in this window.'); }
		return value;
	};
	const connection = string('Connection ID from broker_list');
	return [
		{
			name: 'broker_list',
			title: 'List broker connections',
			description: 'Lists connections and actions that the user shared with this chat in the Brokers tab. A Postgres connection with writes: true commits changes; one with noTls: true connects without SSL/TLS, so what you send and read travels unencrypted.',
			inputSchema: schema({}),
			visibleTo,
			run: async (_args, caller) => ({ connections: await store().list(chat(caller)) }),
		},
		{
			name: 'broker_postgres_query',
			title: 'Query Postgres through a broker',
			description: 'Runs one SQL statement on a shared Postgres connection. It runs in a read-only transaction unless broker_list marks the connection with writes: true; then the whole statement runs and is committed, and changes are permanent. A read-only connection whose user is a superuser, or may run programs or use files on the server, refuses every query and says why. Use broker_list to get connection IDs. Returns ordered column names and up to 100 positional rows.',
			inputSchema: schema({ connection, sql: string('One SQL statement') }, ['connection', 'sql']),
			visibleTo,
			untrusted: true,
			run: (args, caller, signal) => store().run(chat(caller), (textArgument(args.connection, 'connection') ?? ''), 'postgres', (textArgument(args.sql, 'sql') ?? ''), signal),
		},
		{
			name: 'broker_ssh_run_action',
			title: 'Run a configured SSH action',
			description: 'Runs the fixed SSH action on a shared connection. Use broker_list for the action name and connection ID.',
			inputSchema: schema({ connection, action: string('Action name from broker_list') }, ['connection', 'action']),
			visibleTo,
			untrusted: true,
			run: (args, caller, signal) => store().run(chat(caller), (textArgument(args.connection, 'connection') ?? ''), 'ssh', (textArgument(args.action, 'action') ?? ''), signal),
		},
	];
}
