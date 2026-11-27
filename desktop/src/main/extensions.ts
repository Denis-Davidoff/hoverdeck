// Chrome extensions from the Chrome Web Store, in the browser tabs' session.
//
// Installing is what Chrome does, without Chrome: ask the update service for the extension
// (`webStore.ts`), download the CRX it names, check its sha256 against the answer, verify the
// CRX's signatures and that it is the id asked for (`crx.ts`), unpack it (`zipRead.ts`) with
// its developer key put back into the manifest, so Chromium gives it the store's id, and load
// it with `session.extensions.loadExtension`. Electron forgets loaded extensions between runs,
// so every enabled one is loaded again at start, before any tab is made.
//
// On disk, in `userData/extensions/`: `extensions.json` (what is installed and enabled) and one
// folder per version, `<id>/<version>/`. A new version is unpacked beside the old one and only
// then takes its place; an extension's storage is keyed by its id and survives updates.
//
// Electron implements only part of the `chrome.*` APIs; `extensionApi.ts` provides the toolbar,
// tabs and windows, context menus, notifications, cookies and permissions on top, and
// `dnrHost.ts` enforces `declarativeNetRequest`. What neither has (native messaging, among
// others) an extension calls and fails at.
import { app, BrowserWindow, dialog, ipcMain, net, type IpcMainInvokeEvent, type Session, type WebContents } from 'electron';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Channel, type ExtensionInfo, type ExtensionResult } from '../shared/api';
import { CrxError, isExtensionId, parseCrx } from './crx';
import { accessAdded, describeAccess, localizedName, manifestWithKey, parseManifest, summarize } from './extensionManifest';
import { compareVersions, idFromInput, isStoreDownload, readUpdateAnswer, updateCheckUrl } from './webStore';
import { readZip, ZipError } from './zipRead';

interface Stored {
	readonly id: string;
	readonly version: string;
	readonly enabled: boolean;
	readonly installedAt: number;
	readonly updatedAt?: number;
	/** Optional API permissions the user granted through `chrome.permissions.request`. */
	readonly optional?: readonly string[];
}

interface StoreFile {
	readonly version: 1;
	readonly extensions: Stored[];
}

const maxDownload = 200 * 1024 * 1024;
/** Permissions Chromium does not know that HoverDeck provides itself (main/extensionApi.ts). */
const providedApis = new Set(['contextMenus', 'menus', 'notifications', 'cookies', 'tabs', 'activeTab', 'windows', 'webNavigation']);
const updateEveryMs = 5 * 60 * 60 * 1000;

export class ExtensionStore {
	private stored = new Map<string, Stored>();
	/** Why an installed extension did not load, by id. */
	private readonly errors = new Map<string, string>();
	/** Permissions Chromium did not know when loading it (Electron lacks the API), by id. */
	private readonly unknown = new Map<string, string[]>();
	private readonly manifests = new Map<string, Record<string, unknown>>();
	private readonly busy = new Map<string, Promise<ExtensionResult>>();
	/** An update that asked for more and was declined: the version, so the automatic check asks once. */
	private readonly declined = new Map<string, string>();
	private readonly listeners = new Set<(list: ExtensionInfo[]) => void>();
	private writing: Promise<void> = Promise.resolve();
	private timer: NodeJS.Timeout | undefined;

	constructor(
		private readonly root: string,
		private readonly session: () => Session,
	) {}

	private get file(): string {
		return join(this.root, 'extensions.json');
	}

	private folder(id: string, version: string): string {
		return join(this.root, id, version);
	}

	/** Reads what is installed and loads every enabled extension. Call once, after `ready`. */
	async start(): Promise<void> {
		// Electron reports what an extension asks for and it does not have as a process warning:
		// "Warnings loading extension at <path>:\n  Permission 'contextMenus' is unknown."
		process.on('warning', (warning) => {
			if (warning.name !== 'ExtensionLoadWarning') {
				return;
			}
			const at = /extensions[\\/]([a-p]{32})[\\/]/.exec(warning.message);
			if (at) {
				this.unknown.set(at[1]!, [...warning.message.matchAll(/Permission '([^']+)' is unknown/g)].map((m) => m[1]!));
			}
		});
		try {
			const raw = JSON.parse(await readFile(this.file, 'utf8')) as Partial<StoreFile>;
			for (const item of Array.isArray(raw.extensions) ? raw.extensions : []) {
				if (item && isExtensionId(item.id) && typeof item.version === 'string' && /^[\d.]+$/.test(item.version)) {
					const optional = Array.isArray(item.optional) ? item.optional.filter((p): p is string => typeof p === 'string' && /^[A-Za-z.]{1,64}$/.test(p)).slice(0, 64) : [];
					this.stored.set(item.id, { id: item.id, version: item.version, enabled: item.enabled !== false, installedAt: Number(item.installedAt) || Date.now(), updatedAt: Number(item.updatedAt) || undefined, optional: optional.length ? optional : undefined });
				}
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				// Unreadable: keep it aside rather than write an empty list over it.
				await rename(this.file, `${this.file}.unreadable-${Date.now()}`).catch(() => {});
			}
		}
		await Promise.all([...this.stored.values()].filter((item) => item.enabled).map((item) => this.load(item)));
		this.timer = setInterval(() => void this.checkUpdates(), updateEveryMs);
		this.timer.unref();
		setTimeout(() => void this.checkUpdates(), 60_000).unref();
	}

	dispose(): void {
		if (this.timer) {
			clearInterval(this.timer);
		}
	}

	onChanged(listener: (list: ExtensionInfo[]) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	has(id: string): boolean {
		return this.stored.has(id);
	}

	/** A file of HoverDeck's own about an extension, beside its versions (kept across updates, removed with it). */
	dataFile(id: string, name: string): string {
		return join(this.root, id, name);
	}

	/** The installed version, or `undefined`. */
	versionOf(id: string): string | undefined {
		return this.stored.get(id)?.version;
	}

	/** The folder of an installed extension's current version. */
	pathOf(id: string): string | undefined {
		const item = this.stored.get(id);
		return item ? this.folder(item.id, item.version) : undefined;
	}

	/** Installed, enabled and loaded now. */
	isActive(id: string): boolean {
		return this.stored.get(id)?.enabled === true && !!this.session().extensions.getExtension(id);
	}

	activeIds(): string[] {
		return [...this.stored.keys()].filter((id) => this.isActive(id));
	}

	/** Its manifest as written (with the key put back), read once per version. */
	manifestOf(id: string): Record<string, unknown> | undefined {
		const path = this.pathOf(id);
		if (!path) {
			return undefined;
		}
		const cached = this.manifests.get(path);
		if (cached) {
			return cached;
		}
		try {
			const manifest = parseManifest(readFileSync(join(path, 'manifest.json'), 'utf8'));
			this.manifests.set(path, manifest);
			return manifest;
		} catch {
			return undefined;
		}
	}

	/** The name the user sees, in their language. */
	nameOfInstalled(id: string): string {
		const path = this.pathOf(id);
		const manifest = this.manifestOf(id);
		return path && manifest ? this.nameOf(path, manifest) : id;
	}

	/** The optional permissions granted to it, those its current manifest still lists. */
	optionalGranted(id: string): string[] {
		const offered = new Set(summarize(this.manifestOf(id) ?? {}).optionalPermissions);
		return (this.stored.get(id)?.optional ?? []).filter((p) => offered.has(p));
	}

	/** Records the optional permissions granted to it (the whole set). */
	async setOptionalGranted(id: string, permissions: readonly string[]): Promise<void> {
		const item = this.stored.get(id);
		if (!item) {
			return;
		}
		const optional = [...new Set(permissions)].slice(0, 64);
		this.stored.set(id, { ...item, optional: optional.length ? optional : undefined });
		await this.save();
	}

	/** Whether `url` is a page of an installed, enabled extension. */
	isExtensionPage(url: string): boolean {
		try {
			const parsed = new URL(url);
			return parsed.protocol === 'chrome-extension:' && this.stored.get(parsed.hostname)?.enabled === true;
		} catch {
			return false;
		}
	}

	async list(): Promise<ExtensionInfo[]> {
		const items = await Promise.all([...this.stored.values()].map((item) => this.info(item)));
		return items.sort((a, b) => a.name.localeCompare(b.name));
	}

	/** Installs, or updates, the extension `input` names (an id or a store page). */
	install(input: string, window?: BrowserWindow): Promise<ExtensionResult> {
		const id = idFromInput(input);
		if (!id) {
			return Promise.resolve({ ok: false, error: 'That is not a Chrome Web Store address or extension id.' });
		}
		return this.exclusive(id, () => this.installNow(id, window));
	}

	async setEnabled(id: string, enabled: boolean): Promise<ExtensionResult> {
		return this.exclusive(id, async () => {
			const item = this.stored.get(id);
			if (!item) {
				return { ok: false, error: 'That extension is not installed.' };
			}
			const next = { ...item, enabled };
			this.stored.set(id, next);
			await this.save();
			if (enabled) {
				await this.load(next);
			} else {
				this.unload(id);
				this.errors.delete(id);
			}
			this.changed();
			return { ok: true, extension: await this.info(next) };
		});
	}

	async remove(id: string, window?: BrowserWindow): Promise<boolean> {
		const item = this.stored.get(id);
		if (!item) {
			return false;
		}
		const info = await this.info(item);
		const response = await confirm(window, { message: `Remove “${info.name}”?`, detail: 'Its settings and the data it kept are removed too.', buttons: ['Remove', 'Cancel'] });
		if (response !== 0) {
			return false;
		}
		const result = await this.exclusive(id, async () => {
			this.unload(id);
			this.stored.delete(id);
			this.errors.delete(id);
			await this.save();
			await rm(join(this.root, id), { recursive: true, force: true });
			// The data it kept: its storage and its service worker, nothing of other origins.
			await this.session().clearStorageData({ origin: `chrome-extension://${id}` }).catch(() => {});
			return { ok: true, extension: info } satisfies ExtensionResult;
		});
		this.changed();
		return result.ok;
	}

	/** Looks for a newer version of each installed extension; answers the names updated. */
	async checkUpdates(asked = false): Promise<{ updated: string[]; errors: string[] }> {
		const updated: string[] = [];
		const errors: string[] = [];
		for (const item of [...this.stored.values()]) {
			const result = await this.exclusive(item.id, () => this.update(item.id, asked));
			if (result.ok && result.updated) {
				updated.push(`${result.extension.name} ${result.extension.version}`);
			} else if (!result.ok) {
				errors.push(result.error);
			}
		}
		if (updated.length) {
			this.changed();
		}
		return { updated, errors };
	}

	private exclusive(id: string, run: () => Promise<ExtensionResult>): Promise<ExtensionResult> {
		const previous = this.busy.get(id) ?? Promise.resolve(undefined as unknown as ExtensionResult);
		const next = previous.catch(() => undefined).then(run).catch((error: unknown) => ({ ok: false, error: message(error) }) satisfies ExtensionResult);
		this.busy.set(id, next);
		void next.finally(() => {
			if (this.busy.get(id) === next) {
				this.busy.delete(id);
			}
		});
		return next;
	}

	private async installNow(id: string, window?: BrowserWindow): Promise<ExtensionResult> {
		const current = this.stored.get(id);
		const answer = await this.ask(id, '0.0.0.0');
		if (answer.kind === 'unknown') {
			return { ok: false, error: 'The Chrome Web Store has no extension with that id.' };
		}
		if (answer.kind !== 'update') {
			return { ok: false, error: `The Chrome Web Store did not offer the extension (${answer.kind === 'error' ? answer.status : 'no version'}).` };
		}
		if (current && compareVersions(answer.version, current.version) <= 0 && existsSync(this.folder(id, current.version))) {
			return { ok: true, extension: await this.info(current) };
		}
		const unpacked = await this.fetchAndUnpack(id, answer);
		const manifest = parseManifest(await readFile(join(unpacked, 'manifest.json'), 'utf8'));
		const name = this.nameOf(unpacked, manifest);
		if (current && !(await this.consentToMore(id, name, manifest, answer.version, window))) {
			await rm(unpacked, { recursive: true, force: true });
			return { ok: false, error: 'Cancelled.', cancelled: true };
		}
		if (!current) {
			const access = describeAccess(summarize(manifest));
			const response = await confirm(window, {
				message: `Add “${name}” to HoverDeck?`,
				detail: `${access.length ? `It can:\n• ${access.join('\n• ')}\n\n` : ''}Some Chrome features an extension may rely on are not available in HoverDeck yet; such an extension can work only in part.`,
				buttons: ['Add Extension', 'Cancel'],
			});
			if (response !== 0) {
				await rm(unpacked, { recursive: true, force: true });
				return { ok: false, error: 'Cancelled.', cancelled: true };
			}
		}
		const result = await this.commit(id, answer.version, unpacked, current);
		this.changed();
		return result;
	}

	private async update(id: string, asked: boolean): Promise<ExtensionResult> {
		const item = this.stored.get(id);
		if (!item) {
			return { ok: false, error: 'That extension is not installed.' };
		}
		const answer = await this.ask(id, item.version);
		if (answer.kind !== 'update' || compareVersions(answer.version, item.version) <= 0) {
			return answer.kind === 'error' ? { ok: false, error: `${id}: ${answer.status}` } : { ok: true, extension: await this.info(item) };
		}
		// Declined once in this run: the automatic check does not ask again for that version.
		if (!asked && this.declined.get(id) === answer.version) {
			return { ok: true, extension: await this.info(item) };
		}
		const unpacked = await this.fetchAndUnpack(id, answer);
		try {
			const manifest = parseManifest(await readFile(join(unpacked, 'manifest.json'), 'utf8'));
			if (!(await this.consentToMore(id, this.nameOf(unpacked, manifest), manifest, answer.version, undefined))) {
				await rm(unpacked, { recursive: true, force: true });
				return { ok: true, extension: await this.info(item) };
			}
		} catch (error) {
			await rm(unpacked, { recursive: true, force: true });
			throw error;
		}
		return this.commit(id, answer.version, unpacked, item);
	}

	/**
	 * An update that may do more than the installed version (new permissions, new sites) waits
	 * for the user, as Chrome holds such an update back: the consent given at install covered
	 * what was listed then. Answers whether to go on.
	 */
	private async consentToMore(id: string, name: string, manifest: Record<string, unknown>, version: string, window: BrowserWindow | undefined): Promise<boolean> {
		const added = accessAdded(summarize(this.manifestOf(id) ?? {}), summarize(manifest));
		if (!added) {
			return true;
		}
		const lines = describeAccess(added);
		const response = await confirm(window, {
			message: `“${name}” ${version} asks to do more`,
			detail: `The update can also:\n• ${(lines.length ? lines : [...added.permissions, ...added.hosts]).join('\n• ')}\n\nUntil you allow it, the installed version stays.`,
			buttons: ['Update', 'Not Now'],
		});
		if (response !== 0) {
			this.declined.set(id, version);
			return false;
		}
		this.declined.delete(id);
		return true;
	}

	/** Moves an unpacked version into place, records it and loads it. */
	private async commit(id: string, version: string, unpacked: string, previous: Stored | undefined): Promise<ExtensionResult> {
		const target = this.folder(id, version);
		await rm(target, { recursive: true, force: true });
		await rename(unpacked, target);
		// The optional permissions the user granted go on with the new version (`optionalGranted`
		// keeps only those its manifest still offers).
		const item: Stored = { id, version, enabled: previous?.enabled ?? true, installedAt: previous?.installedAt ?? Date.now(), updatedAt: previous ? Date.now() : undefined, optional: previous?.optional };
		this.unload(id);
		this.stored.set(id, item);
		await this.save();
		if (item.enabled) {
			await this.load(item);
		}
		// Old versions go once the new one is in place.
		for (const entry of await readdir(join(this.root, id)).catch(() => [] as string[])) {
			if (entry !== version && !entry.endsWith('.json')) {
				await rm(join(this.root, id, entry), { recursive: true, force: true });
			}
		}
		return { ok: true, extension: await this.info(item), updated: !!previous };
	}

	private async ask(id: string, version: string): Promise<ReturnType<typeof readUpdateAnswer>> {
		const response = await net.fetch(updateCheckUrl(id, version, process.versions.chrome), { signal: AbortSignal.timeout(30_000), credentials: 'omit' });
		if (!response.ok) {
			throw new Error(`The Chrome Web Store answered ${response.status}.`);
		}
		return readUpdateAnswer(await response.text(), id);
	}

	/** Downloads, verifies and unpacks into a temporary folder beside the final one. */
	private async fetchAndUnpack(id: string, answer: { url: string; sha256?: string; version: string }): Promise<string> {
		if (!isStoreDownload(answer.url)) {
			throw new Error('The download address is not the Chrome Web Store’s.');
		}
		const response = await net.fetch(answer.url, { signal: AbortSignal.timeout(120_000), credentials: 'omit' });
		if (!response.ok) {
			throw new Error(`The download failed (${response.status}).`);
		}
		const declared = Number(response.headers.get('content-length'));
		if (declared > maxDownload) {
			throw new Error('The extension is too large.');
		}
		const file = Buffer.from(await response.arrayBuffer());
		if (file.length > maxDownload) {
			throw new Error('The extension is too large.');
		}
		if (answer.sha256 && createHash('sha256').update(file).digest('hex') !== answer.sha256) {
			throw new Error('The downloaded package does not match what the Chrome Web Store announced.');
		}
		const crx = parseCrx(file, id);
		const entries = readZip(crx.zip);
		const temp = join(this.root, id, `.unpack-${randomUUID()}`);
		await mkdir(temp, { recursive: true });
		try {
			let manifestText: string | undefined;
			for (const entry of entries) {
				const path = join(temp, ...entry.name.split('/'));
				if (entry.directory) {
					await mkdir(path, { recursive: true });
					continue;
				}
				await mkdir(dirname(path), { recursive: true });
				const data = entry.data();
				if (entry.name === 'manifest.json') {
					manifestText = data.toString('utf8');
					continue;
				}
				await writeFile(path, data, { flag: 'wx' });
			}
			if (manifestText === undefined) {
				throw new Error('The package has no manifest.json.');
			}
			const manifest = parseManifest(manifestText);
			if (typeof manifest.version !== 'string' || compareVersions(manifest.version, answer.version) !== 0) {
				throw new Error('The package is not the version the Chrome Web Store announced.');
			}
			await writeFile(join(temp, 'manifest.json'), manifestWithKey(manifestText, crx.publicKey.toString('base64')), { flag: 'wx' });
			return temp;
		} catch (error) {
			await rm(temp, { recursive: true, force: true });
			throw error;
		}
	}

	private async load(item: Stored): Promise<void> {
		const path = this.folder(item.id, item.version);
		try {
			const loaded = await this.session().extensions.loadExtension(path);
			if (loaded.id !== item.id) {
				// The key did not take: an extension under another id would read another's storage.
				this.session().extensions.removeExtension(loaded.id);
				throw new Error(`It loaded as ${loaded.id}.`);
			}
			this.errors.delete(item.id);
		} catch (error) {
			this.errors.set(item.id, message(error));
		}
	}

	private unload(id: string): void {
		if (this.session().extensions.getExtension(id)) {
			this.session().extensions.removeExtension(id);
		}
	}

	private nameOf(folder: string, manifest: Record<string, unknown>): string {
		return localizedName(manifest, (locale) => {
			if (!/^[A-Za-z]{2,3}(?:_[A-Za-z0-9]{2,8})?$/.test(locale)) {
				return undefined;
			}
			try {
				return readFileSync(join(folder, '_locales', locale, 'messages.json'), 'utf8');
			} catch {
				return undefined;
			}
		}, app.getPreferredSystemLanguages());
	}

	private async info(item: Stored): Promise<ExtensionInfo> {
		const folder = this.folder(item.id, item.version);
		let manifest: Record<string, unknown> = {};
		try {
			manifest = parseManifest(await readFile(join(folder, 'manifest.json'), 'utf8'));
		} catch {
			this.errors.set(item.id, this.errors.get(item.id) ?? 'Its files are missing or damaged. Install it again.');
		}
		const summary = summarize(manifest);
		const loaded = !!this.session().extensions.getExtension(item.id);
		const base = `chrome-extension://${item.id}/`;
		return {
			id: item.id,
			name: this.nameOf(folder, manifest),
			version: item.version,
			description: summary.description,
			enabled: item.enabled,
			loaded,
			popup: summary.popup ? base + summary.popup : undefined,
			options: summary.options ? base + summary.options : undefined,
			access: describeAccess(summary),
			unavailable: (this.unknown.get(item.id) ?? []).filter((p) => !providedApis.has(p)),
			error: item.enabled ? this.errors.get(item.id) : undefined,
		};
	}

	private save(): Promise<void> {
		const data: StoreFile = { version: 1, extensions: [...this.stored.values()] };
		const run = async (): Promise<void> => {
			await mkdir(this.root, { recursive: true });
			const temp = `${this.file}.${randomUUID()}.tmp`;
			await writeFile(temp, `${JSON.stringify(data, null, '\t')}\n`);
			await rename(temp, this.file);
		};
		this.writing = this.writing.then(run, run);
		return this.writing;
	}

	private changed(): void {
		void this.list().then((list) => {
			for (const listener of this.listeners) {
				listener(list);
			}
		});
	}
}

/**
 * A native question; the last button cancels and is the default. A check answers it instead
 * (`globalThis.__hoverdeckAnswers`, as `Workspace.ask`): a native dialog cannot be pressed
 * over CDP.
 */
export async function confirm(window: BrowserWindow | undefined, options: { message: string; detail: string; buttons: string[] }): Promise<number> {
	const cancelId = options.buttons.length - 1;
	const seam = globalThis as { __hoverdeckAnswers?: number[]; __hoverdeckAsked?: unknown[] };
	if (Array.isArray(seam.__hoverdeckAnswers)) {
		(seam.__hoverdeckAsked ??= []).push(options);
		return seam.__hoverdeckAnswers.shift() ?? cancelId;
	}
	const box = { type: 'question' as const, ...options, defaultId: cancelId, cancelId, noLink: true };
	const { response } = window && !window.isDestroyed() ? await dialog.showMessageBox(window, box) : await dialog.showMessageBox(box);
	return response;
}

function message(error: unknown): string {
	if (error instanceof CrxError || error instanceof ZipError) {
		return `The package was refused: ${error.message}`;
	}
	if (error instanceof Error) {
		return error.name === 'TimeoutError' ? 'The Chrome Web Store did not answer in time.' : error.message;
	}
	return String(error);
}

let store: ExtensionStore | undefined;

/** The application's one store; `undefined` until `startExtensions` ran. */
export function extensionStore(): ExtensionStore | undefined {
	return store;
}

/**
 * Makes the store; `start()` loads what is installed and is the caller's to run once the
 * extensions' preload is registered (extensionApi.ts), or the workers that start with them
 * would run without it.
 */
export function createExtensions(session: () => Session): ExtensionStore {
	store = new ExtensionStore(join(app.getPath('userData'), 'extensions'), session);
	if (process.env['HOVERDECK_CHECK'] === '1') {
		(globalThis as { __hoverdeckExtensions?: unknown }).__hoverdeckExtensions = store;
	}
	return store;
}

/** The renderer's half: every call from an application window only. */
export function registerExtensionsIpc(extensions: ExtensionStore, allowed: (event: IpcMainInvokeEvent) => boolean, windows: () => WebContents[]): void {
	const refuse = (): Promise<never> => Promise.reject(new Error('Not allowed.'));
	const owner = (event: IpcMainInvokeEvent): BrowserWindow | undefined => BrowserWindow.fromWebContents(event.sender) ?? undefined;
	ipcMain.handle(Channel.ExtensionsList, (event) => (allowed(event) ? extensions.list() : refuse()));
	ipcMain.handle(Channel.ExtensionsInstall, (event, input: unknown) => {
		if (!allowed(event)) return refuse();
		return typeof input === 'string' && input.length <= 2048 ? extensions.install(input, owner(event)) : Promise.resolve({ ok: false, error: 'Not an extension.' });
	});
	ipcMain.handle(Channel.ExtensionsEnable, (event, id: unknown, enabled: unknown) => {
		if (!allowed(event)) return refuse();
		return isExtensionId(id) && typeof enabled === 'boolean' ? extensions.setEnabled(id, enabled) : Promise.resolve({ ok: false, error: 'Not an extension.' });
	});
	ipcMain.handle(Channel.ExtensionsRemove, (event, id: unknown) => {
		if (!allowed(event)) return refuse();
		return isExtensionId(id) ? extensions.remove(id, owner(event)) : Promise.resolve(false);
	});
	ipcMain.handle(Channel.ExtensionsUpdate, (event) => (allowed(event) ? extensions.checkUpdates(true) : refuse()));
	extensions.onChanged((list) => {
		for (const contents of windows()) {
			if (!contents.isDestroyed()) {
				contents.send(Channel.ExtensionsChanged, list);
			}
		}
	});
}
