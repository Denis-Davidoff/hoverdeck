/**
 * The order of Chat Settings' tabs, as the user dragged them (leaf, under test).
 *
 * Stored per device as a list of tab keys. Tabs come and go — a gated tab is
 * absent on one surface, a new release adds one — so an order is never applied
 * or saved as it stands: it is merged with a reference order, each key it lacks
 * placed after the nearest key that precedes it in the reference.
 */

/** At most this many keys are read or written; there are a dozen tabs. */
export const settingsTabOrderLimit = 50;

/**
 * `primary` in its own order, then every key of `reference` it lacks, each put
 * right after the closest earlier key of `reference` already placed (or first).
 */
export function mergeOrder(primary: readonly string[], reference: readonly string[]): string[] {
	const result = [...new Set(primary)];
	for (let i = 0; i < reference.length; i++) {
		const key = reference[i];
		if (result.includes(key)) { continue; }
		let at = 0;
		for (let j = i - 1; j >= 0; j--) {
			const before = result.indexOf(reference[j]);
			if (before >= 0) { at = before + 1; break; }
		}
		result.splice(at, 0, key);
	}
	return result;
}

/** The stored order, read entry by entry: anything that is not a short string is dropped. */
export function readTabOrder(raw: string | null): string[] {
	if (!raw) { return []; }
	let parsed: unknown;
	try { parsed = JSON.parse(raw); } catch { return []; }
	if (!Array.isArray(parsed)) { return []; }
	return parsed.filter((key): key is string => typeof key === 'string' && key.length > 0 && key.length <= 40)
		.slice(0, settingsTabOrderLimit);
}

/** The order to show: the stored keys that are present, with the present ones it lacks merged in by default order. */
export function shownOrder(stored: readonly string[], present: readonly string[]): string[] {
	return mergeOrder(stored.filter(key => present.includes(key)), present);
}

/**
 * The order to store after a move: what is on screen now, with the keys absent here
 * (gated on this surface) kept where the previous order had them.
 */
export function savedOrder(onScreen: readonly string[], stored: readonly string[], all: readonly string[]): string[] {
	return mergeOrder(onScreen, mergeOrder(stored.filter(key => all.includes(key)), all)).slice(0, settingsTabOrderLimit);
}
