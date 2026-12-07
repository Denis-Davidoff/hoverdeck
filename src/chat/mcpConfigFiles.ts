/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/**
 * Where an agent's MCP server is written down, for the MCP tab's Go to Definition and Delete.
 *
 * The list itself is still the CLI's (`mcpServers.ts`): this only finds the entry the CLI already
 * reported, by its name, in the files that CLI reads, and is never a source of servers.
 *
 * - **Claude Code**: `.mcp.json` from the folder up (scope `project`), `~/.claude.json` under
 *   `projects["<real path>"].mcpServers` (`local`, keyed by the real path — measured, 2.1.330),
 *   and its top-level `mcpServers` (`user`). `CLAUDE_CONFIG_DIR` moves that file into it. A
 *   server is taken out by `claude mcp remove <name> -s <scope>`, run where that scope is read: the
 *   file is Claude Code's own (#148's reasoning for not writing it ourselves).
 * - **Codex**: a project `.codex/config.toml` from the folder up, then `~/.codex/config.toml`.
 *   Removed with our own TOML surgery under the file's lock (`removeCodexTables`): `codex mcp
 *   remove` rewrites the global file without its comments and never reaches a project file
 *   (measured, 0.164).
 */

import { execFile } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { lockPath, withLock } from '../core/fileLock';
import { writeFileAtomic } from '../core/safeFiles';
import { codexEntries, codexRangeDeletable, codexUnterminated } from '../mcp/codexToml';
import { removeCodexTables } from '../mcp/mcpRepair';
import { codexGlobalConfigUri, configLockName } from '../mcp/mcpSetup';
import { codexTableName, jsonKeyLine, type McpServerSummary } from './mcpServers';

export interface McpDefinition {
	readonly agent: 'claude' | 'codex';
	/** Absolute path of the file holding the entry. */
	readonly file: string;
	/** 0-based line of the entry's key or table header. */
	readonly line: number;
	/** What the tab shows: relative to the folder, `~/…`, or the whole path. */
	readonly label: string;
	/** Claude Code: the scope `claude mcp remove -s` takes, and the folder to run it in. */
	readonly scope?: 'project' | 'local' | 'user';
	readonly cwd?: string;
	/** The file is the project's own, and may be committed. */
	readonly project?: true;
}

/** `~/.claude.json`, or the one in `CLAUDE_CONFIG_DIR`. */
export function claudeConfigFile(): string {
	const dir = process.env.CLAUDE_CONFIG_DIR;
	return dir ? path.join(dir, '.claude.json') : path.join(os.homedir(), '.claude.json');
}

/** The folder's own files by their relative path (a parent's as `../.mcp.json`), the rest under `~`, else whole. */
function labelOf(file: string, cwd: string): string {
	const homes = [os.homedir()];
	try { homes.push(realpathSync(os.homedir())); } catch { /* the home directory as given */ }
	const rel = path.relative(cwd, file);
	if (rel && !path.isAbsolute(rel) && rel.split(path.sep).filter(part => part === '..').length <= 2) {
		// A file under the home directory but outside the folder reads better from `~`.
		const fromHome = homes.map(home => path.relative(home, file)).find(r => r && !r.startsWith('..') && !path.isAbsolute(r));
		return !rel.startsWith('..') || !fromHome || fromHome.split(path.sep).length > rel.split(path.sep).length ? rel : `~/${fromHome}`;
	}
	const fromHome = homes.map(home => path.relative(home, file)).find(r => r && !r.startsWith('..') && !path.isAbsolute(r));
	return fromHome ? `~/${fromHome}` : file;
}

async function realOr(dir: string): Promise<string> {
	try { return await fs.realpath(dir); } catch { return dir; }
}

/** The folder and its parents, stopping at the home directory or the root. */
function upward(dir: string): string[] {
	const out: string[] = [];
	const home = os.homedir();
	for (let at = dir; ; at = path.dirname(at)) {
		out.push(at);
		if (at === home || path.dirname(at) === at) { break; }
	}
	return out;
}

/** A file read for one listing: its text, and the JSON value where it parses. */
interface ReadFile { readonly text: string; readonly json?: unknown }

/** A file's text, or undefined when it is not there or cannot be read: a locator, never a writer. */
async function readFile(file: string, json: boolean): Promise<ReadFile | undefined> {
	let text: string;
	try { text = await fs.readFile(file, 'utf8'); } catch { return undefined; }
	if (!json) { return { text }; }
	try { return { text, json: JSON.parse(text) as unknown }; } catch { return { text }; }
}

/**
 * Whether `path` names a key in a parsed JSON document. Answers undefined when the document did
 * not parse (it is then scanned): `~/.claude.json` is read once per listing, and scanning it for
 * every server and every parent folder took about a second on the extension host (review, 184 KB).
 */
function jsonHas(read: ReadFile, keys: readonly string[]): boolean | undefined {
	if (read.json === undefined) { return undefined; }
	let at: unknown = read.json;
	for (const key of keys) {
		if (!at || typeof at !== 'object' || Array.isArray(at) || !Object.prototype.hasOwnProperty.call(at, key)) { return false; }
		at = (at as Record<string, unknown>)[key];
	}
	return true;
}

/** The line of `keys` in a read JSON file, asked of the parse first and scanned only where it is there. */
function jsonLine(read: ReadFile | undefined, keys: readonly string[]): number | undefined {
	if (!read || jsonHas(read, keys) === false) { return undefined; }
	return jsonKeyLine(read.text, keys);
}

/** Whether two paths are one file: by real path, without case where the file system ignores it. */
async function sameFile(a: string, b: string): Promise<boolean> {
	const [x, y] = await Promise.all([realOr(a), realOr(b)]);
	return process.platform === 'win32' || process.platform === 'darwin' ? x.toLowerCase() === y.toLowerCase() : x === y;
}

/** The files read for one listing, so `~/.claude.json` is read and parsed once for every server. */
export type McpDefinitionCache = Map<string, Promise<ReadFile | undefined>>;

/**
 * Finds where a listed server is defined, or undefined. Claude Code's connectors, plugins,
 * managed and injected servers are in none of these files and are not looked for. The scope the
 * CLI reported is searched first, then the others, so a server defined twice is still found after
 * one of its entries goes.
 */
export async function findMcpDefinition(agent: string, server: McpServerSummary, cwd: string, cache: McpDefinitionCache = new Map()): Promise<McpDefinition | undefined> {
	if (server.builtIn) { return undefined; }
	const read = (file: string, json: boolean) => { let got = cache.get(file); if (!got) { got = readFile(file, json); cache.set(file, got); } return got; };
	if (agent === 'claude') {
		const scopes: ('project' | 'local' | 'user')[] = ['project', 'local', 'user'];
		if (server.source !== 'project' && server.source !== 'local' && server.source !== 'user' && server.source !== 'other' && !server.legacy) { return undefined; }
		if (server.source === 'project' || server.source === 'local' || server.source === 'user') {
			scopes.splice(scopes.indexOf(server.source), 1);
			scopes.unshift(server.source);
		}
		const real = await realOr(cwd);
		for (const scope of scopes) {
			if (scope === 'project') {
				for (const dir of upward(real)) {
					const file = path.join(dir, '.mcp.json');
					const line = jsonLine(await read(file, true), ['mcpServers', server.name]);
					if (line !== undefined) { return { agent, file, line, label: labelOf(file, real), scope, cwd: dir, project: true }; }
				}
			} else {
				const file = claudeConfigFile();
				const got = await read(file, true);
				if (!got) { continue; }
				if (scope === 'user') {
					const line = jsonLine(got, ['mcpServers', server.name]);
					if (line !== undefined) { return { agent, file, line, label: `${labelOf(file, real)} (your settings)`, scope, cwd: os.homedir() }; }
					continue;
				}
				for (const dir of upward(real)) {
					const line = jsonLine(got, ['projects', dir, 'mcpServers', server.name]);
					if (line !== undefined) { return { agent, file, line, label: `${labelOf(file, real)} (this project)`, scope, cwd: dir }; }
				}
			}
		}
		return undefined;
	}
	if (agent === 'codex' && (server.source === 'config' || server.legacy)) {
		// The folder as given, not its real path: the lock on a project file is named after its URI,
		// and Connect and the startup repair name it after the workspace folder as it was opened (#16).
		const global = codexGlobalConfigUri().fsPath;
		const table = codexTableName(server.name);
		const files: string[] = [];
		for (const dir of upward(cwd)) {
			const file = path.join(dir, '.codex', 'config.toml');
			if (!await sameFile(file, global)) { files.push(file); }
		}
		files.push(global);
		for (const file of files) {
			const got = await read(file, false);
			const entry = got && codexEntries(got.text).find(e => e.name === table && !e.arrayTable);
			if (entry) { return { agent, file, line: entry.firstLine, label: labelOf(file, cwd), ...(file === global ? {} : { project: true as const }) }; }
		}
	}
	return undefined;
}

/** Opens the file at the entry, as a preview in the active group. */
export async function revealMcpDefinition(definition: McpDefinition): Promise<void> {
	const at = new vscode.Position(definition.line, 0);
	await vscode.window.showTextDocument(vscode.Uri.file(definition.file), { preview: true, selection: new vscode.Range(at, at) });
}

/**
 * Runs `<binary> mcp …` and answers its output; rejects with what it said on failure. No shell;
 * Claude Code's nested-session variables are dropped, or it refuses to start (#333).
 */
export function runMcpCli(binary: string, args: readonly string[], cwd: string): Promise<string> {
	const env: NodeJS.ProcessEnv = { ...process.env, PATH: [path.dirname(binary), process.env.PATH].filter(Boolean).join(path.delimiter) };
	delete env.CLAUDECODE; delete env.CLAUDE_CODE_ENTRYPOINT;
	return new Promise((resolve, reject) => execFile(binary, [...args], { cwd, env, timeout: 30_000, maxBuffer: 256 * 1024, windowsHide: true }, (error, stdout, stderr) => {
		const said = `${stderr}`.trim() || `${stdout}`.trim();
		if (error) { reject(new Error(said.split('\n').slice(-3).join(' ') || error.message)); return; }
		resolve(`${stdout}`.trim());
	}));
}

/**
 * Takes a Codex server's tables out of the file it was found in, sub-tables with it, under the
 * lock every other writer of that file takes. Refuses a file a link leads to from inside the
 * project (#209), a file whose TOML it cannot follow, and a range it may not delete.
 */
export async function removeCodexServer(definition: McpDefinition, name: string): Promise<void> {
	const globalUri = codexGlobalConfigUri();
	const global = !definition.project && await sameFile(definition.file, globalUri.fsPath);
	if (!global) {
		for (const target of [path.dirname(definition.file), definition.file]) {
			if ((await fs.lstat(target)).isSymbolicLink()) { throw new Error(`${labelOf(target, path.dirname(path.dirname(definition.file)))} is a link; edit it by hand.`); }
		}
	}
	let outcome: 'removed' | 'absent' = 'absent';
	const ran = await withLock(lockPath(configLockName(global ? globalUri : vscode.Uri.file(definition.file))), async () => {
		const text = await fs.readFile(definition.file, 'utf8');
		if (codexUnterminated(text)) { throw new Error('the file has a value that is never closed; fix it by hand'); }
		const entries = codexEntries(text);
		// The server's root table and its sub-tables, by the root's own spelling (`codexTableName`).
		const table = codexTableName(name);
		const names = entries.filter(e => e.name === table || e.name.startsWith(`${table}.`)).map(e => e.name);
		if (!names.length) { return; }
		const prune = removeCodexTables(text, entries, names, (from, to) => codexRangeDeletable(text, from, to));
		if (prune.refused) { throw new Error('its table could not be told apart from the rest of the file; remove it by hand'); }
		if (!prune.changed) { return; }
		await writeFileAtomic(definition.file, prune.text);
		outcome = 'removed';
	});
	if (!ran) { throw new Error('another window is writing that file; try again'); }
	if (outcome === 'absent') { throw new Error(`no [mcp_servers.${codexTableName(name)}] table is in that file any more`); }
}
