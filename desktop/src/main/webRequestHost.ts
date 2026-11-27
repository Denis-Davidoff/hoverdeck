// chrome.webRequest for the installed extensions, fed from the session's shared listeners
// (`NetHooks.setObserver`): Electron's own delivers nothing once the session listens itself. The
// rules and shapes are the leaf `webRequestEvents.ts`; this is the host half.
//
// Each listener an extension adds is registered here with its filter and extra info, under an id
// its page or worker made (`<context>:<n>`). An event goes to the extension's contexts as
// `webRequest.event` with the listener ids it is for; the preload calls those listeners. Rules:
// - Only for an extension holding `webRequest`, and only requests it may see: its host
//   permissions must cover the address and the initiator (Chrome's rule), and a request another
//   extension made, or the application's own, is never shown.
// - A worker is one per extension: listeners of a context that is gone are dropped when its
//   successor registers, and a page's when it leaves the extension or closes.
// - Observation only: a listener's answer changes nothing (see `webRequestEvents.ts`).
import type { OnBeforeRedirectListenerDetails, OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, OnCompletedListenerDetails, OnErrorOccurredListenerDetails, OnHeadersReceivedListenerDetails, OnResponseStartedListenerDetails, OnSendHeadersListenerDetails, Session, WebFrameMain } from 'electron';
import { resourceTypeOf } from './dnr';
import { netHooks, type RequestObserver } from './netHooks';
import { filterTakes, headerList, isWebRequestEvent, readExtraInfoSpec, readListenerId, readRequestFilter, type RequestFilter, type WebRequestEventName } from './webRequestEvents';

const observedUrls = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];
/** Listeners an extension may hold at once, all its contexts together. */
const maxListeners = 500;

interface Listener {
	readonly event: WebRequestEventName;
	readonly filter: RequestFilter;
	readonly spec: ReadonlySet<string>;
	readonly context: string;
	/** The page that registered it; none for the worker. */
	readonly frame?: WebFrameMain;
}

type Details = OnBeforeRequestListenerDetails | OnBeforeSendHeadersListenerDetails | OnSendHeadersListenerDetails | OnHeadersReceivedListenerDetails | OnResponseStartedListenerDetails | OnBeforeRedirectListenerDetails | OnCompletedListenerDetails | OnErrorOccurredListenerDetails;

export interface WebRequestPort {
	/** Whether the extension holds the `webRequest` permission. */
	hasPermission(ext: string): boolean;
	mayAccess(ext: string, url: string): boolean;
	matches(patterns: readonly string[], url: string): boolean;
	/** The tab id (`-1` for none) and its window's id for a request's WebContents. */
	tabOf(contentsId: number | undefined): { tabId: number; windowId: number };
	frameIdOf(frame: WebFrameMain): number;
	parentFrameIdOf(frame: WebFrameMain): number;
	/** To the extension's running contexts. */
	send(ext: string, name: string, args: unknown[]): void;
	isActive(ext: string): boolean;
}

export class WebRequestRelay {
	private readonly listeners = new Map<string, Map<string, Listener>>();

	constructor(private readonly session: () => Session, private readonly port: WebRequestPort) {}

	/** `webRequest.listen` from a context: `[id, event, filter, extraInfoSpec]`. */
	listen(ext: string, frame: WebFrameMain | undefined, args: unknown[]): void {
		const parsed = readListenerId(args[0]);
		if (!parsed) throw new Error('Malformed listener.');
		if (!isWebRequestEvent(args[1])) throw new Error('Unknown webRequest event.');
		const event = args[1];
		const filter = readRequestFilter(args[2]);
		const spec = new Set(readExtraInfoSpec(event, args[3]));
		let mine = this.listeners.get(ext);
		if (!mine) {
			mine = new Map();
			this.listeners.set(ext, mine);
		}
		// A new worker of the extension: the listeners of the one before it are gone with it.
		if (!frame) {
			for (const [id, listener] of mine) {
				if (!listener.frame && listener.context !== parsed.context) mine.delete(id);
			}
		}
		this.prune(ext, mine);
		if (mine.size >= maxListeners && !mine.has(parsed.id)) throw new Error('Too many webRequest listeners.');
		mine.set(parsed.id, { event, filter, spec, context: parsed.context, frame });
		this.sync();
	}

	unlisten(ext: string, args: unknown[]): void {
		const parsed = readListenerId(args[0]);
		if (parsed && this.listeners.get(ext)?.delete(parsed.id)) this.sync();
	}

	/** After the installed set changed: a removed or disabled extension's listeners go. */
	refresh(): void {
		this.sync();
	}

	/** Drops the listeners of pages no longer showing one of the extension's pages. */
	private prune(ext: string, mine: Map<string, Listener>): void {
		const origin = `chrome-extension://${ext}/`;
		for (const [id, listener] of mine) {
			if (!listener.frame) continue;
			let alive = false;
			try {
				alive = !listener.frame.isDestroyed() && !listener.frame.detached && listener.frame.url.startsWith(origin);
			} catch {
				alive = false;
			}
			if (!alive) mine.delete(id);
		}
	}

	private sync(): void {
		for (const [ext, mine] of this.listeners) {
			if (!mine.size || !this.port.isActive(ext)) this.listeners.delete(ext);
		}
		const hooks = netHooks(this.session());
		if (!this.listeners.size) {
			hooks.setObserver('extensions', undefined);
			return;
		}
		const observer: RequestObserver = {
			urls: observedUrls,
			beforeRequest: (d) => this.dispatch('onBeforeRequest', d),
			beforeSendHeaders: (d) => this.dispatch('onBeforeSendHeaders', d),
			sendHeaders: (d) => this.dispatch('onSendHeaders', d),
			headersReceived: (d) => this.dispatch('onHeadersReceived', d),
			responseStarted: (d) => this.dispatch('onResponseStarted', d),
			beforeRedirect: (d) => this.dispatch('onBeforeRedirect', d),
			completed: (d) => this.dispatch('onCompleted', d),
			errorOccurred: (d) => this.dispatch('onErrorOccurred', d),
		};
		hooks.setObserver('extensions', observer);
	}

	private dispatch(event: WebRequestEventName, d: Details): void {
		const initiator = d.initiatorOrigin;
		// The application's own requests, and those of an extension's pages or worker, are not shown.
		if (initiator && /^(chrome-extension|devtools|chrome|hoverdeck)/.test(initiator)) return;
		let common: Record<string, unknown> | undefined;
		let request: { url: string; type: string; tabId: number; windowId: number } | undefined;
		for (const [ext, mine] of this.listeners) {
			if (!this.port.hasPermission(ext) || !this.port.mayAccess(ext, d.url)) continue;
			if (initiator && initiator !== 'null' && !this.port.mayAccess(ext, `${initiator}/`)) continue;
			let ids: string[] | undefined;
			let spec: Set<string> | undefined;
			for (const [id, listener] of mine) {
				if (listener.event !== event) continue;
				if (!request) {
					const { tabId, windowId } = this.port.tabOf(d.webContentsId);
					request = { url: d.url, type: resourceTypeOf(d.resourceType), tabId, windowId };
				}
				if (!filterTakes(listener.filter, request, this.port.matches)) continue;
				(ids ??= []).push(id);
				spec ??= new Set();
				for (const s of listener.spec) spec.add(s);
			}
			if (!ids || !request) continue;
			common ??= this.commonOf(d, request);
			this.port.send(ext, 'webRequest.event', [ids, { ...common, ...this.extraOf(event, d, spec!) }]);
		}
	}

	private commonOf(d: Details, request: { type: string; tabId: number }): Record<string, unknown> {
		const frame = d.frame && !d.frame.isDestroyed() ? d.frame : undefined;
		const out: Record<string, unknown> = {
			requestId: String(d.id),
			url: d.url,
			method: d.method,
			frameId: frame ? this.port.frameIdOf(frame) : request.type === 'main_frame' ? 0 : -1,
			parentFrameId: frame ? this.port.parentFrameIdOf(frame) : -1,
			tabId: request.tabId,
			type: request.type,
			timeStamp: d.timestamp,
		};
		if (d.initiatorOrigin && d.initiatorOrigin !== 'null') out.initiator = d.initiatorOrigin;
		return out;
	}

	/** What the event carries beyond the common fields, the optional parts only when asked for. */
	private extraOf(event: WebRequestEventName, d: Details, spec: ReadonlySet<string>): Record<string, unknown> {
		const out: Record<string, unknown> = {};
		// One shape per event in Electron's typings; read as a record, each field checked as read.
		const r = d as unknown as Record<string, unknown>;
		if (event === 'onBeforeRequest' && spec.has('requestBody') && Array.isArray(r.uploadData)) {
			const raw = (r.uploadData as { bytes?: Buffer }[]).filter((part) => part.bytes).map((part) => ({ bytes: part.bytes!.buffer.slice(part.bytes!.byteOffset, part.bytes!.byteOffset + part.bytes!.byteLength) }));
			if (raw.length) out.requestBody = { raw };
		}
		if ((event === 'onBeforeSendHeaders' || event === 'onSendHeaders') && spec.has('requestHeaders') && r.requestHeaders && typeof r.requestHeaders === 'object') {
			out.requestHeaders = headerList(r.requestHeaders as Record<string, string>);
		}
		if (typeof r.statusCode === 'number') out.statusCode = r.statusCode;
		if (typeof r.statusLine === 'string') out.statusLine = r.statusLine;
		if (typeof r.fromCache === 'boolean') out.fromCache = r.fromCache;
		if (typeof r.ip === 'string') out.ip = r.ip;
		if (event === 'onBeforeRedirect' && typeof r.redirectURL === 'string') out.redirectUrl = r.redirectURL;
		if (event === 'onErrorOccurred' && typeof r.error === 'string') out.error = r.error;
		if (spec.has('responseHeaders') && r.responseHeaders && typeof r.responseHeaders === 'object') {
			out.responseHeaders = headerList(r.responseHeaders as Record<string, string[]>);
		}
		return out;
	}
}
