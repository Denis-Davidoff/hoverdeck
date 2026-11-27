// Reading an extension's manifest.json the way Chrome does, as far as installing needs: the
// name in the user's language, what it asks to do, and the developer key put back in.
//
// A leaf: no imports, under `npm test`.

/** Chrome reads manifest.json with comments and trailing commas allowed; JSON.parse does not. */
export function parseManifest(text: string): Record<string, unknown> {
	const value: unknown = JSON.parse(stripJsonComments(text.replace(/^﻿/, '')));
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new Error('manifest.json is not an object.');
	}
	return value as Record<string, unknown>;
}

/**
 * Removes `//` and `/* *\/` comments and trailing commas outside strings, keeping every other
 * character, so what is left is JSON.
 */
export function stripJsonComments(text: string): string {
	let out = '';
	let i = 0;
	// A comma not yet written: dropped if the next token closes an object or array.
	let comma = false;
	while (i < text.length) {
		const c = text[i]!;
		if (c === '/' && text[i + 1] === '/') {
			while (i < text.length && text[i] !== '\n') i++;
			continue;
		}
		if (c === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			i = end < 0 ? text.length : end + 2;
			continue;
		}
		if (/\s/.test(c)) {
			out += c;
			i++;
			continue;
		}
		if (comma && c !== '}' && c !== ']') {
			out += ',';
		}
		comma = false;
		if (c === ',') {
			comma = true;
			i++;
		} else if (c === '"') {
			const start = i++;
			while (i < text.length && text[i] !== '"') {
				i += text[i] === '\\' ? 2 : 1;
			}
			out += text.slice(start, ++i);
		} else {
			out += c;
			i++;
		}
	}
	return out;
}

/**
 * The manifest with `key` set to the developer key, so Chromium gives the unpacked extension
 * the id the store gave it (an unpacked extension's id is otherwise a hash of its folder).
 * The store strips `key`; its value is the CRX's public key in base64.
 */
export function manifestWithKey(text: string, publicKeyBase64: string): string {
	const manifest = parseManifest(text);
	manifest.key = publicKeyBase64;
	return `${JSON.stringify(manifest, null, '\t')}\n`;
}

/** `__MSG_name__` resolved from `_locales/<lang>/messages.json`, read through `readMessages`. */
export function localizedName(manifest: Record<string, unknown>, readMessages: (locale: string) => string | undefined, languages: readonly string[]): string {
	const raw = typeof manifest.name === 'string' ? manifest.name : '';
	const short = typeof manifest.short_name === 'string' ? manifest.short_name : '';
	const resolve = (value: string): string => {
		const match = /^__MSG_(\w+)__$/.exec(value);
		if (!match) {
			return value;
		}
		const key = match[1]!.toLowerCase();
		const fallback = typeof manifest.default_locale === 'string' ? manifest.default_locale : 'en';
		const locales = [...languages.flatMap((lang) => [lang.replace('-', '_'), lang.split(/[-_]/)[0]!]), fallback];
		for (const locale of locales) {
			const text = readMessages(locale);
			if (!text) continue;
			try {
				const messages = JSON.parse(stripJsonComments(text.replace(/^﻿/, ''))) as Record<string, { message?: unknown }>;
				for (const [name, entry] of Object.entries(messages)) {
					if (name.toLowerCase() === key && typeof entry?.message === 'string') {
						return entry.message;
					}
				}
			} catch {
				// A broken locale file: try the next one.
			}
		}
		return '';
	};
	return (resolve(raw) || resolve(short) || 'Unnamed extension').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
}

export interface ManifestSummary {
	readonly version: string;
	readonly manifestVersion: number;
	/** The API permissions, as written. */
	readonly permissions: readonly string[];
	/** Hosts it may read and change, from host permissions and content scripts. */
	readonly hosts: readonly string[];
	/** API permissions it may ask for later (`optional_permissions`). */
	readonly optionalPermissions: readonly string[];
	/** Whether it asks for every site. */
	readonly allSites: boolean;
	/** The page its toolbar button opens, relative to the extension's root. */
	readonly popup?: string;
	readonly options?: string;
	readonly description: string;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
const allSitePatterns = new Set(['<all_urls>', '*://*/*', 'http://*/*', 'https://*/*']);

export function summarize(manifest: Record<string, unknown>): ManifestSummary {
	const manifestVersion = manifest.manifest_version === 3 ? 3 : 2;
	const declared = strings(manifest.permissions);
	const hostsFrom = manifestVersion === 3 ? strings(manifest.host_permissions) : declared.filter((p) => p.includes('://') || p === '<all_urls>');
	const scripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts.flatMap((script) => strings((script as { matches?: unknown })?.matches)) : [];
	const hosts = [...new Set([...hostsFrom, ...scripts])];
	const permissions = declared.filter((p) => !p.includes('://') && p !== '<all_urls>');
	const optionalPermissions = strings(manifest.optional_permissions).filter((p) => !p.includes('://') && p !== '<all_urls>' && !permissions.includes(p));
	const action = (manifest.action ?? manifest.browser_action ?? manifest.page_action) as { default_popup?: unknown } | undefined;
	const optionsUi = manifest.options_ui as { page?: unknown } | undefined;
	const page = (value: unknown): string | undefined => (typeof value === 'string' && value && !value.includes('..') && !/^[a-z]+:/i.test(value) ? value.replace(/^\/+/, '') : undefined);
	return {
		version: typeof manifest.version === 'string' ? manifest.version : '',
		manifestVersion,
		permissions,
		hosts,
		optionalPermissions,
		allSites: hosts.some((host) => allSitePatterns.has(host)),
		popup: page(action?.default_popup),
		options: page(optionsUi?.page) ?? page(manifest.options_page),
		description: typeof manifest.description === 'string' && !manifest.description.startsWith('__MSG_') ? manifest.description.slice(0, 300) : '',
	};
}

/**
 * What a new version may do that the installed one could not, or `undefined` when it asks for
 * nothing more. Chrome holds back an update that widens access until the user agrees; so does
 * HoverDeck (`ExtensionStore.update`). A host is new unless the old version had it or every site.
 */
export function accessAdded(before: ManifestSummary, after: ManifestSummary): ManifestSummary | undefined {
	const permissions = after.permissions.filter((p) => !before.permissions.includes(p));
	const allSites = after.allSites && !before.allSites;
	const hosts = before.allSites ? [] : after.hosts.filter((h) => !before.hosts.includes(h));
	if (!permissions.length && !hosts.length && !allSites) {
		return undefined;
	}
	return { ...after, permissions, hosts: allSites ? after.hosts : hosts, optionalPermissions: [], allSites };
}

/** What an install question lists: one line per thing the extension may do. */
export function describeAccess(summary: ManifestSummary): string[] {
	const lines: string[] = [];
	if (summary.allSites) {
		lines.push('Read and change everything on every website you visit');
	} else if (summary.hosts.length) {
		lines.push(`Read and change your data on ${summary.hosts.slice(0, 6).join(', ')}${summary.hosts.length > 6 ? ` and ${summary.hosts.length - 6} more` : ''}`);
	}
	const words: Record<string, string> = {
		cookies: 'Read and change cookies',
		history: 'Read your browsing history',
		tabs: 'See your open tabs and their addresses',
		webRequest: 'Observe your network requests',
		webRequestBlocking: 'Block and change network requests',
		declarativeNetRequest: 'Block content on pages',
		downloads: 'Manage your downloads',
		clipboardRead: 'Read what you copy',
		clipboardWrite: 'Write to the clipboard',
		nativeMessaging: 'Talk to programs on this computer',
		debugger: 'Use the debugger on your pages',
		management: 'Manage your extensions',
		proxy: 'Change proxy settings',
		privacy: 'Change privacy settings',
		identity: 'Know your Google account',
		geolocation: 'Know your location',
		notifications: 'Show notifications',
		contextMenus: 'Add items to the right-click menu',
		menus: 'Add items to the right-click menu',
		activeTab: 'Read the page you are on when you use it',
		webNavigation: 'See the addresses of pages as you open them',
		scripting: 'Run scripts on pages it may access',
	};
	for (const permission of summary.permissions) {
		const text = words[permission];
		if (text && !lines.includes(text)) {
			lines.push(text);
		}
	}
	return lines;
}
