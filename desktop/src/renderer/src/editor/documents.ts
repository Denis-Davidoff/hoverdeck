// The files open in editors: one Monaco model per file, shared by every editor and diff that
// shows it, kept while any of them holds it. A document knows what was last read from or
// written to disk (its `mtime`), so it can tell its own save from another program's write.
import type * as Monaco from 'monaco-editor';
import type { DocumentText, Encoding } from '../../../shared/api';
import { ensureGrammar, languageFor, loadMonaco, type MonacoApi } from './monaco';
import { notify } from '../toasts';

export type DiskState = 'same' | 'changed' | 'deleted';

export class Doc {
	refs = 0;
	/** The alternative version id when the model matched the disk. */
	private savedVersion: number;
	saving = false;
	disk: DiskState = 'same';
	private readonly listeners = new Set<() => void>();
	private wasDirty = false;

	constructor(
		readonly path: string,
		readonly model: Monaco.editor.ITextModel,
		public encoding: Encoding,
		public mtime: number | undefined,
		public guessed: boolean,
		public lossy: boolean,
	) {
		this.savedVersion = model.getAlternativeVersionId();
		model.onDidChangeContent(() => this.changed());
	}

	get name(): string {
		return this.path.slice(this.path.lastIndexOf('/') + 1);
	}

	get dirty(): boolean {
		return !this.model.isDisposed() && this.model.getAlternativeVersionId() !== this.savedVersion;
	}

	markSaved(version?: number): void {
		if (this.model.isDisposed()) {
			return;
		}
		this.savedVersion = version ?? this.model.getAlternativeVersionId();
		this.changed();
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	changed(): void {
		const dirty = this.dirty;
		if (dirty !== this.wasDirty) {
			this.wasDirty = dirty;
			reportDirty();
		}
		for (const listener of [...this.listeners]) {
			listener();
		}
	}
}

/** Past this many bytes a file opens as plain text. */
export const largeFile = 5 * 1024 * 1024;

/**
 * The documents of each open project, by its folder (`''`: no folder). Every project keeps its
 * workbench while another is in front, so two of them can hold a `README.md` at once; paths are
 * relative to their own folder and only the project in front reads or writes through main.
 */
const scopes = new Map<string, Map<string, Doc>>();
let scope = '';
let docs = new Map<string, Doc>();
scopes.set(scope, docs);
/** The map a document lives in, for letting it go from a project that is not in front. */
const homes = new WeakMap<Doc, Map<string, Doc>>();
/** The folder a document's path is relative to (`''`: the one in front at the time, no folder). */
const folders = new WeakMap<Doc, string>();
/** Its folder for main, as `DocumentsApi` takes it: none when it is the one in front. */
function rootOf(doc: Doc): string | undefined {
	const folder = folders.get(doc) ?? '';
	return folder && folder !== scope ? folder : undefined;
}
const opening = new Map<string, Promise<Doc | { error: string; binary?: boolean; tooLarge?: boolean }>>();

/** Another project in front: its documents are the ones read, saved and checked against disk. */
export function setDocumentScope(folder: string | undefined): void {
	const key = folder ?? '';
	if (key === scope) {
		return;
	}
	scope = key;
	docs = scopes.get(key) ?? new Map();
	scopes.set(key, docs);
	// Its folder was not watched while it was behind: whatever changed meanwhile, now.
	for (const doc of docs.values()) {
		void checkDisk(doc);
	}
}

/** A project closed: its documents went with its tabs. */
export function dropDocumentScope(folder: string | undefined): void {
	const key = folder ?? '';
	if (key !== scope) {
		scopes.delete(key);
	}
}
let lastDirty = -1;

/** What the user asked to do with a document that changed on disk while it was open. */
let compareHandler: ((doc: Doc) => void) | undefined;
export function setCompareHandler(handler: (doc: Doc) => void): void {
	compareHandler = handler;
}

function reportDirty(): void {
	const count = [...scopes.values()].reduce((n, map) => n + [...map.values()].filter((d) => d.dirty).length, 0);
	if (count !== lastDirty) {
		lastDirty = count;
		window.hoverdeck.workspace.setDirty(count);
	}
}

/** Every open project's documents with unsaved changes: Save All and quitting see them all. */
export function dirtyDocs(): Doc[] {
	return [...scopes.values()].flatMap((map) => [...map.values()].filter((d) => d.dirty));
}

/** One project's documents with unsaved changes: closing it settles these. */
export function dirtyDocsOf(folder: string | undefined): Doc[] {
	return [...(scopes.get(folder ?? '')?.values() ?? [])].filter((d) => d.dirty);
}

export function findDoc(path: string): Doc | undefined {
	return docs.get(path);
}

/** The model's address: the project in its authority, so two projects' same path are two models. */
function uriOf(monaco: MonacoApi, path: string, folder: string): Monaco.Uri {
	return monaco.Uri.from({ scheme: 'hoverdeck', authority: folder ? projectAuthority(folder) : '', path: `/${path}` });
}

function projectAuthority(folder: string): string {
	let hash = 0;
	for (let i = 0; i < folder.length; i++) {
		hash = (Math.imul(hash, 31) + folder.charCodeAt(i)) | 0;
	}
	return `p${(hash >>> 0).toString(36)}`;
}

/** Opens (or takes another hold on) the document for `path`; `release` lets it go. */
export async function openDoc(path: string): Promise<Doc | { error: string; binary?: boolean; tooLarge?: boolean }> {
	const existing = docs.get(path);
	if (existing) {
		existing.refs++;
		return existing;
	}
	const into = docs;
	const folder = scope;
	const openingKey = `${folder}\u0000${path}`;
	let promise = opening.get(openingKey);
	if (!promise) {
		promise = (async () => {
			const [monaco, read] = await Promise.all([loadMonaco(), window.hoverdeck.documents.read(path)]);
			if ('error' in read) {
				return { error: read.error, binary: read.binary, tooLarge: read.tooLarge };
			}
			// A large file is plain text: tokenizing megabytes in the renderer would hold it up,
			// and Monaco turns its own heavier features off past 20 MB besides.
			const language = read.size > largeFile ? 'plaintext' : languageFor(monaco, path);
			// The grammar before the model, so the first paint is already in its colours.
			await ensureGrammar(language);
			const uri = uriOf(monaco, path, folder);
			const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel(read.text, language, uri);
			const doc = new Doc(path, model, read.encoding, read.mtime, !!read.guessed, !!read.lossy);
			into.set(path, doc);
			homes.set(doc, into);
			folders.set(doc, folder);
			return doc;
		})().finally(() => opening.delete(openingKey));
		opening.set(openingKey, promise);
	}
	const result = await promise;
	if (result instanceof Doc) {
		result.refs++;
	}
	return result;
}

export function releaseDoc(doc: Doc): void {
	if (--doc.refs > 0) {
		return;
	}
	(homes.get(doc) ?? docs).delete(doc.path);
	doc.model.dispose();
	reportDirty();
}

/** Replaces the model's text as one edit, so it can be undone, and marks it as on disk. */
function replaceFromDisk(doc: Doc, read: DocumentText): void {
	const model = doc.model;
	if (model.getValue() !== read.text) {
		model.pushEditOperations([], [{ range: model.getFullModelRange(), text: read.text }], () => null);
		model.pushStackElement();
	}
	doc.encoding = read.encoding;
	doc.guessed = !!read.guessed;
	doc.lossy = !!read.lossy;
	doc.mtime = read.mtime;
	doc.disk = 'same';
	doc.markSaved();
}

/** Reads the file again, in `encoding` when given, over what the editor holds. */
export async function reloadDoc(doc: Doc, encoding?: Encoding): Promise<boolean> {
	const read = await window.hoverdeck.documents.read(doc.path, encoding, rootOf(doc));
	if ('error' in read) {
		notify(`Could not read ${doc.name}`, { level: 'error', detail: read.error });
		return false;
	}
	replaceFromDisk(doc, read);
	return true;
}

export type SaveOutcome = 'saved' | 'cancelled' | 'failed';

/**
 * Writes the document. A file another program changed since it was read is not
 * overwritten without asking: Overwrite, Compare (opens the two side by side), or Cancel.
 */
export async function saveDoc(doc: Doc, options: { force?: boolean; encoding?: Encoding } = {}): Promise<SaveOutcome> {
	if (doc.saving) {
		return 'cancelled';
	}
	const encoding = options.encoding ?? doc.encoding;
	if (doc.lossy && encoding === doc.encoding && !options.force) {
		const answer = await window.hoverdeck.ask({
			message: `${doc.name} has bytes that ${encodingLabel(encoding)} cannot hold.`,
			detail: 'Saving will replace them. Reopen it in another encoding to keep them.',
			buttons: ['Save Anyway', 'Cancel'],
			cancelId: 1,
		});
		if (answer !== 0) {
			return 'cancelled';
		}
	}
	doc.saving = true;
	const version = doc.model.getAlternativeVersionId();
	try {
		const expected = options.force || doc.disk === 'deleted' ? null : (doc.mtime ?? null);
		const result = await window.hoverdeck.documents.write(doc.path, doc.model.getValue(), encoding, expected, rootOf(doc));
		if ('mtime' in result) {
			doc.mtime = result.mtime;
			doc.encoding = encoding;
			doc.lossy = false;
			doc.guessed = false;
			doc.disk = 'same';
			doc.markSaved(version);
			return 'saved';
		}
		if ('conflict' in result) {
			doc.saving = false;
			const answer = await window.hoverdeck.ask({
				message: `${doc.name} has changed on disk since you opened it.`,
				detail: 'Overwrite replaces what is on disk with your version. Compare shows the two side by side.',
				buttons: ['Overwrite', 'Compare', 'Cancel'],
				cancelId: 2,
			});
			if (answer === 0) {
				return saveDoc(doc, { ...options, force: true });
			}
			if (answer === 1) {
				doc.disk = 'changed';
				doc.changed();
				compareHandler?.(doc);
			}
			return 'cancelled';
		}
		notify(`Could not save ${doc.name}`, { level: 'error', detail: result.error });
		return 'failed';
	} finally {
		doc.saving = false;
		doc.changed();
		// A change on disk reported while the save was in flight was looked at before the
		// file was ours; look again now.
		void checkDisk(doc);
	}
}

/** Saves every dirty document; true when none is left dirty. */
export async function saveAll(): Promise<boolean> {
	for (const doc of dirtyDocs()) {
		await saveDoc(doc);
	}
	return dirtyDocs().length === 0;
}

/**
 * Asks whether to save `targets` before they are closed or dropped: Save, Don't Save, Cancel.
 * True when they may go.
 */
export async function settleUnsaved(targets: readonly Doc[], what: string): Promise<boolean> {
	const dirty = targets.filter((d) => d.dirty);
	if (!dirty.length) {
		return true;
	}
	const message = dirty.length === 1
		? `Do you want to save the changes you made to ${dirty[0]!.name}?`
		: `Do you want to save the changes you made to ${dirty.length} files?`;
	const answer = await window.hoverdeck.ask({
		message,
		detail: `Your changes will be lost if you do not save them before ${what}.`,
		buttons: [dirty.length === 1 ? 'Save' : 'Save All', 'Don\'t Save', 'Cancel'],
		cancelId: 2,
	});
	if (answer === 2 || answer < 0) {
		return false;
	}
	if (answer === 0) {
		for (const doc of dirty) {
			if ((await saveDoc(doc)) !== 'saved') {
				return false;
			}
		}
	}
	return true;
}

/** Compares a document with its file; called when its folder changed on disk. */
export async function checkDisk(doc: Doc): Promise<void> {
	if (doc.saving || homes.get(doc)?.get(doc.path) !== doc) {
		return;
	}
	const stat = await window.hoverdeck.documents.stat(doc.path, rootOf(doc));
	if (doc.saving) {
		return;
	}
	if ('missing' in stat) {
		if (doc.disk !== 'deleted') {
			doc.disk = 'deleted';
			doc.changed();
		}
		return;
	}
	if (stat.mtime === doc.mtime) {
		if (doc.disk !== 'same') {
			doc.disk = 'same';
			doc.changed();
		}
		return;
	}
	// Another program wrote it. A clean editor follows the file; one with changes of its own
	// keeps them and says so.
	if (!doc.dirty) {
		await reloadDoc(doc, doc.guessed ? undefined : doc.encoding);
	} else if (doc.disk !== 'changed') {
		doc.disk = 'changed';
		doc.changed();
	}
}

/**
 * A change under a document's folder checks it now and once more a moment later: macOS
 * coalesces quick writes to one file (our save, then another program's) into one event, and
 * a check run on that event can still see the first write. The window coming back to the
 * front checks every document too, as VS Code does, for whatever no event reported.
 */
window.hoverdeck.workspace.onFilesChanged((dirs) => {
	const touched = [...docs.values()].filter((doc) => dirs.includes(doc.path.includes('/') ? doc.path.slice(0, doc.path.lastIndexOf('/')) : ''));
	for (const doc of touched) {
		void checkDisk(doc);
	}
	if (touched.length) {
		setTimeout(() => touched.forEach((doc) => void checkDisk(doc)), 600);
	}
});
window.addEventListener('focus', () => {
	for (const doc of docs.values()) {
		void checkDisk(doc);
	}
});

export const encodingLabels: Record<Encoding, string> = {
	utf8: 'UTF-8',
	utf8bom: 'UTF-8 with BOM',
	utf16le: 'UTF-16 LE',
	utf16be: 'UTF-16 BE',
	windows1252: 'Western (Windows 1252)',
	iso88591: 'Western (ISO 8859-1)',
	windows1251: 'Cyrillic (Windows 1251)',
	koi8r: 'Cyrillic (KOI8-R)',
	shiftjis: 'Japanese (Shift JIS)',
	gbk: 'Simplified Chinese (GBK)',
	big5: 'Traditional Chinese (Big5)',
	euckr: 'Korean (EUC-KR)',
};

export function encodingLabel(encoding: Encoding): string {
	return encodingLabels[encoding];
}
