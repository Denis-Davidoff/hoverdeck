import type { ITabRenderer, PanelUpdateEvent, TabPartInitParameters } from 'dockview-core';
import { fileIconElement, fileIconPrefix } from './fileIcons';

/** What a panel may tell its tab through `api.updateParameters`. */
export interface TabParams {
	/** A codicon name, a `data:` URL (a page's favicon), or `file-icon:<id>` (`fileIconParam`). */
	readonly icon?: string;
	readonly busy?: boolean;
	/** The tab asks the user something. */
	readonly attention?: boolean;
	/** Unsaved changes: a dot where the close button is, the button on hover (as in VS Code). */
	readonly dirty?: boolean;
}

/**
 * Who closes a tab from its × or a middle click: the workbench, which asks first about
 * unsaved changes. Without one the tab just closes.
 */
let closeHandler: ((panelId: string) => void) | undefined;
export function setCloseHandler(handler: (panelId: string) => void): void {
	closeHandler = handler;
}

/** Who answers a right click on a tab: set once by the workbench. */
let tabMenu: ((panelId: string, event: MouseEvent) => void) | undefined;
export function setTabMenu(handler: (panelId: string, event: MouseEvent) => void): void {
	tabMenu = handler;
}

/**
 * dockview's default tab with an icon in front: same class names, so its stylesheet still
 * applies. The close button is a codicon, since dockview does not export its own.
 */
export class IconTab implements ITabRenderer {
	readonly element = document.createElement('div');
	private readonly iconSlot = document.createElement('span');
	private readonly content = document.createElement('div');
	private readonly action = document.createElement('div');
	private readonly disposers: Array<() => void> = [];
	private icon: string | undefined;
	private busy = false;
	private attention = false;
	private dirty = false;

	constructor() {
		this.element.className = 'dv-default-tab icon-tab';
		this.iconSlot.className = 'icon-tab-icon';
		this.content.className = 'dv-default-tab-content';
		this.action.className = 'dv-default-tab-action';
		this.action.setAttribute('role', 'button');
		this.action.setAttribute('tabindex', '-1');
		const close = document.createElement('span');
		close.className = 'codicon codicon-close icon-tab-close';
		close.setAttribute('aria-hidden', 'true');
		const dot = document.createElement('span');
		dot.className = 'codicon codicon-circle-filled icon-tab-dirty';
		dot.setAttribute('aria-hidden', 'true');
		this.action.append(close, dot);
		this.element.append(this.iconSlot, this.content, this.action);
	}

	init(params: TabPartInitParameters): void {
		this.content.textContent = params.title;
		this.apply(params.params as TabParams);
		const title = params.api.onDidTitleChange((event) => {
			this.content.textContent = event.title;
			this.element.title = event.title;
		});
		this.disposers.push(() => title.dispose());
		this.element.title = params.title;
		this.action.addEventListener('pointerdown', (event) => event.preventDefault());
		const close = (): void => (closeHandler ? closeHandler(params.api.id) : params.api.close());
		this.action.addEventListener('click', (event) => {
			event.preventDefault();
			close();
		});
		this.element.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			tabMenu?.(params.api.id, event);
		});
		// Middle click closes, as in every browser.
		this.element.addEventListener('auxclick', (event) => {
			if (event.button === 1) {
				event.preventDefault();
				close();
			}
		});
	}

	update(event: PanelUpdateEvent): void {
		this.apply(event.params as TabParams);
	}

	private apply(params: TabParams | undefined): void {
		if (!params) {
			return;
		}
		if (params.dirty !== undefined && params.dirty !== this.dirty) {
			this.dirty = params.dirty;
			this.element.classList.toggle('dirty', params.dirty);
			this.action.title = params.dirty ? 'Unsaved changes' : '';
		}
		if (params.attention !== undefined && params.attention !== this.attention) {
			this.attention = params.attention;
			this.element.classList.toggle('attention', params.attention);
		}
		const icon = params.icon ?? this.icon;
		const busy = params.busy ?? this.busy;
		if (icon === this.icon && busy === this.busy) {
			return;
		}
		this.icon = icon;
		this.busy = busy;
		this.iconSlot.replaceChildren();
		if (busy) {
			this.iconSlot.append(codicon('loading', 'codicon-modifier-spin'));
		} else if (icon?.startsWith('data:image/')) {
			const img = document.createElement('img');
			img.src = icon;
			img.alt = '';
			this.iconSlot.append(img);
		} else if (icon?.startsWith(fileIconPrefix)) {
			this.iconSlot.append(fileIconElement(icon.slice(fileIconPrefix.length)));
		} else if (icon) {
			this.iconSlot.append(codicon(icon));
		}
	}

	dispose(): void {
		for (const dispose of this.disposers.splice(0)) {
			dispose();
		}
	}
}

export function codicon(name: string, ...extra: string[]): HTMLElement {
	const span = document.createElement('span');
	span.className = ['codicon', `codicon-${name}`, ...extra].join(' ');
	span.setAttribute('aria-hidden', 'true');
	return span;
}
