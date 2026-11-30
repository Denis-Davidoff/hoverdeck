// How many times in a row the application window may be reloaded by itself after its renderer
// went (a leaf, under `npm test`). A renderer that dies again at once would otherwise be reloaded
// in a loop; past the budget the user is asked instead.

/** Reloads allowed within `windowMs` before the user is asked. */
export const crashBudget = { max: 3, windowMs: 60_000 } as const;

/**
 * Records a renderer that went at `now` and answers whether the window may be reloaded without
 * asking. `times` is kept by the caller, oldest first, and is pruned here.
 */
export function mayReloadAgain(times: number[], now: number, budget: { max: number; windowMs: number } = crashBudget): boolean {
	while (times.length && now - times[0] >= budget.windowMs) {
		times.shift();
	}
	times.push(now);
	return times.length <= budget.max;
}
