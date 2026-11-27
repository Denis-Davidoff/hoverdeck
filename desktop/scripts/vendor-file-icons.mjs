// Colour icons for files and folders: the Material Icon Theme (MIT, `material-icon-theme` in
// devDependencies). This copies the icons its manifest uses into the renderer's public folder
// (`src/renderer/public/file-icons/`, served as `/file-icons/<id>.svg`) and writes the mappings the
// renderer reads (`src/renderer/src/vendor/file-icons.json`). Both are gitignored, made at build.
// Beside the icons it writes `theme.json`, the same mappings as a VS Code file icon theme pointing at
// those files: the desktop app hands it to the chat as the selected icon theme (main/chat/fileIconTheme.ts),
// so the chat's Files tab, messages and chips draw these icons through the extension's own loader.
//
// Kept from the manifest: file names, file extensions and folder names, each to an icon id, and
// the ids that have a light-theme variant (`<id>_light`). An expanded folder's icon is its id with
// `-open` (checked below: the manifest never breaks that). VS Code's `languageIds` are left out:
// they need its language detection, and every common extension has an entry of its own.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const pkg = dirname(require.resolve('material-icon-theme/package.json'));
const manifestPath = join(pkg, 'dist', 'material-icons.json');
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const definitions = manifest.iconDefinitions;

const fileOf = (id) => {
	const definition = definitions[id];
	if (!definition) {
		throw new Error(`material-icon-theme: no definition for ${id}`);
	}
	return resolve(dirname(manifestPath), definition.iconPath);
};

const used = new Set([manifest.file, manifest.folder, manifest.folderExpanded]);
for (const table of [manifest.fileExtensions, manifest.fileNames, manifest.folderNames, manifest.folderNamesExpanded, manifest.languageIds]) {
	for (const id of Object.values(table)) {
		used.add(id);
	}
}
for (const [name, id] of Object.entries(manifest.folderNames)) {
	if (manifest.folderNamesExpanded[name] !== `${id}-open`) {
		throw new Error(`material-icon-theme: the expanded icon of folder ${name} is not ${id}-open; fileIcons.ts relies on it`);
	}
}
// The light variants the manifest switches to, by the id they replace.
const light = new Set();
for (const table of Object.values(manifest.light)) {
	for (const id of Object.values(table)) {
		if (id.endsWith('_light') && definitions[id.slice(0, -'_light'.length)]) {
			light.add(id.slice(0, -'_light'.length));
			used.add(id);
		}
	}
}

const out = join(root, 'src', 'renderer', 'public', 'file-icons');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const id of used) {
	const source = fileOf(id);
	if (!existsSync(source)) {
		throw new Error(`material-icon-theme: ${source} is missing`);
	}
	// Copied under the id: a few ids are drawn by a file of another name (`sty` by `sty.clone.svg`).
	copyFileSync(source, join(out, `${id}.svg`));
}
copyFileSync(join(pkg, 'LICENSE'), join(out, 'LICENSE'));

// The theme the chat reads: VS Code's format, every definition a file of this folder.
const pick = (block) => Object.fromEntries(['file', 'folder', 'folderExpanded', 'fileNames', 'fileExtensions', 'folderNames', 'folderNamesExpanded', 'languageIds']
	.filter((key) => block[key] !== undefined)
	.map((key) => [key, typeof block[key] === 'string' ? block[key] : Object.fromEntries(Object.entries(block[key]).filter(([, id]) => used.has(id)))]));
const theme = {
	iconDefinitions: Object.fromEntries([...used].sort().map((id) => [id, { iconPath: `./${id}.svg` }])),
	...pick(manifest),
	light: pick(manifest.light),
	highContrast: pick(manifest.highContrast ?? {}),
};
writeFileSync(join(out, 'theme.json'), JSON.stringify(theme));

const lower = (table) => Object.fromEntries(Object.entries(table).map(([key, id]) => [key.toLowerCase(), id]));
const map = {
	version: JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8')).version,
	file: manifest.file,
	folder: manifest.folder,
	fileNames: lower(manifest.fileNames),
	fileExtensions: lower(manifest.fileExtensions),
	folderNames: lower(manifest.folderNames),
	light: [...light].sort(),
};
const json = join(root, 'src', 'renderer', 'src', 'vendor', 'file-icons.json');
mkdirSync(dirname(json), { recursive: true });
writeFileSync(json, JSON.stringify(map));
console.log(`vendor-file-icons: ${readdirSync(out).filter((f) => f.endsWith('.svg')).length} icons, material-icon-theme ${map.version}`);
