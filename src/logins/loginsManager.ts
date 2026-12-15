/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

/*
 * Chat Settings → Logins: what the chat's webview is shown of the vault, and
 * what it may ask for. No imports, so both builds and `npm test` read it.
 *
 * **No password ever crosses this boundary**, in either direction. The view
 * gets origins, usernames, titles and dates; copying a password, or changing
 * one, is done by the extension host (the host clipboard, an input box it
 * shows), so the webview never holds one.
 */

export interface LoginsViewLogin {
	readonly id: string;
	readonly origin: string;
	readonly username: string;
	readonly title?: string;
	readonly updated: number;
	readonly lastUsed?: number;
	/** What agents may do with this login; absent is `off`. */
	readonly agentAccess?: LoginAgentAccess;
}

// --- agent access -------------------------------------------------------------

/**
 * What the agents on the MCP server may do with one saved login. Two
 * permissions, each on its own, and **neither gives an agent the password**:
 *
 * - `list` — see the account (site, username, title) through
 *   `browser_list_credentials`;
 * - `fill` — have the extension fill the login into the sign-in form of the
 *   page in the agent's tab (`browser_sign_in`). The password goes from
 *   the vault into the page's field; the tool answers only what was filled.
 *
 * Each is asked about every time (`ask`) or allowed (`allow`), and either way
 * may end at a time (`until`) and, for `allow`, after a number of uses
 * (`uses`), after which it asks again. A grant names every agent or some.
 */
export type AgentPermissionMode = 'off' | 'ask' | 'allow';
export const agentPermissionModes: readonly AgentPermissionMode[] = ['off', 'ask', 'allow'];
export type AgentPermissionKind = 'list' | 'fill';

export interface AgentPermission {
	readonly mode: Exclude<AgentPermissionMode, 'off'>;
	/** Milliseconds since the epoch after which the permission is gone. Absent: until taken away. */
	readonly until?: number;
	/** `allow` only: uses left without asking; at 0 it asks again. Absent: no limit. */
	readonly uses?: number;
}

/** The MCP client kinds (`ClientKind` in mcpProtocol.ts, written again: a leaf may not import it). */
export const agentAccessAgents = ['claude', 'codex', 'gemini', 'opencode', 'pi', 'openrouter', 'other'] as const;
export type AgentAccessAgent = typeof agentAccessAgents[number];

export interface LoginAgentAccess {
	/** Every agent, or only these. Never empty. */
	readonly agents: 'all' | readonly AgentAccessAgent[];
	readonly list?: AgentPermission;
	readonly fill?: AgentPermission;
}

/** The longest a permission may run, and the most uses one may count. */
export const agentAccessMaxMs = 366 * 24 * 60 * 60 * 1000;
export const agentAccessMaxUses = 1000;

function readPermission(raw: any): AgentPermission | undefined {
	if (!raw || typeof raw !== 'object' || (raw.mode !== 'ask' && raw.mode !== 'allow')) {
		return undefined;
	}
	if (raw.until !== undefined && !(Number.isSafeInteger(raw.until) && raw.until > 0)) {
		return undefined;
	}
	if (raw.uses !== undefined && !(Number.isSafeInteger(raw.uses) && raw.uses >= 0 && raw.uses <= agentAccessMaxUses)) {
		return undefined;
	}
	return {
		mode: raw.mode,
		...(raw.until !== undefined ? { until: raw.until } : {}),
		...(raw.uses !== undefined && raw.mode === 'allow' ? { uses: raw.uses } : {}),
	};
}

/** One stored grant, or `undefined` when it is not a well-formed one or allows nothing. */
export function readLoginAgentAccess(raw: any): LoginAgentAccess | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	let agents: LoginAgentAccess['agents'];
	if (raw.agents === 'all') {
		agents = 'all';
	} else if (Array.isArray(raw.agents)) {
		const named = agentAccessAgents.filter(agent => raw.agents.includes(agent));
		if (!named.length) {
			return undefined;
		}
		agents = named;
	} else {
		return undefined;
	}
	const list = raw.list === undefined ? undefined : readPermission(raw.list);
	const fill = raw.fill === undefined ? undefined : readPermission(raw.fill);
	if ((raw.list !== undefined && !list) || (raw.fill !== undefined && !fill) || (!list && !fill)) {
		return undefined;
	}
	return { agents, ...(list ? { list } : {}), ...(fill ? { fill } : {}) };
}

/** The stored grants by login id, read entry by entry: a malformed one is dropped. */
export function readAgentAccessStore(raw: unknown): Map<string, LoginAgentAccess> {
	const map = new Map<string, LoginAgentAccess>();
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
			const access = id.length > 0 && id.length <= 200 ? readLoginAgentAccess(value) : undefined;
			if (access) {
				map.set(id, access);
			}
		}
	}
	return map;
}

/**
 * What one agent may do now: `off` for an agent the grant does not name and
 * for a permission past its `until`; `ask` for an `allow` whose uses are spent.
 */
export function agentPermissionFor(access: LoginAgentAccess | undefined, agent: string, kind: AgentPermissionKind, now = Date.now()): AgentPermissionMode {
	const permission = access?.[kind];
	if (!access || !permission || (permission.until !== undefined && now >= permission.until)) {
		return 'off';
	}
	if (access.agents !== 'all' && !(access.agents as readonly string[]).includes(agent)) {
		return 'off';
	}
	return permission.mode === 'allow' && permission.uses === 0 ? 'ask' : permission.mode;
}

/** The grant after one use made without asking: one fewer, when uses are counted. */
export function spendAgentPermission(access: LoginAgentAccess, kind: AgentPermissionKind): LoginAgentAccess {
	const permission = access[kind];
	if (!permission || permission.mode !== 'allow' || permission.uses === undefined) {
		return access;
	}
	return { ...access, [kind]: { ...permission, uses: Math.max(0, permission.uses - 1) } };
}

/** The grant with every permission past its `until` taken out, or `undefined` when nothing is left. */
export function liveAgentAccess(access: LoginAgentAccess, now = Date.now()): LoginAgentAccess | undefined {
	const live = (p: AgentPermission | undefined) => p && (p.until === undefined || now < p.until) ? p : undefined;
	const list = live(access.list);
	const fill = live(access.fill);
	return list || fill ? { agents: access.agents, ...(list ? { list } : {}), ...(fill ? { fill } : {}) } : undefined;
}

/**
 * How the view asks for one permission: a mode, and how long and how many
 * times. The host turns `durationMs` into `until` by its own clock.
 */
export interface AgentPermissionRequest {
	readonly mode: AgentPermissionMode;
	readonly durationMs?: number;
	/** Retain the current expiration when only the mode or use limit changes. */
	readonly keepDuration?: true;
	readonly uses?: number;
	/**
	 * Keep the uses left as the host holds them now. An editor left open while an
	 * agent signed in holds the count from when it opened, and sending that back
	 * returned the uses the agent had spent.
	 */
	readonly keepUses?: true;
}

function readPermissionRequest(raw: any): AgentPermissionRequest | undefined {
	if (raw === undefined || raw === null) {
		return { mode: 'off' };
	}
	if (typeof raw !== 'object' || !agentPermissionModes.includes(raw.mode)) {
		return undefined;
	}
	if (raw.mode === 'off') {
		return { mode: 'off' };
	}
	if (raw.durationMs !== undefined && !(Number.isSafeInteger(raw.durationMs) && raw.durationMs > 0 && raw.durationMs <= agentAccessMaxMs)) {
		return undefined;
	}
	if (raw.uses !== undefined && !(Number.isSafeInteger(raw.uses) && raw.uses >= 0 && raw.uses <= agentAccessMaxUses)) {
		return undefined;
	}
	return {
		mode: raw.mode,
		...(raw.durationMs !== undefined ? { durationMs: raw.durationMs } : raw.keepDuration === true ? { keepDuration: true as const } : {}),
		...(raw.uses !== undefined && raw.mode === 'allow' ? { uses: raw.uses } : {}),
		...(raw.keepUses === true && raw.uses === undefined && raw.mode === 'allow' ? { keepUses: true as const } : {}),
	};
}

/** A request from the view turned into the grant to store, or `undefined` for none. */
export function grantFromRequest(agents: LoginAgentAccess['agents'], list: AgentPermissionRequest, fill: AgentPermissionRequest, now = Date.now()): LoginAgentAccess | undefined {
	const permission = (request: AgentPermissionRequest): AgentPermission | undefined => request.mode === 'off' ? undefined : {
		mode: request.mode,
		...(request.durationMs !== undefined ? { until: now + request.durationMs } : {}),
		...(request.uses !== undefined && request.mode === 'allow' ? { uses: request.uses } : {}),
	};
	const l = permission(list);
	const f = permission(fill);
	return l || f ? { agents, ...(l ? { list: l } : {}), ...(f ? { fill: f } : {}) } : undefined;
}

export interface LoginsViewPasskey {
	readonly id: string;
	readonly rpId: string;
	readonly userName: string;
	readonly created: number;
}

export interface LoginsSettings {
	readonly enabled: boolean;
	readonly offerToSave: boolean;
	readonly showSuggestions: boolean;
	readonly autofillOnPageLoad: boolean;
	readonly passkeys: boolean;
}

export type LoginsSettingKey = keyof LoginsSettings;

export const loginsSettingKeys: readonly LoginsSettingKey[] = ['enabled', 'offerToSave', 'showSuggestions', 'autofillOnPageLoad', 'passkeys'];

export interface LoginsView {
	readonly logins: readonly LoginsViewLogin[];
	readonly passkeys: readonly LoginsViewPasskey[];
	readonly neverSave: readonly string[];
	/** Entries this build cannot read; kept, exported, never shown. */
	readonly unreadable: number;
	readonly settings: LoginsSettings;
	/** The vault could not be read at all. */
	readonly error?: string;
}

export type LoginOperation = 'copyUser' | 'copyPassword' | 'password' | 'username' | 'title' | 'open' | 'delete';

export type LoginsAction =
	| { readonly action: 'login'; readonly id: string; readonly op: LoginOperation }
	| { readonly action: 'deletePasskey'; readonly id: string }
	| { readonly action: 'offerAgain'; readonly origin: string }
	| { readonly action: 'import' | 'export' | 'saveFromPage' }
	| { readonly action: 'set'; readonly key: LoginsSettingKey; readonly value: boolean }
	/** Both permissions `off` takes every agent's access away. A permission left as it was is sent as `keep`. */
	| {
		readonly action: 'agentAccess'; readonly id: string; readonly agents: LoginAgentAccess['agents'];
		readonly list: AgentPermissionRequest | 'keep'; readonly fill: AgentPermissionRequest | 'keep';
	};

const loginOperations: readonly LoginOperation[] = ['copyUser', 'copyPassword', 'password', 'username', 'title', 'open', 'delete'];

/** An action as the view sent it, or `undefined` when it is not a well-formed one. */
export function readLoginsAction(raw: any): LoginsAction | undefined {
	const id = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
	switch (raw?.action) {
		case 'login':
			return id(raw.id) && loginOperations.includes(raw.op) ? { action: 'login', id: raw.id, op: raw.op } : undefined;
		case 'deletePasskey':
			return id(raw.id) ? { action: 'deletePasskey', id: raw.id } : undefined;
		case 'offerAgain':
			return typeof raw.origin === 'string' && raw.origin.length <= 2048 ? { action: 'offerAgain', origin: raw.origin } : undefined;
		case 'import':
		case 'export':
		case 'saveFromPage':
			return { action: raw.action };
		case 'agentAccess': {
			if (!id(raw.id)) {
				return undefined;
			}
			let agents: LoginAgentAccess['agents'];
			if (raw.agents === 'all') {
				agents = 'all';
			} else if (Array.isArray(raw.agents) && raw.agents.every((a: unknown) => (agentAccessAgents as readonly unknown[]).includes(a))) {
				agents = agentAccessAgents.filter(agent => raw.agents.includes(agent));
			} else {
				return undefined;
			}
			const list = raw.list === 'keep' ? 'keep' : readPermissionRequest(raw.list);
			const fill = raw.fill === 'keep' ? 'keep' : readPermissionRequest(raw.fill);
			if (!list || !fill || (agents !== 'all' && agents.length === 0 && (list === 'keep' || list.mode !== 'off' || fill === 'keep' || fill.mode !== 'off'))) {
				return undefined;
			}
			return { action: 'agentAccess', id: raw.id, agents, list, fill };
		}
		case 'set':
			return loginsSettingKeys.includes(raw.key) && typeof raw.value === 'boolean' ? { action: 'set', key: raw.key, value: raw.value } : undefined;
	}
	return undefined;
}

/** What the logins feature offers the chat. */
export interface LoginsManager {
	view(): Promise<LoginsView>;
	/** Carries out an action; resolves once it is done or refused (the refusal said in the status bar). */
	act(action: LoginsAction): Promise<void>;
	onDidChange(listener: () => void): { dispose(): void };
}

/** A saved login as an agent may see it: never the password. */
export interface AgentLogin {
	readonly id: string;
	readonly origin: string;
	readonly username: string;
	readonly title?: string;
	/** `exact`: saved for this very origin; `sameHost`: the same site on another port or scheme, or with/without `www.` (`siteOf`). Absent with no site given. */
	readonly match?: 'exact' | 'sameHost';
	/** Whether `browser_sign_in` may sign in with it: after asking the user, without asking, or not at all. */
	readonly fill: 'ask' | 'allow' | 'off';
}

/** Where an agent's sign-in stopped. `done` when it is signed in. */
export type SignInStage = 'username' | 'password' | 'code' | 'captcha' | 'consent' | 'account' | 'staySignedIn' | 'done';

/** Why a sign-in stopped short. */
export type SignInReason = 'no_login' | 'not_allowed' | 'user_declined' | 'needs_code' | 'needs_user'
	| 'rejected' | 'timeout' | 'no_form' | 'wrong_code' | 'no_account_match' | 'choose_account';

/** What `browser_sign_in` asks for. */
export interface SignInRequest {
	/** An id from `browser_list_credentials` or `SignInResult.accounts`. */
	readonly id?: string;
	/** A username, part of one, or the login's name. */
	readonly account?: string;
	/** A one-time code the user gave in the chat, for the code step. */
	readonly code?: string;
	readonly staySignedIn: boolean;
	/** How long each next step may take to appear. */
	readonly timeoutMs: number;
}

/** What `browser_sign_in` answers. Never a password; the username only where the agent may see it. */
export interface SignInResult {
	readonly signedIn: boolean;
	readonly stage: SignInStage;
	readonly reason?: SignInReason;
	readonly username?: string;
	/** Fillable accounts visible to the agent when a selection is required. */
	readonly accounts?: readonly Pick<AgentLogin, 'id' | 'origin' | 'username' | 'title'>[];
	readonly url?: string;
	/** The steps it went through, in order. */
	readonly steps: readonly SignInStage[];
	/** The exact next call, for a model to follow rather than improvise. */
	readonly next: string;
}

/**
 * The login an `account` hint names among `logins`: an exact username, then an
 * exact login name, then a username or name holding it — case aside. Several on
 * the best tier are all returned, and the agent picks among the visible matches.
 */
export function matchAccount<T extends { readonly username: string; readonly title?: string }>(logins: readonly T[], hint: string): T[] {
	const wanted = hint.trim().toLowerCase();
	if (!wanted) {
		return [...logins];
	}
	const tiers: ((l: T) => boolean)[] = [
		l => l.username.toLowerCase() === wanted,
		l => (l.title ?? '').toLowerCase() === wanted,
		l => l.username.toLowerCase().startsWith(wanted) || l.username.toLowerCase().split('@')[0] === wanted,
		l => l.username.toLowerCase().includes(wanted) || (l.title ?? '').toLowerCase().includes(wanted),
	];
	// A single character names nothing: only an exact username or login name then.
	if (wanted.length < 2) {
		tiers.splice(2);
	}
	for (const tier of tiers) {
		const found = logins.filter(tier);
		if (found.length) {
			return found;
		}
	}
	return [];
}

/**
 * The exact next step for a model, by where a sign-in stopped. Written for an
 * agent that improvises otherwise: it names the call, and says what not to do
 * where the wrong move costs the user (a locked account, an app given access).
 */
export function signInNext(stage: SignInStage, reason: SignInReason | undefined, host: string, hasAccounts = false): string {
	if (!reason) {
		return 'Signed in. Read the page (browser_snapshot or browser_text) and carry on with what the user asked.';
	}
	switch (reason) {
		case 'needs_code':
			return 'The site asks for a one-time code (2FA). Ask the user for the code, then call browser_sign_in({ code: "<the code>" }); '
				+ 'or ask them to type it in the browser and call browser_wait_for_login.';
		case 'wrong_code':
			return 'The code was not accepted. Ask the user for a new code and call browser_sign_in({ code }) once more; do not guess codes.';
		case 'needs_user':
			return stage === 'captcha'
				? 'The site shows a captcha. Ask the user to solve it in the browser, then call browser_wait_for_login. Never try to solve it yourself.'
				: stage === 'consent'
					? 'The site asks the user to grant an app access to their account. Tell the user what it asks for and let them decide in the browser; never accept it yourself. Then call browser_wait_for_login.'
					: `The page needs the user (${stage === 'account' ? 'pick the account' : 'answer the prompt'}). Ask them to do it in the browser, then call browser_wait_for_login.`;
		case 'no_login':
			return `No saved login for ${host} is shared with you. Ask the user to sign in themselves in the browser, then call browser_wait_for_login. `
				+ 'They can also save the login and share it with agents in Chat Settings → Logins & passkeys.';
		case 'not_allowed':
			return `Logins for ${host} are saved, but the user has not let agents sign in with them. Ask the user to sign in themselves, then call browser_wait_for_login; `
				+ 'or to allow it in Chat Settings → Logins & passkeys.';
		case 'user_declined':
			return 'The user declined. Stop and tell them; do not ask again, and do not ask them to sign in, unless they say so.';
		case 'choose_account':
			return hasAccounts
				? 'Choose an account from accounts using the user’s request and task context, then call browser_sign_in({ id }) on the same tab. Respect any account the user named.'
				: 'No matching account is visible under your current permissions. If the task gives you a full username or login name you have not tried, call browser_sign_in({ account }); otherwise ask the user to sign in in the browser, then call browser_wait_for_login.';
		case 'no_account_match':
			return `None of the saved logins you may sign in with on ${host} matches that account (or that id). `
				+ 'Check the account against the user’s request or call browser_list_credentials, then retry with the correct account or id.';
		case 'rejected':
			return 'The site refused the saved credentials (wrong password, or the account is locked). Tell the user; do not retry — '
				+ 'another attempt with the same password can lock the account.';
		case 'timeout':
			return 'The next step did not appear in time. Call browser_snapshot to see the page, then browser_sign_in again: it resumes at the current step.';
		case 'no_form':
			return 'No sign-in form on this page. If the page already shows the user signed in, carry on. Otherwise open the sign-in page '
				+ '(it may be behind a "Sign in" button: browser_click it), then call browser_sign_in again.';
	}
}

/**
 * What the MCP tools reach of saved logins. The tab is the caller's browser
 * tab, resolved by the server under the caller's own rules; typed loosely
 * here, since this leaf imports nothing.
 */
export interface AgentLoginsPort {
	/** `hidden`: logins for the site the agent may sign in with but not see listed. */
	list(agent: string, site: string | undefined): Promise<{ readonly site?: string; readonly logins: readonly AgentLogin[]; readonly declined?: boolean; readonly hidden?: number }>;
	signIn(agent: string, request: SignInRequest, tab: unknown, signal?: AbortSignal): Promise<SignInResult>;
}

let currentAgentPort: AgentLoginsPort | undefined;

export function setAgentLogins(port: AgentLoginsPort | undefined): void {
	currentAgentPort = port;
}

/** Saved logins for the MCP tools, once the feature is running. */
export function agentLogins(): AgentLoginsPort | undefined {
	return currentAgentPort;
}

let current: LoginsManager | undefined;

export function setLoginsManager(manager: LoginsManager | undefined): void {
	current = manager;
}

/** The logins feature, once it is running. */
export function loginsManager(): LoginsManager | undefined {
	return current;
}
