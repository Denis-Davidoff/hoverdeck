// The mini window's bar (main/miniWindow.ts): back, forward, reload, the address, and "Open as
// Tab". The page itself is a view under this bar, laid out by main; the bar is the window's
// handle, dragged by any part that is not a control.
import '@vscode/codicons/dist/codicon.css';
import './mini.css';
import type { MiniApi, MiniState } from '../../shared/api';

declare global {
	interface Window {
		readonly hoverdeckMini: MiniApi;
	}
}

const mini = window.hoverdeckMini;
document.body.classList.add(`platform-${mini.platform}`);

function icon(name: string): HTMLElement {
	const element = document.createElement('span');
	element.className = `codicon codicon-${name}`;
	element.setAttribute('aria-hidden', 'true');
	return element;
}

function button(name: string, label: string, run: () => void, className = ''): HTMLButtonElement {
	const element = document.createElement('button');
	element.className = `mini-button ${className}`.trim();
	element.title = label;
	element.setAttribute('aria-label', label);
	element.append(icon(name));
	element.addEventListener('click', run);
	return element;
}

const bar = document.querySelector<HTMLElement>('.mini-bar')!;
const back = button('arrow-left', 'Back', () => mini.act('back'));
const forward = button('arrow-right', 'Forward', () => mini.act('forward'));
const reload = button('refresh', 'Reload', () => mini.act(state?.loading ? 'stop' : 'reload'));
const address = document.createElement('input');
address.className = 'mini-address';
address.type = 'text';
address.spellcheck = false;
address.autocomplete = 'off';
address.setAttribute('aria-label', 'Address');
address.placeholder = 'Search or enter an address';
const toTab = document.createElement('button');
toTab.className = 'mini-to-tab';
toTab.title = 'Open as Tab';
toTab.append(icon('link-external'), 'Open as Tab');
toTab.addEventListener('click', () => mini.act('toTab'));
bar.append(back, forward, reload, address, toTab);

let state: MiniState | undefined;
let editing = false;

address.addEventListener('focus', () => {
	editing = true;
	address.select();
});
address.addEventListener('blur', () => {
	editing = false;
	address.value = state?.url ?? '';
});
address.addEventListener('keydown', (event) => {
	if (event.key === 'Enter' && address.value.trim()) {
		event.preventDefault();
		mini.navigate(address.value.trim());
		editing = false;
		mini.act('focusPage');
	} else if (event.key === 'Escape') {
		event.preventDefault();
		address.value = state?.url ?? '';
		mini.act('focusPage');
	}
});

mini.onState((next) => {
	state = next;
	back.disabled = !next.canGoBack;
	forward.disabled = !next.canGoForward;
	const spin = reload.querySelector('.codicon')!;
	spin.className = `codicon codicon-${next.loading ? 'close' : 'refresh'}`;
	reload.title = next.loading ? 'Stop' : 'Reload';
	reload.setAttribute('aria-label', reload.title);
	if (!editing) {
		address.value = next.url === 'about:blank' ? '' : next.url;
	}
});

// ⌘L takes the address, as in the main window: from the menu while the page has the keyboard,
// from this listener while the bar has it.
mini.onFocusAddress(() => address.focus());
window.addEventListener('keydown', (event) => {
	if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'l') {
		event.preventDefault();
		address.focus();
	}
});
