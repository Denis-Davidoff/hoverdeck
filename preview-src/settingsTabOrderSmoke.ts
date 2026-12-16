/**
 * Chat Settings' tabs reordered in the built chat: a native drag puts a tab before
 * another, Alt+↓ moves the focused one, the order is kept per device and comes
 * back when the settings are opened again.
 */
export async function checkSettingsTabOrder(frame: HTMLIFrameElement): Promise<void> {
	const doc = frame.contentDocument!;
	// The frame's own constructors: events built from the parent's would not be the chat's realm.
	const win = frame.contentWindow! as unknown as typeof globalThis;
	const key = 'hoverdeck.chat.settingsTabOrder';
	const check = (condition: unknown, detail: string) => {
		if (!condition) { throw new Error('Settings tab order: ' + detail); }
	};
	const wait = () => new Promise(resolve => setTimeout(resolve, 60));
	const open = async () => { win.postMessage({ type: 'openSettings' }, location.origin); await wait(); };
	const list = () => doc.querySelector<HTMLElement>('.feature-settings-tabs')!;
	const ids = () => [...list().children].filter(child => !(child as HTMLElement).hidden).map(child => child.id);
	const tabById = (id: string) => doc.getElementById(id) as HTMLButtonElement;
	const saved = win.localStorage.getItem(key);
	win.localStorage.removeItem(key);
	try {
		await open();
		check(list(), 'the settings did not open');
		const before = ids();
		check(before[0] === 'feature-ai-tab' && before[1] === 'video-quality-tab', 'default order changed: ' + before.join(','));
		check(tabById('feature-ai-tab').draggable, 'tabs are not draggable');

		// Drag the first tab below the second one's middle.
		const source = tabById('feature-ai-tab');
		const target = tabById('video-quality-tab');
		const data = new win.DataTransfer();
		const at = target.getBoundingClientRect();
		const fire = (node: Element, type: string, y: number) => node.dispatchEvent(new win.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: at.left + 5, clientY: y }));
		fire(source, 'dragstart', 0);
		fire(target, 'dragover', at.bottom - 2);
		check(target.classList.contains('drop-after'), 'no drop line after the target');
		fire(target, 'drop', at.bottom - 2);
		fire(source, 'dragend', 0);
		await wait();
		check(ids()[0] === 'video-quality-tab' && ids()[1] === 'feature-ai-tab', 'the drop did not move the tab: ' + ids().join(','));
		check(!list().querySelector('.drop-before, .drop-after, .dragging'), 'drag marks were left behind');
		const stored = JSON.parse(win.localStorage.getItem(key) ?? '[]') as string[];
		check(stored[0] === 'video' && stored[1] === 'ai', 'the order was not stored: ' + JSON.stringify(stored));

		// Plain ↓ walks the tabs in the order on screen. Checked while that order differs from the
		// default: from Video, the default order would go on to Temporary files or Appearance.
		tabById('video-quality-tab').focus();
		tabById('video-quality-tab').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
		check(doc.activeElement === tabById('feature-ai-tab'), 'arrow navigation does not follow the order on screen');

		// Alt+↓ on the focused tab moves it down one.
		const video = tabById('video-quality-tab');
		video.focus();
		video.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', altKey: true, bubbles: true, cancelable: true }));
		check(ids()[0] === 'feature-ai-tab' && ids()[1] === 'video-quality-tab', 'Alt+↓ did not move the tab: ' + ids().join(','));
		check(doc.activeElement === video, 'the moved tab lost focus');

		// Put video first again and reopen: the stored order comes back.
		video.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true, cancelable: true }));
		await open();
		check(ids()[0] === 'video-quality-tab', 'the order did not survive reopening: ' + ids().join(','));
	} finally {
		if (saved === null) { win.localStorage.removeItem(key); } else { win.localStorage.setItem(key, saved); }
		doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		doc.querySelector<HTMLElement>('.feature-settings')?.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	}
}
