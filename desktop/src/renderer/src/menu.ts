// An HTML menu: the "…" of a browser tab, a tab's context menu. Drawn over the workbench,
// and over any page it covers through `trackOverlay`. One menu at a time.
import { codicon } from './iconTab';
import { trackOverlay } from './overlays';

export type MenuEntry =
	| {
		readonly label: string;
		readonly icon?: string;
		/** The keyboard shortcut, shown at the right; the menu does not bind it. */
		readonly keys?: string;
		readonly enabled?: boolean;
		readonly checked?: boolean;
		readonly run: () => void;
	}
	| 'separator';

/** Under an anchor, its left edge (`start`) or right edge (`end`) lined up; or at a point. */
type Placement = { readonly anchor: HTMLElement; readonly align?: 'start' | 'end' } | { readonly x: number; readonly y: number };

interface OpenMenu {
	readonly element: HTMLElement;
	readonly anchor?: HTMLElement;
	readonly close: (restoreFocus: boolean) => void;
}

let current: OpenMenu | undefined;

export function closeMenu(restoreFocus = false): void {
	current?.close(restoreFocus);
}

export function isMenuOpen(): boolean {
	return !!current;
}

/** Opens the menu under `anchor`, or closes it when it is already open there. */
export function toggleMenu(anchor: HTMLElement, entries: readonly MenuEntry[], label: string, fromKeyboard = false, align: 'start' | 'end' = 'start'): void {
	if (current?.anchor === anchor) {
		closeMenu(true);
		return;
	}
	openMenu({ anchor, align }, entries, label, fromKeyboard);
}

export function openMenu(at: Placement, entries: readonly MenuEntry[], label: string, fromKeyboard = false): void {
	closeMenu();
	const anchor = 'anchor' in at ? at.anchor : undefined;
	const restore = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	const element = document.createElement('div');
	element.className = 'menu';
	element.setAttribute('role', 'menu');
	element.setAttribute('aria-label', label);
	element.tabIndex = -1;

	const items: HTMLButtonElement[] = [];
	for (const entry of entries) {
		if (entry === 'separator') {
			if (element.lastElementChild && !element.lastElementChild.classList.contains('menu-separator')) {
				const line = document.createElement('div');
				line.className = 'menu-separator';
				line.setAttribute('role', 'separator');
				element.append(line);
			}
			continue;
		}
		const item = document.createElement('button');
		item.className = 'menu-item';
		item.tabIndex = -1;
		item.setAttribute('role', entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox');
		if (entry.checked !== undefined) {
			item.setAttribute('aria-checked', String(entry.checked));
		}
		const icon = document.createElement('span');
		icon.className = 'menu-icon';
		if (entry.checked) {
			icon.append(codicon('check'));
		} else if (entry.icon) {
			icon.append(codicon(entry.icon));
		}
		const text = document.createElement('span');
		text.className = 'menu-label';
		text.textContent = entry.label;
		const keys = document.createElement('span');
		keys.className = 'menu-keys';
		keys.textContent = entry.keys ?? '';
		item.append(icon, text, keys);
		if (entry.enabled === false) {
			item.setAttribute('aria-disabled', 'true');
		} else {
			item.addEventListener('click', () => {
				close(false);
				entry.run();
			});
		}
		item.addEventListener('pointermove', () => setActive(items.indexOf(item)));
		items.push(item);
		element.append(item);
	}
	if (element.lastElementChild?.classList.contains('menu-separator')) {
		element.lastElementChild.remove();
	}

	let active = -1;
	const usable = (index: number): boolean => items[index]?.getAttribute('aria-disabled') !== 'true';
	const setActive = (index: number): void => {
		active = index;
		items.forEach((item, i) => item.classList.toggle('active', i === index));
		(items[index] ?? element).focus({ preventScroll: true });
	};
	const step = (from: number, by: 1 | -1): number => {
		for (let i = 1; i <= items.length; i++) {
			const next = (from + by * i + items.length * 2) % items.length;
			if (usable(next)) {
				return next;
			}
		}
		return -1;
	};

	element.addEventListener('keydown', (event) => {
		if (event.isComposing) {
			return;
		}
		switch (event.key) {
			case 'ArrowDown':
				setActive(step(active < 0 ? -1 : active, 1));
				break;
			case 'ArrowUp':
				setActive(step(active < 0 ? items.length : active, -1));
				break;
			case 'Home':
				setActive(step(-1, 1));
				break;
			case 'End':
				setActive(step(items.length, -1));
				break;
			case 'Enter':
			case ' ':
				if (active >= 0 && usable(active)) {
					items[active].click();
				}
				break;
			case 'Escape':
				close(true);
				break;
			case 'Tab':
				close(true);
				break;
			default: {
				// Type-ahead: the next item starting with the letter.
				if (event.key.length !== 1 || event.metaKey || event.ctrlKey || event.altKey) {
					return;
				}
				const letter = event.key.toLowerCase();
				for (let i = 1; i <= items.length; i++) {
					const index = (active + i + items.length) % items.length;
					if (usable(index) && items[index].textContent?.trim().toLowerCase().startsWith(letter)) {
						setActive(index);
						break;
					}
				}
				break;
			}
		}
		event.preventDefault();
		event.stopPropagation();
	});

	document.body.append(element);
	place(element, at);
	anchor?.classList.add('menu-open');
	anchor?.setAttribute('aria-expanded', 'true');

	const outside = (event: PointerEvent): void => {
		const target = event.target instanceof Node ? event.target : null;
		// A press on the anchor is left to the anchor's own click, which toggles.
		if (target && (element.contains(target) || anchor?.contains(target))) {
			return;
		}
		close(false);
	};
	const lost = (): void => close(false);
	document.addEventListener('pointerdown', outside, true);
	window.addEventListener('blur', lost);
	window.addEventListener('resize', lost);
	const untrack = trackOverlay(element, () => close(false));

	function close(restoreFocus: boolean): void {
		if (current?.element !== element) {
			return;
		}
		current = undefined;
		untrack();
		document.removeEventListener('pointerdown', outside, true);
		window.removeEventListener('blur', lost);
		window.removeEventListener('resize', lost);
		anchor?.classList.remove('menu-open');
		anchor?.setAttribute('aria-expanded', 'false');
		element.remove();
		if (restoreFocus) {
			(anchor ?? restore)?.focus({ preventScroll: true });
		}
	}

	current = { element, anchor, close };
	if (fromKeyboard) {
		setActive(step(-1, 1));
	} else {
		element.focus({ preventScroll: true });
	}
}

/** Below the anchor, or above it when there is no room; inside the window either way. */
function place(element: HTMLElement, at: Placement): void {
	const margin = 4;
	element.style.maxHeight = `${window.innerHeight - margin * 2}px`;
	const { width, height } = element.getBoundingClientRect();
	let left: number;
	let top: number;
	if ('anchor' in at) {
		const box = at.anchor.getBoundingClientRect();
		const end = at.align === 'end' ? box.right - width : box.left;
		left = end + width > window.innerWidth - margin || end < margin ? (at.align === 'end' ? box.left : box.right - width) : end;
		top = box.bottom + 2;
		if (top + height > window.innerHeight - margin && box.top - height - 2 >= margin) {
			top = box.top - height - 2;
		}
	} else {
		left = at.x + width > window.innerWidth - margin ? at.x - width : at.x;
		top = at.y + height > window.innerHeight - margin ? at.y - height : at.y;
	}
	// CSSOM, not a style attribute: the renderer's CSP refuses inline styles.
	element.style.left = `${Math.max(margin, Math.min(left, window.innerWidth - width - margin))}px`;
	element.style.top = `${Math.max(margin, Math.min(top, window.innerHeight - height - margin))}px`;
}

/** A shortcut as this platform writes it. */
export function keys(mac: string, other: string): string {
	return window.hoverdeck.platform === 'darwin' ? mac : other;
}
