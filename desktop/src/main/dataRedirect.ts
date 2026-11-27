// Where a request redirected to a `data:` URL goes instead. Chromium refuses a redirect to
// `data:` as unsafe (`net::ERR_UNSAFE_REDIRECT`, measured, Electron 45); Chrome lets its own
// extension machinery through and Electron's webRequest does not. A scheme of HoverDeck's is not
// on that list, so the same bytes are served from `hoverdeck-dnr://data/<hash>`, registered as
// privileged in index.ts (`bypassCSP`: a redirected resource is not the page's own choice) and
// handled on the browser tabs' session only. Used by the extensions' declarativeNetRequest rules
// (dnrHost.ts) and the built-in ad blocker's `$redirect` filters (adblock.ts).
import type { Session } from 'electron';
import { createHash } from 'node:crypto';

export const dataScheme = 'hoverdeck-dnr';
export const dataSchemePrivileges = { scheme: dataScheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, bypassCSP: true, stream: true } };

const dataUrls = new Map<string, string>();
const handled = new WeakSet<Session>();

/**
 * Answers `hoverdeck-dnr:` on `session`. Called when the session is set up, before its pages
 * load: a frame's loaders for a custom scheme are made when its document loads, so a handler
 * registered later (inside the `webRequest` callback that redirects) is not used by pages already
 * open — measured: the redirected script never arrived.
 */
export function serveDataRedirects(session: Session): void {
	if (handled.has(session)) return;
	handled.add(session);
	if (session.protocol.isProtocolHandled(dataScheme)) return;
	session.protocol.handle(dataScheme, async (request) => {
		const found = dataUrls.get(new URL(request.url).pathname.slice(1));
		if (!found) return new Response('', { status: 404 });
		const answer = await fetch(found);
		return new Response(answer.body, { headers: { 'content-type': answer.headers.get('content-type') ?? 'text/plain', 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin' } });
	});
}

/** The address that answers with `dataUrl`'s bytes, for a redirect. */
export function dataRedirect(session: Session, dataUrl: string): string {
	serveDataRedirects(session);
	const key = createHash('sha256').update(dataUrl).digest('hex').slice(0, 32);
	if (!dataUrls.has(key)) {
		if (dataUrls.size >= 2000) dataUrls.delete(dataUrls.keys().next().value!);
		dataUrls.set(key, dataUrl);
	}
	return `${dataScheme}://data/${key}`;
}
