// The built-in ad blocker's button (main/adblock.ts): a shield beside the extensions' buttons, in
// the sidebar's top row and in a page's address bar. Its badge counts what was blocked on the
// page in front — requests stopped plus elements hidden or removed — and its menu switches the
// blocker off for the site or everywhere and updates the filter lists. Crossed out while it does
// nothing on this page. Updated in place, never rebuilt (rule #365 of the root CLAUDE.md).
import type { AdblockState, TabId } from '../../shared/api';
import { codicon } from './iconTab';
import { openMenu, type MenuEntry } from './menu';

const shields = new Set<AdblockShield>();

window.hoverdeck.adblock.onChanged((tabId) => {
	for (const shield of shields) {
		if (tabId === undefined || tabId === shield.tab) shield.refresh();
	}
});

/** `1234` → `1.2k`, so the badge stays four characters at most. */
export function compactCount(n: number): string {
	if (n < 1000) return String(n);
	if (n < 10_000) return `${(Math.floor(n / 100) / 10).toString()}k`;
	if (n < 1_000_000) return `${Math.floor(n / 1000)}k`;
	return `${Math.floor(n / 1_000_000)}M`;
}

function ago(time: number): string {
	if (!time) return 'never';
	const minutes = Math.round((Date.now() - time) / 60_000);
	if (minutes < 1) return 'just now';
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	return hours < 48 ? `${hours} h ago` : `${Math.round(hours / 24)} days ago`;
}

export class AdblockShield {
	readonly element = document.createElement('button');
	private readonly badge = document.createElement('span');
	private state: AdblockState | undefined;
	private tabId: TabId | undefined;
	private generation = 0;

	/** `onVisible` is told when the shield appears or goes (the ad blocker could not load). */
	constructor(buttonClass: string, private readonly onVisible: () => void) {
		this.element.type = 'button';
		this.element.className = `${buttonClass} extension-button adblock-shield`;
		this.element.setAttribute('aria-haspopup', 'menu');
		this.element.hidden = true;
		this.badge.className = 'extension-badge adblock-badge';
		this.badge.hidden = true;
		this.element.append(codicon('shield'), this.badge);
		this.element.addEventListener('click', (event) => this.open(event.detail === 0));
		this.element.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			this.open(false);
		});
		shields.add(this);
		this.refresh();
	}

	get tab(): TabId | undefined {
		return this.tabId;
	}

	get visible(): boolean {
		return !this.element.hidden;
	}

	dispose(): void {
		shields.delete(this);
	}

	setTab(tabId: TabId | undefined): void {
		if (tabId !== this.tabId) {
			this.tabId = tabId;
			this.refresh();
		}
	}

	refresh(): void {
		const generation = ++this.generation;
		void window.hoverdeck.adblock.state(this.tabId).then((state) => {
			if (generation === this.generation) this.render(state);
		}, () => undefined);
	}

	private render(state: AdblockState): void {
		this.state = state;
		const wasVisible = this.visible;
		this.element.hidden = !state.available;
		const active = state.enabled && state.ready && !state.siteAllowed;
		this.element.classList.toggle('off', !active);
		const total = state.blocked + state.hidden;
		const showBadge = active && total > 0;
		this.badge.hidden = !showBadge;
		if (showBadge) this.badge.textContent = compactCount(total);
		const where = state.host ? ` on ${state.host}` : '';
		const tip = !state.enabled
			? 'Ad blocker: off everywhere'
			: !state.ready
				? (state.updating ? 'Ad blocker: getting the filter lists…' : 'Ad blocker: no filter lists yet')
				: state.siteAllowed
					? `Ad blocker: off${where}`
					: `Ad blocker${where}: ${state.blocked} blocked, ${state.hidden} hidden`;
		if (this.element.title !== tip) this.element.title = tip;
		this.element.setAttribute('aria-label', tip);
		if (wasVisible !== this.visible) this.onVisible();
	}

	private open(fromKeyboard: boolean): void {
		const state = this.state;
		if (!state) return;
		const entries: MenuEntry[] = [];
		const info = (label: string) => entries.push({ label, enabled: false, run: () => {} });
		if (state.enabled && state.ready && !state.siteAllowed) {
			info(`${state.blocked} ${state.blocked === 1 ? 'request' : 'requests'} blocked`);
			info(`${state.hidden} ${state.hidden === 1 ? 'element' : 'elements'} hidden or removed`);
			entries.push('separator');
		}
		const tabId = this.tabId;
		if (state.host && tabId) {
			entries.push({
				label: `Block on ${state.host}`,
				checked: !state.siteAllowed,
				enabled: state.enabled,
				run: () => void window.hoverdeck.adblock.setSiteAllowed(tabId, !state.siteAllowed),
			});
		}
		entries.push({ label: 'Block Ads and Trackers Everywhere', checked: state.enabled, run: () => void window.hoverdeck.adblock.setEnabled(!state.enabled) });
		entries.push('separator');
		entries.push({ label: state.updating ? 'Updating Filter Lists…' : 'Update Filter Lists', enabled: !state.updating, run: () => void window.hoverdeck.adblock.updateLists() });
		info(state.error ? `Last update failed: ${state.error.slice(0, 80)}` : `${state.lists} ${state.lists === 1 ? 'list' : 'lists'} · updated ${ago(state.updatedAt)}`);
		openMenu({ anchor: this.element, align: 'end' }, entries, 'Ad Blocker', fromKeyboard);
	}
}
