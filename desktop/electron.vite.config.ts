import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';

export default defineConfig({
	main: {
		// The HoverDeck chat's modules (../src/chat, ../src/browser, …) are bundled into main
		// as they are; their `vscode` is the shim (src/main/chat/vscode.ts).
		resolve: { alias: { vscode: resolve(__dirname, 'src/main/chat/vscode.ts') } },
		build: {
			rollupOptions: {
				external: ['pg', 'pg-cursor', 'ssh2'],
				input: { index: resolve(__dirname, 'src/main/index.ts'), adblockBuilder: resolve(__dirname, 'src/main/adblockBuilder.ts') },
			},
		},
	},
	preload: {
		build: {
			// A sandboxed preload cannot require anything but 'electron', so it is one
			// CommonJS file with nothing external.
			externalizeDeps: false,
			rollupOptions: {
				input: { index: resolve(__dirname, 'src/preload/index.ts'), mini: resolve(__dirname, 'src/preload/mini.ts'), extension: resolve(__dirname, 'src/preload/extension.ts'), adblock: resolve(__dirname, 'src/preload/adblock.ts'), swipe: resolve(__dirname, 'src/preload/swipe.ts'), translator: resolve(__dirname, 'src/preload/page/translator.ts') },
				output: { format: 'cjs', entryFileNames: '[name].cjs' },
			},
		},
	},
	renderer: {
		root: resolve(__dirname, 'src/renderer'),
		// The terminal reuses leaves of the extension's webview (keys, paste, links), outside
		// this project: the dev server serves nothing outside its allow list.
		server: { fs: { allow: [__dirname, resolve(__dirname, '../preview-src')] } },
		build: {
			rollupOptions: { input: { index: resolve(__dirname, 'src/renderer/index.html'), mini: resolve(__dirname, 'src/renderer/mini.html') } },
		},
	},
});
