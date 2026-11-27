/**
 * The plan pinned above the message box (asked for): the plan the agent is
 * working through, kept in sight while its card scrolls away with the replies.
 * One line — title, the step under way, "done/total" and a thin bar — that
 * unfolds into the whole list. It shows only on the composer's Chat tab, only
 * while the card itself is out of view, and the × hides that plan until another
 * one comes.
 *
 * Built once and refilled, never rebuilt on a state post (#365): the bar's
 * buttons must survive a post that lands between a press and its release.
 */
import type { ChatEntry } from '../src/chat/chatProtocol';
import { isNextPlan, planProgress } from './planState';
import { planSteps } from './richViews';

type PlanEntry = Extract<ChatEntry, { kind: 'plan' }>;

export interface PlanDockActions {
	/** Scrolls the thread to the plan's card. */
	reveal(): void;
}

export interface PlanDock {
	readonly element: HTMLElement;
	/** The plan to pin (or none), and whether it may show at all right now. */
	update(chatId: string, plan: PlanEntry | undefined, allowed: boolean): void;
}

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
	const element = document.createElement(tag);
	if (className) { element.className = className; }
	if (text !== undefined) { element.textContent = text; }
	return element;
};
const icon = (name: string) => { const span = make('span', `codicon codicon-${name}`); span.setAttribute('aria-hidden', 'true'); return span; };

export function createPlanDock(actions: PlanDockActions): PlanDock {
	const element = make('div', 'plan-dock');
	element.hidden = true;
	element.setAttribute('role', 'region');

	const bar = make('div', 'plan-dock-bar');
	const toggle = make('button', 'plan-dock-toggle');
	toggle.type = 'button';
	const chevron = icon('chevron-right');
	const title = make('span', 'plan-dock-title');
	const current = make('span', 'plan-dock-current');
	const count = make('span', 'plan-dock-count');
	toggle.append(chevron, icon('checklist'), title, current, count);
	const show = make('button', 'plan-dock-action');
	show.type = 'button'; show.append(icon('arrow-up'));
	show.title = 'Show the plan in the conversation'; show.setAttribute('aria-label', show.title);
	const hide = make('button', 'plan-dock-action');
	hide.type = 'button'; hide.append(icon('close'));
	hide.title = 'Hide until the next plan'; hide.setAttribute('aria-label', hide.title);
	bar.append(toggle, show, hide);
	const meter = make('div', 'plan-meter plan-dock-meter');
	const fill = make('span');
	meter.append(fill);
	const body = make('div', 'plan-dock-body');
	element.append(bar, meter, body);

	/**
	 * Plans hidden with ×, by chat and plan id, with the steps they had. Claude Code, Gemini CLI and
	 * OpenCode keep one plan id for a whole conversation and write each new list into it, so the id
	 * alone would hide every later plan of the conversation; a list sharing none of the hidden
	 * one's steps is the next plan (`isNextPlan`).
	 */
	const dismissed = new Map<string, readonly string[]>();
	let expanded = false;
	let shownKey = '';
	let bodyKey = '';
	let plan: PlanEntry | undefined;
	let planKey = '';

	const paint = () => {
		chevron.className = `codicon codicon-chevron-${expanded ? 'down' : 'right'}`;
		toggle.setAttribute('aria-expanded', String(expanded));
		toggle.title = expanded ? 'Fold the plan' : 'Unfold the plan';
		current.hidden = expanded;
		body.hidden = !expanded;
		element.classList.toggle('expanded', expanded);
		if (expanded && plan) {
			const key = JSON.stringify(plan.steps);
			if (key !== bodyKey) { bodyKey = key; body.replaceChildren(planSteps(plan.steps)); }
		}
	};

	toggle.addEventListener('click', event => { event.preventDefault(); expanded = !expanded; paint(); });
	show.addEventListener('click', event => { event.preventDefault(); actions.reveal(); });
	hide.addEventListener('click', event => {
		event.preventDefault();
		if (planKey && plan) { dismissed.set(planKey, plan.steps.map(step => step.text)); }
		element.hidden = true;
		shownKey = '';
	});

	return {
		element,
		update(chatId, next, allowed) {
			plan = next;
			planKey = next ? `${chatId}\u0000${next.id}` : '';
			const hidden = next ? dismissed.get(planKey) : undefined;
			if (next && hidden && isNextPlan(hidden, next.steps.map(step => step.text))) { dismissed.delete(planKey); }
			const visible = !!next && allowed && !dismissed.has(planKey);
			element.hidden = !visible;
			if (!visible || !next) { shownKey = ''; return; }
			const key = JSON.stringify([planKey, next.title, next.steps]);
			if (key === shownKey) { return; }
			shownKey = key;
			const progress = planProgress(next.steps);
			title.textContent = next.title;
			current.textContent = progress.current?.text ?? '';
			current.classList.toggle('waiting', progress.current?.status !== 'inProgress');
			count.textContent = `${progress.done}/${progress.total}`;
			fill.style.width = `${progress.total ? Math.round(progress.done / progress.total * 100) : 0}%`;
			element.setAttribute('aria-label', `Plan: ${next.title}, ${progress.done} of ${progress.total} steps done`);
			paint();
		},
	};
}
