// Makes `dist/HoverDeck-Studio.app` and `dist/HoverDeck-Studio-<version>-<arch>.dmg` (macOS): Electron's own
// bundle, renamed and declared a web browser as `dev-bundle.mjs` does, but holding everything it
// runs, so it works copied anywhere. Run `npm run build` first (`npm run package:mac` does).
//
//   Contents/Resources/app/        the desktop application: package.json, out/, resources/, and
//                                  the four packages main requires at run time
//   Contents/Resources/            the extension's files the chat reads (`extensionRoot()` is the
//                                  app folder's parent): package.json, media/, bin/, NEWS*.md
//
// Signed ad hoc: it opens on this Mac at once. A copy downloaded on another Mac is quarantined and
// macOS says it is damaged until `xattr -cr /Applications/HoverDeck-Studio.app`; a Developer ID and
// notarization (step 9) are what lift that. One architecture: the machine's, as Electron's own
// download is.
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'darwin') {
	console.error('package-mac: macOS only.');
	process.exit(1);
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(root, '..');
const desktop = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const version = desktop.version;
const arch = process.arch;
/**
 * The released application's name: the bundle, the menu bar, the disk image. It is also its
 * profile's (`~/Library/Application Support/HoverDeck-Studio`), apart from `npm run dev`'s
 * `HoverDeck`, so the two run side by side.
 */
const productName = 'HoverDeck-Studio';
const source = join(root, 'node_modules', 'electron', 'dist', 'Electron.app');
const dist = join(root, 'dist');
const target = join(dist, `${productName}.app`);
const dmg = join(dist, `${productName}-${version}-${arch}.dmg`);

const need = (path, hint) => {
	if (!existsSync(path)) {
		console.error(`package-mac: ${path} is missing; ${hint}`);
		process.exit(1);
	}
};
need(source, 'run `npm install` in desktop/.');
need(join(root, 'out', 'main', 'index.js'), 'run `npm run build` first.');
need(join(repo, 'media', 'chat.js'), 'run `npm run compile` at the repository root first.');
need(join(root, 'resources', 'icon.icns'), 'run `npm run build` first (prepare-icons).');

rmSync(target, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
// `ditto` keeps the frameworks' links and extended attributes, which `cp -R` can break.
execFileSync('ditto', [source, target]);

const plist = join(target, 'Contents', 'Info.plist');
const set = (key, type, value) => execFileSync('plutil', ['-replace', key, `-${type}`, value, plist]);
set('CFBundleIdentifier', 'string', 'io.hoverdeck.studio');
set('CFBundleName', 'string', productName);
set('CFBundleDisplayName', 'string', productName);
set('CFBundleShortVersionString', 'string', version);
set('CFBundleVersion', 'string', version);
set('LSApplicationCategoryType', 'string', 'public.app-category.developer-tools');
// What makes macOS offer it as a browser, as Chrome and Safari declare it.
set('CFBundleURLTypes', 'json', JSON.stringify([
	{ CFBundleURLName: 'Web site URL', CFBundleURLSchemes: ['http', 'https'], CFBundleTypeRole: 'Viewer' },
]));
set('NSCameraUsageDescription', 'string', `A web page in ${productName} asked to use the camera.`);
set('NSMicrophoneUsageDescription', 'string', `A web page in ${productName} asked to use the microphone.`);
set('NSLocationWhenInUseUsageDescription', 'string', `A web page in ${productName} asked for your location.`);

const resources = join(target, 'Contents', 'Resources');
copyFileSync(join(root, 'resources', 'icon.icns'), join(resources, 'electron.icns'));
rmSync(join(resources, 'default_app.asar'), { force: true });

// The application.
const app = join(resources, 'app');
mkdirSync(app);
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: desktop.name, productName, version, main: desktop.main, license: desktop.license }, null, '\t'));
cpSync(join(root, 'out'), join(app, 'out'), { recursive: true });
cpSync(join(root, 'resources'), join(app, 'resources'), { recursive: true });

// The packages main requires at run time (the rest is bundled), with what they depend on.
const modules = join(app, 'node_modules');
const copied = new Set();
const copyPackage = (name, sourceRoot = root) => {
	if (copied.has(name)) {
		return;
	}
	copied.add(name);
	const from = join(sourceRoot, 'node_modules', name);
	need(from, `run \`npm install\` in desktop/ (${name}).`);
	const manifest = JSON.parse(readFileSync(join(from, 'package.json'), 'utf8'));
	const to = join(modules, name);
	if (name === 'node-pty') {
		// Its JavaScript and this platform's prebuilds; not its sources, tests or other systems'.
		mkdirSync(to, { recursive: true });
		for (const entry of ['package.json', 'LICENSE', 'lib']) {
			if (existsSync(join(from, entry))) {
				cpSync(join(from, entry), join(to, entry), { recursive: true });
			}
		}
		for (const prebuild of readdirSync(join(from, 'prebuilds')).filter((p) => p.startsWith('darwin-'))) {
			cpSync(join(from, 'prebuilds', prebuild), join(to, 'prebuilds', prebuild), { recursive: true });
		}
		if (existsSync(join(from, 'build', 'Release'))) {
			cpSync(join(from, 'build', 'Release'), join(to, 'build', 'Release'), { recursive: true });
		}
	} else if (name === 'adblock-rs') {
		// The ad blocker's N-API binding, built by cargo at install; not its Rust sources or the
		// 200 MB of cargo's build folder.
		need(join(from, 'js', 'index.node'), 'run `npm install` in desktop/ with cargo available (adblock-rs).');
		mkdirSync(join(to, 'js'), { recursive: true });
		for (const entry of ['package.json', 'LICENSE', 'js/index.node']) {
			cpSync(join(from, entry), join(to, entry));
		}
		// The notices of the crates linked into index.node (scripts/adblock-notices.mjs), for the
		// version installed: a binary of another version would ship with the wrong list.
		const notices = join(root, 'third-party', 'adblock-rs-crates.md');
		need(notices, 'run `node scripts/adblock-notices.mjs` in desktop/ (the notices of the crates in adblock-rs).');
		if (!readFileSync(notices, 'utf8').includes(`<!-- adblock-rs ${manifest.version};`)) {
			throw new Error(`third-party/adblock-rs-crates.md is not for adblock-rs ${manifest.version}: run \`node scripts/adblock-notices.mjs\` in desktop/.`);
		}
		cpSync(notices, join(to, 'NOTICES.md'));
		return;
	} else {
		cpSync(from, to, { recursive: true });
	}
	for (const dependency of Object.keys(manifest.dependencies ?? {})) {
		copyPackage(dependency, sourceRoot);
	}
};
for (const name of ['node-pty', 'iconv-lite', 'vscode-uri', '@xterm/headless', 'adblock-rs']) {
	copyPackage(name);
}

for (const name of ['pg', 'pg-cursor', 'ssh2']) {
	copyPackage(name, repo);
}

// The extension's files the chat reads.
for (const entry of ['package.json', 'media', 'bin', 'NEWS.md', 'NEWS.hoverdeck.md', 'LICENSE', 'THIRD-PARTY-NOTICES.md', 'README.md']) {
	if (existsSync(join(repo, entry))) {
		cpSync(join(repo, entry), join(resources, entry), { recursive: true, filter: (path) => !path.endsWith('.map') });
	}
}

// Everything changed under the seal: signed again, ad hoc, inside out.
execFileSync('codesign', ['--force', '--deep', '--sign', '-', target], { stdio: 'inherit' });

// The disk image: the application beside a link to /Applications, to drag it onto.
const stage = mkdtempSync(join(tmpdir(), 'hoverdeck-dmg-'));
try {
	execFileSync('ditto', [target, join(stage, `${productName}.app`)]);
	symlinkSync('/Applications', join(stage, 'Applications'));
	rmSync(dmg, { force: true });
	execFileSync('hdiutil', ['create', '-volname', productName, '-srcfolder', stage, '-ov', '-format', 'UDZO', dmg], { stdio: 'inherit' });
} finally {
	rmSync(stage, { recursive: true, force: true });
}
console.log(`package-mac: ${target}`);
console.log(`package-mac: ${dmg}`);
