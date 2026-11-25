// What a page may use: decided per requesting origin and the top-level page it is embedded
// in, asked once in the tab, remembered until the application quits. A setting to keep
// decisions across restarts arrives with the workspace (step 6).
import type { PermissionCheckHandlerHandlerDetails, Session, WebContents } from 'electron';

/** The fields read from any of the request detail shapes Electron passes. */
interface RequestDetails {
	readonly requestingUrl?: string;
	readonly mediaTypes?: readonly string[];
	readonly mediaType?: string;
}

/** Granted without asking: harmless, and asking would only teach people to click Allow. */
const silent = new Set(['fullscreen', 'clipboard-sanitized-write', 'pointerLock', 'screen-wake-lock']);

/** Asked about, with what the page wants in words. Anything not listed is refused. */
const askable: Record<string, string> = {
	geolocation: 'know your location',
	notifications: 'show notifications',
	midi: 'use your MIDI devices',
	midiSysex: 'control your MIDI devices',
	'clipboard-read': 'see text and images you copy',
	'display-capture': 'see your screen',
	'idle-detection': 'know when you are away from the computer',
	'window-management': 'manage windows on all your displays',
	'speaker-selection': 'choose which speakers it plays through',
	keyboardLock: 'capture your keyboard shortcuts',
};

export type Decision = 'allow' | 'block';

/** One `ask` per tab and question at a time; a repeat waits for the same answer. */
export interface PermissionAsker {
	(contents: WebContents, question: string, detail: string | undefined): Promise<Decision | undefined>;
}

function originOf(url: string | undefined): string | undefined {
	if (!url) {
		return undefined;
	}
	try {
		const origin = new URL(url).origin;
		return origin === 'null' ? undefined : origin;
	} catch {
		return undefined;
	}
}

function hostOf(origin: string): string {
	try {
		return new URL(origin).host;
	} catch {
		return origin;
	}
}

/** Media is decided per kind, so allowing the camera does not allow the microphone. */
function kindsOf(permission: string, details: RequestDetails): string[] {
	if (permission !== 'media') {
		return [permission];
	}
	const types = Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
	const single = details.mediaType;
	const kinds = (types.length ? types : single && single !== 'unknown' ? [single] : []).map((type) => `media:${type}`);
	return kinds.length ? kinds : ['media:unknown'];
}

function mediaWords(kinds: string[]): string {
	const video = kinds.includes('media:video');
	const audio = kinds.includes('media:audio');
	return video && audio ? 'use your camera and microphone' : video ? 'use your camera' : audio ? 'use your microphone' : 'use your camera or microphone';
}

export class Permissions {
	private readonly decisions = new Map<string, Decision>();
	private readonly asking = new Map<string, Promise<Decision | undefined>>();

	constructor(private readonly ask: PermissionAsker) {}

	install(ses: Session): void {
		ses.setPermissionRequestHandler((contents, permission, callback, details) => {
			void this.request(contents, permission, details).then(callback, () => callback(false));
		});
		ses.setPermissionCheckHandler((_contents, permission, requestingOrigin, details) => this.check(permission, requestingOrigin, details));
	}

	private key(kind: string, requesting: string, top: string): string {
		return `${requesting}|${top}|${kind}`;
	}

	private check(permission: string, requestingOrigin: string, details: PermissionCheckHandlerHandlerDetails): boolean {
		if (silent.has(permission)) {
			return true;
		}
		const requesting = originOf(requestingOrigin) ?? originOf(details.requestingUrl);
		const top = originOf(details.embeddingOrigin) ?? requesting;
		if (!requesting || !top) {
			return false;
		}
		return kindsOf(permission, details).every((kind) => this.decisions.get(this.key(kind, requesting, top)) === 'allow');
	}

	private async request(contents: WebContents, permission: string, details: RequestDetails): Promise<boolean> {
		if (silent.has(permission)) {
			return true;
		}
		const words = permission === 'media' ? mediaWords(kindsOf(permission, details)) : askable[permission];
		const requesting = originOf(details.requestingUrl);
		const top = originOf(contents.getURL()) ?? requesting;
		// A permission with no words is one this application does not offer (USB, serial,
		// HID need a device chooser it does not have), and an opaque origin cannot be
		// remembered or named.
		if (!words || !requesting || !top) {
			return false;
		}
		const kinds = kindsOf(permission, details);
		const keys = kinds.map((kind) => this.key(kind, requesting, top));
		const known = keys.map((key) => this.decisions.get(key));
		if (known.every((decision) => decision === 'allow')) {
			return true;
		}
		if (known.some((decision) => decision === 'block')) {
			return false;
		}
		const asked = `${contents.id}|${keys.join(',')}`;
		let question = this.asking.get(asked);
		if (!question) {
			const embedded = requesting !== top ? `Asked by a frame from ${hostOf(requesting)}, inside ${hostOf(top)}.` : undefined;
			question = this.ask(contents, `${hostOf(requesting)} wants to ${words}.`, embedded);
			this.asking.set(asked, question);
			void question.finally(() => this.asking.delete(asked));
		}
		const decision = await question;
		if (decision) {
			for (const key of keys) {
				this.decisions.set(key, decision);
			}
		}
		return decision === 'allow';
	}
}
