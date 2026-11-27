// Suggestions for an address field that edits the tab in front (the sidebar's address card, a
// page's address bar): the site completed inline as Chrome does (`3dn` → `3dnews.ru`, Tab or →
// takes it), and a list under the field of the open tabs, bookmarks and history that match
// (launcherSuggest.ts, the New Tab box's rules). Nothing is chosen in the list until an arrow
// key picks a row, so Enter still opens what the field holds — a search stays a search.
//
// The list is drawn in this document; where it covers a page it is an overlay (overlays.ts), so
// that page is a picture while it is open.
import { codicon } from './iconTab';
import { trackOverlay } from './overlays';
import { inlineCompletion, rankSuggestions, type Candidate } from '../../shared/launcherSuggest';

export interface AddressSuggestSource {
	candidates(): Candidate[];
	/** A row was chosen: open it in place of the field's own Enter. */
	choose(candidate: Candidate): void;
}

export interface AddressSuggest {
	/** Forget what was typed and close the list (the field stopped being edited). */
	close(): void;
	dispose(): void;
}

export function attachAddressSuggest(input: HTMLInputElement, anchor: HTMLElement, src: AddressSuggestSource): AddressSuggest {
	input.autocomplete = 'off';
	input.setAttribute('role', 'combobox');
	input.setAttribute('aria-autocomplete', 'both');
	input.setAttribute('aria-expanded', 'false');
	const list = document.createElement('div');
	list.className = 'address-suggest';
	list.id = `address-suggest-${Math.random().toString(36).slice(2, 8)}`;
	list.setAttribute('role', 'listbox');
	input.setAttribute('aria-controls', list.id);

	let candidates: Candidate[] | undefined;
	let rows: Candidate[] = [];
	let active = -1;
	let untrack: (() => void) | undefined;

	const hide = (): void => {
		rows = [];
		active = -1;
		list.remove();
		untrack?.();
		untrack = undefined;
		input.setAttribute('aria-expanded', 'false');
		input.removeAttribute('aria-activedescendant');
	};

	const place = (): void => {
		const box = anchor.getBoundingClientRect();
		list.style.left = `${Math.round(box.left)}px`;
		list.style.top = `${Math.round(box.bottom + 4)}px`;
		list.style.width = `${Math.round(Math.max(box.width, 220))}px`;
	};

	const render = (): void => {
		if (!rows.length) {
			hide();
			return;
		}
		list.replaceChildren(...rows.map((candidate, index) => {
			const element = document.createElement('div');
			element.className = 'address-suggest-item';
			element.id = `${list.id}-${index}`;
			element.setAttribute('role', 'option');
			element.setAttribute('aria-selected', String(index === active));
			element.classList.toggle('active', index === active);
			if (candidate.favicon) {
				const img = document.createElement('img');
				img.className = 'address-suggest-favicon';
				img.src = candidate.favicon;
				img.alt = '';
				element.append(img);
			} else {
				element.append(codicon(candidate.kind === 'tab' ? 'browser' : candidate.kind === 'bookmark' ? 'bookmark' : 'history', 'address-suggest-icon'));
			}
			const text = document.createElement('span');
			text.className = 'address-suggest-text';
			const label = document.createElement('span');
			label.className = 'address-suggest-label';
			label.textContent = candidate.title || candidate.url;
			const detail = document.createElement('span');
			detail.className = 'address-suggest-detail';
			detail.textContent = candidate.kind === 'tab' ? `Switch to tab · ${candidate.url}` : candidate.url;
			text.append(label, detail);
			element.append(text);
			element.title = candidate.url;
			// mousedown, not click: a click would take the focus from the field first.
			element.addEventListener('mousedown', (event) => {
				event.preventDefault();
				pick(index);
			});
			element.addEventListener('mousemove', () => {
				if (active !== index) {
					active = index;
					render();
				}
			});
			return element;
		}));
		if (!list.isConnected) {
			document.body.append(list);
			untrack = trackOverlay(list, hide);
		}
		place();
		input.setAttribute('aria-expanded', 'true');
		const current = list.children[active] as HTMLElement | undefined;
		current?.scrollIntoView({ block: 'nearest' });
		if (current) {
			input.setAttribute('aria-activedescendant', current.id);
		} else {
			input.removeAttribute('aria-activedescendant');
		}
	};

	const pick = (index: number): void => {
		const candidate = rows[index];
		hide();
		if (candidate) {
			src.choose(candidate);
		}
	};

	const onInput = (event: Event): void => {
		candidates ??= src.candidates();
		const typed = input.value;
		const kind = (event as InputEvent).inputType ?? '';
		// Completed only while typing forward at the end, never on a deletion or a paste.
		if (kind === 'insertText' && input.selectionStart === typed.length) {
			const found = inlineCompletion(typed, candidates, Date.now());
			if (found && found.text.toLowerCase().startsWith(typed.toLowerCase())) {
				input.value = typed + found.text.slice(typed.length);
				input.setSelectionRange(typed.length, input.value.length);
			}
		}
		const query = typed.trim();
		rows = query ? rankSuggestions(query, candidates, Date.now(), 6) : [];
		active = -1;
		render();
	};

	const onKey = (event: KeyboardEvent): void => {
		if (event.isComposing) {
			return;
		}
		const completing = input.selectionStart !== null && input.selectionEnd === input.value.length && input.selectionStart < input.value.length;
		switch (event.key) {
			case 'ArrowDown':
			case 'ArrowUp':
				if (!rows.length) {
					return;
				}
				active = event.key === 'ArrowDown'
					? (active + 1 >= rows.length ? -1 : active + 1)
					: (active < 0 ? rows.length - 1 : active - 1);
				render();
				break;
			case 'Tab':
			case 'ArrowRight':
				if (!completing || event.shiftKey) {
					return;
				}
				// Takes the inline completion as typed.
				input.setSelectionRange(input.value.length, input.value.length);
				if (event.key === 'ArrowRight') {
					return;
				}
				break;
			case 'Enter':
				if (active < 0) {
					return;
				}
				pick(active);
				break;
			case 'Escape':
				if (!rows.length) {
					return;
				}
				hide();
				break;
			default:
				return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	};

	const onBlur = (): void => {
		candidates = undefined;
		hide();
	};

	// Capture: the field's own Enter and Escape handlers run after these.
	input.addEventListener('keydown', onKey, true);
	input.addEventListener('input', onInput);
	input.addEventListener('blur', onBlur);
	window.addEventListener('resize', place);

	return {
		close: onBlur,
		dispose: () => {
			onBlur();
			input.removeEventListener('keydown', onKey, true);
			input.removeEventListener('input', onInput);
			input.removeEventListener('blur', onBlur);
			window.removeEventListener('resize', place);
		},
	};
}
