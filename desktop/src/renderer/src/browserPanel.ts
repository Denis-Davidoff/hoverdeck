// A browser tab's panel. The page itself is a WebContentsView main lays over `stage`, and its
// DevTools a second one over `devtoolsStage`; this panel is everything around them, and it
// tells main, after every layout change, where both are.
import { focusField } from './keyboard';
import { attachAddressSuggest } from './addressSuggest';
import { ExtensionBar } from './extensionBar';
import { recordFavicon, recordPage } from './history';
import type { DockviewApi, DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import type { BrowserPrompt, BrowserTabState, Rect, TabId } from '../../shared/api';
import type { Candidate } from '../../shared/launcherSuggest';
import { freezeViews, thawViews } from './freeze';
import { codicon, type TabParams } from './iconTab';
import { keys, toggleMenu, type MenuEntry } from './menu';
import { scheduleObscure } from './overlays';
import { StartPage } from './startPage';
import { notify } from './toasts';

export interface BrowserPanelParams {
	/** What to open first; absent for a blank tab. */
	readonly input?: string;
	/** Main already made the view (a page opened this tab), so `create` is not sent. */
	readonly adopted?: boolean;
}

const live = new Map<TabId, BrowserPanel>();
let frozenShots: Record<TabId, string> | undefined;
/** Pictures of the tabs an overlay covers (`id`, `id:devtools`), kept while they are covered. */
const obscuredShots = new Map<string, string>();

/** Where DevTools dock and how much of the panel they take; one setting for every tab,
 * kept on this device. */
const dockKey = 'hoverdeck.devtools.dock';
function readDock(): { side: 'bottom' | 'right'; share: number } {
	try {
		const value = JSON.parse(localStorage.getItem(dockKey) ?? '{}') as { side?: unknown; share?: unknown };
		const side = value.side === 'right' ? 'right' : 'bottom';
		const share = typeof value.share === 'number' && value.share >= 0.15 && value.share <= 0.85 ? value.share : 0.4;
		return { side, share };
	} catch {
		return { side: 'bottom', share: 0.4 };
	}
}
let dock = readDock();
function dockSide(): 'bottom' | 'right' {
	return dock.side;
}
function dockShare(): number {
	return dock.share;
}
function setDockSide(side: 'bottom' | 'right'): void {
	dock = { ...dock, side };
	localStorage.setItem(dockKey, JSON.stringify(dock));
}
function setDockShare(share: number): void {
	dock = { ...dock, share: Math.min(0.85, Math.max(0.15, share)) };
	localStorage.setItem(dockKey, JSON.stringify(dock));
}

/** Every panel measures itself again: called on any dockview layout change. */
export function relayoutBrowsers(): void {
	for (const panel of live.values()) {
		panel.scheduleLayout();
	}
}

/**
 * The title bar's address (addressBar.ts), which stands for a panel's own bar while that is hidden:
 * without the tab bars, the usual look.
 */
let titleAddress: { focus(): void; say(text: string): void } | undefined;
const ownBarShown = (): boolean => document.body.classList.contains('tab-bars');
/** What the address bar suggests (main.ts's `addressCandidates`; set there to avoid an import cycle). */
let addressCandidates: () => Candidate[] = () => [];
export function setAddressCandidates(source: () => Candidate[]): void {
	addressCandidates = source;
}
export function setTitleAddress(address: { focus(): void; say(text: string): void }): void {
	titleAddress = address;
}

/** Every open browser tab's page, for the New Tab box ("Switch to Tab"). */
export function openPages(): { id: TabId; url: string; title: string; favicon?: string }[] {
	return [...live.values()].flatMap((panel) => panel.page ? [panel.page] : []);
}

export function browserPanel(id: TabId): BrowserPanel | undefined {
	return live.get(id);
}

/**
 * The keyboard to a tab's page, or to the field of an empty tab, which has no page to give it to.
 * With `leaving` the tab was just sent to an address, though its state may not say so yet.
 */
export function focusPage(id: TabId, leaving = false): void {
	if (leaving || !live.get(id)?.focusStart()) {
		window.hoverdeck.browser.focus(id);
	}
}

/** Pictures of the pages while their views are hidden (a tab drag); `undefined` ends it. */
export function showFrozen(shots: Record<TabId, string> | undefined): void {
	frozenShots = shots;
	for (const panel of live.values()) {
		panel.renderShot();
	}
}

/** The tabs an overlay covers, as a set, with pictures of those newly covered. */
export function showObscured(ids: ReadonlySet<TabId>, shots: Record<string, string>): void {
	for (const key of [...obscuredShots.keys()]) {
		if (!ids.has(key.replace(/:devtools$/, ''))) {
			obscuredShots.delete(key);
		}
	}
	for (const [key, shot] of Object.entries(shots)) {
		obscuredShots.set(key, shot);
	}
	for (const panel of live.values()) {
		panel.setObscured(ids.has(panel.id));
	}
}

/** Where each shown tab's views are, for working out what an overlay covers. */
export function browserAreas(): Array<{ id: TabId; rects: DOMRect[] }> {
	return [...live.values()].map((panel) => ({ id: panel.id, rects: panel.areas() })).filter((area) => area.rects.length > 0);
}

/** Open questions, by id; a panel draws those of its own tab. Kept here, not in the panel,
 * so a question that arrives before its panel exists is not lost. */
const prompts = new Map<string, BrowserPrompt>();

window.hoverdeck.browser.onState((state) => live.get(state.id)?.applyState(state));
window.hoverdeck.browser.onPrompt((prompt) => {
	prompts.set(prompt.id, prompt);
	live.get(prompt.tabId)?.renderPrompts();
});
window.hoverdeck.browser.onPromptDone((id) => {
	const prompt = prompts.get(id);
	prompts.delete(id);
	if (prompt) {
		live.get(prompt.tabId)?.renderPrompts();
	}
});
window.hoverdeck.browser.onFound((found) => live.get(found.id)?.showFound(found.active, found.matches));

export class BrowserPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly address = document.createElement('input');
	private readonly back = button('arrow-left', 'Back');
	private readonly forward = button('arrow-right', 'Forward');
	private readonly reload = button('refresh', 'Reload');
	private readonly stage = document.createElement('div');
	private readonly body = document.createElement('div');
	private readonly splitter = document.createElement('div');
	private readonly devtoolsPane = document.createElement('div');
	private readonly devtoolsStage = document.createElement('div');
	private readonly devtoolsShot = document.createElement('img');
	private readonly devtoolsButton = button('tools', `Developer Tools (${keys('⌥⌘I', 'Ctrl+Shift+I')})`);
	private readonly moreButton = button('ellipsis', 'More actions');
	private readonly extensions = new ExtensionBar(4, 'browser-extensions', 'browser-button');
	private hintTimer = 0;
	private readonly dockButton = button('layout-sidebar-right', 'Dock to the right');
	private readonly shot = document.createElement('img');
	private readonly errorBox = document.createElement('div');
	private readonly errorText = document.createElement('p');
	private readonly hint = document.createElement('div');
	/** What an empty tab shows in place of its page. */
	private readonly start = new StartPage({
		candidates: () => addressCandidates(),
		go: async (input) => {
			const error = await window.hoverdeck.browser.navigate(this.id, input);
			if (!error) {
				focusPage(this.id, true);
			}
			return error;
		},
		switchTo: (id) => {
			this.container?.getPanel(id)?.api.setActive();
			window.hoverdeck.browser.focus(id);
		},
	});
	private readonly zoomBadge = document.createElement('button');
	private readonly promptBox = document.createElement('div');
	private readonly findBar = document.createElement('div');
	private readonly findInput = document.createElement('input');
	private readonly findCount = document.createElement('span');
	private promptsShown = '';
	private api: DockviewPanelApi | undefined;
	private container: DockviewApi | undefined;
	private state: BrowserTabState | undefined;
	/** The address last counted as a visit (history.ts). */
	private recorded = '';
	private frame = 0;
	private lastRect = '';
	private editing = false;
	private readonly observer = new ResizeObserver(() => this.scheduleLayout());
	private readonly disposers: Array<() => void> = [];

	constructor(readonly id: TabId) {
		this.element.className = 'browser';
		this.element.dataset.tab = id;
		const bar = document.createElement('div');
		bar.className = 'browser-bar';
		this.address.className = 'browser-address';
		this.address.spellcheck = false;
		this.address.placeholder = 'Search or enter an address';
		this.address.setAttribute('aria-label', 'Address');
		this.hint.className = 'browser-hint';
		this.hint.hidden = true;
		this.hint.setAttribute('role', 'status');
		this.zoomBadge.className = 'browser-zoom';
		this.zoomBadge.hidden = true;
		this.zoomBadge.addEventListener('click', () => window.hoverdeck.browser.zoom(this.id, 'reset'));
		this.devtoolsButton.addEventListener('click', () => window.hoverdeck.browser.devtools(this.id, 'toggle'));
		this.moreButton.setAttribute('aria-haspopup', 'menu');
		this.moreButton.setAttribute('aria-expanded', 'false');
		this.moreButton.addEventListener('click', (event) => toggleMenu(this.moreButton, this.menuEntries(), 'Browser tab actions', event.detail === 0, 'end'));
		bar.append(this.back, this.forward, this.reload, this.address, this.zoomBadge, this.extensions.element, this.devtoolsButton, this.moreButton, this.hint);
		this.extensions.setTab(id);
		this.disposers.push(() => this.extensions.dispose());

		// Questions and the find bar sit between the address bar and the page: nothing HTML
		// can be drawn over the page's native view.
		this.promptBox.className = 'browser-prompts';
		this.buildFindBar();

		this.stage.className = 'browser-stage';
		this.shot.className = 'browser-shot';
		this.shot.alt = '';
		this.shot.hidden = true;
		this.errorBox.className = 'browser-error';
		this.errorBox.hidden = true;
		const retry = document.createElement('button');
		retry.textContent = 'Try again';
		retry.addEventListener('click', () => window.hoverdeck.browser.reload(this.id));
		this.errorBox.append(this.errorText, retry);
		this.stage.append(this.start.element, this.shot, this.errorBox);
		this.buildDevtools();
		this.body.className = `browser-body dock-${dockSide()}`;
		this.body.append(this.stage, this.splitter, this.devtoolsPane);
		this.element.append(bar, this.promptBox, this.findBar, this.body);

		this.back.addEventListener('click', () => window.hoverdeck.browser.back(this.id));
		this.forward.addEventListener('click', () => window.hoverdeck.browser.forward(this.id));
		this.reload.addEventListener('click', () => {
			if (this.state?.loading) {
				window.hoverdeck.browser.stop(this.id);
			} else {
				window.hoverdeck.browser.reload(this.id);
			}
		});
		this.address.addEventListener('focus', () => {
			this.editing = true;
			this.address.select();
		});
		this.address.addEventListener('blur', () => {
			this.editing = false;
			this.renderAddress();
		});
		this.address.addEventListener('keydown', (event) => {
			this.say(undefined);
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				void this.go(this.address.value);
			} else if (event.key === 'Escape') {
				this.editing = false;
				this.renderAddress();
				focusPage(this.id);
			}
		});
		const suggest = attachAddressSuggest(this.address, this.address, {
			candidates: () => addressCandidates(),
			choose: (candidate) => {
				const panel = candidate.kind === 'tab' && candidate.id && candidate.id !== this.id ? this.container?.getPanel(candidate.id) : undefined;
				if (panel) {
					this.editing = false;
					this.renderAddress();
					panel.api.setActive();
					window.hoverdeck.browser.focus(panel.id);
				} else {
					this.address.value = candidate.url;
					void this.go(candidate.url);
				}
			},
		});
		this.disposers.push(() => suggest.dispose());
	}

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		this.container = params.containerApi;
		live.set(this.id, this);
		const options = params.params as BrowserPanelParams;
		if (!options.adopted) {
			void window.hoverdeck.browser.create(this.id, options.input);
		}
		this.observer.observe(this.stage);
		this.observer.observe(this.devtoolsStage);
		const visibility = params.api.onDidVisibilityChange(() => this.scheduleLayout());
		const dimensions = params.api.onDidDimensionsChange(() => this.scheduleLayout());
		// An empty tab coming to the front is there to be typed in. On the next frame, as a terminal
		// does: dockview activates on `pointerdown`, before the mouse's own change of focus.
		const active = params.containerApi.onDidActivePanelChange(({ panel }) => {
			if (panel?.id === this.id && this.start.shown) {
				requestAnimationFrame(() => this.focusStart());
			}
		});
		this.disposers.push(() => visibility.dispose(), () => dimensions.dispose(), () => active.dispose());
		this.setTab({ icon: 'globe' });
		this.renderButtons();
		this.renderPrompts();
		this.scheduleLayout();
		if (!options.input && !options.adopted) {
			this.start.show(true);
			requestAnimationFrame(() => this.focusStart());
		}
	}

	/** Focuses the field of an empty tab in front; answers whether it is one. */
	focusStart(): boolean {
		if (!this.start.shown || this.container?.activePanel?.id !== this.id || behind(this.stage)) {
			return false;
		}
		this.start.focus();
		return true;
	}

	focusAddress(): void {
		if (!ownBarShown() && titleAddress) {
			titleAddress.focus();
			return;
		}
		focusField(this.address, true);
	}

	async go(input: string): Promise<void> {
		const error = await window.hoverdeck.browser.navigate(this.id, input);
		if (error) {
			// Said under the address bar: the page covers the stage, so it cannot go there.
			this.say(error, 'error');
			return;
		}
		this.editing = false;
		this.address.blur();
		focusPage(this.id, true);
	}

	/** Its page, once it has one (an address and a title). */
	get page(): { id: TabId; url: string; title: string; favicon?: string } | undefined {
		const state = this.state;
		return state && /^https?:/i.test(state.url) ? { id: this.id, url: state.url, title: state.title, ...(state.favicon ? { favicon: state.favicon } : {}) } : undefined;
	}

	applyState(state: BrowserTabState): void {
		const previous = this.state;
		this.state = state;
		// History for the New Tab box: a visit when the tab arrives somewhere new, the title as it comes.
		if (!state.loading && !state.error && (state.url !== previous?.url || state.title !== previous?.title)) {
			recordPage(state.url, state.title, state.url !== this.recorded);
			this.recorded = state.url;
		}
		if (state.favicon && !state.loading) {
			recordFavicon(state.url, state.favicon);
		}
		this.api?.setTitle(state.title || hostOf(state.url) || 'New Tab');
		this.setTab({ icon: state.favicon ?? 'globe', busy: state.loading });
		this.renderAddress();
		this.renderButtons();
		this.zoomBadge.hidden = state.zoom === 100;
		this.zoomBadge.textContent = `${state.zoom}%`;
		this.zoomBadge.title = `Zoom ${state.zoom}%. Click to reset`;
		if (state.error) {
			this.showError(state.error);
		} else if (previous?.error) {
			this.errorBox.hidden = true;
		}
		if (!!previous?.error !== !!state.error) {
			this.scheduleLayout();
		}
		if (state.empty !== this.start.shown) {
			this.start.show(state.empty);
			this.scheduleLayout();
			// Back to the empty tab: its field takes the keyboard the page had, unless the user is
			// writing somewhere else (the chat is a frame).
			const at = document.activeElement;
			if (state.empty && !(at instanceof HTMLInputElement || at instanceof HTMLTextAreaElement || at instanceof HTMLIFrameElement)) {
				this.focusStart();
			}
		}
		if (previous?.devtools !== state.devtools) {
			this.devtoolsPane.hidden = !state.devtools;
			this.splitter.hidden = !state.devtools;
			this.devtoolsButton.classList.toggle('active', state.devtools);
			this.devtoolsButton.setAttribute('aria-pressed', String(state.devtools));
			this.scheduleLayout();
		}
	}

	private buildDevtools(): void {
		this.splitter.className = 'browser-splitter';
		this.splitter.hidden = true;
		this.splitter.setAttribute('role', 'separator');
		this.splitter.setAttribute('aria-label', 'Resize Developer Tools');
		this.devtoolsPane.className = 'browser-devtools';
		this.devtoolsPane.hidden = true;
		const head = document.createElement('div');
		head.className = 'browser-devtools-head';
		const title = document.createElement('span');
		title.textContent = 'Developer Tools';
		const close = button('close', 'Close Developer Tools');
		this.dockButton.addEventListener('click', () => this.setDock(dockSide() === 'bottom' ? 'right' : 'bottom'));
		close.addEventListener('click', () => window.hoverdeck.browser.devtools(this.id, false));
		head.append(codicon('tools'), title, this.dockButton, close);
		this.devtoolsStage.className = 'browser-devtools-stage';
		this.devtoolsShot.className = 'browser-shot';
		this.devtoolsShot.alt = '';
		this.devtoolsShot.hidden = true;
		this.devtoolsStage.append(this.devtoolsShot);
		this.devtoolsPane.append(head, this.devtoolsStage);
		this.applyDockSize();
		this.renderDockButton();

		// Dragging the splitter: the views are frozen meanwhile, or the pointer, once over a
		// page or DevTools, would be the page's and the drag would stop.
		this.splitter.addEventListener('pointerdown', (event) => {
			if (event.button !== 0) {
				return;
			}
			event.preventDefault();
			this.splitter.setPointerCapture(event.pointerId);
			this.splitter.classList.add('dragging');
			freezeViews();
			const box = this.body.getBoundingClientRect();
			const move = (e: PointerEvent): void => {
				const size = dockSide() === 'bottom' ? box.bottom - e.clientY : box.right - e.clientX;
				const total = dockSide() === 'bottom' ? box.height : box.width;
				setDockShare(size / total);
				this.applyDockSize();
			};
			const up = (): void => {
				this.splitter.removeEventListener('pointermove', move);
				this.splitter.classList.remove('dragging');
				thawViews();
			};
			this.splitter.addEventListener('pointermove', move);
			this.splitter.addEventListener('pointerup', up, { once: true });
			this.splitter.addEventListener('pointercancel', up, { once: true });
		});
		// Keyboard: the separator moves by 5% with the arrow keys.
		this.splitter.tabIndex = 0;
		this.splitter.addEventListener('keydown', (event) => {
			const grow = dockSide() === 'bottom' ? event.key === 'ArrowUp' : event.key === 'ArrowLeft';
			const shrink = dockSide() === 'bottom' ? event.key === 'ArrowDown' : event.key === 'ArrowRight';
			if (grow || shrink) {
				event.preventDefault();
				setDockShare(dockShare() + (grow ? 0.05 : -0.05));
				this.applyDockSize();
			}
		});
	}

	private setDock(side: 'bottom' | 'right'): void {
		setDockSide(side);
		for (const panel of live.values()) {
			panel.applyDock();
		}
	}

	/** Every panel follows the dock side and size: one setting, as in Chrome. */
	applyDock(): void {
		this.body.classList.toggle('dock-bottom', dockSide() === 'bottom');
		this.body.classList.toggle('dock-right', dockSide() === 'right');
		this.applyDockSize();
		this.renderDockButton();
		this.scheduleLayout();
	}

	private applyDockSize(): void {
		// CSSOM, not a style attribute: the renderer's CSP refuses inline styles.
		this.devtoolsPane.style.flexBasis = `${Math.round(dockShare() * 1000) / 10}%`;
		this.splitter.setAttribute('aria-valuenow', String(Math.round(dockShare() * 100)));
	}

	private renderDockButton(): void {
		const right = dockSide() === 'right';
		this.dockButton.replaceChildren(codicon(right ? 'layout-panel' : 'layout-sidebar-right'));
		this.dockButton.title = right ? 'Dock to the bottom' : 'Dock to the right';
		this.dockButton.setAttribute('aria-label', this.dockButton.title);
	}

	/** The page as main last reported it. */
	get tabState(): BrowserTabState | undefined {
		return this.state;
	}

	/** The page's URL, or nothing for a blank tab. */
	get url(): string | undefined {
		const url = this.state?.url;
		return url && url !== 'about:blank' ? url : undefined;
	}

	/**
	 * A line under the address bar: a refusal stays until the next keystroke, a confirmation
	 * goes by itself. Never a notification for a confirmation: one over the page would hide
	 * the page behind a picture for as long as it stayed.
	 */
	private say(text: string | undefined, kind: 'error' | 'info' = 'info'): void {
		clearTimeout(this.hintTimer);
		this.hint.hidden = !text;
		this.hint.textContent = text ?? '';
		this.hint.classList.toggle('info', kind === 'info');
		if (text && kind === 'info') {
			this.hintTimer = window.setTimeout(() => this.say(undefined), 2500);
		}
	}

	menuEntries(): MenuEntry[] {
		const browser = window.hoverdeck.browser;
		const zoom = this.state?.zoom ?? 100;
		return [
			{ label: 'Find in Page…', icon: 'search', keys: keys('⌘F', 'Ctrl+F'), run: () => this.openFind() },
			'separator',
			{ label: 'Zoom In', icon: 'zoom-in', keys: keys('⌘+', 'Ctrl++'), run: () => browser.zoom(this.id, 'in') },
			{ label: 'Zoom Out', icon: 'zoom-out', keys: keys('⌘−', 'Ctrl+−'), run: () => browser.zoom(this.id, 'out') },
			{ label: `Actual Size${zoom === 100 ? '' : ` (now ${zoom}%)`}`, icon: 'screen-normal', keys: keys('⌘0', 'Ctrl+0'), enabled: zoom !== 100, run: () => browser.zoom(this.id, 'reset') },
			'separator',
			{ label: 'Developer Tools', checked: !!this.state?.devtools, keys: keys('⌥⌘I', 'Ctrl+Shift+I'), run: () => browser.devtools(this.id, 'toggle') },
			{ label: 'Reload Ignoring Cache', icon: 'refresh', keys: keys('⇧⌘R', 'Ctrl+Shift+R'), run: () => browser.reload(this.id, true) },
			'separator',
			{ label: 'Copy Address', icon: 'copy', enabled: !!this.url, run: () => void this.copyAddress() },
			{ label: 'Open in Default Browser', icon: 'link-external', enabled: !!this.url, run: () => void this.openExternal() },
		];
	}

	async copyAddress(): Promise<void> {
		if (await window.hoverdeck.browser.copyAddress(this.id)) {
			if (!ownBarShown() && titleAddress) {
				titleAddress.say('Address copied.');
			} else {
				this.say('Address copied.');
			}
		}
	}

	async openExternal(): Promise<void> {
		const error = await window.hoverdeck.browser.openExternal(this.id);
		if (error) {
			notify(error, { level: 'warning' });
		}
	}

	/** Hidden behind a picture while an overlay covers it. */
	setObscured(obscured: boolean): void {
		this.stage.classList.toggle('obscured', obscured);
		this.devtoolsStage.classList.toggle('obscured', obscured);
		this.renderShot();
	}

	/** Where this tab's views are on screen; nothing when they are not shown. */
	areas(): DOMRect[] {
		const rects: DOMRect[] = [];
		if (!this.api?.isVisible || !this.stage.isConnected || this.state?.error || this.start.shown || behind(this.stage)) {
			return rects;
		}
		for (const area of this.state?.devtools ? [this.stage, this.devtoolsStage] : [this.stage]) {
			const box = area.getBoundingClientRect();
			if (box.width >= 1 && box.height >= 1) {
				rects.push(box);
			}
		}
		return rects;
	}

	private showError(message: string): void {
		this.errorText.textContent = message;
		this.errorBox.hidden = false;
	}

	private setTab(params: TabParams): void {
		this.api?.updateParameters(params as Record<string, unknown>);
	}

	private renderAddress(): void {
		if (this.editing || !this.state) {
			return;
		}
		const url = this.state.url === 'about:blank' ? '' : this.state.url;
		if (this.address.value !== url) {
			this.address.value = url;
		}
	}

	private renderButtons(): void {
		this.back.disabled = !this.state?.canGoBack;
		this.forward.disabled = !this.state?.canGoForward;
		const loading = !!this.state?.loading;
		this.reload.replaceChildren(codicon(loading ? 'close' : 'refresh'));
		this.reload.title = loading ? 'Stop' : 'Reload';
		this.reload.setAttribute('aria-label', this.reload.title);
	}

	renderShot(): void {
		const put = (img: HTMLImageElement, shot: string | undefined): void => {
			img.hidden = !shot;
			if (shot) {
				img.src = shot;
			} else {
				img.removeAttribute('src');
			}
		};
		const key = `${this.id}:devtools`;
		put(this.shot, frozenShots?.[this.id] ?? obscuredShots.get(this.id));
		put(this.devtoolsShot, frozenShots?.[key] ?? obscuredShots.get(key));
	}

	private buildFindBar(): void {
		this.findBar.className = 'browser-find';
		this.findBar.hidden = true;
		this.findInput.className = 'browser-find-input';
		this.findInput.placeholder = 'Find in page';
		this.findInput.setAttribute('aria-label', 'Find in page');
		this.findCount.className = 'browser-find-count';
		const previous = button('arrow-up', 'Previous match');
		const next = button('arrow-down', 'Next match');
		const close = button('close', 'Close find bar');
		this.findBar.append(codicon('search'), this.findInput, this.findCount, previous, next, close);
		const search = (forward: boolean, again: boolean): void => window.hoverdeck.browser.find(this.id, this.findInput.value, forward, again);
		this.findInput.addEventListener('input', () => search(true, false));
		this.findInput.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				search(!event.shiftKey, true);
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.closeFind();
			}
		});
		previous.addEventListener('click', () => search(false, true));
		next.addEventListener('click', () => search(true, true));
		close.addEventListener('click', () => this.closeFind());
	}

	openFind(): void {
		this.findBar.hidden = false;
		focusField(this.findInput, true);
		if (this.findInput.value) {
			window.hoverdeck.browser.find(this.id, this.findInput.value, true, false);
		}
	}

	private closeFind(): void {
		this.findBar.hidden = true;
		this.findCount.textContent = '';
		window.hoverdeck.browser.stopFind(this.id);
		window.hoverdeck.browser.focus(this.id);
	}

	showFound(active: number, matches: number): void {
		if (!this.findBar.hidden) {
			this.findCount.textContent = this.findInput.value ? `${active}/${matches}` : '';
			this.findBar.classList.toggle('no-match', !!this.findInput.value && matches === 0);
		}
	}

	/** Rebuilt only when the set of questions changes, so a press on a button is never lost. */
	renderPrompts(): void {
		const mine = [...prompts.values()].filter((prompt) => prompt.tabId === this.id);
		const key = mine.map((prompt) => prompt.id).join(',');
		if (key === this.promptsShown) {
			return;
		}
		this.promptsShown = key;
		this.promptBox.replaceChildren(...mine.map((prompt) => {
			const row = document.createElement('div');
			row.className = 'browser-prompt';
			row.setAttribute('role', 'alert');
			const text = document.createElement('div');
			text.className = 'browser-prompt-text';
			const main = document.createElement('span');
			main.textContent = prompt.text;
			text.append(main);
			if (prompt.detail) {
				const detail = document.createElement('span');
				detail.className = 'browser-prompt-detail';
				detail.textContent = prompt.detail;
				text.append(detail);
			}
			const actions = document.createElement('div');
			actions.className = 'browser-prompt-actions';
			for (const action of prompt.actions) {
				const choice = document.createElement('button');
				choice.className = action.primary ? 'primary-button accent' : 'primary-button';
				choice.textContent = action.label;
				choice.addEventListener('click', () => window.hoverdeck.browser.answer(prompt.id, action.id));
				actions.append(choice);
			}
			row.append(codicon('info'), text, actions);
			return row;
		}));
		// A question in a tab behind another is marked on its tab.
		this.setTab({ attention: mine.length > 0 });
	}

	/** Measure once per frame, and tell main only when something moved. */
	scheduleLayout(): void {
		if (this.frame) {
			return;
		}
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			const rect = this.measure(this.stage);
			const devtools = this.state?.devtools && rect ? this.measure(this.devtoolsStage) : null;
			const keyOf = (r: Rect | null): string => (r ? `${r.x},${r.y},${r.width},${r.height}` : '-');
			const key = `${keyOf(rect)}|${keyOf(devtools)}`;
			if (key !== this.lastRect) {
				this.lastRect = key;
				window.hoverdeck.browser.layout(this.id, rect, devtools);
			}
			// Where the views are decides which of them an open overlay covers.
			scheduleObscure();
		});
	}

	private measure(area: HTMLElement): Rect | null {
		// An error and an empty tab's field are drawn in HTML, so the page must not cover them.
		if (!this.api?.isVisible || !area.isConnected || (area === this.stage && (this.state?.error || this.start.shown)) || behind(area)) {
			return null;
		}
		const box = area.getBoundingClientRect();
		if (box.width < 1 || box.height < 1) {
			return null;
		}
		return { x: box.left, y: box.top, width: box.width, height: box.height };
	}

	/** Its page moved to a mini window (`popOut`): closing this panel must not close the tab. */
	private detached = false;

	detach(): void {
		this.detached = true;
	}

	reattach(): void {
		this.detached = false;
	}

	dispose(): void {
		cancelAnimationFrame(this.frame);
		clearTimeout(this.hintTimer);
		this.observer.disconnect();
		for (const dispose of this.disposers.splice(0)) {
			dispose();
		}
		live.delete(this.id);
		obscuredShots.delete(this.id);
		obscuredShots.delete(`${this.id}:devtools`);
		if (!this.detached) {
			window.hoverdeck.browser.close(this.id);
		}
		scheduleObscure();
	}
}

/**
 * In the workbench of a project that is not in front: kept, laid out, but not drawn, so its
 * page keeps running with no view on the window (`.workbench-hidden`, see main.ts).
 */
function behind(element: HTMLElement): boolean {
	return !!element.closest('.workbench-hidden');
}

function button(icon: string, label: string): HTMLButtonElement {
	const element = document.createElement('button');
	element.className = 'browser-button';
	element.title = label;
	element.setAttribute('aria-label', label);
	element.append(codicon(icon));
	return element;
}

function hostOf(url: string): string {
	try {
		return new URL(url).host;
	} catch {
		return '';
	}
}
