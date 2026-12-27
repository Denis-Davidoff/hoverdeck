import type { ChatViewState, TerminalTabSummary } from '../src/chat/chatProtocol';

/**
 * A terminal with a command running, in the built chat: the composer's own Terminal tab and the
 * terminal's tab in the strip carry the flowing highlight, only while `working` is set, and the
 * label keeps its layout (the class once met the thread's `.working`, a flex row with a gap).
 */
export async function checkTerminalWorking(frame: HTMLIFrameElement, state: ChatViewState): Promise<void> {
	const doc = frame.contentDocument!;
	const win = frame.contentWindow!;
	const check = (condition: unknown, detail: string) => {
		if (!condition) { throw new Error('Terminal at work: ' + detail); }
	};
	const terminal = (id: string, working: boolean, over: Partial<TerminalTabSummary> = {}): TerminalTabSummary =>
		({ id, name: id, cwd: '/work', status: 'running', ...(working ? { working: true as const } : {}), ...over });
	const show = async (own: boolean, strip: boolean) => {
		win.postMessage({ type: 'state', state: { ...state, terminalSupport: { available: true, limit: 8, agents: [] },
			terminals: [terminal('dev server', strip), terminal('Own terminal', own, { composerOf: state.activeTab })] } }, location.origin);
		await new Promise(resolve => setTimeout(resolve, 125));
		// A tab's colour changes over a transition: what is read is its end, however slow the machine.
		await Promise.all(doc.getAnimations().filter(a => a instanceof (win as unknown as typeof globalThis).CSSTransition).map(a => a.finished.catch(() => undefined)));
	};
	const composerTab = () => [...doc.querySelectorAll<HTMLElement>('.composer-tab')].find(tab => tab.textContent === 'Terminal')!;
	const stripTitle = () => doc.querySelector<HTMLElement>('.terminal-tab .tab-title')!;
	const flows = (node: HTMLElement) => {
		const style = win.getComputedStyle(node);
		return style.animationName === 'terminal-working-flow' && style.backgroundClip === 'text' && style.color === 'rgba(0, 0, 0, 0)'
			// Transparent text over no gradient (a variable that does not resolve) is an invisible name.
			&& style.backgroundImage.startsWith('linear-gradient');
	};
	try {
		await show(false, false);
		check(composerTab() && !composerTab().hidden && stripTitle(), 'no Terminal tab or strip terminal to look at');
		const width = composerTab().getBoundingClientRect().width;
		check(!flows(composerTab()) && !flows(stripTitle()), 'an idle terminal is animated');
		await show(true, false);
		check(flows(composerTab()), 'the composer tab is still while its terminal works');
		check(Math.abs(composerTab().getBoundingClientRect().width - width) < 0.5, 'the animation changes the tab\'s width');
		check(!flows(stripTitle()), 'another terminal\'s tab is animated too');
		await show(false, true);
		check(!flows(composerTab()), 'the composer tab goes on after the command ended');
		check(flows(stripTitle()), 'the strip tab is still while its terminal works');
		check(doc.querySelector('.terminal-tab .tab-label')?.getAttribute('aria-label')?.includes('Running a command'), 'the state is not said in words');
	} finally {
		win.postMessage({ type: 'state', state }, location.origin);
		await new Promise(resolve => setTimeout(resolve, 125));
	}
}
