import {
	createDockview,
	themeDark,
	themeLight,
	type DockviewApi,
	type DockviewGroupPanel,
	type DockviewTheme,
	type IContentRenderer,
	type IDockviewPanel,
	type IHeaderActionsRenderer,
	type IGroupHeaderProps,
} from 'dockview-core';
import '@vscode/codicons/dist/codicon.css';
import './vendor/dockview.css';
import './styles.css';
import type { AppCommand, ChatAction, ProjectHandover, ProjectTarget, TabId, WorkspaceState } from '../../shared/api';
import { BrowserPanel, browserPanel, openPages, relayoutBrowsers, setAddressCandidates, setTitleAddress, type BrowserPanelParams } from './browserPanel';
import type { SpaceItem, SpaceNode } from '../../shared/spaces';
import { SpaceStore } from './sidebar/spaceStore';
import { TabsSidebar, type SidebarMode } from './sidebar/tabsSidebar';
import { freezeViews, thawViews } from './freeze';
import { ChatPanel } from './chatPanel';
import { installTitleActions } from './titleActions';
import { ProjectBar } from './projectBar';
import { AddressBar } from './addressBar';
import { ChatTextPanel, chatTextPanelId, isChatTextParams, rememberChatText, type ChatTextParams } from './editor/chatTextPanel';
import { installDownloads } from './downloads';
import { codicon, IconTab, setCloseHandler, setTabMenu } from './iconTab';
import { keys, openMenu, toggleMenu, type MenuEntry } from './menu';
import { setTerminalLinkHandler, TerminalPanel, terminalPanel, type TerminalPanelParams } from './terminalPanel';
import { Explorer } from './explorer';
import { EditorPanel, editorPanel, editorPanelId, setCompareWithDisk, setEditorFolder, type EditorPanelParams } from './editor/editorPanel';
import { DiffPanel, diffPanel, diffPanelId, diffTitle, isDiffParams, type DiffPanelParams } from './editor/diffPanel';
import { dirtyDocs, dirtyDocsOf, dropDocumentScope, saveAll, setCompareHandler, setDocumentScope, settleUnsaved, type Doc } from './editor/documents';
import { setPaletteSource, showPalette, type PaletteCommand } from './palette';
import { notify } from './toasts';
import { showLauncher } from './launcher';
import { MetricsPanel, metricsPanelId } from './metricsPanel';
import { FiltersPanel, filtersPanelId, setFiltersOpener } from './filtersPanel';
import { pickOnPage } from './adblockShield';
import { ChatTabPanel, chatTabByKey, chatTabPanel, isChatTabParams, type ChatTabParams } from './chatTabPanel';
import { beginReturn, installChatTabDnd } from './chatTabDnd';
import { clearHistory, faviconFor, historyCandidates } from './history';
import { addExtension, checkExtensionUpdates, manageExtensions, webStoreHome } from './extensionCommands';
import type { Candidate } from '../../shared/launcherSuggest';
import { ViewerPanel, viewerPanel, viewerPanelId, type ViewerPanelParams } from './viewers/viewerPanel';
import { isTextKind, opensInViewer, setLinkOpener, setOpener, viewerKind, viewName, type OpenMode } from './viewers/kinds';

let workspace: WorkspaceState = { recent: [], projects: [] };
let explorer: Explorer;
let sidebar: TabsSidebar;
let chat: ChatPanel | undefined;
let projectBar: ProjectBar | undefined;
let addressBar: AddressBar | undefined;
/** The bookmarks and favorites of the space in front, for the New Tab box (set in `start`). */
let spaceStore: SpaceStore | undefined;

/**
 * Each open project keeps its own workbench (a dockview of its tabs), made the first time the
 * project comes to the front and kept, hidden, while another is in front: its terminals go on
 * running, its pages stay loaded, its editors keep their place. Switching projects is showing
 * another workbench, nothing is torn down; only closing a project disposes its own.
 */
interface Workbench {
	/** The project's folder, `''` with none. */
	readonly key: string;
	readonly element: HTMLElement;
	readonly api: DockviewApi;
	saveTimer: number;
	/** Its saved tabs were put back (lazily, the first time it came to the front). */
	restored: boolean;
	/** Its project is moving to another window, which saves its layout from now on. */
	leaving?: boolean;
}
const workbenches = new Map<string, Workbench>();
let current: Workbench | undefined;
/** The workbench in front's dockview: everything that opens a tab opens it here. */
let api: DockviewApi;
let workbenchHost: HTMLElement;
let makeWorkbench: (key: string) => Workbench;

/** The workbench that holds a panel, in front or not. */
function workbenchOf(panelId: string): Workbench | undefined {
	for (const wb of workbenches.values()) {
		if (wb.api.getPanel(panelId)) {
			return wb;
		}
	}
	return undefined;
}

class WelcomePanel implements IContentRenderer {
	readonly element = document.createElement('div');

	init(): void {
		this.element.className = 'panel-text';
		const { electron, chrome, node } = window.hoverdeck.versions;
		const intro = document.createElement('p');
		intro.textContent = `HoverDeck desktop. Electron ${electron}, Chromium ${chrome}, Node ${node}.`;
		const open = document.createElement('button');
		open.className = 'new-browser-tab primary-button';
		open.append(codicon('globe'), ' New browser tab');
		open.addEventListener('click', () => openBrowserTab());
		const shell = document.createElement('button');
		shell.className = 'new-terminal primary-button';
		shell.append(codicon('terminal'), ' New terminal');
		shell.addEventListener('click', () => openTerminal());
		const actions = document.createElement('div');
		actions.className = 'welcome-actions';
		actions.append(open, shell);
		const hints = document.createElement('p');
		hints.className = 'muted';
		hints.textContent = `${keys('⌘T', 'Ctrl+T')} new tab · ${keys('⌃⇧`', 'Ctrl+Shift+`')} new terminal · ${keys('⌘L', 'Ctrl+L')} address bar · ${keys('⌘W', 'Ctrl+W')} close · drag a tab onto an edge to split.`;
		const folder = document.createElement('p');
		folder.className = 'muted';
		folder.textContent = `${keys('⌘O', 'Ctrl+O')} open a folder · ${keys('⌘P', 'Ctrl+P')} go to a file · ${keys('⇧⌘P', 'Ctrl+Shift+P')} every command.`;
		this.element.append(intro, actions, hints, folder);
	}
}

/** "+" at the right of every group's tab bar: a new tab of either kind in that group. */
class GroupActions implements IHeaderActionsRenderer {
	readonly element = document.createElement('div');
	private group: DockviewGroupPanel | undefined;

	constructor() {
		this.element.className = 'group-actions';
		const add = document.createElement('button');
		add.className = 'group-action';
		add.title = 'New tab';
		add.setAttribute('aria-label', 'New tab');
		add.setAttribute('aria-haspopup', 'menu');
		add.append(codicon('add'));
		add.addEventListener('click', (event) => toggleMenu(add, [
			{ label: 'New Browser Tab', icon: 'globe', keys: keys('⌘T', 'Ctrl+T'), run: () => openBrowserTab(undefined, this.group) },
			{ label: 'New Terminal', icon: 'terminal', keys: keys('⌃⇧`', 'Ctrl+Shift+`'), run: () => openTerminal(this.group) },
		], 'New tab', event.detail === 0, 'end'));
		this.element.append(add);
	}

	init(params: IGroupHeaderProps): void {
		this.group = params.group as DockviewGroupPanel;
	}

	dispose(): void {}
}

function newTabId(): TabId {
	return `t-${crypto.randomUUID()}`;
}

/** A browser tab at `input` (what was typed); answers its id. `inactive` leaves the tab in front where it is. */
/**
 * ⌘T and New Tab: the box in the middle of the window (launcher.ts), with the address field and
 * its suggestions; the tab is made when something is chosen, in the group in front when it was
 * opened. Programmatic opens (a link, the chat) call `openBrowserTab` directly.
 */
/** What an address field can suggest: the open tabs, the space's bookmarks and the history. */
export function addressCandidates(): Candidate[] {
	// The item's own icon, else the one kept for its site (history.ts).
	const withIcon = (own: string | undefined, url: string): { favicon?: string } => {
		const favicon = own || faviconFor(url);
		return favicon ? { favicon } : {};
	};
	const flatten = (nodes: readonly SpaceNode[]): SpaceItem[] => nodes.flatMap((node) => node.type === 'folder' ? flatten(node.children) : [node]);
	const space = spaceStore?.space;
	const bookmarks: Candidate[] = space
		? [...space.favorites, ...flatten(space.pinned)].filter((item) => item.kind === 'web' && (item.home || item.target)).map((item) => ({
			kind: 'bookmark', url: item.home || item.target, title: item.title, ...withIcon(item.favicon, item.home || item.target),
		}))
		: [];
	const tabs: Candidate[] = openPages().filter((page) => api.getPanel(page.id)).map((page) => ({ kind: 'tab', url: page.url, title: page.title, id: page.id, ...withIcon(page.favicon, page.url) }));
	return [...tabs, ...bookmarks, ...historyCandidates()];
}

export function newTabFromLauncher(): void {
	// An empty tab in front has this very box in its page: a second one over it would add nothing.
	if (activeBrowser()?.focusStart()) {
		return;
	}
	const group = api.activeGroup;
	const candidates = addressCandidates();
	showLauncher({
		candidates: () => candidates,
		open: (input) => {
			openBrowserTab(input || undefined, group && api.getGroup(group.id) ? group : undefined);
		},
		switchTo: (id) => api.getPanel(id)?.api.setActive(),
	});
}

export function openBrowserTab(input?: string, group?: DockviewGroupPanel, inactive = false): TabId {
	const target = group ?? api.activeGroup;
	const params: BrowserPanelParams = { input };
	const id = newTabId();
	api.addPanel({
		id,
		component: 'browser',
		tabComponent: 'icon',
		title: 'New Tab',
		params,
		inactive,
		...(target ? { position: { referenceGroup: target } } : {}),
	});
	return id;
}

/**
 * A link (a terminal's, a Markdown preview's): a mini window, as every link is; only ⌘T and New
 * Tab make a browser tab. A tab still, where main would not open one (not a web address).
 */
function openLinkInMini(url: string): void {
	void window.hoverdeck.browser.openMini(url).then((opened) => {
		if (!opened) {
			openBrowserTab(url);
		}
	});
}

/** The Process Explorer: one tab per workbench, brought forward when it is already open. */
export function openProcessExplorer(): void {
	const open = api.getPanel(metricsPanelId);
	if (open) {
		open.api.setActive();
		return;
	}
	const target = api.activeGroup;
	api.addPanel({
		id: metricsPanelId,
		component: 'metrics',
		tabComponent: 'icon',
		title: 'Process Explorer',
		params: { icon: 'pulse' },
		...(target ? { position: { referenceGroup: target } } : {}),
	});
}

/** The user's own page filters: one tab per workbench, as the Process Explorer. */
function openFiltersPanel(): void {
	const open = api.getPanel(filtersPanelId);
	if (open) {
		open.api.setActive();
		return;
	}
	const target = api.activeGroup;
	api.addPanel({
		id: filtersPanelId,
		component: 'filters',
		tabComponent: 'icon',
		title: 'My Filters',
		params: { icon: 'eye-closed' },
		...(target ? { position: { referenceGroup: target } } : {}),
	});
}
setFiltersOpener(openFiltersPanel);

/** A terminal in `cwd`, else in the open folder, else in the home folder. */
export function openTerminal(group?: DockviewGroupPanel, cwd: string | undefined = workspace.folder): void {
	const target = group ?? api.activeGroup;
	const params: TerminalPanelParams = cwd ? { cwd } : {};
	api.addPanel({
		id: newTabId(),
		component: 'terminal',
		tabComponent: 'icon',
		title: 'Terminal',
		params,
		...(target ? { position: { referenceGroup: target } } : {}),
	});
}

/**
 * A file of the open folder in its tab, the existing one if it is open already: in its viewer
 * when it is a picture, a document, a recording or a table, as text otherwise (`mode` says
 * which). `toSide` opens it in a group beside the active one, as a preview beside its text.
 */
export function openFile(path: string, mode?: OpenMode, toSide = false): void {
	const viewer = mode ? mode === 'viewer' && !!viewerKind(path) : opensInViewer(path);
	const id = viewer ? viewerPanelId(path) : editorPanelId(path);
	const existing = api.getPanel(id);
	if (existing) {
		existing.api.setActive();
		return;
	}
	const params: EditorPanelParams | ViewerPanelParams = { path };
	const beside = toSide && api.activePanel ? { referencePanel: api.activePanel, direction: 'right' as const } : undefined;
	api.addPanel({
		id,
		component: viewer ? 'viewer' : 'file',
		tabComponent: 'icon',
		title: path.slice(path.lastIndexOf('/') + 1),
		params,
		...(beside ? { position: beside } : api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {}),
	});
}

/** Two texts side by side; the existing tab when the same comparison is open. */
/** Text from the chat, read-only; with `before`, the two compared. */
export function openChatText(title: string, name: string, text: string, before?: string): void {
	const params: ChatTextParams = { key: rememberChatText(text), title, name, ...(before !== undefined ? { before: rememberChatText(before) } : {}) };
	api.addPanel({
		id: chatTextPanelId(params),
		component: 'chatText',
		tabComponent: 'icon',
		title,
		params,
		...(api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {}),
	});
}

export function openDiff(params: DiffPanelParams): void {
	const id = diffPanelId(params);
	const existing = api.getPanel(id);
	if (existing) {
		existing.api.setActive();
		return;
	}
	api.addPanel({
		id,
		component: 'diff',
		tabComponent: 'icon',
		title: diffTitle(params),
		params,
		...(api.activeGroup ? { position: { referenceGroup: api.activeGroup } } : {}),
	});
}

/** The documents a tab holds: an editor's one, a comparison's one or two. */
function docsOf(panelId: string): Doc[] {
	const editor = editorPanel(panelId);
	if (editor) {
		return editor.doc ? [editor.doc] : [];
	}
	const viewer = viewerPanel(panelId);
	if (viewer) {
		return viewer.docs();
	}
	return diffPanel(panelId)?.docs ?? [];
}

/**
 * Closes a tab, asking first when it is the last one holding a file with unsaved changes.
 * Answers whether it closed.
 */
async function requestClose(panelId: string): Promise<boolean> {
	if (!api.getPanel(panelId)) {
		return true;
	}
	const last = docsOf(panelId).filter((doc) => doc.refs === 1 && doc.dirty);
	if (last.length && !(await settleUnsaved(last, 'closing it'))) {
		return false;
	}
	api.getPanel(panelId)?.api.close();
	return true;
}

/** Closes tabs one after another; stops at the first the user keeps. */
async function closePanels(ids: readonly string[]): Promise<void> {
	for (const id of ids) {
		if (!(await requestClose(id))) {
			return;
		}
	}
}

/**
 * Closes a project once its unsaved files are saved or given up. Switching to another project
 * asks nothing: its workbench and documents stay as they are, behind (`showWorkbench`).
 */
async function closeProject(folder: string | undefined): Promise<void> {
	if (await settleUnsaved(dirtyDocsOf(folder), 'the project closes')) {
		await (folder ? window.hoverdeck.workspace.closeProject(folder) : window.hoverdeck.workspace.open(null));
	}
}

function openProject(folder: string): void {
	void window.hoverdeck.workspace.open(folder);
}

/**
 * Moves a project to another window, its unsaved files settled first. Its pages and shells go
 * running: their tabs are listed in what is handed over, with the layout to put them back in
 * (a page as `adopted`, so the target does not load it again). This window then lets it go
 * without saving its layout, which is the target's to save now.
 */
async function moveProject(folder: string, target: ProjectTarget): Promise<void> {
	if (!(await settleUnsaved(dirtyDocsOf(folder), 'the project moves'))) {
		return;
	}
	const wb = workbenches.get(folder);
	const handover: { layout: string; browsers: TabId[]; terminals: TabId[] } = { layout: '', browsers: [], terminals: [] };
	if (wb?.restored) {
		const json = serializeLayout(wb.api) as { panels: Record<string, { contentComponent?: string; params?: Record<string, unknown> }> };
		for (const [id, panel] of Object.entries(json.panels)) {
			if (panel.contentComponent === 'browser') {
				panel.params = { adopted: true } satisfies BrowserPanelParams;
				handover.browsers.push(id);
			} else if (panel.contentComponent === 'terminal') {
				handover.terminals.push(id);
			} else if (panel.contentComponent === 'chatTab') {
				// Its conversations stay live: the target window takes the tab up by its identity.
				chatTabPanel(id)?.detach();
			}
		}
		handover.layout = JSON.stringify(json);
	}
	if (wb) {
		clearTimeout(wb.saveTimer);
		wb.saveTimer = 0;
		wb.leaving = true;
	}
	const error = await window.hoverdeck.workspace.move(folder, target, handover satisfies ProjectHandover);
	if (error) {
		if (wb) {
			wb.leaving = false;
			for (const panel of wb.api.panels) {
				chatTabPanel(panel.id)?.reattach();
			}
		}
		notify(error, { level: 'error' });
	}
}

/**
 * The layout a project came with from another window, written where its workbench reads it
 * before the workbench is made. States are applied in order, each after the handover before it.
 */
let applying = Promise.resolve();
let waiting = 0;
function receiveWorkspace(state: WorkspaceState): void {
	// Nothing to wait for: applied at once, as it always was.
	if (!waiting && !state.handover) {
		applyWorkspace(state);
		return;
	}
	waiting++;
	applying = applying.then(async () => {
		if (state.handover && state.folder) {
			const handover = await window.hoverdeck.workspace.takeHandover(state.folder).catch(() => undefined);
			if (handover?.layout && !workbenches.has(state.folder)) {
				localStorage.setItem(layoutKey(state.folder), handover.layout);
			}
		}
		applyWorkspace(state);
	}).finally(() => {
		waiting--;
	});
}

/** The file selected with Explorer → Select for Compare. */
let compareLeft: string | undefined;

function activeEditor(): EditorPanel | undefined {
	const id = api.activePanel?.id;
	return id ? editorPanel(id) : undefined;
}

function activeBrowser(): BrowserPanel | undefined {
	const id = api.activePanel?.id;
	return id ? browserPanel(id) : undefined;
}

function runCommand(command: AppCommand): void {
	// These end in a field, a terminal or a tree of ours: the keyboard comes here first, or a page
	// that had it keeps every key (keyboard.ts). The launcher, the palette and the address bars
	// take it themselves, as an overlay closed with nothing done gives it back.
	if (command === 'newTerminal' || command === 'clearTerminal' || command === 'focusExplorer' || (command === 'find' && !activeBrowser())) {
		window.hoverdeck.takeKeyboard();
	}
	const browser = activeBrowser();
	const editor = activeEditor();
	switch (command) {
		case 'newBrowserTab':
			newTabFromLauncher();
			break;
		case 'closeTab':
			if (api.activePanel) {
				void requestClose(api.activePanel.id);
			}
			break;
		case 'save': {
			const id = api.activePanel?.id ?? '';
			void (editorPanel(id) ?? diffPanel(id))?.save();
			break;
		}
		case 'saveAll':
			void saveAll();
			break;
		case 'revert':
			void editor?.revert();
			break;
		case 'compareWithSaved':
			if (editor) {
				openDiff({ kind: 'disk', path: editor.path });
			}
			break;
		case 'openPreview': {
			// From text to its view, beside it; from a view back to its text.
			const viewer = viewerPanel(api.activePanel?.id ?? '');
			if (editor && viewerKind(editor.path)) {
				openFile(editor.path, 'viewer', true);
			} else if (viewer && isTextKind(viewer.path)) {
				openFile(viewer.path, 'editor');
			}
			break;
		}
		case 'focusAddressBar':
			if (browser) {
				browser.focusAddress();
			} else {
				addressBar?.focus();
			}
			break;
		case 'reload':
		case 'hardReload':
			if (browser) {
				window.hoverdeck.browser.reload(browser.id, command === 'hardReload');
			}
			break;
		case 'goBack':
			if (browser) {
				window.hoverdeck.browser.back(browser.id);
			}
			break;
		case 'goForward':
			if (browser) {
				window.hoverdeck.browser.forward(browser.id);
			}
			break;
		case 'find':
			browser?.openFind();
			editor?.run('actions.find');
			break;
		case 'zoomIn':
		case 'zoomOut':
		case 'zoomReset':
			// In an editor, the editor's font: VS Code's own zoom keys do the same to its text.
			editor?.run(command === 'zoomIn' ? 'editor.action.fontZoomIn' : command === 'zoomOut' ? 'editor.action.fontZoomOut' : 'editor.action.fontZoomReset');
			if (browser) {
				window.hoverdeck.browser.zoom(browser.id, command === 'zoomIn' ? 'in' : command === 'zoomOut' ? 'out' : 'reset');
			}
			break;
		case 'devtools':
			if (browser) {
				window.hoverdeck.browser.devtools(browser.id, 'toggle');
			}
			break;
		case 'newTerminal':
			openTerminal();
			break;
		case 'clearTerminal': {
			const id = api.activePanel?.id;
			const terminal = id ? terminalPanel(id) : undefined;
			terminal?.clear();
			terminal?.focus();
			break;
		}
		case 'openFolder':
			void window.hoverdeck.workspace.choose();
			break;
		case 'closeFolder':
			void closeProject(workspace.folder);
			break;
		case 'toggleSidebar':
			setSidebar(document.body.classList.contains('sidebar-hidden'));
			break;
		case 'toggleChat':
			chat?.toggle();
			break;
		case 'processExplorer':
			openProcessExplorer();
			break;
		case 'hideElement':
		case 'findAds':
			if (browser) {
				void pickOnPage(browser.id, command === 'findAds' ? 'scan' : 'element');
			}
			break;
		case 'filters':
			openFiltersPanel();
			break;
		case 'focusExplorer':
			setSidebar(true);
			sidebar.setMode('files');
			explorer.focus();
			break;
		case 'quickOpen':
			showPalette('');
			break;
		case 'commandPalette':
			showPalette('>');
			break;
	}
}

/**
 * A browser tab into a mini window of its own (main/miniWindow.ts): its page moves as it is and
 * the tab leaves the workbench, and so the sidebar's list; "Open as Tab" there brings it back.
 */
async function openInMiniWindow(panelId: string): Promise<void> {
	const panel = browserPanel(panelId);
	if (!panel) {
		return;
	}
	panel.detach();
	if (await window.hoverdeck.browser.popOut(panelId)) {
		workbenchOf(panelId)?.api.getPanel(panelId)?.api.close();
	} else {
		panel.reattach();
	}
}

/**
 * What the chat asks of its tabs in the workbench (`ChatAction` `panel…`): a conversation or a
 * terminal moved out of the side chat into a tab of its own, and that tab kept in step.
 */
function chatTabAction(action: Extract<ChatAction, { kind: `panel${string}` }>): void {
	const tab = chatTabByKey(action.key);
	const panel = (): IDockviewPanel | undefined => {
		const id = [...workbenches.values()].flatMap((wb) => wb.api.panels).find((p) => chatTabPanel(p.id) === tab)?.id;
		return id ? workbenchOf(id)?.api.getPanel(id) : undefined;
	};
	switch (action.kind) {
		case 'panelOpen': {
			const params: ChatTabParams = { key: action.key, icon: 'comment-discussion' };
			api.addPanel({ id: `chat-tab-${crypto.randomUUID()}`, component: 'chatTab', tabComponent: 'icon', title: action.title || 'Chat', params });
			return;
		}
		case 'panelIdentity':
			panel()?.api.updateParameters({ key: action.key, identity: action.identity });
			return;
		case 'panelTitle': {
			const found = panel();
			if (found) {
				found.api.setTitle(action.title);
				found.api.updateParameters({ ...(found.params as ChatTabParams), icon: action.icon });
			}
			return;
		}
		case 'panelReload':
			tab?.load();
			return;
		case 'panelReveal':
			panel()?.api.setActive();
			tab?.focus();
			return;
		case 'panelClose':
			tab?.closeFromChat();
	}
}

/** Moves a tab into a new group beside its own. */
function splitPanel(panelId: string, direction: 'right' | 'below'): void {
	const panel = api.getPanel(panelId);
	if (panel && panel.group.panels.length > 1) {
		const group = api.addGroup({ referencePanel: panel, direction });
		panel.api.moveTo({ group });
	}
}

/** Everything the palette offers, worded as VS Code words it. */
function paletteCommands(): PaletteCommand[] {
	const browser = activeBrowser;
	const active = (): string | undefined => api.activePanel?.id;
	const run = (command: AppCommand) => () => runCommand(command);
	const several = (): boolean => (api.activePanel?.group.panels.length ?? 0) > 1;
	return [
		{ id: 'quickOpen', label: 'Go to File…', keys: keys('⌘P', 'Ctrl+P'), run: run('quickOpen') },
		{ id: 'openFolder', label: 'File: Open Folder…', keys: keys('⌘O', 'Ctrl+O'), run: run('openFolder') },
		{ id: 'closeFolder', label: 'File: Close Folder', run: run('closeFolder'), when: () => !!workspace.folder },
		...workspace.recent.filter((f) => f !== workspace.folder).map((folder) => ({
			id: `recent:${folder}`,
			label: `File: Open Recent Folder — ${folder}`,
			run: () => openProject(folder),
		})),
		{ id: 'save', label: 'File: Save', keys: keys('⌘S', 'Ctrl+S'), run: run('save'), when: () => !!activeEditor() || !!diffPanel(active() ?? '') },
		{ id: 'saveAll', label: 'File: Save All', keys: keys('⌥⌘S', 'Ctrl+Alt+S'), run: run('saveAll'), when: () => dirtyDocs().length > 0 },
		{ id: 'revert', label: 'File: Revert File', run: run('revert'), when: () => !!activeEditor()?.doc },
		{ id: 'compareWithSaved', label: 'File: Compare with Saved', run: run('compareWithSaved'), when: () => !!activeEditor()?.doc },
		{ id: 'openPreview', label: 'View: Open Preview to the Side', keys: keys('⇧⌘V', 'Ctrl+Shift+V'), run: run('openPreview'), when: () => !!viewerKind(activeEditor()?.path ?? '') },
		{ id: 'openInEditor', label: 'View: Open in Editor', keys: keys('⇧⌘V', 'Ctrl+Shift+V'), run: run('openPreview'), when: () => isTextKind(viewerPanel(api.activePanel?.id ?? '')?.path ?? '') },
		{ id: 'newBrowserTab', label: 'Browser: New Tab', keys: keys('⌘T', 'Ctrl+T'), run: run('newBrowserTab') },
		{ id: 'clearHistory', label: 'Browser: Clear Browsing History', run: () => clearHistory() },
		{ id: 'extensionsManage', label: 'Extensions: Manage Extensions', run: () => void manageExtensions((url) => openBrowserTab(url)) },
		{ id: 'extensionsAdd', label: 'Extensions: Add from the Chrome Web Store…', run: () => void addExtension((url) => openBrowserTab(url)) },
		{ id: 'extensionsStore', label: 'Extensions: Open the Chrome Web Store', run: () => openBrowserTab(webStoreHome) },
		{ id: 'extensionsUpdate', label: 'Extensions: Check for Updates', run: () => void checkExtensionUpdates() },
		{ id: 'newTerminal', label: 'Terminal: New Terminal', keys: keys('⌃⇧`', 'Ctrl+Shift+`'), run: run('newTerminal') },
		{ id: 'clearTerminal', label: 'Terminal: Clear', keys: keys('⌘K', ''), run: run('clearTerminal'), when: () => !!terminalPanel(active() ?? '') },
		{ id: 'toggleSidebar', label: 'View: Toggle Sidebar', keys: keys('⌘B', 'Ctrl+B'), run: run('toggleSidebar') },
		{ id: 'toggleChat', label: 'View: Toggle Chat', keys: keys('⌥⌘B', 'Ctrl+Alt+B'), run: run('toggleChat') },
		{ id: 'processExplorer', label: 'Developer: Open Process Explorer', run: run('processExplorer') },
		{ id: 'hideElement', label: 'Ad Blocker: Hide Element on Page…', keys: keys('⌥⇧⌘H', 'Ctrl+Alt+Shift+H'), run: run('hideElement'), when: () => !!browser() },
		{ id: 'findAds', label: 'Ad Blocker: Find Ads on Page…', run: run('findAds'), when: () => !!browser() },
		{ id: 'filters', label: 'Ad Blocker: My Filters', run: run('filters') },
		{ id: 'chatLeft', label: 'View: Move Chat to the Left of the Content', run: () => chat?.setSide('left'), when: () => chat?.side !== 'left' },
		{ id: 'chatRight', label: 'View: Move Chat to the Right of the Content', run: () => chat?.setSide('right'), when: () => chat?.side === 'left' },
		{ id: 'focusExplorer', label: 'View: Show Explorer', keys: keys('⇧⌘E', 'Ctrl+Shift+E'), run: run('focusExplorer') },
		{ id: 'showTabs', label: 'View: Show Tabs in the Sidebar', run: () => {
			setSidebar(true);
			sidebar.setMode('tabs');
		} },
		{ id: 'toggleFullScreen', label: 'View: Toggle Full Screen', keys: keys('⌃⌘F', 'F11'), run: () => window.hoverdeck.fullScreen.toggle() },
		{ id: 'toggleTabBars', label: 'View: Toggle Tab and Address Bars Above the Content', run: () => setTabBars(!document.body.classList.contains('tab-bars')) },
		{ id: 'closeTab', label: 'View: Close Tab', keys: keys('⌘W', 'Ctrl+W'), run: run('closeTab'), when: () => !!api.activePanel },
		{ id: 'splitRight', label: 'View: Split Tab Right', run: () => splitPanel(active() ?? '', 'right'), when: several },
		{ id: 'splitDown', label: 'View: Split Tab Down', run: () => splitPanel(active() ?? '', 'below'), when: several },
		{ id: 'revealFile', label: 'File: Reveal Active File in Explorer', run: () => {
			const id = active() ?? '';
			setSidebar(true);
			sidebar.setMode('files');
			void explorer.reveal(id.slice('file:'.length));
		}, when: () => (active() ?? '').startsWith('file:') },
		{ id: 'focusAddressBar', label: 'Browser: Focus Address Bar', keys: keys('⌘L', 'Ctrl+L'), run: run('focusAddressBar'), when: () => !!browser() },
		{ id: 'reload', label: 'Browser: Reload Page', keys: keys('⌘R', 'Ctrl+R'), run: run('reload'), when: () => !!browser() },
		{ id: 'hardReload', label: 'Browser: Reload Page Ignoring Cache', keys: keys('⇧⌘R', 'Ctrl+Shift+R'), run: run('hardReload'), when: () => !!browser() },
		{ id: 'goBack', label: 'Browser: Back', keys: keys('⌘[', 'Alt+Left'), run: run('goBack'), when: () => !!browser() },
		{ id: 'goForward', label: 'Browser: Forward', keys: keys('⌘]', 'Alt+Right'), run: run('goForward'), when: () => !!browser() },
		{ id: 'find', label: 'Browser: Find in Page', keys: keys('⌘F', 'Ctrl+F'), run: run('find'), when: () => !!browser() },
		{ id: 'zoomIn', label: 'Browser: Zoom In', keys: keys('⌘+', 'Ctrl++'), run: run('zoomIn'), when: () => !!browser() },
		{ id: 'zoomOut', label: 'Browser: Zoom Out', keys: keys('⌘−', 'Ctrl+−'), run: run('zoomOut'), when: () => !!browser() },
		{ id: 'zoomReset', label: 'Browser: Actual Size', keys: keys('⌘0', 'Ctrl+0'), run: run('zoomReset'), when: () => !!browser() },
		{ id: 'devtools', label: 'Browser: Toggle Developer Tools', keys: keys('⌥⌘I', 'Ctrl+Shift+I'), run: run('devtools'), when: () => !!browser() },
		{ id: 'copyAddress', label: 'Browser: Copy Address', run: () => void browser()?.copyAddress(), when: () => !!browser()?.url },
		{ id: 'openExternal', label: 'Browser: Open in Default Browser', run: () => void browser()?.openExternal(), when: () => !!browser()?.url },
	];
}

// ---------------------------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------------------------

const sidebarKey = 'hoverdeck.sidebar';
/**
 * Started by a check written before the tab sidebar: with nothing stored, the tab strips are
 * shown and the sidebar shows the Explorer. A stored choice still wins.
 */
const classicLayout = location.hash === '#layout=classic';

interface SidebarState {
	readonly shown: boolean;
	readonly width: number;
	readonly mode: SidebarMode;
}

function readSidebar(): SidebarState {
	try {
		const value = JSON.parse(localStorage.getItem(sidebarKey) ?? '{}') as { shown?: unknown; width?: unknown; mode?: unknown };
		return {
			shown: value.shown !== false,
			width: typeof value.width === 'number' && value.width >= 160 && value.width <= 600 ? value.width : 260,
			mode: value.mode === 'files' || (value.mode === undefined && classicLayout) ? 'files' : 'tabs',
		};
	} catch {
		return { shown: true, width: 260, mode: classicLayout ? 'files' : 'tabs' };
	}
}

function writeSidebar(change: Partial<SidebarState>): void {
	localStorage.setItem(sidebarKey, JSON.stringify({ ...readSidebar(), ...change }));
}

function setSidebar(shown: boolean, width = readSidebar().width): void {
	document.body.classList.toggle('sidebar-hidden', !shown);
	document.documentElement.style.setProperty('--sidebar-width', `${width}px`);
	writeSidebar({ shown, width });
	relayoutBrowsers();
}

/**
 * dockview's tab strips above the content and each page's own address bar, off by default: the
 * sidebar is the list of tabs, the title bar has the address. Kept as a choice for whoever wants
 * them (pages side by side, each with its address).
 */
const tabBarsKey = 'hoverdeck.tabBars';
function setTabBars(shown: boolean): void {
	document.body.classList.toggle('tab-bars', shown);
	localStorage.setItem(tabBarsKey, shown ? 'shown' : 'hidden');
	relayoutBrowsers();
}

/** The sash between the sidebar and the workbench; pages are frozen while it moves. */
function installSidebarSash(sash: HTMLElement): void {
	sash.addEventListener('pointerdown', (event) => {
		if (event.button !== 0) {
			return;
		}
		event.preventDefault();
		sash.setPointerCapture(event.pointerId);
		sash.classList.add('dragging');
		freezeViews();
		// Measured from the sidebar's own left edge.
		const left = document.getElementById('sidebar')!.getBoundingClientRect().left;
		const move = (e: PointerEvent): void => setSidebar(true, Math.round(Math.min(600, Math.max(160, e.clientX - left))));
		const up = (): void => {
			sash.removeEventListener('pointermove', move);
			sash.classList.remove('dragging');
			thawViews();
		};
		sash.addEventListener('pointermove', move);
		sash.addEventListener('pointerup', up, { once: true });
		sash.addEventListener('pointercancel', up, { once: true });
	});
	sash.addEventListener('dblclick', () => setSidebar(true, 260));
}

// ---------------------------------------------------------------------------------------------
// Layout, kept per folder
// ---------------------------------------------------------------------------------------------

const layoutKey = (folder: string | undefined): string => `hoverdeck.layout:${folder ?? ''}`;
/** No saving while a layout is being torn down or put back: it would save the half-built one. */
let restoring = false;

/** The layout as dockview writes it, each panel's parameters cut to what reopens it. */
function serializeLayout(from: DockviewApi): unknown {
	const json = from.toJSON() as unknown as { grid?: { maximizedNode?: unknown }; panels: Record<string, { contentComponent?: string; params?: Record<string, unknown> }> };
	for (const [id, panel] of Object.entries(json.panels)) {
		const params = panel.params ?? {};
		switch (panel.contentComponent) {
			case 'browser': {
				const url = browserPanel(id)?.url ?? (typeof params.input === 'string' ? params.input : undefined);
				panel.params = url ? { input: url } : {};
				break;
			}
			case 'terminal':
				panel.params = typeof params.cwd === 'string' ? { cwd: params.cwd } : {};
				break;
			case 'file':
			case 'viewer':
				panel.params = { path: params.path };
				break;
			case 'diff':
				panel.params = isDiffParams(params) ? { ...params } : {};
				break;
			case 'metrics':
				panel.params = { icon: 'pulse' };
				break;
			case 'filters':
				panel.params = { icon: 'eye-closed' };
				break;
			case 'chatTab':
				// Its provider's identity: main finds the chat tab again by it.
				panel.params = isChatTabParams(params) && params.identity ? { identity: params.identity, icon: params.icon ?? 'comment-discussion' } : {};
				break;
			case 'chatText':
				// Only the keys: the texts are in memory and are not saved.
				panel.params = isChatTextParams(params) ? { key: params.key, title: params.title, name: params.name, ...(params.before ? { before: params.before } : {}) } : {};
				break;
			default:
				panel.params = { icon: 'home' };
		}
	}
	return json;
}

function saveLayout(wb: Workbench | undefined = current): void {
	if (!wb) {
		return;
	}
	clearTimeout(wb.saveTimer);
	wb.saveTimer = 0;
	if (!restoring && wb.restored && !wb.leaving) {
		localStorage.setItem(layoutKey(wb.key || undefined), JSON.stringify(serializeLayout(wb.api)));
	}
}

function scheduleSave(wb: Workbench): void {
	if (!restoring && !wb.saveTimer) {
		wb.saveTimer = window.setTimeout(() => saveLayout(wb), 400);
	}
}

/** The tabs this folder had when it was last open, or the welcome tab; into its own workbench. */
function restoreLayout(wb: Workbench): void {
	restoring = true;
	try {
		wb.api.clear();
		const saved = localStorage.getItem(layoutKey(wb.key || undefined));
		if (saved) {
			try {
				wb.api.fromJSON(JSON.parse(saved));
			} catch {
				// A layout this build cannot read: start from the welcome tab.
				wb.api.clear();
			}
		}
		if (wb.api.panels.length === 0) {
			wb.api.addPanel({ id: 'welcome', component: 'welcome', tabComponent: 'icon', title: 'Welcome', params: { icon: 'home' } });
		}
	} finally {
		restoring = false;
		wb.restored = true;
	}
}

/**
 * Brings a project's workbench to the front, making it (and putting its tabs back) the first
 * time. The one behind stays as it is, drawn with `visibility: hidden` so nothing in it is
 * measured as gone: an editor keeps its size, a terminal its columns, and its pages leave the
 * window (`behind` in browserPanel.ts) while they keep running.
 */
function showWorkbench(folder: string | undefined): void {
	const key = folder ?? '';
	if (current?.key === key && current.restored) {
		return;
	}
	const before = current;
	const wb = workbenches.get(key) ?? makeWorkbench(key);
	sidebar.pause();
	try {
		if (before && before !== wb) {
			saveLayout(before);
			// The keyboard leaves with it: a key pressed now must not reach a hidden editor.
			if (before.element.contains(document.activeElement)) {
				(document.activeElement as HTMLElement).blur();
			}
			before.element.classList.add('workbench-hidden');
			before.element.inert = true;
		}
		current = wb;
		api = wb.api;
		wb.element.classList.remove('workbench-hidden');
		wb.element.inert = false;
		setDocumentScope(folder);
		if (!wb.restored) {
			restoreLayout(wb);
		}
	} finally {
		sidebar.resume();
	}
	addressBar?.schedule();
	window.hoverdeck.browser.setActive(api.activePanel?.id ?? null);
	relayoutBrowsers();
}

/** A project closed: its workbench goes, its terminals and pages with it; its tabs are kept for next time. */
function dropWorkbench(key: string): void {
	const wb = workbenches.get(key);
	if (!wb || wb === current) {
		return;
	}
	saveLayout(wb);
	workbenches.delete(key);
	restoring = true;
	try {
		wb.api.dispose();
	} finally {
		restoring = false;
	}
	wb.element.remove();
	dropDocumentScope(key || undefined);
}

function applyWorkspace(state: WorkspaceState): void {
	workspace = state;
	explorer.setState(state);
	setEditorFolder(state.folder);
	document.title = state.name ? `${state.name} — HoverDeck` : 'HoverDeck';
	projectBar?.update(state);
	showWorkbench(state.folder);
	const open = new Set(state.projects.map((p) => p.path));
	for (const key of [...workbenches.keys()]) {
		if (key !== (state.folder ?? '') && !open.has(key)) {
			dropWorkbench(key);
		}
	}
}

/**
 * A page's view is a native layer over the window, so drag events over it go to the page.
 * While a tab or group is dragged every view is hidden and a picture of it shown in its
 * place, which is what VS Code does for overlays too.
 */
let dragging = false;
function dragStarted(): void {
	if (!dragging) {
		dragging = true;
		freezeViews();
	}
}
function installDragFreeze(): void {
	const end = (): void => {
		if (dragging) {
			dragging = false;
			thawViews();
		}
	};
	document.addEventListener('dragend', end, true);
	document.addEventListener('drop', () => setTimeout(end), true);
}

/** A tab's context menu: closing, splitting, and the browser actions for a browser tab. */
function tabMenuEntries(panelId: string): MenuEntry[] {
	const panel = api.getPanel(panelId);
	if (!panel) {
		return [];
	}
	const siblings = panel.group.panels;
	const index = siblings.indexOf(panel);
	const split = (direction: 'right' | 'below'): void => splitPanel(panelId, direction);
	const browser = browserPanel(panelId);
	const terminal = terminalPanel(panelId);
	const editor = editorPanel(panelId);
	const viewer = viewerPanel(panelId);
	return [
		{ label: 'Close', keys: keys('⌘W', 'Ctrl+W'), run: () => void requestClose(panelId) },
		{ label: 'Close Others', enabled: siblings.length > 1, run: () => void closePanels(siblings.filter((p) => p !== panel).map((p) => p.id)) },
		{ label: 'Close to the Right', enabled: index < siblings.length - 1, run: () => void closePanels(siblings.slice(index + 1).map((p) => p.id)) },
		...(editor?.doc
			? [
				'separator' as const,
				{ label: 'Save', icon: 'save', keys: keys('⌘S', 'Ctrl+S'), run: () => void editor.save() },
				{ label: 'Revert File', icon: 'discard', run: () => void editor.revert() },
				{ label: 'Compare with Saved', icon: 'diff', run: () => openDiff({ kind: 'disk', path: editor.path }) },
				...(viewerKind(editor.path) ? [{ label: `Open ${viewName(editor.path)} to the Side`, icon: 'open-preview', keys: keys('⇧⌘V', 'Ctrl+Shift+V'), run: () => openFile(editor.path, 'viewer', true) }] : []),
			]
			: []),
		...(viewer ? ['separator' as const, ...viewer.menuEntries()] : []),
		'separator',
		// Moving a tab to a new group of its own: with one tab, there is nothing to split.
		{ label: 'Split Right', icon: 'split-horizontal', enabled: siblings.length > 1, run: () => split('right') },
		{ label: 'Split Down', icon: 'split-vertical', enabled: siblings.length > 1, run: () => split('below') },
		...(browser
			? [
				'separator' as const,
				{ label: 'Reload', icon: 'refresh', run: () => window.hoverdeck.browser.reload(browser.id) },
				{ label: 'Duplicate', icon: 'copy', enabled: !!browser.url, run: () => openBrowserTab(browser.url, panel.group) },
				{ label: 'Open in Mini Window', icon: 'window', run: () => void openInMiniWindow(panelId) },
				{ label: 'Copy Address', enabled: !!browser.url, run: () => void browser.copyAddress() },
			]
			: []),
		...(terminal ? ['separator' as const, { label: 'Clear Terminal', icon: 'clear-all', keys: keys('⌘K', ''), run: () => terminal.clear() }] : []),
		...(panelId.startsWith('file:')
			? ['separator' as const, { label: 'Reveal in Explorer', icon: 'list-tree', run: () => {
				setSidebar(true);
				sidebar.setMode('files');
				void explorer.reveal(panelId.slice('file:'.length));
			} }]
			: []),
	];
}

function themeFor(dark: boolean): DockviewTheme {
	return dark ? themeDark : themeLight;
}

async function start(): Promise<void> {
	const host = document.getElementById('workbench');
	const aside = document.getElementById('sidebar');
	const sash = document.getElementById('sidebar-sash');
	const chatAside = document.getElementById('chat');
	const chatSash = document.getElementById('chat-sash');
	if (!host || !aside || !sash || !chatAside || !chatSash) {
		throw new Error('The workbench elements are missing from index.html');
	}
	const scheme = window.matchMedia('(prefers-color-scheme: dark)');
	document.body.classList.add(`platform-${window.hoverdeck.platform}`);

	workbenchHost = host;
	// Which panel is in front, for the chat's agents (`activeBrowserTab`) and its suggestions.
	let reportedActive: TabId | null | undefined;
	const options = {
		theme: themeFor(scheme.matches),
		createComponent: ({ id, name }) => {
			switch (name) {
				case 'browser':
					return new BrowserPanel(id);
				case 'terminal':
					return new TerminalPanel(id);
				case 'file':
					return new EditorPanel(id);
				case 'viewer':
					return new ViewerPanel(id);
				case 'diff':
					return new DiffPanel(id);
				case 'chatText':
					return new ChatTextPanel(id);
				case 'metrics':
					return new MetricsPanel();
				case 'filters':
					return new FiltersPanel();
				case 'chatTab':
					return new ChatTabPanel(id);
				default:
					return new WelcomePanel();
			}
		},
		createTabComponent: ({ name }: { name: string }) => (name === 'icon' ? new IconTab() : undefined),
		createRightHeaderActionComponent: () => new GroupActions(),
	} satisfies Parameters<typeof createDockview>[1];
	makeWorkbench = (key) => {
		const element = document.createElement('div');
		element.className = 'workbench-project';
		element.dataset.project = key;
		workbenchHost.append(element);
		const wb: Workbench = { key, element, api: createDockview(element, options), saveTimer: 0, restored: false };
		workbenches.set(key, wb);
		// Any panel: main counts it only when it is one of its browser tabs. A workbench behind
		// does not speak for the window.
		wb.api.onDidActivePanelChange(({ panel }) => {
			const id = panel?.id ?? null;
			if (wb === current && id !== reportedActive) {
				reportedActive = id;
				window.hoverdeck.browser.setActive(id);
			}
		});
		wb.api.onDidLayoutChange(() => {
			relayoutBrowsers();
			scheduleSave(wb);
		});
		wb.api.onWillDragPanel((event) => {
			dragStarted();
			// A chat tab may go back into the side chat: its drop zone shows over it.
			const key = chatTabPanel(event.panel.id)?.key;
			if (key) {
				beginReturn(key);
			}
		});
		wb.api.onWillDragGroup(dragStarted);
		sidebar?.bind(wb.api);
		addressBar?.bind(wb.api);
		return wb;
	};
	scheme.addEventListener('change', () => {
		for (const wb of workbenches.values()) {
			wb.api.updateOptions({ theme: themeFor(scheme.matches) });
		}
	});
	// The folder main opened before this page loaded: its workbench is made first, its tabs put
	// back once the sidebar is there to list them.
	const initial = await window.hoverdeck.workspace.get();
	workspace = initial;
	current = makeWorkbench(initial.folder ?? '');
	api = current.api;
	// A page that moves on is a tab to reopen at its new address (whichever project it is in).
	window.hoverdeck.browser.onState(() => workbenches.forEach((wb) => scheduleSave(wb)));
	window.addEventListener('beforeunload', () => workbenches.forEach((wb) => saveLayout(wb)));
	new ResizeObserver(() => relayoutBrowsers()).observe(host);
	window.addEventListener('resize', () => relayoutBrowsers());
	installDragFreeze();
	installDownloads(document.body);
	setTabMenu((panelId, event) => openMenu({ x: event.clientX, y: event.clientY }, tabMenuEntries(panelId), 'Tab actions'));
	setOpener((path, mode, toSide) => openFile(path, mode, toSide));
	setLinkOpener(openLinkInMini);
	const store = await SpaceStore.load();
	spaceStore = store;
	sidebar = new TabsSidebar(store, {
		get api() {
			return api;
		},
		folder: () => workspace.folder,
		newBrowserTab: (input) => (input === undefined ? newTabFromLauncher() : void openBrowserTab(input)),
		newTerminal: () => openTerminal(),
		pickFile: () => showPalette(''),
		openFile: (path) => openFile(path),
		requestClose,
		tabMenu: tabMenuEntries,
		dragPanel: (panelId) => {
			const key = chatTabPanel(panelId)?.key;
			if (key) {
				beginReturn(key);
			}
			return !!key;
		},
	});
	sidebar.onMode = (mode) => {
		writeSidebar({ mode });
		relayoutBrowsers();
	};
	addressBar = new AddressBar({
		get api() {
			return api;
		},
		newBrowserTab: (input) => void openBrowserTab(input),
		addressCandidates,
		showCommands: () => showPalette('>'),
	});
	addressBar.bind(api);
	setTitleAddress(addressBar);
	setAddressCandidates(addressCandidates);
	explorer = new Explorer({
		openFile: (path, mode) => openFile(path, mode),
		newTerminal: (cwd) => openTerminal(undefined, cwd),
		compareSelection: () => compareLeft,
		selectForCompare: (rel) => {
			compareLeft = rel;
		},
		compare: (left, right) => openDiff({ kind: 'files', left, right }),
	});
	setCloseHandler((id) => void requestClose(id));
	setCompareHandler((doc) => openDiff({ kind: 'disk', path: doc.path }));
	setCompareWithDisk((path) => openDiff({ kind: 'disk', path }));
	window.hoverdeck.workspace.onOpenRequest((folder) => openProject(folder));
	aside.append(sidebar.element);
	sidebar.files.append(explorer.element);
	installSidebarSash(sash);
	const side = readSidebar();
	setSidebar(side.shown, side.width);
	sidebar.setMode(side.mode);
	// The chat on the right, shown at first unless a check asked for the classic layout.
	chat = new ChatPanel(chatAside, chatSash, { openBrowser: (url, background) => openBrowserTab(url, undefined, background), openFile: (path) => openFile(path), openText: openChatText, panel: chatTabAction }, !classicLayout);
	installChatTabDnd({ chatAside, targets: () => [workbenchHost, aside] });
	// The window in full screen keeps the whole workbench; only the traffic lights go (macOS hides
	// them), so the title bar loses the room it kept for them.
	const fullScreen = (on: boolean): void => {
		document.body.classList.toggle('window-full-screen', on);
	};
	window.hoverdeck.fullScreen.onChange(fullScreen);
	void window.hoverdeck.fullScreen.get().then(fullScreen);
	const titlebar = document.querySelector<HTMLElement>('.titlebar')!;
	projectBar = new ProjectBar(titlebar, {
		open: (path) => openProject(path),
		// A project leaves with its editors: its own unsaved files are settled first.
		close: (path) => void closeProject(path),
		add: () => void window.hoverdeck.workspace.choose(),
		move: (path, target) => void moveProject(path, target),
		dragStarted,
		toggleSidebar: () => runCommand('toggleSidebar'),
	});
	// A chip of this window dropped on another: that window asks for the project.
	window.hoverdeck.workspace.onMoveRequest(({ folder, target }) => void moveProject(folder, target));
	titlebar.append(projectBar.element, addressBar.element);
	installTitleActions(titlebar, chat);
	projectBar.update(workspace);
	const bars = localStorage.getItem(tabBarsKey);
	setTabBars(bars === 'shown' || (bars === null && classicLayout));
	setPaletteSource({
		commands: paletteCommands,
		files: () => window.hoverdeck.workspace.files(),
		openFile,
		canCreate: () => !!workspace.folder,
		createFile: (path) => void window.hoverdeck.workspace.createFile(path).then((answer) => {
			if ('path' in answer) {
				openFile(answer.path);
			} else {
				notify(answer.error, { level: 'error' });
			}
		}),
	});

	window.hoverdeck.onCommand(runCommand);
	setTerminalLinkHandler(openLinkInMini);
	window.hoverdeck.browser.onFocused((id) => api.getPanel(id)?.api.setActive());
	window.hoverdeck.browser.onRequestClose((id) => void closePanels([id]));
	window.addEventListener('hoverdeck-extensions-manage', () => void manageExtensions((url) => openBrowserTab(url)));
	// A page opens its popups beside itself, in its own project's workbench, in front or not.
	window.hoverdeck.browser.onOpenUrl((open) => {
		const into = workbenchOf(open.openerId)?.api ?? api;
		const opener = into.getPanel(open.openerId);
		const params: BrowserPanelParams = { input: open.url };
		into.addPanel({
			id: newTabId(),
			component: 'browser',
			tabComponent: 'icon',
			title: 'New Tab',
			params,
			inactive: open.background,
			...(opener ? { position: { referencePanel: opener, index: opener.group.panels.indexOf(opener) + 1 } } : {}),
		});
	});
	window.hoverdeck.browser.onOpened((tab) => {
		const into = workbenchOf(tab.openerId)?.api ?? api;
		const opener = into.getPanel(tab.openerId);
		const params: BrowserPanelParams = { adopted: true };
		into.addPanel({
			id: tab.id,
			component: 'browser',
			tabComponent: 'icon',
			title: 'New Tab',
			params,
			inactive: tab.background,
			// With no opener and no active group (the window behind another), dockview makes a group
			// of its own for the panel, where it is in front whatever `inactive` says: a background
			// tab an extension opened (`chrome.tabs.create({ active: false })`) came to the front.
			...(opener ? { position: { referencePanel: opener, index: (opener.group.panels.indexOf(opener) + 1) } } : (into.activeGroup ?? into.groups[0]) ? { position: { referenceGroup: (into.activeGroup ?? into.groups[0])! } } : {}),
		});
	});

	// The folder main opened before this page loaded, and the tabs it had.
	receiveWorkspace(initial);
	window.hoverdeck.workspace.onChanged((state) => receiveWorkspace(state));
	window.hoverdeck.ready();
}

void start();
