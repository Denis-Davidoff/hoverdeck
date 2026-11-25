// The mini window's preload: its bar's few messages, and nothing else of the application's.
//
// It imports nothing of the application's but types: a sandboxed preload is one file, and a
// value shared with the main preload would be split into a chunk of its own that it cannot load.
// The channel names are `Channel.Mini*` in shared/api.ts, written out here.
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { MiniAction, MiniApi, MiniState } from '../shared/api';

const Channel = { MiniState: 'mini:state', MiniNavigate: 'mini:navigate', MiniAction: 'mini:action', MiniFocusAddress: 'mini:focus-address' } as const;

const api: MiniApi = {
	platform: process.platform,
	onState: (listener) => {
		const handler = (_event: IpcRendererEvent, state: MiniState): void => listener(state);
		ipcRenderer.on(Channel.MiniState, handler);
		return () => ipcRenderer.removeListener(Channel.MiniState, handler);
	},
	navigate: (input: string) => ipcRenderer.send(Channel.MiniNavigate, input),
	act: (action: MiniAction) => ipcRenderer.send(Channel.MiniAction, action),
	onFocusAddress: (listener: () => void) => {
		const handler = (): void => listener();
		ipcRenderer.on(Channel.MiniFocusAddress, handler);
		return () => ipcRenderer.removeListener(Channel.MiniFocusAddress, handler);
	},
};

contextBridge.exposeInMainWorld('hoverdeckMini', api);
