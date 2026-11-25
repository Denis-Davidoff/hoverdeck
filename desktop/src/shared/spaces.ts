/**
 * Spaces: the sidebar's sets of tabs, as Arc keeps them. A space has favorites (the grid of
 * icons at the top), pinned bookmarks in folders, and today's tabs below "New Tab". An item is
 * a web page, a file of a folder, or a terminal; a pinned or favorite item is a bookmark that
 * may or may not be open, a tab of today is always open.
 *
 * A leaf: no imports, read by main (to validate what it stores) and by the renderer (to
 * change it), and loaded directly by `npm test`. Every operation takes a state and answers a
 * new one, or `undefined` when the change is refused; nothing is changed in place.
 */

export type ItemKind = 'web' | 'file' | 'terminal';

export interface SpaceItem {
	readonly type: 'item';
	readonly id: string;
	readonly kind: ItemKind;
	readonly title: string;
	/** web: the address it shows now (`''` for a new tab); file: its path relative to `root`; terminal: the folder it starts in. */
	readonly target: string;
	/** A pinned web item's address as pinned, which ↺ goes back to. */
	readonly home?: string;
	/** file only: the absolute folder `target` is relative to. */
	readonly root?: string;
	/** A `data:image/…` URL, kept so a bookmark that is not open still shows its icon. */
	readonly favicon?: string;
}

export interface SpaceFolder {
	readonly type: 'folder';
	readonly id: string;
	readonly name: string;
	readonly open: boolean;
	readonly children: readonly SpaceNode[];
}

export type SpaceNode = SpaceItem | SpaceFolder;

export interface Space {
	readonly id: string;
	readonly name: string;
	/** One emoji. */
	readonly icon: string;
	/** `#rrggbb`, tints the sidebar. */
	readonly color: string;
	readonly favorites: readonly SpaceItem[];
	readonly pinned: readonly SpaceNode[];
	readonly tabs: readonly SpaceItem[];
}

export interface SpacesState {
	readonly version: 1;
	readonly current: string;
	readonly spaces: readonly Space[];
}

export type Zone = 'favorites' | 'pinned' | 'tabs';

/** Where a dragged node lands: before or after a node, into a folder, or at a zone's end. */
export type DropTarget =
	| { readonly zone: Zone; readonly before: string }
	| { readonly zone: Zone; readonly after: string }
	| { readonly zone: 'pinned'; readonly into: string }
	| { readonly zone: Zone };

export const limits = {
	spaces: 20,
	/** Nodes in one space, folders included. */
	nodes: 2000,
	/** Folders inside folders. */
	depth: 8,
	title: 300,
	name: 60,
	target: 4096,
	favicon: 24_000,
} as const;

export const spaceColors = ['#7c6cf2', '#2f9e6f', '#d9822b', '#3b82f6', '#e0457b', '#0ea5a4', '#a855f7', '#64748b'] as const;
export const spaceIcons = ['🪐', '🛠️', '🏠', '🌿', '🎨', '📚', '🚀', '🧪'] as const;

// ---------------------------------------------------------------------------------------------
// Reading what was stored, or what the renderer sent
// ---------------------------------------------------------------------------------------------

const idPattern = /^[a-z]-[\w-]{1,80}$/;
const faviconPattern = /^data:image\/(png|x-icon|vnd\.microsoft\.icon|svg\+xml|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/;
// eslint-disable-next-line no-control-regex
const controls = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
/** The same characters, for a test: a `g` regex keeps `lastIndex` between calls. */
// eslint-disable-next-line no-control-regex
const control = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** One line, no control characters, at most `max` code points. */
export function oneLine(value: unknown, max: number): string {
	if (typeof value !== 'string') {
		return '';
	}
	const clean = value.replace(controls, ' ').trim();
	const points = [...clean];
	return points.length > max ? points.slice(0, max).join('') : clean;
}

function isAbsolutePath(value: string): boolean {
	return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

/** A web address a tab may keep: http, https or `about:blank`; anything else is dropped. */
export function webTarget(value: unknown): string | undefined {
	if (value === '') {
		return '';
	}
	if (typeof value !== 'string' || value.length > limits.target || control.test(value)) {
		return undefined;
	}
	if (value === 'about:blank') {
		return value;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined;
	} catch {
		return undefined;
	}
}

/** A path relative to a folder that cannot lead out of it. */
export function relativePath(value: unknown): string | undefined {
	if (typeof value !== 'string' || !value || value.length > limits.target || isAbsolutePath(value) || value.includes('\\')) {
		return undefined;
	}
	const parts = value.split('/');
	return parts.every((part) => part && part !== '.' && part !== '..' && !control.test(part)) ? value : undefined;
}

function readItem(raw: unknown): SpaceItem | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as Record<string, unknown>;
	if (value.type !== 'item' || typeof value.id !== 'string' || !idPattern.test(value.id)) {
		return undefined;
	}
	const title = oneLine(value.title, limits.title);
	const favicon = typeof value.favicon === 'string' && value.favicon.length <= limits.favicon && faviconPattern.test(value.favicon) ? value.favicon : undefined;
	const base = { type: 'item' as const, id: value.id, title, ...(favicon ? { favicon } : {}) };
	switch (value.kind) {
		case 'web': {
			const target = webTarget(value.target);
			if (target === undefined) {
				return undefined;
			}
			const home = value.home === undefined ? undefined : webTarget(value.home);
			return { ...base, kind: 'web', target, ...(home ? { home } : {}) };
		}
		case 'file': {
			const target = relativePath(value.target);
			const root = typeof value.root === 'string' && value.root.length <= limits.target && isAbsolutePath(value.root) && !control.test(value.root) ? value.root : undefined;
			return target && root ? { ...base, kind: 'file', target, root, title: title || target.slice(target.lastIndexOf('/') + 1) } : undefined;
		}
		case 'terminal': {
			const target = typeof value.target === 'string' && (value.target === '' || (value.target.length <= limits.target && isAbsolutePath(value.target))) ? value.target : undefined;
			return target === undefined ? undefined : { ...base, kind: 'terminal', target, title: title || 'Terminal' };
		}
		default:
			return undefined;
	}
}

/** Shared across one read, so a repeated id or a space past the node limit is dropped. */
interface ReadBudget {
	readonly ids: Set<string>;
	nodes: number;
}

function claim(budget: ReadBudget, id: string): boolean {
	if (budget.ids.has(id) || budget.nodes >= limits.nodes) {
		return false;
	}
	budget.ids.add(id);
	budget.nodes++;
	return true;
}

function readItems(raw: unknown, budget: ReadBudget): SpaceItem[] {
	const out: SpaceItem[] = [];
	for (const entry of Array.isArray(raw) ? raw : []) {
		const item = readItem(entry);
		if (item && claim(budget, item.id)) {
			out.push(item);
		}
	}
	return out;
}

function readNodes(raw: unknown, budget: ReadBudget, depth: number): SpaceNode[] {
	const out: SpaceNode[] = [];
	for (const entry of Array.isArray(raw) ? raw : []) {
		const value = entry as Record<string, unknown> | null;
		if (value && typeof value === 'object' && value.type === 'folder') {
			if (depth >= limits.depth || typeof value.id !== 'string' || !idPattern.test(value.id) || !claim(budget, value.id)) {
				continue;
			}
			out.push({ type: 'folder', id: value.id, name: oneLine(value.name, limits.name) || 'Folder', open: value.open === true, children: readNodes(value.children, budget, depth + 1) });
			continue;
		}
		const item = readItem(entry);
		if (item && claim(budget, item.id)) {
			out.push(item);
		}
	}
	return out;
}

function readSpace(raw: unknown, ids: Set<string>, index: number): Space | undefined {
	if (!raw || typeof raw !== 'object') {
		return undefined;
	}
	const value = raw as Record<string, unknown>;
	if (typeof value.id !== 'string' || !idPattern.test(value.id) || ids.has(value.id)) {
		return undefined;
	}
	ids.add(value.id);
	const budget: ReadBudget = { ids, nodes: 0 };
	const icon = oneLine(value.icon, 8);
	const color = typeof value.color === 'string' && /^#[0-9a-f]{6}$/i.test(value.color) ? value.color.toLowerCase() : spaceColors[index % spaceColors.length]!;
	return {
		id: value.id,
		name: oneLine(value.name, limits.name) || `Space ${index + 1}`,
		icon: icon && [...icon].length <= 4 ? icon : spaceIcons[index % spaceIcons.length]!,
		color,
		favorites: readItems(value.favorites, budget),
		pinned: readNodes(value.pinned, budget, 0),
		tabs: readItems(value.tabs, budget),
	};
}

/** What is stored or sent, made safe: anything malformed is dropped, never repaired into something else. */
export function readSpaces(raw: unknown, makeId: () => string = defaultId): SpacesState {
	const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
	const ids = new Set<string>();
	const spaces: Space[] = [];
	if (value.version === 1 && Array.isArray(value.spaces)) {
		for (const entry of value.spaces) {
			if (spaces.length >= limits.spaces) {
				break;
			}
			const space = readSpace(entry, ids, spaces.length);
			if (space) {
				spaces.push(space);
			}
		}
	}
	if (!spaces.length) {
		return defaultSpaces(makeId);
	}
	const current = typeof value.current === 'string' && spaces.some((s) => s.id === value.current) ? value.current : spaces[0]!.id;
	return { version: 1, current, spaces };
}

function defaultId(): string {
	return `s-${Math.random().toString(36).slice(2, 12)}${Date.now().toString(36)}`;
}

export function defaultSpaces(makeId: () => string = defaultId): SpacesState {
	const id = makeId();
	return { version: 1, current: id, spaces: [emptySpace(id, 'Main', 0)] };
}

function emptySpace(id: string, name: string, index: number): Space {
	return { id, name, icon: spaceIcons[index % spaceIcons.length]!, color: spaceColors[index % spaceColors.length]!, favorites: [], pinned: [], tabs: [] };
}

// ---------------------------------------------------------------------------------------------
// Finding
// ---------------------------------------------------------------------------------------------

export interface Located {
	readonly zone: Zone;
	readonly node: SpaceNode;
	/** The folder holding it; `undefined` at a zone's top level. */
	readonly parent?: SpaceFolder;
	readonly index: number;
	readonly depth: number;
}

export function locate(space: Space, id: string): Located | undefined {
	for (const zone of ['favorites', 'tabs'] as const) {
		const index = space[zone].findIndex((n) => n.id === id);
		if (index >= 0) {
			return { zone, node: space[zone][index]!, index, depth: 0 };
		}
	}
	const walk = (list: readonly SpaceNode[], parent: SpaceFolder | undefined, depth: number): Located | undefined => {
		for (let index = 0; index < list.length; index++) {
			const node = list[index]!;
			if (node.id === id) {
				return { zone: 'pinned', node, parent, index, depth };
			}
			if (node.type === 'folder') {
				const found = walk(node.children, node, depth + 1);
				if (found) {
					return found;
				}
			}
		}
		return undefined;
	};
	return walk(space.pinned, undefined, 0);
}

export function currentSpace(state: SpacesState): Space {
	return state.spaces.find((s) => s.id === state.current) ?? state.spaces[0]!;
}

/** Every item of a space, folders flattened, in the order the sidebar shows them. */
export function itemsOf(space: Space): SpaceItem[] {
	const out: SpaceItem[] = [...space.favorites];
	const walk = (list: readonly SpaceNode[]): void => {
		for (const node of list) {
			if (node.type === 'folder') {
				walk(node.children);
			} else {
				out.push(node);
			}
		}
	};
	walk(space.pinned);
	out.push(...space.tabs);
	return out;
}

function contains(folder: SpaceFolder, id: string): boolean {
	return folder.children.some((c) => c.id === id || (c.type === 'folder' && contains(c, id)));
}

/** Folders below `node`, itself included: how deep it reaches. */
function height(node: SpaceNode): number {
	return node.type === 'folder' ? 1 + Math.max(0, ...node.children.map(height)) : 0;
}

// ---------------------------------------------------------------------------------------------
// Changing
// ---------------------------------------------------------------------------------------------

function replaceSpace(state: SpacesState, space: Space): SpacesState {
	return { ...state, spaces: state.spaces.map((s) => (s.id === space.id ? space : s)) };
}

function withSpace(state: SpacesState, spaceId: string, change: (space: Space) => Space | undefined): SpacesState | undefined {
	const space = state.spaces.find((s) => s.id === spaceId);
	const changed = space && change(space);
	return changed ? replaceSpace(state, changed) : undefined;
}

/** The pinned tree with `id` removed, and what was removed. */
function removeFromTree(list: readonly SpaceNode[], id: string): [SpaceNode[], SpaceNode | undefined] {
	let removed: SpaceNode | undefined;
	const out: SpaceNode[] = [];
	for (const node of list) {
		if (node.id === id) {
			removed = node;
			continue;
		}
		if (node.type === 'folder' && !removed) {
			const [children, found] = removeFromTree(node.children, id);
			if (found) {
				removed = found;
				out.push({ ...node, children });
				continue;
			}
		}
		out.push(node);
	}
	return [out, removed];
}

function mapTree(list: readonly SpaceNode[], change: (node: SpaceNode) => SpaceNode): SpaceNode[] {
	return list.map((node) => {
		const changed = change(node);
		return changed.type === 'folder' ? { ...changed, children: mapTree(changed.children, change) } : changed;
	});
}

function insertAt<T>(list: readonly T[], index: number, value: T): T[] {
	const out = [...list];
	out.splice(Math.max(0, Math.min(out.length, index)), 0, value);
	return out;
}

/** The pinned tree with `node` inserted before or after `ref`, or at the end of folder `into`. */
function insertIntoTree(list: readonly SpaceNode[], node: SpaceNode, ref: string, where: 'before' | 'after' | 'into'): [SpaceNode[], boolean] {
	let done = false;
	const out: SpaceNode[] = [];
	for (const entry of list) {
		if (!done && entry.id === ref) {
			done = true;
			if (where === 'before') {
				out.push(node, entry);
			} else if (where === 'after') {
				out.push(entry, node);
			} else if (entry.type === 'folder') {
				out.push({ ...entry, open: true, children: [...entry.children, node] });
			} else {
				return [list as SpaceNode[], false];
			}
			continue;
		}
		if (!done && entry.type === 'folder') {
			const [children, inserted] = insertIntoTree(entry.children, node, ref, where);
			if (inserted) {
				done = true;
				out.push({ ...entry, children });
				continue;
			}
		}
		out.push(entry);
	}
	return [out, done];
}

/** A space with node `id` taken out of whichever zone holds it. */
function takeOut(space: Space, id: string): [Space, SpaceNode | undefined, Zone | undefined] {
	for (const zone of ['favorites', 'tabs'] as const) {
		const index = space[zone].findIndex((n) => n.id === id);
		if (index >= 0) {
			return [{ ...space, [zone]: space[zone].filter((n) => n.id !== id) }, space[zone][index], zone];
		}
	}
	const [pinned, removed] = removeFromTree(space.pinned, id);
	return removed ? [{ ...space, pinned }, removed, 'pinned'] : [space, undefined, undefined];
}

/**
 * Moves a node. A folder lives among the pinned bookmarks only, never inside itself, and no
 * deeper than `limits.depth`. A tab that becomes a bookmark is pinned at the page it shows
 * now; a bookmark that becomes a tab of today forgets where it was pinned.
 */
export function moveNode(state: SpacesState, spaceId: string, id: string, target: DropTarget): SpacesState | undefined {
	return withSpace(state, spaceId, (space) => {
		const from = locate(space, id);
		if (!from) {
			return undefined;
		}
		const node = from.node;
		const ref = 'before' in target ? target.before : 'after' in target ? target.after : 'into' in target ? target.into : undefined;
		if (ref === id) {
			return undefined;
		}
		if (node.type === 'folder') {
			if (target.zone !== 'pinned' || (ref && contains(node, ref))) {
				return undefined;
			}
		}
		// The depth the node would sit at, checked before anything moves.
		if (target.zone === 'pinned') {
			let depth = 0;
			if (ref) {
				const at = locate(space, ref);
				if (!at || at.zone !== 'pinned') {
					return undefined;
				}
				depth = at.depth + ('into' in target ? 1 : 0);
				if ('into' in target && at.node.type !== 'folder') {
					return undefined;
				}
			}
			if (depth + height(node) > limits.depth) {
				return undefined;
			}
		} else if (ref) {
			const at = locate(space, ref);
			if (!at || at.zone !== target.zone) {
				return undefined;
			}
		}
		const [without] = takeOut(space, id);
		let moved: SpaceNode = node;
		if (node.type === 'item') {
			if (target.zone === 'tabs' && from.zone !== 'tabs') {
				const { home: _home, ...rest } = node;
				moved = rest;
			} else if (target.zone !== 'tabs' && from.zone === 'tabs' && node.kind === 'web') {
				moved = { ...node, home: node.target };
			}
		}
		if (target.zone === 'pinned') {
			if (!ref) {
				return { ...without, pinned: [...without.pinned, moved] };
			}
			const where = 'before' in target ? 'before' : 'after' in target ? 'after' : 'into';
			const [pinned, inserted] = insertIntoTree(without.pinned, moved, ref, where);
			return inserted ? { ...without, pinned } : undefined;
		}
		if (moved.type !== 'item') {
			return undefined;
		}
		const list = without[target.zone];
		const index = ref ? list.findIndex((n) => n.id === ref) + ('after' in target ? 1 : 0) : list.length;
		return { ...without, [target.zone]: insertAt(list, index, moved) };
	});
}

/** Removes a node; a folder's contents move up to where it was, unless `withContents`. */
export function removeNode(state: SpacesState, spaceId: string, id: string, withContents = false): SpacesState | undefined {
	return withSpace(state, spaceId, (space) => {
		const at = locate(space, id);
		if (!at) {
			return undefined;
		}
		if (at.node.type === 'folder' && !withContents && at.node.children.length) {
			const children = at.node.children;
			const replace = (list: readonly SpaceNode[]): SpaceNode[] =>
				list.flatMap((n) => (n.id === id ? children : n.type === 'folder' ? [{ ...n, children: replace(n.children) }] : [n]));
			return { ...space, pinned: replace(space.pinned) };
		}
		return takeOut(space, id)[0];
	});
}

/** A new item at the top of today's tabs, or at `index`. */
export function addTab(state: SpacesState, spaceId: string, item: SpaceItem, index = 0): SpacesState | undefined {
	return withSpace(state, spaceId, (space) => (locate(space, item.id) ? undefined : { ...space, tabs: insertAt(space.tabs, index, item) }));
}

export function addFolder(state: SpacesState, spaceId: string, folder: SpaceFolder, parentId?: string): SpacesState | undefined {
	if (folder.type !== 'folder' || folder.children.length) {
		return undefined;
	}
	return withSpace(state, spaceId, (space) => {
		if (locate(space, folder.id)) {
			return undefined;
		}
		if (!parentId) {
			return { ...space, pinned: [...space.pinned, folder] };
		}
		const parent = locate(space, parentId);
		if (!parent || parent.node.type !== 'folder' || parent.depth + 1 >= limits.depth) {
			return undefined;
		}
		const [pinned, inserted] = insertIntoTree(space.pinned, folder, parentId, 'into');
		return inserted ? { ...space, pinned } : undefined;
	});
}

/** Changes the fields of an item wherever it is: its page moved on, its title or icon arrived. */
export function updateItem(state: SpacesState, id: string, patch: Partial<Pick<SpaceItem, 'title' | 'target' | 'favicon' | 'home'>>): SpacesState {
	const change = (node: SpaceNode): SpaceNode => (node.type === 'item' && node.id === id ? { ...node, ...patch } : node);
	let changed = false;
	const spaces = state.spaces.map((space) => {
		if (!locate(space, id)) {
			return space;
		}
		changed = true;
		return { ...space, favorites: space.favorites.map((n) => change(n) as SpaceItem), tabs: space.tabs.map((n) => change(n) as SpaceItem), pinned: mapTree(space.pinned, change) };
	});
	return changed ? { ...state, spaces } : state;
}

export function setFolder(state: SpacesState, spaceId: string, id: string, patch: Partial<Pick<SpaceFolder, 'name' | 'open'>>): SpacesState | undefined {
	return withSpace(state, spaceId, (space) => {
		const at = locate(space, id);
		if (!at || at.node.type !== 'folder') {
			return undefined;
		}
		const name = patch.name === undefined ? undefined : oneLine(patch.name, limits.name);
		if (name === '') {
			return undefined;
		}
		return { ...space, pinned: mapTree(space.pinned, (n) => (n.id === id && n.type === 'folder' ? { ...n, ...(name ? { name } : {}), ...(patch.open === undefined ? {} : { open: patch.open }) } : n)) };
	});
}

/** Closes every tab of today; bookmarks stay. */
export function clearTabs(state: SpacesState, spaceId: string): SpacesState | undefined {
	return withSpace(state, spaceId, (space) => (space.tabs.length ? { ...space, tabs: [] } : undefined));
}

export function addSpace(state: SpacesState, id: string, name?: string): SpacesState | undefined {
	if (state.spaces.length >= limits.spaces || state.spaces.some((s) => s.id === id) || !idPattern.test(id)) {
		return undefined;
	}
	const index = state.spaces.length;
	const space = emptySpace(id, oneLine(name, limits.name) || `Space ${index + 1}`, index);
	return { ...state, current: id, spaces: [...state.spaces, space] };
}

export function setSpace(state: SpacesState, id: string, patch: Partial<Pick<Space, 'name' | 'icon' | 'color'>>): SpacesState | undefined {
	const name = patch.name === undefined ? undefined : oneLine(patch.name, limits.name);
	const icon = patch.icon === undefined ? undefined : oneLine(patch.icon, 8);
	if (name === '' || icon === '' || (patch.color !== undefined && !/^#[0-9a-f]{6}$/i.test(patch.color))) {
		return undefined;
	}
	return withSpace(state, id, (space) => ({ ...space, ...(name ? { name } : {}), ...(icon ? { icon } : {}), ...(patch.color ? { color: patch.color.toLowerCase() } : {}) }));
}

/** Removes a space; the last one cannot go. The current one moves to the space before it. */
export function removeSpace(state: SpacesState, id: string): SpacesState | undefined {
	const index = state.spaces.findIndex((s) => s.id === id);
	if (index < 0 || state.spaces.length === 1) {
		return undefined;
	}
	const spaces = state.spaces.filter((s) => s.id !== id);
	const current = state.current === id ? spaces[Math.max(0, index - 1)]!.id : state.current;
	return { ...state, current, spaces };
}

export function selectSpace(state: SpacesState, id: string): SpacesState | undefined {
	return state.spaces.some((s) => s.id === id) && state.current !== id ? { ...state, current: id } : undefined;
}

/** Moves a space in the switcher to `index`. */
export function placeSpace(state: SpacesState, id: string, index: number): SpacesState | undefined {
	const from = state.spaces.findIndex((s) => s.id === id);
	if (from < 0) {
		return undefined;
	}
	const rest = state.spaces.filter((s) => s.id !== id);
	return { ...state, spaces: insertAt(rest, index, state.spaces[from]!) };
}

// ---------------------------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------------------------

/**
 * Columns of the favorites grid: as many tiles as fit at `minTile` wide, never more than four
 * (Arc's rule) and never more than there are favorites; the tiles then stretch to fill.
 */
export function favoriteColumns(width: number, count: number, minTile = 52, gap = 6): number {
	if (count <= 0 || !(width > 0)) {
		return 1;
	}
	const fit = Math.floor((width + gap) / (minTile + gap));
	return Math.max(1, Math.min(4, count, fit));
}
