// The preload of Chrome extensions' own contexts — their service worker and their pages
// (popup, options) — registered on the browser tabs' session (main/extensionApi.ts). Electron
// implements only part of `chrome.*`; this fills in what HoverDeck provides itself (tabs and
// windows over its own tabs, the toolbar button, context menus, notifications, cookies), each
// call going to main, which decides with the extension's identity taken from the caller, never
// from the arguments.
//
// Sandboxed: only `electron` may be required, and `install` is sent to the extension's own
// world as source (`executeInMainWorld`), so it may use nothing from this file.
import { contextBridge, ipcRenderer } from 'electron';

// A service worker's preload has no `location` of its own (measured, Electron 45): the worker's
// address is read from its own world.
const where = (globalThis as { location?: { href: string } }).location?.href
	?? String(contextBridge.executeInMainWorld({ func: () => String((globalThis as { location?: { href: string } }).location?.href ?? '') }) ?? '');
const isExtension = where.startsWith('chrome-extension://');

if (isExtension) {
	let deliver: ((name: string, args: unknown[]) => void) | undefined;
	const waiting: [string, unknown[]][] = [];
	ipcRenderer.on('hoverdeck-ext:event', (_event, name: string, args: unknown[]) => {
		if (deliver) {
			deliver(name, args);
		} else if (waiting.length < 500) {
			waiting.push([name, args]);
		}
	});
	contextBridge.exposeInMainWorld('__hoverdeckExtensionHost', {
		// The worker's handler is registered as the worker starts; a call that comes first
		// waits a moment and tries again.
		invoke: async (method: string, args: unknown[]): Promise<unknown> => {
			for (let attempt = 0; ; attempt++) {
				try {
					return await ipcRenderer.invoke('hoverdeck-ext:call', method, args);
				} catch (error) {
					if (attempt >= 40 || !/No handler registered/.test(String(error))) {
						return { error: String((error as Error)?.message ?? error).replace(/^Error invoking remote method '[^']*': (?:Error: )?/, '') };
					}
					await new Promise((resolve) => setTimeout(resolve, 50));
				}
			}
		},
		listen: (listener: (name: string, args: unknown[]) => void): void => {
			deliver = listener;
			for (const [name, args] of waiting.splice(0)) {
				listener(name, args);
			}
		},
	});
	contextBridge.executeInMainWorld({ func: install });
}

/** Runs in the extension's own world. Self-contained: sent there as source. */
function install(): void {
	const g = globalThis as unknown as { chrome?: Record<string, any>; browser?: unknown; __hoverdeckExtensionHost: { invoke(method: string, args: unknown[]): Promise<any>; listen(listener: (name: string, args: unknown[]) => void): void }; OffscreenCanvas?: any; ImageData?: any };
	const chrome = g.chrome;
	const host = g.__hoverdeckExtensionHost;
	if (!chrome || !host) {
		return;
	}

	// ---- events -------------------------------------------------------------------------
	const listeners = new Map<string, Set<(...args: unknown[]) => unknown>>();
	/** chrome.webRequest's listeners, by the id main knows them by (`<context>:<n>`). */
	const webRequestListeners = new Map<string, (details: unknown) => unknown>();
	const event = (name: string): Record<string, (fn?: any) => any> => {
		const set = new Set<(...args: unknown[]) => unknown>();
		listeners.set(name, set);
		return {
			addListener: (fn: any) => {
				if (typeof fn === 'function') set.add(fn);
				// Main dispatches only what someone listens to (a sleeping worker is woken for these).
				void host.invoke('events.listen', [name]);
			},
			removeListener: (fn: any) => void set.delete(fn),
			hasListener: (fn: any) => set.has(fn),
			hasListeners: () => set.size > 0,
		};
	};
	// Events go out a turn after the extension's own script has run, so listeners it adds at
	// its top level are there when a woken worker gets the event that woke it.
	let ready = false;
	const queued: [string, unknown[]][] = [];
	const fire = (name: string, args: unknown[]): void => {
		if (!ready) {
			queued.push([name, args]);
			return;
		}
		if (name === 'webRequest.event') {
			// `[listener ids, details]`: main has matched the filters; each listener gets its own copy.
			const [ids, details] = args as [string[], Record<string, unknown>];
			for (const id of Array.isArray(ids) ? ids : []) {
				const fn = webRequestListeners.get(id);
				if (!fn) continue;
				try {
					fn({ ...details });
				} catch (error) {
					console.error(error);
				}
			}
			return;
		}
		if (name === 'contextMenus.onClicked') {
			const [info] = args as [{ menuItemId: string | number }];
			menuClicks.get(String(info?.menuItemId))?.(...args);
		}
		for (const fn of listeners.get(name) ?? []) {
			try {
				fn(...args);
			} catch (error) {
				console.error(error);
			}
		}
	};
	host.listen(fire);
	setTimeout(() => {
		ready = true;
		for (const [name, args] of queued.splice(0)) fire(name, args);
	}, 0);

	// ---- calls --------------------------------------------------------------------------
	const lastErrorDescriptor = Object.getOwnPropertyDescriptor(chrome.runtime ?? {}, 'lastError');
	const withLastError = (message: string, run: () => void): void => {
		// A callback learns of a failure through chrome.runtime.lastError, as in Chrome.
		try {
			Object.defineProperty(chrome.runtime, 'lastError', { configurable: true, get: () => ({ message }) });
			run();
		} finally {
			if (lastErrorDescriptor) Object.defineProperty(chrome.runtime, 'lastError', lastErrorDescriptor);
			else delete chrome.runtime.lastError;
		}
	};
	const call = (method: string, args: unknown[]): Promise<any> => host.invoke(method, args).then((answer: any) => {
		if (answer && typeof answer === 'object' && 'error' in answer) throw new Error(String(answer.error));
		return answer?.value;
	});
	/** A `chrome.*` function: a promise, or the callback given last (with lastError on failure). */
	const fn = (method: string, prepare?: (args: unknown[]) => unknown[] | Promise<unknown[]>) => (...args: unknown[]): any => {
		const callback = typeof args[args.length - 1] === 'function' ? (args.pop() as (value?: unknown) => void) : undefined;
		const result = Promise.resolve(prepare ? prepare(args) : args).then((ready) => call(method, ready));
		if (!callback) return result;
		result.then((value) => callback(value), (error: Error) => withLastError(error.message, () => callback()));
		return undefined;
	};
	const define = (target: Record<string, any>, name: string, value: unknown): void => {
		try {
			Object.defineProperty(target, name, { configurable: true, enumerable: true, writable: true, value });
		} catch {
			// a native property that will not move: left as it is
		}
	};
	// A whole namespace of ours in place of Chromium's. In a service worker Chromium installs
	// some of its bindings on `chrome` after this preload has run (`chrome.action` among them,
	// measured in Electron 45), writing over a plain property: the badge and icon calls then went
	// to Electron's own state, which nothing draws. So the namespace is an accessor that keeps
	// ours, and its members also go onto a native object already there.
	const touched = new Set<string>();
	const replace = (name: string, value: Record<string, any>): void => {
		touched.add(name);
		const native = chrome[name];
		if (native && typeof native === 'object' && native !== value) {
			for (const [key, member] of Object.entries(value)) define(native, key, member);
		}
		try {
			Object.defineProperty(chrome, name, { configurable: false, enumerable: true, get: () => value, set: () => {} });
		} catch {
			define(chrome, name, value);
		}
	};
	const namespace = (name: string): Record<string, any> => {
		touched.add(name);
		if (!chrome[name] || typeof chrome[name] !== 'object') define(chrome, name, {});
		return chrome[name];
	};

	// ---- chrome.extension ---------------------------------------------------------------
	const extension = namespace('extension');
	define(extension, 'isAllowedFileSchemeAccess', (callback?: (v: boolean) => void) => (callback ? void callback(false) : Promise.resolve(false)));
	define(extension, 'isAllowedIncognitoAccess', (callback?: (v: boolean) => void) => (callback ? void callback(false) : Promise.resolve(false)));
	if (typeof extension.getURL !== 'function' && chrome.runtime?.getURL) define(extension, 'getURL', (path: string) => chrome.runtime.getURL(path));
	define(extension, 'inIncognitoContext', false);

	if (chrome.runtime) {
		define(chrome.runtime, 'openOptionsPage', fn('runtime.openOptionsPage'));
	}

	// ---- chrome.permissions: Electron answers only for the APIs it implements itself ----
	const permissions = namespace('permissions');
	for (const name of ['contains', 'getAll', 'request', 'remove']) {
		define(permissions, name, fn(`permissions.${name}`));
	}
	define(permissions, 'onAdded', event('permissions.onAdded'));

	// ---- chrome.webRequest, fed by HoverDeck (main/webRequestHost.ts) ----
	// Electron delivers nothing to its own once the session listens itself, which HoverDeck's
	// always does. Observation only, as Chrome gives a Web Store extension: what a listener
	// returns changes nothing. Each listener is registered in main with its filter, under an id
	// of this context, so main sends only what a filter takes.
	let manifestPermissions: unknown[] = [];
	try {
		const declared = chrome.runtime?.getManifest?.()?.permissions;
		manifestPermissions = Array.isArray(declared) ? declared : [];
	} catch {
		manifestPermissions = [];
	}
	if (manifestPermissions.includes('webRequest')) {
		const context = (Math.random().toString(36).slice(2, 10) + Date.now().toString(36)).replace(/[^a-z0-9]/g, '').slice(0, 30).padEnd(6, '0');
		let next = 0;
		const webRequest: Record<string, any> = {};
		const requestEvent = (name: string): Record<string, (...args: any[]) => any> => {
			const ids = new Map<(details: unknown) => unknown, string>();
			return {
				addListener: (listener: any, filter?: any, spec?: any) => {
					if (typeof listener !== 'function') throw new TypeError('The listener must be a function.');
					if (!filter || typeof filter !== 'object' || !Array.isArray(filter.urls)) throw new TypeError('Invalid value for argument 2. Property \'urls\': Property is required.');
					if (ids.has(listener)) return;
					const id = `${context}:${++next}`;
					ids.set(listener, id);
					webRequestListeners.set(id, listener);
					void call('webRequest.listen', [id, name, filter, spec]).catch((error: Error) => {
						ids.delete(listener);
						webRequestListeners.delete(id);
						console.error(`chrome.webRequest.${name}.addListener: ${error.message}`);
					});
				},
				removeListener: (listener: any) => {
					const id = ids.get(listener);
					if (id === undefined) return;
					ids.delete(listener);
					webRequestListeners.delete(id);
					void host.invoke('webRequest.unlisten', [id]);
				},
				hasListener: (listener: any) => ids.has(listener),
				hasListeners: () => ids.size > 0,
			};
		};
		for (const name of ['onBeforeRequest', 'onBeforeSendHeaders', 'onSendHeaders', 'onHeadersReceived', 'onAuthRequired', 'onResponseStarted', 'onBeforeRedirect', 'onCompleted', 'onErrorOccurred']) {
			webRequest[name] = requestEvent(name);
		}
		// Never fires: nothing here can ignore a listener's action, since none is taken.
		webRequest.onActionIgnored = { addListener: () => {}, removeListener: () => {}, hasListener: () => false, hasListeners: () => false };
		webRequest.handlerBehaviorChanged = fn('webRequest.handlerBehaviorChanged');
		webRequest.MAX_HANDLER_BEHAVIOR_CHANGED_CALLS_PER_10_MINUTES = 20;
		webRequest.ResourceType = { MAIN_FRAME: 'main_frame', SUB_FRAME: 'sub_frame', STYLESHEET: 'stylesheet', SCRIPT: 'script', IMAGE: 'image', FONT: 'font', OBJECT: 'object', XMLHTTPREQUEST: 'xmlhttprequest', PING: 'ping', CSP_REPORT: 'csp_report', MEDIA: 'media', WEBSOCKET: 'websocket', WEBBUNDLE: 'webbundle', OTHER: 'other' };
		webRequest.OnBeforeRequestOptions = { BLOCKING: 'blocking', REQUEST_BODY: 'requestBody', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnBeforeSendHeadersOptions = { REQUEST_HEADERS: 'requestHeaders', BLOCKING: 'blocking', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnSendHeadersOptions = { REQUEST_HEADERS: 'requestHeaders', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnHeadersReceivedOptions = { BLOCKING: 'blocking', RESPONSE_HEADERS: 'responseHeaders', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnAuthRequiredOptions = { RESPONSE_HEADERS: 'responseHeaders', BLOCKING: 'blocking', ASYNC_BLOCKING: 'asyncBlocking', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnResponseStartedOptions = { RESPONSE_HEADERS: 'responseHeaders', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnBeforeRedirectOptions = { RESPONSE_HEADERS: 'responseHeaders', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnCompletedOptions = { RESPONSE_HEADERS: 'responseHeaders', EXTRA_HEADERS: 'extraHeaders' };
		webRequest.OnErrorOccurredOptions = { EXTRA_HEADERS: 'extraHeaders' };
		replace('webRequest', webRequest);
	}

	// ---- chrome.webNavigation, from the tab's own navigation events ----
	const webNavigation = namespace('webNavigation');
	define(webNavigation, 'getFrame', fn('webNavigation.getFrame'));
	define(webNavigation, 'getAllFrames', fn('webNavigation.getAllFrames'));
	for (const name of ['onBeforeNavigate', 'onCommitted', 'onDOMContentLoaded', 'onCompleted', 'onErrorOccurred', 'onCreatedNavigationTarget', 'onReferenceFragmentUpdated', 'onTabReplaced', 'onHistoryStateUpdated']) {
		define(webNavigation, name, event(`webNavigation.${name}`));
	}
	define(permissions, 'onRemoved', event('permissions.onRemoved'));

	// ---- chrome.tabs --------------------------------------------------------------------
	const tabs = namespace('tabs');
	for (const name of ['create', 'update', 'remove', 'get', 'query', 'duplicate', 'highlight', 'captureVisibleTab', 'discard', 'move', 'getCurrent']) {
		define(tabs, name, fn(`tabs.${name}`));
	}
	define(tabs, 'TAB_ID_NONE', -1);
	for (const name of ['onCreated', 'onRemoved', 'onActivated', 'onUpdated', 'onHighlighted', 'onReplaced', 'onMoved', 'onAttached', 'onDetached']) {
		define(tabs, name, event(`tabs.${name}`));
	}

	// ---- chrome.windows -----------------------------------------------------------------
	const windows = namespace('windows');
	for (const name of ['get', 'getAll', 'getCurrent', 'getLastFocused', 'create', 'update', 'remove']) {
		define(windows, name, fn(`windows.${name}`));
	}
	define(windows, 'WINDOW_ID_NONE', -1);
	define(windows, 'WINDOW_ID_CURRENT', -2);
	for (const name of ['onCreated', 'onRemoved', 'onFocusChanged', 'onBoundsChanged']) {
		define(windows, name, event(`windows.${name}`));
	}

	// ---- the toolbar button: chrome.action (MV3), browserAction and pageAction (MV2) -----
	const toDataUrl = async (image: any): Promise<string | undefined> => {
		if (!image || !g.OffscreenCanvas) return undefined;
		const canvas = new g.OffscreenCanvas(image.width, image.height);
		canvas.getContext('2d').putImageData(image, 0, 0);
		const blob: { arrayBuffer(): Promise<ArrayBuffer> } = await canvas.convertToBlob({ type: 'image/png' });
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let binary = '';
		for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
		return `data:image/png;base64,${btoa(binary)}`;
	};
	// An icon given as ImageData is drawn here and sent as a picture; paths go as they are.
	const iconArgs = async (args: unknown[]): Promise<unknown[]> => {
		const details = { ...(args[0] as Record<string, any>) };
		const data = details.imageData;
		if (data) {
			if (g.ImageData && data instanceof g.ImageData) {
				details.imageData = await toDataUrl(data);
			} else if (typeof data === 'object') {
				const sizes: Record<string, string | undefined> = {};
				for (const [size, image] of Object.entries(data)) sizes[size] = await toDataUrl(image);
				details.imageData = sizes;
			}
		}
		return [details];
	};
	const action = {} as Record<string, any>;
	for (const name of ['setBadgeText', 'getBadgeText', 'setBadgeBackgroundColor', 'getBadgeBackgroundColor', 'setBadgeTextColor', 'getBadgeTextColor', 'setTitle', 'getTitle', 'setPopup', 'getPopup', 'enable', 'disable', 'isEnabled', 'openPopup', 'getUserSettings']) {
		action[name] = fn(`action.${name}`);
	}
	action.setIcon = fn('action.setIcon', iconArgs);
	action.onClicked = event('action.onClicked');
	action.onUserSettingsChanged = event('action.onUserSettingsChanged');
	replace('action', action);
	replace('browserAction', action);
	replace('pageAction', { ...action, show: action.enable, hide: action.disable });

	// ---- chrome.contextMenus / chrome.menus ----------------------------------------------
	const menuClicks = new Map<string, (...args: unknown[]) => unknown>();
	let menuSeq = 0;
	const menus = {
		create: (properties: Record<string, any>, callback?: () => void) => {
			const props = { ...properties };
			const id = props.id ?? `hoverdeck-${++menuSeq}`;
			if (typeof props.onclick === 'function') menuClicks.set(String(id), props.onclick);
			delete props.onclick;
			props.id = id;
			call('contextMenus.create', [props]).then(() => callback?.(), (error: Error) => (callback ? withLastError(error.message, () => callback()) : undefined));
			return id;
		},
		update: (id: string | number, properties: Record<string, any>, callback?: () => void) => {
			const props = { ...properties };
			if (typeof props.onclick === 'function') menuClicks.set(String(id), props.onclick);
			delete props.onclick;
			const result = call('contextMenus.update', [id, props]);
			if (!callback) return result;
			result.then(() => callback(), (error: Error) => withLastError(error.message, () => callback()));
			return undefined;
		},
		remove: fn('contextMenus.remove'),
		removeAll: fn('contextMenus.removeAll'),
		onClicked: event('contextMenus.onClicked'),
		onShown: event('contextMenus.onShown'),
		onHidden: event('contextMenus.onHidden'),
		ACTION_MENU_TOP_LEVEL_LIMIT: 6,
		ContextType: { ALL: 'all', PAGE: 'page', FRAME: 'frame', SELECTION: 'selection', LINK: 'link', EDITABLE: 'editable', IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio', LAUNCHER: 'launcher', BROWSER_ACTION: 'browser_action', PAGE_ACTION: 'page_action', ACTION: 'action' },
		ItemType: { NORMAL: 'normal', CHECKBOX: 'checkbox', RADIO: 'radio', SEPARATOR: 'separator' },
	};
	replace('contextMenus', menus);
	replace('menus', menus);

	// ---- chrome.notifications -------------------------------------------------------------
	let notificationSeq = 0;
	const notifications = namespace('notifications');
	define(notifications, 'create', (...args: unknown[]) => {
		const callback = typeof args[args.length - 1] === 'function' ? (args.pop() as (id?: string) => void) : undefined;
		const [maybeId, maybeOptions] = args;
		const id = typeof maybeId === 'string' && maybeId ? maybeId : `hoverdeck-${Date.now()}-${++notificationSeq}`;
		const options = typeof maybeId === 'object' ? maybeId : maybeOptions;
		const result = call('notifications.create', [id, options]).then(() => id);
		if (!callback) return result;
		result.then((value) => callback(value), (error: Error) => withLastError(error.message, () => callback()));
		return undefined;
	});
	for (const name of ['update', 'clear', 'getAll', 'getPermissionLevel']) {
		define(notifications, name, fn(`notifications.${name}`));
	}
	for (const name of ['onClicked', 'onClosed', 'onButtonClicked', 'onShowSettings', 'onPermissionLevelChanged']) {
		define(notifications, name, event(`notifications.${name}`));
	}
	define(notifications, 'TemplateType', { BASIC: 'basic', IMAGE: 'image', LIST: 'list', PROGRESS: 'progress' });
	define(notifications, 'PermissionLevel', { GRANTED: 'granted', DENIED: 'denied' });

	// ---- chrome.cookies ----------------------------------------------------------------
	const cookies = namespace('cookies');
	for (const name of ['get', 'getAll', 'set', 'remove', 'getAllCookieStores']) {
		define(cookies, name, fn(`cookies.${name}`));
	}
	define(cookies, 'onChanged', event('cookies.onChanged'));
	define(cookies, 'SameSiteStatus', { NO_RESTRICTION: 'no_restriction', LAX: 'lax', STRICT: 'strict', UNSPECIFIED: 'unspecified' });

	// ---- chrome.declarativeNetRequest ---------------------------------------------------------
	// Electron has the object and enforces no rule of it: the rules go to main (dnrHost.ts),
	// which matches every request of a tab against them. Its enums and constants are kept.
	const nativeDnr = chrome.declarativeNetRequest;
	if (nativeDnr || chrome.runtime?.getManifest?.()?.declarative_net_request || /declarativeNetRequest/.test(JSON.stringify(chrome.runtime?.getManifest?.()?.permissions ?? []))) {
		const dnr: Record<string, any> = {};
		if (nativeDnr && typeof nativeDnr === 'object') {
			for (const key of Object.keys(nativeDnr)) {
				if (typeof nativeDnr[key] !== 'function' && !/^on[A-Z]/.test(key)) dnr[key] = nativeDnr[key];
			}
		}
		Object.assign(dnr, {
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
		});
		dnr.RuleActionType ??= { BLOCK: 'block', REDIRECT: 'redirect', ALLOW: 'allow', UPGRADE_SCHEME: 'upgradeScheme', MODIFY_HEADERS: 'modifyHeaders', ALLOW_ALL_REQUESTS: 'allowAllRequests' };
		dnr.ResourceType ??= { MAIN_FRAME: 'main_frame', SUB_FRAME: 'sub_frame', STYLESHEET: 'stylesheet', SCRIPT: 'script', IMAGE: 'image', FONT: 'font', OBJECT: 'object', XMLHTTPREQUEST: 'xmlhttprequest', PING: 'ping', CSP_REPORT: 'csp_report', MEDIA: 'media', WEBSOCKET: 'websocket', WEBTRANSPORT: 'webtransport', WEBBUNDLE: 'webbundle', OTHER: 'other' };
		dnr.HeaderOperation ??= { APPEND: 'append', SET: 'set', REMOVE: 'remove' };
		dnr.DomainType ??= { FIRST_PARTY: 'firstParty', THIRD_PARTY: 'thirdParty' };
		dnr.RequestMethod ??= { CONNECT: 'connect', DELETE: 'delete', GET: 'get', HEAD: 'head', OPTIONS: 'options', PATCH: 'patch', POST: 'post', PUT: 'put', OTHER: 'other' };
		dnr.UnsupportedRegexReason ??= { SYNTAX_ERROR: 'syntaxError', MEMORY_LIMIT_EXCEEDED: 'memoryLimitExceeded' };
		for (const name of ['updateDynamicRules', 'getDynamicRules', 'updateSessionRules', 'getSessionRules', 'updateEnabledRulesets', 'getEnabledRulesets', 'updateStaticRules', 'getDisabledRuleIds', 'getAvailableStaticRuleCount', 'isRegexSupported', 'getMatchedRules', 'setExtensionActionOptions', 'testMatchOutcome']) {
			dnr[name] = fn(`declarativeNetRequest.${name}`);
		}
		dnr.onRuleMatchedDebug = event('declarativeNetRequest.onRuleMatchedDebug');
		replace('declarativeNetRequest', dnr);
	}

	// ---- browser.* -------------------------------------------------------------------------
	// Chromium 142 also gives an extension `browser`, a separate object that shares the
	// namespaces it has with `chrome` (`browser.tabs === chrome.tabs`) and lacks every one added
	// here. webextension-polyfill uses a native `browser` when there is one, so AdBlock's worker
	// read `browser.webNavigation` as undefined and stopped at its top level.
	const browserNs = g.browser as Record<string, any> | undefined;
	if (browserNs && typeof browserNs === 'object' && browserNs !== chrome) {
		for (const name of touched) {
			try {
				Object.defineProperty(browserNs, name, { configurable: false, enumerable: true, get: () => chrome[name], set: () => {} });
			} catch {
				define(browserNs, name, chrome[name]);
			}
		}
	}

}
