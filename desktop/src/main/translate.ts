// Translate Page and Translate Selection, from the page's context menu, through Google Translate
// without a key (shared/googleTranslate.ts). This half keeps the language, asks Google and says
// how it went; the half in the page finds the sentences and writes them
// (preload/page/translator.ts), put into the page's isolated world only when it is asked for.
//
// Nothing is sent until the user presses the item: then the page's words (those not on screen and
// those it has hidden, a closed menu's, last), or the selection, go to Google — not the address, no cookies, no account. The request is main's own
// (`net.fetch` on the default session), so the page's content policy and the ad blocker have no
// say in it and the tabs' cookies are not on it.
import { readFileSync } from 'node:fs';
import { rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, clipboard, net, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { commonLanguages, languageForLocale, type Language } from '../../../src/translate/translateText';
import { batches, mainLanguage, readTranslations, sameLanguage, translateAddress, translateRequest, type Translated } from '../shared/googleTranslate';
import type { PageTranslator } from '../shared/translateMarkup';
import { clip } from './prompts';

/** The translator's own isolated world (the ad blocker's preload and fullScreen.ts have others). */
const world = 1998;
/** The first round is what is on screen; later ones are larger. */
const firstRound = 3000;
const laterRound = 24_000;
/** What one press may send: a page that grows for ever stops here. */
const maxPageChars = 600_000;
const maxSelection = 10_000;
/** A text shorter than this is too short to tell its language from: the page's is given. */
const shortText = 40;

class TranslateError extends Error {}

async function ask(texts: readonly string[], from: string, to: string, format: 'html' | 'text', signal: AbortSignal): Promise<Translated[]> {
	const { query, body } = translateRequest(texts, from, to, format);
	const given = process.env['HOVERDECK_CHECK'] === '1' ? process.env['HOVERDECK_TRANSLATE_URL'] : undefined;
	let response: Response;
	try {
		response = await net.fetch(`${given || translateAddress}?${query}`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded;charset=utf-8' },
			body,
			credentials: 'omit',
			signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
		});
	} catch (error) {
		if (signal.aborted) {
			throw error;
		}
		throw new TranslateError('Google Translate could not be reached.');
	}
	if (response.status === 429) {
		throw new TranslateError('Google Translate has had too many requests from this address. Try again later.');
	}
	const list = response.ok ? readTranslations(await response.json().catch(() => undefined), texts.length) : undefined;
	if (!list) {
		throw new TranslateError(`Google Translate gave no usable answer (${response.status}).`);
	}
	return list;
}

let pageCode: string | undefined;
/** The page's half, as built: wrapped, since its own names would clash when it is put in twice. */
function translatorCode(): string {
	return pageCode ??= `(() => {${readFileSync(join(__dirname, '../preload/translator.cjs'), 'utf8')}\n})();`;
}

/** Calls the page's half. Its answers are checked by the caller: the renderer is the page's too. */
function inPage<K extends keyof PageTranslator>(contents: WebContents, name: K, ...args: Parameters<PageTranslator[K]>): Promise<unknown> {
	return contents.executeJavaScriptInIsolatedWorld(world, [{ code: `globalThis.__hoverdeckTranslator?.${name}(...${JSON.stringify(args)})` }]);
}

function languageName(code: string): string {
	const listed = commonLanguages.find((language) => language.code?.toLowerCase() === code.toLowerCase());
	if (listed) {
		return listed.name;
	}
	try {
		return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) ?? code;
	} catch {
		return code;
	}
}

const file = (): string => join(app.getPath('userData'), 'translate.json');
let target: string | undefined;

/** The languages the system says the user reads, the ones the menu knows, in order. */
function systemLanguages(): string[] {
	return app.getPreferredSystemLanguages().map((locale) => languageForLocale(locale)?.code).filter((code): code is string => !!code);
}
/** Into which language: the last one chosen, else the system's first. */
function targetLanguage(): string {
	if (!target) {
		try {
			const kept = (JSON.parse(readFileSync(file(), 'utf8')) as { target?: unknown }).target;
			target = commonLanguages.find((language) => language.code === kept)?.code;
		} catch {
			// never chosen
		}
		target ??= systemLanguages()[0] ?? 'en';
	}
	return target;
}
function chooseLanguage(code: string): void {
	target = code;
	const path = file();
	void writeFile(`${path}.tmp`, JSON.stringify({ target: code })).then(() => rename(`${path}.tmp`, path)).catch((error) => console.error('[hoverdeck] the translation language could not be kept', error));
}

/** The pages being translated or shown translated, and what ends each. */
const running = new WeakMap<WebContents, AbortController>();

export function canTranslate(contents: WebContents): boolean {
	return !contents.isDestroyed() && /^https?:/.test(contents.getURL());
}

async function translatePage(contents: WebContents, to: string): Promise<void> {
	running.get(contents)?.abort();
	const run = new AbortController();
	const { signal } = run;
	running.set(contents, run);
	// Another document has none of it; one within the page (`did-navigate-in-page`) goes on.
	const end = (): void => run.abort();
	contents.once('did-navigate', end);
	contents.once('render-process-gone', end);
	contents.once('destroyed', end);
	const over = new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('over')), { once: true }));
	over.catch(() => {});
	const page = <K extends keyof PageTranslator>(name: K, ...args: Parameters<PageTranslator[K]>): Promise<unknown> => Promise.race([over, inPage(contents, name, ...args)]);
	const name = languageName(to);
	try {
		await Promise.race([over, contents.executeJavaScriptInIsolatedWorld(world, [{ code: translatorCode() }])]);
		await page('begin', to, name);
		let from: string | undefined;
		let sent = 0;
		let told = false;
		for (;;) {
			const taken = await page('take', sent ? laterRound : firstRound) as { active?: unknown; items?: unknown } | undefined;
			if (taken?.active !== true || !Array.isArray(taken.items)) {
				return;
			}
			const items = taken.items.filter((item): item is string => typeof item === 'string');
			if (!items.length) {
				if (!told) {
					told = true;
					await page('done', from ? languageName(from) : '', name);
				}
				if (await page('wait') !== 'work') {
					return;
				}
				continue;
			}
			sent += items.reduce((sum, item) => sum + item.length, 0);
			if (sent > maxPageChars) {
				await page('say', 'This page is very long: the rest of it is left as it is.', false);
				return;
			}
			// A short text says little about its language ("Chat" is a cat in French): with the
			// page's language known it is given that one; a longer one is looked at by itself, so
			// a quotation in a third language is translated as well.
			const short = from ? items.filter((item) => item.length < shortText) : [];
			const long = from ? items.filter((item) => item.length >= shortText) : items;
			const found: { from?: string; length: number }[] = [];
			const work = [...batches(short).map((texts) => ({ texts, sl: from! })), ...batches(long).map((texts) => ({ texts, sl: 'auto' }))].map(async ({ texts, sl }) => {
				const answers = await ask(texts, sl, to, 'html', signal);
				answers.forEach((answer, i) => found.push({ from: answer.from, length: texts[i].length }));
				return texts.map((text, i) => [text, answers[i].text] as const);
			});
			if (from) {
				// Each request shows as it comes.
				await Promise.all(work.map(async (batch) => page('put', await batch)));
			} else {
				const pairs = (await Promise.all(work)).flat();
				from = mainLanguage(found);
				if (from && sameLanguage(from, to)) {
					await page('say', `This page is already in ${name}.`, true);
					return;
				}
				await page('put', pairs);
			}
		}
	} catch (error) {
		if (!(error instanceof TranslateError)) {
			// A script ended by the page going on to another says so before `did-navigate` does.
			await new Promise((resolve) => setTimeout(resolve, 300));
		}
		if (!signal.aborted) {
			console.error('[hoverdeck] translating a page failed', error);
			await inPage(contents, 'say', error instanceof TranslateError ? error.message : 'The page could not be translated.', false).catch(() => {});
			// What is translated stays so, and Show Original still puts it back.
			return;
		}
	} finally {
		contents.off('did-navigate', end);
		contents.off('render-process-gone', end);
		contents.off('destroyed', end);
	}
}

/** Whether the page shows a translation now: asked before its menu is built. */
async function isTranslated(contents: WebContents): Promise<boolean> {
	if (!running.has(contents)) {
		return false;
	}
	const asked = inPage(contents, 'state').catch(() => false);
	return await Promise.race([asked, new Promise((resolve) => setTimeout(() => resolve(false), 150))]) === true;
}

async function translateSelection(contents: WebContents, selected: string, x: number, y: number): Promise<void> {
	const text = selected.slice(0, maxSelection);
	const zoom = contents.getZoomFactor() || 1;
	const gone = new AbortController();
	const end = (): void => gone.abort();
	contents.once('did-navigate', end);
	contents.once('destroyed', end);
	try {
		await contents.executeJavaScriptInIsolatedWorld(world, [{ code: translatorCode() }]);
		await inPage(contents, 'bubble', { x: x / zoom, y: y / zoom });
		let to = targetLanguage();
		let shown: Translated;
		try {
			[shown] = await ask([text], 'auto', to, 'text', gone.signal);
			if (shown.from && sameLanguage(shown.from, to)) {
				// Already in the user's language: into the next one they read, or English.
				const other = [...systemLanguages(), 'en'].find((code) => !sameLanguage(code, to));
				if (other) {
					to = other;
					[shown] = await ask([text], shown.from, to, 'text', gone.signal).then(([next]) => [{ from: shown.from, text: next.text }]);
				}
			}
		} catch (error) {
			if (!gone.signal.aborted) {
				await inPage(contents, 'answer', error instanceof TranslateError ? error.message : 'The text could not be translated.', 'Google Translate', false);
			}
			return;
		}
		const note = `${shown.from ? `${languageName(shown.from)} → ` : ''}${languageName(to)} · Google Translate${selected.length > maxSelection ? ` · first ${maxSelection} characters` : ''}`;
		if (await inPage(contents, 'answer', shown.text, note, true) === 'copy') {
			clipboard.writeText(shown.text);
		}
	} catch (error) {
		if (!gone.signal.aborted && !contents.isDestroyed()) {
			console.error('[hoverdeck] translating a selection failed', error);
		}
	} finally {
		contents.off('did-navigate', end);
		contents.off('destroyed', end);
	}
}

/** The page's items for its context menu. */
export async function pageTranslateItems(contents: WebContents): Promise<MenuItemConstructorOptions[]> {
	if (!canTranslate(contents)) {
		return [];
	}
	const to = targetLanguage();
	const translated = await isTranslated(contents);
	const others = [...commonLanguages].filter((language): language is Language & { code: string } => !!language.code);
	return [
		translated
			? { label: 'Show Original', click: () => void inPage(contents, 'restore').catch(() => {}) }
			: { label: `Translate Page into ${languageName(to)}`, click: () => void translatePage(contents, to) },
		{
			label: 'Translate Page into',
			submenu: others.map((language) => ({
				label: language.native && language.native !== language.name ? `${language.name} — ${language.native}` : language.name,
				type: 'checkbox' as const,
				checked: language.code === to,
				click: () => {
					chooseLanguage(language.code);
					void translatePage(contents, language.code);
				},
			})),
		},
	];
}

/** The item for selected text. */
export function selectionTranslateItem(contents: WebContents, text: string, x: number, y: number): MenuItemConstructorOptions[] {
	return canTranslate(contents) && /\p{L}/u.test(text)
		? [{ label: `Translate “${clip(text.replace(/\s+/g, ' '), 30)}” into ${languageName(targetLanguage())}`, click: () => void translateSelection(contents, text, x, y) }]
		: [];
}

if (process.env['HOVERDECK_CHECK'] === '1') {
	(globalThis as { __hoverdeckTranslate?: unknown }).__hoverdeckTranslate = { pageTranslateItems, selectionTranslateItem };
}
