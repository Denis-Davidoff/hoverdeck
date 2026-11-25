// The New Tab box: ⌘T, the sidebar's New Tab and the palette's "New Tab" open it in the middle of
// the window — one large address field and suggestions under it (open tabs, bookmarks, history,
// launcherSuggest.ts), with the address completed inline as Chrome does. Enter opens a tab with
// what is chosen; Escape or a click outside opens nothing. It is an overlay (overlays.ts): the pages
// it covers are pictures while it is open.
import { codicon } from './iconTab';
import { trackOverlay } from './overlays';
import { inlineCompletion, looksLikeAddress, rankSuggestions, type Candidate } from '../../shared/launcherSuggest';

export interface LauncherSource {
	candidates(): Candidate[];
	/** Opens a new tab with what was typed or chosen (an address or a search). */
	open(input: string): void;
	/** Brings an open tab forward. */
	switchTo(id: string): void;
}

interface Row {
	readonly icon: string;
	readonly favicon?: string;
	readonly label: string;
	readonly detail?: string;
	readonly hint: string;
	readonly run: () => void;
}

let open: { close: (restore: boolean) => void } | undefined;

export function isLauncherOpen(): boolean {
	return !!open;
}

export function showLauncher(src: LauncherSource): void {
	if (open) {
		return;
	}
	const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const candidates = src.candidates();
	const box = document.createElement('div');
	box.className = 'launcher';
	box.setAttribute('role', 'dialog');
	box.setAttribute('aria-label', 'New tab');
	const field = document.createElement('div');
	field.className = 'launcher-field';
	const input = document.createElement('input');
	input.className = 'launcher-input';
	input.spellcheck = false;
	input.autocomplete = 'off';
	input.placeholder = 'Search or enter an address';
	input.setAttribute('role', 'combobox');
	input.setAttribute('aria-expanded', 'true');
	input.setAttribute('aria-controls', 'launcher-list');
	input.setAttribute('aria-autocomplete', 'both');
	field.append(codicon('search', 'launcher-glyph'), input);
	const list = document.createElement('div');
	list.className = 'launcher-list';
	list.id = 'launcher-list';
	list.setAttribute('role', 'listbox');
	box.append(field, list);
	document.body.append(box);

	let rows: Row[] = [];
	let active = 0;
	/** What the user typed; the rest of the field, when selected, is the inline completion. */
	let typed = '';
	let completion: { text: string; url: string } | undefined;
	let rendered = '';

	const choose = (index: number): void => {
		const row = rows[index];
		close(false);
		row?.run();
	};

	const render = (): void => {
		list.replaceChildren(...rows.map((row, index) => {
			const element = document.createElement('div');
			element.className = 'launcher-item';
			element.id = `launcher-item-${index}`;
			element.setAttribute('role', 'option');
			element.setAttribute('aria-selected', String(index === active));
			element.classList.toggle('active', index === active);
			if (row.favicon) {
				const img = document.createElement('img');
				img.className = 'launcher-favicon';
				img.src = row.favicon;
				img.alt = '';
				element.append(img);
			} else {
				element.append(codicon(row.icon, 'launcher-icon'));
			}
			const text = document.createElement('span');
			text.className = 'launcher-text';
			const label = document.createElement('span');
			label.className = 'launcher-label';
			label.textContent = row.label;
			text.append(label);
			if (row.detail) {
				const detail = document.createElement('span');
				detail.className = 'launcher-detail';
				detail.textContent = row.detail;
				text.append(detail);
			}
			const hint = document.createElement('span');
			hint.className = 'launcher-hint';
			hint.textContent = row.hint;
			element.append(text, hint);
			// mousedown, not click: a click would take the focus from the field first.
			element.addEventListener('mousedown', (event) => {
				event.preventDefault();
				choose(index);
			});
			element.addEventListener('mousemove', () => {
				if (active !== index) {
					active = index;
					render();
				}
			});
			return element;
		}));
		const current = list.children[active] as HTMLElement | undefined;
		current?.scrollIntoView({ block: 'nearest' });
		if (current) {
			input.setAttribute('aria-activedescendant', current.id);
		} else {
			input.removeAttribute('aria-activedescendant');
		}
		list.hidden = rows.length === 0;
	};

	const update = (): void => {
		rendered = input.value;
		const query = typed.trim();
		const next: Row[] = [];
		if (completion) {
			next.push({ icon: 'globe', label: completion.text, detail: completion.url, hint: 'Open', run: () => src.open(completion!.url) });
		}
		if (query) {
			const address = looksLikeAddress(query);
			next.push({
				icon: address ? 'globe' : 'search',
				label: address ? query : `Search for “${query}”`,
				hint: address ? 'Open' : 'Search',
				run: () => src.open(query),
			});
		}
		for (const candidate of rankSuggestions(query, candidates, Date.now())) {
			if (completion && candidate.url === completion.url) {
				continue;
			}
			next.push({
				icon: candidate.kind === 'tab' ? 'browser' : candidate.kind === 'bookmark' ? 'bookmark' : 'history',
				favicon: candidate.favicon,
				label: candidate.title || candidate.url,
				detail: candidate.url,
				hint: candidate.kind === 'tab' ? 'Switch to Tab' : candidate.kind === 'bookmark' ? 'Bookmark' : '',
				run: candidate.kind === 'tab' && candidate.id ? () => src.switchTo(candidate.id!) : () => src.open(candidate.url),
			});
		}
		rows = next;
		// Nothing typed: the history is offered, nothing chosen, and Enter gives an empty tab.
		active = query ? 0 : -1;
		render();
	};

	input.addEventListener('input', (event) => {
		const kind = (event as InputEvent).inputType ?? '';
		typed = input.value;
		completion = undefined;
		// Completed only while typing forward at the end, never on a deletion or a paste.
		if (kind === 'insertText' && input.selectionStart === input.value.length) {
			const found = inlineCompletion(typed, candidates, Date.now());
			if (found && found.text.toLowerCase().startsWith(typed.toLowerCase())) {
				completion = found;
				input.value = typed + found.text.slice(typed.length);
				input.setSelectionRange(typed.length, input.value.length);
			}
		}
		update();
	});
	input.addEventListener('keydown', (event) => {
		if (event.isComposing) {
			return;
		}
		// A value set by a script, with no input event: read it as typed.
		if (input.value !== rendered) {
			typed = input.value;
			completion = undefined;
			update();
		}
		switch (event.key) {
			case 'ArrowDown':
				active = rows.length ? (active + 1) % rows.length : -1;
				render();
				break;
			case 'ArrowUp':
				active = rows.length ? (active <= 0 ? rows.length - 1 : active - 1) : -1;
				render();
				break;
			case 'Tab':
				if (!completion) {
					return;
				}
				// Takes the completion as typed.
				typed = input.value;
				completion = undefined;
				input.setSelectionRange(input.value.length, input.value.length);
				update();
				break;
			case 'Enter':
				if (active < 0 || !rows.length) {
					// Nothing typed: an empty tab, as ⌘T always gave.
					close(false);
					src.open('');
				} else {
					choose(active);
				}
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
		if (open && !box.contains(document.activeElement)) {
			close(false);
		}
	}));
	const untrack = trackOverlay(box, () => close(false));

	function close(restoreFocus: boolean): void {
		if (!open) {
			return;
		}
		open = undefined;
		untrack();
		document.removeEventListener('pointerdown', outside, true);
		box.remove();
		if (restoreFocus) {
			restore?.focus();
		}
	}

	open = { close };
	input.focus();
	update();
}
