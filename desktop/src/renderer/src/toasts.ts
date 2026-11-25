// Notifications at the bottom right. Each one covering a page hides that page behind a
// picture while it is up (see overlays.ts), so they are for what needs the user: a refusal,
// a failure, a decision. A confirmation ("copied") goes in the place the action was taken.
import { codicon } from './iconTab';
import { trackOverlay } from './overlays';

export type ToastLevel = 'info' | 'warning' | 'error';

export interface ToastOptions {
	readonly level?: ToastLevel;
	readonly detail?: string;
	readonly actions?: readonly { readonly label: string; readonly run: () => void }[];
	/** Milliseconds; an info notice goes after 6 s by default, a warning or error stays. */
	readonly timeout?: number;
	/** Called once when it goes, however it goes. */
	readonly onClose?: () => void;
}

const maxShown = 3;
let host: HTMLElement | undefined;
const shown: Array<() => void> = [];

function container(): HTMLElement {
	if (!host) {
		host = document.createElement('div');
		host.className = 'toasts';
		host.setAttribute('aria-live', 'polite');
		document.body.append(host);
	}
	return host;
}

/** Shows a notification; the returned function closes it. Text is drawn as text. */
export function notify(message: string, options: ToastOptions = {}): () => void {
	const level = options.level ?? 'info';
	const toast = document.createElement('div');
	toast.className = `toast toast-${level}`;
	toast.setAttribute('role', level === 'info' ? 'status' : 'alert');
	const body = document.createElement('div');
	body.className = 'toast-body';
	const text = document.createElement('div');
	text.className = 'toast-text';
	text.textContent = message;
	body.append(text);
	if (options.detail) {
		const detail = document.createElement('div');
		detail.className = 'toast-detail';
		detail.textContent = options.detail;
		body.append(detail);
	}
	const actions = document.createElement('div');
	actions.className = 'toast-actions';
	for (const action of options.actions ?? []) {
		const button = document.createElement('button');
		button.className = 'primary-button';
		button.textContent = action.label;
		button.addEventListener('click', () => {
			close();
			action.run();
		});
		actions.append(button);
	}
	const dismiss = document.createElement('button');
	dismiss.className = 'toast-close';
	dismiss.title = 'Close';
	dismiss.setAttribute('aria-label', 'Close notification');
	dismiss.append(codicon('close'));
	dismiss.addEventListener('click', () => close());
	toast.append(codicon(level === 'error' ? 'error' : level === 'warning' ? 'warning' : 'info'), body, actions, dismiss);
	container().append(toast);

	let closed = false;
	let timer = 0;
	const untrack = trackOverlay(toast, () => close());
	function close(): void {
		if (closed) {
			return;
		}
		closed = true;
		clearTimeout(timer);
		untrack();
		toast.remove();
		shown.splice(shown.indexOf(close), 1);
		options.onClose?.();
	}
	shown.push(close);
	while (shown.length > maxShown) {
		shown[0]();
	}

	const timeout = options.timeout ?? (level === 'info' ? 6000 : 0);
	if (timeout > 0) {
		const arm = (): void => {
			clearTimeout(timer);
			timer = window.setTimeout(close, timeout);
		};
		// Not while the pointer or the keyboard is on it: it is being read.
		toast.addEventListener('pointerenter', () => clearTimeout(timer));
		toast.addEventListener('pointerleave', arm);
		toast.addEventListener('focusin', () => clearTimeout(timer));
		toast.addEventListener('focusout', arm);
		arm();
	}
	return close;
}
