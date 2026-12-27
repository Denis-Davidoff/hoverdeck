// The page in front, in the window's title bar: back, reload and forward, its address over all
// the room there is, then the ad blocker's shield with the extensions' buttons and the
// application's commands and settings. One for the window, whatever the sidebar shows or whether
// it is shown at all; with a file or a terminal in front it says which.
//
// Everything is changed in place, never rebuilt: a page reports its state many times a second
// (rule #365 of the root CLAUDE.md).
import type { DockviewApi, IDockviewPanel } from 'dockview-core';
import type { BrowserTabState, TabId } from '../../shared/api';
import type { Candidate } from '../../shared/launcherSuggest';
import { attachAddressSuggest, type AddressSuggest } from './addressSuggest';
import { browserPanel, focusPage } from './browserPanel';
import { ExtensionBar } from './extensionBar';
import { codicon } from './iconTab';
import { focusField } from './keyboard';
import { keys, toggleMenu } from './menu';
import { panelKind, panelPath } from './panelKind';
import { terminalPanel } from './terminalPanel';

export interface AddressBarHost {
	/** The dockview of the project in front. */
	readonly api: DockviewApi;
	newBrowserTab(input: string): void;
	addressCandidates(): Candidate[];
	showCommands(): void;
}

function button(icon: string, label: string, className: string): HTMLButtonElement {
	const element = document.createElement('button');
	element.type = 'button';
	element.className = className;
	element.title = label;
	element.setAttribute('aria-label', label);
	element.append(codicon(icon));
	return element;
}

export class AddressBar {
	readonly element = document.createElement('div');
	private readonly back = button('arrow-left', 'Back', 'titlebar-button titlebar-nav');
	private readonly forward = button('arrow-right', 'Forward', 'titlebar-button titlebar-nav');
	private readonly reload = button('refresh', 'Reload', 'titlebar-button titlebar-nav');
	private readonly field = document.createElement('div');
	private readonly text = document.createElement('div');
	private readonly hostText = document.createElement('span');
	private readonly pathText = document.createElement('span');
	private readonly input = document.createElement('input');
	/** A line inside the field, at its end: a bar has no room under it, and over the page it would hide it. */
	private readonly hint = document.createElement('span');
	private readonly zoom = document.createElement('button');
	private readonly copy = button('link', 'Copy address', 'address-field-button');
	private readonly more = button('ellipsis', 'More actions', 'address-field-button');
	private readonly extensions = new ExtensionBar(3, 'titlebar-extensions', 'titlebar-button');
	private readonly suggest: AddressSuggest;
	private editing = false;
	private hintTimer = 0;
	private frame = 0;
	private loadingShown: boolean | undefined;
	private watched: { panel: IDockviewPanel; listener: { dispose(): void } } | undefined;

	constructor(private readonly host: AddressBarHost) {
		this.element.className = 'titlebar-page';
		this.element.setAttribute('role', 'toolbar');
		this.element.setAttribute('aria-label', 'Page');
		const browser = window.hoverdeck.browser;
		this.back.addEventListener('click', () => this.withBrowser((id) => browser.back(id)));
		this.forward.addEventListener('click', () => this.withBrowser((id) => browser.forward(id)));
		this.reload.addEventListener('click', () => this.withBrowser((id, state) => (state?.loading ? browser.stop(id) : browser.reload(id))));

		this.field.className = 'address-field';
		this.field.title = `Address (${keys('⌘L', 'Ctrl+L')})`;
		this.text.className = 'address-field-text';
		this.hostText.className = 'address-field-host';
		this.pathText.className = 'address-field-path';
		this.text.append(this.hostText, this.pathText);
		this.input.className = 'address-field-input';
		this.input.hidden = true;
		this.input.spellcheck = false;
		this.input.placeholder = 'Search or enter an address';
		this.input.setAttribute('aria-label', 'Address');
		this.hint.className = 'address-field-hint';
		this.hint.hidden = true;
		this.hint.setAttribute('role', 'status');
		this.zoom.type = 'button';
		this.zoom.className = 'address-field-zoom';
		this.zoom.hidden = true;
		this.zoom.addEventListener('click', () => this.withBrowser((id) => browser.zoom(id, 'reset')));
		this.copy.addEventListener('click', () => void this.copyAddress());
		this.more.setAttribute('aria-haspopup', 'menu');
		this.more.addEventListener('click', (event) => {
			const front = this.activeBrowser();
			if (front) {
				toggleMenu(this.more, browserPanel(front.id)?.menuEntries() ?? [], 'Browser tab actions', event.detail === 0, 'end');
			}
		});
		this.field.append(this.text, this.input, this.hint, this.zoom, this.copy, this.more);
		this.field.addEventListener('click', (event) => {
			if (!this.editing && !(event.target as HTMLElement).closest('button')) {
				this.focus();
			}
		});
		this.input.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				void this.go(this.input.value);
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.stopEditing(true);
			}
		});
		this.input.addEventListener('input', () => this.say(undefined));
		this.input.addEventListener('blur', () => this.stopEditing(false));
		this.suggest = attachAddressSuggest(this.input, this.field, {
			candidates: () => this.host.addressCandidates(),
			choose: (candidate) => {
				const panel = candidate.kind === 'tab' && candidate.id ? this.host.api.getPanel(candidate.id) : undefined;
				if (panel) {
					this.stopEditing(false);
					panel.api.setActive();
					browser.focus(panel.id);
				} else {
					this.input.value = candidate.url;
					void this.go(candidate.url);
				}
			},
		});

		// The application's commands and settings, not the chat's (the gear among the chat's buttons).
		const commands = button('settings', `Commands and Settings (${keys('⇧⌘P', 'Ctrl+Shift+P')})`, 'titlebar-button titlebar-commands');
		commands.addEventListener('click', () => this.host.showCommands());

		this.element.append(this.back, this.reload, this.forward, this.field, this.extensions.element, commands);
		browser.onState(() => this.schedule());
		this.schedule();
	}

	/** Listens to a project's workbench; only the one in front (`host.api`) is drawn. */
	bind(api: DockviewApi): void {
		api.onDidActivePanelChange(() => {
			if (api === this.host.api) {
				this.schedule();
			}
		});
	}

	schedule(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.render();
			});
		}
	}

	focus(): void {
		const url = this.activeBrowser()?.state?.url;
		this.say(undefined);
		this.editing = true;
		this.field.classList.add('editing');
		this.text.hidden = true;
		this.input.hidden = false;
		this.input.value = url && url !== 'about:blank' ? url : '';
		focusField(this.input, true);
	}

	/** A refusal stays until the next edit, a confirmation goes by itself. */
	say(text: string | undefined, kind: 'error' | 'info' = 'info'): void {
		clearTimeout(this.hintTimer);
		this.hint.hidden = !text;
		this.hint.textContent = text ?? '';
		this.hint.title = text ?? '';
		this.hint.classList.toggle('error', kind === 'error');
		if (text && kind === 'info') {
			this.hintTimer = window.setTimeout(() => this.say(undefined), 2500);
		}
	}

	/** `leaving`: the tab was just sent to an address, so its page gets the keyboard. */
	private stopEditing(refocusPage: boolean, leaving = false): void {
		if (!this.editing) {
			return;
		}
		this.editing = false;
		this.say(undefined);
		this.suggest.close();
		this.field.classList.remove('editing');
		this.text.hidden = false;
		this.input.hidden = true;
		this.render();
		const front = this.activeBrowser();
		if (refocusPage && front) {
			focusPage(front.id, leaving);
		}
	}

	private async go(input: string): Promise<void> {
		const text = input.trim();
		if (!text) {
			return;
		}
		const front = this.activeBrowser();
		if (!front) {
			this.stopEditing(false);
			this.host.newBrowserTab(text);
			return;
		}
		const error = await window.hoverdeck.browser.navigate(front.id, text);
		if (error) {
			this.say(error, 'error');
			return;
		}
		this.stopEditing(true, true);
	}

	private async copyAddress(): Promise<void> {
		const front = this.activeBrowser();
		if (front) {
			await browserPanel(front.id)?.copyAddress();
			return;
		}
		const panelId = this.host.api.activePanel?.id ?? '';
		if (panelKind(panelId) === 'file') {
			const absolute = await window.hoverdeck.workspace.absolute(panelPath(panelId));
			if (absolute) {
				window.hoverdeck.clipboard.writeText(absolute);
				this.say('Path copied.');
			}
		}
	}

	private render(): void {
		const panel = this.host.api.activePanel;
		if (this.watched?.panel !== panel) {
			this.watched?.listener.dispose();
			this.watched = panel ? { panel, listener: panel.api.onDidTitleChange(() => this.schedule()) } : undefined;
		}
		const front = this.activeBrowser();
		const state = front?.state;
		this.back.disabled = !state?.canGoBack;
		this.forward.disabled = !state?.canGoForward;
		this.reload.disabled = !front;
		const loading = !!state?.loading;
		if (loading !== this.loadingShown) {
			this.loadingShown = loading;
			this.reload.replaceChildren(codicon(loading ? 'close' : 'refresh'));
			this.reload.title = loading ? 'Stop' : 'Reload';
			this.reload.setAttribute('aria-label', this.reload.title);
		}
		this.extensions.setTab(front?.id);
		if (!this.editing) {
			this.renderField(panel, front);
		}
	}

	private renderField(panel: IDockviewPanel | undefined, front: { state: BrowserTabState | undefined } | undefined): void {
		const kind = panel ? panelKind(panel.id) : undefined;
		const url = front?.state?.url && front.state.url !== 'about:blank' ? front.state.url : '';
		let main = '';
		let rest = '';
		if (url) {
			try {
				const parsed = new URL(url);
				main = parsed.host.replace(/^www\./, '') || url;
				rest = parsed.host && (parsed.pathname.length > 1 || parsed.search || parsed.hash) ? `${parsed.pathname}${parsed.search}${parsed.hash}` : '';
			} catch {
				main = url;
			}
		} else if (panel && kind === 'file') {
			main = panelPath(panel.id);
		} else if (panel && kind === 'terminal') {
			main = 'Terminal';
			rest = terminalPanel(panel.id)?.cwd ?? '';
		} else if (panel && kind === 'other') {
			main = panel.api.title ?? '';
		}
		this.field.classList.toggle('placeholder', !main);
		this.field.classList.toggle('spaced', kind === 'terminal');
		const shown = main || 'Search or enter an address';
		if (this.hostText.textContent !== shown) {
			this.hostText.textContent = shown;
		}
		if (this.pathText.textContent !== rest) {
			this.pathText.textContent = rest;
		}
		const zoom = front?.state?.zoom ?? 100;
		this.zoom.hidden = zoom === 100;
		this.zoom.textContent = `${zoom}%`;
		this.zoom.title = `Zoom ${zoom}%. Click to reset`;
		this.copy.hidden = !url && kind !== 'file';
		this.copy.title = kind === 'file' ? 'Copy path' : 'Copy address';
		this.copy.setAttribute('aria-label', this.copy.title);
		this.more.hidden = !front;
	}

	private activeBrowser(): { id: TabId; state: BrowserTabState | undefined } | undefined {
		const id = this.host.api.activePanel?.id;
		const panel = id ? browserPanel(id) : undefined;
		return panel ? { id: panel.id, state: panel.tabState } : undefined;
	}

	private withBrowser(run: (id: TabId, state: BrowserTabState | undefined) => void): void {
		const front = this.activeBrowser();
		if (front) {
			run(front.id, front.state);
		}
	}
}
