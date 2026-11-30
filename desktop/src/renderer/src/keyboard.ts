// Who has the keyboard. Each browser tab is a view of its own over the window, and macOS gives
// the keys to whichever WebContents has the OS focus: while a page has it, `input.focus()` in this
// document moves the caret here and every key still goes to the page. ⌘T, ⌘L, ⌘P and the rest
// arrive while a page has the keyboard as often as not ("⌘T does not always put the focus in the
// field"), so a field of ours takes the keyboard first (`app:take-keyboard`, main focuses this
// window's own WebContents), and an overlay closed without doing anything gives it back to the
// page main took it from (`app:return-keyboard`).

/** Focuses a field of the workbench, the keyboard with it. */
export function focusField(element: HTMLElement, select = false): void {
	window.hoverdeck.takeKeyboard();
	element.focus();
	if (select && (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement)) {
		element.select();
	}
}

/**
 * Called as an overlay opens: answers how to put the keyboard back when it closes with nothing
 * done — on the element that had it here, and on the page main took it from, if it took it from
 * one (main knows; this document's `hasFocus()` can lag the change by a moment).
 */
export function rememberKeyboard(): () => void {
	const element = document.activeElement instanceof HTMLElement ? document.activeElement : null;
	return () => {
		element?.focus();
		window.hoverdeck.returnKeyboard();
	};
}
