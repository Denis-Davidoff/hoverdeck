// The renderer's copy of the spaces. Every change is one of the operations in
// `shared/spaces.ts`, applied here at once (the sidebar redraws on the next frame) and saved a
// moment later as the whole state; main reads it again and answers what it kept, which is
// adopted when no newer change was made meanwhile. Another window's save arrives through
// `onChanged` and replaces the copy unless a change of ours is still on its way.
import { currentSpace, readSpaces, type Space, type SpacesState } from '../../../shared/spaces';

const saveDelay = 300;

export class SpaceStore {
	private listeners = new Set<() => void>();
	private timer = 0;
	/** Bumped by every local change; an answer from main for an older one is not adopted. */
	private generation = 0;
	private unsaved = false;

	private constructor(private value: SpacesState) {
		window.hoverdeck.spaces.onChanged((state) => {
			if (!this.unsaved) {
				this.value = readSpaces(state);
				this.emit();
			}
		});
		window.addEventListener('beforeunload', () => this.flush());
	}

	static async load(): Promise<SpaceStore> {
		return new SpaceStore(readSpaces(await window.hoverdeck.spaces.get()));
	}

	get state(): SpacesState {
		return this.value;
	}

	get space(): Space {
		return currentSpace(this.value);
	}

	/** Applies a change; answers whether it was taken (an operation answers `undefined` to refuse). */
	apply(change: (state: SpacesState) => SpacesState | undefined): boolean {
		const next = change(this.value);
		if (!next || next === this.value) {
			return false;
		}
		this.value = next;
		this.generation++;
		this.unsaved = true;
		this.emit();
		clearTimeout(this.timer);
		this.timer = window.setTimeout(() => this.save(), saveDelay);
		return true;
	}

	onChange(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Saves now, for a reload or a quit. */
	flush(): void {
		if (this.unsaved) {
			clearTimeout(this.timer);
			this.save();
		}
	}

	private save(): void {
		const mine = this.generation;
		void window.hoverdeck.spaces.save(this.value).then((kept) => {
			if (mine !== this.generation) {
				return;
			}
			this.unsaved = false;
			// Main drops what it refuses; what it kept is the truth.
			// Both read through `readSpaces`, so the order of keys does not count as a change.
			const adopted = kept && readSpaces(kept);
			if (adopted && JSON.stringify(adopted) !== JSON.stringify(readSpaces(this.value))) {
				this.value = adopted;
				this.emit();
			}
		});
	}

	private emit(): void {
		for (const listener of [...this.listeners]) {
			listener();
		}
	}
}
