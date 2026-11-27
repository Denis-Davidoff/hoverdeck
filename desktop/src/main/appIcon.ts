// The application's icon is the VS Code extension's (`../media/icon.png`), copied into
// `resources/` by `scripts/prepare-icons.mjs` at `predev` / `prebuild`. On macOS the Dock shows
// the bundle's `.icns`, and Electron's stock bundle carries Electron's, so `npm run dev` sets the
// Dock image itself (`icon-macos.png`, the artwork on Apple's 824-of-1024 grid). Windows and
// Linux take a window's `icon`.
import { app, nativeImage } from 'electron';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const resources = join(__dirname, '../../resources');

/** The icon for a window's `icon` option: Windows and Linux only, since macOS ignores it. */
export function windowIcon(): string | undefined {
	if (process.platform === 'darwin') {
		return undefined;
	}
	const file = join(resources, 'icon.png');
	return existsSync(file) ? file : undefined;
}

/** On macOS, the Dock's image; a missing file leaves the bundle's own. */
export function applyDockIcon(): void {
	const file = join(resources, 'icon-macos.png');
	if (process.platform !== 'darwin' || !app.dock || !existsSync(file)) {
		return;
	}
	const image = nativeImage.createFromPath(file);
	if (!image.isEmpty()) {
		app.dock.setIcon(image);
	}
}
