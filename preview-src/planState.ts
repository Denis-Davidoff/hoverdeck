/**
 * What a plan card says about itself, and which plan the chat pins above its
 * message box. Leaf: types only, so `npm test` loads it directly.
 */
import type { ChatEntry } from '../src/chat/chatProtocol';
import type { PlanStep } from '../src/chat/richProtocol';

type PlanEntry = Extract<ChatEntry, { kind: 'plan' }>;

export interface PlanProgress {
	/** Steps done. */
	readonly done: number;
	/** Steps that still count: cancelled ones are left out of the total. */
	readonly total: number;
	/** The step being worked on, else the first still waiting. */
	readonly current?: PlanStep;
	/** Whether anything is left to do. */
	readonly open: boolean;
}

export function planProgress(steps: readonly PlanStep[]): PlanProgress {
	const counted = steps.filter(step => step.status !== 'cancelled');
	const current = steps.find(step => step.status === 'inProgress') ?? steps.find(step => step.status === 'pending');
	return { done: counted.filter(step => step.status === 'done').length, total: counted.length, current, open: !!current };
}

/**
 * The plan pinned above the message box: the most recently updated plan of the
 * conversation that still has steps open, while the agent works or when it was
 * last updated after the latest message — a plan left half done turns ago is
 * history, not what the agent is doing now.
 */
export function pinnedPlanIndex(entries: readonly ChatEntry[], running: boolean): number | undefined {
	let latestPrompt = 0;
	for (const entry of entries) {
		if (entry.kind === 'user' && typeof entry.at === 'number' && entry.at > latestPrompt) { latestPrompt = entry.at; }
	}
	let best: number | undefined;
	for (const [index, entry] of entries.entries()) {
		if (entry.kind !== 'plan' || !planProgress(entry.steps).open) { continue; }
		if (!running && entry.updatedAt < latestPrompt) { continue; }
		if (best === undefined || entry.updatedAt >= (entries[best] as PlanEntry).updatedAt) { best = index; }
	}
	return best;
}

/**
 * Whether a plan's steps make another plan than the one hidden with × (same id): none of its
 * steps was among the hidden one's. A plan updated in place keeps its steps; a new list for the
 * next task, written into the same id, has others.
 */
export function isNextPlan(hidden: readonly string[], steps: readonly string[]): boolean {
	const before = new Set(hidden);
	return steps.length > 0 && !steps.some(step => before.has(step));
}
