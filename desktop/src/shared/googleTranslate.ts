// What is sent to Google Translate and what comes back, without the sending: a leaf under test.
//
// The address is the one Chrome's own translator and many extensions have used for years: no
// key and no account, but no promise from Google either. It is not the Cloud Translation API.
// (`translate-pa.googleapis.com/v1/translateHtml`, which Google's page element calls now, needs
// the key built into that element: not ours to use.)

export const translateAddress = 'https://translate.googleapis.com/translate_a/t';

/** Google's own names for a few languages. */
const googleCodes: Readonly<Record<string, string>> = { he: 'iw', 'pt-BR': 'pt', pt: 'pt-PT' };

export function translateRequest(texts: readonly string[], from: string, to: string, format: 'html' | 'text'): { readonly query: string; readonly body: string } {
	const query = new URLSearchParams({ client: 'gtx', sl: from, tl: googleCodes[to] ?? to, format }).toString();
	const body = new URLSearchParams(texts.map((text): [string, string] => ['q', text])).toString();
	return { query, body };
}

export interface Translated {
	readonly text: string;
	/** The language it was found to be in, when it was asked to find out. */
	readonly from?: string;
}

/** `["text", …]`, or `[["text", "en"], …]` when the language was to be found; anything else is no answer. */
export function readTranslations(json: unknown, count: number): Translated[] | undefined {
	if (!Array.isArray(json) || json.length !== count) {
		return undefined;
	}
	const list: Translated[] = [];
	for (const entry of json as unknown[]) {
		if (typeof entry === 'string') {
			list.push({ text: entry });
		} else if (Array.isArray(entry) && typeof entry[0] === 'string') {
			list.push({ text: entry[0], ...(typeof entry[1] === 'string' && /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(entry[1]) ? { from: entry[1] } : {}) });
		} else {
			return undefined;
		}
	}
	return list;
}

/** Strings cut into requests: few enough and short enough for each. */
export function batches(texts: readonly string[], maxChars = 6000, maxTexts = 100): string[][] {
	const list: string[][] = [];
	let chars = 0;
	for (const text of texts) {
		const last = list.at(-1);
		if (last && last.length < maxTexts && chars + text.length <= maxChars) {
			last.push(text);
			chars += text.length;
		} else {
			list.push([text]);
			chars = text.length;
		}
	}
	return list;
}

/** The same language for a reader: `en` and `en-GB`, `iw` and `he`; the two Chinese scripts are two. */
export function sameLanguage(a: string, b: string): boolean {
	const norm = (code: string): string => {
		const lower = code.toLowerCase().replace(/^iw\b/, 'he');
		if (/^zh\b/.test(lower)) {
			return /tw|hk|mo|hant/.test(lower) ? 'zh-hant' : 'zh-hans';
		}
		return lower.split('-')[0];
	};
	return norm(a) === norm(b);
}

/** The language most of the text is in, if one is most of it. */
export function mainLanguage(found: readonly { readonly from?: string; readonly length: number }[]): string | undefined {
	const sums = new Map<string, number>();
	let total = 0;
	for (const { from, length } of found) {
		if (from) {
			sums.set(from, (sums.get(from) ?? 0) + length);
			total += length;
		}
	}
	const [best] = [...sums].sort((a, b) => b[1] - a[1]);
	return best && best[1] > total * 0.6 ? best[0] : undefined;
}
