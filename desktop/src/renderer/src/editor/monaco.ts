// Monaco, loaded the first time an editor opens, with shiki's TextMate grammars for its
// colours: Monaco's own Monarch grammars are a rough approximation, the TextMate ones are what
// VS Code itself highlights with. Monaco keeps everything else (its JSON, CSS, HTML and
// TypeScript language features run in their workers; the rest of its languages give
// brackets, comments and indentation rules).
//
// The tokens provider follows @shikijs/monaco (MIT): each line is tokenized by the grammar,
// and each token's colour is mapped back to the first theme rule of that colour, whose scope
// Monaco then styles. It is written out here rather than imported because that adapter
// registers languages once and wraps `monaco.editor.setTheme`, where grammars here load one
// at a time and the theme follows the system's light or dark.
import type * as Monaco from 'monaco-editor';
import type { HighlighterCore, ThemeRegistrationAny } from 'shiki/core';
import type { StateStack } from 'shiki/textmate';
import { trackOverlay } from '../overlays';

export type MonacoApi = typeof Monaco;

let loading: Promise<MonacoApi> | undefined;
let highlighter: HighlighterCore | undefined;
let textmate: typeof import('shiki/textmate') | undefined;
let api: MonacoApi | undefined;

/** Grammars this module has turned into tokens providers, by Monaco language id. */
const grammars = new Map<string, string>();
const pending = new Map<string, Promise<void>>();

const themes = { dark: 'dark-plus', light: 'light-plus' } as const;
const scheme = window.matchMedia('(prefers-color-scheme: dark)');
/** The colour map of the theme in use, as the provider reads it. */
let colorMap: string[] = [];

/**
 * Monaco's language id to shiki's grammar, where they differ. TypeScript and JavaScript use
 * the TSX and JSX grammars: Monaco runs `.tsx` and `.jsx` files as `typescript` and
 * `javascript` (its language service needs that), and a tokens provider has no way to tell
 * one file from another. The cost is a `<T>value` cast in a `.ts` file read as a tag.
 */
const grammarFor: Record<string, string> = {
	typescript: 'tsx',
	javascript: 'jsx',
	shell: 'shellscript',
	cpp: 'cpp',
	csharp: 'csharp',
	'objective-c': 'objective-c',
	mysql: 'sql',
	pgsql: 'sql',
	redis: 'shellscript',
	restructuredtext: 'rst',
	proto: 'proto',
	protobuf: 'proto',
	sb: 'vb',
	vb: 'vb',
	freemarker2: 'html',
};

/** Languages Monaco does not register and shiki has grammars for. */
const extraLanguages: Array<{ id: string; extensions: string[]; filenames?: string[]; aliases: string[] }> = [
	{ id: 'toml', extensions: ['.toml'], filenames: ['Cargo.lock', 'poetry.lock', 'uv.lock'], aliases: ['TOML'] },
	{ id: 'vue', extensions: ['.vue'], aliases: ['Vue'] },
	{ id: 'svelte', extensions: ['.svelte'], aliases: ['Svelte'] },
	{ id: 'astro', extensions: ['.astro'], aliases: ['Astro'] },
	{ id: 'dotenv', extensions: ['.env'], filenames: ['.env', '.env.local', '.env.example', '.env.development', '.env.production', '.env.test'], aliases: ['Environment'] },
	{ id: 'diff', extensions: ['.diff', '.patch'], aliases: ['Diff'] },
	{ id: 'make', extensions: ['.mk', '.mak'], filenames: ['Makefile', 'makefile', 'GNUmakefile'], aliases: ['Makefile'] },
	{ id: 'cmake', extensions: ['.cmake'], filenames: ['CMakeLists.txt'], aliases: ['CMake'] },
	{ id: 'nginx', extensions: ['.nginx'], filenames: ['nginx.conf'], aliases: ['Nginx'] },
	{ id: 'prisma', extensions: ['.prisma'], aliases: ['Prisma'] },
	{ id: 'zig', extensions: ['.zig'], aliases: ['Zig'] },
	{ id: 'nix', extensions: ['.nix'], aliases: ['Nix'] },
	{ id: 'haskell', extensions: ['.hs'], aliases: ['Haskell'] },
	{ id: 'ocaml', extensions: ['.ml', '.mli'], aliases: ['OCaml'] },
	{ id: 'groovy', extensions: ['.groovy', '.gradle'], aliases: ['Groovy'] },
	{ id: 'jsonc', extensions: ['.jsonc'], filenames: ['tsconfig.json', 'jsconfig.json', '.eslintrc.json', 'settings.json', 'launch.json', 'tasks.json', 'devcontainer.json'], aliases: ['JSON with Comments'] },
];

/**
 * Comments of the languages above. Monaco's own languages come with a configuration; these come
 * with a grammar only, and a language with no configuration has no brackets: nothing was
 * coloured or matched in a `.toml` or `.vue` file. Taken from each language's syntax.
 */
const languageComments: Record<string, Monaco.languages.CommentRule> = {
	toml: { lineComment: '#' },
	vue: { blockComment: ['<!--', '-->'] },
	svelte: { blockComment: ['<!--', '-->'] },
	astro: { blockComment: ['<!--', '-->'] },
	dotenv: { lineComment: '#' },
	make: { lineComment: '#' },
	cmake: { lineComment: '#', blockComment: ['#[[', ']]'] },
	nginx: { lineComment: '#' },
	prisma: { lineComment: '//' },
	zig: { lineComment: '//' },
	nix: { lineComment: '#', blockComment: ['/*', '*/'] },
	haskell: { lineComment: '--', blockComment: ['{-', '-}'] },
	ocaml: { blockComment: ['(*', '*)'] },
	groovy: { lineComment: '//', blockComment: ['/*', '*/'] },
	jsonc: { lineComment: '//', blockComment: ['/*', '*/'] },
};

/** Brackets, auto-closing and surrounding pairs; a diff has none, its lines are other files' code. */
function languageConfiguration(comments: Monaco.languages.CommentRule, noBrackets: boolean): Monaco.languages.LanguageConfiguration {
	if (noBrackets) {
		return { comments, brackets: [] };
	}
	const brackets: Monaco.languages.CharacterPair[] = [['{', '}'], ['[', ']'], ['(', ')']];
	const quotes = [['"', '"'], ["'", "'"], ['`', '`']].map(([open, close]) => ({ open: open!, close: close!, notIn: ['string', 'comment'] }));
	return {
		comments,
		brackets,
		autoClosingPairs: [...brackets.map(([open, close]) => ({ open, close })), ...quotes],
		surroundingPairs: [...brackets.map(([open, close]) => ({ open, close })), ...quotes],
	};
}

class TokenizerState implements Monaco.languages.IState {
	constructor(readonly stack: StateStack) {}

	clone(): TokenizerState {
		return new TokenizerState(this.stack);
	}

	/** Equal states let Monaco stop re-tokenizing below an edit once the grammar agrees again. */
	equals(other: Monaco.languages.IState): boolean {
		return other instanceof TokenizerState && (other.stack === this.stack || other.stack.equals(this.stack));
	}
}

/** Lines past this are not tokenized: a minified file would hold the renderer up. */
const longLine = 20_000;

function provider(grammarName: string): Monaco.languages.EncodedTokensProvider | Monaco.languages.TokensProvider {
	const grammar = highlighter!.getLanguage(grammarName);
	const meta = textmate!.EncodedTokenMetadata;
	return {
		getInitialState: () => new TokenizerState(textmate!.INITIAL),
		tokenize(line: string, state: Monaco.languages.IState): Monaco.languages.ILineTokens {
			const stack = (state as TokenizerState).stack;
			if (line.length >= longLine) {
				return { endState: state, tokens: [{ startIndex: 0, scopes: '' }] };
			}
			const result = grammar.tokenizeLine2(line, stack, 500);
			const tokens: Monaco.languages.IToken[] = [];
			for (let i = 0; i < result.tokens.length; i += 2) {
				const metadata = result.tokens[i + 1]!;
				const color = normalizeColor(colorMap[meta.getForeground(metadata)]);
				const name = color ? tokenName(color, meta.getFontStyle(metadata)) : 'hd';
				tokens.push({ startIndex: result.tokens[i]!, scopes: name + standardSuffix[meta.getTokenType(metadata)] });
			}
			return { endState: new TokenizerState(result.ruleStack), tokens };
		},
	} as Monaco.languages.TokensProvider;
}

/**
 * A token is named after its colour and font style (`hd-ce9178-1`), and each theme carries one
 * rule per such name (`colourRules`). The grammar's own token type goes after it as a segment:
 * Monaco reads `comment`, `string` and `regex` out of the name (`toStandardTokenType`) and the
 * bracket pair colouring, bracket matching and auto-closing skip brackets inside those. Naming
 * a token after the first theme rule of its colour lost that: a string's colour could belong to
 * a rule with no `string` in its name, and `"(("` took part in the bracket pairs. The trie
 * finds no child `string` under `hd-…`, so the suffix changes no colour.
 */
const standardSuffix = ['', '.comment', '.string', '.regex'];

function tokenName(color: string, fontStyle: number): string {
	return `hd-${color}-${fontStyle & 15}`;
}

/** One rule per colour of the theme's colour map and per font style. */
function colourRules(map: readonly string[]): Monaco.editor.ITokenThemeRule[] {
	const rules: Monaco.editor.ITokenThemeRule[] = [];
	for (const color of new Set(map.map((c) => normalizeColor(c)).filter((c): c is string => !!c))) {
		for (let bits = 0; bits < 16; bits++) {
			rules.push({ token: tokenName(color, bits), foreground: color, fontStyle: fontStyleOf(bits) });
		}
	}
	return rules;
}

function normalizeColor(color: string | string[] | undefined): string | undefined {
	const value = Array.isArray(color) ? color[0] : color;
	if (!value) {
		return undefined;
	}
	let hex = (value.startsWith('#') ? value.slice(1) : value).toLowerCase();
	if (hex.length === 3 || hex.length === 4) {
		hex = [...hex].map((c) => c + c).join('');
	}
	return hex;
}

function fontStyleOf(bits: number): string {
	const styles: string[] = [];
	if (bits & 1) styles.push('italic');
	if (bits & 2) styles.push('bold');
	if (bits & 4) styles.push('underline');
	if (bits & 8) styles.push('strikethrough');
	return styles.join(' ');
}

function normalizeFontStyle(value: string | undefined): string {
	const set = new Set((value ?? '').toLowerCase().split(/[\s,]+/).map((s) => (s === 'line-through' ? 'strikethrough' : s)));
	return ['italic', 'bold', 'underline', 'strikethrough'].filter((s) => set.has(s)).join(' ');
}

/** A TextMate theme as Monaco's: one rule per scope, the editor colours as they are. */
function monacoTheme(theme: ThemeRegistrationAny): Monaco.editor.IStandaloneThemeData {
	const rules: Monaco.editor.ITokenThemeRule[] = [];
	for (const { scope, settings } of (theme.settings ?? theme.tokenColors ?? []) as Array<{ scope?: string | string[]; settings?: { foreground?: string; background?: string; fontStyle?: string } }>) {
		if (!settings || (!settings.foreground && !settings.background && !settings.fontStyle)) {
			continue;
		}
		for (const token of Array.isArray(scope) ? scope : scope ? [scope] : []) {
			rules.push({ token, foreground: normalizeColor(settings.foreground), background: normalizeColor(settings.background), fontStyle: normalizeFontStyle(settings.fontStyle) });
		}
	}
	const colors = Object.fromEntries(Object.entries(theme.colors ?? {}).map(([key, value]) => [key, `#${normalizeColor(value as string)}`]));
	return { base: theme.type === 'light' ? 'vs' : 'vs-dark', inherit: false, colors, rules };
}

const monacoThemes = new Map<string, Monaco.editor.IStandaloneThemeData>();

/** The theme for the system's scheme, and the tokens providers again: they map colours. */
function applyTheme(): void {
	const name = scheme.matches ? themes.dark : themes.light;
	const result = highlighter!.setTheme(name);
	colorMap = [...result.colorMap];
	api!.editor.setTheme(name);
	for (const [language, grammar] of grammars) {
		api!.languages.setTokensProvider(language, provider(grammar));
	}
}

async function load(): Promise<MonacoApi> {
	const [monaco, core, engine, langs, shikiThemes, tm, editorWorker, jsonWorker, cssWorker, htmlWorker, tsWorker] = await Promise.all([
		import('monaco-editor'),
		import('shiki/core'),
		import('shiki/engine/javascript'),
		import('shiki/langs'),
		import('shiki/themes'),
		import('shiki/textmate'),
		import('monaco-editor/editor/editor.worker?worker'),
		import('monaco-editor/language/json/json.worker?worker'),
		import('monaco-editor/language/css/css.worker?worker'),
		import('monaco-editor/language/html/html.worker?worker'),
		import('monaco-editor/language/typescript/ts.worker?worker'),
	]);
	// Monaco is handed its workers, so it never builds a blob: bootstrap (the CSP allows only
	// the renderer's own files as workers).
	(globalThis as { MonacoEnvironment?: Monaco.Environment }).MonacoEnvironment = {
		getWorker(_id: string, label: string): Worker {
			switch (label) {
				case 'json':
					return new jsonWorker.default();
				case 'css':
				case 'scss':
				case 'less':
					return new cssWorker.default();
				case 'html':
				case 'handlebars':
				case 'razor':
					return new htmlWorker.default();
				case 'typescript':
				case 'javascript':
					return new tsWorker.default();
				default:
					return new editorWorker.default();
			}
		},
	};
	textmate = tm;
	bundled = langs.bundledLanguages as Record<string, () => Promise<unknown>>;
	highlighter = await core.createHighlighterCore({
		themes: [shikiThemes.bundledThemes[themes.dark](), shikiThemes.bundledThemes[themes.light]()],
		langs: [],
		// The JavaScript regex engine, not Oniguruma: WebAssembly would need 'wasm-unsafe-eval'
		// in the CSP. `forgiving` skips a pattern it cannot translate instead of failing the grammar.
		engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
	});
	for (const name of Object.values(themes)) {
		const data = monacoTheme(highlighter.getTheme(name) as ThemeRegistrationAny);
		data.rules.push(...colourRules(highlighter.setTheme(name).colorMap));
		monacoThemes.set(name, data);
		monaco.editor.defineTheme(name, data);
	}
	for (const language of extraLanguages) {
		monaco.languages.register(language);
		monaco.languages.setLanguageConfiguration(language.id, languageConfiguration(languageComments[language.id] ?? {}, language.id === 'diff'));
	}
	// Without a project (no node_modules, no tsconfig) every import would be an error: the
	// TypeScript service checks syntax only, and completes from the open files.
	const tsLanguage = (monaco as unknown as { typescript: { typescriptDefaults: TsDefaults; javascriptDefaults: TsDefaults } }).typescript;
	for (const defaults of [tsLanguage.typescriptDefaults, tsLanguage.javascriptDefaults]) {
		defaults.setDiagnosticsOptions({ noSemanticValidation: true, noSyntaxValidation: false });
		defaults.setCompilerOptions({ allowNonTsExtensions: true, allowJs: true, jsx: 1, target: 99, module: 99, moduleResolution: 100 });
	}
	api = monaco;
	trackMonacoOverlays();
	applyTheme();
	scheme.addEventListener('change', applyTheme);
	return monaco;
}

/**
 * Monaco's context menu is a fixed-position element of its own, and can reach over a page in
 * the next group; it is an overlay like ours (overlays.ts). Clicking the picture of a page it
 * covers gives the keyboard back to the editor, which closes it.
 */
function trackMonacoOverlays(): void {
	const tracked = new Map<HTMLElement, () => void>();
	const consider = (node: Node): void => {
		if (node instanceof HTMLElement && node.classList.contains('context-view') && !tracked.has(node)) {
			tracked.set(node, trackOverlay(node, () => (document.activeElement as HTMLElement | null)?.blur()));
		}
	};
	new MutationObserver((records) => {
		for (const record of records) {
			record.addedNodes.forEach(consider);
			record.removedNodes.forEach((node) => {
				if (node instanceof HTMLElement && tracked.has(node)) {
					tracked.get(node)!();
					tracked.delete(node);
				}
			});
		}
	}).observe(document.body, { childList: true, subtree: true });
	document.querySelectorAll('.context-view').forEach(consider);
}

interface TsDefaults {
	setDiagnosticsOptions(options: { noSemanticValidation: boolean; noSyntaxValidation: boolean }): void;
	setCompilerOptions(options: Record<string, unknown>): void;
}

let bundled: Record<string, () => Promise<unknown>> = {};

export function loadMonaco(): Promise<MonacoApi> {
	return (loading ??= load());
}

/** The theme Monaco is drawing in, for an editor created now. */
export function currentTheme(): string {
	return scheme.matches ? themes.dark : themes.light;
}

/**
 * The language of a file by Monaco's own table: its exact file name first, then the longest
 * extension that matches, `plaintext` otherwise.
 */
export function languageFor(monaco: MonacoApi, path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	const lower = name.toLowerCase();
	let best: { id: string; length: number } | undefined;
	for (const language of monaco.languages.getLanguages()) {
		if (language.filenames?.some((f) => f === name || f.toLowerCase() === lower)) {
			return language.id;
		}
		for (const extension of language.extensions ?? []) {
			if (lower.endsWith(extension.toLowerCase()) && (!best || extension.length > best.length)) {
				best = { id: language.id, length: extension.length };
			}
		}
	}
	return best?.id ?? 'plaintext';
}

/** The language's display name, as Monaco has it. */
export function languageName(monaco: MonacoApi, id: string): string {
	return monaco.languages.getLanguages().find((l) => l.id === id)?.aliases?.[0] ?? id;
}

/**
 * Loads the TextMate grammar for a Monaco language and makes it the language's tokenizer.
 * A language shiki has no grammar for keeps Monaco's own.
 */
export function ensureGrammar(language: string): Promise<void> {
	if (grammars.has(language) || !api || !highlighter) {
		return Promise.resolve();
	}
	const name = grammarFor[language] ?? language;
	const importer = bundled[name];
	if (!importer) {
		return Promise.resolve();
	}
	let promise = pending.get(language);
	if (!promise) {
		promise = (async () => {
			try {
				const module = (await importer()) as { default: Parameters<HighlighterCore['loadLanguage']>[0] };
				await highlighter!.loadLanguage(module.default);
				grammars.set(language, name);
				api!.languages.setTokensProvider(language, provider(name));
			} catch (error) {
				// The grammar could not load: Monaco's own tokenizer stays.
				console.warn(`No TextMate grammar for ${language}: ${error instanceof Error ? error.message : String(error)}`);
			} finally {
				pending.delete(language);
			}
		})();
		pending.set(language, promise);
	}
	return promise;
}

/** A run of text of one colour and style, as `highlightCode` answers it. */
export interface CodeRun {
	readonly text: string;
	readonly color?: string;
	/** TextMate's font style bits: 1 italic, 2 bold, 4 underline, 8 strikethrough. */
	readonly fontStyle: number;
}

/**
 * A code block's lines as coloured runs in the theme in use, for the Markdown preview;
 * `undefined` for a language shiki has no grammar for. `language` is the fence's word
 * (`ts`, `bash`, `json`), shiki's aliases included.
 */
export async function highlightCode(code: string, language: string): Promise<CodeRun[][] | undefined> {
	await loadMonaco();
	const word = language.trim().toLowerCase();
	const name = grammarFor[word] ?? word;
	const importer = bundled[name];
	if (!word || !importer || !highlighter) {
		return undefined;
	}
	try {
		if (!highlighter.getLoadedLanguages().includes(name)) {
			const module = (await importer()) as { default: Parameters<HighlighterCore['loadLanguage']>[0] };
			await highlighter.loadLanguage(module.default);
		}
		const lines = highlighter.codeToTokensBase(code, { lang: name, theme: scheme.matches ? themes.dark : themes.light });
		return lines.map((line) => line.map((token) => ({ text: token.content, color: token.color, fontStyle: token.fontStyle ?? 0 })));
	} catch {
		return undefined;
	}
}
