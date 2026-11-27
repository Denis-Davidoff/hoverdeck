// Makes `dist/HoverDeck Dev.app` (macOS): Electron's own bundle, renamed, declaring the http and
// https URL schemes, with `Contents/Resources/app` a link to this folder — so it runs the build in
// `out/` (run `npm run build` first) and macOS can list it as a web browser
// (main/defaultBrowser.ts). Electron's stock bundle declares no schemes, so `npm run dev` cannot
// be the default browser. Not a release: step 9 makes the real package.
//
//   node scripts/dev-bundle.mjs [--register]
//
// `--register` tells Launch Services about the bundle at once (`lsregister -f`), so it appears in
// System Settings → Desktop & Dock → Default web browser without being opened first.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
	console.error('dev-bundle: macOS only. On Windows and Linux the packaged app (step 9) registers itself.');
	process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const target = join(root, 'dist', 'HoverDeck Dev.app');
if (!existsSync(source)) {
	console.error('dev-bundle: Electron is not downloaded yet; run `npm run build` or `npx electron --version` first.');
	process.exit(1);
}
if (!existsSync(join(root, 'out', 'main', 'index.js'))) {
	console.error('dev-bundle: no build in out/; run `npm run build` first.');
	process.exit(1);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(dirname(target), { recursive: true });
// `ditto` keeps the frameworks' links and extended attributes, which `cp -R` can break.
execFileSync('ditto', [source, target]);

const plist = join(target, 'Contents', 'Info.plist');
const set = (key, type, value) => execFileSync('plutil', ['-replace', key, `-${type}`, value, plist]);
set('CFBundleIdentifier', 'string', 'io.hoverdeck.desktop.dev');
set('CFBundleName', 'string', 'HoverDeck');
set('CFBundleDisplayName', 'string', 'HoverDeck');
// What makes macOS offer it as a browser. A role of Viewer, as Chrome and Safari declare.
set('CFBundleURLTypes', 'json', JSON.stringify([
	{ CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'], CFBundleTypeRole: 'Viewer' },
]));
// The camera, microphone and location prompts need their reasons (see CLAUDE.md, geolocation).
set('NSCameraUsageDescription', 'string', 'A web page in HoverDeck asked to use the camera.');
set('NSMicrophoneUsageDescription', 'string', 'A web page in HoverDeck asked to use the microphone.');
set('NSLocationWhenInUseUsageDescription', 'string', 'A web page in HoverDeck asked for your location.');

const resources = join(target, 'Contents', 'Resources');
// The Dock, the Finder and the app switcher read the bundle's icon file: Electron's, replaced
// by HoverDeck's (the extension's icon, made by prepare-icons.mjs at prebuild).
const icns = join(root, 'resources', 'icon.icns');
if (existsSync(icns)) {
	copyFileSync(icns, join(resources, 'electron.icns'));
} else {
	console.warn('dev-bundle: no resources/icon.icns; run `npm run build` first. Keeping Electron\'s icon.');
}

// Electron runs `Resources/app` when it exists and its default app otherwise.
rmSync(join(resources, 'default_app.asar'), { force: true });
symlinkSync(root, join(resources, 'app'));

// The Info.plist changed, so the bundle's seal no longer matches: sign it again, ad hoc.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'inherit' });

if (process.argv.includes('--register')) {
	const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
	execFileSync(lsregister, ['-f', target]);
}
console.log(`dev-bundle: ${target}`);
console.log('Open it, then HoverDeck → Set as Default Browser… (macOS asks to confirm).');
