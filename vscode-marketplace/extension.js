/*---------------------------------------------------------------------------------------------
 *  Licensed under the MIT License. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// The Marketplace build of HoverDeck. It carries the listing — readme, screenshots — and says
// where the working extension is. The real build declares VS Code API proposals (`browser`,
// `externalUriOpener`), which the Marketplace does not accept, so it ships on Open VSX and as a
// VSIX instead.
//
// It publishes under its own id, `DenysDavydov.hoverdeck-promo`, so both can be installed at
// once without the gallery ever "updating" the real build into this one. That is the normal end
// state: someone finds this, installs the real build, and this one goes quiet.
//
// Smaller than AI Browser's stub (which lives in that extension's own repository) on purpose:
//
//   - every HoverDeck release watches for its own updates (`src/setup/updateCheck.ts`), so this
//     build never announces a release by itself — two extensions announcing one release is two
//     toasts, and the real build's is the better one, because it holds the notice back while a
//     browser page is on screen;
//   - HoverDeck keeps nothing in the status bar, so neither does this build once HoverDeck is
//     installed. Before that, a `$(cloud-download) Install HoverDeck` item is the answer to the
//     one complaint a listing like this gets — "I installed it and nothing happens".
//
// Plain JavaScript on purpose. There is no build step, no dependency and no tsconfig in this
// folder; the whole extension is this file.

const vscode = require('vscode');

const VSIX_URL = 'https://github.com/Denis-Davidoff/hoverdeck/raw/main/hoverdeck.vsix';
const GUIDE_URL = 'https://github.com/Denis-Davidoff/hoverdeck#readme';
const OPEN_VSX_PAGE = 'https://open-vsx.org/extension/DenysDavydov/hoverdeck';

/** Where a release lands first; the reply carries the version and a download pinned to it. */
const OPEN_VSX_API = 'https://open-vsx.org/api/DenysDavydov/hoverdeck';

/** Fallback source: the manifest next to the committed VSIX. */
const RAW_MANIFEST_URL = 'https://raw.githubusercontent.com/Denis-Davidoff/hoverdeck/main/package.json';

/** The real extension's id. Different from this one's — that is the whole point. */
const FULL_BUILD_ID = 'DenysDavydov.hoverdeck';

/** The listing version whose welcome notice has already been shown (once per listing release). */
const NOTICE_VERSION_KEY = 'hoverdeck.promo.noticeVersion';

/**
 * The welcome notice waits this long after activation: a notification pauses a browser tab
 * restored with the window. The status bar item overlays nothing and is up at once.
 */
const STARTUP_DELAY_MS = 10_000;

const REQUEST_TIMEOUT_MS = 8_000;

/**
 * Opens a link and says whether it opened. `openExternal` resolves to a boolean, so a refusal
 * is not a throw; the failure goes to the status bar with the link on the clipboard.
 *
 * @param {string} url
 * @returns {Promise<boolean>}
 */
async function open(url) {
	try {
		if (await vscode.env.openExternal(vscode.Uri.parse(url))) {
			return true;
		}
	} catch {
		// Same answer as `false`.
	}
	try {
		await vscode.env.clipboard.writeText(url);
		status(`Could not open the link — it is on the clipboard: ${url}`, 12_000);
	} catch {
		status(`Could not open the link: ${url}`, 12_000);
	}
	return false;
}

/** @param {Promise<unknown>} promise @param {string} what */
function detach(promise, what) {
	Promise.resolve(promise).catch(err => console.warn(`[hoverdeck-promo] ${what} failed:`, err));
}

/** Status bar, never a toast, for anything that is not a decision. @param {string} text */
function status(text, ms = 8_000) {
	vscode.window.setStatusBarMessage(text, ms);
}

function fullBuild() {
	return vscode.extensions.getExtension(FULL_BUILD_ID);
}

/** @returns {string | undefined} */
function installedVersion() {
	const version = fullBuild()?.packageJSON?.version;
	return typeof version === 'string' ? version : undefined;
}

/**
 * What a version may look like, and nothing else. A security boundary: the value comes from the
 * network and is shown in a modal and status bar text, and a notification body would run a
 * `[label](command:…)` link in it. Same rule as `versionShape` in the real build.
 */
const VERSION_SHAPE = /^\d+(\.\d+){0,3}([-+][0-9A-Za-z.-]+)?$/;

/** @param {unknown} value @returns {string | undefined} */
function readVersion(value) {
	if (typeof value !== 'string') {
		return undefined;
	}
	const trimmed = value.trim();
	return VERSION_SHAPE.test(trimmed) ? trimmed : undefined;
}

/** A download URL from the registry's reply: https on open-vsx.org only. @param {unknown} value */
function readDownload(value) {
	if (typeof value !== 'string') {
		return undefined;
	}
	try {
		const url = new URL(value);
		return url.protocol === 'https:' && url.hostname === 'open-vsx.org' ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

/** @param {string} url */
async function getJson(url) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
	try {
		const response = await fetch(url, { signal: controller.signal, headers: { accept: 'application/json' } });
		if (!response.ok) {
			throw new Error(`${url} answered ${response.status}`);
		}
		return await response.json();
	} finally {
		clearTimeout(timer);
	}
}

/**
 * The newest published release, or `undefined` when neither source answered. Asked only when the
 * user opens the dialog or runs Check for Updates — this build has no background watch.
 *
 * @returns {Promise<{ version: string, download: string, source: string } | undefined>}
 */
async function fetchLatestRelease() {
	try {
		const info = await getJson(OPEN_VSX_API);
		const version = readVersion(info?.version);
		if (version) {
			return { version, download: readDownload(info?.files?.download) ?? VSIX_URL, source: 'Open VSX' };
		}
	} catch {
		// Offline, a proxy, or the registry is down. The repository may still answer.
	}
	try {
		const manifest = await getJson(RAW_MANIFEST_URL);
		const version = readVersion(manifest?.version);
		if (version) {
			return { version, download: VSIX_URL, source: 'GitHub' };
		}
	} catch {
		// Nothing reachable.
	}
	return undefined;
}

/**
 * Whether `candidate` is a later release than `installed`, field by field as numbers
 * (`'1.0.10' > '1.0.9'` is false as strings). Anything not plain numbers answers "not newer".
 *
 * @param {string} candidate
 * @param {string} installed
 */
function isNewer(candidate, installed) {
	const left = String(candidate).split('.');
	const right = String(installed).split('.');
	for (let i = 0; i < Math.max(left.length, right.length); i++) {
		const a = Number(left[i] ?? 0);
		const b = Number(right[i] ?? 0);
		if (!Number.isFinite(a) || !Number.isFinite(b)) {
			return false;
		}
		if (a !== b) {
			return a > b;
		}
	}
	return false;
}

/**
 * The footer button: shown only while HoverDeck is not installed. Once it is, HoverDeck's own
 * "nothing in the status bar" rule applies to this build too.
 *
 * @param {vscode.StatusBarItem} item
 */
function refreshStatusItem(item) {
	if (installedVersion()) {
		item.hide();
		return;
	}
	item.text = '$(cloud-download) Install HoverDeck';
	item.tooltip = 'This entry is the Marketplace listing for HoverDeck. The working extension '
		+ 'installs from Open VSX or as a VSIX — click to see how.';
	item.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
	item.show();
}

/**
 * The modal behind the footer button and the palette entries. Modal because it is user-invoked
 * and the answer is the point. Versions are fetched under a *window* progress: a notification
 * progress would pause a browser tab.
 */
async function showInstallDialog(context) {
	const release = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Window, title: 'HoverDeck: checking for the latest release…' },
		() => fetchLatestRelease());
	const installed = installedVersion();
	const listing = context.extension.packageJSON.version;
	const behind = !!(installed && release && isNewer(release.version, installed));

	const detail = [
		`This listing (Marketplace): ${listing}`,
		release
			? `Latest HoverDeck (${release.source}): ${release.version}`
			: 'Latest HoverDeck: could not reach Open VSX or GitHub',
		installed
			? `Installed HoverDeck: ${installed}${behind ? ' — an update is available' : ' — up to date'}`
			: 'Installed HoverDeck: not installed',
		'',
		'HoverDeck uses VS Code API proposals, which the Marketplace does not accept. On VS Code, '
		+ 'download the VSIX and run "Extensions: Install from VSIX…". On VSCodium, Devin and other '
		+ 'editors that use Open VSX, install it from there in one click.',
	].join('\n');

	const title = installed
		? (behind ? `HoverDeck ${release.version} is out` : 'HoverDeck is installed')
		: 'HoverDeck is not installed yet — this entry is the listing for it';
	const download = release ? `Download ${release.version} (VSIX)` : 'Download the VSIX';
	const openVsx = 'Open VSX';
	const guide = 'Open the Guide';

	const buttons = installed && !behind ? [guide] : [download, openVsx, guide];
	const choice = await vscode.window.showInformationMessage(title, { modal: true, detail }, ...buttons);
	if (choice === download) {
		if (await open(release?.download ?? VSIX_URL)) {
			status('Then run "Extensions: Install from VSIX…" from the Command Palette and pick the downloaded file.', 15_000);
		}
	} else if (choice === openVsx) {
		await open(OPEN_VSX_PAGE);
	} else if (choice === guide) {
		await open(GUIDE_URL);
	}
}

/**
 * The introduction, once per released version of this listing, and only while HoverDeck is not
 * installed — after that there is nothing to introduce.
 */
async function showWelcome(context) {
	const listing = context.extension.packageJSON.version;
	if (installedVersion() || context.globalState.get(NOTICE_VERSION_KEY) === listing) {
		return;
	}
	detach(context.globalState.update(NOTICE_VERSION_KEY, listing), 'recording the welcome notice');

	const install = 'How to install';
	const guide = 'Read the guide';
	const choice = await vscode.window.showInformationMessage(
		'HoverDeck: the working extension installs from Open VSX or as a VSIX, because the Marketplace '
		+ 'does not accept the API proposals it is built on. Use "Install HoverDeck" in the status bar '
		+ 'at any time. Once installed, HoverDeck tells you about its own updates.',
		install, guide);
	if (choice === install) {
		await showInstallDialog(context);
	} else if (choice === guide) {
		await open(GUIDE_URL);
	}
}

/** @param {vscode.ExtensionContext} context */
function activate(context) {
	const item = vscode.window.createStatusBarItem(
		'hoverdeck.promo.install', vscode.StatusBarAlignment.Left, 1000);
	item.name = 'HoverDeck: install';
	item.command = 'hoverdeck.promo.install';
	context.subscriptions.push(item);
	refreshStatusItem(item);

	context.subscriptions.push(
		vscode.commands.registerCommand('hoverdeck.promo.install', () => showInstallDialog(context)),
		vscode.commands.registerCommand('hoverdeck.promo.getFullBuild', () => open(VSIX_URL)),
		vscode.commands.registerCommand('hoverdeck.promo.openGuide', () => open(GUIDE_URL)),
		vscode.commands.registerCommand('hoverdeck.promo.checkForUpdates', () => showInstallDialog(context)),
	);

	// Hides the listing entries from the palette once the real build is installed.
	const publishState = () => vscode.commands.executeCommand(
		'setContext', 'hoverdeck.fullBuildInstalled', !!fullBuild());

	const startup = setTimeout(() => detach(showWelcome(context), 'the welcome notice'), STARTUP_DELAY_MS);
	context.subscriptions.push({ dispose: () => clearTimeout(startup) });

	// The real build is usually installed *after* this one activated: find the listing, install,
	// and the footer button must go in that same session.
	context.subscriptions.push(vscode.extensions.onDidChange(() => {
		detach(publishState(), 'publishing the context key');
		refreshStatusItem(item);
	}));
	detach(publishState(), 'publishing the context key');
}

function deactivate() { }

module.exports = { activate, deactivate };
