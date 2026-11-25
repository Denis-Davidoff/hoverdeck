// A PDF in Chromium's own viewer: pages, thumbnails, search, zoom, rotation and printing,
// in a frame of the file's `hoverdeck-file:` address. The frame is another origin with no
// preload (the application's bridge is in the top frame only), and the renderer's CSP lets
// it navigate nowhere but that scheme.
import { formatBytes } from './kinds';
import type { Viewer, ViewerHost } from './viewerPanel';

export function createPdfViewer(host: ViewerHost): Viewer {
	const element = document.createElement('div');
	element.className = 'pdf-viewer';
	const frame = document.createElement('iframe');
	frame.className = 'pdf-frame';
	frame.title = host.path.split('/').pop() ?? 'PDF';
	element.append(frame);

	const load = async (): Promise<void> => {
		const url = await host.url();
		if (!url) {
			host.showMessage('This file is gone, or outside the open folder.');
			return;
		}
		frame.src = url;
		try {
			const head = await fetch(url, { method: 'HEAD' });
			host.setStatus([{ text: formatBytes(Number(head.headers.get('content-length')) || 0), title: 'File size' }, { text: 'PDF' }]);
		} catch {
			host.setStatus([{ text: 'PDF' }]);
		}
	};
	void load();
	return {
		element,
		reload: () => void load(),
		focus: () => frame.focus(),
		dispose: () => frame.removeAttribute('src'),
	};
}
