// The sidebar's spaces, kept for the user in `userData/spaces.json`: they are the user's own
// data (bookmarks, folders, the tabs of today), so main keeps them, not the renderer's
// localStorage. The renderer changes them with the operations in `shared/spaces.ts` and sends
// the whole state back; main reads it again with the same `readSpaces` before writing, so
// nothing malformed reaches the file, and answers what it kept.
//
// Writes go to a temporary file renamed over the old one, one at a time: a crash halfway
// leaves the last whole file, never half of one.
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { Channel } from '../shared/api';
import { readSpaces, type SpacesState } from '../shared/spaces';

/** A state larger than this is refused: no real sidebar comes near it. */
const sizeLimit = 8 * 1024 * 1024;

const file = (): string => join(app.getPath('userData'), 'spaces.json');
const mintId = (): string => `s-${randomUUID()}`;

let cached: SpacesState | undefined;
let loading: Promise<SpacesState> | undefined;
let writing: Promise<void> = Promise.resolve();

export function loadSpaces(): Promise<SpacesState> {
	if (cached) {
		return Promise.resolve(cached);
	}
	loading ??= (async () => {
		let raw: unknown;
		let text: string | undefined;
		try {
			text = await readFile(file(), 'utf8');
		} catch {
			// None yet: one empty space.
		}
		if (text !== undefined) {
			try {
				raw = JSON.parse(text);
			} catch {
				raw = undefined;
			}
			// A file that does not parse, or one a newer build wrote, is set aside rather than
			// written over at the first change: nothing is lost to a downgrade or a bug.
			if ((raw as { version?: unknown } | undefined)?.version !== 1) {
				await rename(file(), `${file()}.unreadable-${Date.now()}`).catch(() => {});
			}
		}
		cached = readSpaces(raw, mintId);
		return cached;
	})();
	return loading;
}

function persist(state: SpacesState): Promise<void> {
	writing = writing.then(async () => {
		const target = file();
		const temporary = `${target}.${process.pid}.tmp`;
		try {
			await mkdir(dirname(target), { recursive: true });
			await writeFile(temporary, JSON.stringify(state), { mode: 0o600 });
			await rename(temporary, target);
		} catch {
			// The sidebar goes on with what it has; the next change tries again.
		}
	});
	return writing;
}

/** Waits for the last write, for the quit. */
export function flushSpaces(): Promise<void> {
	return writing;
}

/**
 * `owns` checks the sender is an application window's own frame; `others` lists every other
 * application renderer, which hears what changed.
 */
export function registerSpacesIpc(owns: (event: IpcMainEvent | IpcMainInvokeEvent) => boolean, renderers: () => readonly WebContents[]): void {
	ipcMain.handle(Channel.SpacesGet, async (event) => (owns(event) ? loadSpaces() : undefined));
	ipcMain.handle(Channel.SpacesSave, async (event, raw: unknown) => {
		if (!owns(event)) {
			return undefined;
		}
		await loadSpaces();
		let size = 0;
		try {
			size = JSON.stringify(raw)?.length ?? 0;
		} catch {
			return cached;
		}
		if (size > sizeLimit) {
			return cached;
		}
		const state = readSpaces(raw, mintId);
		cached = state;
		void persist(state);
		for (const contents of renderers()) {
			if (contents !== event.sender && !contents.isDestroyed()) {
				contents.send(Channel.SpacesChanged, state);
			}
		}
		return state;
	});
}
