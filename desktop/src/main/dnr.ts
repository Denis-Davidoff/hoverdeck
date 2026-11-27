// Chrome's `declarativeNetRequest`, evaluated by HoverDeck. Electron 45 gives an extension the
// API's object and enforces none of its rules (measured: a one-rule extension blocked nothing),
// so an MV3 ad blocker installed and ran and let every advertisement through. The rules are kept
// in main (`dnrHost.ts`) and matched here, the way Chrome documents them:
//
// - a rule matches a request by `urlFilter` (Chrome's pattern syntax: `||`, `|`, `*`, `^`) or
//   `regexFilter`, its request and initiator domains (a domain covers its subdomains), resource
//   types (unspecified means every type but `main_frame`), methods, tab ids and `domainType`;
// - of one extension's matching rules the highest priority wins, ties broken by action:
//   allow, allowAllRequests, block, upgradeScheme, redirect;
// - an `allowAllRequests` rule that matched a frame's navigation acts as an allow of its
//   priority for every request of that frame and the frames inside it;
// - `modifyHeaders` rules apply when their priority is above every matching allow, highest
//   first, and once a header was set or removed a lower rule leaves it alone (appends follow
//   appends).
//
// Thousands of rules are tested per request only through an index: each `urlFilter` is filed
// under one token it must contain whole (a run of letters, digits and `%` bounded on both sides
// in the pattern), a request looks up the tokens of its own URL, and only those rules, plus the
// few with no token, are tested. A rule's regular expression is compiled the first time it is a
// candidate.
//
// Leaf module: no `electron`, under test.

export type ResourceType =
	| 'main_frame' | 'sub_frame' | 'stylesheet' | 'script' | 'image' | 'font' | 'object' | 'xmlhttprequest'
	| 'ping' | 'csp_report' | 'media' | 'websocket' | 'webtransport' | 'webbundle' | 'other';

export const resourceTypes: readonly ResourceType[] = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'];
const resourceTypeSet = new Set<string>(resourceTypes);
const methods = new Set(['connect', 'delete', 'get', 'head', 'options', 'patch', 'post', 'put', 'other']);
export type ActionType = 'block' | 'redirect' | 'allow' | 'upgradeScheme' | 'modifyHeaders' | 'allowAllRequests';
const actionTypes = new Set<string>(['block', 'redirect', 'allow', 'upgradeScheme', 'modifyHeaders', 'allowAllRequests']);
/** Lower wins a tie of priorities. */
const actionRank: Record<ActionType, number> = { allow: 0, allowAllRequests: 1, block: 2, upgradeScheme: 3, redirect: 4, modifyHeaders: 5 };

export interface HeaderInfo {
	header: string;
	operation: 'append' | 'set' | 'remove';
	value?: string;
}

export interface Redirect {
	url?: string;
	extensionPath?: string;
	regexSubstitution?: string;
	transform?: {
		scheme?: string;
		host?: string;
		port?: string;
		path?: string;
		query?: string;
		fragment?: string;
		username?: string;
		password?: string;
		queryTransform?: { removeParams?: string[]; addOrReplaceParams?: { key: string; value: string; replaceOnly?: boolean }[] };
	};
}

export interface Rule {
	id: number;
	priority?: number;
	condition: {
		urlFilter?: string;
		regexFilter?: string;
		isUrlFilterCaseSensitive?: boolean;
		initiatorDomains?: string[];
		excludedInitiatorDomains?: string[];
		requestDomains?: string[];
		excludedRequestDomains?: string[];
		domains?: string[];
		excludedDomains?: string[];
		resourceTypes?: string[];
		excludedResourceTypes?: string[];
		requestMethods?: string[];
		excludedRequestMethods?: string[];
		domainType?: 'firstParty' | 'thirdParty';
		tabIds?: number[];
		excludedTabIds?: number[];
		[key: string]: unknown;
	};
	action: {
		type: ActionType;
		redirect?: Redirect;
		requestHeaders?: HeaderInfo[];
		responseHeaders?: HeaderInfo[];
	};
}

export type RuleSource = 'static' | 'dynamic' | 'session';

/** A request as the rules see it. */
export interface Request {
	url: string;
	/** Lower case. */
	method: string;
	type: ResourceType;
	/** The origin that started it (`https://a.example`), absent for one the browser started. */
	initiator?: string;
	tabId: number;
}

/** A request read once, shared by every extension's index. */
export class Prepared {
	readonly lowerUrl: string;
	readonly host: string;
	readonly initiatorHost: string | undefined;
	readonly thirdParty: boolean;
	readonly tokens: string[];
	readonly request: Request;

	constructor(request: Request) {
		this.request = request;
		this.lowerUrl = request.url.toLowerCase();
		this.host = hostOf(request.url);
		this.initiatorHost = request.initiator ? hostOf(request.initiator) || undefined : undefined;
		this.thirdParty = this.initiatorHost !== undefined && siteOf(this.initiatorHost) !== siteOf(this.host);
		this.tokens = [...new Set(this.lowerUrl.match(/[a-z0-9%]+/g) ?? [])];
	}
}

export function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
	} catch {
		return '';
	}
}

// The registrable domain, approximated: Chrome asks the public suffix list, which HoverDeck does
// not carry. Two labels, or three under a short second level of a country code (`bbc.co.uk`).
const secondLevels = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go', 'gob', 'gouv', 'nic', 'ltd', 'plc', 'mil', 'info', 'biz', 'nom', 'sch', 'web']);
export function siteOf(host: string): string {
	if (!host || /^[\d.]+$/.test(host) || host.includes(':')) {
		return host;
	}
	const labels = host.split('.');
	if (labels.length <= 2) {
		return host;
	}
	const tld = labels[labels.length - 1]!;
	const second = labels[labels.length - 2]!;
	const take = tld.length === 2 && secondLevels.has(second) ? 3 : 2;
	return labels.slice(-take).join('.');
}

function domainIn(host: string | undefined, list: readonly string[]): boolean {
	if (!host) {
		return false;
	}
	for (const domain of list) {
		if (host === domain || (host.length > domain.length && host.endsWith(domain) && host.charCodeAt(host.length - domain.length - 1) === 46)) {
			return true;
		}
	}
	return false;
}

// ---- validation ------------------------------------------------------------------------------

const headerName = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/;

function stringList(value: unknown, field: string, id: number, allowEmpty = false): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	if (!Array.isArray(value) || value.some((v) => typeof v !== 'string') || (!allowEmpty && value.length === 0)) {
		return `Rule with id ${id} specifies an incorrect value for the "${field}" key.`;
	}
	return undefined;
}

function regexError(source: string): string | undefined {
	if (source.length > 2000) {
		return 'Regular expression is too long.';
	}
	try {
		new RegExp(source);
		return undefined;
	} catch (error) {
		return (error as Error).message || 'Invalid regular expression.';
	}
}

/** Whether `regex` can be a rule's `regexFilter`, as `isRegexSupported` answers. */
export function regexSupport(regex: unknown): { isSupported: boolean; reason?: 'syntaxError' | 'memoryLimitExceeded' } {
	if (typeof regex !== 'string') {
		return { isSupported: false, reason: 'syntaxError' };
	}
	const error = regexError(regex);
	return error ? { isSupported: false, reason: error.includes('too long') ? 'memoryLimitExceeded' : 'syntaxError' } : { isSupported: true };
}

/** Chrome's refusal for a malformed rule, or `undefined` for a good one. */
export function validateRule(rule: unknown, source: RuleSource): string | undefined {
	if (!rule || typeof rule !== 'object') {
		return 'A rule must be an object.';
	}
	const r = rule as Rule;
	if (!Number.isInteger(r.id) || r.id < 1) {
		return `Rule with id ${String(r.id)} must have a positive integer id.`;
	}
	const id = r.id;
	if (r.priority !== undefined && (!Number.isInteger(r.priority) || r.priority < 1)) {
		return `Rule with id ${id} must have a positive priority.`;
	}
	const c = r.condition;
	const a = r.action;
	if (!c || typeof c !== 'object') {
		return `Rule with id ${id} is missing the "condition" key.`;
	}
	if (!a || typeof a !== 'object' || !actionTypes.has(a.type)) {
		return `Rule with id ${id} specifies an incorrect value for the "action.type" key.`;
	}
	if (c.urlFilter !== undefined) {
		if (typeof c.urlFilter !== 'string' || !c.urlFilter) {
			return `Rule with id ${id} cannot have an empty "condition.urlFilter" key.`;
		}
		if (/[^\x20-\x7e]/.test(c.urlFilter)) {
			return `Rule with id ${id} cannot have non-ascii characters as part of "condition.urlFilter" key.`;
		}
		if (c.urlFilter.startsWith('||*')) {
			return `Rule with id ${id} cannot start "condition.urlFilter" with "||*". Prefer "*" instead.`;
		}
		if (c.regexFilter !== undefined) {
			return `Rule with id ${id} cannot specify both "condition.urlFilter" and "condition.regexFilter" keys.`;
		}
	}
	if (c.regexFilter !== undefined) {
		if (typeof c.regexFilter !== 'string' || !c.regexFilter) {
			return `Rule with id ${id} cannot have an empty "condition.regexFilter" key.`;
		}
		if (regexError(c.regexFilter)) {
			return `Rule with id ${id} specified a malformed regular expression.`;
		}
	}
	if (c.isUrlFilterCaseSensitive !== undefined && typeof c.isUrlFilterCaseSensitive !== 'boolean') {
		return `Rule with id ${id} specifies an incorrect value for the "condition.isUrlFilterCaseSensitive" key.`;
	}
	for (const field of ['initiatorDomains', 'requestDomains', 'domains', 'resourceTypes', 'requestMethods'] as const) {
		const error = stringList(c[field], `condition.${field}`, id);
		if (error) return error;
	}
	for (const field of ['excludedInitiatorDomains', 'excludedRequestDomains', 'excludedDomains', 'excludedResourceTypes', 'excludedRequestMethods'] as const) {
		const error = stringList(c[field], `condition.${field}`, id, true);
		if (error) return error;
	}
	if (c.resourceTypes && c.excludedResourceTypes) {
		return `Rule with id ${id} cannot specify both "condition.resourceTypes" and "condition.excludedResourceTypes" keys.`;
	}
	for (const type of [...(c.resourceTypes ?? []), ...(c.excludedResourceTypes ?? [])]) {
		if (!resourceTypeSet.has(type)) return `Rule with id ${id} specifies an incorrect value for the "condition.resourceTypes" key.`;
	}
	for (const method of [...(c.requestMethods ?? []), ...(c.excludedRequestMethods ?? [])]) {
		if (!methods.has(method)) return `Rule with id ${id} specifies an incorrect value for the "condition.requestMethods" key.`;
	}
	if (c.domainType !== undefined && c.domainType !== 'firstParty' && c.domainType !== 'thirdParty') {
		return `Rule with id ${id} specifies an incorrect value for the "condition.domainType" key.`;
	}
	for (const field of ['tabIds', 'excludedTabIds'] as const) {
		const value = c[field];
		if (value === undefined) continue;
		if (source !== 'session') {
			return `Rule with id ${id} cannot specify the "condition.${field}" key. "${field}" is only supported for session-scoped rules.`;
		}
		if (!Array.isArray(value) || value.some((v) => !Number.isInteger(v)) || (field === 'tabIds' && value.length === 0)) {
			return `Rule with id ${id} specifies an incorrect value for the "condition.${field}" key.`;
		}
	}
	if (a.type === 'allowAllRequests') {
		const types = c.resourceTypes;
		if (!types || types.some((t) => t !== 'main_frame' && t !== 'sub_frame')) {
			return `Rule with id ${id} is an "allowAllRequests" rule and must specify the "condition.resourceTypes" key. It may only include the "main_frame" and "sub_frame" resource types.`;
		}
	}
	if (a.type === 'redirect') {
		const redirect = a.redirect;
		if (!redirect || typeof redirect !== 'object') {
			return `Rule with id ${id} does not specify the value for "action.redirect" key. This is required for "redirect" rules.`;
		}
		const given = ['url', 'extensionPath', 'transform', 'regexSubstitution'].filter((k) => (redirect as Record<string, unknown>)[k] !== undefined);
		if (given.length !== 1) {
			return `Rule with id ${id} does not specify the value for "action.redirect" key. This is required for "redirect" rules.`;
		}
		if (redirect.url !== undefined) {
			if (typeof redirect.url !== 'string' || !isRedirectTarget(redirect.url)) return `Rule with id ${id} provides an invalid redirect url.`;
		}
		if (redirect.extensionPath !== undefined && (typeof redirect.extensionPath !== 'string' || !redirect.extensionPath.startsWith('/'))) {
			return `Rule with id ${id} specifies an incorrect value for the "action.redirect.extensionPath" key. It must start with "/".`;
		}
		if (redirect.regexSubstitution !== undefined && (typeof redirect.regexSubstitution !== 'string' || c.regexFilter === undefined)) {
			return `Rule with id ${id} specified "action.redirect.regexSubstitution" without a "condition.regexFilter".`;
		}
		if (redirect.transform !== undefined && (typeof redirect.transform !== 'object' || !redirect.transform)) {
			return `Rule with id ${id} specifies an incorrect value for the "action.redirect.transform" key.`;
		}
	}
	if (a.type === 'modifyHeaders') {
		const request = a.requestHeaders;
		const response = a.responseHeaders;
		if ((!Array.isArray(request) || !request.length) && (!Array.isArray(response) || !response.length)) {
			return `Rule with id ${id} does not specify the value for "action.requestHeaders" or "action.responseHeaders" key. This is required for "modifyHeaders" rules.`;
		}
		for (const info of [...(Array.isArray(request) ? request : []), ...(Array.isArray(response) ? response : [])]) {
			if (!info || typeof info.header !== 'string' || !headerName.test(info.header)) {
				return `Rule with id ${id} must specify a valid header to be modified.`;
			}
			if (info.operation !== 'set' && info.operation !== 'remove' && info.operation !== 'append') {
				return `Rule with id ${id} specifies an incorrect value for the operation of header "${info.header}".`;
			}
			if (info.operation === 'remove' ? info.value !== undefined : typeof info.value !== 'string' || /[\r\n\0]/.test(info.value)) {
				return `Rule with id ${id} specifies an invalid value for header "${info.header}".`;
			}
		}
	}
	return undefined;
}

function isRedirectTarget(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.protocol !== 'javascript:';
	} catch {
		return false;
	}
}

/** Whether a rule may do what it does without being counted as "unsafe" (Chrome's quota). */
export function isSafeRule(rule: Rule): boolean {
	const t = rule.action.type;
	return t === 'block' || t === 'allow' || t === 'allowAllRequests' || t === 'upgradeScheme';
}

// ---- compiled rules and the index ------------------------------------------------------------

export interface Compiled {
	readonly rule: Rule;
	readonly rulesetId: string;
	readonly priority: number;
	readonly rank: number;
	readonly types: Set<string>;
	readonly methods: Set<string> | undefined;
	readonly excludedMethods: Set<string> | undefined;
	readonly initiatorDomains: string[] | undefined;
	readonly excludedInitiatorDomains: string[] | undefined;
	readonly requestDomains: string[] | undefined;
	readonly excludedRequestDomains: string[] | undefined;
	/** Never matches: a condition HoverDeck does not evaluate (`responseHeaders`). */
	readonly inert: boolean;
	pattern: RegExp | null | undefined;
	stamp: number;
}

let stampCounter = 0;
const defaultTypes = new Set(resourceTypes.filter((t) => t !== 'main_frame'));
const commonTokens = new Set(['http', 'https', 'www', 'com', 'net', 'org', 'js', 'html', 'php', 'ws', 'wss']);

function lowerList(list: string[] | undefined): string[] | undefined {
	return list ? list.map((d) => d.toLowerCase().replace(/\.$/, '')) : undefined;
}

export function compile(rule: Rule, rulesetId: string): Compiled {
	const c = rule.condition;
	let types: Set<string>;
	if (c.resourceTypes) {
		types = new Set(c.resourceTypes);
	} else if (c.excludedResourceTypes) {
		types = new Set(resourceTypes.filter((t) => !c.excludedResourceTypes!.includes(t)));
	} else {
		types = defaultTypes;
	}
	return {
		rule,
		rulesetId,
		priority: rule.priority ?? 1,
		rank: actionRank[rule.action.type],
		types,
		methods: c.requestMethods ? new Set(c.requestMethods) : undefined,
		excludedMethods: c.excludedRequestMethods?.length ? new Set(c.excludedRequestMethods) : undefined,
		initiatorDomains: lowerList(c.initiatorDomains ?? c.domains),
		excludedInitiatorDomains: lowerList(c.excludedInitiatorDomains ?? c.excludedDomains),
		requestDomains: lowerList(c.requestDomains),
		excludedRequestDomains: lowerList(c.excludedRequestDomains),
		inert: c['responseHeaders'] !== undefined || c['excludedResponseHeaders'] !== undefined,
		pattern: undefined,
		stamp: 0,
	};
}

const separatorClass = '(?:[^A-Za-z0-9_\\-.%]|$)';

/** Chrome's `urlFilter` as a regular expression over the whole URL. */
export function urlFilterRegExp(filter: string, caseSensitive: boolean): RegExp {
	let body = filter;
	let prefix = '';
	let suffix = '';
	if (body.startsWith('||')) {
		body = body.slice(2);
		prefix = '^[a-z][a-z0-9+.\\-]*:(?://)?(?:[^/?#]*\\.)?';
	} else if (body.startsWith('|')) {
		body = body.slice(1);
		prefix = '^';
	}
	if (body.endsWith('|')) {
		body = body.slice(0, -1);
		suffix = '$';
	}
	if (!prefix) body = body.replace(/^\*+/, '');
	if (!suffix) body = body.replace(/\*+$/, '');
	let source = prefix;
	for (const char of body) {
		if (char === '*') source += '.*';
		else if (char === '^') source += separatorClass;
		else source += char.replace(/[.+?${}()|[\]\\/]/g, '\\$&');
	}
	return new RegExp(source + suffix, caseSensitive ? '' : 'i');
}

/** The tokens a URL matching `filter` must contain whole. */
export function filterTokens(filter: string): string[] {
	let body = filter.toLowerCase();
	let anchoredStart = false;
	let anchoredEnd = false;
	if (body.startsWith('||')) {
		body = body.slice(2);
		anchoredStart = true;
	} else if (body.startsWith('|')) {
		body = body.slice(1);
		anchoredStart = true;
	}
	if (body.endsWith('|')) {
		body = body.slice(0, -1);
		anchoredEnd = true;
	}
	const tokens: string[] = [];
	const run = /[a-z0-9%]+/g;
	for (let m = run.exec(body); m; m = run.exec(body)) {
		const start = m.index;
		const end = start + m[0].length;
		const left = start > 0 ? body[start - 1] !== '*' : anchoredStart;
		const right = end < body.length ? body[end] !== '*' : anchoredEnd;
		if (left && right) tokens.push(m[0]);
	}
	return tokens;
}

function domainTokens(domain: string): string[] {
	return domain.match(/[a-z0-9%]+/g) ?? [];
}

/** One extension's rules, indexed. */
export class RuleIndex {
	private readonly buckets = new Map<string, Compiled[]>();
	private readonly generic: Compiled[] = [];
	readonly size: number;
	readonly hasRequestHeaders: boolean;
	readonly hasResponseHeaders: boolean;
	readonly hasAllowAll: boolean;

	constructor(rules: Iterable<Compiled>) {
		let size = 0;
		let requestHeaders = false;
		let responseHeaders = false;
		let allowAll = false;
		for (const compiled of rules) {
			size++;
			const action = compiled.rule.action;
			if (action.type === 'modifyHeaders') {
				requestHeaders ||= !!action.requestHeaders?.length;
				responseHeaders ||= !!action.responseHeaders?.length;
			}
			allowAll ||= action.type === 'allowAllRequests';
			this.add(compiled);
		}
		this.size = size;
		this.hasRequestHeaders = requestHeaders;
		this.hasResponseHeaders = responseHeaders;
		this.hasAllowAll = allowAll;
	}

	private add(compiled: Compiled): void {
		const c = compiled.rule.condition;
		if (typeof c.urlFilter === 'string') {
			const token = this.pick(filterTokens(c.urlFilter));
			if (token) {
				this.file(token, compiled);
				return;
			}
		}
		if (!c.urlFilter && !c.regexFilter && compiled.requestDomains?.length) {
			// Every one of its domains must hold: one token of each.
			const picks = compiled.requestDomains.map((d) => this.pick(domainTokens(d)));
			if (picks.every((p) => p)) {
				for (const token of new Set(picks as string[])) this.file(token, compiled);
				return;
			}
		}
		this.generic.push(compiled);
	}

	private pick(tokens: string[]): string | undefined {
		let best: string | undefined;
		let bestScore = Infinity;
		for (const token of tokens) {
			const size = this.buckets.get(token)?.length ?? 0;
			const score = size + (commonTokens.has(token) ? 1e6 : 0) - token.length * 0.01;
			if (score < bestScore) {
				best = token;
				bestScore = score;
			}
		}
		return best;
	}

	private file(token: string, compiled: Compiled): void {
		const bucket = this.buckets.get(token);
		if (bucket) bucket.push(compiled);
		else this.buckets.set(token, [compiled]);
	}

	/** Every rule that matches, in no order. */
	matches(prepared: Prepared): Compiled[] {
		// One counter for every index: a compiled static rule is shared by the index built before a
		// change and the one after it, and a stamp left by the first must not read as "seen".
		const stamp = ++stampCounter;
		const out: Compiled[] = [];
		const test = (compiled: Compiled): void => {
			if (compiled.stamp === stamp) return;
			compiled.stamp = stamp;
			if (ruleMatches(compiled, prepared)) out.push(compiled);
		};
		for (const token of prepared.tokens) {
			const bucket = this.buckets.get(token);
			if (bucket) for (const compiled of bucket) test(compiled);
		}
		for (const compiled of this.generic) test(compiled);
		return out;
	}
}

export function ruleMatches(compiled: Compiled, prepared: Prepared): boolean {
	const request = prepared.request;
	if (compiled.inert || !compiled.types.has(request.type)) return false;
	if (compiled.methods && !compiled.methods.has(request.method)) return false;
	if (compiled.excludedMethods?.has(request.method)) return false;
	const c = compiled.rule.condition;
	if (c.tabIds && !c.tabIds.includes(request.tabId)) return false;
	if (c.excludedTabIds?.includes(request.tabId)) return false;
	if (c.domainType === 'thirdParty' && !prepared.thirdParty) return false;
	if (c.domainType === 'firstParty' && prepared.thirdParty) return false;
	if (compiled.requestDomains && !domainIn(prepared.host, compiled.requestDomains)) return false;
	if (compiled.excludedRequestDomains?.length && domainIn(prepared.host, compiled.excludedRequestDomains)) return false;
	if (compiled.initiatorDomains && !domainIn(prepared.initiatorHost, compiled.initiatorDomains)) return false;
	if (compiled.excludedInitiatorDomains?.length && domainIn(prepared.initiatorHost, compiled.excludedInitiatorDomains)) return false;
	if (c.urlFilter === undefined && c.regexFilter === undefined) return true;
	if (compiled.pattern === undefined) {
		try {
			compiled.pattern = c.regexFilter !== undefined ? new RegExp(c.regexFilter, c.isUrlFilterCaseSensitive ? '' : 'i') : urlFilterRegExp(c.urlFilter!, c.isUrlFilterCaseSensitive === true);
		} catch {
			compiled.pattern = null;
		}
	}
	return compiled.pattern !== null && compiled.pattern.test(request.url);
}

// ---- deciding --------------------------------------------------------------------------------

export interface Verdict {
	/** The winning allow, allowAllRequests, block, upgradeScheme or redirect rule. */
	winner: Compiled | undefined;
	/** The highest allow priority in force, a frame's included; -1 for none. */
	allowPriority: number;
	/** `modifyHeaders` rules that apply, highest priority first. */
	headers: Compiled[];
}

/**
 * One extension's answer for a request. `frameAllow` is the priority of an `allowAllRequests`
 * that matched one of the frames the request comes from (-1 for none).
 */
export function decide(index: RuleIndex, prepared: Prepared, frameAllow = -1): Verdict {
	let winner: Compiled | undefined;
	let allowPriority = frameAllow;
	const headerRules: Compiled[] = [];
	for (const compiled of index.matches(prepared)) {
		const type = compiled.rule.action.type;
		if (type === 'modifyHeaders') {
			headerRules.push(compiled);
			continue;
		}
		if (type === 'allow' || type === 'allowAllRequests') {
			allowPriority = Math.max(allowPriority, compiled.priority);
		}
		if (!winner || compiled.priority > winner.priority || (compiled.priority === winner.priority && compiled.rank < winner.rank)) {
			winner = compiled;
		}
	}
	// A frame's allowAllRequests is an allow of its priority, and an allow wins a tie.
	if (winner && frameAllow >= 0 && frameAllow >= winner.priority && winner.rank > actionRank.allowAllRequests) {
		winner = undefined;
	}
	const headers = winner && winner.rank > actionRank.allowAllRequests
		? []
		: headerRules.filter((r) => r.priority > allowPriority).sort((a, b) => b.priority - a.priority);
	return { winner, allowPriority, headers };
}

/** The address a redirect or upgrade rule sends the request to, or `undefined` for none. */
export function redirectTarget(compiled: Compiled, request: Request, extensionId: string): string | undefined {
	const action = compiled.rule.action;
	if (action.type === 'upgradeScheme') {
		if (request.url.startsWith('http:')) return `https:${request.url.slice(5)}`;
		if (request.url.startsWith('ws:')) return `wss:${request.url.slice(3)}`;
		return undefined;
	}
	if (action.type !== 'redirect' || !action.redirect) return undefined;
	const redirect = action.redirect;
	let target: string | undefined;
	if (redirect.url !== undefined) {
		target = redirect.url;
	} else if (redirect.extensionPath !== undefined) {
		target = `chrome-extension://${extensionId}${redirect.extensionPath}`;
	} else if (redirect.regexSubstitution !== undefined && compiled.rule.condition.regexFilter !== undefined) {
		const regex = new RegExp(compiled.rule.condition.regexFilter, compiled.rule.condition.isUrlFilterCaseSensitive ? '' : 'i');
		const substitution = redirect.regexSubstitution.replace(/\$/g, '$$$$').replace(/\\(\d)/g, (_m, d: string) => (d === '0' ? '$&' : `$${d}`));
		target = request.url.replace(regex, substitution);
	} else if (redirect.transform) {
		target = transform(request.url, redirect.transform);
	}
	if (!target || target === request.url || !isRedirectTarget(target)) return undefined;
	return target;
}

function transform(url: string, t: NonNullable<Redirect['transform']>): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return undefined;
	}
	try {
		if (t.scheme !== undefined) parsed.protocol = `${t.scheme}:`;
		if (t.host !== undefined) parsed.hostname = t.host;
		if (t.port !== undefined) parsed.port = t.port;
		if (t.path !== undefined) parsed.pathname = t.path;
		if (t.username !== undefined) parsed.username = t.username;
		if (t.password !== undefined) parsed.password = t.password;
		if (t.query !== undefined) {
			parsed.search = t.query;
		} else if (t.queryTransform) {
			const remove = new Set(t.queryTransform.removeParams ?? []);
			const params = new URLSearchParams(parsed.search);
			for (const key of [...params.keys()]) if (remove.has(key)) params.delete(key);
			for (const { key, value, replaceOnly } of t.queryTransform.addOrReplaceParams ?? []) {
				if (params.has(key)) params.set(key, value);
				else if (!replaceOnly) params.append(key, value);
			}
			const query = params.toString();
			parsed.search = query ? `?${query}` : '';
		}
		if (t.fragment !== undefined) parsed.hash = t.fragment;
	} catch {
		return undefined;
	}
	return parsed.toString();
}

/** Applies header rules, highest priority first, to request headers (a header once set or removed is not touched again, but appends follow appends). */
export function applyRequestHeaders(headers: Record<string, string>, rules: readonly Compiled[]): Record<string, string> | undefined {
	const locked = new Map<string, HeaderInfo['operation']>();
	let out: Record<string, string> | undefined;
	for (const compiled of rules) {
		for (const info of compiled.rule.action.requestHeaders ?? []) {
			const name = info.header.toLowerCase();
			const before = locked.get(name);
			if (before && !(before === 'append' && info.operation === 'append')) continue;
			out ??= { ...headers };
			const key = Object.keys(out).find((k) => k.toLowerCase() === name);
			if (info.operation === 'remove') {
				if (key) delete out[key];
			} else if (info.operation === 'set') {
				if (key) delete out[key];
				out[info.header] = info.value ?? '';
			} else {
				out[key ?? info.header] = key && out[key] ? `${out[key]}, ${info.value ?? ''}` : info.value ?? '';
			}
			locked.set(name, info.operation);
		}
	}
	return out;
}

/** The same for response headers, where a header may have several values. */
export function applyResponseHeaders(headers: Record<string, string[]>, rules: readonly Compiled[]): Record<string, string[]> | undefined {
	const locked = new Map<string, HeaderInfo['operation']>();
	let out: Record<string, string[]> | undefined;
	for (const compiled of rules) {
		for (const info of compiled.rule.action.responseHeaders ?? []) {
			const name = info.header.toLowerCase();
			const before = locked.get(name);
			if (before && !(before === 'append' && info.operation === 'append')) continue;
			out ??= Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, [...v]]));
			const key = Object.keys(out).find((k) => k.toLowerCase() === name);
			if (info.operation === 'remove') {
				if (key) delete out[key];
			} else if (info.operation === 'set') {
				if (key) delete out[key];
				out[info.header] = [info.value ?? ''];
			} else if (key) {
				out[key]!.push(info.value ?? '');
			} else {
				out[info.header] = [info.value ?? ''];
			}
			locked.set(name, info.operation);
		}
	}
	return out;
}

/** Electron's resource type, as the rules name it. */
export function resourceTypeOf(electronType: string): ResourceType {
	switch (electronType) {
		case 'mainFrame': return 'main_frame';
		case 'subFrame': return 'sub_frame';
		case 'xhr': return 'xmlhttprequest';
		case 'cspReport': return 'csp_report';
		case 'webSocket': return 'websocket';
		case 'stylesheet': case 'script': case 'image': case 'font': case 'object': case 'ping': case 'media':
			return electronType;
		default: return 'other';
	}
}
