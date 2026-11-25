// HoverDeck as the system's browser: links clicked in other applications open in a mini window
// (main/miniWindow.ts), and its "Open as Tab" takes them into the main window.
//
// macOS lists an application as a web browser only when its bundle's Info.plist declares the
// `http` and `https` URL schemes (`CFBundleURLTypes`); Electron's own bundle does not, so this
// works from a HoverDeck bundle only — `scripts/dev-bundle.mjs` makes one for development, the
// packaged app (step 9) will carry the same keys. Becoming the default is the user's choice:
// `setAsDefaultProtocolClient` asks macOS, which asks the user to confirm.
//
// Links arrive as `open-url` on macOS (registered before `ready`, or the first one is lost) and
// as command-line arguments elsewhere (the first instance's, then `second-instance`'s).
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const schemes = ['http', 'https'] as const;

/** A link we open: an http(s) address, nothing else (no `file:`, no `javascript:`). */
export function isWebLink(value: string): boolean {
	if (value.length > 8192) {
		return false;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'http:' || url.protocol === 'https:';
	} catch {
		return false;
	}
}

/** Whether this copy can be the default browser: on macOS, its bundle declares http and https. */
export function canBeDefaultBrowser(): boolean {
	if (process.platform !== 'darwin') {
		return app.isPackaged;
	}
	try {
		// `…/HoverDeck.app/Contents/MacOS/<exe>` → `…/Contents/Info.plist`.
		const plist = readFileSync(join(dirname(process.execPath), '..', 'Info.plist'), 'utf8');
		return /<key>CFBundleURLSchemes<\/key>\s*<array>[\s\S]*?<string>https?<\/string>/.test(plist) && plist.includes('<string>https</string>');
	} catch {
		return false;
	}
}

export function isDefaultBrowser(): boolean {
	return schemes.every((scheme) => app.isDefaultProtocolClient(scheme));
}

/** Asks the system to make this the handler of web links; macOS asks the user to confirm. */
export function makeDefaultBrowser(): boolean {
	// Run from a development checkout (`electron .`), the registration has to name the app's
	// folder too, or Windows would start a bare Electron (Electron's documented form).
	const args = process.defaultApp && process.argv[1] ? [resolve(process.argv[1])] : [];
	return schemes.map((scheme) => app.setAsDefaultProtocolClient(scheme, process.execPath, args)).every(Boolean);
}

/** How many links arrived before the application could open them (it was launched by one). */
export function waitingLinks(): number {
	return waiting.length;
}

let deliver: ((url: string) => void) | undefined;
const waiting: string[] = [];

function receive(url: string): void {
	if (!isWebLink(url)) {
		return;
	}
	if (deliver) {
		deliver(url);
	} else {
		waiting.push(url);
	}
}

/** Before `ready`: links that arrive while the application starts are kept until it can open them. */
export function listenForLinks(): void {
	app.on('open-url', (event, url) => {
		event.preventDefault();
		receive(url);
	});
	for (const arg of process.argv.slice(1)) {
		receive(arg);
	}
}

/** Links from another instance's command line (Windows, Linux); answers whether there were any. */
export function linksFromArgs(argv: readonly string[]): boolean {
	const links = argv.slice(1).filter(isWebLink);
	links.forEach(receive);
	return links.length > 0;
}

/** Once the application can open them: every link waiting, then each as it comes. */
export function openLinksWith(open: (url: string) => void): void {
	deliver = open;
	for (const url of waiting.splice(0)) {
		open(url);
	}
}
