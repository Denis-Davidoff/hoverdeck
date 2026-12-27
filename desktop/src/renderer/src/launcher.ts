// The New Tab box: ⌘T, the sidebar's New Tab and the palette's "New Tab" open it in the middle of
// the window — the address field and its suggestions (addressBox.ts). Enter opens a tab with
// what is chosen; Escape or a click outside opens nothing. It is an overlay (overlays.ts): the pages
// it covers are pictures while it is open. An empty tab has the same box in its page (startPage.ts).
import { createAddressBox, type AddressSource } from './addressBox';
import { focusField, rememberKeyboard } from './keyboard';
import { trackOverlay } from './overlays';

let open: { close: (restore: boolean) => void } | undefined;

export function isLauncherOpen(): boolean {
	return !!open;
}

export function showLauncher(src: AddressSource): void {
	if (open) {
		return;
	}
	const restore = rememberKeyboard();
	const box = document.createElement('div');
	box.className = 'launcher';
	box.setAttribute('role', 'dialog');
	box.setAttribute('aria-label', 'New tab');
	const { field, input, list, refresh } = createAddressBox(src, {
		inputClass: 'launcher-input',
		chosen: () => close(false),
		// Nothing typed: an empty tab, as ⌘T always gave.
		empty: () => {
			close(false);
			src.open('');
		},
		escape: () => close(true),
	});
	box.append(field, list);
	document.body.append(box);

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
			restore();
		}
	}

	open = { close };
	focusField(input);
	refresh();
}
