// The downloads strip at the foot of the window. It takes its own row below the workbench,
// so nothing is drawn over a page's view.
import type { DownloadState } from '../../shared/api';
import { codicon } from './iconTab';

function size(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	const units = ['KB', 'MB', 'GB'];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function status(download: DownloadState): string {
	switch (download.state) {
		case 'completed':
			return size(download.received);
		case 'cancelled':
			return 'Cancelled';
		case 'interrupted':
			return 'Failed';
		case 'paused':
			return 'Paused';
		default:
			return download.total ? `${size(download.received)} of ${size(download.total)}` : size(download.received);
	}
}

interface Row {
	readonly element: HTMLElement;
	readonly name: HTMLElement;
	readonly status: HTMLElement;
	readonly bar: HTMLElement;
	readonly actions: HTMLElement;
	shownState?: DownloadState['state'];
}

export function installDownloads(host: HTMLElement): void {
	const strip = document.createElement('div');
	strip.className = 'downloads';
	strip.hidden = true;
	const list = document.createElement('div');
	list.className = 'downloads-list';
	const clear = document.createElement('button');
	clear.className = 'group-action';
	clear.title = 'Close the downloads bar';
	clear.setAttribute('aria-label', clear.title);
	clear.append(codicon('close'));
	strip.append(list, clear);
	host.append(strip);

	const rows = new Map<string, Row>();
	const remove = (id: string): void => {
		rows.get(id)?.element.remove();
		rows.delete(id);
		strip.hidden = rows.size === 0;
		window.dispatchEvent(new Event('resize'));
	};
	clear.addEventListener('click', () => {
		for (const id of [...rows.keys()]) {
			window.hoverdeck.browser.download(id, 'dismiss');
			remove(id);
		}
	});

	const action = (label: string, icon: string, run: () => void): HTMLButtonElement => {
		const button = document.createElement('button');
		button.className = 'group-action';
		button.title = label;
		button.setAttribute('aria-label', label);
		button.append(codicon(icon));
		button.addEventListener('click', run);
		return button;
	};

	window.hoverdeck.browser.onDownload((download) => {
		let row = rows.get(download.id);
		if (!row) {
			const element = document.createElement('div');
			element.className = 'download';
			const text = document.createElement('div');
			text.className = 'download-text';
			const name = document.createElement('span');
			name.className = 'download-name';
			const statusText = document.createElement('span');
			statusText.className = 'download-status';
			const bar = document.createElement('div');
			bar.className = 'download-bar';
			const actions = document.createElement('div');
			actions.className = 'download-actions';
			text.append(name, statusText);
			element.append(codicon('file'), text, actions, bar);
			row = { element, name, status: statusText, bar, actions };
			rows.set(download.id, row);
			list.prepend(element);
			if (strip.hidden) {
				strip.hidden = false;
				// The workbench got shorter: every page's view has to move.
				window.dispatchEvent(new Event('resize'));
			}
		}
		row.name.textContent = download.filename;
		row.name.title = download.filename;
		row.status.textContent = status(download);
		const share = download.total ? Math.min(1, download.received / download.total) : 0;
		row.bar.style.setProperty('--progress', String(download.state === 'completed' ? 1 : share));
		row.element.classList.toggle('done', download.state === 'completed');
		row.element.classList.toggle('failed', download.state === 'cancelled' || download.state === 'interrupted');
		// The buttons are rebuilt only when the state changes, so a click is not lost.
		if (row.shownState !== download.state) {
			row.shownState = download.state;
			const id = download.id;
			if (download.state === 'progressing' || download.state === 'paused') {
				row.actions.replaceChildren(action('Cancel', 'close', () => window.hoverdeck.browser.download(id, 'cancel')));
			} else if (download.state === 'completed') {
				row.actions.replaceChildren(
					action('Open', 'go-to-file', () => window.hoverdeck.browser.download(id, 'open')),
					action('Show in folder', 'folder-opened', () => window.hoverdeck.browser.download(id, 'show')),
					action('Remove from list', 'close', () => {
						window.hoverdeck.browser.download(id, 'dismiss');
						remove(id);
					}),
				);
			} else {
				row.actions.replaceChildren(action('Remove from list', 'close', () => {
					window.hoverdeck.browser.download(id, 'dismiss');
					remove(id);
				}));
			}
		}
	});
}
