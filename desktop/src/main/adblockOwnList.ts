// HoverDeck's own filter list, built into the application (written here, MIT like the rest of
// it; the downloaded lists are their authors'). It goes further than the defaults where the
// biggest platforms are concerned, as asked: the larger the platform, the more of its advertising
// and tracking is removed —
//
// - Google's advertising (Ads / AdWords, AdSense, DoubleClick, Ad Manager, conversion tracking)
//   and analytics endpoints are blocked with `$important`, which outranks the exceptions other
//   lists make for them;
// - Meta (Facebook, Instagram, Threads, WhatsApp's web widgets), X / Twitter, LinkedIn, TikTok,
//   Pinterest, Snapchat and Reddit are blocked everywhere but on their own sites: their pixels,
//   SDKs, embeds and like / share buttons, and the empty boxes those leave.
//
// A page the user opens is never blocked (the blocker leaves `main_frame` alone), so following a
// link to facebook.com or signing in through its popup still works; what stops working is the
// "Log in with Facebook" button drawn by Facebook's script on another site, and embedded posts.
//
// Leaf module: no imports, under test.

/** Every request to these, from any site, is stopped, whatever another list allows. */
const googleAds = [
	'doubleclick.net',
	'googlesyndication.com',
	'googleadservices.com',
	'googletagservices.com',
	'google-analytics.com',
	'googleanalytics.com',
	'app-measurement.com',
	'adservice.google.com',
	'pagead2.googlesyndication.com',
	'partner.googleadservices.com',
	'tpc.googlesyndication.com',
	'googleads.g.doubleclick.net',
	'ad.doubleclick.net',
	'stats.g.doubleclick.net',
	'analytics.google.com',
	'ssl.google-analytics.com',
	'region1.google-analytics.com',
	'admob.com',
	'adsense.com',
	'2mdn.net',
	'invitemedia.com',
	'admeld.com',
	'googleadapis.l.google.com',
];

/** Paths on Google's own hosts that are advertising or tracking. */
const googlePaths = [
	'||google.com/pagead/',
	'||google.com/ads/',
	'||google.com/adsense/',
	'||google.com/afs/ads',
	'||google.com/uds/afs',
	'||google.com/ccm/collect',
	'||google.com/rmkt/',
	'||googleapis.com/pagead/',
	'||youtube.com/pagead/',
	'||youtube.com/ptracking',
	'||youtube.com/api/stats/ads',
	'||youtube.com/get_midroll_',
	'||youtube-nocookie.com/pagead/',
	'||gstatic.com/adsense/',
	'||www.gstatic.com/ads/',
];

/** A platform: its hosts, and the sites that are its own (where it is not blocked). */
interface Platform {
	hosts: string[];
	own: string[];
	/** Trackers blocked even on the platform's own sites. */
	trackers?: string[];
}

const platforms: Platform[] = [
	{
		// Meta.
		hosts: ['facebook.com', 'facebook.net', 'fbcdn.net', 'fbsbx.com', 'fb.com', 'fb.me', 'instagram.com', 'cdninstagram.com', 'threads.net', 'threads.com', 'meta.com', 'messenger.com', 'm.me', 'whatsapp.com', 'whatsapp.net', 'wa.me', 'oculus.com', 'workplace.com', 'atdmt.com', 'accountkit.com'],
		own: ['facebook.com', 'fb.com', 'instagram.com', 'threads.net', 'threads.com', 'meta.com', 'messenger.com', 'whatsapp.com', 'oculus.com', 'workplace.com'],
		trackers: ['||facebook.com/tr', '||facebook.com/tr/', '||pixel.facebook.com^', '||an.facebook.com^', '||graph.facebook.com/*/activities', '||connect.facebook.net/*/fbevents.js', '||connect.facebook.net/signals/', '||instagram.com/logging', '||facebook.com/ajax/bz', '||facebook.com/ajax/bnzai'],
	},
	{
		// X / Twitter.
		hosts: ['twitter.com', 'x.com', 'twimg.com', 'twttr.com', 'ads-twitter.com', 'periscope.tv', 'pscp.tv'],
		own: ['twitter.com', 'x.com'],
		trackers: ['||ads-twitter.com^', '||ads-api.twitter.com^', '||ads-api.x.com^', '||analytics.twitter.com^', '||analytics.x.com^', '||t.co/i/adsct', '||static.ads-twitter.com^', '||syndication.twitter.com/i/jot', '||api.twitter.com/1.1/jot', '||twitter.com/i/jot', '||x.com/i/jot'],
	},
	{
		hosts: ['linkedin.com', 'licdn.com', 'lnkd.in'],
		own: ['linkedin.com'],
		trackers: ['||px.ads.linkedin.com^', '||snap.licdn.com^', '||linkedin.com/li/track', '||ads.linkedin.com^', '||dc.ads.linkedin.com^'],
	},
	{
		hosts: ['tiktok.com', 'tiktokcdn.com', 'tiktokv.com', 'byteoversea.com', 'ibytedtos.com', 'ttwstatic.com'],
		own: ['tiktok.com'],
		trackers: ['||analytics.tiktok.com^', '||ads.tiktok.com^', '||business-api.tiktok.com^', '||log.tiktokv.com^', '||mon.tiktokv.com^'],
	},
	{
		hosts: ['pinterest.com', 'pinimg.com', 'pin.it'],
		own: ['pinterest.com'],
		trackers: ['||ct.pinterest.com^', '||trk.pinterest.com^', '||s.pinimg.com/ct/', '||analytics.pinterest.com^'],
	},
	{
		hosts: ['snapchat.com', 'sc-static.net', 'snapads.com', 'snap.com'],
		own: ['snapchat.com', 'snap.com'],
		trackers: ['||tr.snapchat.com^', '||sc-static.net/scevent', '||snapads.com^'],
	},
	{
		hosts: ['redditstatic.com', 'redditmedia.com', 'reddit.com'],
		own: ['reddit.com'],
		trackers: ['||alb.reddit.com^', '||events.reddit.com^', '||events.redditmedia.com^', '||pixel.redditmedia.com^', '||redditstatic.com/ads/'],
	},
];

/** Boxes the blocked embeds and buttons leave behind, hidden on every site but the platform's. */
const socialSelectors = [
	'.fb-like', '.fb-share-button', '.fb-page', '.fb-post', '.fb-comments', '.fb-video', '.fb-follow', '.fb-send', '.fb-quote', '.fb-save', '.fb-customerchat', '.fb_iframe_widget', '.fb-root',
	'iframe[src*="facebook.com/plugins"]', 'iframe[src*="facebook.com/v"][src*="/plugins/"]',
	'blockquote.instagram-media', 'iframe.instagram-media', 'iframe[src*="instagram.com/p/"][src*="/embed"]',
	'blockquote.twitter-tweet', 'blockquote.twitter-video', 'a.twitter-timeline', 'a.twitter-share-button', 'a.twitter-follow-button', 'a.twitter-hashtag-button', 'a.twitter-mention-button', 'iframe.twitter-tweet', 'iframe[src*="platform.twitter.com"]', 'twitter-widget', '.twitter-tweet-rendered',
	'blockquote.tiktok-embed', 'iframe[src*="tiktok.com/embed"]',
	'.IN-widget', 'script[type="IN/Share"] + span',
	'a[data-pin-do]', 'span[data-pin-log]',
	'blockquote.reddit-embed-bq', 'blockquote.reddit-card',
	'iframe[src*="facebook.com/plugins/like"]', 'iframe[src*="facebook.com/plugins/share_button"]',
];

/** Google's advertising boxes, hidden everywhere (the requests that fill them are blocked). */
const googleSelectors = [
	'ins.adsbygoogle', '.adsbygoogle', 'amp-ad[type="adsense"]', 'amp-ad[type="doubleclick"]', 'amp-embed[type="adsense"]',
	'iframe[id^="google_ads_iframe"]', 'iframe[src*="googlesyndication.com"]', 'iframe[src*="doubleclick.net"]', 'iframe[src*="googleads"]',
	'div[id^="div-gpt-ad"]', 'div[id^="google_ads_"]', 'div[id^="dfp-ad"]', 'div[data-google-query-id]', '[data-ad-client^="ca-pub-"]', '[data-ad-slot]',
	'#google_image_div', '#google_ads_frame1', '.GoogleActiveViewElement', '.gpt-ad', '.google-auto-placed',
];

/** The list, in Adblock Plus syntax with uBlock Origin's extensions (`$important`). */
export function ownFilterList(): string {
	const lines: string[] = ['! Title: HoverDeck — big platforms', '! Built into HoverDeck; MIT'];
	for (const host of googleAds) lines.push(`||${host}^$important`);
	for (const path of googlePaths) lines.push(`${path}$important`);
	for (const platform of platforms) {
		const notOwn = platform.own.map((d) => `~${d}`).join('|');
		for (const host of platform.hosts) lines.push(`||${host}^$third-party,domain=${notOwn},important`);
		for (const tracker of platform.trackers ?? []) lines.push(`${tracker}$important`);
	}
	const exceptOwn = platforms.flatMap((p) => p.own.map((d) => `~${d}`)).join(',');
	for (const selector of socialSelectors) lines.push(`${exceptOwn}##${selector}`);
	for (const selector of googleSelectors) lines.push(`##${selector}`);
	return `${lines.join('\n')}\n`;
}

/**
 * A request every engine built here blocks, because HoverDeck's own list goes into each one: the
 * engine read from disk is asked about it, and one that lets it through (a damaged file, a format
 * of another adblock-rs) is not used (`AdBlocker.load`).
 */
export const engineProbe = { url: 'https://ad.doubleclick.net/ddm/adj/probe.js', source: 'https://example.com/', type: 'script' } as const;

/** Lists added to the catalogue's defaults: social widgets and tracking, maintained elsewhere. */
export const extraLists: readonly { url: string; permissions: number }[] = [
	// Fanboy's Social Blocking List (EasyList): like and share buttons, embeds, social trackers.
	// Trusted as Brave's catalogue trusts it (permission bit 1: scriptlets that require trust).
	{ url: 'https://easylist-downloads.adblockplus.org/fanboy-social.txt', permissions: 1 },
	// AdGuard Tracking Protection and Social media filters, in their uBlock Origin flavour.
	{ url: 'https://filters.adtidy.org/extension/ublock/filters/3.txt', permissions: 0 },
	{ url: 'https://filters.adtidy.org/extension/ublock/filters/4.txt', permissions: 0 },
];
