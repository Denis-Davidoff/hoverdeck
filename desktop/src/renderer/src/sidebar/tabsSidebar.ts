// The sidebar as Arc has it, and the list of tabs of the window: the page's address in a card
// at the top, favorites as a grid of icons, pinned bookmarks in folders, then "New Tab" and the
// tabs of today. dockview still lays the panels out (splits, groups); its tab strips are
// hidden, so this is where a tab is chosen, closed, pinned or moved.
//
// What is in the sidebar is the space (`shared/spaces.ts`, kept by `SpaceStore`); what is
// open is dockview's panels. An item is open when a panel shows it: a web page or a terminal
// is the panel of the same id, a file is the editor or viewer of its path. A panel nothing
// names (a new tab, a file opened from the Explorer) becomes a tab of today; a tab of today
// whose panel closes goes; a bookmark whose panel closes stays, back at its home address.
//
// Rows are kept by key and changed in place, never rebuilt: a page reports its title and
// its loading state many times a second, and a row rebuilt between a press and its release
// loses the click.
import { focusField } from '../keyboard';
import { ExtensionBar } from '../extensionBar';
import type { DockviewApi, IDockviewPanel } from 'dockview-core';
import type { BrowserTabState } from '../../../shared/api';
import type { Candidate } from '../../../shared/launcherSuggest';
import {
	addFolder,
	addSpace,
	addTab,
	favoriteColumns,
	limits,
	locate,
	moveNode,
	removeNode,
	removeSpace,
	selectSpace,
	setFolder,
	setSpace,
	spaceColors,
	updateItem,
	type DropTarget,
	type SpaceFolder,
	type SpaceItem,
	type SpaceNode,
	type Zone,
} from '../../../shared/spaces';
import { attachAddressSuggest, type AddressSuggest } from '../addressSuggest';
import { browserPanel } from '../browserPanel';
import { editorPanelId } from '../editor/editorPanel';
import { fileIconElement, fileIconId } from '../fileIcons';
import { freezeViews, thawViews } from '../freeze';
import { codicon, type TabParams } from '../iconTab';
import { keys, openMenu, toggleMenu, type MenuEntry } from '../menu';
import { terminalPanel } from '../terminalPanel';
import { notify } from '../toasts';
import { viewerPanelId } from '../viewers/viewerPanel';
import type { SpaceStore } from './spaceStore';

export interface SidebarHost {
	readonly api: DockviewApi;
	folder(): string | undefined;
	newBrowserTab(input?: string): void;
	/** What the address card suggests while it is edited (addressSuggest.ts). */
	addressCandidates(): Candidate[];
	/** A terminal tab in the project's folder (the New Tab row's terminal button). */
	newTerminal(): void;
	/** Go to File, to open a file of the project as a tab (the New Tab row's file button). */
	pickFile(): void;
	openFile(path: string): void;
	/** Closes a tab, asking about unsaved changes first; answers whether it closed. */
	requestClose(panelId: string): Promise<boolean>;
	/** The tab's own actions: closing, splitting, saving. */
	tabMenu(panelId: string): MenuEntry[];
	toggleSidebar(): void;
	/** Whether the sidebar is hidden. */
	sidebarHidden(): boolean;
	/**
	 * A tab no item stands for began to be dragged: answers whether it may be (a chat tab may, onto
	 * the side chat); the host shows where it can go.
	 */
	dragPanel?(panelId: string): boolean;
}

type Row =
	| { readonly key: string; readonly kind: 'folder'; readonly node: SpaceFolder; readonly depth: number }
	| { readonly key: string; readonly kind: 'item'; readonly item: SpaceItem; readonly zone: Zone; readonly depth: number }
	/** A tab no item stands for: a comparison, the welcome tab. */
	| { readonly key: string; readonly kind: 'panel'; readonly panelId: string };

export type SidebarMode = 'tabs' | 'files';

const dragType = 'application/x-hoverdeck-node';
const mintId = (prefix: string): string => `${prefix}-${crypto.randomUUID()}`;

function hostOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, '');
	} catch {
		return '';
	}
}

/** A button of the row above the address: the label as its tooltip. */
function navButton(icon: string, label: string, extra = ''): HTMLButtonElement {
	return button(icon, label, `side-button side-nav-button ${extra}`.trim());
}

function button(icon: string, label: string, className = 'side-button'): HTMLButtonElement {
	const element = document.createElement('button');
	element.className = className;
	element.title = label;
	element.setAttribute('aria-label', label);
	element.append(codicon(icon));
	return element;
}

/** Puts `children` into `container` in this order, moving only what is out of place. */
function arrange(container: HTMLElement, children: readonly HTMLElement[], tail: readonly Element[] = []): void {
	const wanted = [...children, ...tail];
	for (let i = 0; i < wanted.length; i++) {
		if (container.children[i] !== wanted[i]) {
			container.insertBefore(wanted[i]!, container.children[i] ?? null);
		}
	}
	while (container.children.length > wanted.length) {
		container.lastElementChild!.remove();
	}
}

export class TabsSidebar {
	readonly element = document.createElement('div');
	/** Where the Explorer goes, shown in the files mode. */
	readonly files = document.createElement('div');
	private readonly tabs = document.createElement('div');
	/**
	 * The row at the sidebar's top, above the address: the page's back, forward and reload on the
	 * left, which zone the sidebar shows — its tabs or the Explorer — on the right. In both zones.
	 */
	private readonly nav = document.createElement('nav');
	private readonly modeTabs = navButton('layers', 'Tabs', 'side-mode');
	private readonly modeFiles = navButton('files', `Explorer (${keys('⇧⌘E', 'Ctrl+Shift+E')})`, 'side-mode');
	private readonly tabsBadge = document.createElement('span');
	private readonly back = navButton('arrow-left', 'Back', 'side-nav-page');
	private readonly forward = navButton('arrow-right', 'Forward', 'side-nav-page');
	private readonly reload = navButton('refresh', 'Reload', 'side-nav-page');
	private readonly extensions = new ExtensionBar(3, 'side-extensions', 'side-button side-nav-button');
	private readonly card = document.createElement('div');
	private readonly cardText = document.createElement('div');
	private readonly cardHost = document.createElement('div');
	private readonly cardSub = document.createElement('div');
	private readonly cardInput = document.createElement('input');
	private cardSuggest: AddressSuggest | undefined;
	private readonly cardZoom = document.createElement('button');
	private readonly cardCopy = button('link', 'Copy address', 'side-button side-card-button');
	private readonly cardMore = button('ellipsis', 'More actions', 'side-button side-card-button');
	private readonly cardHint = document.createElement('div');
	private readonly favs = document.createElement('div');
	private readonly scroll = document.createElement('div');
	private readonly spaceTitle = document.createElement('div');
	/** The space's icon and name, in its heading; the heading also holds its buttons. */
	private readonly spaceName = document.createElement('span');
	private readonly pinned = document.createElement('div');
	private readonly divider = document.createElement('div');
	private readonly newTab = document.createElement('div');
	private readonly today = document.createElement('div');
	private readonly todayEmpty = document.createElement('div');
	private readonly pinnedEmpty = document.createElement('div');

	private readonly elements = new Map<string, HTMLElement>();
	private readonly rows = new Map<string, Row>();
	private readonly panelListeners = new Map<string, Array<{ dispose(): void }>>();
	private frame = 0;
	private editing = false;
	private hintTimer = 0;
	/** No reconciling while a layout is torn down and put back: its panels go and come. */
	private paused = false;
	private dragging: string | undefined;
	private drop: DropTarget | undefined;
	private mode: SidebarMode = 'tabs';
	/** Today's rows, for the badge on the Tabs icon. */
	private openCount = 0;

	constructor(
		private readonly store: SpaceStore,
		private readonly host: SidebarHost,
	) {
		this.element.className = 'side';
		this.nav.className = 'side-nav';
		this.nav.setAttribute('aria-label', 'Page and sidebar');
		this.tabsBadge.className = 'side-nav-badge';
		this.tabsBadge.hidden = true;
		this.modeTabs.append(this.tabsBadge);
		this.modeTabs.addEventListener('click', () => this.setMode('tabs'));
		this.modeFiles.addEventListener('click', () => this.setMode('files'));
		const grow = document.createElement('div');
		grow.className = 'side-grow';
		const modes = document.createElement('div');
		modes.className = 'side-nav-modes';
		modes.setAttribute('role', 'group');
		modes.setAttribute('aria-label', 'Sidebar shows');
		modes.append(this.modeTabs, this.modeFiles);
		this.nav.append(this.back, this.forward, this.reload, grow, this.extensions.element, modes);
		this.back.addEventListener('click', () => this.withBrowser((id) => window.hoverdeck.browser.back(id)));
		this.forward.addEventListener('click', () => this.withBrowser((id) => window.hoverdeck.browser.forward(id)));
		this.reload.addEventListener('click', () => this.withBrowser((id, state) => (state?.loading ? window.hoverdeck.browser.stop(id) : window.hoverdeck.browser.reload(id))));

		this.buildCard();
		this.favs.className = 'side-favs';
		this.favs.dataset.zone = 'favorites';
		this.scroll.className = 'side-scroll';
		this.spaceTitle.className = 'side-space-title';
		this.spaceName.className = 'side-space-name';
		this.spaceName.title = 'Double-click to rename';
		// Arc's: a new folder, and "…" with everything about the space, shown on the heading's hover.
		const folderButton = button('new-folder', 'New Folder', 'side-button side-space-action side-space-folder');
		folderButton.addEventListener('click', (event) => {
			event.stopPropagation();
			this.newFolder();
		});
		const moreButton = button('ellipsis', 'Space Actions', 'side-button side-space-action side-space-more');
		moreButton.setAttribute('aria-haspopup', 'menu');
		moreButton.addEventListener('click', (event) => {
			event.stopPropagation();
			openMenu({ anchor: moreButton, align: 'start' }, this.spaceMenu(), 'Space', event.detail === 0);
		});
		this.spaceTitle.append(this.spaceName, folderButton, moreButton);
		this.pinned.className = 'side-zone side-pinned';
		this.pinned.dataset.zone = 'pinned';
		this.pinnedEmpty.className = 'side-empty';
		this.pinnedEmpty.textContent = 'Drag a tab here to keep it';
		this.divider.className = 'side-divider';
		const clear = document.createElement('button');
		clear.className = 'side-clear';
		clear.title = "Close today's tabs; bookmarks stay";
		clear.append(codicon('arrow-down'), 'Clear');
		clear.addEventListener('click', () => void this.clearToday());
		this.divider.append(clear);
		this.newTab.className = 'side-row side-newtab';
		this.newTab.tabIndex = 0;
		this.newTab.setAttribute('role', 'button');
		const plusSlot = document.createElement('span');
		plusSlot.className = 'side-icon';
		plusSlot.append(codicon('add'));
		const plusTitle = document.createElement('span');
		plusTitle.className = 'side-title';
		plusTitle.textContent = 'New Tab';
		// The other two kinds of tab, as icons at the row's end: a terminal and a file. Their clicks
		// are their own, not the row's.
		const newTerminal = button('terminal', `New Terminal (${keys('⌃⇧`', 'Ctrl+Shift+`')})`, 'side-button side-newtab-kind side-newtab-terminal');
		newTerminal.addEventListener('click', (event) => {
			event.stopPropagation();
			host.newTerminal();
		});
		const pickFile = button('new-file', `New or Open File… (${keys('⌘P', 'Ctrl+P')})`, 'side-button side-newtab-kind side-newtab-file');
		pickFile.addEventListener('click', (event) => {
			event.stopPropagation();
			host.pickFile();
		});
		this.newTab.append(plusSlot, plusTitle, newTerminal, pickFile);
		this.newTab.title = `New Tab (${keys('⌘T', 'Ctrl+T')})`;
		this.newTab.addEventListener('click', () => host.newBrowserTab());
		this.newTab.addEventListener('keydown', (event) => {
			if (event.target !== this.newTab) {
				return;
			}
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				host.newBrowserTab();
			}
		});
		this.today.className = 'side-zone side-today';
		this.today.dataset.zone = 'tabs';
		this.todayEmpty.className = 'side-empty';
		this.todayEmpty.textContent = 'Tabs you open land here';
		this.scroll.append(this.spaceTitle, this.pinned, this.divider, this.newTab, this.today);

		this.tabs.className = 'side-tabs';
		this.tabs.append(this.card, this.cardHint, this.favs, this.scroll);
		this.files.className = 'side-files';
		this.element.append(this.nav, this.tabs, this.files);

		this.installEvents();
		this.installDnd();
		new ResizeObserver(() => this.schedule()).observe(this.favs);

		store.onChange(() => this.schedule());
		this.bind(host.api);
		window.hoverdeck.browser.onState(() => this.schedule());
		for (const panel of host.api.panels) {
			this.watchPanel(panel);
		}
		this.schedule();
	}

	/**
	 * Listens to a project's workbench. Each project keeps its own (main.ts); the sidebar lists the
	 * one in front (`host.api`), so a workbench behind changes nothing here until it comes forward,
	 * when `resume` reconciles the list with it.
	 */
	bind(api: DockviewApi): void {
		api.onDidAddPanel((panel) => {
			if (api === this.host.api) {
				this.watchPanel(panel);
				this.schedule();
			}
		});
		api.onDidRemovePanel((panel) => {
			if (api === this.host.api) {
				this.panelRemoved(panel);
			}
		});
		api.onDidActivePanelChange(() => {
			if (api === this.host.api) {
				this.schedule();
			}
		});
	}

	// ----------------------------------------------------------------------------------------
	// Panels and items
	// ----------------------------------------------------------------------------------------

	/** What a panel is, as far as the sidebar cares. */
	private kindOf(panelId: string): SpaceItem['kind'] | 'other' {
		if (panelId.startsWith('file:') || panelId.startsWith('view:')) {
			return 'file';
		}
		if (browserPanel(panelId)) {
			return 'web';
		}
		if (terminalPanel(panelId)) {
			return 'terminal';
		}
		return 'other';
	}

	private pathOf(panelId: string): string {
		return panelId.slice(panelId.indexOf(':') + 1);
	}

	/** The panels showing an item, the active one first. */
	private panelsOf(item: SpaceItem): string[] {
		const api = this.host.api;
		if (item.kind !== 'file') {
			return api.getPanel(item.id) ? [item.id] : [];
		}
		if (item.root !== this.host.folder()) {
			return [];
		}
		const ids = [editorPanelId(item.target), viewerPanelId(item.target)].filter((id) => api.getPanel(id));
		const active = api.activePanel?.id;
		return ids.sort((a, b) => Number(b === active) - Number(a === active));
	}

	/** The item standing for a panel in the current space, if any. */
	private itemOf(panelId: string): SpaceItem | undefined {
		const space = this.store.space;
		if (this.kindOf(panelId) === 'file') {
			const path = this.pathOf(panelId);
			const folder = this.host.folder();
			const find = (list: readonly SpaceNode[]): SpaceItem | undefined => {
				for (const node of list) {
					if (node.type === 'folder') {
						const inner = find(node.children);
						if (inner) {
							return inner;
						}
					} else if (node.kind === 'file' && node.target === path && node.root === folder) {
						return node;
					}
				}
				return undefined;
			};
			return find(space.favorites) ?? find(space.pinned) ?? find(space.tabs);
		}
		const at = locate(space, panelId);
		return at?.node.type === 'item' ? at.node : undefined;
	}

	private watchPanel(panel: IDockviewPanel): void {
		this.panelListeners.get(panel.id)?.forEach((d) => d.dispose());
		this.panelListeners.set(panel.id, [
			panel.api.onDidTitleChange(() => this.schedule()),
			panel.api.onDidParametersChange(() => this.schedule()),
		]);
	}

	private panelRemoved(panel: IDockviewPanel): void {
		this.panelListeners.get(panel.id)?.forEach((d) => d.dispose());
		this.panelListeners.delete(panel.id);
		if (this.paused) {
			return;
		}
		// Asked now, while the panel is still known to be what it was.
		const kind = this.kindOf(panel.id);
		const item = kind === 'other' ? undefined : this.itemOf(panel.id);
		if (item) {
			this.closed(item);
		}
		this.schedule();
	}

	/** An item's last panel closed: a tab of today goes, a bookmark goes back to its home. */
	private closed(item: SpaceItem): void {
		if (this.panelsOf(item).length) {
			return;
		}
		const space = this.store.space;
		const at = locate(space, item.id);
		if (!at) {
			return;
		}
		if (at.zone === 'tabs') {
			this.store.apply((s) => removeNode(s, space.id, item.id));
		} else if (item.kind === 'web' && item.home && item.target !== item.home) {
			this.store.apply((s) => updateItem(s, item.id, { target: item.home }));
		}
	}

	/** While a layout is replaced, panels go and come; `resume` reconciles once at the end. */
	pause(): void {
		this.paused = true;
	}

	resume(): void {
		this.paused = false;
		const space = this.store.space;
		for (const item of space.tabs) {
			if (!this.panelsOf(item).length) {
				this.store.apply((s) => removeNode(s, space.id, item.id));
			}
		}
		for (const panel of this.host.api.panels) {
			this.watchPanel(panel);
		}
		this.schedule();
	}

	/** Every panel nothing stands for becomes a tab of today; every item follows its panel. */
	private reconcile(): void {
		if (this.paused) {
			return;
		}
		const space = this.store.space;
		const folder = this.host.folder();
		for (const panel of this.host.api.panels) {
			const kind = this.kindOf(panel.id);
			if (kind === 'other') {
				continue;
			}
			const item = this.itemOf(panel.id);
			if (!item) {
				const title = panel.api.title ?? '';
				const fresh: SpaceItem | undefined =
					kind === 'web'
						? { type: 'item', id: panel.id, kind, title, target: browserPanel(panel.id)?.url ?? '' }
						: kind === 'terminal'
							? { type: 'item', id: panel.id, kind, title, target: terminalPanel(panel.id)?.cwd ?? '' }
							: folder
								? { type: 'item', id: mintId('i'), kind, title, target: this.pathOf(panel.id), root: folder }
								: undefined;
				if (fresh) {
					this.store.apply((s) => addTab(s, space.id, fresh));
				}
				continue;
			}
			// What the panel says now: its title, its icon, the page it shows.
			const params = (panel.params ?? {}) as TabParams;
			const icon = params.icon?.startsWith('data:image/') && params.icon.length <= limits.favicon ? params.icon : undefined;
			const title = (panel.api.title ?? '').slice(0, limits.title);
			const target = kind === 'web' ? (browserPanel(panel.id)?.url ?? item.target) : item.target;
			const patch: Partial<SpaceItem> = {};
			if (title && title !== item.title && kind !== 'file') {
				Object.assign(patch, { title });
			}
			if (icon && icon !== item.favicon) {
				Object.assign(patch, { favicon: icon });
			}
			if (target !== item.target) {
				Object.assign(patch, { target });
			}
			if (Object.keys(patch).length) {
				this.store.apply((s) => updateItem(s, item.id, patch));
			}
		}
	}

	/** Opens an item: its panel if it has one, a new one otherwise. */
	open(item: SpaceItem): void {
		const api = this.host.api;
		const panels = this.panelsOf(item);
		if (panels.length) {
			api.getPanel(panels[0]!)?.api.setActive();
			return;
		}
		const position = api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {};
		switch (item.kind) {
			case 'web':
				api.addPanel({ id: item.id, component: 'browser', tabComponent: 'icon', title: item.title || 'New Tab', params: { input: item.target || undefined }, ...position });
				break;
			case 'terminal':
				api.addPanel({ id: item.id, component: 'terminal', tabComponent: 'icon', title: item.title || 'Terminal', params: item.target ? { cwd: item.target } : {}, ...position });
				break;
			case 'file':
				if (item.root !== this.host.folder()) {
					notify(`${item.title} is in ${item.root}, which is not the open folder. Open that folder first.`, { level: 'warning' });
					return;
				}
				this.host.openFile(item.target);
				break;
		}
	}

	private async close(item: SpaceItem): Promise<void> {
		for (const id of this.panelsOf(item)) {
			if (!(await this.host.requestClose(id))) {
				return;
			}
		}
	}

	private async clearToday(): Promise<void> {
		for (const item of [...this.store.space.tabs]) {
			for (const id of this.panelsOf(item)) {
				if (!(await this.host.requestClose(id))) {
					return;
				}
			}
		}
		for (const row of [...this.rows.values()]) {
			if (row.kind === 'panel' && !(await this.host.requestClose(row.panelId))) {
				return;
			}
		}
	}

	// ----------------------------------------------------------------------------------------
	// Drawing
	// ----------------------------------------------------------------------------------------

	schedule(): void {
		if (!this.frame) {
			this.frame = requestAnimationFrame(() => {
				this.frame = 0;
				this.reconcile();
				this.render();
			});
		}
	}

	setMode(mode: SidebarMode): void {
		this.mode = mode;
		document.body.classList.toggle('side-mode-files', mode === 'files');
		document.body.classList.toggle('side-mode-tabs', mode === 'tabs');
		this.modeTabs.classList.toggle('active', mode === 'tabs');
		this.modeFiles.classList.toggle('active', mode === 'files');
		this.modeTabs.setAttribute('aria-pressed', String(mode === 'tabs'));
		this.modeFiles.setAttribute('aria-pressed', String(mode === 'files'));
		this.onMode?.(mode);
	}

	get currentMode(): SidebarMode {
		return this.mode;
	}

	/** Told when the mode changes, so the workbench can lay the pages out again. */
	onMode: ((mode: SidebarMode) => void) | undefined;

	private render(): void {
		const space = this.store.space;
		this.element.style.setProperty('--space-color', space.color);
		this.renderCard();
		this.renderFavs(space.favorites);
		this.spaceName.textContent = `${space.icon} ${space.name}`;
		const tree: HTMLElement[] = [];
		const walk = (list: readonly SpaceNode[], depth: number): void => {
			for (const node of list) {
				if (node.type === 'folder') {
					tree.push(this.row({ key: node.id, kind: 'folder', node, depth }));
					if (node.open) {
						walk(node.children, depth + 1);
					}
				} else {
					tree.push(this.row({ key: node.id, kind: 'item', item: node, zone: 'pinned', depth }));
				}
			}
		};
		walk(space.pinned, 0);
		arrange(this.pinned, tree, space.pinned.length ? [] : [this.pinnedEmpty]);
		const loose = this.host.api.panels.filter((p) => this.kindOf(p.id) === 'other').map((p) => this.row({ key: `panel:${p.id}`, kind: 'panel', panelId: p.id }));
		const todayRows = space.tabs.map((item) => this.row({ key: item.id, kind: 'item', item, zone: 'tabs', depth: 0 }));
		// Tabs of today first, newest on top; what no item stands for (a comparison) after them.
		const all = [...todayRows, ...loose];
		arrange(this.today, all, all.length ? [] : [this.todayEmpty]);
		this.openCount = all.length;
		this.renderToolbar();
		this.divider.classList.toggle('has-tabs', all.length > 0);
		// Forget rows that are gone.
		const shown = new Set<string>([...tree, ...all, ...this.favs.children].map((el) => (el as HTMLElement).dataset.key ?? ''));
		for (const key of [...this.elements.keys()]) {
			if (!shown.has(key)) {
				this.elements.delete(key);
				this.rows.delete(key);
			}
		}
	}

	private renderToolbar(): void {
		const browser = this.activeBrowser();
		const state = browser?.state;
		this.back.disabled = !state?.canGoBack;
		this.forward.disabled = !state?.canGoForward;
		this.reload.disabled = !browser;
		this.extensions.setTab(browser?.id);
		const loading = !!state?.loading;
		this.reload.replaceChildren(codicon(loading ? 'close' : 'refresh'));
		this.reload.title = loading ? 'Stop' : 'Reload';
		this.reload.setAttribute('aria-label', this.reload.title);
		const count = this.openCount;
		this.tabsBadge.hidden = count === 0;
		this.tabsBadge.textContent = count > 99 ? '99+' : String(count);
		this.modeTabs.title = count ? `Tabs: ${count} open` : 'Tabs';
		this.modeTabs.setAttribute('aria-label', this.modeTabs.title);
	}

	private renderFavs(favorites: readonly SpaceItem[]): void {
		const width = this.favs.clientWidth;
		const columns = favoriteColumns(width, favorites.length);
		this.favs.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
		this.favs.hidden = favorites.length === 0 && !this.dragging;
		this.favs.classList.toggle('empty', favorites.length === 0);
		arrange(this.favs, favorites.map((item) => this.tile(item)));
	}

	private tile(item: SpaceItem): HTMLElement {
		const key = `fav:${item.id}`;
		let element = this.elements.get(key);
		if (!element) {
			element = document.createElement('div');
			element.className = 'side-fav';
			element.dataset.key = key;
			element.draggable = true;
			element.tabIndex = 0;
			element.setAttribute('role', 'button');
			const slot = document.createElement('span');
			slot.className = 'side-icon';
			element.append(slot);
			this.elements.set(key, element);
		}
		this.rows.set(key, { key, kind: 'item', item, zone: 'favorites', depth: 0 });
		const panels = this.panelsOf(item);
		element.dataset.id = item.id;
		element.classList.toggle('open', panels.length > 0);
		element.classList.toggle('active', panels.includes(this.host.api.activePanel?.id ?? ''));
		element.title = item.title || item.target;
		element.setAttribute('aria-label', item.title || item.target);
		this.paintIcon(element.firstElementChild as HTMLElement, item, panels[0]);
		return element;
	}

	private row(row: Row): HTMLElement {
		let element = this.elements.get(row.key);
		if (!element) {
			element = document.createElement('div');
			element.className = 'side-row';
			element.dataset.key = row.key;
			element.tabIndex = -1;
			const chev = document.createElement('span');
			chev.className = 'side-chev';
			const icon = document.createElement('span');
			icon.className = 'side-icon';
			const title = document.createElement('span');
			title.className = 'side-title';
			const home = button('discard', 'Back to the pinned page', 'side-button side-row-button side-home');
			home.dataset.act = 'home';
			const dirty = codicon('circle-filled', 'side-dirty');
			const close = button('close', 'Close', 'side-button side-row-button side-close');
			close.dataset.act = 'close';
			element.append(chev, icon, title, home, dirty, close);
			this.elements.set(row.key, element);
		}
		this.rows.set(row.key, row);
		const [chev, iconSlot, title, home, , close] = [...element.children] as HTMLElement[];
		const depth = row.kind === 'panel' ? 0 : row.depth;
		element.style.setProperty('--depth', String(depth));
		element.draggable = row.kind !== 'panel' || row.panelId.startsWith('chat-tab-');
		element.classList.toggle('folder', row.kind === 'folder');
		if (row.kind === 'folder') {
			element.dataset.id = row.node.id;
			element.dataset.zone = 'pinned';
			chev!.replaceChildren(codicon(row.node.open ? 'chevron-down' : 'chevron-right'));
			iconSlot!.replaceChildren(codicon(row.node.open ? 'folder-opened' : 'folder'));
			if (!title!.querySelector('input')) {
				title!.textContent = row.node.name;
			}
			element.setAttribute('aria-expanded', String(row.node.open));
			element.title = row.node.name;
			for (const name of ['open', 'active', 'unloaded', 'dirty', 'attention', 'away']) {
				element.classList.remove(name);
			}
			// A folder has neither ↺ nor ×; a row made for one starts with both shown.
			home!.hidden = true;
			close!.hidden = true;
			return element;
		}
		chev!.replaceChildren();
		element.removeAttribute('aria-expanded');
		const panelId = row.kind === 'panel' ? row.panelId : this.panelsOf(row.item)[0];
		const panel = panelId ? this.host.api.getPanel(panelId) : undefined;
		const params = (panel?.params ?? {}) as TabParams;
		const active = !!panelId && this.host.api.activePanel?.id === panelId;
		element.classList.toggle('active', active);
		element.classList.toggle('open', !!panel);
		element.classList.toggle('dirty', !!params.dirty);
		element.classList.toggle('attention', !!params.attention);
		if (row.kind === 'panel') {
			delete element.dataset.id;
			delete element.dataset.zone;
			element.dataset.panel = row.panelId;
			const text = panel?.api.title ?? '';
			if (title!.textContent !== text) {
				title!.textContent = text;
			}
			element.title = text;
			this.paintCodicon(iconSlot!, params.icon ?? 'file', params.busy);
			close!.hidden = false;
			home!.hidden = true;
			element.classList.remove('unloaded', 'away');
			return element;
		}
		const item = row.item;
		element.dataset.id = item.id;
		element.dataset.zone = row.zone;
		delete element.dataset.panel;
		const text = row.kind === 'item' && item.kind === 'file' ? item.target.slice(item.target.lastIndexOf('/') + 1) : item.title || (item.kind === 'web' ? hostOf(item.target) || 'New Tab' : 'Terminal');
		if (title!.textContent !== text) {
			title!.textContent = text;
		}
		element.title = item.kind === 'web' ? `${item.title}\n${item.target}`.trim() : item.kind === 'file' ? item.target : item.target || text;
		this.paintIcon(iconSlot!, item, panelId);
		const pinned = row.zone !== 'tabs';
		const away = pinned && !!panel && item.kind === 'web' && !!item.home && item.target !== item.home;
		element.classList.toggle('unloaded', pinned && !panel);
		element.classList.toggle('away', away);
		home!.hidden = !away;
		close!.hidden = pinned && !panel;
		close!.title = pinned ? 'Close (stays in the sidebar)' : 'Close Tab';
		close!.setAttribute('aria-label', close!.title);
		return element;
	}

	private paintIcon(slot: HTMLElement, item: SpaceItem, panelId: string | undefined): void {
		const params = ((panelId ? this.host.api.getPanel(panelId)?.params : undefined) ?? {}) as TabParams;
		if (item.kind === 'file') {
			const id = fileIconId(item.target.slice(item.target.lastIndexOf('/') + 1), 'file');
			if (params.busy) {
				this.paintCodicon(slot, 'file', true);
			} else if (slot.dataset.shown !== `file-icon:${id}`) {
				slot.replaceChildren(fileIconElement(id));
				slot.dataset.shown = `file-icon:${id}`;
			}
			return;
		}
		if (item.kind === 'terminal') {
			this.paintCodicon(slot, 'terminal', params.busy);
			return;
		}
		const picture = params.icon?.startsWith('data:image/') ? params.icon : item.favicon;
		if (params.busy) {
			this.paintCodicon(slot, 'globe', true);
		} else if (picture) {
			if (slot.dataset.shown !== picture) {
				const img = document.createElement('img');
				img.src = picture;
				img.alt = '';
				slot.replaceChildren(img);
				slot.dataset.shown = picture;
			}
		} else {
			this.paintCodicon(slot, 'globe');
		}
	}

	private paintCodicon(slot: HTMLElement, icon: string, busy = false, tint?: string): void {
		const shown = `${busy ? 'busy' : icon}|${tint ?? ''}`;
		if (slot.dataset.shown === shown) {
			return;
		}
		slot.dataset.shown = shown;
		const glyph = busy ? codicon('loading', 'codicon-modifier-spin') : codicon(icon);
		if (tint && !busy) {
			glyph.style.color = tint;
		}
		slot.replaceChildren(glyph);
	}

	// ----------------------------------------------------------------------------------------
	// The address card
	// ----------------------------------------------------------------------------------------

	private buildCard(): void {
		this.card.className = 'side-card';
		this.cardText.className = 'side-card-text';
		this.cardHost.className = 'side-card-host';
		this.cardSub.className = 'side-card-sub';
		this.cardText.append(this.cardHost, this.cardSub);
		this.cardInput.className = 'side-card-input';
		this.cardInput.hidden = true;
		this.cardInput.spellcheck = false;
		this.cardInput.placeholder = 'Search or enter an address';
		this.cardInput.setAttribute('aria-label', 'Address');
		this.cardZoom.className = 'side-card-zoom';
		this.cardZoom.hidden = true;
		this.cardZoom.addEventListener('click', (event) => {
			event.stopPropagation();
			this.withBrowser((id) => window.hoverdeck.browser.zoom(id, 'reset'));
		});
		this.cardHint.className = 'side-card-hint';
		this.cardHint.hidden = true;
		this.cardHint.setAttribute('role', 'status');
		this.card.append(this.cardText, this.cardInput, this.cardZoom, this.cardCopy, this.cardMore);
		this.card.title = `Address (${keys('⌘L', 'Ctrl+L')})`;
		this.card.addEventListener('click', (event) => {
			if (!(event.target as HTMLElement).closest('button')) {
				this.focusAddress();
			}
		});
		this.cardCopy.addEventListener('click', (event) => {
			event.stopPropagation();
			void this.copyAddress();
		});
		this.cardMore.addEventListener('click', (event) => {
			event.stopPropagation();
			const browser = this.activeBrowser();
			if (browser) {
				toggleMenu(this.cardMore, browserPanel(browser.id)?.menuEntries() ?? [], 'Browser tab actions', event.detail === 0, 'end');
			}
		});
		this.cardInput.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' && !event.isComposing) {
				event.preventDefault();
				void this.go(this.cardInput.value);
			} else if (event.key === 'Escape') {
				event.preventDefault();
				this.stopEditing(true);
			}
		});
		this.cardInput.addEventListener('blur', () => this.stopEditing(false));
		this.cardSuggest = attachAddressSuggest(this.cardInput, this.card, {
			candidates: () => this.host.addressCandidates(),
			choose: (candidate) => {
				const panel = candidate.kind === 'tab' && candidate.id ? this.host.api.getPanel(candidate.id) : undefined;
				if (panel) {
					this.stopEditing(false);
					panel.api.setActive();
					window.hoverdeck.browser.focus(panel.id);
				} else {
					this.cardInput.value = candidate.url;
					void this.go(candidate.url);
				}
			},
		});
	}

	/**
	 * Focuses the address; answers whether the sidebar has it (it is shown, with tabs).
	 */
	focusAddress(): boolean {
		if (document.body.classList.contains('sidebar-hidden') || this.mode !== 'tabs') {
			return false;
		}
		const browser = this.activeBrowser();
		this.editing = true;
		this.card.classList.add('editing');
		this.cardText.hidden = true;
		this.cardInput.hidden = false;
		const url = browser?.state?.url;
		this.cardInput.value = url && url !== 'about:blank' ? url : '';
		focusField(this.cardInput, true);
		return true;
	}

	private stopEditing(refocusPage: boolean): void {
		if (!this.editing) {
			return;
		}
		this.editing = false;
		this.cardSuggest?.close();
		this.card.classList.remove('editing');
		this.cardText.hidden = false;
		this.cardInput.hidden = true;
		this.renderCard();
		const browser = this.activeBrowser();
		if (refocusPage && browser) {
			window.hoverdeck.browser.focus(browser.id);
		}
	}

	private async go(input: string): Promise<void> {
		const text = input.trim();
		if (!text) {
			return;
		}
		const browser = this.activeBrowser();
		if (!browser) {
			this.stopEditing(false);
			this.host.newBrowserTab(text);
			return;
		}
		const error = await window.hoverdeck.browser.navigate(browser.id, text);
		if (error) {
			this.say(error, 'error');
			return;
		}
		this.stopEditing(true);
	}

	private async copyAddress(): Promise<void> {
		const browser = this.activeBrowser();
		if (browser) {
			if (await window.hoverdeck.browser.copyAddress(browser.id)) {
				this.say('Address copied.');
			}
			return;
		}
		const panelId = this.host.api.activePanel?.id ?? '';
		if (this.kindOf(panelId) === 'file') {
			const absolute = await window.hoverdeck.workspace.absolute(this.pathOf(panelId));
			if (absolute) {
				window.hoverdeck.clipboard.writeText(absolute);
				this.say('Path copied.');
			}
		}
	}

	/** A line under the card: a refusal stays until the next edit, a confirmation goes by itself. */
	private say(text: string | undefined, kind: 'error' | 'info' = 'info'): void {
		clearTimeout(this.hintTimer);
		this.cardHint.hidden = !text;
		this.cardHint.textContent = text ?? '';
		this.cardHint.classList.toggle('error', kind === 'error');
		if (text && kind === 'info') {
			this.hintTimer = window.setTimeout(() => this.say(undefined), 2500);
		}
	}

	private renderCard(): void {
		if (this.editing) {
			return;
		}
		const panelId = this.host.api.activePanel?.id;
		const kind = panelId ? this.kindOf(panelId) : undefined;
		let main = 'Search or enter an address';
		let sub = '';
		const browser = this.activeBrowser();
		if (browser) {
			const url = browser.state?.url ?? '';
			if (url && url !== 'about:blank') {
				try {
					const parsed = new URL(url);
					main = parsed.hostname.replace(/^www\./, '') || url;
					sub = parsed.pathname.length > 1 || parsed.search ? `${parsed.pathname}${parsed.search}` : '';
				} catch {
					main = url;
				}
			}
		} else if (panelId && kind === 'file') {
			const path = this.pathOf(panelId);
			main = path.slice(path.lastIndexOf('/') + 1);
			sub = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
		} else if (panelId && kind === 'terminal') {
			main = 'Terminal';
			sub = terminalPanel(panelId)?.cwd ?? '';
		} else if (panelId) {
			main = this.host.api.getPanel(panelId)?.api.title ?? '';
		}
		this.card.classList.toggle('placeholder', !browser?.state?.url && kind !== 'file' && kind !== 'terminal' && !panelId);
		if (this.cardHost.textContent !== main) {
			this.cardHost.textContent = main;
		}
		if (this.cardSub.textContent !== sub) {
			this.cardSub.textContent = sub;
		}
		this.cardSub.hidden = !sub;
		const zoom = browser?.state?.zoom ?? 100;
		this.cardZoom.hidden = zoom === 100;
		this.cardZoom.textContent = `${zoom}%`;
		this.cardZoom.title = `Zoom ${zoom}%. Click to reset`;
		this.cardCopy.hidden = !(browser?.state?.url && browser.state.url !== 'about:blank') && kind !== 'file';
		this.cardCopy.title = kind === 'file' ? 'Copy path' : 'Copy address';
		this.cardMore.hidden = !browser;
	}

	private activeBrowser(): { id: string; state: BrowserTabState | undefined } | undefined {
		const id = this.host.api.activePanel?.id;
		const panel = id ? browserPanel(id) : undefined;
		return panel ? { id: panel.id, state: panel.tabState } : undefined;
	}

	private withBrowser(run: (id: string, state: BrowserTabState | undefined) => void): void {
		const browser = this.activeBrowser();
		if (browser) {
			run(browser.id, browser.state);
		}
	}

	// ----------------------------------------------------------------------------------------
	// Pointer, keys, menus
	// ----------------------------------------------------------------------------------------

	private rowAt(target: EventTarget | null): { element: HTMLElement; row: Row } | undefined {
		const element = (target as HTMLElement | null)?.closest<HTMLElement>('[data-key]');
		const row = element ? this.rows.get(element.dataset.key ?? '') : undefined;
		return element && row ? { element, row } : undefined;
	}

	private installEvents(): void {
		this.tabs.addEventListener('click', (event) => {
			const hit = this.rowAt(event.target);
			if (!hit) {
				return;
			}
			const act = (event.target as HTMLElement).closest<HTMLElement>('[data-act]')?.dataset.act;
			const { row } = hit;
			if (act === 'close') {
				event.stopPropagation();
				if (row.kind === 'panel') {
					void this.host.requestClose(row.panelId);
				} else if (row.kind === 'item') {
					void this.close(row.item);
				}
				return;
			}
			if (act === 'home' && row.kind === 'item' && row.item.home) {
				event.stopPropagation();
				const id = this.panelsOf(row.item)[0];
				if (id) {
					void window.hoverdeck.browser.navigate(id, row.item.home);
					this.host.api.getPanel(id)?.api.setActive();
				}
				return;
			}
			this.activate(row);
		});
		this.tabs.addEventListener('auxclick', (event) => {
			const hit = this.rowAt(event.target);
			if (event.button === 1 && hit) {
				event.preventDefault();
				if (hit.row.kind === 'panel') {
					void this.host.requestClose(hit.row.panelId);
				} else if (hit.row.kind === 'item') {
					void this.close(hit.row.item);
				}
			}
		});
		this.tabs.addEventListener('keydown', (event) => {
			const hit = this.rowAt(event.target);
			if (!hit || event.target !== hit.element) {
				return;
			}
			if (event.key === 'Enter' || event.key === ' ') {
				event.preventDefault();
				this.activate(hit.row);
			} else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				event.preventDefault();
				const all = [...this.tabs.querySelectorAll<HTMLElement>('.side-fav, .side-row')];
				const next = all[all.indexOf(hit.element) + (event.key === 'ArrowDown' ? 1 : -1)];
				next?.focus();
			} else if (event.key === 'F2' && hit.row.kind === 'folder') {
				event.preventDefault();
				this.rename(hit.row.node, hit.element);
			}
		});
		this.tabs.addEventListener('dblclick', (event) => {
			const hit = this.rowAt(event.target);
			if (hit?.row.kind === 'folder') {
				this.rename(hit.row.node, hit.element);
			} else if (event.target instanceof Node && this.spaceName.contains(event.target)) {
				this.renameSpace();
			}
		});
		this.tabs.addEventListener('contextmenu', (event) => {
			if ((event.target as HTMLElement).closest('.side-card')) {
				return;
			}
			event.preventDefault();
			const hit = this.rowAt(event.target);
			const at = { x: event.clientX, y: event.clientY };
			if (!hit) {
				if ((event.target as HTMLElement).closest('.side-scroll')) {
					openMenu(at, this.spaceMenu(), 'Space');
				}
				return;
			}
			openMenu(at, this.menuFor(hit.row, hit.element), 'Sidebar item');
		});
	}

	private activate(row: Row): void {
		if (row.kind === 'folder') {
			const space = this.store.space;
			this.store.apply((s) => setFolder(s, space.id, row.node.id, { open: !row.node.open }));
		} else if (row.kind === 'panel') {
			this.host.api.getPanel(row.panelId)?.api.setActive();
		} else {
			this.open(row.item);
		}
	}

	private menuFor(row: Row, element: HTMLElement): MenuEntry[] {
		const space = this.store.space;
		if (row.kind === 'panel') {
			return this.host.tabMenu(row.panelId);
		}
		if (row.kind === 'folder') {
			return [
				{ label: 'Rename', icon: 'edit', keys: 'F2', run: () => this.rename(row.node, element) },
				{ label: 'New Folder Inside', icon: 'new-folder', run: () => this.newFolder(row.node.id) },
				'separator',
				{ label: 'Delete Folder', icon: 'trash', run: () => this.store.apply((s) => removeNode(s, space.id, row.node.id)) },
			];
		}
		const item = row.item;
		const panels = this.panelsOf(item);
		const move = (target: DropTarget) => () => this.store.apply((s) => moveNode(s, space.id, item.id, target));
		const forget = (): void => {
			// A bookmark that is open stays open, as a tab of today.
			this.store.apply((s) => (panels.length ? moveNode(s, space.id, item.id, { zone: 'tabs' }) : removeNode(s, space.id, item.id)));
		};
		const placement: MenuEntry[] =
			row.zone === 'tabs'
				? [
					{ label: 'Pin to Sidebar', icon: 'pin', run: move({ zone: 'pinned' }) },
					{ label: 'Add to Favorites', icon: 'star-empty', run: move({ zone: 'favorites' }) },
				]
				: row.zone === 'pinned'
					? [
						{ label: 'Add to Favorites', icon: 'star-empty', run: move({ zone: 'favorites' }) },
						{ label: panels.length ? 'Unpin' : 'Delete Bookmark', icon: panels.length ? 'pinned' : 'trash', run: forget },
					]
					: [
						{ label: 'Move to Bookmarks', icon: 'pin', run: move({ zone: 'pinned' }) },
						{ label: panels.length ? 'Remove from Favorites' : 'Delete Favorite', icon: 'star-full', run: forget },
					];
		const tab = panels.length ? ['separator' as const, ...this.host.tabMenu(panels[0]!)] : [{ label: 'Open', icon: 'go-to-file', run: () => this.open(item) }, 'separator' as const];
		return panels.length ? [...placement, ...tab] : [...tab, ...placement];
	}

	private newFolder(parentId?: string): void {
		const space = this.store.space;
		const folder: SpaceFolder = { type: 'folder', id: mintId('f'), name: 'New Folder', open: true, children: [] };
		if (this.store.apply((s) => addFolder(s, space.id, folder, parentId))) {
			requestAnimationFrame(() => {
				const element = this.elements.get(folder.id);
				if (element) {
					this.rename(folder, element);
				}
			});
		}
	}

	/** An input in place of the folder's name: Enter or a click away keeps it, Escape does not. */
	private rename(folder: SpaceFolder, element: HTMLElement): void {
		const title = element.querySelector<HTMLElement>('.side-title');
		if (!title || title.querySelector('input')) {
			return;
		}
		const input = document.createElement('input');
		input.className = 'side-rename';
		input.value = folder.name;
		title.replaceChildren(input);
		input.focus();
		input.select();
		let done = false;
		const end = (keep: boolean): void => {
			if (done) {
				return;
			}
			done = true;
			const space = this.store.space;
			title.textContent = folder.name;
			if (keep && input.value.trim()) {
				this.store.apply((s) => setFolder(s, space.id, folder.id, { name: input.value }));
			}
			this.schedule();
		};
		input.addEventListener('keydown', (event) => {
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing) {
				end(true);
				element.focus();
			} else if (event.key === 'Escape') {
				end(false);
				element.focus();
			}
		});
		input.addEventListener('blur', () => end(true));
		input.addEventListener('click', (event) => event.stopPropagation());
	}

	/** The space heading's "…" menu (and the sidebar's own context menu), after Arc's. */
	private spaceMenu(): MenuEntry[] {
		const space = this.store.space;
		const spaces = this.store.state.spaces;
		return [
			{ label: 'New Folder', icon: 'new-folder', run: () => this.newFolder() },
			'separator',
			{ label: 'Change Space Icon…', icon: 'smiley', run: () => this.changeSpaceIcon() },
			{ label: 'Rename Space…', icon: 'edit', run: () => this.renameSpace() },
			{ label: 'Edit Theme Color…', icon: 'symbol-color', run: () => this.pickSpaceColor() },
			'separator',
			...(spaces.length > 1 ? spaces.map((other): MenuEntry => ({
				label: `${other.icon} ${other.name}`,
				checked: other.id === space.id,
				run: () => this.store.apply((s) => selectSpace(s, other.id)),
			})) : []),
			{ label: 'New Space', icon: 'add', enabled: spaces.length < limits.spaces, run: () => this.store.apply((s) => addSpace(s, mintId('s'))) },
			{ label: 'Delete Space…', icon: 'trash', enabled: spaces.length > 1, run: () => void this.deleteSpace() },
		];
	}

	private pickSpaceColor(): void {
		const space = this.store.space;
		const names = ['Violet', 'Green', 'Orange', 'Blue', 'Pink', 'Teal', 'Purple', 'Slate'];
		const anchor = this.spaceTitle.querySelector<HTMLElement>('.side-space-more') ?? this.spaceTitle;
		openMenu({ anchor, align: 'start' }, spaceColors.map((color, index): MenuEntry => ({
			label: names[index] ?? color,
			icon: 'circle-large-filled',
			checked: space.color === color,
			run: () => this.store.apply((s) => setSpace(s, space.id, { color })),
		})), 'Theme color');
	}

	/** The space's icon edited in place: one emoji, the first character typed or pasted. */
	private changeSpaceIcon(): void {
		const space = this.store.space;
		const input = document.createElement('input');
		input.className = 'side-rename side-rename-icon';
		input.value = space.icon;
		input.setAttribute('aria-label', 'Space icon: one emoji');
		input.title = 'One emoji (⌃⌘Space opens the picker)';
		this.spaceName.replaceChildren(input, document.createTextNode(` ${space.name}`));
		input.focus();
		input.select();
		let done = false;
		const end = (keep: boolean): void => {
			if (done) {
				return;
			}
			done = true;
			const first = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(input.value.trim())][0]?.segment;
			this.spaceName.textContent = `${space.icon} ${space.name}`;
			if (keep && first && first !== space.icon) {
				this.store.apply((s) => setSpace(s, space.id, { icon: first }));
			}
			this.schedule();
		};
		input.addEventListener('keydown', (event) => {
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing) {
				end(true);
			} else if (event.key === 'Escape') {
				end(false);
			}
		});
		input.addEventListener('blur', () => end(true));
	}

	private async deleteSpace(): Promise<void> {
		const space = this.store.space;
		const answer = await window.hoverdeck.ask({
			message: `Delete the space “${space.name}”?`,
			detail: 'Its bookmarks, favorites and folders go with it. Open tabs stay open.',
			buttons: ['Delete Space', 'Cancel'],
			cancelId: 1,
		});
		if (answer === 0) {
			this.store.apply((s) => removeSpace(s, space.id));
		}
	}

	private renameSpace(): void {
		const space = this.store.space;
		const input = document.createElement('input');
		input.className = 'side-rename';
		input.value = space.name;
		this.spaceName.replaceChildren(input);
		input.focus();
		input.select();
		let done = false;
		const end = (keep: boolean): void => {
			if (done) {
				return;
			}
			done = true;
			this.spaceName.textContent = `${space.icon} ${space.name}`;
			if (keep && input.value.trim()) {
				this.store.apply((s) => setSpace(s, space.id, { name: input.value }));
			}
			this.schedule();
		};
		input.addEventListener('keydown', (event) => {
			event.stopPropagation();
			if (event.key === 'Enter' && !event.isComposing) {
				end(true);
			} else if (event.key === 'Escape') {
				end(false);
			}
		});
		input.addEventListener('blur', () => end(true));
	}

	// ----------------------------------------------------------------------------------------
	// Drag and drop inside the sidebar
	// ----------------------------------------------------------------------------------------

	private clearMarks(): void {
		for (const element of this.tabs.querySelectorAll('.drop-before, .drop-after, .drop-into, .drop-zone')) {
			element.classList.remove('drop-before', 'drop-after', 'drop-into', 'drop-zone');
		}
	}

	private installDnd(): void {
		this.tabs.addEventListener('dragstart', (event) => {
			const hit = this.rowAt(event.target);
			if (hit?.row.kind === 'panel' && event.dataTransfer && this.host.dragPanel?.(hit.row.panelId)) {
				// A chat tab, back to the side chat: the host's drop zone takes it, not this list.
				event.dataTransfer.effectAllowed = 'move';
				event.dataTransfer.setData('application/x-hoverdeck-chat-panel', hit.row.panelId);
				return;
			}
			if (!hit || hit.row.kind === 'panel' || !event.dataTransfer) {
				event.preventDefault();
				return;
			}
			const id = hit.row.kind === 'folder' ? hit.row.node.id : hit.row.item.id;
			this.dragging = id;
			event.dataTransfer.effectAllowed = 'move';
			event.dataTransfer.setData(dragType, id);
			// A page's native view would take the pointer as it crosses into the workbench.
			freezeViews();
			this.tabs.classList.add('dragging');
			this.favs.hidden = false;
			requestAnimationFrame(() => hit.element.classList.add('dragged'));
		});
		this.tabs.addEventListener('dragend', () => {
			if (this.dragging === undefined) {
				return;
			}
			this.dragging = undefined;
			this.drop = undefined;
			this.clearMarks();
			this.tabs.classList.remove('dragging');
			for (const element of this.tabs.querySelectorAll('.dragged')) {
				element.classList.remove('dragged');
			}
			thawViews();
			this.schedule();
		});
		this.tabs.addEventListener('dragover', (event) => {
			if (!this.dragging) {
				return;
			}
			this.clearMarks();
			this.drop = this.targetAt(event);
			if (!this.drop) {
				return;
			}
			event.preventDefault();
			if (event.dataTransfer) {
				event.dataTransfer.dropEffect = 'move';
			}
		});
		this.tabs.addEventListener('drop', (event) => {
			const id = this.dragging;
			const target = this.drop;
			if (!id || !target) {
				return;
			}
			event.preventDefault();
			this.clearMarks();
			const space = this.store.space;
			this.store.apply((s) => moveNode(s, space.id, id, target));
		});
	}

	/** Where a drag over this point would land, marking it. */
	private targetAt(event: DragEvent): DropTarget | undefined {
		const id = this.dragging!;
		const space = this.store.space;
		const dragged = locate(space, id)?.node;
		const hit = this.rowAt(event.target);
		const zoneElement = (event.target as HTMLElement).closest<HTMLElement>('[data-zone]');
		if (hit && hit.row.kind !== 'panel') {
			const zone = (hit.row.kind === 'folder' ? 'pinned' : hit.row.zone) as Zone;
			const ref = hit.row.kind === 'folder' ? hit.row.node.id : hit.row.item.id;
			if (ref === id || (dragged?.type === 'folder' && zone !== 'pinned')) {
				return undefined;
			}
			const box = hit.element.getBoundingClientRect();
			if (zone === 'favorites') {
				const after = event.clientX > box.left + box.width / 2;
				hit.element.classList.add(after ? 'drop-after' : 'drop-before');
				return after ? { zone, after: ref } : { zone, before: ref };
			}
			if (hit.row.kind === 'folder' && event.clientY > box.top + box.height * 0.28 && event.clientY < box.bottom - box.height * 0.28) {
				hit.element.classList.add('drop-into');
				return { zone: 'pinned', into: ref };
			}
			const after = event.clientY > box.top + box.height / 2;
			hit.element.classList.add(after ? 'drop-after' : 'drop-before');
			return after ? { zone, after: ref } : { zone, before: ref };
		}
		const zone = zoneElement?.dataset.zone as Zone | undefined;
		if (!zone || (dragged?.type === 'folder' && zone !== 'pinned')) {
			return undefined;
		}
		zoneElement!.classList.add('drop-zone');
		return { zone };
	}
}
