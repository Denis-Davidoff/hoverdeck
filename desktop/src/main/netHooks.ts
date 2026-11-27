// One listener per `session.webRequest` event, shared. Electron keeps a single listener for each
// event of a session and a second registration replaces the first, so the browser session's
// sign-in user agent (browserTabs.ts) and the extensions' declarativeNetRequest rules
// (dnrHost.ts) would each switch the other off. Each part adds a hook here instead; the
// listener is registered only while a hook wants it, for the union of their addresses.
import type { OnBeforeRedirectListenerDetails, OnBeforeRequestListenerDetails, OnBeforeSendHeadersListenerDetails, OnCompletedListenerDetails, OnErrorOccurredListenerDetails, OnHeadersReceivedListenerDetails, OnResponseStartedListenerDetails, OnSendHeadersListenerDetails, Session } from 'electron';

export interface BeforeRequestHook {
	urls: string[];
	/** `cancel` or a redirect; `undefined` to let it through. */
	run(details: OnBeforeRequestListenerDetails): { cancel: true } | { redirectURL: string } | undefined;
}

export interface SendHeadersHook {
	urls: string[];
	/** Returns changed headers, or `undefined` for none. Hooks run in the order they were added. */
	run(details: OnBeforeSendHeadersListenerDetails, headers: Record<string, string>): Record<string, string> | undefined;
}

export interface HeadersReceivedHook {
	urls: string[];
	run(details: OnHeadersReceivedListenerDetails, headers: Record<string, string[]>): Record<string, string[]> | undefined;
}

/**
 * Watches requests without changing them: the extensions' `chrome.webRequest`, which Electron
 * stops feeding once the session has any listener of its own (`webRequestEvents.ts`). It sees
 * every event, the ones no hook needs included, so the five events only an observer wants get a
 * listener while one is set. A request seen in `beforeRequest` is seen before any hook decides on
 * it; a request a hook cancels then ends in `errorOccurred`.
 */
export interface RequestObserver {
	urls: string[];
	beforeRequest?(details: OnBeforeRequestListenerDetails): void;
	beforeSendHeaders?(details: OnBeforeSendHeadersListenerDetails): void;
	sendHeaders?(details: OnSendHeadersListenerDetails): void;
	headersReceived?(details: OnHeadersReceivedListenerDetails): void;
	responseStarted?(details: OnResponseStartedListenerDetails): void;
	beforeRedirect?(details: OnBeforeRedirectListenerDetails): void;
	completed?(details: OnCompletedListenerDetails): void;
	errorOccurred?(details: OnErrorOccurredListenerDetails): void;
}

const hooksBySession = new WeakMap<Session, NetHooks>();

export function netHooks(session: Session): NetHooks {
	let hooks = hooksBySession.get(session);
	if (!hooks) {
		hooks = new NetHooks(session);
		hooksBySession.set(session, hooks);
	}
	return hooks;
}

export class NetHooks {
	private readonly beforeRequest = new Map<string, BeforeRequestHook>();
	private readonly sendHeaders = new Map<string, SendHeadersHook>();
	private readonly headersReceived = new Map<string, HeadersReceivedHook>();
	private readonly observers = new Map<string, RequestObserver>();
	private registered = { beforeRequest: '', sendHeaders: '', headersReceived: '', observed: '' };

	constructor(private readonly session: Session) {}

	setBeforeRequest(key: string, hook: BeforeRequestHook | undefined): void {
		if (hook) this.beforeRequest.set(key, hook);
		else this.beforeRequest.delete(key);
		this.sync();
	}

	setSendHeaders(key: string, hook: SendHeadersHook | undefined): void {
		if (hook) this.sendHeaders.set(key, hook);
		else this.sendHeaders.delete(key);
		this.sync();
	}

	setHeadersReceived(key: string, hook: HeadersReceivedHook | undefined): void {
		if (hook) this.headersReceived.set(key, hook);
		else this.headersReceived.delete(key);
		this.sync();
	}

	setObserver(key: string, observer: RequestObserver | undefined): void {
		if (observer) this.observers.set(key, observer);
		else this.observers.delete(key);
		this.sync();
	}

	private observe(run: (observer: RequestObserver) => void): void {
		for (const observer of this.observers.values()) {
			try {
				run(observer);
			} catch (error) {
				console.error('[hoverdeck] a request observer failed', error);
			}
		}
	}

	private sync(): void {
		const web = this.session.webRequest;
		const urlsOf = (hooks: Iterable<{ urls: string[] }>): string[] => [...new Set([...hooks].flatMap((h) => h.urls))].sort();
		const observed = urlsOf(this.observers.values());

		const requestUrls = urlsOf([...this.beforeRequest.values(), ...this.observers.values()]);
		if (requestUrls.join(' ') !== this.registered.beforeRequest) {
			this.registered.beforeRequest = requestUrls.join(' ');
			if (requestUrls.length) {
				web.onBeforeRequest({ urls: requestUrls }, (details, callback) => {
					this.observe((o) => o.beforeRequest?.(details));
					let answer: { cancel: true } | { redirectURL: string } | undefined;
					try {
						for (const hook of this.beforeRequest.values()) {
							answer = hook.run(details);
							if (answer) break;
						}
					} catch (error) {
						console.error('[hoverdeck] a request hook failed', error);
					}
					callback(answer ?? {});
				});
			} else {
				web.onBeforeRequest(null);
			}
		}

		const sendUrls = urlsOf([...this.sendHeaders.values(), ...this.observers.values()]);
		if (sendUrls.join(' ') !== this.registered.sendHeaders) {
			this.registered.sendHeaders = sendUrls.join(' ');
			if (sendUrls.length) {
				web.onBeforeSendHeaders({ urls: sendUrls }, (details, callback) => {
					this.observe((o) => o.beforeSendHeaders?.(details));
					let headers = details.requestHeaders;
					let changed = false;
					try {
						for (const hook of this.sendHeaders.values()) {
							const next = hook.run(details, headers);
							if (next) {
								headers = next;
								changed = true;
							}
						}
					} catch (error) {
						console.error('[hoverdeck] a header hook failed', error);
					}
					callback(changed ? { requestHeaders: headers } : {});
				});
			} else {
				web.onBeforeSendHeaders(null);
			}
		}

		const receivedUrls = urlsOf([...this.headersReceived.values(), ...this.observers.values()]);
		if (receivedUrls.join(' ') !== this.registered.headersReceived) {
			this.registered.headersReceived = receivedUrls.join(' ');
			if (receivedUrls.length) {
				web.onHeadersReceived({ urls: receivedUrls }, (details, callback) => {
					this.observe((o) => o.headersReceived?.(details));
					let headers = details.responseHeaders ?? {};
					let changed = false;
					try {
						for (const hook of this.headersReceived.values()) {
							const next = hook.run(details, headers);
							if (next) {
								headers = next;
								changed = true;
							}
						}
					} catch (error) {
						console.error('[hoverdeck] a header hook failed', error);
					}
					callback(changed ? { responseHeaders: headers, statusLine: details.statusLine } : {});
				});
			} else {
				web.onHeadersReceived(null);
			}
		}

		// The events only an observer wants: registered while one is set, for its addresses.
		if (observed.join(' ') !== this.registered.observed) {
			this.registered.observed = observed.join(' ');
			if (observed.length) {
				const filter = { urls: observed };
				web.onSendHeaders(filter, (details) => this.observe((o) => o.sendHeaders?.(details)));
				web.onResponseStarted(filter, (details) => this.observe((o) => o.responseStarted?.(details)));
				web.onBeforeRedirect(filter, (details) => this.observe((o) => o.beforeRedirect?.(details)));
				web.onCompleted(filter, (details) => this.observe((o) => o.completed?.(details)));
				web.onErrorOccurred(filter, (details) => this.observe((o) => o.errorOccurred?.(details)));
			} else {
				web.onSendHeaders(null);
				web.onResponseStarted(null);
				web.onBeforeRedirect(null);
				web.onCompleted(null);
				web.onErrorOccurred(null);
			}
		}
	}
}
