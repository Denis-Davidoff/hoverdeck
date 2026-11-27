// The resources the ad blocker's filters name, assembled at run time like the lists (never shipped:
// uBlock Origin's are GPL-3.0, Brave's MPL-2.0):
//
// - uBlock Origin's scriptlets (`+js(json-prune, …)`, `+js(set-constant, …)`, …), which cut the
//   advertising out of a page's own data — YouTube's video ads among them — and quiet anti-adblock
//   scripts. Their sources are ES modules (`src/js/resources/*.js` in gorhill/uBlock) that register
//   functions with `registerScriptlet(fn, details)`; adblock-rust wants each as a resource holding
//   the function's source, with its helpers as `fn/javascript` dependencies. The modules are
//   fetched, their `import` / `export` lines dropped, and run **in a sandboxed renderer with no
//   network** (a hidden window of an in-memory session of its own), which hands back each
//   registered function's `toString()` and details. Running the fetched code in main or in a
//   utility process would give it Node.
// - uBlock Origin's neutral replacements for `$redirect` (`noop.js`, `google-analytics_analytics.js`,
//   a 1×1 GIF, …): `src/web_accessible_resources/`, named and aliased by `src/js/redirect-resources.js`
//   (read in the same sandbox).
// - Brave's own scriptlets (`brave/adblock-resources`, `dist/resources.json`), which Brave's lists use.
//
// A scriptlet or resource uBlock Origin marks `requiresTrust` gets permission bit 1, which only the
// lists Brave's catalogue trusts carry (`permission_mask`), as in Brave.
import { BrowserWindow, net, session } from 'electron';

const ubo = 'https://raw.githubusercontent.com/gorhill/uBlock/master/src';
const braveResources = 'https://raw.githubusercontent.com/brave/adblock-resources/master/dist/resources.json';

export interface Resource {
	name: string;
	aliases: string[];
	kind: { mime: string };
	/** base64 */
	content: string;
	dependencies?: string[];
	permission?: number;
}

interface Registered {
	name: string;
	aliases: string[];
	dependencies: string[];
	world: string;
	requiresTrust: boolean;
	source: string;
}

async function fetchBytes(url: string, limit = 4 * 1024 * 1024): Promise<Buffer> {
	const response = await net.fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(30_000) } as RequestInit);
	if (!response.ok) throw new Error(`${url}: ${response.status}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	if (bytes.length > limit) throw new Error(`${url}: too large`);
	return bytes;
}

const fetchText = async (url: string) => (await fetchBytes(url)).toString('utf8');

const importPattern = /^\s*import\s+(?:[^'";]*?\s+from\s+)?['"](\.\.?\/[\w./-]+\.js)['"]\s*;?/gm;

const escapeRe = (text: string) => text.replace(/[$]/g, '\\$');

/**
 * A module's source as a plain script: `import { A as B }` renames `B` back to `A` (and drops the
 * module's own `const A = B;`, A being declared by the module it came from), `import` lines go,
 * `export` keywords are removed.
 */
export function asScript(source: string): string {
	let out = source;
	for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from/g)) {
		for (const part of match[1]!.split(',')) {
			const alias = /^\s*([\w$]+)\s+as\s+([\w$]+)\s*$/.exec(part);
			if (!alias) continue;
			const [, name, local] = alias as unknown as [string, string, string];
			out = out
				.replace(new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var)\\s+${escapeRe(name)}\\s*=\\s*${escapeRe(local)}\\s*;?\\s*$`, 'gm'), '')
				.replace(new RegExp(`\\b${escapeRe(local)}\\b`, 'g'), name);
		}
	}
	return out
		.replace(importPattern, '')
		.replace(/^(\s*)export\s+default\s+/gm, '$1')
		.replace(/^(\s*)export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, '$1')
		.replace(/^(\s*)export\s*\{[^}]*\}\s*;?/gm, '$1');
}

/** `rel` against the module `from`, both relative to uBO's `src/js/`. */
function resolveModule(from: string, rel: string): string {
	const parts = from.split('/').slice(0, -1);
	for (const part of rel.split('/')) {
		if (part === '..') parts.pop();
		else if (part !== '.') parts.push(part);
	}
	return parts.join('/');
}

/**
 * Every module scriptlets.js reaches (`resources/base.js` left out: the sandbox brings its own
 * `registerScriptlet`), dependencies before the modules that import them, as ES modules run:
 * a class used at the top level of another module must already be declared.
 */
async function scriptletModules(): Promise<string[]> {
	const sources = new Map<string, string>();
	const queue = ['resources/scriptlets.js'];
	while (queue.length) {
		const name = queue.shift()!;
		if (sources.has(name) || name === 'resources/base.js' || sources.size > 200 || !/^[\w/.-]+\.js$/.test(name) || name.includes('..')) continue;
		const source = await fetchText(`${ubo}/js/${name}`);
		sources.set(name, source);
		for (const match of source.matchAll(importPattern)) queue.push(resolveModule(name, match[1]!));
	}
	const order: string[] = [];
	const visited = new Set<string>();
	const visit = (name: string) => {
		if (visited.has(name) || !sources.has(name)) return;
		visited.add(name);
		for (const match of sources.get(name)!.matchAll(importPattern)) visit(resolveModule(name, match[1]!));
		order.push(name);
	};
	visit('resources/scriptlets.js');
	return order.map((name) => asScript(sources.get(name)!));
}

/** Runs `code` in a sandboxed page with no network and answers what it evaluates to (JSON). */
async function inSandbox(code: string): Promise<unknown> {
	const ses = session.fromPartition('hoverdeck-adblock-resources', { cache: false });
	ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: details.url !== 'about:blank' }));
	ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	const window = new BrowserWindow({
		show: false,
		width: 100,
		height: 100,
		webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, javascript: true, images: false, spellcheck: false },
	});
	try {
		await window.loadURL('about:blank');
		const answer = await Promise.race([
			window.webContents.executeJavaScript(code),
			new Promise((_, reject) => setTimeout(() => reject(new Error('The scriptlets took too long to read.')), 20_000)),
		]);
		return JSON.parse(String(answer));
	} finally {
		window.destroy();
	}
}

async function scriptletResources(): Promise<Resource[]> {
	const modules = await scriptletModules();
	const program = (guarded: boolean) => `(() => {
		const registeredScriptlets = [];
		const registerScriptlet = (fn, details) => {
			details.fn = fn;
			fn.details = details;
			registeredScriptlets.push(details);
		};
		${modules.map((m) => (guarded ? `try {\n${m}\n} catch (e) { }` : m)).join('\n')}
		// A dependency is named once every module has registered its functions.
		const nameOf = (d) => (typeof d === 'function' ? d.details && d.details.name : d);
		return JSON.stringify(registeredScriptlets.map((d) => ({
			name: String(d.name), aliases: Array.isArray(d.aliases) ? d.aliases.map(String) : [],
			dependencies: Array.isArray(d.dependencies) ? d.dependencies.map(nameOf).filter(Boolean).map(String) : [],
			world: String(d.world || 'MAIN'), requiresTrust: !!d.requiresTrust, source: String(d.fn),
		})));
	})()`;
	// The modules' functions call each other's, so they are declared side by side at the top level.
	// If one module fails to run, each is tried in a block of its own instead, keeping the rest.
	const registered = await inSandbox(program(false)).catch(() => inSandbox(program(true))) as Registered[];
	if (!Array.isArray(registered) || registered.length < 20) throw new Error('uBlock Origin\'s scriptlets could not be read.');
	return registered.filter((r) => r.world !== 'ISOLATED' && /^[\w.-]+$/.test(r.name) && (/^function\s/.test(r.source) || (r.name.endsWith('.fn') && /^class\s/.test(r.source)))).map((r) => ({
		name: r.name,
		aliases: r.aliases,
		kind: { mime: r.name.endsWith('.fn') ? 'fn/javascript' : 'application/javascript' },
		content: Buffer.from(r.source).toString('base64'),
		dependencies: r.dependencies,
		permission: r.requiresTrust ? 1 : 0,
	}));
}

const mimeOf = (name: string): string | undefined => {
	const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1) : '';
	return ({ gif: 'image/gif', png: 'image/png', js: 'application/javascript', css: 'text/css', html: 'text/html', json: 'application/json', txt: 'text/plain', xml: 'text/xml', mp3: 'audio/mp3', mp4: 'video/mp4', '': 'text/plain' } as Record<string, string>)[extension];
};

async function redirectResources(): Promise<Resource[]> {
	const map = asScript(await fetchText(`${ubo}/js/redirect-resources.js`));
	const entries = await inSandbox(`JSON.stringify([...(${map.trim().replace(/;\s*$/, '')})].map(([name, d]) => [name, { alias: d.alias, params: !!d.params, requiresTrust: !!d.requiresTrust }]))`) as [string, { alias?: string | string[]; params: boolean; requiresTrust: boolean }][];
	if (!Array.isArray(entries)) throw new Error('uBlock Origin\'s redirect resources could not be read.');
	const out: Resource[] = [];
	const queue = entries.filter(([name, d]) => !d.params && /^[\w.-]+$/.test(name) && mimeOf(name));
	await Promise.all(Array.from({ length: 6 }, async () => {
		for (let entry = queue.shift(); entry; entry = queue.shift()) {
			const [name, details] = entry;
			try {
				const bytes = await fetchBytes(`${ubo}/web_accessible_resources/${name}`, 1024 * 1024);
				out.push({
					name,
					aliases: details.alias === undefined ? [] : (Array.isArray(details.alias) ? details.alias : [details.alias]).map(String),
					kind: { mime: mimeOf(name)! },
					content: bytes.toString('base64'),
					permission: details.requiresTrust ? 1 : 0,
				});
			} catch {
				// a missing file leaves its filters without a replacement
			}
		}
	}));
	return out;
}

async function braveOwn(): Promise<Resource[]> {
	const list = JSON.parse(await fetchText(braveResources)) as Resource[];
	return Array.isArray(list) ? list.filter((r) => r && typeof r.name === 'string' && typeof r.content === 'string' && r.kind && typeof r.kind.mime === 'string') : [];
}

/** All three, the first answer winning for a name; what cannot be had is left out. */
export async function fetchResources(): Promise<Resource[]> {
	const parts = await Promise.allSettled([scriptletResources(), redirectResources(), braveOwn()]);
	const byName = new Map<string, Resource>();
	for (const part of parts) {
		if (part.status !== 'fulfilled') continue;
		for (const resource of part.value) if (!byName.has(resource.name)) byName.set(resource.name, resource);
	}
	if (!byName.size) {
		const reason = parts.find((p): p is PromiseRejectedResult => p.status === 'rejected')?.reason;
		throw reason instanceof Error ? reason : new Error('No resource could be fetched.');
	}
	return [...byName.values()];
}
