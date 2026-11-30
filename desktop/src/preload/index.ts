// The application's own renderer only. A page in a browser tab never gets this preload
// (or any preload with access to the application's IPC).
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { SpacesState } from '../shared/spaces';
import {
	Channel,
	type AppCommand,
	type ProjectDrag,
	type ProjectTarget,
	type ChatAction,
	type ChatAnswer,
	type ChatTabDrop,
	type ChatEditorSelection,
	type ChatTitleCommand,
	type AskOptions,
	type Encoding,
	type BrowserFound,
	type BrowserOpenUrl,
	type BrowserPrompt,
	type BrowserTabOpened,
	type BrowserTabState,
	type DownloadAction,
	type DownloadState,
	type ExtensionInfo,
	type HoverDeckApi,
	type Rect,
	type TabId,
	type TerminalExited,
	type TerminalOutput,
	type WorkspaceState,
} from '../shared/api';

/** Subscribe, answering the unsubscribe; the listener never sees the IPC event object. */
function listen<T>(channel: string, listener: (value: T) => void): () => void {
	const handler = (_event: IpcRendererEvent, value: T): void => listener(value);
	ipcRenderer.on(channel, handler);
	return () => ipcRenderer.removeListener(channel, handler);
}

const api: HoverDeckApi = {
	platform: process.platform,
	versions: {
		electron: process.versions.electron,
		chrome: process.versions.chrome,
		node: process.versions.node,
	},
	browser: {
		create: (id: TabId, input?: string) => ipcRenderer.invoke(Channel.Create, id, input),
		close: (id: TabId) => ipcRenderer.send(Channel.Close, id),
		setActive: (id: TabId | null) => ipcRenderer.send(Channel.Active, id),
		layout: (id: TabId, rect: Rect | null, devtools?: Rect | null) => ipcRenderer.send(Channel.Layout, id, rect, devtools ?? null),
		navigate: (id: TabId, input: string) => ipcRenderer.invoke(Channel.Navigate, id, input),
		back: (id: TabId) => ipcRenderer.send(Channel.Back, id),
		forward: (id: TabId) => ipcRenderer.send(Channel.Forward, id),
		reload: (id: TabId, ignoreCache?: boolean) => ipcRenderer.send(Channel.Reload, id, ignoreCache === true),
		stop: (id: TabId) => ipcRenderer.send(Channel.Stop, id),
		focus: (id: TabId) => ipcRenderer.send(Channel.Focus, id),
		freeze: () => ipcRenderer.invoke(Channel.Freeze),
		thaw: () => ipcRenderer.send(Channel.Thaw),
		obscure: (ids: readonly TabId[]) => ipcRenderer.invoke(Channel.Obscure, [...ids]),
		copyAddress: (id: TabId) => ipcRenderer.invoke(Channel.CopyAddress, id),
		popOut: (id: TabId) => ipcRenderer.invoke(Channel.PopOut, id),
		openMini: (url: string) => ipcRenderer.invoke(Channel.OpenMini, url),
		openExternal: (id: TabId) => ipcRenderer.invoke(Channel.OpenExternal, id),
		find: (id: TabId, text: string, forward: boolean, next: boolean) => ipcRenderer.send(Channel.Find, id, text, forward, next),
		stopFind: (id: TabId) => ipcRenderer.send(Channel.StopFind, id),
		zoom: (id: TabId, change: 'in' | 'out' | 'reset') => ipcRenderer.send(Channel.Zoom, id, change),
		devtools: (id: TabId, show: boolean | 'toggle') => ipcRenderer.send(Channel.DevTools, id, show),
		answer: (promptId: string, actionId: string) => ipcRenderer.send(Channel.Answer, promptId, actionId),
		download: (downloadId: string, action: DownloadAction) => ipcRenderer.send(Channel.DownloadAction, downloadId, action),
		onState: (listener) => listen<BrowserTabState>(Channel.State, listener),
		onPrompt: (listener) => listen<BrowserPrompt>(Channel.Prompt, listener),
		onPromptDone: (listener) => listen<string>(Channel.PromptDone, listener),
		onFound: (listener) => listen<BrowserFound>(Channel.Found, listener),
		onDownload: (listener) => listen<DownloadState>(Channel.Download, listener),
		onOpenUrl: (listener) => listen<BrowserOpenUrl>(Channel.OpenUrl, listener),
		onOpened: (listener) => listen<BrowserTabOpened>(Channel.Opened, listener),
		onFocused: (listener) => listen<TabId>(Channel.Focused, listener),
		onRequestClose: (listener) => listen<TabId>(Channel.RequestClose, listener),
	},
	terminal: {
		create: (id: TabId, cols: number, rows: number, cwd?: string) => ipcRenderer.invoke(Channel.TerminalCreate, id, cols, rows, cwd),
		input: (id: TabId, data: string) => ipcRenderer.send(Channel.TerminalInput, id, data),
		resize: (id: TabId, cols: number, rows: number) => ipcRenderer.send(Channel.TerminalResize, id, cols, rows),
		ack: (id: TabId, units: number) => ipcRenderer.send(Channel.TerminalAck, id, units),
		close: (id: TabId) => ipcRenderer.send(Channel.TerminalClose, id),
		onData: (listener) => listen<TerminalOutput>(Channel.TerminalData, listener),
		onExit: (listener) => listen<TerminalExited>(Channel.TerminalExit, listener),
	},
	clipboard: {
		readText: () => ipcRenderer.invoke(Channel.ClipboardRead),
		writeText: (text: string) => ipcRenderer.send(Channel.ClipboardWrite, text),
	},
	workspace: {
		get: () => ipcRenderer.invoke(Channel.WorkspaceGet),
		choose: () => ipcRenderer.invoke(Channel.WorkspaceChoose),
		open: (folder: string | null) => ipcRenderer.invoke(Channel.WorkspaceOpen, folder),
		closeProject: (folder: string) => ipcRenderer.invoke(Channel.WorkspaceCloseProject, folder),
		createFile: (path: string) => ipcRenderer.invoke(Channel.WorkspaceCreateFile, path),
		list: (rel: string) => ipcRenderer.invoke(Channel.FsList, rel),
		readText: (rel: string) => ipcRenderer.invoke(Channel.FsReadText, rel),
		files: () => ipcRenderer.invoke(Channel.FsFiles),
		absolute: (rel: string) => ipcRenderer.invoke(Channel.FsAbsolute, rel),
		fileUrl: (rel: string) => ipcRenderer.invoke(Channel.FsUrl, rel),
		openDefault: (rel: string) => ipcRenderer.invoke(Channel.FsOpenDefault, rel),
		reveal: (rel: string) => ipcRenderer.send(Channel.FsReveal, rel),
		onChanged: (listener) => listen<WorkspaceState>(Channel.WorkspaceChanged, listener),
		onFilesChanged: (listener) => listen<string[]>(Channel.FilesChanged, listener),
		onOpenRequest: (listener) => listen<string>(Channel.WorkspaceOpenRequest, listener),
		reorder: (paths) => ipcRenderer.invoke(Channel.WorkspaceReorder, [...paths]),
		windows: () => ipcRenderer.invoke(Channel.WorkspaceWindows),
		move: (folder, target, handover) => ipcRenderer.invoke(Channel.WorkspaceMove, folder, target, handover),
		takeHandover: (folder) => ipcRenderer.invoke(Channel.WorkspaceTakeHandover, folder),
		requestMove: (folder, from, at) => ipcRenderer.send(Channel.WorkspaceRequestMove, folder, from, at ?? null),
		dragProject: (folder) => ipcRenderer.send(Channel.WorkspaceDragProject, folder),
		onProjectDrag: (listener) => listen<ProjectDrag | null>(Channel.WorkspaceProjectDrag, listener),
		onMoveRequest: (listener) => listen<{ folder: string; target: ProjectTarget }>(Channel.WorkspaceMoveRequest, listener),
		setDirty: (count: number) => ipcRenderer.send(Channel.WorkspaceDirty, count),
	},
	documents: {
		read: (rel: string, encoding?: Encoding, root?: string) => ipcRenderer.invoke(Channel.DocRead, rel, encoding ?? null, root ?? null),
		write: (rel: string, text: string, encoding: Encoding, expectedMtime: number | null, root?: string) => ipcRenderer.invoke(Channel.DocWrite, rel, text, encoding, expectedMtime, root ?? null),
		stat: (rel: string, root?: string) => ipcRenderer.invoke(Channel.DocStat, rel, root ?? null),
	},
	spaces: {
		get: () => ipcRenderer.invoke(Channel.SpacesGet),
		save: (state: SpacesState) => ipcRenderer.invoke(Channel.SpacesSave, state),
		onChanged: (listener) => listen<SpacesState>(Channel.SpacesChanged, listener),
	},
	chat: {
		open: () => ipcRenderer.invoke(Channel.ChatOpen),
		post: (message: unknown) => ipcRenderer.send(Channel.ChatFromView, message),
		setVisible: (visible: boolean) => ipcRenderer.send(Channel.ChatVisible, visible),
		onMessage: (listener) => listen<unknown>(Channel.ChatToView, listener),
		onReload: (listener) => listen<string>(Channel.ChatReload, (key) => typeof key === 'string' && listener(key)),
		onReveal: (listener) => listen<void>(Channel.ChatReveal, () => listener()),
		onAction: (listener) => listen<ChatAction>(Channel.ChatAction, listener),
		answer: (id: number, answer: ChatAnswer) => ipcRenderer.send(Channel.ChatAnswer, id, answer),
		opened: (request: number, tab: TabId) => ipcRenderer.send(Channel.ChatOpened, request, tab),
		selection: (path: string, selections: readonly ChatEditorSelection[]) => ipcRenderer.send(Channel.ChatSelection, path, selections),
		command: (id: ChatTitleCommand) => ipcRenderer.send(Channel.ChatCommand, id),
		postPanel: (key: string, message: unknown) => ipcRenderer.send(Channel.ChatPanelFromView, key, message),
		onPanelMessage: (listener) => {
			const handler = (_event: Electron.IpcRendererEvent, key: unknown, message: unknown): void => {
				if (typeof key === 'string') {
					listener(key, message);
				}
			};
			ipcRenderer.on(Channel.ChatPanelToView, handler);
			return () => ipcRenderer.removeListener(Channel.ChatPanelToView, handler);
		},
		setPanelVisible: (key: string, visible: boolean) => ipcRenderer.send(Channel.ChatPanelVisible, key, visible),
		closePanel: (key: string) => ipcRenderer.send(Channel.ChatPanelClose, key),
		restorePanel: (identity: string) => ipcRenderer.invoke(Channel.ChatPanelRestore, identity),
		returnPanel: (key: string) => ipcRenderer.send(Channel.ChatPanelReturn, key),
		detach: (drop: ChatTabDrop) => ipcRenderer.send(Channel.ChatDetach, { kind: drop.kind, source: drop.source, id: drop.id, token: drop.token }),
	},
	ask: (options: AskOptions) => ipcRenderer.invoke(Channel.Ask, { message: options.message, detail: options.detail, buttons: [...options.buttons], cancelId: options.cancelId }),
	onCommand: (listener) => listen<AppCommand>(Channel.Command, listener),
	ready: () => ipcRenderer.send(Channel.Ready),
	takeKeyboard: () => ipcRenderer.send(Channel.TakeKeyboard),
	returnKeyboard: () => ipcRenderer.send(Channel.ReturnKeyboard),
	fullScreen: {
		get: () => ipcRenderer.invoke(Channel.FullScreenGet),
		toggle: (on?: boolean) => ipcRenderer.send(Channel.FullScreenToggle, on ?? null),
		onChange: (listener) => listen<boolean>(Channel.FullScreen, listener),
	},
	metrics: {
		snapshot: () => ipcRenderer.invoke(Channel.Metrics),
	},
	extensions: {
		list: () => ipcRenderer.invoke(Channel.ExtensionsList),
		install: (input: string) => ipcRenderer.invoke(Channel.ExtensionsInstall, input),
		setEnabled: (id: string, enabled: boolean) => ipcRenderer.invoke(Channel.ExtensionsEnable, id, enabled),
		remove: (id: string) => ipcRenderer.invoke(Channel.ExtensionsRemove, id),
		checkUpdates: () => ipcRenderer.invoke(Channel.ExtensionsUpdate),
		onChanged: (listener) => listen<ExtensionInfo[]>(Channel.ExtensionsChanged, listener),
		toolbar: (tabId: TabId | undefined) => ipcRenderer.invoke(Channel.ExtensionsToolbarGet, tabId ?? null),
		click: (extensionId: string, tabId: TabId | undefined, anchor: Rect) => ipcRenderer.send(Channel.ExtensionsClick, extensionId, tabId ?? null, anchor),
		onToolbarChanged: (listener) => listen<void>(Channel.ExtensionsToolbar, () => listener()),
	},
	adblock: {
		state: (tabId: TabId | undefined) => ipcRenderer.invoke(Channel.AdblockState, tabId ?? null),
		setEnabled: (enabled: boolean) => ipcRenderer.invoke(Channel.AdblockEnable, enabled),
		setSiteAllowed: (tabId: TabId, allowed: boolean) => ipcRenderer.invoke(Channel.AdblockSite, tabId, allowed),
		updateLists: () => ipcRenderer.invoke(Channel.AdblockUpdate),
		onChanged: (listener) => listen<TabId | null>(Channel.AdblockChanged, (tabId) => listener(tabId ?? undefined)),
	},
};

contextBridge.exposeInMainWorld('hoverdeck', api);
