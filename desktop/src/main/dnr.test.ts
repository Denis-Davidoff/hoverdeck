import * as assert from 'node:assert';
import { test } from 'node:test';
import { applyRequestHeaders, applyResponseHeaders, compile, decide, filterTokens, Prepared, redirectTarget, type Request, type Rule, RuleIndex, siteOf, urlFilterRegExp, validateRule } from './dnr.ts';

const req = (url: string, extra: Partial<Request> = {}): Request => ({ url, method: 'get', type: 'script', tabId: 1, initiator: 'https://page.test', ...extra });
const index = (rules: Rule[]) => new RuleIndex(rules.map((r) => compile(r, '_dynamic')));
const verdict = (rules: Rule[], request: Request, frameAllow = -1) => decide(index(rules), new Prepared(request), frameAllow);
const winnerOf = (rules: Rule[], request: Request, frameAllow = -1) => verdict(rules, request, frameAllow).winner?.rule.id;

test('urlFilter follows Chrome\'s syntax', () => {
	const m = (filter: string, url: string) => urlFilterRegExp(filter, false).test(url);
	assert.ok(m('||ads.example.com^', 'https://ads.example.com/x.js'));
	assert.ok(m('||example.com^', 'https://sub.example.com/'));
	assert.ok(!m('||example.com^', 'https://notexample.com/'));
	assert.ok(!m('||example.com^', 'https://example.community/'));
	assert.ok(m('||example.com^', 'https://example.com'));
	assert.ok(m('|https://a.test/', 'https://a.test/x'));
	assert.ok(!m('|https://a.test/', 'http://x.test/?u=https://a.test/'));
	assert.ok(m('/banner/*/img^', 'https://x.test/banner/a/b/img?x'));
	assert.ok(m('.gif|', 'https://x.test/a.gif'));
	assert.ok(!m('.gif|', 'https://x.test/a.gif?x'));
	assert.ok(m('AD', 'https://x.test/ad.js'));
	assert.ok(!urlFilterRegExp('AD', true).test('https://x.test/ad.js'));
	assert.ok(m('a.b', 'https://x.test/a.b'));
	assert.ok(!m('a.b', 'https://x.test/axb'));
});

test('tokens are only those a match must contain whole', () => {
	assert.deepEqual(filterTokens('||ads.example.com^'), ['ads', 'example', 'com']);
	assert.deepEqual(filterTokens('ads.example'), []);
	assert.deepEqual(filterTokens('/ads/'), ['ads']);
	assert.deepEqual(filterTokens('*ads*'), []);
	assert.deepEqual(filterTokens('|https://a.test/x'), ['https', 'a', 'test']);
});

test('the index finds a rule by its token, and rules with none', () => {
	const rules: Rule[] = [
		{ id: 1, condition: { urlFilter: '||ads.example.com^' }, action: { type: 'block' } },
		{ id: 2, condition: { urlFilter: '*' }, action: { type: 'block' }, priority: 1 },
		{ id: 3, condition: { requestDomains: ['tracker.test'] }, action: { type: 'block' } },
		{ id: 4, condition: { regexFilter: '^https://re\\.test/[0-9]+$' }, action: { type: 'block' } },
	];
	const i = index(rules);
	const ids = (url: string) => i.matches(new Prepared(req(url))).map((c) => c.rule.id).sort();
	assert.deepEqual(ids('https://ads.example.com/x.js'), [1, 2]);
	assert.deepEqual(ids('https://cdn.tracker.test/t.js'), [2, 3]);
	assert.deepEqual(ids('https://re.test/123'), [2, 4]);
	assert.deepEqual(ids('https://re.test/12a'), [2]);
});

test('resource types: unspecified means every type but main_frame', () => {
	const rules: Rule[] = [{ id: 1, condition: { urlFilter: '||a.test^' }, action: { type: 'block' } }];
	assert.equal(winnerOf(rules, req('https://a.test/', { type: 'main_frame' })), undefined);
	assert.equal(winnerOf(rules, req('https://a.test/', { type: 'sub_frame' })), 1);
	const only = [{ id: 2, condition: { urlFilter: '||a.test^', resourceTypes: ['image'] }, action: { type: 'block' as const } }];
	assert.equal(winnerOf(only, req('https://a.test/x', { type: 'image' })), 2);
	assert.equal(winnerOf(only, req('https://a.test/x', { type: 'script' })), undefined);
});

test('domains, party and methods', () => {
	const r = (condition: Rule['condition']): Rule[] => [{ id: 1, condition: { urlFilter: '||a.test^', ...condition }, action: { type: 'block' } }];
	assert.equal(winnerOf(r({ initiatorDomains: ['page.test'] }), req('https://a.test/', { initiator: 'https://www.page.test' })), 1);
	assert.equal(winnerOf(r({ initiatorDomains: ['page.test'] }), req('https://a.test/', { initiator: undefined })), undefined);
	assert.equal(winnerOf(r({ excludedInitiatorDomains: ['page.test'] }), req('https://a.test/')), undefined);
	assert.equal(winnerOf(r({ domainType: 'thirdParty' }), req('https://a.test/')), 1);
	assert.equal(winnerOf(r({ domainType: 'thirdParty' }), req('https://a.test/', { initiator: 'https://x.a.test' })), undefined);
	assert.equal(winnerOf(r({ domainType: 'firstParty' }), req('https://a.test/', { initiator: 'https://x.a.test' })), 1);
	assert.equal(winnerOf(r({ requestMethods: ['post'] }), req('https://a.test/')), undefined);
	assert.equal(winnerOf(r({ excludedRequestMethods: ['get'] }), req('https://a.test/')), undefined);
	assert.equal(winnerOf(r({ excludedRequestDomains: ['a.test'] }), req('https://a.test/')), undefined);
	assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk');
	assert.equal(siteOf('a.b.example.com'), 'example.com');
});

test('priority, then allow over block over redirect', () => {
	const rules: Rule[] = [
		{ id: 1, priority: 1, condition: { urlFilter: '||a.test^' }, action: { type: 'block' } },
		{ id: 2, priority: 1, condition: { urlFilter: '||a.test^' }, action: { type: 'allow' } },
		{ id: 3, priority: 2, condition: { urlFilter: '||a.test^' }, action: { type: 'redirect', redirect: { url: 'https://b.test/' } } },
	];
	assert.equal(winnerOf(rules.slice(0, 2), req('https://a.test/')), 2);
	assert.equal(winnerOf(rules, req('https://a.test/')), 3);
	assert.equal(winnerOf([rules[0]!, { ...rules[2]!, priority: 1 }], req('https://a.test/')), 1);
});

test('a frame\'s allowAllRequests allows what it outranks', () => {
	const block: Rule = { id: 1, priority: 5, condition: { urlFilter: '||ads.test^' }, action: { type: 'block' } };
	assert.equal(winnerOf([block], req('https://ads.test/')), 1);
	assert.equal(winnerOf([block], req('https://ads.test/'), 5), undefined);
	assert.equal(winnerOf([block], req('https://ads.test/'), 4), 1);
});

test('modifyHeaders: above every allow, highest first, set locks', () => {
	const rules: Rule[] = [
		{ id: 1, priority: 3, condition: { urlFilter: '||a.test^' }, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'X-A', operation: 'set', value: 'one' }] } },
		{ id: 2, priority: 2, condition: { urlFilter: '||a.test^' }, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'x-a', operation: 'set', value: 'two' }, { header: 'Cookie', operation: 'remove' }] } },
		{ id: 3, priority: 2, condition: { urlFilter: '||a.test^' }, action: { type: 'allow' } },
	];
	const all = verdict(rules.slice(0, 2), req('https://a.test/'));
	assert.deepEqual(applyRequestHeaders({ Cookie: 'c=1', Accept: '*/*' }, all.headers), { Accept: '*/*', 'X-A': 'one' });
	const allowed = verdict(rules, req('https://a.test/'));
	assert.deepEqual(allowed.headers.map((r) => r.rule.id), [1]);
	const csp: Rule = { id: 4, condition: { urlFilter: '||a.test^', resourceTypes: ['main_frame'] }, action: { type: 'modifyHeaders', responseHeaders: [{ header: 'Content-Security-Policy', operation: 'append', value: "script-src 'self'" }] } };
	const v = verdict([csp], req('https://a.test/', { type: 'main_frame' }));
	assert.deepEqual(applyResponseHeaders({ 'content-security-policy': ['default-src *'] }, v.headers), { 'content-security-policy': ['default-src *', "script-src 'self'"] });
});

test('redirects and upgrades', () => {
	const at = (action: Rule['action'], url: string, condition: Rule['condition'] = { urlFilter: '*' }) => redirectTarget(compile({ id: 1, condition, action }, '_dynamic'), req(url), 'abcdefghijklmnopabcdefghijklmnop');
	assert.equal(at({ type: 'upgradeScheme' }, 'http://a.test/x'), 'https://a.test/x');
	assert.equal(at({ type: 'upgradeScheme' }, 'https://a.test/x'), undefined);
	assert.equal(at({ type: 'redirect', redirect: { extensionPath: '/noop.js' } }, 'https://a.test/x'), 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/noop.js');
	assert.equal(at({ type: 'redirect', redirect: { transform: { queryTransform: { removeParams: ['utm_source'] } } } }, 'https://a.test/?utm_source=x&id=2'), 'https://a.test/?id=2');
	assert.equal(at({ type: 'redirect', redirect: { regexSubstitution: 'https://b.test/\\1' } }, 'https://a.test/path', { regexFilter: '^https://a\\.test/(.*)' }), 'https://b.test/path');
	assert.equal(at({ type: 'redirect', redirect: { url: 'https://a.test/x' } }, 'https://a.test/x'), undefined, 'not to itself');
});

test('rules are validated as Chrome does', () => {
	assert.equal(validateRule({ id: 1, condition: {}, action: { type: 'block' } }, 'dynamic'), undefined);
	assert.match(validateRule({ id: 0, condition: {}, action: { type: 'block' } }, 'dynamic')!, /positive integer id/);
	assert.match(validateRule({ id: 1, condition: {}, action: { type: 'nope' } }, 'dynamic')!, /action\.type/);
	assert.match(validateRule({ id: 1, condition: { urlFilter: 'a', regexFilter: 'b' }, action: { type: 'block' } }, 'dynamic')!, /both/);
	assert.match(validateRule({ id: 1, condition: { regexFilter: '(' }, action: { type: 'block' } }, 'dynamic')!, /malformed/);
	assert.match(validateRule({ id: 1, condition: { tabIds: [1] }, action: { type: 'block' } }, 'dynamic')!, /session-scoped/);
	assert.equal(validateRule({ id: 1, condition: { tabIds: [1] }, action: { type: 'block' } }, 'session'), undefined);
	assert.match(validateRule({ id: 1, condition: {}, action: { type: 'allowAllRequests' } }, 'dynamic')!, /main_frame/);
	assert.match(validateRule({ id: 1, condition: {}, action: { type: 'redirect' } }, 'dynamic')!, /redirect/);
	assert.match(validateRule({ id: 1, condition: {}, action: { type: 'modifyHeaders', requestHeaders: [{ header: 'a', operation: 'remove', value: 'x' }] } }, 'dynamic')!, /invalid value/);
});
