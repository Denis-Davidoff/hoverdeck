// The part of the `vscode` API the HoverDeck chat uses, for the chat running in main. The
// build aliases the module name `vscode` to this file (electron.vite.config.ts), so the
// extension's own modules (`../src/chat/chatView.ts` and what it imports) are bundled into
// main unchanged. Every member is what the chat needs and no more; a member that is missing
// reads `undefined` and fails where it is used, which is how the next one is found.
//
// What the desktop application does for a call (open a file, a browser tab, a question) is
// the `ShimHost`, set once by `chat/host.ts` before the chat module runs.
import { app, clipboard, dialog, nativeTheme, shell, BrowserWindow } from 'electron';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { copyFile, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';
import { URI, Utils } from 'vscode-uri';
import type { ChatAnswer, ChatEditorSelection, ChatQuestion, ChatQuestionItem } from '../../shared/api';

// ------------------------------------------------------------------ the desktop behind it

export interface ShimHost {
	/** The window's open folder, if any. */
	folder(): string | undefined;
	/** The application window the chat lives in. */
	window(): BrowserWindow | undefined;
	/** A notification; resolves to the item chosen, if the host can offer any. */
	notify(level: 'info' | 'warning' | 'error', message: string, items: readonly string[]): Promise<string | undefined>;
	/** A line that goes by on its own. */
	status(text: string): void;
	/**
	 * A browser tab of this application, at an address or empty; with `mini`, a link the chat
	 * opens (a click in a reply), in a mini window instead.
	 */
	openBrowser(url?: string, mini?: boolean): void;
	/** A file of the open folder, in an editor tab; `false` if it is not one. */
	openFile(path: string): boolean;
	/** A chat tab of the workbench (`createWebviewPanel`): what the provider holds as its panel. */
	createPanel(title: string): unknown;
	/** A file or folder in the system's file manager. */
	reveal(path: string): void;
	/** Read-only text in a tab; with `before`, the two compared. `name` is a file name to guess the language from. */
	openText(title: string, name: string, text: string, before?: string): void;
	/** A QuickPick or an input box; resolves to the text, the indices chosen, or nothing. */
	ask(question: ChatQuestion): Promise<ChatAnswer>;
	/** A context key the chat set; the window shows the ones it draws (the keep-awake cup). */
	context(key: string, value: unknown): void;
}

let host: ShimHost | undefined;
export function setShimHost(value: ShimHost): void {
	host = value;
	notifyFoldersChanged();
}

/** The host's folder changed (another project in front): `onDidChangeWorkspaceFolders`. */
export function notifyFoldersChanged(): void {
	for (const fire of folderListeners) {
		fire();
	}
}

// ------------------------------------------------------------------ basics

export class Disposable {
	static from(...items: { dispose(): unknown }[]): Disposable {
		return new Disposable(() => {
			for (const item of items) {
				item?.dispose();
			}
		});
	}
	private done = false;
	constructor(private readonly callOnDispose: () => unknown) {}
	dispose(): void {
		if (!this.done) {
			this.done = true;
			this.callOnDispose();
		}
	}
}

export type Event<T> = (listener: (e: T) => unknown, thisArgs?: unknown, disposables?: Disposable[] | { push(d: Disposable): unknown }) => Disposable;

export class EventEmitter<T> {
	private listeners = new Set<(e: T) => unknown>();
	readonly event: Event<T> = (listener, thisArgs, disposables) => {
		const bound = thisArgs ? listener.bind(thisArgs) : listener;
		this.listeners.add(bound);
		const disposable = new Disposable(() => this.listeners.delete(bound));
		disposables?.push(disposable);
		return disposable;
	};
	fire(data: T): void {
		for (const listener of [...this.listeners]) {
			try {
				listener(data);
			} catch (error) {
				console.error(error);
			}
		}
	}
	dispose(): void {
		this.listeners.clear();
	}
}

/** An event that never fires. */
const never: Event<never> = () => new Disposable(() => {});

export interface CancellationToken {
	isCancellationRequested: boolean;
	onCancellationRequested: Event<unknown>;
}

export class CancellationTokenSource {
	private emitter = new EventEmitter<unknown>();
	readonly token: CancellationToken = { isCancellationRequested: false, onCancellationRequested: this.emitter.event };
	cancel(): void {
		if (!this.token.isCancellationRequested) {
			this.token.isCancellationRequested = true;
			this.emitter.fire(undefined);
		}
	}
	dispose(): void {
		this.emitter.dispose();
	}
}

export class CancellationError extends Error {
	constructor() {
		super('Canceled');
		this.name = 'Canceled';
	}
}

export const ConfigurationTarget = { Global: 1, Workspace: 2, WorkspaceFolder: 3 } as const;
export const ColorThemeKind = { Light: 1, Dark: 2, HighContrast: 3, HighContrastLight: 4 } as const;
export const ExtensionKind = { UI: 1, Workspace: 2 } as const;
export const FileType = { Unknown: 0, File: 1, Directory: 2, SymbolicLink: 64 } as const;
export const ProgressLocation = { SourceControl: 1, Window: 10, Notification: 15 } as const;
export const StatusBarAlignment = { Left: 1, Right: 2 } as const;
export const ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2, Three: 3 } as const;
export const UIKind = { Desktop: 1, Web: 2 } as const;
export const TerminalLocation = { Panel: 1, Editor: 2 } as const;
export const QuickPickItemKind = { Separator: -1, Default: 0 } as const;
export const InputBoxValidationSeverity = { Info: 1, Warning: 2, Error: 3 } as const;
export const EndOfLine = { LF: 1, CRLF: 2 } as const;
export const DiagnosticSeverity = { Error: 0, Warning: 1, Information: 2, Hint: 3 } as const;
export const TextEditorRevealType = { Default: 0, InCenter: 1, InCenterIfOutsideViewport: 2, AtTop: 3 } as const;
export const SymbolKind = { File: 0, Module: 1, Namespace: 2, Package: 3, Class: 4, Method: 5, Property: 6, Field: 7, Constructor: 8, Enum: 9, Interface: 10, Function: 11, Variable: 12, Constant: 13, String: 14, Number: 15, Boolean: 16, Array: 17, Object: 18, Key: 19, Null: 20, EnumMember: 21, Struct: 22, Event: 23, Operator: 24, TypeParameter: 25 } as const;

// ------------------------------------------------------------------ Uri

export class Uri extends URI {
	static override file(path: string): Uri {
		return Uri.wrap(URI.file(path));
	}
	static override parse(value: string, strict?: boolean): Uri {
		return Uri.wrap(URI.parse(value, strict));
	}
	static override from(components: { scheme: string; authority?: string; path?: string; query?: string; fragment?: string }): Uri {
		return Uri.wrap(URI.from(components));
	}
	static joinPath(base: URI, ...segments: string[]): Uri {
		return Uri.wrap(Utils.joinPath(base, ...segments));
	}
	override with(change: { scheme?: string; authority?: string | null; path?: string | null; query?: string | null; fragment?: string | null }): Uri {
		return Uri.wrap(super.with(change));
	}
	private static wrap(uri: URI): Uri {
		return uri instanceof Uri ? uri : new Uri(uri.scheme, uri.authority, uri.path, uri.query, uri.fragment);
	}
}

// ------------------------------------------------------------------ editor types

export class Position {
	constructor(readonly line: number, readonly character: number) {}
	isBefore(other: Position): boolean {
		return this.line < other.line || (this.line === other.line && this.character < other.character);
	}
	isEqual(other: Position): boolean {
		return this.line === other.line && this.character === other.character;
	}
	compareTo(other: Position): number {
		return this.isBefore(other) ? -1 : this.isEqual(other) ? 0 : 1;
	}
}
export class Range {
	readonly start: Position;
	readonly end: Position;
	constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
		this.start = typeof a === 'number' ? new Position(a, b as number) : a;
		this.end = typeof a === 'number' ? new Position(c!, d!) : (b as Position);
	}
	get isEmpty(): boolean {
		return this.start.line === this.end.line && this.start.character === this.end.character;
	}
}
export class Selection extends Range {
	constructor(readonly anchor: Position, readonly active: Position) {
		super(anchor.isBefore(active) ? anchor : active, anchor.isBefore(active) ? active : anchor);
	}
	get isReversed(): boolean {
		return this.active.isBefore(this.anchor);
	}
}
export class ThemeColor {
	constructor(readonly id: string) {}
}
export class ThemeIcon {
	static readonly File = new ThemeIcon('file');
	static readonly Folder = new ThemeIcon('folder');
	constructor(readonly id: string, readonly color?: ThemeColor) {}
}
export class MarkdownString {
	isTrusted = false;
	supportThemeIcons = false;
	constructor(public value = '') {}
	appendText(text: string): this {
		this.value += text;
		return this;
	}
	appendMarkdown(text: string): this {
		this.value += text;
		return this;
	}
}
export class WorkspaceEdit {
	readonly edits: unknown[] = [];
	replace(uri: Uri, range: Range, text: string): void {
		this.edits.push({ uri, range, text });
	}
}
// Only `instanceof` is asked of these; no tab of this application is any of them.
export class TabInputText { constructor(readonly uri: Uri) {} }
export class TabInputTextDiff { constructor(readonly original: Uri, readonly modified: Uri) {} }
export class TabInputCustom { constructor(readonly uri: Uri, readonly viewType: string) {} }
export class TabInputWebview { constructor(readonly viewType: string) {} }
export class TabInputNotebook { constructor(readonly uri: Uri, readonly notebookType: string) {} }
export class TabInputNotebookDiff { constructor(readonly original: Uri, readonly modified: Uri, readonly notebookType: string) {} }
export class TabInputTerminal {}

// ------------------------------------------------------------------ state

/** Every memento in use, written at quit. */
const liveMementos = new Set<{ flush(): Promise<void> }>();
/**
 * One memento per file for the life of the process: a chat started over in another folder
 * gets the same global state object back, never a second copy read from a file the first one
 * has not finished writing.
 */
const mementos = new Map<string, FileMemento>();
function mementoAt(file: string): FileMemento {
	let memento = mementos.get(file);
	if (!memento) {
		memento = new FileMemento(file);
		mementos.set(file, memento);
	}
	return memento;
}
app.on('before-quit', () => {
	for (const memento of liveMementos) {
		void memento.flush();
	}
});

/** A memento kept in a JSON file, written a moment after a change and at quit. */
class FileMemento {
	private value: Record<string, unknown> = {};
	private timer: NodeJS.Timeout | undefined;
	private writing = Promise.resolve();
	constructor(private readonly file: string) {
		try {
			const read = JSON.parse(readFileSync(file, 'utf8')) as unknown;
			if (read && typeof read === 'object' && !Array.isArray(read)) {
				this.value = read as Record<string, unknown>;
			}
		} catch {
			// None yet.
		}
		liveMementos.add(this);
	}
	keys(): readonly string[] {
		return Object.keys(this.value);
	}
	get<T>(key: string, fallback?: T): T | undefined {
		return key in this.value ? (structuredClone(this.value[key]) as T) : fallback;
	}
	update(key: string, value: unknown): Promise<void> {
		if (value === undefined) {
			delete this.value[key];
		} else {
			this.value[key] = structuredClone(value);
		}
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.flush(), 200);
		return Promise.resolve();
	}
	setKeysForSync(): void {}
	flush(): Promise<void> {
		clearTimeout(this.timer);
		const text = JSON.stringify(this.value);
		this.writing = this.writing.then(async () => {
			const temporary = `${this.file}.${process.pid}.tmp`;
			await mkdir(dirname(this.file), { recursive: true });
			await writeFile(temporary, text, { mode: 0o600 });
			await rename(temporary, this.file);
		}).catch((error) => console.error('memento', error));
		return this.writing;
	}
}

/** SecretStorage, kept encrypted with the system's keychain (safeStorage). */
class FileSecrets {
	private readonly emitter = new EventEmitter<{ key: string }>();
	readonly onDidChange = this.emitter.event;
	private readonly memento: FileMemento;
	constructor(file: string) {
		this.memento = mementoAt(file);
	}
	private async safe(): Promise<typeof import('electron').safeStorage> {
		return (await import('electron')).safeStorage;
	}
	async get(key: string): Promise<string | undefined> {
		const stored = this.memento.get<string>(key);
		if (stored === undefined) {
			return undefined;
		}
		try {
			return (await this.safe()).decryptString(Buffer.from(stored, 'base64'));
		} catch {
			return undefined;
		}
	}
	async store(key: string, value: string): Promise<void> {
		await this.memento.update(key, (await this.safe()).encryptString(value).toString('base64'));
		this.emitter.fire({ key });
	}
	async delete(key: string): Promise<void> {
		await this.memento.update(key, undefined);
		this.emitter.fire({ key });
	}
	async keys(): Promise<string[]> {
		return [...this.memento.keys()];
	}
	flush(): Promise<void> {
		return this.memento.flush();
	}
}

export interface ExtensionContextLike {
	readonly subscriptions: { dispose(): unknown }[];
	readonly globalState: FileMemento;
	readonly workspaceState: FileMemento;
	readonly secrets: FileSecrets;
	readonly extensionUri: Uri;
	readonly extensionPath: string;
	readonly globalStorageUri: Uri;
	readonly storageUri: Uri | undefined;
	readonly extension: { id: string; extensionKind: number; packageJSON: unknown };
	readonly extensionMode: number;
	readonly logUri: Uri;
}

/** The folder of the extension: its `media/` and `package.json`. */
export function extensionRoot(): string {
	// The real path: the development bundle (scripts/dev-bundle.mjs) reaches this folder through
	// a link at `Contents/Resources/app`, whose parent is not the repository.
	return join(realpathSync(app.getAppPath()), '..');
}

let packageJson: Record<string, any> | undefined;
function manifest(): Record<string, any> {
	packageJson ??= JSON.parse(readFileSync(join(extensionRoot(), 'package.json'), 'utf8'));
	return packageJson!;
}

/** Writes a context's state now, for a restart or a quit. */
export async function flushContext(context: ExtensionContextLike): Promise<void> {
	await Promise.all([context.globalState.flush(), context.workspaceState.flush(), context.secrets.flush()]);
}

export function createContext(): ExtensionContextLike {
	const data = join(app.getPath('userData'), 'chat');
	// One workspace for the whole window, whichever projects are open in it: the chat keeps every
	// project's conversations together and the title bar shows one at a time. A store kept per
	// folder by an earlier build is taken over once, from the folder in front.
	const workspaceId = 'app';
	const shared = join(data, 'workspaces', `${workspaceId}.json`);
	const folder = host?.folder();
	const former = folder ? join(data, 'workspaces', `${Buffer.from(folder).toString('base64url').slice(-80)}.json`) : undefined;
	if (former && !existsSync(shared) && existsSync(former)) {
		try {
			mkdirSync(dirname(shared), { recursive: true });
			copyFileSync(former, shared);
		} catch {
			// A fresh store, then.
		}
	}
	return {
		subscriptions: [],
		globalState: mementoAt(join(data, 'globalState.json')),
		workspaceState: mementoAt(join(data, 'workspaces', `${workspaceId}.json`)),
		secrets: new FileSecrets(join(data, 'secrets.json')),
		extensionUri: Uri.file(extensionRoot()),
		extensionPath: extensionRoot(),
		globalStorageUri: Uri.file(join(data, 'globalStorage')),
		storageUri: Uri.file(join(data, 'workspaceStorage', workspaceId)),
		extension: { id: 'DenysDavydov.hoverdeck', extensionKind: ExtensionKind.UI, packageJSON: manifest() },
		extensionMode: 1,
		logUri: Uri.file(join(data, 'logs')),
	};
}

// ------------------------------------------------------------------ configuration

const settingsFile = (): string => join(app.getPath('userData'), 'settings.json');
let settings: Record<string, unknown> | undefined;
function userSettings(): Record<string, unknown> {
	if (!settings) {
		try {
			settings = JSON.parse(readFileSync(settingsFile(), 'utf8')) as Record<string, unknown>;
		} catch {
			settings = {};
		}
	}
	return settings;
}

/** Defaults the desktop sets for settings the extension's manifest does not declare (`workbench.iconTheme`). */
const standInDefaults = new Map<string, unknown>();
export function setStandInDefault(name: string, value: unknown): void {
	standInDefaults.set(name, value);
}

let defaults: Map<string, unknown> | undefined;
function defaultOf(key: string): unknown {
	if (standInDefaults.has(key)) {
		return standInDefaults.get(key);
	}
	if (!defaults) {
		defaults = new Map();
		const configuration = manifest().contributes?.configuration;
		for (const block of Array.isArray(configuration) ? configuration : [configuration]) {
			for (const [name, schema] of Object.entries((block?.properties ?? {}) as Record<string, { default?: unknown }>)) {
				defaults.set(name, schema.default);
			}
		}
	}
	return defaults.get(key);
}

const configurationEmitter = new EventEmitter<{ affectsConfiguration(section: string): boolean }>();

function configuration(section?: string) {
	const full = (key: string): string => (section ? `${section}.${key}` : key);
	return {
		get<T>(key: string, fallback?: T): T | undefined {
			const name = full(key);
			const user = userSettings();
			if (name in user) {
				return user[name] as T;
			}
			const value = defaultOf(name);
			return (value === undefined ? fallback : value) as T | undefined;
		},
		has(key: string): boolean {
			return full(key) in userSettings() || defaultOf(full(key)) !== undefined;
		},
		inspect<T>(key: string) {
			const name = full(key);
			const user = userSettings();
			return { key: name, defaultValue: defaultOf(name) as T | undefined, globalValue: (name in user ? user[name] : undefined) as T | undefined, workspaceValue: undefined, workspaceFolderValue: undefined };
		},
		async update(key: string, value: unknown): Promise<void> {
			const name = full(key);
			const user = userSettings();
			if (value === undefined) {
				delete user[name];
			} else {
				user[name] = value;
			}
			await mkdir(dirname(settingsFile()), { recursive: true });
			await writeFile(settingsFile(), `${JSON.stringify(user, undefined, '\t')}\n`);
			configurationEmitter.fire({ affectsConfiguration: (asked: string) => name === asked || name.startsWith(`${asked}.`) || asked.startsWith(`${name}.`) });
		},
	};
}

// ------------------------------------------------------------------ file system

function fsError(error: unknown): Error {
	const code = (error as NodeJS.ErrnoException)?.code;
	const named = code === 'ENOENT' ? 'FileNotFound' : code === 'EEXIST' ? 'FileExists' : code === 'ENOTDIR' ? 'FileNotADirectory' : code === 'EISDIR' ? 'FileIsADirectory' : code === 'EACCES' || code === 'EPERM' ? 'NoPermissions' : 'Unknown';
	const wrapped = new Error((error as Error)?.message ?? String(error)) as Error & { code: string };
	wrapped.name = `${named} (FileSystemError)`;
	wrapped.code = named;
	return wrapped;
}

async function guard<T>(run: () => Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		throw fsError(error);
	}
}

const fsApi = {
	stat: (uri: Uri) => guard(async () => {
		const info = await stat(uri.fsPath);
		return { type: info.isDirectory() ? FileType.Directory : info.isFile() ? FileType.File : FileType.Unknown, ctime: info.ctimeMs, mtime: info.mtimeMs, size: info.size };
	}),
	readFile: (uri: Uri) => guard(async () => new Uint8Array(await readFile(uri.fsPath))),
	writeFile: (uri: Uri, content: Uint8Array) => guard(async () => {
		await mkdir(dirname(uri.fsPath), { recursive: true });
		await writeFile(uri.fsPath, content);
	}),
	readDirectory: (uri: Uri) => guard(async () => (await readdir(uri.fsPath, { withFileTypes: true })).map((entry) => [entry.name, entry.isDirectory() ? FileType.Directory : entry.isFile() ? FileType.File : entry.isSymbolicLink() ? FileType.SymbolicLink : FileType.Unknown] as [string, number])),
	createDirectory: (uri: Uri) => guard(async () => void (await mkdir(uri.fsPath, { recursive: true }))),
	delete: (uri: Uri, options?: { recursive?: boolean; useTrash?: boolean }) => guard(async () => {
		if (options?.useTrash) {
			await shell.trashItem(uri.fsPath);
		} else {
			await rm(uri.fsPath, { recursive: !!options?.recursive });
		}
	}),
	rename: (from: Uri, to: Uri, options?: { overwrite?: boolean }) => guard(async () => {
		if (!options?.overwrite && existsSync(to.fsPath)) {
			throw Object.assign(new Error('exists'), { code: 'EEXIST' });
		}
		await rename(from.fsPath, to.fsPath);
	}),
	copy: (from: Uri, to: Uri, options?: { overwrite?: boolean }) => guard(async () => {
		const info = await stat(from.fsPath);
		if (info.isDirectory()) {
			await cp(from.fsPath, to.fsPath, { recursive: true, force: !!options?.overwrite, errorOnExist: !options?.overwrite });
		} else {
			await copyFile(from.fsPath, to.fsPath, options?.overwrite ? 0 : 1);
		}
	}),
	isWritableFileSystem: (scheme: string) => scheme === 'file',
};

// ------------------------------------------------------------------ workspace

const windowWorkspace = Uri.parse('hoverdeck-app:/window.code-workspace');
const folderListeners = new Set<() => void>();
const folderEmitter = new EventEmitter<unknown>();
folderListeners.add(() => folderEmitter.fire({ added: [], removed: [] }));

function folders(): { uri: Uri; name: string; index: number }[] | undefined {
	const folder = host?.folder();
	return folder ? [{ uri: Uri.file(folder), name: folder.split(sep).pop() || folder, index: 0 }] : undefined;
}

export const workspace = {
	get workspaceFolders() {
		return folders();
	},
	// Fixed: the chat's project id (`chatProjectId`) names the window, not the folder in front,
	// so the open tabs come back whichever project was in front at the last quit.
	get workspaceFile(): Uri | undefined {
		return windowWorkspace;
	},
	get name(): string | undefined {
		return folders()?.[0]?.name;
	},
	isTrusted: true,
	fs: fsApi,
	textDocuments: [] as unknown[],
	getConfiguration: (section?: string) => configuration(section),
	onDidChangeConfiguration: configurationEmitter.event,
	onDidChangeWorkspaceFolders: folderEmitter.event,
	onDidGrantWorkspaceTrust: never,
	onDidOpenTextDocument: never,
	onDidCloseTextDocument: never,
	onDidChangeTextDocument: never,
	onDidSaveTextDocument: never,
	getWorkspaceFolder(uri: Uri) {
		const all = folders() ?? [];
		return all.find((folder) => uri.fsPath === folder.uri.fsPath || uri.fsPath.startsWith(folder.uri.fsPath + sep));
	},
	asRelativePath(path: string | Uri): string {
		const absolute = typeof path === 'string' ? path : path.fsPath;
		const folder = host?.folder();
		return folder && absolute.startsWith(folder + sep) ? relative(folder, absolute) : absolute;
	},
	async openTextDocument(arg: Uri | { content?: string; language?: string }) {
		if (arg instanceof URI) {
			return textDocument(Uri.parse(arg.toString()), await textOf(arg));
		}
		return textDocument(Uri.from({ scheme: 'untitled', path: 'Untitled' }), arg?.content ?? '');
	},
	registerTextDocumentContentProvider(scheme: string, provider: ContentProvider): Disposable {
		contentProviders.set(scheme, provider);
		return new Disposable(() => {
			if (contentProviders.get(scheme) === provider) {
				contentProviders.delete(scheme);
			}
		});
	},
	applyEdit: async () => false,
	findFiles: async () => [] as Uri[],
};

interface ContentProvider {
	provideTextDocumentContent(uri: Uri, token: unknown): string | undefined | null | Promise<string | undefined | null>;
}

/** Documents of a scheme the chat makes up (its attachments' texts), by scheme. */
const contentProviders = new Map<string, ContentProvider>();

/** A document's text: a file read from disk, or what its scheme's provider answers. */
async function textOf(uri: URI): Promise<string> {
	if (uri.scheme === 'file') {
		return readFile(uri.fsPath, 'utf8');
	}
	const provider = contentProviders.get(uri.scheme);
	if (!provider) {
		throw new Error(`No document can be opened for the scheme '${uri.scheme}'.`);
	}
	return (await provider.provideTextDocumentContent(uri instanceof Uri ? uri : Uri.parse(uri.toString()), new CancellationTokenSource().token)) ?? '';
}

/** The last segment of a document's path: the tab's title and what its language is guessed from. */
function baseName(uri: URI): string {
	return uri.path.split('/').pop() || uri.path || 'text';
}

function textDocument(uri: Uri, text: string) {
	const lines = text.split(/\r?\n/);
	return {
		uri,
		fileName: uri.fsPath,
		languageId: 'plaintext',
		isUntitled: uri.scheme === 'untitled',
		isDirty: false,
		lineCount: lines.length,
		getText: () => text,
		lineAt: (line: number) => ({ text: lines[line] ?? '' }),
	};
}

// ------------------------------------------------------------------ browser tabs

/** One of the application's browser tabs, as the `browser` proposal shapes it. */
export interface BrowserTabLike {
	readonly url: string;
	readonly title: string;
	readonly icon: unknown;
	startCDPSession(): Promise<unknown>;
	close(): Promise<void>;
}

/** The application's browser tabs (`chat/browserBridge.ts`), set with the shim's host. */
export interface BrowserSource {
	tabs(): readonly BrowserTabLike[];
	active(): BrowserTabLike | undefined;
	open(url: string, options?: { preserveFocus?: boolean; background?: boolean }): Promise<BrowserTabLike>;
}

let browserSource: BrowserSource | undefined;
export const browserEvents = {
	opened: new EventEmitter<BrowserTabLike>(),
	closed: new EventEmitter<BrowserTabLike>(),
	active: new EventEmitter<BrowserTabLike | undefined>(),
	state: new EventEmitter<BrowserTabLike>(),
};
export function setBrowserSource(source: BrowserSource): void {
	browserSource = source;
}

// ------------------------------------------------------------------ window

const visibleEditorsEmitter = new EventEmitter<unknown>();

/** What the application shows in front, as the chat reads `tabGroups.activeTabGroup.activeTab`. */
export type FrontTab =
	/** A file of the open folder, in an editor or a viewer (`custom`: a picture, a PDF, audio…). */
	| { readonly kind: 'file'; readonly path: string; readonly custom: boolean }
	/** A browser tab: like VS Code's browser editor, a tab with no `input`. */
	| { readonly kind: 'browser'; readonly label: string }
	| { readonly kind: 'other'; readonly label: string };

const tabsEmitter = new EventEmitter<{ opened: unknown[]; closed: unknown[]; changed: unknown[] }>();
const tabGroupsEmitter = new EventEmitter<unknown>();
let frontTab: unknown;

const activeTabGroup = {
	get tabs(): unknown[] {
		return frontTab ? [frontTab] : [];
	},
	get activeTab(): unknown {
		return frontTab;
	},
	isActive: true,
	viewColumn: 1,
};

// ------------------------------------------------------------------ the editor in front

/** Each open file's cursors, as its editor reported them (`ChatApi.selection`), by absolute path. */
const editorStates = new Map<string, readonly ChatEditorSelection[]>();
let frontFile: string | undefined;
/** The `activeTextEditor`, one object per report: the chat compares editors by identity. */
let editorObject: { readonly path: string; readonly editor: unknown } | undefined;
const activeEditorEmitter = new EventEmitter<unknown>();
const selectionEmitter = new EventEmitter<{ textEditor: unknown; selections: unknown[] }>();

const languageIds: Record<string, string> = {
	ts: 'typescript', tsx: 'typescriptreact', mts: 'typescript', cts: 'typescript', js: 'javascript', jsx: 'javascriptreact',
	mjs: 'javascript', cjs: 'javascript', json: 'json', md: 'markdown', py: 'python', rs: 'rust', go: 'go', java: 'java',
	css: 'css', scss: 'scss', html: 'html', yml: 'yaml', yaml: 'yaml', sh: 'shellscript', swift: 'swift', rb: 'ruby',
	php: 'php', c: 'c', h: 'c', cpp: 'cpp', cs: 'csharp', kt: 'kotlin', sql: 'sql', toml: 'toml', xml: 'xml', vue: 'vue',
};

/** A text document over a file of the folder: its text read from disk, a selection's text as the editor sent it. */
function editorDocument(path: string, selections: readonly ChatEditorSelection[]) {
	let text: string | undefined;
	const disk = (): string => {
		if (text === undefined) {
			try {
				text = statSync(path).size <= 5_000_000 ? readFileSync(path, 'utf8') : '';
			} catch {
				text = '';
			}
		}
		return text;
	};
	const lines = (): string[] => disk().split(/\r?\n/);
	const uri = Uri.file(path);
	const extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
	return {
		uri,
		fileName: path,
		languageId: languageIds[extension] ?? 'plaintext',
		isUntitled: false,
		isClosed: false,
		isDirty: false,
		get lineCount(): number {
			return lines().length;
		},
		lineAt: (line: number | Position) => {
			const at = typeof line === 'number' ? line : line.line;
			return { lineNumber: at, text: lines()[at] ?? '' };
		},
		getText(range?: Range): string {
			if (!range) {
				return disk();
			}
			// A selection's own text, which counts edits not yet saved.
			const sent = selections.find((s) => {
				const r = new Selection(new Position(s.anchorLine, s.anchorColumn), new Position(s.activeLine, s.activeColumn));
				return r.start.isEqual(range.start) && r.end.isEqual(range.end);
			});
			if (sent) {
				return sent.text;
			}
			const all = lines();
			if (range.start.line === range.end.line) {
				return (all[range.start.line] ?? '').slice(range.start.character, range.end.character);
			}
			return [(all[range.start.line] ?? '').slice(range.start.character), ...all.slice(range.start.line + 1, range.end.line), (all[range.end.line] ?? '').slice(0, range.end.character)].join('\n');
		},
	};
}

function buildEditor(path: string): void {
	const reported = editorStates.get(path);
	if (!reported) {
		editorObject = undefined;
		return;
	}
	const selections = (reported.length ? reported : [{ anchorLine: 0, anchorColumn: 0, activeLine: 0, activeColumn: 0, text: '' }])
		.map((s) => new Selection(new Position(s.anchorLine, s.anchorColumn), new Position(s.activeLine, s.activeColumn)));
	editorObject = {
		path,
		editor: { document: editorDocument(path, reported), selection: selections[0], selections, visibleRanges: [], viewColumn: 1, options: {} },
	};
}

function activeEditor(): unknown {
	return frontFile && editorObject?.path === frontFile ? editorObject.editor : undefined;
}

/** An editor's cursors changed (`chat/host.ts`, from the renderer); `[]` when its editor closed. */
export function setEditorSelections(path: string, selections: readonly ChatEditorSelection[]): void {
	if (selections.length) {
		editorStates.set(path, selections);
	} else {
		editorStates.delete(path);
	}
	if (path !== frontFile) {
		return;
	}
	const before = activeEditor();
	buildEditor(path);
	const after = activeEditor();
	if (!before !== !after) {
		activeEditorEmitter.fire(after);
	}
	if (after) {
		selectionEmitter.fire({ textEditor: after, selections: (after as { selections: unknown[] }).selections });
	}
}

/** Told by `chat/host.ts` whenever the active panel changes; the chat posts its suggestions again. */
export function setFrontTab(front: FrontTab | undefined): void {
	const file = front?.kind === 'file' && !front.custom ? front.path : undefined;
	if (file !== frontFile) {
		frontFile = file;
		if (file) {
			buildEditor(file);
		}
		activeEditorEmitter.fire(activeEditor());
	}
	const previous = frontTab;
	if (!front) {
		frontTab = undefined;
	} else if (front.kind === 'file') {
		const uri = Uri.file(front.path);
		frontTab = { label: Utils.basename(uri), input: front.custom ? new TabInputCustom(uri, 'hoverdeck.viewer') : new TabInputText(uri), isActive: true, isDirty: false, isPinned: false, isPreview: false, group: activeTabGroup };
	} else {
		frontTab = { label: front.label, input: front.kind === 'browser' ? undefined : new TabInputTerminal(), isActive: true, isDirty: false, isPinned: false, isPreview: false, group: activeTabGroup };
	}
	tabsEmitter.fire({ opened: frontTab ? [frontTab] : [], closed: previous ? [previous] : [], changed: [] });
}

/** A status bar item: there is no status bar; its text goes by as a status line when shown. */
function statusBarItem() {
	return {
		text: '', tooltip: undefined as unknown, command: undefined as unknown, backgroundColor: undefined as unknown, name: undefined as unknown, color: undefined as unknown,
		show(): void {},
		hide(): void {},
		dispose(): void {},
	};
}

async function message(level: 'info' | 'warning' | 'error', text: string, ...rest: unknown[]): Promise<unknown> {
	let options: { modal?: boolean; detail?: string } | undefined;
	if (rest[0] && typeof rest[0] === 'object' && !('title' in (rest[0] as object))) {
		options = rest.shift() as typeof options;
	}
	const items = rest.filter((item) => item !== undefined) as (string | { title: string; isCloseAffordance?: boolean })[];
	const titles = items.map((item) => (typeof item === 'string' ? item : item.title));
	if (options?.modal) {
		const window = host?.window();
		const cancel = items.findIndex((item) => typeof item !== 'string' && item.isCloseAffordance);
		const buttons = cancel >= 0 ? titles : [...titles, 'Cancel'];
		const box = { type: level === 'error' ? 'error' : level === 'warning' ? 'warning' : 'info', message: text, detail: options.detail, buttons, cancelId: cancel >= 0 ? cancel : buttons.length - 1, defaultId: 0, noLink: true } as const;
		const answer = window ? await dialog.showMessageBox(window, box) : await dialog.showMessageBox(box);
		return answer.response < items.length ? items[answer.response] : undefined;
	}
	const chosen = await (host?.notify(level, options?.detail ? `${text}\n${options.detail}` : text, titles) ?? Promise.resolve(undefined));
	return items[titles.indexOf(chosen ?? '\u0000')];
}

function pathOf(target: unknown): string | undefined {
	if (target instanceof URI) {
		return target.scheme === 'file' ? target.fsPath : undefined;
	}
	return typeof target === 'string' ? target : undefined;
}

interface PickItem {
	readonly label: string;
	readonly description?: string;
	readonly detail?: string;
	readonly picked?: boolean;
	readonly kind?: number;
}

/** `window.showQuickPick`, drawn by the window where its palette is. */
async function showQuickPick(source: unknown, options?: { title?: string; placeHolder?: string; canPickMany?: boolean }, token?: { isCancellationRequested?: boolean }): Promise<unknown> {
	const given = await source;
	if (!Array.isArray(given) || !host || token?.isCancellationRequested) {
		return undefined;
	}
	const items: ChatQuestionItem[] = given.map((item: string | PickItem) => typeof item === 'string'
		? { label: item }
		: { label: String(item.label ?? ''), description: item.description, detail: item.detail, picked: item.picked, separator: item.kind === QuickPickItemKind.Separator });
	const many = !!options?.canPickMany;
	const answer = await host.ask({ title: options?.title, placeholder: options?.placeHolder, items, many });
	const chosen = (Array.isArray(answer) ? answer : []).filter((index) => index < given.length && !items[index]!.separator).map((index) => given[index]);
	if (many) {
		return Array.isArray(answer) ? chosen : undefined;
	}
	return chosen[0];
}

/** `window.showInputBox`: asked again, with the reason, while `validateInput` refuses. */
async function showInputBox(options?: {
	title?: string;
	prompt?: string;
	placeHolder?: string;
	value?: string;
	password?: boolean;
	validateInput?: (value: string) => unknown;
}, token?: { isCancellationRequested?: boolean }): Promise<string | undefined> {
	let value = options?.value;
	let error: string | undefined;
	for (;;) {
		if (!host || token?.isCancellationRequested) {
			return undefined;
		}
		const answer = await host.ask({ title: options?.title, prompt: options?.prompt, placeholder: options?.placeHolder, value, password: options?.password, error });
		if (typeof answer !== 'string') {
			return undefined;
		}
		const verdict = await options?.validateInput?.(answer);
		const message = typeof verdict === 'string' ? verdict : (verdict as { message?: unknown } | undefined)?.message;
		// An information or a warning does not refuse the value; an error does (VS Code's rule).
		const severity = (verdict as { severity?: unknown } | undefined)?.severity;
		if (typeof message !== 'string' || !message || (typeof severity === 'number' && severity !== 3)) {
			return answer;
		}
		value = answer;
		error = message;
	}
}

const colorThemeEmitter = new EventEmitter<{ kind: number }>();
/** Tells the chat the system's appearance changed (`fileIconTheme.ts` listens to `nativeTheme`). */
export function colorThemeChanged(): void {
	colorThemeEmitter.fire(window.activeColorTheme);
}

export const window = {
	get state() {
		return { focused: !!host?.window()?.isFocused(), active: !!host?.window()?.isFocused() };
	},
	/** The system's appearance, which the chat's page follows (`prefers-color-scheme`). */
	get activeColorTheme() {
		return { kind: nativeTheme.shouldUseDarkColors ? ColorThemeKind.Dark : ColorThemeKind.Light };
	},
	get activeTextEditor(): unknown {
		return activeEditor();
	},
	visibleTextEditors: [] as unknown[],
	activeTerminal: undefined as unknown,
	terminals: [] as unknown[],
	tabGroups: {
		all: [activeTabGroup] as unknown[],
		activeTabGroup,
		onDidChangeTabs: tabsEmitter.event,
		onDidChangeTabGroups: tabGroupsEmitter.event,
		close: async () => true,
	},
	onDidChangeWindowState: never,
	onDidChangeActiveColorTheme: colorThemeEmitter.event,
	onDidChangeActiveTextEditor: activeEditorEmitter.event,
	onDidChangeVisibleTextEditors: visibleEditorsEmitter.event,
	onDidChangeTextEditorSelection: selectionEmitter.event,
	onDidOpenTerminal: never,
	onDidCloseTerminal: never,
	onDidChangeActiveTerminal: never,
	// VS Code's built-in browser is the application's own tabs here (`chat/browserBridge.ts`).
	get browserTabs(): readonly BrowserTabLike[] {
		return browserSource?.tabs() ?? [];
	},
	get activeBrowserTab(): BrowserTabLike | undefined {
		return browserSource?.active();
	},
	onDidOpenBrowserTab: browserEvents.opened.event,
	onDidCloseBrowserTab: browserEvents.closed.event,
	onDidChangeActiveBrowserTab: browserEvents.active.event,
	onDidChangeBrowserTabState: browserEvents.state.event,
	openBrowserTab: async (url: string, options?: { preserveFocus?: boolean; background?: boolean }) => {
		if (!browserSource) {
			throw new Error('Browser tabs are not available.');
		}
		return browserSource.open(url, options);
	},
	showInformationMessage: (text: string, ...rest: unknown[]) => message('info', text, ...rest),
	showWarningMessage: (text: string, ...rest: unknown[]) => message('warning', text, ...rest),
	showErrorMessage: (text: string, ...rest: unknown[]) => message('error', text, ...rest),
	setStatusBarMessage(text: string): Disposable {
		host?.status(text.replace(/\$\([\w-]+(~[\w-]+)?\)\s*/g, ''));
		return new Disposable(() => {});
	},
	createStatusBarItem: () => statusBarItem(),
	async withProgress<T>(_options: unknown, task: (progress: { report(value: unknown): void }, token: CancellationToken) => Promise<T>): Promise<T> {
		return task({ report() {} }, new CancellationTokenSource().token);
	},
	async showOpenDialog(options?: { canSelectFiles?: boolean; canSelectFolders?: boolean; canSelectMany?: boolean; defaultUri?: Uri; openLabel?: string; title?: string }) {
		const properties: ('openFile' | 'openDirectory' | 'multiSelections')[] = [];
		if (options?.canSelectFiles !== false) properties.push('openFile');
		if (options?.canSelectFolders) properties.push('openDirectory');
		if (options?.canSelectMany) properties.push('multiSelections');
		const window = host?.window();
		const box = { properties, defaultPath: options?.defaultUri?.fsPath, buttonLabel: options?.openLabel, title: options?.title };
		const answer = window ? await dialog.showOpenDialog(window, box) : await dialog.showOpenDialog(box);
		return answer.canceled ? undefined : answer.filePaths.map((path) => Uri.file(path));
	},
	async showSaveDialog(options?: { defaultUri?: Uri; saveLabel?: string; title?: string }) {
		const window = host?.window();
		const box = { defaultPath: options?.defaultUri?.fsPath, buttonLabel: options?.saveLabel, title: options?.title };
		const answer = window ? await dialog.showSaveDialog(window, box) : await dialog.showSaveDialog(box);
		return answer.canceled || !answer.filePath ? undefined : Uri.file(answer.filePath);
	},
	// Questions the chat asks outside its own view: not offered here yet.
	showQuickPick,
	showInputBox,
	createQuickPick() {
		const hide = new EventEmitter<void>();
		return {
			items: [] as unknown[], selectedItems: [] as unknown[], activeItems: [] as unknown[], buttons: [] as unknown[], title: '', placeholder: '', value: '', busy: false, matchOnDescription: false, ignoreFocusOut: false,
			onDidAccept: never, onDidChangeValue: never, onDidChangeSelection: never, onDidTriggerButton: never, onDidTriggerItemButton: never,
			onDidHide: hide.event,
			show(): void {
				setTimeout(() => hide.fire(), 0);
			},
			hide: () => hide.fire(),
			dispose(): void {},
		};
	},
	async showTextDocument(target: unknown) {
		const uri = (target as { uri?: unknown })?.uri ?? target;
		const path = pathOf(uri);
		if (path) {
			host?.openFile(path);
		} else if (uri instanceof URI) {
			// A document the chat made up (an attachment's text, a tool's output): its text
			// is in the document already, or its provider answers it again.
			const text = typeof (target as { getText?: unknown }).getText === 'function' ? (target as { getText(): string }).getText() : await textOf(uri);
			host?.openText(baseName(uri), baseName(uri), text);
		}
		return undefined;
	},
	createTerminal: () => {
		throw new Error('VS Code terminals are not available in HoverDeck desktop; use the chat\'s own terminal tabs.');
	},
	// The chat's own panels only ("Move to a new tab"): a tab of the workbench with its page.
	createWebviewPanel: (_viewType: string, title: string) => {
		const panel = host?.createPanel(title);
		if (!panel) {
			throw new Error('A chat tab cannot be opened: no window.');
		}
		return panel;
	},
	registerWebviewViewProvider: () => new Disposable(() => {}),
	registerWebviewPanelSerializer: () => new Disposable(() => {}),
	registerUriHandler: () => new Disposable(() => {}),
	registerExternalUriOpener: () => new Disposable(() => {}),
};

// ------------------------------------------------------------------ commands

const commandTable = new Map<string, (...args: unknown[]) => unknown>();

export const commands = {
	registerCommand(id: string, run: (...args: unknown[]) => unknown): Disposable {
		commandTable.set(id, run);
		return new Disposable(() => commandTable.delete(id));
	},
	async getCommands(): Promise<string[]> {
		return [...commandTable.keys(), ...builtIn.keys()];
	},
	async executeCommand<T>(id: string, ...args: unknown[]): Promise<T | undefined> {
		const run = commandTable.get(id) ?? builtIn.get(id);
		return run ? ((await run(...args)) as T) : undefined;
	},
};

/** The editor commands the chat runs, done the desktop's way. */
const builtIn = new Map<string, (...args: unknown[]) => unknown>([
	['setContext', (key, value) => {
		if (typeof key === 'string') {
			host?.context(key, value);
		}
	}],
	['vscode.open', (target) => {
		const uri = target instanceof URI ? target : undefined;
		if (uri && (uri.scheme === 'http' || uri.scheme === 'https')) {
			host?.openBrowser(uri.toString(true), true);
		} else {
			const path = pathOf(target);
			if (path && !host?.openFile(path)) {
				void shell.openPath(path);
			}
		}
	}],
	['revealFileInOS', (target) => {
		const path = pathOf(target);
		if (path) {
			host?.reveal(path);
		}
	}],
	['revealInExplorer', (target) => {
		const path = pathOf(target);
		if (path) {
			host?.reveal(path);
		}
	}],
	['vscode.diff', async (left, right, title) => {
		if (!(left instanceof URI) || !(right instanceof URI)) {
			return;
		}
		// Both sides read now: the comparison shows what they held when it was asked for.
		const [before, after] = await Promise.all([textOf(left), textOf(right)]);
		host?.openText(typeof title === 'string' && title ? title : baseName(right), baseName(right), after, before);
	}],
	// A link clicked in the chat comes here: with an address it is a mini window.
	['hoverdeck.show', (url) => {
		const address = typeof url === 'string' ? url : url instanceof URI ? url.toString(true) : undefined;
		host?.openBrowser(address, !!address);
	}],
	['hoverdeck.newTab', () => host?.openBrowser()],
	['workbench.action.browser.open', (url) => host?.openBrowser(typeof url === 'string' ? url : undefined)],
]);

// ------------------------------------------------------------------ environment

export const env = {
	appName: 'HoverDeck',
	get appRoot(): string {
		return app.getAppPath();
	},
	language: 'en',
	machineId: 'hoverdeck-desktop',
	remoteName: undefined as string | undefined,
	uiKind: UIKind.Desktop,
	uriScheme: 'hoverdeck',
	clipboard: {
		readText: async () => clipboard.readText(),
		writeText: async (text: string) => clipboard.writeText(text),
	},
	async openExternal(uri: Uri): Promise<boolean> {
		const text = uri.toString(true);
		if (!/^(https?|mailto):/i.test(text)) {
			return false;
		}
		await shell.openExternal(text);
		return true;
	},
	asExternalUri: async (uri: Uri) => uri,
};

export const version = '1.140.0';

/** Extensions other modules of the desktop stand in for (`gitShim.ts` for `vscode.git`), by id. */
const standIns = new Map<string, unknown>();

export function setStandInExtension(id: string, extension: unknown): void {
	standIns.set(id.toLowerCase(), extension);
}

/** HoverDeck itself, as `getExtension(<its id>)` answers in VS Code: its manifest and folder. */
function ownExtension(): unknown {
	const packageJSON = manifest();
	return { id: `${packageJSON.publisher}.${packageJSON.name}`, isActive: true, packageJSON, extensionPath: extensionRoot(), extensionUri: Uri.file(extensionRoot()), exports: undefined, activate: async () => undefined };
}

export const extensions = {
	get all(): unknown[] {
		return [ownExtension(), ...standIns.values()];
	},
	getExtension(id: string): unknown {
		const packageJSON = manifest();
		if (id.toLowerCase() === `${packageJSON.publisher}.${packageJSON.name}`.toLowerCase()) {
			return ownExtension();
		}
		return standIns.get(id.toLowerCase());
	},
	onDidChange: never,
};

export const authentication = {
	getSession: async () => undefined,
	onDidChangeSessions: never,
};

export const languages = {
	match: () => 0,
	getDiagnostics: () => [] as unknown[],
	setTextDocumentLanguage: async (document: unknown) => document,
	getLanguages: async () => [] as string[],
};

export const lm = {};

export const l10n = {
	t(message: string | { message: string; args?: unknown[] | Record<string, unknown> }, ...rest: unknown[]): string {
		const text = typeof message === 'string' ? message : message.message;
		const args = typeof message === 'string' ? (rest.length === 1 && rest[0] && typeof rest[0] === 'object' ? rest[0] : rest) : message.args ?? [];
		return text.replace(/\{([^}]+)\}/g, (whole, name: string) => {
			const value = (args as Record<string, unknown>)[name];
			return value === undefined ? whole : String(value);
		});
	},
	bundle: undefined,
	uri: undefined,
};
