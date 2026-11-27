// The palette's Extensions commands: add one from the Chrome Web Store, manage what is
// installed, look for updates. Main does the work (main/extensions.ts) and asks the native
// questions; this only draws the choices, in the palette's box.
import type { ExtensionInfo } from '../../shared/api';
import { askQuestion } from './palette';
import { notify } from './toasts';

export const webStoreHome = 'https://chromewebstore.google.com/';

type Open = (url: string) => void;

export async function addExtension(open: Open): Promise<void> {
	let error: string | undefined;
	let value = '';
	for (;;) {
		const answer = await askQuestion({
			title: 'Add Extension from the Chrome Web Store',
			placeholder: 'A Chrome Web Store address, or an extension id',
			prompt: 'Paste the address of the extension’s page in the store.',
			value,
			error,
		});
		if (typeof answer !== 'string' || !answer.trim()) {
			return;
		}
		value = answer;
		const result = await window.hoverdeck.extensions.install(answer);
		if (result.ok) {
			await extensionActions(result.extension, open, result.updated ? `Updated to ${result.extension.version}` : 'Added');
			return;
		}
		if (result.cancelled) {
			return;
		}
		error = result.error;
	}
}

export async function manageExtensions(open: Open): Promise<void> {
	const list = await window.hoverdeck.extensions.list();
	const items = [
		...list.map((extension) => ({ label: extension.name, description: `${extension.version}${extension.enabled ? '' : ' · disabled'}${extension.error ? ' · not loaded' : ''}`, detail: extension.description })),
		{ label: 'Add from the Chrome Web Store…', description: '' },
		{ label: 'Open the Chrome Web Store', description: '' },
	];
	const answer = await askQuestion({ title: list.length ? 'Extensions' : 'No extensions installed yet', items });
	const index = Array.isArray(answer) ? answer[0] : undefined;
	if (index === undefined) {
		return;
	}
	if (index === list.length) {
		return addExtension(open);
	}
	if (index === list.length + 1) {
		open(webStoreHome);
		return;
	}
	const extension = list[index];
	if (extension) {
		await extensionActions(extension, open);
	}
}

async function extensionActions(extension: ExtensionInfo, open: Open, heading?: string): Promise<void> {
	const actions: { label: string; description?: string; run: () => Promise<unknown> | void }[] = [];
	if (extension.enabled && extension.loaded && extension.popup) {
		actions.push({ label: 'Open Its Popup in a Tab', description: 'its toolbar button in Chrome', run: () => open(extension.popup!) });
	}
	if (extension.enabled && extension.loaded && extension.options) {
		actions.push({ label: 'Options', run: () => open(extension.options!) });
	}
	actions.push({
		label: extension.enabled ? 'Disable' : 'Enable',
		run: async () => {
			const result = await window.hoverdeck.extensions.setEnabled(extension.id, !extension.enabled);
			if (!result.ok) notify(result.error, { level: 'error' });
			else if (result.extension.error) notify(`“${result.extension.name}” did not load.`, { level: 'error', detail: result.extension.error });
		},
	});
	actions.push({ label: 'Check for Update', run: () => update(extension) });
	actions.push({ label: 'Show in the Chrome Web Store', run: () => open(`${webStoreHome}detail/${extension.id}`) });
	actions.push({ label: 'Remove…', run: () => window.hoverdeck.extensions.remove(extension.id) });
	const title = `${extension.name} ${extension.version}${heading ? ` — ${heading}` : ''}`;
	// What it may do, and why it did not load, as headings the keys pass over.
	const notes = [
		extension.error ? `Not loaded: ${extension.error}` : '',
		extension.unavailable.length ? `Not available in HoverDeck: ${extension.unavailable.join(', ')}` : '',
		...extension.access.map((line) => `It can: ${line}`),
	].filter(Boolean);
	const answer = await askQuestion({
		title,
		items: [...actions.map(({ label, description }) => ({ label, description })), ...notes.map((label) => ({ label, separator: true }))],
	});
	const index = Array.isArray(answer) ? answer[0] : undefined;
	if (index !== undefined && index < actions.length) {
		await actions[index]?.run();
	}
}

async function update(extension: ExtensionInfo): Promise<void> {
	const result = await window.hoverdeck.extensions.install(extension.id);
	if (!result.ok) {
		notify(`Could not update “${extension.name}”.`, { level: 'error', detail: result.error });
	}
}

export async function checkExtensionUpdates(): Promise<void> {
	const { errors } = await window.hoverdeck.extensions.checkUpdates();
	if (errors.length) {
		notify('Some extensions could not be checked for updates.', { level: 'warning', detail: errors.join('\n') });
	}
}
