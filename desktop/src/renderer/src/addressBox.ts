// One large address field with its suggestions under it (open tabs, bookmarks, history,
// launcherSuggest.ts) and the address completed inline as Chrome does. Two places draw it: the New
// Tab box over the window (launcher.ts) and the page of an empty tab (startPage.ts), so the two
// look and behave alike.
import { codicon } from './iconTab';
import { suggestIcon } from './suggestIcon';
import { inlineCompletion, looksLikeAddress, rankSuggestions, type Candidate } from '../../shared/launcherSuggest';

export interface AddressSource {
	candidates(): Candidate[];
	/** Opens what was typed or chosen (an address or a search). */
	open(input: string): void;
	/** Brings an open tab forward. */
	switchTo(id: string): void;
}

export interface AddressBoxOptions {
	/** The field's own class, beside the shared `address-box-input`. */
	readonly inputClass: string;
	/** A row was chosen; called before it runs. */
	chosen?(): void;
	/** Enter with nothing typed and nothing chosen. */
	empty?(): void;
	/** Escape; `typed` is what the user had written. */
	escape(typed: string): void;
}

export interface AddressBox {
	readonly field: HTMLElement;
	readonly input: HTMLInputElement;
	readonly list: HTMLElement;
	/** Reads the suggestions again (a page visited, a tab opened) and draws the list. */
	refresh(): void;
	/** An empty field. */
	clear(): void;
}

interface Row {
	readonly icon: string;
	readonly favicon?: string;
	readonly label: string;
	readonly detail?: string;
	readonly hint: string;
	readonly run: () => void;
}

/** Several empty tabs and the New Tab box can be in the document at once: each list has its own id. */
let boxes = 0;

export function createAddressBox(src: AddressSource, options: AddressBoxOptions): AddressBox {
	let candidates: Candidate[] = [];
	const field = document.createElement('div');
	field.className = 'launcher-field';
	const input = document.createElement('input');
	input.className = `address-box-input ${options.inputClass}`;
	input.spellcheck = false;
	input.autocomplete = 'off';
	input.placeholder = 'Search or enter an address';
	input.setAttribute('aria-label', 'Search or enter an address');
	input.setAttribute('role', 'combobox');
	input.setAttribute('aria-expanded', 'true');
	input.setAttribute('aria-autocomplete', 'both');
	field.append(codicon('search', 'launcher-glyph'), input);
	const list = document.createElement('div');
	list.className = 'launcher-list';
	list.id = `launcher-list-${++boxes}`;
	list.setAttribute('role', 'listbox');
	input.setAttribute('aria-controls', list.id);

	let rows: Row[] = [];
	let active = -1;
	/** The active row is the pointer's choice, not the keys': it goes when the pointer leaves. */
	let hovered = false;
	/** What the user typed; the rest of the field, when selected, is the inline completion. */
	let typed = '';
	let completion: { text: string; url: string } | undefined;
	let rendered = '';

	const choose = (index: number): void => {
		const row = rows[index];
		if (row) {
			options.chosen?.();
			row.run();
		}
	};

	const render = (): void => {
		list.replaceChildren(...rows.map((row, index) => {
			const element = document.createElement('div');
			element.className = 'launcher-item';
			element.id = `${list.id}-${index}`;
			element.setAttribute('role', 'option');
			element.setAttribute('aria-selected', String(index === active));
			element.classList.toggle('active', index === active);
			element.append(suggestIcon({ favicon: row.favicon, codicon: row.icon }));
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
					hovered = true;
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

	list.addEventListener('mouseleave', () => {
		if (hovered && !typed.trim()) {
			hovered = false;
			active = -1;
			render();
		}
	});

	const update = (): void => {
		hovered = false;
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
		// Nothing typed: the history is offered and nothing is chosen.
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
				hovered = false;
				active = rows.length ? (active + 1) % rows.length : -1;
				render();
				break;
			case 'ArrowUp':
				hovered = false;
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
					options.empty?.();
				} else {
					choose(active);
				}
				break;
			case 'Escape':
				options.escape(typed);
				break;
			default:
				return;
		}
		event.preventDefault();
	});

	const clear = (): void => {
		input.value = '';
		typed = '';
		completion = undefined;
		update();
	};

	return {
		field,
		input,
		list,
		refresh: () => {
			candidates = src.candidates();
			update();
		},
		clear,
	};
}
