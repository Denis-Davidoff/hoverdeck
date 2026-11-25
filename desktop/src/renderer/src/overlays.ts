// HTML drawn over browser tabs: menus, notifications. A page is a native view laid over the
// window, so nothing in this document can be drawn above it. Whatever an overlay covers is
// therefore swapped for a picture of itself while the overlay is open, the way VS Code's
// browser does it, and only the tabs it actually covers: a menu over the left group leaves
// a page in the right one running.
import type { TabId } from '../../shared/api';
import { browserAreas, showObscured } from './browserPanel';

interface Overlay {
	readonly element: HTMLElement;
	/** Called when the user clicks the picture of a page this overlay covers. */
	readonly dismiss?: () => void;
}

const overlays = new Set<Overlay>();
const observer = new ResizeObserver(() => scheduleObscure());
let frame = 0;
/** The set main has been told, and the set wanted now; one request in flight at a time. */
let applied = new Set<TabId>();
let wanted = new Set<TabId>();
let syncing = false;

/** An element drawn over the workbench; the returned function stops tracking it. */
export function trackOverlay(element: HTMLElement, dismiss?: () => void): () => void {
	const overlay: Overlay = { element, dismiss };
	overlays.add(overlay);
	observer.observe(element);
	scheduleObscure();
	return () => {
		if (overlays.delete(overlay)) {
			observer.unobserve(element);
			scheduleObscure();
		}
	};
}

/** Work out which tabs are covered, once per frame: on any overlay or layout change. */
export function scheduleObscure(): void {
	if (frame) {
		return;
	}
	frame = requestAnimationFrame(() => {
		frame = 0;
		wanted = coveredTabs();
		void sync();
	});
}

export function isObscured(id: TabId): boolean {
	return applied.has(id);
}

function boxes(): Array<{ overlay: Overlay; box: DOMRect }> {
	return [...overlays]
		.filter((overlay) => overlay.element.isConnected)
		.map((overlay) => ({ overlay, box: overlay.element.getBoundingClientRect() }))
		.filter(({ box }) => box.width > 0 && box.height > 0);
}

function intersects(a: DOMRect, b: DOMRect): boolean {
	return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

function coveredTabs(): Set<TabId> {
	const covered = new Set<TabId>();
	const drawn = boxes();
	if (!drawn.length) {
		return covered;
	}
	for (const area of browserAreas()) {
		if (area.rects.some((rect) => drawn.some(({ box }) => intersects(rect, box)))) {
			covered.add(area.id);
		}
	}
	return covered;
}

function same(a: ReadonlySet<TabId>, b: ReadonlySet<TabId>): boolean {
	return a.size === b.size && [...a].every((id) => b.has(id));
}

async function sync(): Promise<void> {
	if (syncing) {
		return;
	}
	syncing = true;
	try {
		while (!same(wanted, applied)) {
			const target = wanted;
			const shots = await window.hoverdeck.browser.obscure([...target]);
			applied = target;
			showObscured(target, shots);
		}
	} finally {
		syncing = false;
	}
}

// A click on the picture of a covered page closes what covers it, so the page comes back.
// The click itself is not the page's: the page was not there to receive it.
document.addEventListener('pointerdown', (event) => {
	const target = event.target instanceof Element ? event.target : null;
	const panel = target?.closest<HTMLElement>('.browser[data-tab]');
	const id = panel?.dataset.tab;
	if (!id || !applied.has(id) || !target?.closest('.browser-stage, .browser-devtools-stage')) {
		return;
	}
	const area = browserAreas().find((a) => a.id === id);
	for (const { overlay, box } of boxes()) {
		if (overlay.dismiss && area?.rects.some((rect) => intersects(rect, box))) {
			overlay.dismiss();
		}
	}
}, true);
