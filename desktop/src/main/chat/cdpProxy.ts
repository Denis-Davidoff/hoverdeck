// A browser tab's CDP channel, as VS Code's `browser` proposal hands one out
// (`BrowserTab.startCDPSession`): browser-level, scoped to the one tab. Built on the tab's
// `webContents.debugger`, which is attached to the page itself.
//
// Each client gets real sessions of its own, as in VS Code: `Target.attachToTarget` from the
// page's debugger session can attach to the page's own target (measured, Electron 45), so a
// client's `Runtime.enable`, bindings and scripts never reach another client's session.
// `Target.getTargets` is answered here, not by Chromium: from a page session it lists every
// target of the application — the application window included — so it is scoped to the page
// and the frames auto-attach reports for it.
import type { WebContents } from 'electron';

interface TargetInfo {
	readonly targetId: string;
	readonly type: string;
	readonly title: string;
	readonly url: string;
	readonly attached?: boolean;
	readonly parentFrameId?: string;
	readonly [key: string]: unknown;
}

interface Message {
	readonly id?: unknown;
	readonly method?: unknown;
	readonly params?: unknown;
	readonly sessionId?: unknown;
}

const debugProtocol = '1.3';

/** The one debugger attachment of a page, shared by every client session of the tab. */
class PageDebugger {
	private readonly clients = new Set<ProxySession>();
	/** Frames and workers in other processes, from auto-attach, by target id. */
	private readonly children = new Map<string, TargetInfo>();
	/** Our own auto-attach sessions (discovery only), real session id → target id. */
	private readonly discovery = new Map<string, string>();
	private pageInfo: TargetInfo | undefined;
	private starting: Promise<void> | undefined;
	private readonly onMessage = (_event: unknown, method: string, params: Record<string, unknown>, sessionId: string): void => this.message(method, params, sessionId);
	private readonly onDetach = (): void => this.lost();

	constructor(private readonly contents: WebContents) {}

	get pageId(): string | undefined {
		return this.pageInfo?.targetId;
	}

	start(): Promise<void> {
		this.starting ??= (async () => {
			const debug = this.contents.debugger;
			if (!debug.isAttached()) {
				debug.attach(debugProtocol);
			}
			debug.on('message', this.onMessage);
			debug.on('detach', this.onDetach);
			this.pageInfo = (await debug.sendCommand('Target.getTargetInfo')).targetInfo as TargetInfo;
			await debug.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
		})();
		return this.starting;
	}

	add(client: ProxySession): void {
		this.clients.add(client);
	}

	remove(client: ProxySession): void {
		this.clients.delete(client);
		if (this.clients.size === 0) {
			this.stop();
		}
	}

	targets(): TargetInfo[] {
		const page = this.pageInfo ? { ...this.pageInfo, url: this.contents.getURL(), title: this.contents.getTitle() } : undefined;
		return [...(page ? [page] : []), ...this.children.values()];
	}

	hasTarget(targetId: string): boolean {
		return targetId === this.pageInfo?.targetId || this.children.has(targetId);
	}

	send(method: string, params: unknown, sessionId?: string): Promise<unknown> {
		return this.contents.debugger.sendCommand(method, (params ?? {}) as Record<string, unknown>, sessionId);
	}

	private message(method: string, params: Record<string, unknown>, sessionId: string): void {
		if (method === 'Target.attachedToTarget') {
			const info = params.targetInfo as TargetInfo | undefined;
			const real = params.sessionId as string | undefined;
			// A frame in another process, found by our own auto-attach: listed, and watched for
			// frames inside it. A client's attach is announced the same way, often before its
			// answer, and only ever to a target already known — so a known target is a client's.
			if (info && real && info.targetId !== this.pageInfo?.targetId && !this.children.has(info.targetId) && !this.ownedByClient(real)) {
				this.discovery.set(real, info.targetId);
				this.children.set(info.targetId, info);
				void this.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }, real).catch(() => {});
				if (params.waitingForDebugger) {
					void this.send('Runtime.runIfWaitingForDebugger', {}, real).catch(() => {});
				}
			}
			return;
		}
		if (method === 'Target.detachedFromTarget') {
			const real = params.sessionId as string | undefined;
			const target = real ? this.discovery.get(real) : undefined;
			if (real && target) {
				this.discovery.delete(real);
				this.children.delete(target);
			}
			for (const client of this.clients) {
				client.detached(real, params);
			}
			return;
		}
		if (method === 'Target.targetInfoChanged') {
			const info = params.targetInfo as TargetInfo | undefined;
			if (info && this.children.has(info.targetId)) {
				this.children.set(info.targetId, info);
			}
		}
		if (!sessionId) {
			return;
		}
		for (const client of this.clients) {
			client.event(method, params, sessionId);
		}
	}

	private ownedByClient(real: string): boolean {
		return [...this.clients].some((client) => client.owns(real));
	}

	/** The page went (closed, crashed) or someone else took the debugger: every client ends. */
	private lost(): void {
		this.cleanup();
		for (const client of [...this.clients]) {
			client.ended();
		}
		this.clients.clear();
	}

	private stop(): void {
		this.cleanup();
		try {
			if (!this.contents.isDestroyed() && this.contents.debugger.isAttached()) {
				this.contents.debugger.detach();
			}
		} catch {
			// Already gone.
		}
	}

	private cleanup(): void {
		if (!this.contents.isDestroyed()) {
			this.contents.debugger.removeListener('message', this.onMessage);
			this.contents.debugger.removeListener('detach', this.onDetach);
		}
		this.children.clear();
		this.discovery.clear();
		this.starting = undefined;
		pages.delete(this.contents);
	}
}

const pages = new WeakMap<WebContents, PageDebugger>();

/** One client's channel: what `startCDPSession` answers. */
export class ProxySession {
	private readonly messageListeners = new Set<(message: unknown) => void>();
	private readonly closeListeners = new Set<() => void>();
	/** The real sessions this client attached. */
	private readonly sessions = new Set<string>();
	private closed = false;

	constructor(private readonly page: PageDebugger) {}

	owns(real: string): boolean {
		return this.sessions.has(real);
	}

	readonly onDidReceiveMessage = (listener: (message: unknown) => void) => {
		this.messageListeners.add(listener);
		return { dispose: () => this.messageListeners.delete(listener) };
	};

	readonly onDidClose = (listener: () => void) => {
		this.closeListeners.add(listener);
		return { dispose: () => this.closeListeners.delete(listener) };
	};

	private deliver(message: unknown): void {
		if (this.closed) {
			return;
		}
		for (const listener of [...this.messageListeners]) {
			try {
				listener(message);
			} catch (error) {
				console.error(error);
			}
		}
	}

	event(method: string, params: unknown, real: string): void {
		if (this.sessions.has(real)) {
			this.deliver({ method, params, sessionId: real });
		}
	}

	detached(real: string | undefined, params: unknown): void {
		if (real && this.sessions.delete(real)) {
			this.deliver({ method: 'Target.detachedFromTarget', params });
		}
	}

	async sendMessage(raw: unknown): Promise<void> {
		const message = (raw ?? {}) as Message;
		const id = message.id;
		const method = typeof message.method === 'string' ? message.method : '';
		const sessionId = typeof message.sessionId === 'string' ? message.sessionId : undefined;
		if (this.closed) {
			throw new Error('CDP session closed');
		}
		const answer = (result: unknown): void => this.deliver({ id, result: result ?? {}, ...(sessionId ? { sessionId } : {}) });
		const fail = (text: string, code = -32000): void => this.deliver({ id, error: { code, message: text }, ...(sessionId ? { sessionId } : {}) });
		try {
			if (sessionId) {
				if (!this.sessions.has(sessionId)) {
					fail('Session with given id not found.');
					return;
				}
				answer(await this.page.send(method, message.params, sessionId));
				return;
			}
			answer(await this.browserLevel(method, (message.params ?? {}) as Record<string, unknown>));
		} catch (error) {
			fail(error instanceof Error ? error.message : String(error));
		}
	}

	/** What the browser target answers, for this one tab. */
	private async browserLevel(method: string, params: Record<string, unknown>): Promise<unknown> {
		switch (method) {
			case 'Target.getTargets':
				return { targetInfos: this.page.targets() };
			case 'Target.getTargetInfo': {
				const wanted = typeof params.targetId === 'string' ? params.targetId : this.page.pageId;
				const info = this.page.targets().find((target) => target.targetId === wanted);
				if (!info) {
					throw new Error('No target with given id found');
				}
				return { targetInfo: info };
			}
			case 'Target.attachToTarget': {
				const targetId = typeof params.targetId === 'string' ? params.targetId : '';
				if (!this.page.hasTarget(targetId)) {
					throw new Error('No target with given id found');
				}
				const { sessionId } = (await this.page.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
				if (this.closed) {
					void this.page.send('Target.detachFromTarget', { sessionId }).catch(() => {});
					throw new Error('CDP session closed');
				}
				this.sessions.add(sessionId);
				return { sessionId };
			}
			case 'Target.detachFromTarget': {
				const real = typeof params.sessionId === 'string' ? params.sessionId : '';
				if (!this.sessions.has(real)) {
					throw new Error('No session with given id');
				}
				this.sessions.delete(real);
				await this.page.send('Target.detachFromTarget', { sessionId: real }).catch(() => {});
				return {};
			}
			case 'Target.setDiscoverTargets':
			case 'Target.setAutoAttach':
				// The proxy discovers for its clients; a client never changes that.
				return {};
			case 'Browser.getVersion':
				return { protocolVersion: debugProtocol, product: 'HoverDeck', revision: '', userAgent: '', jsVersion: process.versions.v8 };
			default:
				throw Object.assign(new Error(`'${method}' wasn't found`), { code: -32601 });
		}
	}

	async close(): Promise<void> {
		if (this.closed) {
			return;
		}
		for (const real of this.sessions) {
			void this.page.send('Target.detachFromTarget', { sessionId: real }).catch(() => {});
		}
		this.sessions.clear();
		this.ended();
		this.page.remove(this);
	}

	/** Called once, however it ends. */
	ended(): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		for (const listener of [...this.closeListeners]) {
			try {
				listener();
			} catch (error) {
				console.error(error);
			}
		}
		this.messageListeners.clear();
		this.closeListeners.clear();
	}
}

/** A new client channel on a page. */
export async function startProxySession(contents: WebContents): Promise<ProxySession> {
	if (contents.isDestroyed()) {
		throw new Error('The browser tab is closed.');
	}
	let page = pages.get(contents);
	if (!page) {
		page = new PageDebugger(contents);
		pages.set(contents, page);
	}
	const client = new ProxySession(page);
	page.add(client);
	try {
		await page.start();
	} catch (error) {
		page.remove(client);
		throw error;
	}
	return client;
}
