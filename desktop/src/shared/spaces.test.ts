import * as assert from 'node:assert';
import { test } from 'node:test';
import {
	addFolder,
	addSpace,
	addTab,
	clearTabs,
	favoriteColumns,
	itemsOf,
	limits,
	locate,
	moveNode,
	readSpaces,
	relativePath,
	removeNode,
	removeSpace,
	selectSpace,
	setFolder,
	updateItem,
	webTarget,
	type Space,
	type SpaceFolder,
	type SpaceItem,
	type SpaceNode,
	type SpacesState,
} from './spaces.ts';

let n = 0;
const makeId = (): string => `s-test${++n}`;
const web = (id: string, target = `https://example.com/${id}`, extra: Partial<SpaceItem> = {}): SpaceItem => ({ type: 'item', id, kind: 'web', title: id, target, ...extra });
const folder = (id: string, children: SpaceNode[] = [], open = false): SpaceFolder => ({ type: 'folder', id, name: id, open, children });

function state(space: Partial<Space> = {}): SpacesState {
	return { version: 1, current: 's-main', spaces: [{ id: 's-main', name: 'Main', icon: '🪐', color: '#7c6cf2', favorites: [], pinned: [], tabs: [], ...space }] };
}
const main = (s: SpacesState | undefined): Space => {
	assert.ok(s, 'the change was refused');
	return s.spaces.find((x) => x.id === 's-main')!;
};
const ids = (list: readonly SpaceNode[]): string[] => list.map((x) => x.id);

test('nothing readable gives one empty space', () => {
	for (const raw of [undefined, null, 42, 'x', {}, { version: 2, spaces: [] }, { version: 1, spaces: 'no' }, { version: 1, spaces: [{ id: 'bad id' }] }]) {
		const read = readSpaces(raw, makeId);
		assert.strictEqual(read.spaces.length, 1);
		assert.strictEqual(read.current, read.spaces[0]!.id);
		assert.deepStrictEqual([read.spaces[0]!.favorites, read.spaces[0]!.pinned, read.spaces[0]!.tabs], [[], [], []]);
	}
});

test('a state survives a round trip unchanged', () => {
	const s = state({
		favorites: [web('t-a', 'https://a.example/', { favicon: 'data:image/png;base64,AAAA' })],
		pinned: [web('t-b'), folder('f-one', [web('t-c', 'https://c.example/x', { home: 'https://c.example/' }), folder('f-two', [{ type: 'item', id: 'i-file', kind: 'file', title: 'main.ts', target: 'src/main.ts', root: '/Users/me/project' }])], true)],
		tabs: [{ type: 'item', id: 't-term', kind: 'terminal', title: 'zsh', target: '/Users/me' }, web('t-new', '')],
	});
	assert.deepStrictEqual(readSpaces(JSON.parse(JSON.stringify(s))), s);
});

test('malformed entries are dropped, not repaired', () => {
	const read = readSpaces({
		version: 1,
		current: 's-gone',
		spaces: [{
			id: 's-main',
			name: '  Main\nspace ',
			favorites: [
				web('t-ok'),
				web('t-js', 'javascript:alert(1)'),
				web('t-ftp', 'ftp://example.com/'),
				{ ...web('t-icon'), favicon: 'data:text/html;base64,AAAA' },
				{ type: 'item', id: 'no id', kind: 'web', target: '' },
				{ type: 'item', id: 't-kind', kind: 'shell', target: '/' },
			],
			pinned: [
				{ type: 'item', id: 'i-up', kind: 'file', target: '../etc/passwd', root: '/Users/me' },
				{ type: 'item', id: 'i-abs', kind: 'file', target: '/etc/passwd', root: '/Users/me' },
				{ type: 'item', id: 'i-noroot', kind: 'file', target: 'a.txt' },
				{ type: 'item', id: 't-relterm', kind: 'terminal', target: 'relative/dir' },
				web('t-ok'),
			],
			tabs: [],
		}],
	});
	const space = read.spaces[0]!;
	assert.strictEqual(read.current, 's-main');
	assert.strictEqual(space.name, 'Main space');
	assert.deepStrictEqual(ids(space.favorites), ['t-ok', 't-icon']);
	assert.strictEqual(space.favorites[1]!.favicon, undefined, 'a favicon that is not an image is dropped');
	assert.deepStrictEqual(ids(space.pinned), [], 'files leading out, files with no root, relative terminals and repeated ids go');
});

test('folders deeper than the limit are dropped with what they hold', () => {
	let deep: SpaceNode = web('t-leaf');
	for (let i = limits.depth + 2; i > 0; i--) {
		deep = folder(`f-${i}`, [deep], true);
	}
	const read = readSpaces(state({ pinned: [deep] }));
	let depth = 0;
	let node: SpaceNode | undefined = read.spaces[0]!.pinned[0];
	while (node?.type === 'folder') {
		depth++;
		node = node.children[0];
	}
	assert.strictEqual(depth, limits.depth);
});

test('web targets: http, https, about:blank and empty only', () => {
	assert.strictEqual(webTarget('https://a.b/c?d#e'), 'https://a.b/c?d#e');
	assert.strictEqual(webTarget(''), '');
	assert.strictEqual(webTarget('about:blank'), 'about:blank');
	for (const bad of ['file:///etc/passwd', 'javascript:1', 'data:text/html,x', 'hoverdeck://app/', 'https://a\nb', 42]) {
		assert.strictEqual(webTarget(bad), undefined, String(bad));
	}
	assert.strictEqual(webTarget('https://a.b/c'), webTarget('https://a.b/c'), 'the same answer twice in a row');
});

test('relative paths cannot lead out', () => {
	assert.strictEqual(relativePath('src/main.ts'), 'src/main.ts');
	for (const bad of ['', '/abs', '../x', 'a/../b', 'a//b', 'a/./b', 'C:\\x', 'a\\b', 'a\u0000b']) {
		assert.strictEqual(relativePath(bad), undefined, JSON.stringify(bad));
	}
});

test('a tab pinned into a folder remembers the page it was pinned at', () => {
	const s = state({ pinned: [folder('f-work')], tabs: [web('t-a', 'https://a.example/inbox')] });
	const moved = main(moveNode(s, 's-main', 't-a', { zone: 'pinned', into: 'f-work' }));
	assert.deepStrictEqual(moved.tabs, []);
	const f = moved.pinned[0] as SpaceFolder;
	assert.strictEqual(f.open, true, 'the folder opens to show what went in');
	assert.deepStrictEqual(f.children[0], { ...web('t-a', 'https://a.example/inbox'), home: 'https://a.example/inbox' });
});

test('a bookmark moved to today forgets its home', () => {
	const s = state({ favorites: [web('t-a', 'https://a.example/now', { home: 'https://a.example/' })], tabs: [web('t-b')] });
	const moved = main(moveNode(s, 's-main', 't-a', { zone: 'tabs', after: 't-b' }));
	assert.deepStrictEqual(ids(moved.tabs), ['t-b', 't-a']);
	assert.strictEqual(moved.tabs[1]!.home, undefined);
});

test('moving within a zone keeps the order asked for', () => {
	const s = state({ favorites: [web('t-a'), web('t-b'), web('t-c')] });
	assert.deepStrictEqual(ids(main(moveNode(s, 's-main', 't-c', { zone: 'favorites', before: 't-a' })).favorites), ['t-c', 't-a', 't-b']);
	assert.deepStrictEqual(ids(main(moveNode(s, 's-main', 't-a', { zone: 'favorites', after: 't-c' })).favorites), ['t-b', 't-c', 't-a']);
	assert.deepStrictEqual(ids(main(moveNode(s, 's-main', 't-a', { zone: 'favorites' })).favorites), ['t-b', 't-c', 't-a']);
});

test('folders stay among the bookmarks and out of themselves', () => {
	const s = state({ pinned: [folder('f-a', [folder('f-b', [web('t-x')])]), web('t-y')], tabs: [web('t-z')] });
	assert.strictEqual(moveNode(s, 's-main', 'f-a', { zone: 'tabs' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 'f-a', { zone: 'favorites' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 'f-a', { zone: 'pinned', into: 'f-b' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 'f-a', { zone: 'pinned', before: 't-x' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 'f-a', { zone: 'pinned', into: 'f-a' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 't-z', { zone: 'pinned', into: 't-y' }), undefined, 'only a folder takes things in');
	const out = main(moveNode(s, 's-main', 'f-b', { zone: 'pinned', after: 't-y' }));
	assert.deepStrictEqual(ids(out.pinned), ['f-a', 't-y', 'f-b']);
	assert.deepStrictEqual((out.pinned[0] as SpaceFolder).children, []);
});

test('a reference in another zone is refused rather than guessed', () => {
	const s = state({ favorites: [web('t-a')], tabs: [web('t-b'), web('t-c')] });
	assert.strictEqual(moveNode(s, 's-main', 't-c', { zone: 'favorites', before: 't-b' }), undefined);
	assert.strictEqual(moveNode(s, 's-main', 't-missing', { zone: 'tabs' }), undefined);
	assert.strictEqual(moveNode(s, 's-other', 't-c', { zone: 'tabs' }), undefined);
});

test('a folder cannot be moved deeper than the limit', () => {
	let chain: SpaceFolder = folder(`f-d${limits.depth - 1}`);
	for (let i = limits.depth - 2; i >= 0; i--) {
		chain = folder(`f-d${i}`, [chain]);
	}
	const s = state({ pinned: [chain, folder('f-small')] });
	assert.strictEqual(moveNode(s, 's-main', 'f-small', { zone: 'pinned', into: `f-d${limits.depth - 1}` }), undefined);
	assert.ok(moveNode(s, 's-main', 'f-small', { zone: 'pinned', into: `f-d${limits.depth - 2}` }));
	assert.strictEqual(addFolder(s, 's-main', folder('f-new'), `f-d${limits.depth - 1}`), undefined);
});

test('removing a folder keeps what it held, unless asked', () => {
	const s = state({ pinned: [web('t-a'), folder('f-x', [web('t-b'), web('t-c')]), web('t-d')] });
	assert.deepStrictEqual(ids(main(removeNode(s, 's-main', 'f-x')).pinned), ['t-a', 't-b', 't-c', 't-d']);
	assert.deepStrictEqual(ids(main(removeNode(s, 's-main', 'f-x', true)).pinned), ['t-a', 't-d']);
	assert.strictEqual(removeNode(s, 's-main', 'f-missing'), undefined);
});

test('the state passed in is never changed', () => {
	const s = state({ pinned: [folder('f-x', [web('t-b')])], tabs: [web('t-a')] });
	const frozen = JSON.stringify(s);
	moveNode(s, 's-main', 't-a', { zone: 'pinned', into: 'f-x' });
	removeNode(s, 's-main', 'f-x');
	updateItem(s, 't-b', { title: 'changed' });
	setFolder(s, 's-main', 'f-x', { name: 'Renamed', open: true });
	assert.strictEqual(JSON.stringify(s), frozen);
});

test('an item is updated wherever it is', () => {
	const s = state({ pinned: [folder('f-x', [web('t-b')])] });
	const out = updateItem(s, 't-b', { title: 'Inbox', target: 'https://example.com/inbox' });
	const at = locate(main(out), 't-b')!;
	assert.strictEqual((at.node as SpaceItem).title, 'Inbox');
	assert.strictEqual(at.parent?.id, 'f-x');
	assert.strictEqual(updateItem(s, 't-missing', { title: 'x' }), s, 'nothing to change answers the same state');
});

test('tabs, folders and spaces', () => {
	let s: SpacesState = state();
	s = addTab(s, 's-main', web('t-a'))!;
	s = addTab(s, 's-main', web('t-b'))!;
	assert.deepStrictEqual(ids(main(s).tabs), ['t-b', 't-a'], 'a new tab goes on top');
	assert.strictEqual(addTab(s, 's-main', web('t-a')), undefined, 'an id is used once');
	s = addFolder(s, 's-main', folder('f-new'))!;
	assert.strictEqual(setFolder(s, 's-main', 'f-new', { name: '   ' }), undefined);
	s = setFolder(s, 's-main', 'f-new', { name: 'Work' })!;
	assert.strictEqual((main(s).pinned[0] as SpaceFolder).name, 'Work');
	s = clearTabs(s, 's-main')!;
	assert.deepStrictEqual(main(s).tabs, []);
	assert.strictEqual(clearTabs(s, 's-main'), undefined, 'nothing to clear');
	s = addSpace(s, 's-two', 'Two')!;
	assert.strictEqual(s.current, 's-two');
	s = selectSpace(s, 's-main')!;
	s = removeSpace(s, 's-main')!;
	assert.strictEqual(s.current, 's-two');
	assert.strictEqual(removeSpace(s, 's-two'), undefined, 'the last space stays');
});

test('itemsOf lists favorites, bookmarks in folders, then tabs', () => {
	const s = state({ favorites: [web('t-a')], pinned: [folder('f-x', [web('t-b')]), web('t-c')], tabs: [web('t-d')] });
	assert.deepStrictEqual(itemsOf(main(s)).map((i) => i.id), ['t-a', 't-b', 't-c', 't-d']);
});

test('favorites: as many as fit, four at most', () => {
	assert.strictEqual(favoriteColumns(240, 4), 4);
	assert.strictEqual(favoriteColumns(160, 4), 2);
	assert.strictEqual(favoriteColumns(110, 4), 2);
	assert.strictEqual(favoriteColumns(100, 4), 1);
	assert.strictEqual(favoriteColumns(800, 9), 4);
	assert.strictEqual(favoriteColumns(800, 2), 2);
	assert.strictEqual(favoriteColumns(800, 0), 1);
	assert.strictEqual(favoriteColumns(Number.NaN, 3), 1);
});

test('titles are one line: control characters and line separators become spaces', () => {
	const read = readSpaces(state({ tabs: [web('t-a', '', { title: 'a b c\nd\u0007e' })] }));
	assert.strictEqual(read.spaces[0]!.tabs[0]!.title, 'a b c d e');
	assert.strictEqual(webTarget('https://a.example/ '), undefined);
});
