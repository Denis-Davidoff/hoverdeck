// The built-in ad and tracker blocker, on Brave's adblock-rust (adblockNative.ts). It works on
// the browser tabs' session by itself, without any extension:
//
// - requests: every http, https, ws and wss request of a tab is checked in main through the
//   shared `webRequest` hooks (netHooks.ts): blocked, redirected to a filter's neutral resource
//   (served by dataRedirect.ts), or given its address with tracking parameters removed;
// - pages: a preload in every frame (preload/adblock.ts) asks at document start for the page's
//   element-hiding selectors and inserts them as a user stylesheet, then asks for the generic
//   selectors matching the classes and ids that appear, and applies procedural filters.
//
// The filter lists (adblockLists.ts) are fetched at run time and checked for updates once a day;
// the engine is built from them in a utility process (adblockBuilder.ts) and kept serialized in
// `userData/adblock/engine.dat`, which loads in a few milliseconds at the next start.
//
// The user can switch it off, or off for one site (`settings.json` beside the lists), and has
// filters of their own (ownFilters.ts, "My Filters"), made by pointing at an element in the page.
// Those need no engine: they go to the page as they are, and change there without a reload.
import { app, ipcMain, net, utilityProcess, webContents, type IpcMainEvent, type IpcMainInvokeEvent, type OnBeforeRequestListenerDetails, type Session, type WebContents, type WebFrameMain } from 'electron';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { AdblockState } from '../shared/api';
import { adblockNative, type Native } from './adblockNative';
import { catalogUrl, chooseLists, languageCodes, type ListSource } from './adblockLists';
import { dataRedirect, serveDataRedirects } from './dataRedirect';
import { engineProbe, extraLists, ownFilterList } from './adblockOwnList';
import { fetchResources } from './adblockResources';
import { resourceTypeOf } from './dnr';
import { lowerPriority } from './lowPriority';
import { netHooks } from './netHooks';
import { OwnFilterStore } from './ownFilters';
import { normalizeDraft, whereMatches, type FilterDraft } from '../shared/pageFilters';

const updateEveryMs = 24 * 60 * 60 * 1000;
const maxListBytes = 30 * 1024 * 1024;
const requestUrls = ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'];

interface Settings {
	enabled: boolean;
	/** Sites (host names) the blocker leaves alone. */
	allow: string[];
}

interface ListMeta {
	file: string;
	etag?: string;
	lastModified?: string;
	fetchedAt: number;
	permissions: number;
}

interface Meta {
	version: 1;
	updatedAt: number;
	lists: Record<string, ListMeta>;
	/** The lists the engine on disk was built from. */
	built: string[];
}


export class AdBlocker {
	private native: Native | null = null;
	private engine: unknown;
	private settings: Settings = { enabled: true, allow: [] };
	private meta: Meta = { version: 1, updatedAt: 0, lists: {}, built: [] };
	private readonly blocked = new Map<number, number>();
	/** Elements hidden or removed, as each frame's preload last counted them. */
	private readonly hidden = new Map<number, Map<string, number>>();
	private readonly listeners = new Set<(contentsId: number) => void>();
	private readonly notifying = new Map<number, NodeJS.Timeout>();
	private readonly stateListeners = new Set<() => void>();
	/** Each tab's site, kept from its navigations: a request does not ask its WebContents. */
	private readonly tops = new Map<number, string>();
	/** The allowed sites as a set, looked up label by label (`a.b.example.com`, `b.example.com`, …). */
	private allowSet = new Set<string>();
	/** Element hiding by site: the same answer for every frame and page of a site, until the engine or the settings change. */
	private readonly cosmeticCache = new Map<string, CosmeticAnswer>();
	private updating: Promise<void> | undefined;
	private error: string | undefined;
	private timer: NodeJS.Timeout | undefined;
	/** The user's own filters. */
	readonly own: OwnFilterStore;
	/** Tabs whose page has the picker open, and what it added there, for its Undo. A page may add nothing otherwise. */
	private readonly picks = new Map<number, { serial: number; added: { id: string; was: 'absent' | 'off' }[] }>();
	private pickSerial = 0;

	constructor(private readonly session: () => Session) {
		this.own = new OwnFilterStore(join(this.root, 'my-filters.json'), () => {
			this.sendOwn();
			this.stateChanged();
		});
	}

	private get root(): string {
		return join(app.getPath('userData'), 'adblock');
	}

	start(): void {
		// Before anything can return: My Filters is there without the blocker too, and a list that
		// was never read would be written over by the first filter added.
		this.own.load();
		this.native = adblockNative();
		if (!this.native) return;
		try {
			const saved = JSON.parse(readFileSync(join(this.root, 'settings.json'), 'utf8')) as Partial<Settings>;
			this.settings = {
				enabled: saved.enabled !== false,
				allow: Array.isArray(saved.allow) ? saved.allow.filter((h): h is string => typeof h === 'string' && /^[a-z0-9.-]{1,253}$/.test(h)).slice(0, 5000) : [],
			};
		} catch {
			// first start
		}
		this.allowSet = new Set(this.settings.allow);
		try {
			this.meta = { ...this.meta, ...(JSON.parse(readFileSync(join(this.root, 'lists.json'), 'utf8')) as Meta) };
		} catch {
			// none yet
		}
		this.load();
		const ses = this.session();
		serveDataRedirects(ses);
		ses.registerPreloadScript({ id: 'hoverdeck-adblock', type: 'frame', filePath: join(__dirname, '../preload/adblock.cjs'), matches: ['http://*/*', 'https://*/*'] });
		ipcMain.on('hoverdeck-adblock:cosmetic', (event, url: unknown) => {
			event.returnValue = typeof url === 'string' && this.fromTab(event) ? { rules: this.cosmetic(event, url), own: this.onFor(event.sender) ? this.own.forHost(hostOf(url)) : [] } : null;
		});
		ipcMain.on('hoverdeck-adblock:hidden', (event, count: unknown) => {
			if (!this.fromTab(event) || typeof count !== 'number' || !Number.isInteger(count) || count < 0) return;
			const id = event.sender.id;
			let frames = this.hidden.get(id);
			if (!frames) {
				if (this.hidden.size > 2000) this.hidden.clear();
				this.hidden.set(id, (frames = new Map()));
			}
			const key = `${event.processId}:${event.frameId}`;
			if (frames.get(key) === count || (!frames.has(key) && frames.size >= 200)) return;
			frames.set(key, Math.min(count, 100_000));
			this.notify(id);
		});
		ipcMain.handle('hoverdeck-adblock:generic', (event, classes: unknown, ids: unknown, exceptions: unknown) => this.generic(event, classes, ids, exceptions));
		ipcMain.on('hoverdeck-adblock:own-used', (event, ids: unknown) => {
			if (this.fromTab(event) && Array.isArray(ids)) this.own.used(ids.filter((id): id is string => typeof id === 'string').slice(0, 500));
		});
		ipcMain.handle('hoverdeck-adblock:own-add', (event, drafts: unknown) => this.addPicked(event, drafts));
		// What the last Hide made (`ids`), of what this picker made: "Hide another" keeps the ones before.
		ipcMain.handle('hoverdeck-adblock:own-undo', (event, ids: unknown) => {
			const pick = this.pickOf(event);
			if (!pick || !Array.isArray(ids)) return;
			const undone = pick.added.filter((a) => ids.includes(a.id));
			pick.added = pick.added.filter((a) => !undone.includes(a));
			for (const { id, was } of undone) {
				const filter = this.own.all().find((f) => f.id === id);
				if (was === 'absent') this.own.remove([id]);
				else if (filter) this.own.save(id, { ...filter, enabled: false });
			}
		});
		// By its number: a picker opened over another ends that one, whose end arrives after the new one began.
		ipcMain.on('hoverdeck-adblock:pick-end', (event, serial: unknown) => {
			if (this.pickOf(event)?.serial === serial) this.picks.delete(event.sender.id);
		});
		this.hook();
		// The shield names the page's site: told when a tab arrives at another page.
		app.on('web-contents-created', (_event, contents) => {
			if (contents.session !== ses) return;
			const id = contents.id;
			contents.on('did-navigate', (_e, url) => {
				if (this.tops.size > 2000) this.tops.clear();
				this.tops.set(id, hostOf(url));
				// The picker went with its page.
				this.picks.delete(id);
				this.notify(id);
			});
			contents.once('destroyed', () => {
				this.tops.delete(id);
				this.picks.delete(id);
				this.blocked.delete(id);
				this.hidden.delete(id);
			});
		});
		// The lists: now if there are none, else once a day, a while after the start.
		const due = () => Date.now() - this.meta.updatedAt > updateEveryMs || !this.engine || !this.meta.built.includes(ownListKey(ownFilterList())) || !existsSync(join(this.root, 'resources.json'));
		setTimeout(() => {
			if (due()) void this.update();
		}, this.engine && this.meta.built.includes(ownListKey(ownFilterList())) ? 30_000 : 1_000).unref();
		this.timer = setInterval(() => {
			if (due()) void this.update();
		}, 60 * 60 * 1000);
		this.timer.unref();
	}

	dispose(): void {
		if (this.timer) clearInterval(this.timer);
	}

	/** The state for a tab's page (`contents`), or the blocker's own without one. */
	state(contents?: WebContents): AdblockState {
		let host = '';
		let url = '';
		try {
			url = contents && !contents.isDestroyed() ? contents.getURL() : '';
			host = hostOf(url);
		} catch {
			// gone
		}
		return {
			available: !!this.native,
			enabled: this.settings.enabled,
			ready: !!this.engine,
			host,
			siteAllowed: !!host && this.isAllowed(host),
			blocked: contents ? this.blockedIn(contents.id) : 0,
			hidden: contents ? this.hiddenIn(contents.id) : 0,
			lists: this.meta.built.length,
			updatedAt: this.meta.updatedAt,
			updating: !!this.updating,
			error: this.error,
			canPick: !!contents && this.canPick(contents),
			ownHere: host ? this.own.countFor(url) : 0,
			ownTotal: this.own.all().length,
		};
	}

	/** Requests blocked in a tab since its page was loaded. */
	blockedIn(contentsId: number): number {
		return this.blocked.get(contentsId) ?? 0;
	}

	/** Elements hidden or removed in a tab's page, its frames included. */
	hiddenIn(contentsId: number): number {
		let total = 0;
		for (const count of this.hidden.get(contentsId)?.values() ?? []) total += count;
		return total;
	}

	/** A tab's counts changed (at most a few times a second). */
	onCounts(listener: (contentsId: number) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Switched on or off, a site allowed, the lists updated. */
	onState(listener: () => void): () => void {
		this.stateListeners.add(listener);
		return () => this.stateListeners.delete(listener);
	}

	private stateChanged(): void {
		for (const listener of this.stateListeners) listener();
	}

	available(): boolean {
		return !!this.native;
	}

	isAllowed(host: string): boolean {
		if (!this.allowSet.size) return false;
		for (let h = host.toLowerCase(); ; ) {
			if (this.allowSet.has(h)) return true;
			const dot = h.indexOf('.');
			if (dot < 0) return false;
			h = h.slice(dot + 1);
		}
	}

	async setEnabled(enabled: boolean): Promise<void> {
		this.settings = { ...this.settings, enabled };
		this.hook();
		this.sendOwn();
		this.stateChanged();
		await this.saveSettings();
	}

	/** Leaves `host` alone (`allowed`), or blocks on it again. */
	async setAllowed(host: string, allowed: boolean): Promise<void> {
		const h = host.toLowerCase().replace(/^www\./, '');
		if (!/^[a-z0-9.-]{1,253}$/.test(h)) return;
		const allow = this.settings.allow.filter((a) => a !== h && !(allowed === false && h.endsWith(`.${a}`)));
		if (allowed) allow.push(h);
		this.settings = { ...this.settings, allow };
		this.allowSet = new Set(allow);
		this.sendOwn();
		this.stateChanged();
		await this.saveSettings();
	}

	// ---- the user's own filters ---------------------------------------------------------------

	/** Whether the picker can be drawn in a tab: a web page, with the blocker on there (a filter would do nothing otherwise). */
	canPick(contents: WebContents): boolean {
		return !!this.native && !contents.isDestroyed() && contents.session === this.session() && /^https?:/.test(contents.getURL()) && this.onFor(contents);
	}

	/** Opens the picker in a tab's page: at a point (a right click there), to be pointed, or on what looks like advertising. */
	pick(contents: WebContents, mode: 'element' | 'scan', point?: { x: number; y: number }): boolean {
		if (!this.canPick(contents)) return false;
		const serial = ++this.pickSerial;
		this.picks.set(contents.id, { serial, added: [] });
		// The page takes the keyboard: the picker's keys are pressed there.
		contents.focus();
		contents.mainFrame.send('hoverdeck-adblock:pick', { serial, mode, ...(point ? { x: point.x, y: point.y } : {}) });
		return true;
	}

	private pickOf(event: IpcMainEvent | IpcMainInvokeEvent): { serial: number; added: { id: string; was: 'absent' | 'off' }[] } | undefined {
		return this.fromTab(event) && event.senderFrame && event.senderFrame === event.sender.mainFrame ? this.picks.get(event.sender.id) : undefined;
	}

	/** What the picker made. Only while main itself has it open there, and only for places that cover that page. */
	private addPicked(event: IpcMainInvokeEvent, drafts: unknown): string[] {
		const added = this.pickOf(event)?.added;
		const url = event.senderFrame?.url ?? '';
		if (!added || !Array.isArray(drafts) || !drafts.length || drafts.length > 60) throw new Error('No element is being picked here.');
		const good = drafts.map((d: Partial<Record<keyof FilterDraft, unknown>> | null) => (d && typeof d.where === 'string' && typeof d.body === 'string' ? normalizeDraft({ where: d.where, body: d.body, ...(typeof d.note === 'string' ? { note: d.note } : {}) }) : undefined));
		if (good.some((d) => !d || !whereMatches(d.where, url))) throw new Error('Not a filter for this page.');
		const now = this.own.add(good as FilterDraft[]);
		added.push(...now);
		return now.map((a) => a.id);
	}

	/** Every open page's own filters again, in each of its frames. */
	private sendOwn(): void {
		if (!this.native) return;
		const ses = this.session();
		for (const contents of webContents.getAllWebContents()) {
			try {
				if (contents.isDestroyed() || contents.session !== ses) continue;
				const on = this.onFor(contents);
				for (const frame of contents.mainFrame.framesInSubtree) {
					if (/^https?:/.test(frame.url)) frame.send('hoverdeck-adblock:own', on ? this.own.forHost(hostOf(frame.url)) : []);
				}
			} catch {
				// a frame that went meanwhile
			}
		}
	}

	private async saveSettings(): Promise<void> {
		await this.write('settings.json', JSON.stringify(this.settings, null, '\t'));
	}

	private async write(name: string, data: string | Buffer): Promise<void> {
		await mkdir(this.root, { recursive: true });
		const file = join(this.root, name);
		const temp = `${file}.${process.pid}.tmp`;
		await writeFile(temp, data);
		await rename(temp, file);
	}

	/**
	 * Loads the engine kept on disk; a missing or damaged file leaves the previous one. The binding
	 * throws away `deserialize`'s own verdict (adblock-rs 0.13.6, `js/src/lib.rs`), so a damaged
	 * file, or one an earlier adblock-rs wrote, leaves an engine with no filters and no error: the
	 * engine is asked about a request HoverDeck's own list always blocks before it is used. Refused,
	 * there is no engine, and the next check (`due`) builds one.
	 */
	private load(): boolean {
		const native = this.native;
		const file = join(this.root, 'engine.dat');
		if (!native || !existsSync(file)) return false;
		try {
			const bytes = readFileSync(file);
			const engine = native.Engine_constructor(native.FilterSet_constructor(false));
			native.Engine_deserialize(engine, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
			if (!native.Engine_check(engine, engineProbe.url, engineProbe.source, engineProbe.type, 'GET', false)) {
				console.error('[hoverdeck] the ad blocker\'s engine on disk blocks nothing; it will be built again');
				return false;
			}
			this.useResources(engine);
			this.engine = engine;
			this.cosmeticCache.clear();
			return true;
		} catch (error) {
			console.error('[hoverdeck] the ad blocker\'s engine could not be read', error);
			return false;
		}
	}

	/** The scriptlets and `$redirect` replacements kept beside the engine (adblockResources.ts). */
	private useResources(engine: unknown): void {
		try {
			const resources = JSON.parse(readFileSync(join(this.root, 'resources.json'), 'utf8')) as unknown;
			if (Array.isArray(resources)) this.native!.Engine_useResources(engine, resources);
		} catch {
			// none yet: filters naming a resource block without replacing, and inject nothing
		}
	}

	// ---- the lists --------------------------------------------------------------------------

	/** Fetches what changed and rebuilds the engine; one at a time. */
	update(force = false): Promise<void> {
		if (!this.updating) setImmediate(() => this.stateChanged());
		this.updating ??= this.updateNow(force).catch((error) => {
			this.error = error instanceof Error ? error.message : String(error);
			console.error('[hoverdeck] the ad blocker\'s lists could not be updated', error);
		}).finally(() => {
			this.updating = undefined;
			this.stateChanged();
		});
		return this.updating;
	}

	private async updateNow(force: boolean): Promise<void> {
		await mkdir(join(this.root, 'lists'), { recursive: true });
		// The checks serve their own list on loopback (scripts/check-adblock.mjs), and their resources.
		const given = process.env['HOVERDECK_CHECK'] === '1' ? process.env['HOVERDECK_ADBLOCK_LISTS'] : undefined;
		const givenResources = process.env['HOVERDECK_CHECK'] === '1' ? process.env['HOVERDECK_ADBLOCK_RESOURCES'] : undefined;
		const resources = (givenResources ? readFile(givenResources, 'utf8').then((t) => JSON.parse(t) as unknown[]) : fetchResources()).catch((error) => {
			console.error('[hoverdeck] the ad blocker\'s resources could not be fetched', error);
			return undefined;
		});
		let catalog: unknown;
		if (given) {
			// no catalogue
		} else try {
			const text = await this.fetchText(catalogUrl, 2 * 1024 * 1024);
			catalog = JSON.parse(text);
			await this.write('catalog.json', text);
		} catch {
			try {
				catalog = JSON.parse(await readFile(join(this.root, 'catalog.json'), 'utf8'));
			} catch {
				catalog = undefined;
			}
		}
		const sources = given ? given.split(',').map((url) => ({ url, permissions: 0 })) : chooseLists(catalog, languageCodes(app.getPreferredSystemLanguages()));
		if (!given) for (const extra of extraLists) if (!sources.some((s) => s.url === extra.url)) sources.push({ ...extra });
		// HoverDeck's own list goes in every engine; a new build of it rebuilds the engine.
		const own = ownFilterList();
		await writeFile(join(this.root, 'lists', 'hoverdeck.txt'), own);
		const ownKey = ownListKey(own);
		let changed = force || !this.engine || [...sources.map((s) => s.url), ownKey].sort().join() !== [...this.meta.built].sort().join();
		const lists: Record<string, ListMeta> = {};
		const queue = [...sources];
		const worker = async () => {
			for (let source = queue.shift(); source; source = queue.shift()) {
				const fresh = await this.fetchList(source, this.meta.lists[source.url]);
				if (fresh) {
					lists[source.url] = fresh.meta;
					changed ||= fresh.changed;
				}
			}
		};
		await Promise.all(Array.from({ length: 6 }, worker));
		const usable = sources.filter((s) => lists[s.url]);
		if (!usable.length) throw new Error('No filter list could be fetched.');
		this.meta = { ...this.meta, lists, updatedAt: Date.now() };
		if (changed) {
			await this.build([
				{ path: join(this.root, 'lists', 'hoverdeck.txt'), permissions: 0 },
				...usable.map((s) => ({ path: join(this.root, 'lists', lists[s.url]!.file), permissions: lists[s.url]!.permissions })),
			]);
			this.meta.built = [...usable.map((s) => s.url), ownKey];
		}
		const fetched = await resources;
		if (fetched?.length) {
			await this.write('resources.json', JSON.stringify(fetched));
			if (this.engine) this.useResources(this.engine);
			this.cosmeticCache.clear();
		}
		this.error = undefined;
		await this.write('lists.json', JSON.stringify(this.meta, null, '\t'));
	}

	private async fetchText(url: string, limit: number, headers: Record<string, string> = {}): Promise<string> {
		const response = await net.fetch(url, { headers, credentials: 'omit', signal: AbortSignal.timeout(60_000) } as RequestInit);
		if (!response.ok) throw new Error(`${url}: ${response.status}`);
		const text = await response.text();
		if (text.length > limit) throw new Error(`${url}: too large`);
		return text;
	}

	/** A list fetched again only when the server says it changed; the kept copy otherwise, or when the network fails. */
	private async fetchList(source: ListSource, before: ListMeta | undefined): Promise<{ meta: ListMeta; changed: boolean } | undefined> {
		const file = `${createHash('sha1').update(source.url).digest('hex')}.txt`;
		const path = join(this.root, 'lists', file);
		const kept = before && existsSync(path) ? { ...before, file, permissions: source.permissions } : undefined;
		try {
			const headers: Record<string, string> = {};
			if (kept?.etag) headers['If-None-Match'] = kept.etag;
			if (kept?.lastModified) headers['If-Modified-Since'] = kept.lastModified;
			const response = await net.fetch(source.url, { headers, credentials: 'omit', signal: AbortSignal.timeout(60_000) } as RequestInit);
			if (response.status === 304 && kept) return { meta: { ...kept, fetchedAt: Date.now() }, changed: false };
			if (!response.ok) return kept ? { meta: kept, changed: false } : undefined;
			const text = await response.text();
			if (text.length > maxListBytes || /^\s*</.test(text)) return kept ? { meta: kept, changed: false } : undefined;
			await writeFile(path, text);
			return { meta: { file, etag: response.headers.get('etag') ?? undefined, lastModified: response.headers.get('last-modified') ?? undefined, fetchedAt: Date.now(), permissions: source.permissions }, changed: true };
		} catch {
			return kept ? { meta: kept, changed: false } : undefined;
		}
	}

	/** Builds the engine in a utility process, then loads it. */
	private build(lists: { path: string; permissions: number }[]): Promise<void> {
		return new Promise((resolve, reject) => {
			const child = utilityProcess.fork(join(__dirname, 'adblockBuilder.js'), [], { serviceName: 'HoverDeck ad blocker' });
			// Background work: off the performance cores, so pages opened meanwhile are not slowed.
			child.once('spawn', () => lowerPriority(child.pid));
			const timer = setTimeout(() => {
				child.kill();
				reject(new Error('Building the ad blocker took too long.'));
			}, 120_000);
			child.once('message', (message: { ok: boolean; error?: string }) => {
				clearTimeout(timer);
				child.kill();
				if (message.ok && this.load()) resolve();
				else reject(new Error(message.error ?? 'The ad blocker\'s engine could not be built.'));
			});
			child.once('exit', (code) => {
				clearTimeout(timer);
				reject(new Error(`The ad blocker's builder stopped (${code}).`));
			});
			child.postMessage({ lists, out: join(this.root, 'engine.dat') });
		});
	}

	// ---- requests ---------------------------------------------------------------------------

	private hook(): void {
		netHooks(this.session()).setBeforeRequest('adblock', this.settings.enabled ? { urls: requestUrls, run: (details) => this.beforeRequest(details) } : undefined);
	}

	private beforeRequest(details: OnBeforeRequestListenerDetails): { cancel: true } | { redirectURL: string } | undefined {
		const native = this.native;
		const engine = this.engine;
		if (!native || !this.settings.enabled) return undefined;
		const type = resourceTypeOf(details.resourceType);
		const contentsId = details.webContentsId;
		if (type === 'main_frame') {
			// A page the user opens is never blocked; a new page starts the count again.
			if (contentsId !== undefined && (this.blocked.delete(contentsId) || this.hidden.delete(contentsId))) {
				this.hidden.delete(contentsId);
				this.notify(contentsId);
			}
			return undefined;
		}
		const initiator = details.initiatorOrigin;
		if (initiator && /^(chrome-extension|devtools|chrome|hoverdeck)/.test(initiator)) return undefined;
		let topHost = contentsId === undefined ? undefined : this.tops.get(contentsId);
		if (topHost === undefined) {
			try {
				topHost = hostOf(details.webContents?.getURL() ?? '');
			} catch {
				topHost = '';
			}
		}
		if (topHost && this.isAllowed(topHost)) return undefined;
		// A request a site's service worker sends on (`respondWith(fetch(…))`) has no tab and no
		// frame: the site is only its initiator. Allowing the site covers it too.
		if (!topHost && initiator) {
			try {
				const initiatorHost = hostOf(initiator);
				if (initiatorHost && this.isAllowed(initiatorHost)) return undefined;
			} catch {
				// not an address
			}
		}
		if (this.own.blocksRequest(details.url, topHost || hostOf(initiator ?? ''))) {
			this.countBlocked(contentsId);
			return { cancel: true };
		}
		if (!engine) return undefined;
		const source = sourceOf(details, type) || (topHost ? `https://${topHost}/` : details.url);
		const method = details.method.toUpperCase();
		let result;
		try {
			// Most requests are neither blocked nor rewritten: the plain answer is a yes or no, and the
			// full one (which filter, the redirect, the address with parameters removed) is asked
			// for only when it can say something.
			if (!details.url.includes('?') && !native.Engine_check(engine, details.url, source, type, method, false)) return undefined;
			result = native.Engine_check(engine, details.url, source, type, method, true);
		} catch {
			return undefined;
		}
		if (result.rewritten_url && result.rewritten_url !== details.url && !result.should_block) {
			return { redirectURL: result.rewritten_url };
		}
		if (!result.should_block) return undefined;
		this.countBlocked(contentsId);
		if (result.redirect) {
			return { redirectURL: result.redirect.startsWith('data:') ? dataRedirect(this.session(), result.redirect) : result.redirect };
		}
		return { cancel: true };
	}

	private countBlocked(contentsId: number | undefined): void {
		if (contentsId === undefined) return;
		const count = (this.blocked.get(contentsId) ?? 0) + 1;
		if (this.blocked.size > 2000) this.blocked.clear();
		this.blocked.set(contentsId, count);
		this.notify(contentsId);
	}

	private notify(contentsId: number): void {
		if (this.notifying.has(contentsId)) return;
		this.notifying.set(contentsId, setTimeout(() => {
			this.notifying.delete(contentsId);
			for (const listener of this.listeners) listener(contentsId);
		}, 250));
	}

	// ---- pages ------------------------------------------------------------------------------

	private fromTab(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		return event.sender.session === this.session();
	}

	private activeFor(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		return !!this.engine && this.fromTab(event) && this.onFor(event.sender);
	}

	/** Whether the blocker is on for a tab's page, with or without an engine. */
	private onFor(contents: WebContents): boolean {
		if (!this.settings.enabled) return false;
		try {
			const host = hostOf(contents.getURL());
			return !host || !this.isAllowed(host);
		} catch {
			return false;
		}
	}

	private cosmetic(event: IpcMainEvent, url: string): CosmeticAnswer | null {
		if (!/^https?:/.test(url) || url.length > 8192 || !this.activeFor(event)) return null;
		const host = hostOf(url);
		const cached = this.cosmeticCache.get(host);
		if (cached) {
			// Most recently used last, so the oldest goes first.
			this.cosmeticCache.delete(host);
			this.cosmeticCache.set(host, cached);
			return cached;
		}
		try {
			const resources = this.native!.Engine_urlCosmeticResources(this.engine, url);
			const answer: CosmeticAnswer = {
				css: stylesheet(resources.hide_selectors),
				script: resources.injected_script ?? '',
				procedural: (resources.procedural_actions ?? []).slice(0, 2000),
				generichide: resources.generichide,
				exceptions: (resources.exceptions ?? []).slice(0, 5000),
			};
			if (host) {
				if (this.cosmeticCache.size >= 300) this.cosmeticCache.delete(this.cosmeticCache.keys().next().value!);
				this.cosmeticCache.set(host, answer);
			}
			return answer;
		} catch {
			return null;
		}
	}

	private generic(event: IpcMainInvokeEvent, classes: unknown, ids: unknown, exceptions: unknown): string {
		if (!this.activeFor(event)) return '';
		const list = (value: unknown, max: number): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.length <= 200).slice(0, max) : []);
		try {
			return stylesheet(this.native!.Engine_hiddenClassIdSelectors(this.engine, list(classes, 5000), list(ids, 5000), list(exceptions, 5000)));
		} catch {
			return '';
		}
	}
}

interface CosmeticAnswer {
	css: string;
	script: string;
	procedural: string[];
	generichide: boolean;
	exceptions: string[];
}

function ownListKey(text: string): string {
	return `hoverdeck:${createHash('sha1').update(text).digest('hex').slice(0, 12)}`;
}

/** One rule per selector, so a selector the page's browser does not know drops only itself. */
function stylesheet(selectors: readonly string[]): string {
	return selectors.filter((s) => !/[{}]/.test(s)).map((s) => `${s}{display:none!important}`).join('\n');
}

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.toLowerCase();
	} catch {
		return '';
	}
}

/** The document a request comes from (a frame's own document; for a frame being loaded, its parent's). */
function sourceOf(details: OnBeforeRequestListenerDetails, type: string): string {
	try {
		const frame: WebFrameMain | null | undefined = details.frame;
		let current = type === 'sub_frame' ? (frame?.parent ?? frame) : frame;
		for (let depth = 0; current && depth < 20; depth++) {
			const url = current.url;
			if (url && /^https?:/.test(url)) return url;
			current = current.parent;
		}
	} catch {
		// the frame went
	}
	const initiator = details.initiatorOrigin;
	if (initiator && initiator !== 'null') return `${initiator}/`;
	return details.referrer || '';
}

let blocker: AdBlocker | undefined;

export function adBlocker(): AdBlocker | undefined {
	return blocker;
}

export function startAdBlocker(session: () => Session): AdBlocker {
	blocker = new AdBlocker(session);
	if (process.env['HOVERDECK_CHECK'] === '1') {
		(globalThis as { __hoverdeckAdBlocker?: unknown }).__hoverdeckAdBlocker = blocker;
	}
	blocker.start();
	return blocker;
}
