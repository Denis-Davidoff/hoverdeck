import { app, session, type WebContents } from 'electron';
import { fileScheme } from './fileProtocol';

/** The scheme the packaged renderer is served from, like VS Code's `vscode-file:`. */
export const appScheme = 'hoverdeck';
export const appOrigin = `${appScheme}://app`;

/**
 * The application renderer's Content-Security-Policy. The development build also needs
 * Vite's HMR socket.
 */
export function rendererCsp(devServer: string | undefined): string {
	const dev = devServer ? new URL(devServer) : undefined;
	return [
		`default-src 'none'`,
		`script-src 'self'`,
		// Inline styles in both builds, as in VS Code's own workbench: xterm writes <style>
		// elements and style attributes, and Vite injects styles in development. Scripts stay
		// 'self' only; nothing in this renderer parses markup it did not write.
		`style-src 'self' 'unsafe-inline'`,
		// A viewer's file comes from `hoverdeck-file:` (fileProtocol.ts). Remote images over
		// https are for a Markdown preview's badges and pictures, as VS Code's preview shows
		// them; the preview's markup is sanitized before it is drawn.
		`img-src 'self' data: ${fileScheme}: https:`,
		`media-src ${fileScheme}:`,
		`font-src 'self' data:`,
		// The editor's workers (Monaco's own and the JSON, CSS, HTML and TypeScript ones), files
		// of the renderer like its scripts. Never `blob:`: Monaco is given its workers
		// (`MonacoEnvironment.getWorker`) so it does not build blob bootstraps.
		`worker-src 'self'`,
		dev ? `connect-src 'self' ${fileScheme}: ws://${dev.host}` : `connect-src 'self' ${fileScheme}:`,
		`base-uri 'none'`,
		`form-action 'none'`,
		// The PDF viewer: Chromium's own, in a frame of the file (it runs no script of the PDF).
		// …and the HoverDeck chat, a frame of its own origin (chat/host.ts).
		`frame-src ${fileScheme}: hoverdeck-chat:`,
		`object-src 'none'`,
	].join('; ');
}

/** True for the application's own renderer address, in either build. */
export function isAppUrl(url: string, devServer: string | undefined): boolean {
	try {
		const target = new URL(url);
		if (devServer) {
			return target.origin === new URL(devServer).origin;
		}
		// Not `origin`: Node's URL does not know the scheme is registered as standard in
		// Chromium, so `new URL('hoverdeck://app/').origin` is the opaque "null".
		return target.protocol === `${appScheme}:` && target.host === 'app';
	} catch {
		return false;
	}
}

/**
 * The application window only ever shows the application. Set on each application window
 * by name, never by `getType()`: a page's `window.open` makes a WebContents of type
 * 'window' too, and a rule keyed on the type kept every popup on about:blank.
 */
export function lockToApp(contents: WebContents, devServer: string | undefined): void {
	const guard = (event: { preventDefault(): void }, url: string): void => {
		if (!isAppUrl(url, devServer)) {
			event.preventDefault();
		}
	};
	contents.on('will-navigate', (event) => guard(event, event.url));
	contents.on('will-redirect', (event) => guard(event, event.url));
}

/**
 * Rules for every WebContents the application creates, set once at startup so that a
 * new kind of view cannot be added without them.
 */
export function hardenWebContents(devServer: string | undefined): void {
	app.on('web-contents-created', (_event, contents: WebContents) => {
		// No <webview>: browser tabs are WebContentsViews made by the main process.
		contents.on('will-attach-webview', (event) => event.preventDefault());

		// Nothing opens a window unless the code that made this WebContents says so: browser
		// tabs replace this handler with their own.
		contents.setWindowOpenHandler(() => ({ action: 'deny' }));
	});

	// The application renderer asks for no permissions; deny whatever is asked.
	session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
	session.defaultSession.setPermissionCheckHandler(() => false);

	if (devServer) {
		const csp = rendererCsp(devServer);
		session.defaultSession.webRequest.onHeadersReceived({ urls: [`${new URL(devServer).origin}/*`] }, (details, callback) => {
			callback({ responseHeaders: { ...details.responseHeaders, 'Content-Security-Policy': [csp] } });
		});
	}
}
