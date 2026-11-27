// Pictures of the pages a tab has left, for an instant back and forward (browserTabs.ts, "back and
// forward from pictures" in CLAUDE.md). Chromium's own back/forward cache is refused by Electron
// (`BackForwardCacheDisabledForDelegate`), so going back reloads the page; until it is drawn, the
// tab shows the picture taken when it left that page.
//
// What is kept, and when it goes:
// - one picture per history entry of a tab, keyed by the entry's index and checked against its
//   address, so a picture is never shown for another page;
// - only entries within `reach` steps of the one in front: a back or forward rarely goes further;
// - entries the history no longer has (a new page after going back cuts the forward ones off) or
//   whose address changed;
// - pictures older than `maxAgeMs`: a feed or a dashboard has moved on;
// - at most `maxBytes` for every tab together, the least recently used going first;
// - all of a tab's when it closes.
//
// Leaf module: no imports, under test.

export interface Snapshot {
	readonly url: string;
	readonly image: Uint8Array;
	readonly width: number;
	readonly height: number;
	readonly at: number;
}

export interface SnapshotLimits {
	readonly maxBytes: number;
	readonly maxAgeMs: number;
	readonly reach: number;
}

export const defaultLimits: SnapshotLimits = { maxBytes: 96 * 1024 * 1024, maxAgeMs: 10 * 60_000, reach: 5 };

export class SnapshotStore {
	/** `tab:index` → snapshot, in least-recently-used order (a Map keeps insertion order). */
	private readonly entries = new Map<string, Snapshot>();
	private bytes = 0;

	private readonly limits: SnapshotLimits;
	private readonly now: () => number;

	constructor(limits: SnapshotLimits = defaultLimits, now: () => number = Date.now) {
		this.limits = limits;
		this.now = now;
	}

	private key(tab: string, index: number): string {
		return `${tab}:${index}`;
	}

	private remove(key: string): void {
		const snapshot = this.entries.get(key);
		if (snapshot) {
			this.bytes -= snapshot.image.byteLength;
			this.entries.delete(key);
		}
	}

	put(tab: string, index: number, snapshot: Omit<Snapshot, 'at'>): void {
		if (!Number.isInteger(index) || index < 0 || snapshot.image.byteLength > this.limits.maxBytes) {
			return;
		}
		const key = this.key(tab, index);
		this.remove(key);
		this.entries.set(key, { ...snapshot, at: this.now() });
		this.bytes += snapshot.image.byteLength;
		for (const oldest of this.entries.keys()) {
			if (this.bytes <= this.limits.maxBytes) {
				break;
			}
			this.remove(oldest);
		}
	}

	/** The picture of entry `index` while it still shows `url`, and is fresh; it becomes the most recent. */
	get(tab: string, index: number, url: string): Snapshot | undefined {
		const key = this.key(tab, index);
		const snapshot = this.entries.get(key);
		if (!snapshot) {
			return undefined;
		}
		if (snapshot.url !== url || this.now() - snapshot.at > this.limits.maxAgeMs) {
			this.remove(key);
			return undefined;
		}
		this.entries.delete(key);
		this.entries.set(key, snapshot);
		return snapshot;
	}

	/**
	 * After the tab's history changed: keeps only entries that still exist with the same address,
	 * within reach of the active one, and fresh.
	 */
	prune(tab: string, active: number, length: number, urlAt: (index: number) => string | undefined): void {
		const prefix = `${tab}:`;
		const now = this.now();
		for (const [key, snapshot] of [...this.entries]) {
			if (!key.startsWith(prefix)) {
				continue;
			}
			const index = Number(key.slice(prefix.length));
			if (index >= length || Math.abs(index - active) > this.limits.reach || urlAt(index) !== snapshot.url || now - snapshot.at > this.limits.maxAgeMs) {
				this.remove(key);
			}
		}
	}

	dropTab(tab: string): void {
		const prefix = `${tab}:`;
		for (const key of [...this.entries.keys()]) {
			if (key.startsWith(prefix)) {
				this.remove(key);
			}
		}
	}

	get size(): number {
		return this.entries.size;
	}

	get totalBytes(): number {
		return this.bytes;
	}
}
