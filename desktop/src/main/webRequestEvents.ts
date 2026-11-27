// chrome.webRequest as HoverDeck provides it: the leaf half (no imports, under `npm test`).
//
// Electron 45 gives an extension a native `chrome.webRequest`, and stops delivering a single event
// to it as soon as the session has a `webRequest` listener of its own — and HoverDeck's session
// always has one (the sign-in user agent, the no-reporting headers, the ad blocker, the
// extensions' declarativeNetRequest rules: `netHooks.ts`). Measured: an extension's
// `onBeforeRequest` saw nothing once the session listened to `onHeadersReceived` alone. So the
// namespace is replaced (`preload/extension.ts`) and fed from the shared listeners
// (`ExtensionHost`, through `NetHooks.setObserver`).
//
// Observation only, as Chrome gives a Manifest V3 extension from the Web Store: a listener's
// return value changes nothing (`blocking` is accepted and ignored; Chrome reserves blocking
// webRequest for force-installed extensions), and `onAuthRequired` never fires.

export const webRequestEventNames = [
	'onBeforeRequest',
	'onBeforeSendHeaders',
	'onSendHeaders',
	'onHeadersReceived',
	'onAuthRequired',
	'onResponseStarted',
	'onBeforeRedirect',
	'onCompleted',
	'onErrorOccurred',
] as const;
export type WebRequestEventName = (typeof webRequestEventNames)[number];

/** The `RequestFilter` an extension passes to `addListener`. */
export interface RequestFilter {
	readonly urls: readonly string[];
	readonly types?: readonly string[];
	readonly tabId?: number;
	readonly windowId?: number;
}

/** What each event may carry when asked for in `extraInfoSpec`. */
const specOf: Record<WebRequestEventName, readonly string[]> = {
	onBeforeRequest: ['blocking', 'requestBody', 'extraHeaders'],
	onBeforeSendHeaders: ['requestHeaders', 'blocking', 'extraHeaders'],
	onSendHeaders: ['requestHeaders', 'extraHeaders'],
	onHeadersReceived: ['blocking', 'responseHeaders', 'extraHeaders'],
	onAuthRequired: ['responseHeaders', 'blocking', 'asyncBlocking', 'extraHeaders'],
	onResponseStarted: ['responseHeaders', 'extraHeaders'],
	onBeforeRedirect: ['responseHeaders', 'extraHeaders'],
	onCompleted: ['responseHeaders', 'extraHeaders'],
	onErrorOccurred: ['extraHeaders'],
};

export const requestResourceTypes = ['main_frame', 'sub_frame', 'stylesheet', 'script', 'image', 'font', 'object', 'xmlhttprequest', 'ping', 'csp_report', 'media', 'websocket', 'webtransport', 'webbundle', 'other'] as const;

export function isWebRequestEvent(name: unknown): name is WebRequestEventName {
	return typeof name === 'string' && (webRequestEventNames as readonly string[]).includes(name);
}

/** The filter as Chrome checks it; throws Chrome's kind of sentence for one it refuses. */
export function readRequestFilter(value: unknown): RequestFilter {
	if (!value || typeof value !== 'object') throw new Error('Invalid value for argument 2. Property \'urls\': Property is required.');
	const v = value as Record<string, unknown>;
	if (!Array.isArray(v.urls) || !v.urls.every((u) => typeof u === 'string')) throw new Error('Invalid value for argument 2. Property \'urls\': Property is required.');
	if (v.urls.length > 1000) throw new Error('Too many URL patterns in the filter.');
	let types: string[] | undefined;
	if (v.types !== undefined) {
		if (!Array.isArray(v.types) || !v.types.every((t) => typeof t === 'string' && (requestResourceTypes as readonly string[]).includes(t))) {
			throw new Error('Invalid value for argument 2. Property \'types\': Value must be one of the resource types.');
		}
		types = [...v.types] as string[];
	}
	const integer = (field: 'tabId' | 'windowId'): number | undefined => {
		const n = v[field];
		if (n === undefined) return undefined;
		if (typeof n !== 'number' || !Number.isInteger(n)) throw new Error(`Invalid value for argument 2. Property '${field}': Expected integer.`);
		return n;
	};
	return { urls: [...v.urls] as string[], types, tabId: integer('tabId'), windowId: integer('windowId') };
}

/** The `extraInfoSpec` entries that event knows; anything else is refused, as in Chrome. */
export function readExtraInfoSpec(event: WebRequestEventName, value: unknown): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || !value.every((s) => typeof s === 'string')) throw new Error('Invalid value for argument 3.');
	const known = specOf[event];
	const bad = value.find((s) => !known.includes(s as string));
	if (bad !== undefined) throw new Error(`Invalid value for argument 3. Value must be one of: [${known.join(', ')}].`);
	return [...new Set(value as string[])];
}

/** Whether a listener's filter takes a request; `matches` answers for the URL patterns. */
export function filterTakes(filter: RequestFilter, request: { url: string; type: string; tabId: number; windowId: number }, matches: (patterns: readonly string[], url: string) => boolean): boolean {
	if (filter.types && !filter.types.includes(request.type)) return false;
	if (filter.tabId !== undefined && filter.tabId !== request.tabId) return false;
	if (filter.windowId !== undefined && filter.windowId !== request.windowId) return false;
	return matches(filter.urls, request.url);
}

/** Electron's header map as Chrome's `HttpHeaders`: one entry per value. */
export function headerList(headers: Record<string, string | string[]> | undefined): { name: string; value: string }[] {
	const out: { name: string; value: string }[] = [];
	for (const [name, value] of Object.entries(headers ?? {})) {
		for (const one of Array.isArray(value) ? value : [value]) out.push({ name, value: String(one) });
	}
	return out;
}

/** A listener id the preload made: `<context>:<n>`, the context a random token of one page or worker. */
export function readListenerId(value: unknown): { id: string; context: string } | undefined {
	if (typeof value !== 'string' || !/^[a-z0-9]{6,40}:\d{1,9}$/.test(value)) return undefined;
	return { id: value, context: value.slice(0, value.indexOf(':')) };
}
