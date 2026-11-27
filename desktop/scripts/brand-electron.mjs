// `npm run dev` and the checks run the stock `node_modules/electron/dist/Electron.app`, and macOS
// names an application by its bundle, not by anything the process says: the bold name in the menu
// bar, the Dock's label, ⌘Tab and Force Quit all read `CFBundleName` / `CFBundleDisplayName`,
// which are "Electron" there, while `app.name` and the window titles already say HoverDeck. So
// this names that bundle HoverDeck and gives it HoverDeck's icon (`resources/icon.icns`, made by
// prepare-icons.mjs, which runs first), then signs it again ad hoc, since editing its Info.plist
// breaks the seal — the same steps as dev-bundle.mjs. The executable keeps its name, so Electron
// still finds its helpers and `require('electron')` still answers the same path.
//
// macOS only; it does nothing when the bundle is already named, and nothing before Electron has
// downloaded its binary (it does that on first use, not at install). `npm install` restores the
// stock bundle; the next `predev` or `prebuild` names it again.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
	process.exit(0);
}
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bundle = join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const plist = join(bundle, 'Contents', 'Info.plist');
if (!existsSync(plist)) {
	process.exit(0);
}

const name = 'HoverDeck';
const read = (key) => {
	try {
		return execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim();
	} catch {
		return undefined;
	}
};
const icns = join(root, 'resources', 'icon.icns');
const bundleIcon = join(bundle, 'Contents', 'Resources', 'electron.icns');
const iconDone = !existsSync(icns) || readFileSync(icns).equals(readFileSync(bundleIcon));
if (read('CFBundleName') === name && read('CFBundleDisplayName') === name && iconDone) {
	process.exit(0);
}

execFileSync('plutil', ['-replace', 'CFBundleName', '-string', name, plist]);
execFileSync('plutil', ['-replace', 'CFBundleDisplayName', '-string', name, plist]);
if (existsSync(icns)) {
	copyFileSync(icns, bundleIcon);
}
execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'ignore' });
// Launch Services caches a bundle's name and icon; tell it the bundle changed.
const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
try {
	execFileSync(lsregister, ['-f', bundle], { stdio: 'ignore' });
} catch {
	// Only the cache is stale; the next launch reads the bundle anyway.
}
