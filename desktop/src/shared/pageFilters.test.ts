import * as assert from 'node:assert';
import { test } from 'node:test';
import { adLabel, adName, filterLine, globMatch, looksHashed, normalizeDraft, normalizeWhere, parseBody, parseFilterText, plainSelector, sameSite, scrollBody, stableName, ublockLine, whereChoices, whereMatches } from './pageFilters.ts';

test('a place is read from an address or a pattern, in one spelling', () => {
	assert.equal(normalizeWhere('https://www.Example.com/'), 'example.com/');
	assert.equal(normalizeWhere('example.com'), 'example.com');
	assert.equal(normalizeWhere('*.example.com/*'), 'example.com');
	assert.equal(normalizeWhere('example.com:8080/a?b=1#c'), 'example.com/a?b=1');
	assert.equal(normalizeWhere('*'), '*');
	assert.equal(normalizeWhere('*/promo/*'), '*/promo/*');
	assert.equal(normalizeWhere('google.*'), 'google.*');
	assert.equal(normalizeWhere('пример.рф'), 'xn--e1afmkfd.xn--p1ai');
	assert.equal(normalizeWhere('[::1]:3000'), '[::1]');
	for (const bad of ['', 'a b', 'user@host', '**', 'exa,mple.com', '/news']) assert.equal(normalizeWhere(bad), undefined, bad);
});

test('a host pattern is read where the URL parser escapes it, as Chromium does and Node does not', () => {
	const Native = globalThis.URL;
	globalThis.URL = function (input: string) {
		const url = new Native(input);
		return { hostname: url.hostname.replaceAll('*', '%2A'), pathname: url.pathname, search: url.search };
	} as unknown as typeof URL;
	try {
		assert.equal(normalizeWhere('google.*'), 'google.*');
		assert.equal(normalizeWhere('*.example.com'), 'example.com');
		assert.equal(normalizeWhere('exa%2Ample.com'), undefined);
	} finally {
		globalThis.URL = Native;
	}
});

test('a path is kept as addresses spell it', () => {
	const where = normalizeWhere('пример.рф/новости/*')!;
	assert.equal(where, 'xn--e1afmkfd.xn--p1ai/%D0%BD%D0%BE%D0%B2%D0%BE%D1%81%D1%82%D0%B8/*');
	assert.equal(normalizeWhere(where), where);
	assert.ok(whereMatches(where, 'https://пример.рф/новости/1'));
	assert.ok(whereMatches(normalizeWhere('https://ru.wikipedia.org/wiki/Реклама')!, 'https://ru.wikipedia.org/wiki/Реклама'));
	assert.equal(normalizeWhere('example.com/a?q=*'), 'example.com/a?q=*');
});

test('a place matches its pages and no other', () => {
	assert.ok(whereMatches('example.com', 'https://news.example.com/x?y'));
	assert.ok(!whereMatches('example.com', 'https://notexample.com/'));
	assert.ok(whereMatches('google.*', 'https://www.google.co.uk/search'));
	assert.ok(!whereMatches('google.*', 'https://notgoogle.com/'));
	assert.ok(whereMatches('example.com/news/*', 'https://example.com/news/2026/a'));
	assert.ok(!whereMatches('example.com/news/*', 'https://example.com/sport/a'));
	assert.ok(whereMatches('example.com/a', 'https://example.com/a?utm=1#x'));
	assert.ok(!whereMatches('example.com/a', 'https://example.com/a/b'));
	assert.ok(whereMatches('example.com/a?id=*', 'https://example.com/a?id=7'));
	assert.ok(whereMatches('*', 'https://anything.example/'));
	assert.ok(!whereMatches('*', 'file:///etc/hosts'));
});

test('a glob stays linear', () => {
	const started = Date.now();
	assert.ok(!globMatch(`${'*a'.repeat(200)}*b`, 'a'.repeat(20_000)));
	assert.ok(Date.now() - started < 2000);
});

test('the places offered for a page', () => {
	assert.deepEqual(whereChoices('https://www.example.com/news/2026/a?x=1').map((c) => [c.id, c.where]), [
		['page', 'example.com/news/2026/a'], ['section', 'example.com/news/2026/*'], ['site', 'example.com'], ['all', '*'],
	]);
	assert.deepEqual(whereChoices('https://example.com/').map((c) => c.id), ['page', 'site', 'all']);
	for (const url of ['https://example.com/', 'https://a.b.example.com/x/y/?q=1', 'http://127.0.0.1:8080/page.html']) {
		for (const choice of whereChoices(url)) assert.ok(whereMatches(normalizeWhere(choice.where)!, url), `${choice.where} ${url}`);
	}
});

test('bodies: selectors, operators, hosts, and what is refused', () => {
	assert.equal(plainSelector(parseBody('div.ad > a[href*="erid="]')!), 'div.ad > a[href*="erid="]');
	assert.deepEqual(parseBody('.card:has-text(it\'s (an) ad):upward(2)'), { kind: 'hide', ops: [{ type: 'css-selector', arg: '.card' }, { type: 'has-text', arg: 'it\'s (an) ad' }, { type: 'upward', arg: '2' }] });
	assert.deepEqual(parseBody(':xpath(//*[normalize-space(text())="Реклама (16+"]/ancestor::*[2])'), { kind: 'hide', ops: [{ type: 'xpath', arg: '//*[normalize-space(text())="Реклама (16+"]/ancestor::*[2]' }] });
	assert.deepEqual(parseBody('.a:has-text(x) > .b'), { kind: 'hide', ops: [{ type: 'css-selector', arg: '.a' }, { type: 'has-text', arg: 'x' }, { type: 'css-selector', arg: ' > .b' }] });
	assert.deepEqual(parseBody('||Ads.Example.com^'), { kind: 'block', host: 'ads.example.com' });
	assert.equal(plainSelector(parseBody('[title=":has-text(x)"]')!), '[title=":has-text(x)"]');
	for (const bad of ['', '.a{color:red}', '.a} body{display:none', '.a/*', '.a:has-text(', '.a:style(color:red)', '.a:remove()', ':has-text(x)', '.a:has(.b:has-text(x))', '.a[', '||nohost', 'a\nb']) assert.equal(parseBody(bad), undefined, bad);
});

test('a filter that would empty the page is refused, and one for requests keeps to the site', () => {
	assert.equal(normalizeDraft({ where: '*', body: 'body' }), undefined);
	assert.deepEqual(normalizeDraft({ where: 'example.com/news/*', body: '||ads.example.net^' }), { where: 'example.com', body: '||ads.example.net^', enabled: true });
});

test('the list as text comes back as it was', () => {
	const text = ['example.com##.ad', '##.everywhere', 'example.com/a,b/*##.x:has-text(y)', '!off example.com##.off', '||ads.example.net^$domain=example.com', '||ads.example.org^', '[::1]/##[data-ad]', '!off [::1]/a/*##.x[data-ad]'].join('\n');
	const { filters, refused } = parseFilterText(text);
	assert.deepEqual(refused, []);
	assert.equal(filters.map(filterLine).join('\n'), text);
});

test('a uBlock Origin list is read, and the lines it cannot apply are named', () => {
	const { filters, refused } = parseFilterText('! comment\n[Adblock Plus 2.0]\na.com,b.com##.ad\na.com##.ad\na.com##+js(x)\n~a.com##.y\na.com#@#.z\n||x.com/path\n||y.com^$script\na.com#?#.q:has-text(w)');
	assert.deepEqual(filters.map(filterLine), ['a.com##.ad', 'b.com##.ad', 'a.com##.q:has-text(w)']);
	assert.deepEqual(refused.map((r) => r.line), [5, 6, 7, 8, 9]);
});

test('a path goes into the body for uBlock Origin', () => {
	assert.equal(ublockLine({ where: 'example.com/news/*', body: '.ad' }), 'example.com##.ad:matches-path(/^\\/news\\/.*/)');
	assert.equal(ublockLine({ where: 'example.com/a.html', body: '.ad' }), 'example.com##.ad:matches-path(/^\\/a\\.html(\\?|$)/)');
	assert.deepEqual(parseFilterText(ublockLine({ where: 'example.com/a.html', body: '.ad' })).refused, []);
});

test('made-up names are told from written ones', () => {
	for (const name of ['x1Y2z', 'bdVaJa', '482913', '3xYz9', 'a8f3e2', 'kjhgf']) assert.ok(looksHashed(name), name);
	for (const name of ['banner', 'adBlockTop', 'top1', '300x250', 'ad300x250', 'sidebar', 'NewsCard']) assert.ok(!looksHashed(name), name);
	assert.deepEqual(stableName('styles_adBlock__x1Y2z'), { text: 'styles_adBlock__', whole: false });
	assert.deepEqual(stableName('banner-482913'), { text: 'banner-', whole: false });
	assert.deepEqual(stableName('top-banner'), { text: 'top-banner', whole: true });
	for (const name of ['css-1q2w3e', 'sc-bdVaJa', 'is-active', 'active', 'a', 'x1Y2z', 'md:flex']) assert.equal(stableName(name), undefined, name);
});

test('names and labels that say advertising', () => {
	for (const name of ['top-ad', 'AdSlot', 'yandex_rtb_R-A-1', 'adfox_123', 'b-banner', 'sponsoredPost', 'div-gpt-ad-1', 'topAd', 'myAd', 'ads2024', 'ad300x250', 'ad_branding_main']) assert.ok(adName(name), name);
	for (const name of ['header', 'shadow', 'upload', 'add-to-cart', 'loading', 'adapter', 'badge', 'heading', 'mwAdA', 'mwAdQ', 'mwAd4', 'ikg2IXiCD14iVX7AdZo1', 'record::c2e98d8b-a5d8-43ad-841b-35dbea440ad1']) assert.ok(!adName(name), name);
	assert.deepEqual(adLabel(' Реклама '), { head: 'Реклама', exact: true });
	assert.deepEqual(adLabel('Реклама. ООО «Ромашка», erid: 2Vfn'), { head: 'Реклама.', exact: false });
	assert.deepEqual(adLabel('Реклама · 18+'), { head: 'Реклама ·', exact: false });
	for (const text of ['Реклама на сайте', 'Advertising with us', 'Ad: hoc', 'Adventure', '']) assert.equal(adLabel(text), undefined, text);
});

test('the scroll lock has one spelling, and hosts are told apart by site', () => {
	assert.equal(normalizeDraft({ where: 'a.com', body: 'body:style( overflow: auto !important )' })?.body, scrollBody);
	assert.ok(sameSite('cdn.example.com', 'www.example.com'));
	assert.ok(!sameSite('ads.example.co.uk', 'news.other.co.uk'));
	assert.ok(!sameSite('127.0.0.1', '10.0.0.1'));
});
