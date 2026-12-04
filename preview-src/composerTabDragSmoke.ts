/** Reordering the composer tabs by drag, against the real bundle: Chat stays first and cannot be moved, the order is saved. */
export async function checkComposerTabDrag(frame: HTMLIFrameElement): Promise<void> {
	const doc = frame.contentDocument!;
	const win = frame.contentWindow! as Window & typeof globalThis;
	const check = (value: unknown, message: string) => { if (!value) { throw new Error(`Composer tab drag: ${message}`); } };
	const row = doc.querySelector<HTMLElement>('.composer-tabs')!;
	const tabs = () => [...row.querySelectorAll<HTMLButtonElement>('.composer-tab')].filter(b => !b.hidden);
	const label = (b: HTMLButtonElement) => b.textContent ?? '';
	const find = (prefix: string) => tabs().find(b => label(b).startsWith(prefix))!;
	const pointer = (target: Element, type: string, x: number, y: number) => target.dispatchEvent(new win.PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'mouse', button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }));
	const drag = (from: HTMLButtonElement, to: HTMLButtonElement, after: boolean) => {
		const a = from.getBoundingClientRect();
		const b = to.getBoundingClientRect();
		const y = a.top + a.height / 2;
		pointer(from, 'pointerdown', a.left + 4, y);
		pointer(from, 'pointermove', a.left + 20, y);
		const x = after ? b.right - 2 : b.left + 2;
		pointer(from, 'pointermove', x, y);
		check(to.classList.contains(after ? 'drop-after' : 'drop-before'), `no drop mark on ${label(to)}`);
		pointer(from, 'pointerup', x, y);
		from.click();
	};
	check(label(tabs()[0]).startsWith('Chat'), 'Chat is not first');
	const chat = tabs()[0];
	const activeBefore = row.querySelector('.composer-tab.active');
	const first = tabs()[1];
	const last = tabs().at(-1)!;
	drag(last, first, false);
	check(tabs()[0] === chat && tabs()[1] === last, `the dragged tab did not land second: ${tabs().map(label).join(' | ')}`);
	check(row.querySelector('.composer-tab.active') === activeBefore, 'the release switched tabs');
	check(!row.querySelector('.drop-before, .drop-after, .dragging'), 'marks left behind');
	const saved = JSON.parse(win.localStorage.getItem('hoverdeck.chat.composerTabOrder') ?? '[]') as string[];
	check(!saved.includes('chat') && saved.length > 0, `saved order: ${saved.join(',')}`);
	// Chat is no target: a drop over it lands before the first other tab, never in front of Chat.
	const c = chat.getBoundingClientRect();
	const moved = find('Files') ?? tabs().at(-1)!;
	const m = moved.getBoundingClientRect();
	pointer(moved, 'pointerdown', m.left + 4, m.top + 4);
	pointer(moved, 'pointermove', m.left + 30, m.top + 4);
	pointer(moved, 'pointermove', c.left + 1, m.top + 4);
	pointer(moved, 'pointerup', c.left + 1, m.top + 4);
	check(tabs()[0] === chat, 'a drop over Chat moved Chat');
	// Chat itself does not drag.
	pointer(chat, 'pointerdown', c.left + 2, c.top + 4);
	pointer(chat, 'pointermove', c.left + 60, c.top + 4);
	check(!chat.classList.contains('dragging'), 'Chat started a drag');
	pointer(chat, 'pointerup', c.left + 60, c.top + 4);
	// Escape puts the tab back.
	const order = tabs().map(label).join('|');
	const t = tabs()[1];
	const r = t.getBoundingClientRect();
	pointer(t, 'pointerdown', r.left + 4, r.top + 4);
	pointer(t, 'pointermove', r.left + 30, r.top + 4);
	pointer(t, 'pointermove', tabs().at(-1)!.getBoundingClientRect().right - 2, r.top + 4);
	doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
	const activeAtEscape = row.querySelector('.composer-tab.active');
	// The release after Escape, over the tab that was held: its click must not open that tab.
	pointer(t, 'pointerup', r.left + 4, r.top + 4);
	t.click();
	check(tabs().map(label).join('|') === order, 'Escape did not cancel the drag');
	check(row.querySelector('.composer-tab.active') === activeAtEscape, 'the release after Escape opened the held tab');
	await new Promise(resolve => setTimeout(resolve, 20));
	// The suppression ends with that release: a later click works again.
	t.click();
	check(t.classList.contains('active'), 'a click after a cancelled drag did not open the tab');
	chat.click();
}
