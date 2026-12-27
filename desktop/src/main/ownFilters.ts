// The user's own page filters as kept: `userData/adblock/my-filters.json`, read once at the start,
// written whole and in order after each change. What a filter means is in shared/pageFilters.ts;
// what applies them is adblock.ts (requests) and preload/page/ownFilters.ts (pages).
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, readFileSync } from 'node:fs';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { filterKey, maxFilters, normalizeDraft, parseBody, parseFilterText, whereCoversHost, whereMatches, type FilterDraft, type PageFilter } from '../shared/pageFilters';

const hour = 60 * 60 * 1000;

function readFilter(value: unknown): PageFilter | undefined {
	const v = value as Partial<Record<keyof PageFilter, unknown>> | null;
	if (!v || typeof v !== 'object' || typeof v.where !== 'string' || typeof v.body !== 'string') return undefined;
	const draft = normalizeDraft({ where: v.where, body: v.body, enabled: v.enabled !== false, ...(typeof v.note === 'string' ? { note: v.note } : {}) });
	if (!draft) return undefined;
	const time = (t: unknown): number | undefined => (typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : undefined);
	const usedAt = time(v.usedAt);
	return { id: typeof v.id === 'string' && /^[\w-]{8,64}$/.test(v.id) ? v.id : randomUUID(), where: draft.where, body: draft.body, enabled: draft.enabled !== false, createdAt: time(v.createdAt) ?? Date.now(), ...(draft.note ? { note: draft.note } : {}), ...(usedAt ? { usedAt } : {}) };
}

export class OwnFilterStore {
	private list: PageFilter[] = [];
	/** The hosts whose requests are blocked, with where: asked on every request, so kept ready. */
	private blocks: { id: string; where: string; host: string }[] = [];
	private writes: Promise<void> = Promise.resolve();
	private usedTimer: NodeJS.Timeout | undefined;

	constructor(private readonly file: string, private readonly changed: () => void) {}

	load(): void {
		if (!existsSync(this.file)) return;
		try {
			const saved = JSON.parse(readFileSync(this.file, 'utf8')) as { filters?: unknown };
			if (!Array.isArray(saved.filters)) throw new Error('no list in it');
			this.list = saved.filters.map(readFilter).filter((f): f is PageFilter => !!f).slice(0, maxFilters);
			this.index();
		} catch (error) {
			// Kept beside it: the next change writes the file anew.
			console.error('[hoverdeck] the page filters could not be read; the file is kept as my-filters.json.bad', error);
			try {
				copyFileSync(this.file, `${this.file}.bad`);
			} catch {
				// nothing more to do
			}
		}
	}

	all(): readonly PageFilter[] {
		return this.list;
	}

	/** The filters a frame of `host` may need; the page itself judges the path, which can change under it. */
	forHost(host: string): { id: string; where: string; body: string }[] {
		return this.list.filter((f) => f.enabled && !f.body.startsWith('||') && whereCoversHost(f.where, host)).map(({ id, where, body }) => ({ id, where, body }));
	}

	/** The filters switched on that cover an address. */
	countFor(url: string): number {
		return this.list.filter((f) => f.enabled && whereMatches(f.where, url)).length;
	}

	/** Whether a page of `topHost` may not ask `host` for anything. */
	blocksRequest(url: string, topHost: string): boolean {
		if (!this.blocks.length || !topHost) return false;
		let host: string;
		try {
			host = new URL(url).hostname.toLowerCase();
		} catch {
			return false;
		}
		const hit = this.blocks.find((b) => (host === b.host || host.endsWith(`.${b.host}`)) && whereCoversHost(b.where, topHost));
		if (hit) this.used([hit.id]);
		return !!hit;
	}

	/** Adds filters; answers which are new and which were there switched off. One already on is neither. */
	add(drafts: readonly FilterDraft[]): { id: string; was: 'absent' | 'off' }[] {
		const out: { id: string; was: 'absent' | 'off' }[] = [];
		const next = [...this.list];
		for (const raw of drafts) {
			const draft = normalizeDraft(raw);
			if (!draft) continue;
			const at = next.findIndex((f) => filterKey(f) === filterKey(draft));
			const before = next[at];
			if (before) {
				if (before.enabled) continue;
				next[at] = { ...before, enabled: true };
				out.push({ id: before.id, was: 'off' });
			} else if (next.length < maxFilters) {
				const id = randomUUID();
				next.push({ id, where: draft.where, body: draft.body, enabled: draft.enabled !== false, createdAt: Date.now(), ...(draft.note ? { note: draft.note } : {}) });
				out.push({ id, was: 'absent' });
			}
		}
		if (out.length) this.put(next);
		return out;
	}

	/** Changes one, or adds it when it has no id; answers why not, when it is not a filter. */
	save(id: string | undefined, raw: FilterDraft): string | undefined {
		const draft = normalizeDraft(raw);
		if (!draft) return parseBody(raw.body) ? 'Where: a site, an address, or a pattern with *.' : 'This filter cannot be read.';
		if (this.list.some((f) => f.id !== id && filterKey(f) === filterKey(draft))) return 'There is such a filter already.';
		if (id === undefined) return this.add([draft]).length ? undefined : `No more than ${maxFilters} filters.`;
		const before = this.list.find((f) => f.id === id);
		if (!before) return 'This filter is gone.';
		// Its record of use is of what it was.
		const { usedAt, ...rest } = before;
		const same = filterKey(before) === filterKey(draft);
		this.put(this.list.map((f) => (f.id === id ? { ...rest, where: draft.where, body: draft.body, enabled: draft.enabled !== false, ...(same && usedAt ? { usedAt } : {}) } : f)));
		return undefined;
	}

	remove(ids: readonly string[]): void {
		const gone = new Set(ids);
		const next = this.list.filter((f) => !gone.has(f.id));
		if (next.length !== this.list.length) this.put(next);
	}

	/**
	 * The list as edited in one text. `known` are the filters that text was made from: one added
	 * since (by the picker, while the text was open) is not in it and is kept. Answers with the
	 * `known` for saving the same text again, which are those it holds and never one it does not.
	 */
	replaceText(text: string, known: readonly string[]): { count: number; refused: { line: number; text: string }[]; known: string[] } {
		const { filters, refused } = parseFilterText(text);
		const shown = new Set(known);
		const before = new Map(this.list.map((f) => [filterKey(f), f]));
		const next = filters.map((draft): PageFilter => {
			const old = before.get(filterKey(draft));
			before.delete(filterKey(draft));
			const enabled = draft.enabled !== false;
			return old ? { ...old, enabled } : { id: randomUUID(), where: draft.where, body: draft.body, enabled, createdAt: Date.now() };
		});
		const held = next.slice(0, maxFilters).map((f) => f.id);
		for (const old of before.values()) if (!shown.has(old.id)) next.push(old);
		this.put(next.slice(0, maxFilters));
		return { count: filters.length, refused, known: held };
	}

	/** These did something on a page. Kept to the hour, written a little later, told to nobody. */
	used(ids: readonly string[]): void {
		const now = Date.now();
		let any = false;
		for (const id of ids) {
			const at = this.list.findIndex((f) => f.id === id);
			const filter = this.list[at];
			if (filter && now - (filter.usedAt ?? 0) > hour) {
				this.list[at] = { ...filter, usedAt: now };
				any = true;
			}
		}
		if (any && !this.usedTimer) {
			this.usedTimer = setTimeout(() => {
				this.usedTimer = undefined;
				void this.write();
			}, 5000);
			this.usedTimer.unref();
		}
	}

	private put(list: PageFilter[]): void {
		this.list = list;
		this.index();
		void this.write();
		this.changed();
	}

	private index(): void {
		this.blocks = this.list.flatMap((f) => {
			const action = f.enabled && f.body.startsWith('||') ? parseBody(f.body) : undefined;
			return action?.kind === 'block' ? [{ id: f.id, where: f.where, host: action.host }] : [];
		});
	}

	/** One write at a time, each of the list as it stands when its turn comes. */
	private write(): Promise<void> {
		this.writes = this.writes.then(async () => {
			await mkdir(dirname(this.file), { recursive: true });
			const temp = `${this.file}.${process.pid}.tmp`;
			await writeFile(temp, JSON.stringify({ version: 1, filters: this.list }, null, '\t'));
			await rename(temp, this.file);
		}).catch((error) => console.error('[hoverdeck] the page filters could not be saved', error));
		return this.writes;
	}

	/** For the checks: everything asked for so far is on disk. */
	flushed(): Promise<void> {
		return this.writes;
	}
}
