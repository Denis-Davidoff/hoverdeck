// `chrome.declarativeNetRequest` for the browser tabs' session: the extensions' rules kept here
// and enforced on every request of a tab through the shared `webRequest` hooks (netHooks.ts),
// matched by `dnr.ts`. Electron gives an extension the API's object and enforces nothing, so the
// whole namespace is HoverDeck's (preload/extension.ts replaces Chromium's).
//
// Per extension:
// - static rulesets from the manifest's `declarative_net_request.rule_resources`, the enabled set
//   and the rules switched off within them kept until the extension updates (as Chrome);
// - dynamic rules, kept across restarts and updates;
// - session rules, in memory.
// On disk: `userData/extensions/<id>/dnr.json`, beside its versions and removed with it.
//
// A rule applies to http, https, ws and wss requests a page makes, never to an extension's own.
import type { OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, OnHeadersReceivedListenerDetails, Session, WebFrameMain } from 'electron';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import {
	applyRequestHeaders, applyResponseHeaders, compile, decide, isSafeRule, Prepared, redirectTarget, regexSupport,
	type Compiled, type Request, type ResourceType, resourceTypeOf, type Rule, RuleIndex, type RuleSource, resourceTypes, validateRule, type Verdict,
} from './dnr';
import type { ExtensionStore } from './extensions';
import { dataRedirect, serveDataRedirects } from './dataRedirect';
import { netHooks } from './netHooks';

export const dnrLimits = {
	MAX_NUMBER_OF_STATIC_RULESETS: 100,
	MAX_NUMBER_OF_ENABLED_STATIC_RULESETS: 50,
	GUARANTEED_MINIMUM_STATIC_RULES: 30000,
	MAX_NUMBER_OF_DYNAMIC_RULES: 30000,
	MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES: 5000,
	MAX_NUMBER_OF_SESSION_RULES: 30000,
	MAX_NUMBER_OF_UNSAFE_SESSION_RULES: 5000,
	MAX_NUMBER_OF_DYNAMIC_AND_SESSION_RULES: 30000,
	MAX_NUMBER_OF_REGEX_RULES: 1000,
	MAX_NUMBER_OF_DISABLED_STATIC_RULES: 5000,
	GETMATCHEDRULES_QUOTA_INTERVAL: 10,
	MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL: 20,
	DYNAMIC_RULESET_ID: '_dynamic',
	SESSION_RULESET_ID: '_session',
} as const;

/** Enabled static rules one extension may have: Chrome's guaranteed minimum and its share of the global pool. */
const staticRuleLimit = 330_000;
const requestUrls = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

interface Ruleset {
	id: string;
	path: string;
	enabled: boolean;
}

interface State {
	version: string;
	rulesets: Ruleset[];
	enabled: Set<string>;
	disabled: Map<string, Set<number>>;
	dynamic: Rule[];
	session: Rule[];
	/** Valid rules of each enabled static ruleset, compiled once. */
	statics: Map<string, Compiled[]>;
	/** The rule count of every ruleset read so far, for the limit. */
	counts: Map<string, number>;
	compiledDynamic: Compiled[];
	compiledSession: Compiled[];
	index: RuleIndex | undefined;
	generation: number;
	ready: Promise<void>;
	writing: Promise<void>;
	badgeCount: boolean;
}

interface Stored {
	version?: string;
	enabled?: string[];
	disabled?: Record<string, number[]>;
	dynamic?: Rule[];
}

interface Matched {
	rule: { ruleId: number; rulesetId: string };
	tabId: number;
	timeStamp: number;
}

export interface DnrEnvironment {
	permissions(ext: string): Set<string>;
	mayAccess(ext: string, url: string): boolean;
	/** The tab a web contents is, or -1. */
	tabIdOf(contentsId: number | undefined): number;
	/** Whether the user's click gave the extension this tab for now (`activeTab`). */
	hasActiveTab(ext: string, tabId: number): boolean;
	setBadgeCount(ext: string, tabId: number, text: string): void;
}

export class DnrHost {
	private readonly states = new Map<string, State>();
	private readonly matched = new Map<string, Matched[]>();
	private readonly counts = new Map<string, Map<number, number>>();
	private readonly redirects = new Map<number, number>();
	private readonly frameAllows = new Map<string, number>();
	private readonly matchedCalls = new Map<string, number[]>();
	private hooked = '';

	constructor(
		private readonly store: ExtensionStore,
		private readonly session: () => Session,
		private readonly env: DnrEnvironment,
	) {}

	/** Loads the rules of every active extension; again whenever the installed set changes. */
	start(): void {
		serveDataRedirects(this.session());
		this.refresh();
		this.store.onChanged(() => this.refresh());
	}

	private uses(ext: string): boolean {
		const p = this.env.permissions(ext);
		return p.has('declarativeNetRequest') || p.has('declarativeNetRequestWithHostAccess');
	}

	private refresh(): void {
		const active = new Set(this.store.activeIds().filter((id) => this.uses(id)));
		for (const id of [...this.states.keys()]) {
			const state = this.states.get(id)!;
			if (!active.has(id) || state.version !== this.store.versionOf(id)) {
				// Gone, switched off or updated: its session rules go with it, as in Chrome.
				this.states.delete(id);
				this.matched.delete(id);
				this.counts.delete(id);
			}
		}
		for (const id of active) {
			if (!this.states.has(id)) this.states.set(id, this.load(id));
		}
		this.frameAllows.clear();
		this.sync();
	}

	private load(ext: string): State {
		const version = this.store.versionOf(ext) ?? '';
		const manifest = this.store.manifestOf(ext) ?? {};
		const resources = ((manifest.declarative_net_request as { rule_resources?: unknown } | undefined)?.rule_resources);
		const rulesets: Ruleset[] = [];
		if (Array.isArray(resources)) {
			for (const item of resources.slice(0, dnrLimits.MAX_NUMBER_OF_STATIC_RULESETS)) {
				if (item && typeof item.id === 'string' && item.id && !item.id.startsWith('_') && typeof item.path === 'string' && !rulesets.some((r) => r.id === item.id)) {
					rulesets.push({ id: item.id, path: item.path, enabled: item.enabled === true });
				}
			}
		}
		const state: State = {
			version,
			rulesets,
			enabled: new Set(rulesets.filter((r) => r.enabled).map((r) => r.id)),
			disabled: new Map(),
			dynamic: [],
			session: [],
			statics: new Map(),
			counts: new Map(),
			compiledDynamic: [],
			compiledSession: [],
			index: undefined,
			generation: 0,
			ready: Promise.resolve(),
			writing: Promise.resolve(),
			badgeCount: false,
		};
		state.ready = (async () => {
			let stored: Stored = {};
			try {
				stored = JSON.parse(await readFile(this.store.dataFile(ext, 'dnr.json'), 'utf8')) as Stored;
			} catch {
				// none yet
			}
			if (Array.isArray(stored.dynamic)) {
				state.dynamic = stored.dynamic.filter((rule) => !validateRule(rule, 'dynamic')).slice(0, dnrLimits.MAX_NUMBER_OF_DYNAMIC_RULES);
			}
			// The enabled set and the switched-off rules last until the extension updates.
			if (stored.version === version) {
				if (Array.isArray(stored.enabled)) {
					state.enabled = new Set(stored.enabled.filter((id) => rulesets.some((r) => r.id === id)));
				}
				for (const [id, ruleIds] of Object.entries(stored.disabled ?? {})) {
					if (rulesets.some((r) => r.id === id) && Array.isArray(ruleIds)) {
						state.disabled.set(id, new Set(ruleIds.filter((n) => Number.isInteger(n))));
					}
				}
			}
			for (const id of state.enabled) await this.readRuleset(ext, state, id);
			this.rebuild(state);
		})().catch((error) => console.error(`[hoverdeck] declarativeNetRequest rules of ${ext} could not be read`, error));
		return state;
	}

	/** Reads and compiles one static ruleset; its invalid rules are skipped, as Chrome does. */
	private async readRuleset(ext: string, state: State, id: string): Promise<Compiled[]> {
		const cached = state.statics.get(id);
		if (cached) return cached;
		const ruleset = state.rulesets.find((r) => r.id === id);
		const root = this.store.pathOf(ext);
		if (!ruleset || !root) return [];
		const file = normalize(join(root, ruleset.path));
		if (!file.startsWith(normalize(root) + sep)) return [];
		let rules: unknown;
		try {
			rules = JSON.parse(await readFile(file, 'utf8'));
		} catch {
			rules = [];
		}
		const compiled: Compiled[] = [];
		const seen = new Set<number>();
		for (const rule of Array.isArray(rules) ? rules : []) {
			if (validateRule(rule, 'static') || seen.has((rule as Rule).id)) continue;
			seen.add((rule as Rule).id);
			compiled.push(compile(rule as Rule, id));
		}
		state.counts.set(id, compiled.length);
		if (state.enabled.has(id)) state.statics.set(id, compiled);
		return compiled;
	}

	private rebuild(state: State): void {
		state.compiledDynamic = state.dynamic.map((rule) => compile(rule, dnrLimits.DYNAMIC_RULESET_ID));
		state.compiledSession = state.session.map((rule) => compile(rule, dnrLimits.SESSION_RULESET_ID));
		const all: Compiled[] = [...state.compiledSession, ...state.compiledDynamic];
		for (const id of state.enabled) {
			const disabled = state.disabled.get(id);
			for (const compiled of state.statics.get(id) ?? []) {
				if (!disabled?.has(compiled.rule.id)) all.push(compiled);
			}
		}
		state.index = all.length ? new RuleIndex(all) : undefined;
		state.generation++;
		this.frameAllows.clear();
		this.sync();
	}

	private save(ext: string, state: State): Promise<void> {
		const data: Stored = {
			version: state.version,
			enabled: [...state.enabled],
			disabled: Object.fromEntries([...state.disabled].filter(([, ids]) => ids.size).map(([id, ids]) => [id, [...ids]])),
			dynamic: state.dynamic,
		};
		const file = this.store.dataFile(ext, 'dnr.json');
		const run = async (): Promise<void> => {
			await mkdir(dirname(file), { recursive: true });
			const temp = `${file}.${randomUUID()}.tmp`;
			await writeFile(temp, JSON.stringify(data));
			await rename(temp, file);
		};
		state.writing = state.writing.then(run, run);
		return state.writing;
	}

	// ---- the hooks ------------------------------------------------------------------------------

	private sync(): void {
		const indexes = [...this.states.values()].map((s) => s.index).filter((i): i is RuleIndex => !!i);
		const want = [indexes.length > 0, indexes.some((i) => i.hasRequestHeaders), indexes.some((i) => i.hasResponseHeaders)];
		const key = want.join();
		if (key === this.hooked) return;
		this.hooked = key;
		const hooks = netHooks(this.session());
		hooks.setBeforeRequest('dnr', want[0] ? { urls: requestUrls, run: (details) => this.beforeRequest(details) } : undefined);
		hooks.setSendHeaders('dnr', want[1] ? { urls: requestUrls, run: (details, headers) => this.sendHeaders(details, headers) } : undefined);
		hooks.setHeadersReceived('dnr', want[2] ? { urls: requestUrls, run: (details, headers) => this.headersReceived(details, headers) } : undefined);
	}

	private requestOf(details: OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails | OnHeadersReceivedListenerDetails): Request | undefined {
		const initiator = details.initiatorOrigin;
		if (initiator && /^(chrome-extension|devtools|chrome):/.test(initiator)) return undefined;
		return {
			url: details.url,
			method: details.method.toLowerCase(),
			type: resourceTypeOf(details.resourceType),
			initiator: initiator && initiator !== 'null' ? initiator : undefined,
			tabId: this.env.tabIdOf(details.webContentsId),
		};
	}

	/** Every extension's verdict, in install order (the last installed decides a redirect). */
	private verdicts(details: OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails | OnHeadersReceivedListenerDetails, request: Request): { ext: string; state: State; verdict: Verdict }[] {
		const prepared = new Prepared(request);
		const out: { ext: string; state: State; verdict: Verdict }[] = [];
		for (const [ext, state] of this.states) {
			const index = state.index;
			if (!index) continue;
			const hostOnly = !this.env.permissions(ext).has('declarativeNetRequest');
			if (hostOnly && !this.env.mayAccess(ext, request.url)) continue;
			const frameAllow = index.hasAllowAll ? this.frameAllow(ext, state, details.frame, request) : -1;
			out.push({ ext, state, verdict: decide(index, prepared, frameAllow) });
		}
		return out;
	}

	/** Whether a rule that redirects or changes headers may act on this request (Chrome asks for host access to it and its initiator). */
	private mayChange(ext: string, request: Request): boolean {
		return this.env.mayAccess(ext, request.url) && (!request.initiator || this.env.mayAccess(ext, `${request.initiator}/`));
	}

	private beforeRequest(details: OnBeforeRequestListenerDetails): { cancel: true } | { redirectURL: string } | undefined {
		const request = this.requestOf(details);
		if (!request) return undefined;
		if (request.type === 'main_frame') this.resetCount(request.tabId);
		let redirect: string | undefined;
		for (const { ext, verdict } of this.verdicts(details, request)) {
			const winner = verdict.winner;
			if (!winner) continue;
			this.record(ext, winner, request.tabId);
			const type = winner.rule.action.type;
			if (type === 'block') {
				this.count(ext, request.tabId);
				return { cancel: true };
			}
			if ((type === 'redirect' || type === 'upgradeScheme') && (type === 'upgradeScheme' || this.mayChange(ext, request))) {
				const target = redirectTarget(winner, request, ext);
				if (target) {
					redirect = target.startsWith('data:') ? dataRedirect(this.session(), target) : target;
					this.count(ext, request.tabId);
				}
			}
		}
		if (!redirect) return undefined;
		// A rule that sends a request back to where it came from cannot loop for ever.
		const times = (this.redirects.get(details.id) ?? 0) + 1;
		if (this.redirects.size > 5000) this.redirects.clear();
		this.redirects.set(details.id, times);
		return times <= 10 ? { redirectURL: redirect } : undefined;
	}

	private sendHeaders(details: OnBeforeSendHeadersListenerDetails, headers: Record<string, string>): Record<string, string> | undefined {
		const request = this.requestOf(details);
		if (!request) return undefined;
		let out: Record<string, string> | undefined;
		// The last installed extension acts first, as in Chrome.
		for (const { ext, verdict } of this.verdicts(details, request).reverse()) {
			const rules = verdict.headers.filter((r) => r.rule.action.requestHeaders?.length);
			if (!rules.length || !this.mayChange(ext, request)) continue;
			const next = applyRequestHeaders(out ?? headers, rules);
			if (next) {
				out = next;
				for (const rule of rules) this.record(ext, rule, request.tabId);
			}
		}
		return out;
	}

	private headersReceived(details: OnHeadersReceivedListenerDetails, headers: Record<string, string[]>): Record<string, string[]> | undefined {
		const request = this.requestOf(details);
		if (!request) return undefined;
		let out: Record<string, string[]> | undefined;
		for (const { ext, verdict } of this.verdicts(details, request).reverse()) {
			const rules = verdict.headers.filter((r) => r.rule.action.responseHeaders?.length);
			if (!rules.length || !this.mayChange(ext, request)) continue;
			const next = applyResponseHeaders(out ?? headers, rules);
			if (next) {
				out = next;
				for (const rule of rules) this.record(ext, rule, request.tabId);
			}
		}
		return out;
	}

	/**
	 * The priority of an `allowAllRequests` rule that matched the document the request comes from,
	 * or a document around it; -1 for none. Each frame's document is judged as its navigation
	 * was (its address, `main_frame` or `sub_frame`, initiated by its parent), and the answer is
	 * kept per frame and document.
	 */
	private frameAllow(ext: string, state: State, frame: WebFrameMain | null | undefined, request: Request): number {
		let current: WebFrameMain | null | undefined;
		try {
			// A navigation is judged on its own (its rules matched it directly); a frame being loaded
			// inherits from the frames around it.
			current = request.type === 'main_frame' ? null : request.type === 'sub_frame' ? (frame?.parent ?? frame) : frame;
		} catch {
			current = null;
		}
		let best = -1;
		for (let depth = 0; current && depth < 20; depth++) {
			let url = '';
			let parent: WebFrameMain | null = null;
			let key = '';
			try {
				url = current.url;
				parent = current.parent;
				key = `${ext}|${state.generation}|${current.processId}:${current.routingId}|${url}`;
			} catch {
				break;
			}
			if (/^(https?|wss?):/.test(url)) {
				let priority = this.frameAllows.get(key);
				if (priority === undefined) {
					priority = -1;
					const verdict = decide(state.index!, new Prepared({ url, method: 'get', type: parent ? 'sub_frame' : 'main_frame', initiator: parent ? originOf(documentUrlOf(parent)) : undefined, tabId: request.tabId }));
					if (verdict.winner?.rule.action.type === 'allowAllRequests') priority = verdict.winner.priority;
					if (this.frameAllows.size > 4000) this.frameAllows.clear();
					this.frameAllows.set(key, priority);
				}
				best = Math.max(best, priority);
			}
			current = parent;
		}
		return best;
	}

	// ---- what matched --------------------------------------------------------------------------

	private record(ext: string, compiled: Compiled, tabId: number): void {
		let list = this.matched.get(ext);
		if (!list) {
			list = [];
			this.matched.set(ext, list);
		}
		const now = Date.now();
		list.push({ rule: { ruleId: compiled.rule.id, rulesetId: compiled.rulesetId }, tabId, timeStamp: now });
		if (list.length > 2000 || (list[0] && now - list[0].timeStamp > 5 * 60_000)) {
			this.matched.set(ext, list.filter((m) => now - m.timeStamp <= 5 * 60_000).slice(-1000));
		}
	}

	private count(ext: string, tabId: number): void {
		const state = this.states.get(ext);
		if (tabId < 0 || !state?.badgeCount) return;
		let tabs = this.counts.get(ext);
		if (!tabs) {
			tabs = new Map();
			this.counts.set(ext, tabs);
		}
		const value = (tabs.get(tabId) ?? 0) + 1;
		tabs.set(tabId, value);
		this.env.setBadgeCount(ext, tabId, String(value));
	}

	private resetCount(tabId: number): void {
		if (tabId < 0) return;
		for (const [ext, tabs] of this.counts) {
			if (tabs.delete(tabId)) this.env.setBadgeCount(ext, tabId, '');
		}
	}

	// ---- the API -------------------------------------------------------------------------------

	async call(ext: string, method: string, args: unknown[]): Promise<unknown> {
		const permissions = this.env.permissions(ext);
		const feedback = permissions.has('declarativeNetRequestFeedback');
		if (!this.uses(ext) && !(feedback && method === 'getMatchedRules')) {
			throw new Error('You do not have permission to use this API. Add "declarativeNetRequest" to the manifest\'s permissions.');
		}
		let state = this.states.get(ext);
		if (!state) {
			this.refresh();
			state = this.states.get(ext);
		}
		if (!state) throw new Error('The extension is not active.');
		await state.ready;
		const a0 = (args[0] ?? {}) as Record<string, unknown>;
		switch (method) {
			case 'updateDynamicRules':
				return this.update(ext, state, 'dynamic', a0);
			case 'updateSessionRules':
				return this.update(ext, state, 'session', a0);
			case 'getDynamicRules':
				return filterRules(state.dynamic, a0);
			case 'getSessionRules':
				return filterRules(state.session, a0);
			case 'getEnabledRulesets':
				return state.rulesets.filter((r) => state!.enabled.has(r.id)).map((r) => r.id);
			case 'updateEnabledRulesets':
				return this.updateEnabled(ext, state, a0);
			case 'updateStaticRules':
				return this.updateStatic(ext, state, a0);
			case 'getDisabledRuleIds': {
				const id = this.rulesetId(state, a0.rulesetId);
				return [...(state.disabled.get(id) ?? [])];
			}
			case 'getAvailableStaticRuleCount':
				return Math.max(0, staticRuleLimit - await this.enabledCount(ext, state, state.enabled));
			case 'isRegexSupported':
				return regexSupport(a0.regex);
			case 'setExtensionActionOptions': {
				if (typeof a0.displayActionCountAsBadgeText === 'boolean') {
					state.badgeCount = a0.displayActionCountAsBadgeText;
					if (!state.badgeCount) {
						for (const tabId of this.counts.get(ext)?.keys() ?? []) this.env.setBadgeCount(ext, tabId, '');
						this.counts.delete(ext);
					}
				}
				const update = a0.tabUpdate as { tabId?: unknown; increment?: unknown } | undefined;
				if (update && typeof update.tabId === 'number' && typeof update.increment === 'number' && state.badgeCount) {
					const tabs = this.counts.get(ext) ?? new Map<number, number>();
					this.counts.set(ext, tabs);
					const value = Math.max(0, (tabs.get(update.tabId) ?? 0) + update.increment);
					tabs.set(update.tabId, value);
					this.env.setBadgeCount(ext, update.tabId, value ? String(value) : '');
				}
				return undefined;
			}
			case 'getMatchedRules': {
				const tabId = typeof a0.tabId === 'number' ? a0.tabId : undefined;
				if (!feedback && !(tabId !== undefined && this.env.hasActiveTab(ext, tabId))) {
					throw new Error('The extension must have the "declarativeNetRequestFeedback" permission, or "activeTab" granted for the tab.');
				}
				const now = Date.now();
				const calls = (this.matchedCalls.get(ext) ?? []).filter((t) => now - t < dnrLimits.GETMATCHEDRULES_QUOTA_INTERVAL * 60_000);
				if (!feedback && calls.length >= dnrLimits.MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL) {
					throw new Error('This request exceeds the MAX_GETMATCHEDRULES_CALLS_PER_INTERVAL quota.');
				}
				calls.push(now);
				this.matchedCalls.set(ext, calls);
				const since = typeof a0.minTimeStamp === 'number' ? a0.minTimeStamp : 0;
				return { rulesMatchedInfo: (this.matched.get(ext) ?? []).filter((m) => m.timeStamp >= since && (tabId === undefined || m.tabId === tabId)) };
			}
			case 'testMatchOutcome': {
				const url = typeof a0.url === 'string' ? a0.url : '';
				const type = typeof a0.type === 'string' && (resourceTypes as readonly string[]).includes(a0.type) ? a0.type as ResourceType : undefined;
				if (!url || !type) throw new Error('A request needs a "url" and a "type".');
				const request: Request = { url, type, method: typeof a0.method === 'string' ? a0.method.toLowerCase() : 'get', initiator: typeof a0.initiator === 'string' ? a0.initiator : undefined, tabId: typeof a0.tabId === 'number' ? a0.tabId : -1 };
				const verdict = state.index ? decide(state.index, new Prepared(request)) : undefined;
				const rules = verdict ? [...(verdict.winner ? [verdict.winner] : []), ...verdict.headers] : [];
				return { matchedRules: rules.map((c) => ({ ruleId: c.rule.id, rulesetId: c.rulesetId })) };
			}
			default:
				throw new Error(`declarativeNetRequest.${method} is not supported.`);
		}
	}

	private rulesetId(state: State, id: unknown): string {
		if (typeof id !== 'string' || !state.rulesets.some((r) => r.id === id)) throw new Error(`Invalid ruleset id: ${String(id)}.`);
		return id;
	}

	private async update(ext: string, state: State, source: RuleSource, options: Record<string, unknown>): Promise<void> {
		const remove = new Set(Array.isArray(options.removeRuleIds) ? options.removeRuleIds.filter((n): n is number => Number.isInteger(n)) : []);
		const add = Array.isArray(options.addRules) ? options.addRules : [];
		const current = (source === 'dynamic' ? state.dynamic : state.session).filter((rule) => !remove.has(rule.id));
		const ids = new Set(current.map((rule) => rule.id));
		for (const rule of add) {
			const error = validateRule(rule, source);
			if (error) throw new Error(error);
			if (ids.has((rule as Rule).id)) throw new Error(`Rule with id ${(rule as Rule).id} does not have a unique ID.`);
			ids.add((rule as Rule).id);
		}
		const next = [...current, ...(add as Rule[]).map((rule) => structuredClone(rule))];
		const max = source === 'dynamic' ? dnrLimits.MAX_NUMBER_OF_DYNAMIC_RULES : dnrLimits.MAX_NUMBER_OF_SESSION_RULES;
		const maxUnsafe = source === 'dynamic' ? dnrLimits.MAX_NUMBER_OF_UNSAFE_DYNAMIC_RULES : dnrLimits.MAX_NUMBER_OF_UNSAFE_SESSION_RULES;
		if (next.length > max) throw new Error(`${source === 'dynamic' ? 'Dynamic' : 'Session'} rule count exceeded.`);
		if (next.filter((rule) => !isSafeRule(rule)).length > maxUnsafe) throw new Error(`${source === 'dynamic' ? 'Dynamic' : 'Session'} unsafe rule count exceeded.`);
		const other = source === 'dynamic' ? state.session : state.dynamic;
		if ([...next, ...other].filter((rule) => rule.condition.regexFilter !== undefined).length > dnrLimits.MAX_NUMBER_OF_REGEX_RULES) {
			throw new Error('Regular expression rule count exceeded.');
		}
		if (source === 'dynamic') {
			state.dynamic = next;
			this.rebuild(state);
			await this.save(ext, state);
		} else {
			state.session = next;
			this.rebuild(state);
		}
	}

	private async enabledCount(ext: string, state: State, ids: Iterable<string>): Promise<number> {
		let total = 0;
		for (const id of ids) {
			if (!state.counts.has(id)) await this.readRuleset(ext, state, id);
			total += state.counts.get(id) ?? 0;
		}
		return total;
	}

	private async updateEnabled(ext: string, state: State, options: Record<string, unknown>): Promise<void> {
		const disable = (Array.isArray(options.disableRulesetIds) ? options.disableRulesetIds : []).map((id) => this.rulesetId(state, id));
		const enable = (Array.isArray(options.enableRulesetIds) ? options.enableRulesetIds : []).map((id) => this.rulesetId(state, id));
		const next = new Set(state.enabled);
		for (const id of disable) next.delete(id);
		for (const id of enable) next.add(id);
		if (next.size > dnrLimits.MAX_NUMBER_OF_ENABLED_STATIC_RULESETS) {
			throw new Error('The number of enabled static rulesets exceeds the limit.');
		}
		if (await this.enabledCount(ext, state, next) > staticRuleLimit) {
			throw new Error('The set of enabled rulesets exceeds the rule count limit.');
		}
		state.enabled = next;
		for (const id of [...state.statics.keys()]) if (!next.has(id)) state.statics.delete(id);
		for (const id of next) {
			if (!state.statics.has(id)) {
				state.counts.delete(id);
				await this.readRuleset(ext, state, id);
			}
		}
		this.rebuild(state);
		await this.save(ext, state);
	}

	private async updateStatic(ext: string, state: State, options: Record<string, unknown>): Promise<void> {
		const id = this.rulesetId(state, options.rulesetId);
		const set = new Set(state.disabled.get(id) ?? []);
		for (const n of Array.isArray(options.enableRuleIds) ? options.enableRuleIds : []) if (Number.isInteger(n)) set.delete(n as number);
		for (const n of Array.isArray(options.disableRuleIds) ? options.disableRuleIds : []) if (Number.isInteger(n)) set.add(n as number);
		const others = [...state.disabled].filter(([key]) => key !== id).reduce((sum, [, ids]) => sum + ids.size, 0);
		if (others + set.size > dnrLimits.MAX_NUMBER_OF_DISABLED_STATIC_RULES) {
			throw new Error('The number of disabled static rules exceeds the limit.');
		}
		state.disabled.set(id, set);
		this.rebuild(state);
		await this.save(ext, state);
	}
}

function filterRules(rules: Rule[], filter: Record<string, unknown>): Rule[] {
	const ids = Array.isArray(filter.ruleIds) ? new Set(filter.ruleIds) : undefined;
	return rules.filter((rule) => !ids || ids.has(rule.id)).map((rule) => structuredClone(rule));
}

/** A frame's document address, or its parent's for `about:blank` and `srcdoc`, which take their origin. */
function documentUrlOf(frame: WebFrameMain): string {
	let current: WebFrameMain | null = frame;
	for (let depth = 0; current && depth < 20; depth++) {
		const url = current.url;
		if (url && !/^about:/.test(url)) return url;
		current = current.parent;
	}
	return '';
}

function originOf(url: string): string | undefined {
	try {
		const origin = new URL(url).origin;
		return origin && origin !== 'null' ? origin : undefined;
	} catch {
		return undefined;
	}
}
