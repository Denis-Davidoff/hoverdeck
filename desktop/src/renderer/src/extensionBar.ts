// Chrome extensions' toolbar buttons (`chrome.action`), for the browser tab in front: in the
// sidebar's top row and in a page's own address bar. A few buttons, then a puzzle button with
// all of them, as Chrome's extensions menu. Main keeps each button's state per tab
// (main/extensionApi.ts) and opens the popup, a native window over the page.
//
// The built-in ad blocker's shield (adblockShield.ts) stands first, whether or not any
// extension is installed.
//
// Buttons are kept and updated in place, never rebuilt (rule #365 of the root CLAUDE.md: a
// press and release that straddle a rebuild lose the click).
import type { ExtensionButton, Rect, TabId } from '../../shared/api';
import { AdblockShield } from './adblockShield';
import { codicon } from './iconTab';
import { openMenu, type MenuEntry } from './menu';

const bars = new Set<ExtensionBar>();
let buttonsByTab = new Map<string, Promise<ExtensionButton[]>>();

window.hoverdeck.extensions.onToolbarChanged(() => {
	buttonsByTab = new Map();
	for (const bar of bars) bar.refresh();
});
window.hoverdeck.extensions.onChanged(() => {
	buttonsByTab = new Map();
	for (const bar of bars) bar.refresh();
});

function buttonsFor(tabId: TabId | undefined): Promise<ExtensionButton[]> {
	const key = tabId ?? '';
	let answer = buttonsByTab.get(key);
	if (!answer) {
		answer = window.hoverdeck.extensions.toolbar(tabId).catch(() => []);
		buttonsByTab.set(key, answer);
	}
	return answer;
}

function rectOf(element: HTMLElement): Rect {
	const r = element.getBoundingClientRect();
	return { x: r.left, y: r.top, width: r.width, height: r.height };
}

export class ExtensionBar {
	readonly element = document.createElement('div');
	private readonly more = document.createElement('button');
	private readonly buttons = new Map<string, { element: HTMLButtonElement; image: HTMLImageElement; letter: HTMLSpanElement; badge: HTMLSpanElement }>();
	private readonly shield: AdblockShield;
	private latest: ExtensionButton[] = [];
	private tabId: TabId | undefined;
	private generation = 0;

	/** `shown` is how many buttons stand before the puzzle button. */
	constructor(private readonly shown: number, className: string, private readonly buttonClass: string) {
		this.element.className = `extension-bar ${className}`;
		this.element.setAttribute('role', 'group');
		this.element.setAttribute('aria-label', 'Extensions');
		this.more.className = `${buttonClass} extension-more`;
		this.more.type = 'button';
		this.more.title = 'Extensions';
		this.more.setAttribute('aria-label', 'Extensions');
		this.more.setAttribute('aria-haspopup', 'menu');
		this.more.append(codicon('extensions'));
		this.more.addEventListener('click', (event) => this.openAll(event.detail === 0));
		this.shield = new AdblockShield(buttonClass, () => this.updateHidden());
		this.element.append(this.shield.element, this.more);
		this.element.hidden = true;
		bars.add(this);
	}

	dispose(): void {
		bars.delete(this);
		this.shield.dispose();
	}

	private updateHidden(): void {
		this.element.hidden = this.latest.length === 0 && !this.shield.visible;
	}

	setTab(tabId: TabId | undefined): void {
		if (tabId !== this.tabId) {
			this.tabId = tabId;
			this.shield.setTab(tabId);
			this.refresh();
		}
	}

	refresh(): void {
		const generation = ++this.generation;
		void buttonsFor(this.tabId).then((list) => {
			if (generation === this.generation) this.render(list);
		});
	}

	private render(list: ExtensionButton[]): void {
		this.latest = list;
		this.updateHidden();
		const front = list.slice(0, list.length > this.shown + 1 ? this.shown : this.shown + 1);
		const keep = new Set(front.map((b) => b.id));
		for (const [id, entry] of this.buttons) {
			if (!keep.has(id)) {
				entry.element.remove();
				this.buttons.delete(id);
			}
		}
		let before: Element = this.more;
		for (const button of [...front].reverse()) {
			const entry = this.buttons.get(button.id) ?? this.make(button.id);
			this.fill(entry, button);
			if (entry.element.nextElementSibling !== before) this.element.insertBefore(entry.element, before);
			before = entry.element;
		}
		// The puzzle button is for when not every button fits.
		this.more.hidden = list.length <= front.length;
	}

	private make(id: string): { element: HTMLButtonElement; image: HTMLImageElement; letter: HTMLSpanElement; badge: HTMLSpanElement } {
		const element = document.createElement('button');
		element.type = 'button';
		element.className = `${this.buttonClass} extension-button`;
		element.dataset.extension = id;
		const image = document.createElement('img');
		image.className = 'extension-icon';
		image.alt = '';
		const letter = document.createElement('span');
		letter.className = 'extension-letter';
		const badge = document.createElement('span');
		badge.className = 'extension-badge';
		element.append(image, letter, badge);
		element.addEventListener('click', () => window.hoverdeck.extensions.click(id, this.tabId, rectOf(element)));
		element.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			const button = this.latest.find((b) => b.id === id);
			if (button) openMenu({ x: event.clientX, y: event.clientY }, this.menuFor(button), button.name);
		});
		const entry = { element, image, letter, badge };
		this.buttons.set(id, entry);
		return entry;
	}

	private fill(entry: { element: HTMLButtonElement; image: HTMLImageElement; letter: HTMLSpanElement; badge: HTMLSpanElement }, button: ExtensionButton): void {
		const tip = button.title && button.title !== button.name ? `${button.name}\n${button.title}` : button.name;
		if (entry.element.title !== tip) entry.element.title = tip;
		entry.element.setAttribute('aria-label', button.name);
		entry.element.classList.toggle('disabled', !button.enabled);
		if (button.icon) {
			if (entry.image.getAttribute('src') !== button.icon) entry.image.src = button.icon;
			entry.image.hidden = false;
			entry.letter.hidden = true;
		} else {
			entry.image.hidden = true;
			entry.letter.hidden = false;
			entry.letter.textContent = [...button.name][0]?.toUpperCase() ?? '?';
		}
		entry.badge.hidden = !button.badge;
		entry.badge.textContent = button.badge;
		entry.badge.style.backgroundColor = button.badgeColor;
		entry.badge.style.color = button.badgeTextColor;
	}

	private menuFor(button: ExtensionButton): MenuEntry[] {
		return [
			{ label: button.name, enabled: false, run: () => {} },
			'separator',
			{ label: 'Manage Extensions', run: () => window.dispatchEvent(new CustomEvent('hoverdeck-extensions-manage')) },
			{ label: 'Remove from HoverDeck…', run: () => void window.hoverdeck.extensions.remove(button.id) },
		];
	}

	private openAll(fromKeyboard: boolean): void {
		const entries: MenuEntry[] = this.latest.map((button) => ({
			label: button.badge ? `${button.name}  (${button.badge})` : button.name,
			enabled: button.enabled,
			run: () => window.hoverdeck.extensions.click(button.id, this.tabId, rectOf(this.more)),
		}));
		entries.push('separator', { label: 'Manage Extensions', run: () => window.dispatchEvent(new CustomEvent('hoverdeck-extensions-manage')) });
		openMenu({ anchor: this.more, align: 'end' }, entries, 'Extensions', fromKeyboard);
	}
}
