import * as assert from 'node:assert';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { engineProbe, ownFilterList } from './adblockOwnList.ts';

// The real engine (adblock-rs's N-API binding), when it is built.
let native: any;
try {
	native = createRequire(import.meta.url)('adblock-rs/js/index.node');
} catch {
	native = undefined;
}

function engine(extra = ''): any {
	const set = native.FilterSet_constructor(false);
	native.FilterSet_addFilters(set, `${ownFilterList()}${extra}`, { permissions: 0 });
	return native.Engine_constructor(set);
}

const blocked = (e: any, url: string, source: string, type = 'script') => native.Engine_check(e, url, source, type, 'GET', true).should_block as boolean;

test('Google\'s advertising is blocked everywhere, over another list\'s exception', { skip: !native }, () => {
	const e = engine('@@||googlesyndication.com^\n@@||doubleclick.net^$domain=news.example\n');
	assert.ok(blocked(e, 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js', 'https://news.example/'));
	assert.ok(blocked(e, 'https://securepubads.g.doubleclick.net/tag/js/gpt.js', 'https://news.example/'));
	assert.ok(blocked(e, 'https://www.googleadservices.com/pagead/conversion.js', 'https://shop.example/'));
	assert.ok(blocked(e, 'https://www.google-analytics.com/analytics.js', 'https://shop.example/'));
	assert.ok(blocked(e, 'https://www.youtube.com/pagead/adview?x=1', 'https://www.youtube.com/watch?v=1', 'xhr'));
	// Google's own services are left alone.
	assert.ok(!blocked(e, 'https://www.google.com/recaptcha/api.js', 'https://shop.example/'));
	assert.ok(!blocked(e, 'https://fonts.googleapis.com/css2?family=Inter', 'https://shop.example/', 'stylesheet'));
});

test('Meta and X are blocked on other sites and left alone on their own', { skip: !native }, () => {
	const e = engine();
	assert.ok(blocked(e, 'https://connect.facebook.net/en_US/sdk.js', 'https://news.example/'));
	assert.ok(blocked(e, 'https://www.instagram.com/embed.js', 'https://news.example/'));
	assert.ok(blocked(e, 'https://platform.twitter.com/widgets.js', 'https://news.example/'));
	assert.ok(blocked(e, 'https://pbs.twimg.com/media/x.jpg', 'https://news.example/', 'image'));
	assert.ok(!blocked(e, 'https://static.xx.fbcdn.net/rsrc.php/x.js', 'https://www.facebook.com/'));
	assert.ok(!blocked(e, 'https://scontent.cdninstagram.com/v/x.jpg', 'https://www.instagram.com/', 'image'));
	assert.ok(!blocked(e, 'https://abs.twimg.com/responsive-web/main.js', 'https://x.com/home'));
	// Their trackers go even on their own sites.
	assert.ok(blocked(e, 'https://www.facebook.com/tr/?id=1&ev=PageView', 'https://www.facebook.com/', 'image'));
	assert.ok(blocked(e, 'https://static.ads-twitter.com/uwt.js', 'https://x.com/home'));
});

test('social embeds are hidden on other sites only', { skip: !native }, () => {
	const e = engine();
	const hides = (url: string, selector: string) => native.Engine_urlCosmeticResources(e, url).hide_selectors.includes(selector) as boolean;
	assert.ok(hides('https://news.example/a', 'blockquote.instagram-media'));
	assert.ok(!hides('https://www.instagram.com/p/1', 'blockquote.instagram-media'));
	assert.ok(hides('https://news.example/a', 'ins.adsbygoogle') || native.Engine_hiddenClassIdSelectors(e, ['adsbygoogle'], [], []).length > 0);
});

test('the probe an engine on disk is checked with is blocked by the own list alone, and by nothing empty', { skip: !native }, () => {
	assert.ok(native.Engine_check(engine(), engineProbe.url, engineProbe.source, engineProbe.type, 'GET', false));
	const empty = native.Engine_constructor(native.FilterSet_constructor(false));
	assert.ok(!native.Engine_check(empty, engineProbe.url, engineProbe.source, engineProbe.type, 'GET', false));
	// A damaged file deserializes into an engine with no filters, without an error (adblock-rs 0.13.6).
	const garbage = native.Engine_constructor(native.FilterSet_constructor(false));
	native.Engine_deserialize(garbage, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer);
	assert.ok(!native.Engine_check(garbage, engineProbe.url, engineProbe.source, engineProbe.type, 'GET', false));
});
