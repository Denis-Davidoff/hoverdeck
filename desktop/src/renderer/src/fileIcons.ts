// Colour icons for files and folders, from the Material Icon Theme (MIT; copied in at build by
// scripts/vendor-file-icons.mjs, served as `/file-icons/<id>.svg`). The extension reads the
// editor's file icon theme; this application has no editor to read one from, so it carries one.
//
// Matching follows VS Code's file icon themes: the whole name first, then the extensions from the
// longest (`a.spec.ts` tries `spec.ts`, then `ts`; `.env` tries `env`), all compared in lower case; a folder by its
// name. Icons with a light variant switch with the system's appearance through `<picture>`, as the
// rest of the application does (`prefers-color-scheme`).
import table from './vendor/file-icons.json';

interface Table {
	file: string;
	folder: string;
	fileNames: Record<string, string>;
	fileExtensions: Record<string, string>;
	folderNames: Record<string, string>;
	light: string[];
}

const icons = table as Table;
const light = new Set(icons.light);

/** The prefix of a tab's `icon` parameter that names a file icon rather than a codicon. */
export const fileIconPrefix = 'file-icon:';

export function extensionOf(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** The icon id for a file or folder name (its last path segment). */
export function fileIconId(name: string, kind: 'file' | 'dir', expanded = false): string {
	const lower = name.toLowerCase();
	if (kind === 'dir') {
		const id = icons.folderNames[lower] ?? icons.folder;
		return expanded ? `${id}-open` : id;
	}
	const named = icons.fileNames[lower];
	if (named) {
		return named;
	}
	// Every extension from the first dot on, longest first. A leading dot counts, as in VS Code:
	// `.env` has the extension `env`.
	for (let dot = lower.indexOf('.'); dot >= 0; dot = lower.indexOf('.', dot + 1)) {
		const id = icons.fileExtensions[lower.slice(dot + 1)];
		if (id) {
			return id;
		}
	}
	return icons.file;
}

/** The element for an icon id: a `<picture>` that takes the light variant on a light system. */
export function fileIconElement(id: string): HTMLElement {
	const picture = document.createElement('picture');
	picture.className = 'file-icon file-icon-picture';
	if (light.has(id)) {
		const source = document.createElement('source');
		source.media = '(prefers-color-scheme: light)';
		source.srcset = `/file-icons/${id}_light.svg`;
		picture.append(source);
	}
	const img = document.createElement('img');
	img.src = `/file-icons/${id}.svg`;
	img.alt = '';
	img.draggable = false;
	img.decoding = 'async';
	picture.append(img);
	return picture;
}

/** The element for a file or folder name. */
export function fileIcon(name: string, kind: 'file' | 'dir', expanded = false): HTMLElement {
	return fileIconElement(fileIconId(name, kind, expanded));
}

/** A tab's `icon` parameter for a file: `iconTab.ts` and the sidebar draw it as a file icon. */
export function fileIconParam(name: string): string {
	return `${fileIconPrefix}${fileIconId(name, 'file')}`;
}
