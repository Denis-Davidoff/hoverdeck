// The folder a window works in: chosen with Open Folder, remembered with the recent ones,
// reopened at the next start. Everything the renderer reads from disk goes through here, and
// only from inside that folder: a path is resolved and its real path checked against the
// folder's own, so neither `..` nor a symbolic link leads out.
import { watch, type FSWatcher } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat, writeFile, mkdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { app, dialog, ipcMain, shell, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { tabProject } from '../../../src/chat/chatProject';
import { projectColors } from '../../../preview-src/tabProjects';
import { Channel, type AskOptions, type DirEntry, type DocumentRead, type DocumentSaved, type Encoding, type FileText, type ProjectHandover, type WorkspaceState } from '../shared/api';
import { listWorkdir } from '../../../src/chat/workdir';
import { decode, editLimit, encode, isEncoding } from './documents';
import { fileUrl, mintToken, retireToken } from './fileProtocol';

const recentLimit = 10;
/** A file read as text for a view at most; past this it is said to be too large. */
const textLimit = 5 * 1024 * 1024;
/** Never listed: the version control store and the system's own litter. */
const hidden = new Set(['.git', '.DS_Store', 'Thumbs.db']);

/** A window besides the first, and the projects open in it; restored with the application. */
export interface StoredWindow {
	key: string;
	open: string[];
	active?: string;
	bounds?: { x: number; y: number; width: number; height: number };
}

interface Stored {
	recent: string[];
	/** The projects open in the first window, in the order of the title bar, and the one in front. */
	open: string[];
	active?: string;
	/** The other windows, each with its projects (a project is open in one window only). */
	windows?: StoredWindow[];
	/** Each project's colour slot (`projectColors`), kept so a project keeps its colour. */
	colors?: Record<string, number>;
}

/** The chat's palette of folder colours: twelve slots (`.pc-0` … `.pc-11` in media/chat.css). */
const projectHues = 12;

/** How many projects may be open at once: each keeps its layout, its watch, its chats. */
const openLimit = 20;

let stored: Stored | undefined;
const storeFile = (): string => join(app.getPath('userData'), 'workspaces.json');

async function readStore(): Promise<Stored> {
	if (stored) {
		return stored;
	}
	try {
		const value = JSON.parse(await readFile(storeFile(), 'utf8')) as { recent?: unknown; open?: unknown; active?: unknown };
		const paths = (list: unknown, limit: number): string[] => Array.isArray(list) ? [...new Set(list.filter((p): p is string => typeof p === 'string' && isAbsolute(p)))].slice(0, limit) : [];
		const recent = paths(value.recent, recentLimit);
		// A store from before several projects: the last folder is the one project open.
		const open = value.open === undefined ? recent.slice(0, 1) : paths(value.open, openLimit);
		const active = typeof value.active === 'string' && open.includes(value.active) ? value.active : open[0];
		const colors = value && typeof (value as { colors?: unknown }).colors === 'object' && !Array.isArray((value as { colors?: unknown }).colors) ? (value as { colors: Record<string, number> }).colors : {};
		const windows = readWindows((value as { windows?: unknown }).windows, paths, new Set(open));
		stored = { recent, open, active, colors, windows };
	} catch {
		stored = { recent: [], open: [] };
	}
	return stored;
}

/** The other windows as stored: well-formed entries only, each folder in one window at most. */
function readWindows(value: unknown, paths: (list: unknown, limit: number) => string[], taken: Set<string>): StoredWindow[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const windows: StoredWindow[] = [];
	const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) < 100_000;
	for (const entry of value.slice(0, 20)) {
		const e = entry as Partial<StoredWindow> | null;
		if (!e || typeof e.key !== 'string' || !/^[\w-]{1,64}$/.test(e.key) || e.key === mainWindowKey || windows.some((w) => w.key === e.key)) {
			continue;
		}
		const open = paths(e.open, openLimit).filter((folder) => !taken.has(folder));
		open.forEach((folder) => taken.add(folder));
		const b = e.bounds;
		const bounds = b && finite(b.x) && finite(b.y) && finite(b.width) && finite(b.height) && b.width >= 200 && b.height >= 150 ? { x: b.x, y: b.y, width: b.width, height: b.height } : undefined;
		windows.push({ key: e.key, open, active: typeof e.active === 'string' && open.includes(e.active) ? e.active : open[0], ...(bounds ? { bounds } : {}) });
	}
	return windows;
}

/** The first window's key; the others are random. */
export const mainWindowKey = 'main';

/** The windows besides the first that were open at the last quit, with folders that still exist. */
export async function storedWindows(): Promise<StoredWindow[]> {
	const store = await readStore();
	const windows: StoredWindow[] = [];
	for (const w of store.windows ?? []) {
		const open: string[] = [];
		for (const folder of w.open) {
			if (await isDirectory(folder)) {
				open.push(folder);
			}
		}
		windows.push({ ...w, open, active: w.active && open.includes(w.active) ? w.active : open[0] });
	}
	return windows;
}

/** A window besides the first was closed (not quit): it is not restored. */
export async function forgetWindow(key: string): Promise<void> {
	const store = await readStore();
	store.windows = (store.windows ?? []).filter((w) => w.key !== key);
	await writeStore();
}

/** Where a window besides the first stood, for the next start. */
export async function rememberBounds(key: string, bounds: StoredWindow['bounds']): Promise<void> {
	const store = await readStore();
	const entry = store.windows?.find((w) => w.key === key);
	if (entry && bounds) {
		entry.bounds = bounds;
		await writeStore();
	}
}

async function writeStore(): Promise<void> {
	if (!stored) {
		return;
	}
	try {
		await mkdir(dirname(storeFile()), { recursive: true });
		await writeFile(storeFile(), JSON.stringify(stored, null, '\t'));
	} catch {
		// Not remembering the recent folders is no reason to fail opening one.
	}
}

async function isDirectory(path: string): Promise<boolean> {
	try {
		return (await stat(path)).isDirectory();
	} catch {
		return false;
	}
}

/** The projects open at the last quit that still exist, and the one in front. */
export async function openProjects(): Promise<{ open: string[]; active?: string }> {
	const store = await readStore();
	const open: string[] = [];
	for (const folder of store.open) {
		if (await isDirectory(folder)) {
			open.push(folder);
		}
	}
	return { open, active: store.active && open.includes(store.active) ? store.active : open[0] };
}

/** Recent folders that still exist, newest first. */
/** The id the chat gives a project folder (`tabProject`), so the title bar and the chat agree. */
function chatProjectIdOf(folder: string): string {
	return tabProject(folder, undefined, false).id;
}

export async function recentFolders(): Promise<string[]> {
	const { recent } = await readStore();
	const present: string[] = [];
	for (const folder of recent) {
		if (await isDirectory(folder)) {
			present.push(folder);
		}
	}
	return present;
}

export class Workspace {
	private folder: string | undefined;
	/** The folder's real path, what every resolved path must stay inside. */
	private real: string | undefined;
	private watcher: FSWatcher | undefined;
	private changed = new Set<string>();
	private changeTimer: ReturnType<typeof setTimeout> | undefined;
	private files: { at: number; promise: Promise<{ entries: readonly string[]; truncated: boolean }> } | undefined;
	/** The folder's `hoverdeck-file:` token; a new folder gets a new one. */
	private token: string | undefined;
	/**
	 * Each open project's token, kept while it is open: a picture or a PDF in a project behind the
	 * one in front still loads from its own folder. Retired when the project closes.
	 */
	private readonly tokens = new Map<string, string>();
	/** Editors with unsaved changes, as the renderer last said: closing the window asks. */
	dirty = 0;

	/**
	 * The window that already has `folder` open, if another: a project is open in one window only,
	 * and opening it elsewhere brings that window forward instead (set by index.ts).
	 */
	static holder: ((folder: string, asking: Workspace) => Workspace | undefined) | undefined;

	constructor(
		private readonly window: BrowserWindow,
		private readonly isAppFrame: (url: string) => boolean,
		private readonly onRecentChange: () => void,
		/** `main` for the first window; the others are restored by it (`StoredWindow`). */
		readonly key: string = mainWindowKey,
	) {}

	get browserWindow(): BrowserWindow {
		return this.window;
	}

	owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
		const frame = event.senderFrame;
		return !this.window.isDestroyed() && event.sender === this.window.webContents && !!frame && frame.parent === null && this.isAppFrame(frame.url);
	}

	get path(): string | undefined {
		return this.folder;
	}

	private readonly folderListeners = new Set<(folder: string | undefined) => void>();

	/** Another folder opened in this window, or it was closed (the chat starts over in it). */
	onFolderChange(listener: (folder: string | undefined) => void): () => void {
		this.folderListeners.add(listener);
		return () => this.folderListeners.delete(listener);
	}

	/** The projects open in this window, in their order; the one in front is `folder`. */
	private projects: string[] = [];

	async state(): Promise<WorkspaceState> {
		const ids = this.projects.map(chatProjectIdOf);
		const store = await readStore();
		const colors = projectColors(ids, store.colors ?? {}, projectHues);
		if (JSON.stringify(colors) !== JSON.stringify(store.colors ?? {})) {
			store.colors = colors;
			await writeStore();
		}
		return {
			folder: this.folder,
			name: this.folder ? basename(this.folder) : undefined,
			main: this.key === mainWindowKey,
			key: this.key,
			handover: !!this.folder && this.handovers.has(this.folder),
			recent: await recentFolders(),
			projects: this.projects.map((path, i) => ({ path, name: basename(path), id: ids[i], color: colors[ids[i]] ?? 0 })),
		};
	}

	/** At start: the projects of the last session, the one in front opened. */
	async restoreProjects(): Promise<void> {
		const { open, active } = this.key === mainWindowKey
			? await openProjects()
			: (await storedWindows()).find((w) => w.key === this.key) ?? { open: [], active: undefined };
		this.projects = open.filter((folder) => !Workspace.holder?.(folder, this));
		await this.open(active && this.projects.includes(active) ? active : this.projects[0]);
	}

	/** The title bar's chips dragged into another order: the same projects, nothing else. */
	async reorder(paths: readonly string[]): Promise<void> {
		if (paths.length !== this.projects.length || new Set(paths).size !== paths.length || !paths.every((p) => this.projects.includes(p))) {
			return;
		}
		this.projects = [...paths];
		await this.remember();
		await this.publish();
	}

	/** Takes a project out of the window; the one in front closed, its neighbour comes forward. */
	async closeProject(folder: string): Promise<void> {
		const at = this.projects.indexOf(folder);
		if (at < 0) {
			return;
		}
		this.projects.splice(at, 1);
		retireToken(this.tokens.get(folder));
		this.tokens.delete(folder);
		if (folder === this.folder) {
			await this.open(this.projects[Math.min(at, this.projects.length - 1)]);
		} else {
			await this.remember();
			await this.publish();
		}
	}

	/** The open projects and the one in front, for the next start. */
	private async remember(): Promise<void> {
		const store = await readStore();
		if (this.key === mainWindowKey) {
			store.open = [...this.projects];
			store.active = this.folder;
		} else {
			const windows = store.windows ?? (store.windows = []);
			const entry = windows.find((w) => w.key === this.key);
			if (entry) {
				entry.open = [...this.projects];
				entry.active = this.folder;
			} else {
				windows.push({ key: this.key, open: [...this.projects], active: this.folder });
			}
		}
		await writeStore();
	}

	/** A project the window may open (the chat brought one of its conversations forward). */
	addProject(folder: string): void {
		if (Workspace.holder?.(folder, this)) {
			return;
		}
		if (isAbsolute(folder) && !this.projects.includes(folder) && this.projects.length < openLimit) {
			this.projects = [...this.projects, folder];
			void this.publish();
		}
	}

	/**
	 * A project arriving from another window, put at `at` among the chips before it is opened
	 * (`open` keeps a project already listed where it is). Only an index inside the list counts.
	 */
	insertProject(folder: string, at: number): void {
		if (!isAbsolute(folder) || this.projects.includes(folder) || this.projects.length >= openLimit || Workspace.holder?.(folder, this)) {
			return;
		}
		const index = Math.max(0, Math.min(Math.trunc(at), this.projects.length));
		this.projects = [...this.projects.slice(0, index), folder, ...this.projects.slice(index)];
	}

	/** What the window a project came from handed over (`moveProject` in index.ts), until taken. */
	private readonly handovers = new Map<string, ProjectHandover>();

	handOver(folder: string, handover: ProjectHandover): void {
		this.handovers.set(folder, handover);
	}

	takeHandover(folder: string): ProjectHandover | undefined {
		const handover = this.handovers.get(folder);
		this.handovers.delete(folder);
		return handover;
	}

	/** This window to the front with `folder` in front of it. */
	async bringForward(folder: string): Promise<void> {
		if (!this.window.isDestroyed()) {
			if (this.window.isMinimized()) {
				this.window.restore();
			}
			this.window.show();
			this.window.focus();
		}
		if (folder !== this.folder) {
			await this.open(folder);
		}
	}

	/** The title the window list gives this window: its project in front, or none. */
	get title(): string {
		return this.folder ? basename(this.folder) : 'No folder';
	}

	get projectPaths(): readonly string[] {
		return this.projects;
	}

	private async publish(): Promise<void> {
		if (!this.window.isDestroyed()) {
			this.window.webContents.send(Channel.WorkspaceChanged, await this.state());
		}
	}

	/** Opens `folder` in this window, or closes the one open when `undefined`. */
	async open(folder: string | undefined): Promise<string | undefined> {
		if (folder !== undefined && !(isAbsolute(folder) && (await isDirectory(folder)))) {
			return 'That folder does not exist any more.';
		}
		// Open in another window: that window comes forward with it, this one stays as it is.
		const holder = folder !== undefined ? Workspace.holder?.(folder, this) : undefined;
		if (holder && folder !== undefined) {
			await holder.bringForward(folder);
			return undefined;
		}
		this.unwatch();
		this.files = undefined;
		this.folder = folder;
		this.real = folder ? await realpath(folder) : undefined;
		if (folder && !this.tokens.has(folder)) {
			this.tokens.set(folder, mintToken((rel) => this.inside(rel, folder)));
		}
		this.token = folder ? this.tokens.get(folder) : undefined;
		if (folder) {
			if (!this.projects.includes(folder)) {
				this.projects = [...this.projects, folder].slice(-openLimit);
			}
			const store = await readStore();
			store.recent = [folder, ...store.recent.filter((f) => f !== folder)].slice(0, recentLimit);
			await writeStore();
			this.onRecentChange();
			this.watchFolder();
		}
		await this.remember();
		await this.publish();
		for (const listener of [...this.folderListeners]) {
			listener(folder);
		}
		return undefined;
	}

	/**
	 * A native question, a sheet on macOS: drawn above every page, so no page has to be swapped
	 * for a picture. A check can answer it instead (`globalThis.__hoverdeckAnswers`, an array
	 * of button indexes, set through the main process's inspector) and read what was asked
	 * (`__hoverdeckAsked`): a native dialog cannot be pressed over CDP.
	 */
	async ask(options: AskOptions): Promise<number> {
		const seam = globalThis as { __hoverdeckAnswers?: number[]; __hoverdeckAsked?: AskOptions[] };
		if (Array.isArray(seam.__hoverdeckAnswers)) {
			(seam.__hoverdeckAsked ??= []).push(options);
			return seam.__hoverdeckAnswers.shift() ?? options.cancelId;
		}
		if (this.window.isDestroyed()) {
			return options.cancelId;
		}
		const { response } = await dialog.showMessageBox(this.window, {
			type: 'warning',
			message: options.message,
			detail: options.detail,
			buttons: [...options.buttons],
			defaultId: 0,
			cancelId: options.cancelId,
			noLink: true,
		});
		return response;
	}

	async choose(): Promise<void> {
		const picked = await dialog.showOpenDialog(this.window, { title: 'Open Folder', properties: ['openDirectory', 'createDirectory'] });
		if (!picked.canceled && picked.filePaths[0]) {
			await this.open(picked.filePaths[0]);
		}
	}

	/**
	 * A path inside the folder, from one relative to it (`/`-separated, as the renderer
	 * keeps them); `undefined` for anything that leads out, through `..` or a link.
	 */
	private async inside(rel: string, root?: string): Promise<string | undefined> {
		// Another open project's file: a document of a project behind the one in front saves to
		// its own folder (`documents.ts` keeps one set per project).
		const folder = root !== undefined && root !== this.folder ? (this.projects.includes(root) ? root : undefined) : this.folder;
		const base = folder === this.folder ? this.real : folder ? await realpath(folder).catch(() => undefined) : undefined;
		if (!folder || !base || typeof rel !== 'string' || rel.length > 4096 || rel.includes('\0') || isAbsolute(rel)) {
			return undefined;
		}
		const target = resolve(folder, ...rel.split('/').filter(Boolean));
		if (target !== folder && !target.startsWith(folder + sep)) {
			return undefined;
		}
		let real: string;
		try {
			real = await realpath(target);
		} catch {
			return undefined;
		}
		return real === base || real.startsWith(base + sep) ? target : undefined;
	}

	/**
	 * Where a save of `rel` writes: the path itself when it exists (checked like a read, so a
	 * link that leads out is refused), else a new file whose folder is inside.
	 */
	private async writable(rel: string, root?: string): Promise<string | undefined> {
		const existing = await this.inside(rel, root);
		if (existing) {
			return existing;
		}
		const parts = typeof rel === 'string' ? rel.split('/').filter(Boolean) : [];
		const name = parts.pop();
		if (!name || name === '..' || name === '.') {
			return undefined;
		}
		const parent = await this.inside(parts.join('/'), root);
		if (!parent) {
			return undefined;
		}
		// Nothing there at all, not even a link that points nowhere.
		try {
			await lstat(join(parent, name));
			return undefined;
		} catch {
			return join(parent, name);
		}
	}

	/**
	 * A new, empty file of the project in front (Go to File's "New File"), answered by its
	 * relative path; a name that already exists is answered as it is, to be opened. An empty name
	 * is `Untitled`, `Untitled-2`, … in the folder's root, with no extension. Folders on the way are made,
	 * below the deepest one that exists and is inside (a link that leads out is refused there).
	 */
	async createFile(rel: string): Promise<{ path: string } | { error: string }> {
		if (!this.folder) {
			return { error: 'Open a folder first.' };
		}
		let parts = typeof rel === 'string' ? rel.trim().replace(/\\/g, '/').split('/').filter(Boolean) : [];
		if (rel.trim().endsWith('/')) {
			return { error: 'Give the file a name after the last "/".' };
		}
		if (parts.some((part) => part === '.' || part === '..' || part.length > 255 || /[\u0000-\u001f:*?"<>|]/.test(part))) {
			return { error: 'That name cannot be a file here.' };
		}
		if (parts.length === 0) {
			for (let n = 1; n < 1000; n++) {
				const name = n === 1 ? 'Untitled' : `Untitled-${n}`;
				try {
					await lstat(join(this.folder, name));
				} catch {
					parts = [name];
					break;
				}
			}
			if (parts.length === 0) {
				return { error: 'Too many untitled files.' };
			}
		}
		const path = parts.join('/');
		if (await this.inside(path)) {
			return { path };
		}
		// The deepest folder on the way that exists, checked like a read; the rest is made.
		let depth = parts.length - 1;
		let base: string | undefined;
		for (; depth >= 0; depth--) {
			base = await this.inside(parts.slice(0, depth).join('/'));
			if (base) {
				break;
			}
		}
		if (!base) {
			return { error: 'That place is outside the open folder.' };
		}
		try {
			const folder = join(base, ...parts.slice(depth, -1));
			await mkdir(folder, { recursive: true });
			await writeFile(join(folder, parts[parts.length - 1]), '', { flag: 'wx' });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'EEXIST') {
				return { error: `Could not create ${path}: ${code ?? String(error)}` };
			}
		}
		// Checked again where it landed: a folder on the way made into a link meanwhile is refused.
		return (await this.inside(path)) ? { path } : { error: 'That place is outside the open folder.' };
	}

	async readDocument(rel: string, encoding?: Encoding, root?: string): Promise<DocumentRead> {
		const file = await this.inside(rel, root);
		if (!file) {
			return { error: 'This file is outside the open folder, or gone.', missing: true };
		}
		try {
			const info = await stat(file);
			if (!info.isFile()) {
				return { error: 'This is not a file.' };
			}
			if (info.size > editLimit) {
				return { error: `This file is ${(info.size / 1024 / 1024).toFixed(1)} MB, too large to edit.`, tooLarge: true, size: info.size };
			}
			const decoded = decode(await readFile(file), encoding);
			if ('binary' in decoded) {
				return { error: 'This file is not text.', binary: true, size: info.size };
			}
			return { ...decoded, mtime: info.mtimeMs, size: info.size };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	/**
	 * Writes in place, as VS Code does by default: the file keeps its inode, mode, owner and
	 * extended attributes, and a link keeps pointing where it did.
	 */
	async writeDocument(rel: string, text: string, encoding: Encoding, expectedMtime: number | null, root?: string): Promise<DocumentSaved> {
		const file = await this.writable(rel, root);
		if (!file) {
			return { error: 'This file is outside the open folder.' };
		}
		try {
			if (expectedMtime !== null) {
				try {
					if ((await stat(file)).mtimeMs !== expectedMtime) {
						return { conflict: true };
					}
				} catch {
					// Deleted since it was read: saving puts it back.
				}
			}
			await writeFile(file, encode(text, encoding));
			return { mtime: (await stat(file)).mtimeMs };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	async statDocument(rel: string, root?: string): Promise<{ mtime: number } | { missing: true }> {
		const file = await this.inside(rel, root);
		if (!file) {
			return { missing: true };
		}
		try {
			const info = await stat(file);
			return info.isFile() ? { mtime: info.mtimeMs } : { missing: true };
		} catch {
			return { missing: true };
		}
	}

	async list(rel: string): Promise<DirEntry[] | string> {
		const dir = await this.inside(rel);
		if (!dir) {
			return 'This folder is outside the open folder, or gone.';
		}
		try {
			const names = await readdir(dir, { withFileTypes: true });
			const entries: DirEntry[] = [];
			for (const entry of names) {
				if (hidden.has(entry.name)) {
					continue;
				}
				let kind: DirEntry['kind'] = entry.isDirectory() ? 'dir' : 'file';
				let link = false;
				if (entry.isSymbolicLink()) {
					link = true;
					// A link is shown as what it points to; one that points nowhere is a file.
					kind = (await isDirectory(join(dir, entry.name))) ? 'dir' : 'file';
				}
				entries.push({ name: entry.name, kind, ...(link ? { link } : {}) });
			}
			// Folders first, then names as a person sorts them (file2 before file10).
			entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) : a.kind === 'dir' ? -1 : 1));
			return entries;
		} catch (error) {
			return error instanceof Error ? error.message : String(error);
		}
	}

	async readText(rel: string): Promise<FileText> {
		const file = await this.inside(rel);
		if (!file) {
			return { error: 'This file is outside the open folder, or gone.' };
		}
		try {
			const info = await lstat(file);
			if (!info.isFile() && !info.isSymbolicLink()) {
				return { error: 'This is not a file.' };
			}
			const size = (await stat(file)).size;
			if (size > textLimit) {
				return { error: `This file is ${(size / 1024 / 1024).toFixed(1)} MB, too large to show.`, size };
			}
			const bytes = await readFile(file);
			// A NUL in the first 8 KB is the usual test for a binary file.
			if (bytes.subarray(0, 8192).includes(0)) {
				return { error: 'This file is not text.', binary: true, size };
			}
			return { text: bytes.toString('utf8'), size };
		} catch (error) {
			return { error: error instanceof Error ? error.message : String(error) };
		}
	}

	/** Every file of the folder, for Go to File: the extension's walk, `.gitignore` honoured. */
	async allFiles(): Promise<{ entries: readonly string[]; truncated: boolean }> {
		const folder = this.folder;
		if (!folder) {
			return { entries: [], truncated: false };
		}
		if (!this.files || Date.now() - this.files.at > 30_000) {
			this.files = { at: Date.now(), promise: listWorkdir(folder).then((listing) => ({ entries: listing.entries.filter((e) => !e.endsWith('/')), truncated: listing.truncated })) };
		}
		return this.files.promise;
	}

	/** The `hoverdeck-file:` address of a file in the folder, for a viewer. */
	async fileUrl(rel: string): Promise<string | undefined> {
		const target = await this.inside(rel);
		if (!target || !this.token) {
			return undefined;
		}
		try {
			return (await stat(target)).isFile() ? fileUrl(this.token, rel) : undefined;
		} catch {
			return undefined;
		}
	}

	/** Opens a file with the application the system has for it. */
	async openDefault(rel: string): Promise<string | undefined> {
		const target = await this.inside(rel);
		if (!target) {
			return 'This file is outside the open folder, or gone.';
		}
		const error = await shell.openPath(target);
		return error || undefined;
	}

	async reveal(rel: string): Promise<void> {
		const target = await this.inside(rel);
		if (target) {
			shell.showItemInFolder(target);
		}
	}

	/** The absolute path of a relative one, for Copy Path and a terminal's folder. */
	async absolute(rel: string): Promise<string | undefined> {
		return this.inside(rel);
	}

	/** One recursive watcher on the folder; changes are reported per folder, once a burst ends. */
	private watchFolder(): void {
		const folder = this.folder;
		if (!folder) {
			return;
		}
		try {
			this.watcher = watch(folder, { recursive: true }, (_event, name) => {
				if (!name) {
					return;
				}
				const rel = String(name).split(sep).join('/');
				if (rel === '.git' || rel.startsWith('.git/')) {
					return;
				}
				this.files = undefined;
				const parent = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
				this.changed.add(parent);
				clearTimeout(this.changeTimer);
				this.changeTimer = setTimeout(() => {
					const dirs = [...this.changed];
					this.changed.clear();
					if (!this.window.isDestroyed()) {
						this.window.webContents.send(Channel.FilesChanged, dirs);
					}
				}, 150);
			});
			this.watcher.on('error', () => this.unwatch());
		} catch {
			// No watching (a network folder, too many files): the tree refreshes when asked.
		}
	}

	private unwatch(): void {
		this.watcher?.close();
		this.watcher = undefined;
		clearTimeout(this.changeTimer);
		this.changed.clear();
	}

	dispose(): void {
		this.unwatch();
		for (const token of this.tokens.values()) {
			retireToken(token);
		}
		this.tokens.clear();
		this.token = undefined;
	}
}

export function registerWorkspaceIpc(workspaceFor: (sender: WebContents) => Workspace | undefined): void {
	const ws = (event: IpcMainEvent | IpcMainInvokeEvent): Workspace | undefined => {
		const workspace = workspaceFor(event.sender);
		return workspace?.owns(event) ? workspace : undefined;
	};
	const text = (value: unknown): value is string => typeof value === 'string' && value.length <= 4096;
	ipcMain.handle(Channel.WorkspaceGet, async (event) => ws(event)?.state());
	ipcMain.handle(Channel.WorkspaceChoose, async (event) => ws(event)?.choose());
	ipcMain.handle(Channel.WorkspaceOpen, async (event, folder: unknown) => {
		const workspace = ws(event);
		if (!workspace) {
			return 'Not allowed.';
		}
		if (folder === null) {
			// Close Folder: the project in front leaves the window, its neighbour comes forward.
			const current = workspace.path;
			if (current) {
				await workspace.closeProject(current);
				return undefined;
			}
			return workspace.open(undefined);
		}
		// Only a folder the user picked before: the renderer cannot name an arbitrary one.
		if (typeof folder !== 'string' || !((await recentFolders()).includes(folder) || workspace.projectPaths.includes(folder))) {
			return 'That folder is not among the recent ones.';
		}
		return workspace.open(folder);
	});
	ipcMain.handle(Channel.WorkspaceCreateFile, async (event, rel: unknown) => {
		const workspace = ws(event);
		return workspace && typeof rel === 'string' && rel.length <= 4096 ? workspace.createFile(rel) : { error: 'Not allowed.' };
	});
	ipcMain.handle(Channel.WorkspaceTakeHandover, (event, folder: unknown) => (typeof folder === 'string' ? ws(event)?.takeHandover(folder) : undefined));
	ipcMain.handle(Channel.WorkspaceReorder, async (event, paths: unknown) => {
		const workspace = ws(event);
		if (workspace && Array.isArray(paths) && paths.length <= 50 && paths.every(text)) {
			await workspace.reorder(paths);
		}
	});
	ipcMain.handle(Channel.WorkspaceCloseProject, async (event, folder: unknown) => {
		const workspace = ws(event);
		if (workspace && typeof folder === 'string' && workspace.projectPaths.includes(folder)) {
			await workspace.closeProject(folder);
		}
	});
	ipcMain.handle(Channel.FsList, async (event, rel: unknown) => (text(rel) ? (ws(event)?.list(rel) ?? 'Not allowed.') : 'Not allowed.'));
	ipcMain.handle(Channel.FsReadText, async (event, rel: unknown) => (text(rel) ? (ws(event)?.readText(rel) ?? { error: 'Not allowed.' }) : { error: 'Not allowed.' }));
	ipcMain.handle(Channel.FsFiles, async (event) => ws(event)?.allFiles() ?? { entries: [], truncated: false });
	ipcMain.handle(Channel.FsUrl, async (event, rel: unknown) => (text(rel) ? ws(event)?.fileUrl(rel) : undefined));
	ipcMain.handle(Channel.FsOpenDefault, async (event, rel: unknown) => (text(rel) ? (ws(event)?.openDefault(rel) ?? 'Not allowed.') : 'Not allowed.'));
	ipcMain.handle(Channel.FsAbsolute, async (event, rel: unknown) => (text(rel) ? ws(event)?.absolute(rel) : undefined));
	ipcMain.handle(Channel.Ask, async (event, options: unknown) => {
		const workspace = ws(event);
		const o = options as Partial<AskOptions> | null;
		const short = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
		const valid = !!o && short(o.message, 500) && (o.detail === undefined || short(o.detail, 2000))
			&& Array.isArray(o.buttons) && o.buttons.length >= 1 && o.buttons.length <= 4 && o.buttons.every((b) => short(b, 60))
			&& Number.isInteger(o.cancelId) && (o.cancelId as number) >= 0 && (o.cancelId as number) < o.buttons.length;
		if (!workspace || !valid) {
			return -1;
		}
		return workspace.ask({ message: o.message!, detail: o.detail, buttons: o.buttons!, cancelId: o.cancelId! });
	});
	ipcMain.on(Channel.WorkspaceDirty, (event, count: unknown) => {
		const workspace = ws(event);
		if (workspace && Number.isInteger(count) && (count as number) >= 0) {
			workspace.dirty = count as number;
		}
	});
	// `root`: the open project the document belongs to, when it is not the one in front; a folder
	// that is not an open project reads as outside (`inside`).
	const rootOf = (root: unknown): string | undefined | false => (root === undefined || root === null ? undefined : text(root) ? root : false);
	ipcMain.handle(Channel.DocRead, async (event, rel: unknown, encoding: unknown, root: unknown) => {
		const folder = rootOf(root);
		if (!text(rel) || folder === false || (encoding !== undefined && encoding !== null && !isEncoding(encoding))) {
			return { error: 'Not allowed.' };
		}
		return ws(event)?.readDocument(rel, isEncoding(encoding) ? encoding : undefined, folder) ?? { error: 'Not allowed.' };
	});
	ipcMain.handle(Channel.DocWrite, async (event, rel: unknown, content: unknown, encoding: unknown, expected: unknown, root: unknown) => {
		const folder = rootOf(root);
		const valid = text(rel) && folder !== false && typeof content === 'string' && isEncoding(encoding) && (expected === null || (typeof expected === 'number' && Number.isFinite(expected)));
		if (!valid) {
			return { error: 'Not allowed.' };
		}
		return ws(event)?.writeDocument(rel, content, encoding, expected, folder || undefined) ?? { error: 'Not allowed.' };
	});
	ipcMain.handle(Channel.DocStat, async (event, rel: unknown, root: unknown) => {
		const folder = rootOf(root);
		return text(rel) && folder !== false ? (ws(event)?.statDocument(rel, folder) ?? { missing: true }) : { missing: true };
	});
	ipcMain.on(Channel.FsReveal, (event, rel: unknown) => {
		if (text(rel)) {
			void ws(event)?.reveal(rel);
		}
	});
}
