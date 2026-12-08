/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * The MCP tab's call log: the latest MCP tool calls of a conversation, read from its own tool rows
 * (`tool: 'mcp'`, named `server · tool` by every agent's reader). Nothing is recorded beside them:
 * the rows already carry the arguments, the result, the status and the times, and they are saved
 * with the chat, so the log outlives a reload with no store of its own — and a second copy of
 * arguments that can hold typed text or cookie values is not kept anywhere.
 *
 * Leaf module: no `vscode`, no relative value imports, so `npm test` loads it directly.
 */

import type { ChatEntry, ToolEntry } from './chatProtocol';

/** How many calls the log shows. */
export const mcpLogLimit = 100;
/**
 * Each of a call's arguments and result is cut here before it goes to the view, in UTF-16 units (a
 * surrogate pair is never split). The chat's history keeps tool bodies at 4 000 too, and it bounds
 * an answer to 100 calls × 2 fields × 4 000.
 */
export const mcpLogTextLimit = 4000;

export interface McpCallRecord {
	/** The tool row's id, unique within its chat. */
	readonly id: string;
	readonly tabId: string;
	readonly chatId: string;
	readonly chatTitle?: string;
	/** The server as the agent names it; absent where the agent reports the tool alone. */
	readonly server?: string;
	readonly tool: string;
	/** The arguments, as the row holds them (pretty JSON for most agents). */
	readonly input?: string;
	readonly output?: string;
	/** Images and files the result carried, counted: their bytes are not sent. */
	readonly blocks?: number;
	readonly status: ToolEntry['status'];
	readonly startedAt: number;
	readonly endedAt?: number;
	/** The text was longer than `mcpLogTextLimit`. */
	readonly cut?: boolean;
}

export interface McpCallLog {
	/** The conversation tab the log was asked from, and the chat it held: a tab can be given another chat. */
	readonly tabId: string;
	readonly chatId: string;
	/** `chat`: that tab's conversation; `all`: every conversation open in the surface. */
	readonly scope: 'chat' | 'all';
	/** Newest first, at most `mcpLogLimit`. */
	readonly calls: readonly McpCallRecord[];
	/** How many MCP calls there were in all, before the limit. */
	readonly total: number;
	readonly at: number;
	/** `mcpLogSignature` of the calls; the view sends it back as `known` and gets `unchanged` while it holds. */
	readonly signature: string;
	/** Nothing changed since `known`: `calls` is empty and the view keeps what it shows. */
	readonly unchanged?: boolean;
}

/** `server · tool` as the readers write it; a name with no separator is a tool alone. */
export function splitMcpName(name: string): { readonly server?: string; readonly tool: string } {
	const at = name.indexOf(' · ');
	if (at <= 0) { return { tool: name }; }
	return { server: name.slice(0, at), tool: name.slice(at + 3) };
}

/** Cut at `mcpLogTextLimit` UTF-16 units, never inside a surrogate pair (#373). */
function cap(text: string | undefined): { readonly text?: string; readonly cut: boolean } {
	if (text === undefined) { return { cut: false }; }
	if (text.length <= mcpLogTextLimit) { return { text, cut: false }; }
	let end = mcpLogTextLimit;
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) { end--; }
	return { text: text.slice(0, end), cut: true };
}

/** The MCP calls among one conversation's entries, oldest first. */
export function mcpCalls(entries: readonly ChatEntry[], where: { readonly tabId: string; readonly chatId: string; readonly chatTitle?: string }): McpCallRecord[] {
	const calls: McpCallRecord[] = [];
	for (const entry of entries) {
		if (entry.kind !== 'tool' || entry.tool !== 'mcp') { continue; }
		const { server, tool } = splitMcpName(entry.name);
		const input = cap(entry.input);
		const output = cap(entry.output);
		calls.push({
			id: entry.id, tabId: where.tabId, chatId: where.chatId,
			...(where.chatTitle ? { chatTitle: where.chatTitle } : {}),
			...(server ? { server } : {}), tool,
			...(input.text !== undefined ? { input: input.text } : {}),
			...(output.text !== undefined ? { output: output.text } : {}),
			...(entry.blocks?.length ? { blocks: entry.blocks.length } : {}),
			status: entry.status, startedAt: entry.startedAt,
			...(entry.endedAt !== undefined ? { endedAt: entry.endedAt } : {}),
			...(input.cut || output.cut ? { cut: true } : {}),
		});
	}
	return calls;
}

/** Several conversations' calls together, newest first, cut to `limit`. */
export function newestCalls(lists: readonly (readonly McpCallRecord[])[], limit = mcpLogLimit): { readonly calls: McpCallRecord[]; readonly total: number } {
	const all = lists.flat();
	// Stable by start time; within one millisecond the later row of its chat stays later.
	const sorted = all.map((call, order) => ({ call, order })).sort((a, b) => b.call.startedAt - a.call.startedAt || b.order - a.order);
	return { calls: sorted.slice(0, Math.max(0, limit)).map(x => x.call), total: all.length };
}

/**
 * A short fingerprint of what the log shows (each call's identity, status, end and text lengths, and
 * the total), so a poll of "All chats" that finds nothing new answers in a few bytes rather than with
 * up to 800 000 characters every three seconds. FNV-1a over the fields, 32 bits, as hex.
 */
export function mcpLogSignature(calls: readonly McpCallRecord[], total: number): string {
	let hash = 0x811c9dc5;
	const add = (text: string) => {
		for (let i = 0; i < text.length; i++) { hash ^= text.charCodeAt(i); hash = Math.imul(hash, 0x01000193); }
		hash ^= 0x1f; hash = Math.imul(hash, 0x01000193);
	};
	add(String(total));
	for (const c of calls) {
		add(c.chatId); add(c.id); add(c.status); add(String(c.endedAt ?? ''));
		add(String(c.input?.length ?? -1)); add(String(c.output?.length ?? -1)); add(String(c.blocks ?? 0)); add(c.chatTitle ?? '');
	}
	return `${(hash >>> 0).toString(16)}-${calls.length}`;
}
