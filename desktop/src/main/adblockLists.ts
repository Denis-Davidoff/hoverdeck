// Which filter lists the built-in ad blocker uses: Brave's catalogue
// (`brave/adblock-resources`, `filter_lists/list_catalog.json`), the lists it enables by default
// (uBlock Origin's, EasyList, EasyPrivacy, Brave's own, cookie notices, app promos) and the
// regional ones for the system's languages (RU AdList for Russian). The lists are fetched at run
// time and kept up to date, never shipped with the application: most are GPL or CC BY-SA data.
//
// Leaf module: no `electron`, under test.

export const catalogUrl = 'https://raw.githubusercontent.com/brave/adblock-resources/master/filter_lists/list_catalog.json';

export interface ListSource {
	url: string;
	/** Brave's permission mask for the list (which scriptlets its filters may inject). */
	permissions: number;
}

interface CatalogEntry {
	default_enabled?: boolean;
	langs?: string[];
	platforms?: string[];
	permission_mask?: number;
	sources?: { url?: string; format?: string }[];
}

/** Used when the catalogue cannot be fetched and none was kept: the core of the defaults. */
const fallback: string[] = [
	'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/filters.txt',
	'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/badware.txt',
	'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/privacy.txt',
	'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/unbreak.txt',
	'https://raw.githubusercontent.com/uBlockOrigin/uAssets/master/filters/quick-fixes.txt',
	'https://easylist.to/easylist/easylist.txt',
	'https://easylist.to/easylist/easyprivacy.txt',
];
const fallbackRegional: Record<string, string> = {
	ru: 'https://easylist-downloads.adblockplus.org/advblock.txt',
	uk: 'https://easylist-downloads.adblockplus.org/advblock.txt',
	be: 'https://easylist-downloads.adblockplus.org/advblock.txt',
	de: 'https://easylist.to/easylistgermany/easylistgermany.txt',
	fr: 'https://easylist-downloads.adblockplus.org/liste_fr.txt',
};

function safeUrl(url: unknown): url is string {
	if (typeof url !== 'string' || url.length > 500) return false;
	try {
		return new URL(url).protocol === 'https:';
	} catch {
		return false;
	}
}

/** The two-letter codes of the system's languages (`['ru-RU', 'en-US']` → `['ru', 'en']`). */
export function languageCodes(locales: readonly string[]): string[] {
	return [...new Set(locales.map((l) => l.toLowerCase().split(/[-_]/)[0]!).filter((l) => /^[a-z]{2,3}$/.test(l)))];
}

/** The lists to use, from the catalogue (or the fallback when it is missing or unreadable). */
export function chooseLists(catalog: unknown, languages: readonly string[]): ListSource[] {
	const out = new Map<string, ListSource>();
	const add = (url: unknown, permissions: number) => {
		if (safeUrl(url) && !out.has(url)) out.set(url, { url, permissions });
	};
	if (Array.isArray(catalog) && catalog.length) {
		for (const entry of catalog as CatalogEntry[]) {
			if (!entry || !Array.isArray(entry.sources)) continue;
			const platforms = Array.isArray(entry.platforms) ? entry.platforms : [];
			// Lists for Brave's own mobile builds only.
			if (platforms.length && !platforms.some((p) => /^(MAC|WINDOWS|LINUX|DESKTOP)$/i.test(String(p)))) continue;
			const regional = Array.isArray(entry.langs) && entry.langs.some((lang) => languages.includes(String(lang).toLowerCase()));
			if (!entry.default_enabled && !regional) continue;
			const permissions = Number.isInteger(entry.permission_mask) ? entry.permission_mask! : 0;
			for (const source of entry.sources) {
				if (!source || (source.format && source.format !== 'Standard')) continue;
				if (typeof source.url === 'string' && /-(ios|android)-specific\.txt$/.test(source.url)) continue;
				add(source.url, permissions);
			}
		}
	}
	if (!out.size) {
		for (const url of fallback) add(url, 0);
		for (const lang of languages) add(fallbackRegional[lang], 0);
	}
	return [...out.values()];
}
