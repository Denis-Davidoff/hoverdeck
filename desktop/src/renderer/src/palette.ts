// The command palette (⇧⌘P) and Go to File (⌘P): one box at the top of the window, as in
// VS Code. A leading ">" asks for commands, anything else for the open folder's files. It is
// an overlay (overlays.ts): a page it covers is shown as a picture while it is open.
import { codicon } from './iconTab';
import { fileIconId } from './fileIcons';
import { suggestIcon } from './suggestIcon';
import { quickPickLabel } from '../../shared/quickPickLabel';

/** A QuickPick label's words, without its `$(icon)`s: what a search matches. */
function labelText(label: string): string {
	return quickPickLabel(label).parts.filter((part): part is string => typeof part === 'string').join('').trim();
}
import { focusField, rememberKeyboard } from './keyboard';
import { trackOverlay } from './overlays';
import type { ChatAnswer, ChatQuestion } from '../../shared/api';

export interface PaletteCommand {
	readonly id: string;
	readonly label: string;
	readonly keys?: string;
	readonly run: () => void;
	/** Hidden when this answers false. */
	readonly when?: () => boolean;
}

export interface PaletteSource {
	commands(): readonly PaletteCommand[];
	files(): Promise<{ entries: readonly string[]; truncated: boolean } | undefined>;
	openFile(path: string): void;
	/**
	 * A new empty file of the folder, then opened: the name typed, or `''` for `Untitled`. Absent,
	 * or `canCreate` false (no folder open), Go to File only finds.
	 */
	createFile?(path: string): void;
	canCreate?(): boolean;
}

const limit = 200;
let source: PaletteSource | undefined;
let open: { close: (restore: boolean) => void; input: HTMLInputElement } | undefined;
/** Commands run lately, newest first, shown first without a query. */
const recentKey = 'hoverdeck.palette.recent';

export function setPaletteSource(value: PaletteSource): void {
	source = value;
}

export function isPaletteOpen(): boolean {
	return !!open;
}

/** Opens the box with `prefix` typed (">" for commands); again with the same mode closes it. */
export function showPalette(prefix: '' | '>'): void {
	if (open) {
		const commands = open.input.value.startsWith('>');
		if (commands === (prefix === '>')) {
			open.close(true);
			return;
		}
		open.input.value = prefix;
		open.input.dispatchEvent(new Event('input'));
		return;
	}
	if (!source) {
		return;
	}
	const src = source;
	const restore = rememberKeyboard();
	const box = document.createElement('div');
	box.className = 'palette';
	box.setAttribute('role', 'dialog');
	box.setAttribute('aria-label', 'Command palette');
	const input = document.createElement('input');
	input.className = 'palette-input';
	input.spellcheck = false;
	input.setAttribute('role', 'combobox');
	input.setAttribute('aria-expanded', 'true');
	input.setAttribute('aria-controls', 'palette-list');
	input.setAttribute('aria-autocomplete', 'list');
	const list = document.createElement('div');
	list.className = 'palette-list';
	list.id = 'palette-list';
	list.setAttribute('role', 'listbox');
	const note = document.createElement('div');
	note.className = 'palette-note';
	box.append(input, list, note);
	document.body.append(box);

	let items: Array<{ label: string; detail?: string; keys?: string; icon: string; tint?: string; file?: string; run: () => void }> = [];
	let active = 0;
	let files: { entries: readonly string[]; truncated: boolean } | undefined;
	let filesAsked = false;

	const render = (): void => {
		list.replaceChildren(...items.map((item, index) => {
			const row = document.createElement('div');
			row.className = 'palette-item';
			row.id = `palette-item-${index}`;
			row.setAttribute('role', 'option');
			row.setAttribute('aria-selected', String(index === active));
			row.classList.toggle('active', index === active);
			const glyph = suggestIcon(item.file ? { file: item.file } : { codicon: item.icon, tint: item.tint });
			const label = document.createElement('span');
			label.className = 'palette-label';
			label.textContent = item.label;
			row.append(glyph, label);
			if (item.detail) {
				const detail = document.createElement('span');
				detail.className = 'palette-detail';
				detail.textContent = item.detail;
				row.append(detail);
			}
			if (item.keys) {
				const keys = document.createElement('span');
				keys.className = 'palette-keys';
				keys.textContent = item.keys;
				row.append(keys);
			}
			// mousedown, not click: a click would take the focus from the input first.
			row.addEventListener('mousedown', (event) => {
				event.preventDefault();
				choose(index);
			});
			row.addEventListener('mousemove', () => {
				if (active !== index) {
					active = index;
					render();
				}
			});
			return row;
		}));
		const current = list.children[active] as HTMLElement | undefined;
		current?.scrollIntoView({ block: 'nearest' });
		if (current) {
			input.setAttribute('aria-activedescendant', current.id);
		} else {
			input.removeAttribute('aria-activedescendant');
		}
	};

	const update = (): void => {
		const value = input.value;
		active = 0;
		if (value.startsWith('>')) {
			input.placeholder = '';
			const query = value.slice(1).trim().toLowerCase();
			const recent = readRecent();
			const all = src.commands().filter((c) => !c.when || c.when());
			const ranked = query
				? all.map((c) => ({ c, r: rank(c.label.toLowerCase(), query) })).filter((x) => x.r !== undefined).sort((a, b) => a.r! - b.r! || a.c.label.localeCompare(b.c.label)).map((x) => x.c)
				: [...all].sort((a, b) => indexOr(recent, a.id) - indexOr(recent, b.id) || a.label.localeCompare(b.label));
			items = ranked.slice(0, limit).map((c) => ({
				label: c.label,
				keys: c.keys,
				icon: 'symbol-event',
				detail: !query && recent.includes(c.id) ? 'recently used' : undefined,
				run: () => {
					remember(c.id);
					c.run();
				},
			}));
			note.textContent = items.length ? '' : 'No matching commands.';
		} else {
			if (!filesAsked) {
				filesAsked = true;
				note.textContent = 'Listing files…';
				void src.files().then((listing) => {
					files = listing;
					if (open?.input === input) {
						update();
					}
				});
			}
			input.placeholder = src.createFile ? 'Go to a file, or type a name for a new one (Enter alone: Untitled)' : 'Go to a file';
			const typed = value.trim();
			const creating = !!src.createFile && (src.canCreate?.() ?? true);
			// "New File": nothing typed is `Untitled`; a name no file has is that name. It comes
			// first when nothing else matches, or when what is typed looks like a file (a dot or a
			// folder in it) and no file in the folder has that name; last otherwise, so Enter on
			// "app" still opens app.ts and on "b.md" opens docs/b.md.
			const exists = !!files?.entries.some((entry) => entry === typed || entry === typed.replace(/^\.\//, ''));
			const create = creating && !exists && !typed.endsWith('/')
				? {
					label: typed ? `New File: ${typed.slice(typed.lastIndexOf('/') + 1)}` : 'New File',
					detail: typed.includes('/') ? typed.slice(0, typed.lastIndexOf('/')) : typed ? 'create it' : 'Untitled, no extension',
					icon: 'new-file',
					run: () => src.createFile!(typed),
				}
				: undefined;
			if (!files) {
				items = create && !typed ? [create] : [];
				note.textContent = filesAsked && files === undefined ? 'Listing files…' : '';
			} else if (!files.entries.length) {
				items = create ? [create] : [];
				note.textContent = creating ? 'Type a name for the new file, or Enter for Untitled.' : 'Open a folder to go to its files. Type > for commands.';
			} else {
				const query = typed.toLowerCase();
				const found = searchFiles(files.entries, query, limit).map((path) => {
					const name = path.slice(path.lastIndexOf('/') + 1);
					const folder = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
					return { label: name, detail: folder, icon: 'file', file: fileIconId(name, 'file'), run: () => src.openFile(path) };
				});
				// A file of that very name somewhere in the folder is what was meant: it stays first.
				const typedName = typed.slice(typed.lastIndexOf('/') + 1);
				const named = found.some((item) => item.label === typedName);
				const first = !!create && (!typed || !found.length || (/[./]/.test(typed) && !named));
				items = create ? (first ? [create, ...found] : [...found, create]) : found;
				note.textContent = found.length ? (files.truncated ? 'Only part of a very large folder is searched.' : '') : 'No matching files.';
			}
		}
		render();
	};

	const choose = (index: number): void => {
		const item = items[index];
		if (item) {
			close(false);
			item.run();
		}
	};

	input.addEventListener('input', update);
	input.addEventListener('keydown', (event) => {
		if (event.isComposing) {
			return;
		}
		switch (event.key) {
			case 'ArrowDown':
				active = items.length ? (active + 1) % items.length : 0;
				render();
				break;
			case 'ArrowUp':
				active = items.length ? (active - 1 + items.length) % items.length : 0;
				render();
				break;
			case 'PageDown':
				active = Math.min(items.length - 1, active + 10);
				render();
				break;
			case 'PageUp':
				active = Math.max(0, active - 10);
				render();
				break;
			case 'Enter':
				choose(active);
				break;
			case 'Escape':
				close(true);
				break;
			default:
				return;
		}
		event.preventDefault();
	});
	const outside = (event: PointerEvent): void => {
		if (!(event.target instanceof Node) || !box.contains(event.target)) {
			close(false);
		}
	};
	document.addEventListener('pointerdown', outside, true);
	input.addEventListener('blur', () => setTimeout(() => {
		if (open?.input === input && !box.contains(document.activeElement)) {
			close(false);
		}
	}));
	const untrack = trackOverlay(box, () => close(false));

	function close(restoreFocus: boolean): void {
		if (open?.input !== input) {
			return;
		}
		open = undefined;
		untrack();
		document.removeEventListener('pointerdown', outside, true);
		box.remove();
		if (restoreFocus) {
			restore();
		}
	}

	open = { close, input };
	input.value = prefix;
	focusField(input);
	update();
}

function indexOr(list: readonly string[], id: string): number {
	const index = list.indexOf(id);
	return index < 0 ? list.length : index;
}

function readRecent(): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(recentKey) ?? '[]') as unknown;
		return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

function remember(id: string): void {
	localStorage.setItem(recentKey, JSON.stringify([id, ...readRecent().filter((r) => r !== id)].slice(0, 20)));
}

/**
 * How well `text` matches `query`, lower is better: starting with it, a word starting with
 * it, holding it, every word of it, its letters in order. The rule of the chat's file search
 * (`fileRank.ts` before it was removed), for both commands and files.
 */
export function rank(text: string, query: string): number | undefined {
	if (!query) {
		return 0;
	}
	if (text.startsWith(query)) {
		return 0;
	}
	if (text.includes(` ${query}`) || text.includes(`/${query}`) || text.includes(`.${query}`)) {
		return 1;
	}
	if (text.includes(query)) {
		return 2;
	}
	const words = query.split(/\s+/).filter(Boolean);
	if (words.length > 1 && words.every((w) => text.includes(w))) {
		return 3;
	}
	let at = 0;
	for (const c of query.replace(/\s+/g, '')) {
		at = text.indexOf(c, at);
		if (at < 0) {
			return undefined;
		}
		at++;
	}
	return 4;
}

/** The best files for `query`: the name matched first, then the path; shallow and short first. */
export function searchFiles(entries: readonly string[], query: string, max: number): string[] {
	const depth = (p: string): number => p.split('/').length;
	if (!query) {
		return [...entries].sort((a, b) => depth(a) - depth(b) || a.localeCompare(b)).slice(0, max);
	}
	const ranked: Array<{ entry: string; r: number }> = [];
	for (const entry of entries) {
		const lower = entry.toLowerCase();
		const name = lower.slice(lower.lastIndexOf('/') + 1);
		const byName = query.includes('/') ? undefined : rank(name, query);
		const byPath = rank(lower, query);
		const r = byName !== undefined ? byName : byPath !== undefined ? byPath + 5 : undefined;
		if (r !== undefined) {
			ranked.push({ entry, r });
		}
	}
	ranked.sort((a, b) => a.r - b.r || depth(a.entry) - depth(b.entry) || a.entry.length - b.entry.length || a.entry.localeCompare(b.entry));
	return ranked.slice(0, max).map((x) => x.entry);
}

/** Questions waiting for the box, asked one at a time. */
let questions: Promise<unknown> = Promise.resolve();

/**
 * A QuickPick or an input box of the chat (`ChatAction` `ask`), drawn where the palette is.
 * Answers the text, the indices chosen, or `undefined` when dismissed. A second question waits
 * for the first; one that arrives with the palette open closes it.
 */
export function askQuestion(question: ChatQuestion): Promise<ChatAnswer> {
	const next = questions.then(() => drawQuestion(question));
	questions = next.catch(() => undefined);
	return next;
}

function drawQuestion(question: ChatQuestion): Promise<ChatAnswer> {
	open?.close(false);
	return new Promise((resolve) => {
		const restore = rememberKeyboard();
		const box = document.createElement('div');
		box.className = 'palette palette-question';
		box.setAttribute('role', 'dialog');
		box.setAttribute('aria-label', question.title ?? (question.items ? 'Choose' : 'Enter a value'));
		if (question.title) {
			const title = document.createElement('div');
			title.className = 'palette-title';
			title.textContent = question.title;
			box.append(title);
		}
		const input = document.createElement('input');
		input.className = 'palette-input';
		input.spellcheck = false;
		input.type = question.password ? 'password' : 'text';
		input.placeholder = question.placeholder ?? '';
		input.value = question.value ?? '';
		const list = document.createElement('div');
		list.className = 'palette-list';
		list.setAttribute('role', 'listbox');
		const note = document.createElement('div');
		note.className = 'palette-note';
		box.append(input, list, note);
		document.body.append(box);

		const all = question.items ?? [];
		const checked = new Set(all.flatMap((item, index) => item.picked && !item.separator ? [index] : []));
		let shown: number[] = [];
		let active = 0;
		const withIcons = all.some((item) => !item.separator && quickPickLabel(item.label).icon);

		const render = (): void => {
			list.replaceChildren(...shown.map((index, position) => {
				const item = all[index]!;
				const row = document.createElement('div');
				if (item.separator) {
					row.className = 'palette-separator';
					row.textContent = item.label;
					return row;
				}
				row.className = 'palette-item';
				row.setAttribute('role', 'option');
				row.setAttribute('aria-selected', String(position === active));
				row.classList.toggle('active', position === active);
				const parsed = quickPickLabel(item.label);
				if (question.many) {
					row.append(suggestIcon({ codicon: checked.has(index) ? 'check' : 'blank' }));
				}
				// The item's own icon, or an empty slot when another item has one: every row's text
				// starts at one place.
				if (withIcons) {
					row.append(suggestIcon(parsed.icon ? { codicon: parsed.icon } : undefined));
				}
				const label = document.createElement('span');
				label.className = 'palette-label';
				label.append(...parsed.parts.map((part) => typeof part === 'string' ? part : codicon(part.codicon, 'palette-inline-icon')));
				row.append(label);
				const more = [item.description, item.detail].filter(Boolean).join(' — ');
				if (more) {
					const detail = document.createElement('span');
					detail.className = 'palette-detail';
					detail.textContent = more;
					row.append(detail);
				}
				row.addEventListener('mousedown', (event) => {
					event.preventDefault();
					active = position;
					if (question.many) {
						toggle();
					} else {
						done([index]);
					}
				});
				row.addEventListener('mousemove', () => {
					if (active !== position) {
						active = position;
						render();
					}
				});
				return row;
			}));
			(list.children[active] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' });
		};

		/** The next row that can be chosen, from `from` in `step`'s direction. */
		const choosable = (from: number, step: number): number => {
			for (let i = 0, at = from; i < shown.length; i++, at = (at + step + shown.length) % shown.length) {
				if (!all[shown[at]!]!.separator) {
					return at;
				}
			}
			return 0;
		};

		const update = (): void => {
			if (!question.items) {
				note.textContent = question.error ?? question.prompt ?? 'Press Enter to confirm or Escape to cancel.';
				note.classList.toggle('error', !!question.error);
				return;
			}
			const query = input.value.trim().toLowerCase();
			shown = all.flatMap((item, index) => item.separator
				? (query ? [] : [index])
				: rank(`${labelText(item.label)} ${item.description ?? ''}`.toLowerCase(), query) !== undefined ? [index] : []);
			active = choosable(0, 1);
			note.textContent = shown.length ? (question.many ? 'Space or a click chooses; Enter confirms.' : '') : 'Nothing matches.';
			render();
		};

		const toggle = (): void => {
			const index = shown[active];
			if (index === undefined || all[index]!.separator) {
				return;
			}
			if (checked.has(index)) {
				checked.delete(index);
			} else {
				checked.add(index);
			}
			render();
		};

		let settled = false;
		const done = (answer: ChatAnswer): void => {
			if (settled) {
				return;
			}
			settled = true;
			untrack();
			document.removeEventListener('pointerdown', outside, true);
			box.remove();
			restore();
			resolve(answer);
		};

		input.addEventListener('input', update);
		input.addEventListener('keydown', (event) => {
			if (event.isComposing) {
				return;
			}
			switch (event.key) {
				case 'ArrowDown':
					active = choosable((active + 1) % Math.max(1, shown.length), 1);
					render();
					break;
				case 'ArrowUp':
					active = choosable((active - 1 + shown.length) % Math.max(1, shown.length), -1);
					render();
					break;
				case ' ':
					if (!question.many) {
						return;
					}
					toggle();
					break;
				case 'Enter':
					if (!question.items) {
						done(input.value);
					} else if (question.many) {
						done([...checked].sort((a, b) => a - b));
					} else if (shown[active] !== undefined && !all[shown[active]!]!.separator) {
						done([shown[active]!]);
					}
					break;
				case 'Escape':
					done(undefined);
					break;
				default:
					return;
			}
			event.preventDefault();
		});
		const outside = (event: PointerEvent): void => {
			if (!(event.target instanceof Node) || !box.contains(event.target)) {
				done(undefined);
			}
		};
		document.addEventListener('pointerdown', outside, true);
		const untrack = trackOverlay(box, () => done(undefined));
		focusField(input, true);
		update();
	});
}
