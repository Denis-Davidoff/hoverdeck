// Two-finger swipe through history, as Safari and Chrome do on a Mac (main/swipeNavigation.ts).
// A horizontal trackpad scroll that the page cannot take — nothing under the pointer can scroll
// that way any further — pulls an arrow in from the page's edge, and past a threshold goes back
// (fingers moving left to right) or forward (right to left). The direction follows the fingers,
// so it reads the scroll direction setting: with natural scrolling a swipe to the right scrolls
// left.
//
// Runs in every frame of a tab (a swipe over an embedded player happens in the player's frame),
// in an isolated world: the page sees the arrow while it is drawn, nothing else. Only trusted
// events count, and `overscroll-behavior-x` other than `auto` on the root switches it off, as in
// Chrome.
//
// **A page that handles the gesture itself keeps it** (asked for: "if the page rebinds it, do what
// the page does"). A page takes a wheel event by cancelling it, and Chrome ignores the cancel of a
// listener on `window`, `document` or `body` registered without `passive: false` (its passive
// intervention): the page believes it took the swipe while `defaultPrevented` stays false. So a
// small script in the page's own world, run before its first script, reports every attempt to
// cancel a trusted wheel event — `preventDefault()` or `returnValue = false`, honoured or not — and
// one attempt anywhere in a gesture leaves the whole gesture to the page.
import { ipcRenderer, webFrame } from 'electron';

const claimEvent = 'hoverdeck-wheel-claimed';
const claimHook = `(() => {
	const mark = Symbol.for('hoverdeck.wheelClaim');
	if (window[mark]) return;
	Object.defineProperty(window, mark, { value: true });
	const claim = (e) => {
		try {
			if (e && e.isTrusted && (e.type === 'wheel' || e.type === 'mousewheel')) window.dispatchEvent(new CustomEvent(${JSON.stringify(claimEvent)}, { detail: e.timeStamp }));
		} catch {}
	};
	const proto = Event.prototype;
	proto.preventDefault = new Proxy(proto.preventDefault, { apply(target, self, args) { claim(self); return Reflect.apply(target, self, args); } });
	const returnValue = Object.getOwnPropertyDescriptor(proto, 'returnValue');
	if (returnValue && returnValue.set) {
		Object.defineProperty(proto, 'returnValue', { ...returnValue, set: new Proxy(returnValue.set, { apply(target, self, args) { if (args[0] === false) claim(self); return Reflect.apply(target, self, args); } }) });
	}
})();`;
void webFrame.executeJavaScript(claimHook).catch(() => undefined);

interface Config {
	enabled: boolean;
	/** Natural scrolling: a swipe to the right scrolls left. */
	natural: boolean;
}

const threshold = 150;
/** No wheel event for this long ends a gesture. */
const gapMs = 220;

let config: Config | undefined;
const readConfig = (): Config => {
	try {
		const answer = ipcRenderer.sendSync('hoverdeck-swipe:config') as Partial<Config> | undefined;
		return { enabled: answer?.enabled !== false, natural: answer?.natural !== false };
	} catch {
		return { enabled: false, natural: true };
	}
};

interface Gesture {
	last: number;
	/** -1: wants to scroll left, 1: right; 0: not a history swipe. */
	direction: number;
	pulled: number;
	sumX: number;
	sumY: number;
	done: boolean;
	/** The page tried to cancel one of the gesture's wheel events. */
	claimed: boolean;
}

let gesture: Gesture | undefined;

function canScroll(el: Element, direction: number): boolean {
	const max = el.scrollWidth - el.clientWidth;
	if (max <= 1) {
		return false;
	}
	const scroller = el === document.scrollingElement;
	const style = getComputedStyle(el);
	if (!scroller && style.overflowX !== 'auto' && style.overflowX !== 'scroll' && style.overflowX !== 'overlay') {
		return false;
	}
	if (scroller && (style.overflowX === 'hidden' || style.overflowX === 'clip')) {
		return false;
	}
	// Right to left: scrollLeft runs from 0 at the start (the right) to -max.
	const fromStart = style.direction === 'rtl' ? -el.scrollLeft : el.scrollLeft;
	const towardsStart = style.direction === 'rtl' ? direction > 0 : direction < 0;
	return towardsStart ? fromStart > 0.5 : fromStart < max - 0.5;
}

/** Whether anything from the event's target up can still scroll in `direction`. */
function pageTakes(event: WheelEvent, direction: number): boolean {
	for (const node of event.composedPath()) {
		if (node instanceof Element && canScroll(node, direction)) {
			return true;
		}
	}
	const root = document.scrollingElement;
	return !!root && canScroll(root, direction);
}

function overscrollAllowed(): boolean {
	for (const el of [document.documentElement, document.body]) {
		if (el && getComputedStyle(el).overscrollBehaviorX !== 'auto') {
			return false;
		}
	}
	return true;
}

// The arrow: a closed shadow root over the page, drawn only while a swipe pulls it.
let host: HTMLElement | undefined;
let arrow: HTMLElement | undefined;

function show(side: 'left' | 'right', progress: number): void {
	if (!host) {
		host = document.createElement('hoverdeck-swipe');
		host.style.cssText = 'all: initial !important; position: fixed !important; inset: 0 !important; pointer-events: none !important; z-index: 2147483647 !important;';
		const shadow = host.attachShadow({ mode: 'closed' });
		const sheet = new CSSStyleSheet();
		sheet.replaceSync(`
			.arrow { position: fixed; top: 50%; width: 44px; height: 44px; margin-top: -22px; border-radius: 50%;
				display: flex; align-items: center; justify-content: center; box-sizing: border-box;
				background: rgb(60 64 67 / 0.92); color: #fff; box-shadow: 0 2px 10px rgb(0 0 0 / 0.3);
				transition: background 0.12s; font: 0/0 sans-serif; }
			.arrow.ready { background: #1a73e8; }
			svg { width: 22px; height: 22px; }
		`);
		shadow.adoptedStyleSheets = [sheet];
		arrow = document.createElement('div');
		arrow.className = 'arrow';
		shadow.append(arrow);
	}
	if (!host.isConnected) {
		(document.documentElement ?? document).appendChild(host);
	}
	const a = arrow!;
	const path = side === 'left' ? 'M15 5l-7 7 7 7' : 'M9 5l7 7-7 7';
	if (a.dataset.side !== side) {
		a.dataset.side = side;
		// Built as nodes: a page requiring Trusted Types refuses innerHTML.
		const ns = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(ns, 'svg');
		for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '2.6', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) {
			svg.setAttribute(k, v);
		}
		const line = document.createElementNS(ns, 'path');
		line.setAttribute('d', path);
		svg.append(line);
		a.replaceChildren(svg);
	}
	const p = Math.min(1, progress);
	const offset = -48 + p * 64;
	a.style.left = side === 'left' ? `${offset}px` : '';
	a.style.right = side === 'right' ? `${offset}px` : '';
	a.style.opacity = String(Math.min(1, 0.25 + p));
	a.classList.toggle('ready', p >= 1);
}

function hide(): void {
	host?.remove();
}

let gapTimer = 0;

function end(): void {
	gesture = undefined;
	claimed.clear();
	hide();
}

/** Wheel events the page tried to cancel, by `timeStamp` (the page's listeners may run before ours). */
const claimed = new Set<number>();

function onWheel(event: WheelEvent): void {
	if (!event.isTrusted || event.ctrlKey || event.shiftKey || event.deltaMode !== 0) {
		return;
	}
	const now = performance.now();
	if (!gesture || now - gesture.last > gapMs) {
		gesture = { last: now, direction: 0, pulled: 0, sumX: 0, sumY: 0, done: false, claimed: false };
	}
	const g = gesture;
	g.last = now;
	if (claimed.has(event.timeStamp)) {
		g.claimed = true;
	}
	g.sumX += Math.abs(event.deltaX);
	g.sumY += Math.abs(event.deltaY);
	clearTimeout(gapTimer);
	gapTimer = window.setTimeout(end, gapMs);
	if (g.done) {
		return;
	}
	// Decided on the gesture's first clearly horizontal movement: a swipe begins at the edge.
	if (g.direction === 0) {
		if (g.sumX < 6 || g.sumX < g.sumY * 2) {
			if (g.sumY > 12) {
				g.done = true;
			}
			return;
		}
		const direction = Math.sign(event.deltaX);
		config ??= readConfig();
		if (!direction || g.claimed || !config.enabled || !overscrollAllowed() || pageTakes(event, direction)) {
			g.done = true;
			return;
		}
		g.direction = direction;
	}
	const delta = event.deltaX * g.direction;
	// Whether the page took this event is known once it has been dispatched.
	setTimeout(() => {
		if (gesture !== g || g.done) {
			return;
		}
		if (event.defaultPrevented || g.claimed) {
			g.done = true;
			hide();
			return;
		}
		g.pulled = Math.max(0, g.pulled + delta);
		// Natural scrolling: scrolling left is the fingers moving right, which is back.
		const back = (g.direction < 0) === config!.natural;
		const side = back ? 'left' : 'right';
		if (g.pulled >= threshold) {
			g.done = true;
			show(side, 1);
			ipcRenderer.send('hoverdeck-swipe:navigate', back ? 'back' : 'forward');
			setTimeout(hide, 180);
		} else if (g.pulled > 0) {
			show(side, g.pulled / threshold);
		} else {
			hide();
		}
	});
}

// On <html>, not on window: Chromium calls a target's legacy `mousewheel` listeners only when it
// has no `wheel` listener, and ours on window switched off every page's `window.onmousewheel`
// (measured). A page's own listener on <html> for `mousewheel` is the rare case left.
function attach(): boolean {
	const root = document.documentElement;
	if (!root) {
		return false;
	}
	root.addEventListener('wheel', onWheel, { capture: true, passive: true });
	return true;
}
if (!attach()) {
	const observer = new MutationObserver(() => {
		if (attach()) {
			observer.disconnect();
		}
	});
	observer.observe(document, { childList: true });
}

// Sent by the page-world hook while the page's own listeners run, before the check above.
window.addEventListener(claimEvent, (event) => {
	const stamp = (event as CustomEvent<unknown>).detail;
	if (typeof stamp === 'number') {
		claimed.add(stamp);
		if (claimed.size > 64) {
			claimed.delete(claimed.values().next().value!);
		}
	}
	if (gesture) {
		gesture.claimed = true;
	}
});

window.addEventListener('pagehide', end);
