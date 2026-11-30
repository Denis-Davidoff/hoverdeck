// The icon at the start of a suggestion row (the New Tab box, an address field's list, the
// palette and the chat's questions): always the same 16 px slot, so every row's text starts at the
// same place whether it has a site's icon, a file icon, a codicon or nothing at all (an empty slot,
// as an indent). A site's icon that does not load gives way to the codicon named as its fallback.
import { codicon } from './iconTab';
import { fileIconElement } from './fileIcons';

export interface SuggestIcon {
	/** A site's icon, a data or https URL. */
	readonly favicon?: string;
	/** A file icon id (fileIcons.ts). */
	readonly file?: string;
	/** A codicon: the icon itself, or the fallback for a favicon. */
	readonly codicon?: string;
	/** A codicon tint (`data-tint`, the palette's commands). */
	readonly tint?: string;
}

export function suggestIcon(icon: SuggestIcon | undefined): HTMLElement {
	const slot = document.createElement('span');
	slot.className = 'suggest-icon';
	slot.setAttribute('aria-hidden', 'true');
	const glyph = (): HTMLElement | undefined => {
		if (!icon?.codicon) {
			return undefined;
		}
		const element = codicon(icon.codicon, 'suggest-codicon');
		if (icon.tint) {
			element.classList.add('file-icon');
			element.dataset.tint = icon.tint;
		}
		return element;
	};
	if (icon?.favicon) {
		const img = document.createElement('img');
		img.className = 'suggest-favicon';
		img.alt = '';
		img.draggable = false;
		img.decoding = 'async';
		img.addEventListener('error', () => {
			const fallback = glyph();
			img.replaceWith(...(fallback ? [fallback] : []));
		}, { once: true });
		img.src = icon.favicon;
		slot.append(img);
	} else if (icon?.file) {
		slot.append(fileIconElement(icon.file));
	} else {
		const element = glyph();
		if (element) {
			slot.append(element);
		}
	}
	return slot;
}
