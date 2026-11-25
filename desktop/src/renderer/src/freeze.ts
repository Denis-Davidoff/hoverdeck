// Hiding every page's native view behind a picture of it, while something HTML has to take
// the pointer over the area the views cover: a tab or group being dragged, a DevTools
// splitter being moved. Pointer and drag events over a native view go to the page, never
// to the workbench. Counted, so two holds at once release only when both have ended.
import { relayoutBrowsers, showFrozen } from './browserPanel';

let holds = 0;
let generation = 0;

export function freezeViews(): void {
	holds++;
	if (holds > 1) {
		return;
	}
	const mine = ++generation;
	void window.hoverdeck.browser.freeze().then((shots) => {
		if (holds > 0 && mine === generation) {
			showFrozen(shots);
		}
	});
}

export function thawViews(): void {
	if (holds === 0) {
		return;
	}
	holds--;
	if (holds > 0) {
		return;
	}
	generation++;
	showFrozen(undefined);
	window.hoverdeck.browser.thaw();
	relayoutBrowsers();
}
