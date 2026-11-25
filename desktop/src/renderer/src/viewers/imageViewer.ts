// A picture: fitted to the tab, zoomed with ⌘/Ctrl and the wheel or a pinch, a click zooming
// in and ⌥/Alt-click out, dragged to pan, `+` `-` `0` `1` from the keyboard. SVG is drawn
// through `<img>`, where its script never runs.
import type { MenuEntry } from '../menu';
import { toggleMenu } from '../menu';
import { formatBytes } from './kinds';
import type { Viewer, ViewerHost } from './viewerPanel';

const levels = [0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
const minScale = levels[0]!;
const maxScale = levels[levels.length - 1]!;

export function createImageViewer(host: ViewerHost): Viewer {
	const element = document.createElement('div');
	element.className = 'image-viewer';
	element.tabIndex = 0;
	element.setAttribute('role', 'img');
	element.setAttribute('aria-label', host.path.split('/').pop() ?? host.path);
	const stage = document.createElement('div');
	stage.className = 'image-stage';
	const img = document.createElement('img');
	img.className = 'image-picture';
	img.alt = '';
	img.draggable = false;
	stage.append(img);
	element.append(stage);

	/** `undefined` while the picture is fitted to the tab. */
	let scale: number | undefined;
	let size: number | undefined;
	let loaded = false;

	const fitScale = (): number => {
		const width = img.naturalWidth || 1;
		const height = img.naturalHeight || 1;
		const room = Math.min((element.clientWidth - 16) / width, (element.clientHeight - 16) / height);
		return Math.max(minScale, Math.min(1, room));
	};
	const current = (): number => scale ?? fitScale();

	const apply = (): void => {
		if (!loaded) {
			return;
		}
		const s = current();
		img.style.width = `${Math.max(1, Math.round(img.naturalWidth * s))}px`;
		img.style.height = `${Math.max(1, Math.round(img.naturalHeight * s))}px`;
		element.classList.toggle('pixelated', s >= 3);
		element.classList.toggle('zoomable', s < maxScale);
		renderStatus();
	};

	/** Changes the zoom keeping the picture's point under (x, y) where it is. */
	const zoomTo = (next: number | undefined, x = element.clientWidth / 2, y = element.clientHeight / 2): void => {
		const before = current();
		const rect = img.getBoundingClientRect();
		const box = element.getBoundingClientRect();
		const px = (x + box.left - rect.left) / before;
		const py = (y + box.top - rect.top) / before;
		scale = next === undefined ? undefined : Math.min(maxScale, Math.max(minScale, next));
		apply();
		const after = current();
		const moved = img.getBoundingClientRect();
		element.scrollLeft += moved.left - box.left + px * after - x;
		element.scrollTop += moved.top - box.top + py * after - y;
	};
	const step = (direction: 1 | -1, x?: number, y?: number): void => {
		const s = current();
		const next = direction > 0 ? levels.find((l) => l > s + 1e-6) : [...levels].reverse().find((l) => l < s - 1e-6);
		if (next !== undefined) {
			zoomTo(next, x, y);
		}
	};

	const renderStatus = (): void => {
		host.setStatus([
			{ text: loaded ? `${img.naturalWidth}×${img.naturalHeight}` : '', title: 'Image size in pixels' },
			{ text: size !== undefined ? formatBytes(size) : '', title: 'File size' },
			{ text: loaded ? (scale === undefined ? `Fit (${Math.round(current() * 100)}%)` : `${Math.round(current() * 100)}%`) : '', title: 'Zoom', run: (anchor) => toggleMenu(anchor, zoomEntries(), 'Zoom', false, 'end') },
		]);
	};
	const zoomEntries = (): MenuEntry[] => [
		{ label: 'Fit to Window', checked: scale === undefined, run: () => zoomTo(undefined) },
		'separator',
		...[0.25, 0.5, 1, 2, 4, 8].map((level) => ({ label: `${level * 100}%`, checked: scale === level, run: () => zoomTo(level) })),
	];

	const load = async (): Promise<void> => {
		const url = await host.url();
		if (!url) {
			host.showMessage('This file is gone, or outside the open folder.');
			return;
		}
		img.src = url;
		try {
			const head = await fetch(url, { method: 'HEAD' });
			const length = Number(head.headers.get('content-length'));
			size = Number.isFinite(length) ? length : undefined;
		} catch {
			size = undefined;
		}
		renderStatus();
	};
	img.addEventListener('load', () => {
		loaded = true;
		apply();
	});
	img.addEventListener('error', () => {
		if (!loaded) {
			host.showMessage('This picture could not be decoded.');
		}
	});

	// A click zooms; a drag pans. Told apart by how far the pointer went.
	let drag: { x: number; y: number; left: number; top: number; moved: boolean } | undefined;
	element.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) {
			return;
		}
		drag = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop, moved: false };
		element.setPointerCapture(event.pointerId);
	});
	element.addEventListener('pointermove', (event) => {
		if (!drag) {
			return;
		}
		const dx = event.clientX - drag.x;
		const dy = event.clientY - drag.y;
		if (!drag.moved && Math.hypot(dx, dy) < 4) {
			return;
		}
		drag.moved = true;
		element.classList.add('panning');
		element.scrollLeft = drag.left - dx;
		element.scrollTop = drag.top - dy;
	});
	element.addEventListener('pointerup', (event) => {
		const was = drag;
		drag = undefined;
		element.classList.remove('panning');
		if (was && !was.moved && loaded) {
			const box = element.getBoundingClientRect();
			step(event.altKey ? -1 : 1, event.clientX - box.left, event.clientY - box.top);
		}
	});
	element.addEventListener('pointercancel', () => {
		drag = undefined;
		element.classList.remove('panning');
	});
	// A pinch arrives as a wheel with Ctrl held, on every platform.
	element.addEventListener(
		'wheel',
		(event) => {
			if (!(event.ctrlKey || event.metaKey) || !loaded) {
				return;
			}
			event.preventDefault();
			const box = element.getBoundingClientRect();
			zoomTo(current() * Math.exp(-event.deltaY * 0.01), event.clientX - box.left, event.clientY - box.top);
		},
		{ passive: false },
	);
	element.addEventListener('keydown', (event) => {
		if (event.metaKey || event.ctrlKey || event.altKey) {
			return;
		}
		if (event.key === '+' || event.key === '=') {
			step(1);
		} else if (event.key === '-' || event.key === '_') {
			step(-1);
		} else if (event.key === '0') {
			zoomTo(undefined);
		} else if (event.key === '1') {
			zoomTo(1);
		} else {
			return;
		}
		event.preventDefault();
	});
	const resize = new ResizeObserver(() => {
		if (scale === undefined) {
			apply();
		}
	});
	resize.observe(element);

	void load();
	return {
		element,
		reload: () => void load(),
		focus: () => element.focus({ preventScroll: true }),
		actions: () => zoomEntries(),
		dispose: () => resize.disconnect(),
	};
}
