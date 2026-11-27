// The chat's buttons in the window's title bar, where VS Code puts them in the chat view's own
// title: New Chat, History, All Agents, Keep Awake (lit while the computer is held awake) and
// Chat Settings. Each shows the chat first — which starts it — and then asks main to run the
// command, as VS Code's view title does (`ChatApi.command`). They go while the chat is hidden.
// In the window's top right corner, the commands (⇧⌘P) and the chat's toggle (⌥⌘B), which stay;
// the toggle's context menu puts the chat on the content's left or right.
import type { ChatTitleCommand } from '../../shared/api';
import { codicon } from './iconTab';
import { keys, openMenu } from './menu';

export interface TitleChat {
	show(shown: boolean): void;
	toggle(): void;
	readonly side: 'left' | 'right';
	setSide(side: 'left' | 'right'): void;
}

const buttons: ReadonlyArray<{ id: ChatTitleCommand; icon: string; label: string }> = [
	{ id: 'newChat', icon: 'add', label: 'New Chat' },
	{ id: 'history', icon: 'history', label: 'Chat History' },
	{ id: 'allAgents', icon: 'hubot', label: 'All Agents' },
	{ id: 'keepAwake', icon: 'coffee', label: 'Keep Awake' },
	{ id: 'settings', icon: 'gear', label: 'Chat Settings' },
];

export function installTitleActions(titlebar: HTMLElement, chat: TitleChat, showCommands: () => void): void {
	const bar = document.createElement('div');
	bar.className = 'titlebar-actions';
	bar.setAttribute('role', 'toolbar');
	bar.setAttribute('aria-label', 'Chat');
	const commands = document.createElement('div');
	commands.className = 'titlebar-chat-commands';
	const byId = new Map<ChatTitleCommand, HTMLButtonElement>();
	for (const { id, icon, label } of buttons) {
		const button = document.createElement('button');
		button.className = 'titlebar-button';
		button.dataset.command = id;
		button.title = label;
		button.setAttribute('aria-label', label);
		button.append(codicon(icon));
		button.addEventListener('click', () => {
			chat.show(true);
			window.hoverdeck.chat.command(id);
		});
		byId.set(id, button);
		commands.append(button);
	}
	const separator = document.createElement('div');
	separator.className = 'titlebar-separator';
	// The application's commands, apart from the chat's own settings (the gear beside it).
	const commandsButton = document.createElement('button');
	commandsButton.className = 'titlebar-button titlebar-commands';
	commandsButton.title = `Commands and Settings (${keys('⇧⌘P', 'Ctrl+Shift+P')})`;
	commandsButton.setAttribute('aria-label', 'Commands and Settings');
	commandsButton.append(codicon('settings'));
	commandsButton.addEventListener('click', () => showCommands());
	const toggle = document.createElement('button');
	toggle.className = 'titlebar-button titlebar-toggle-chat';
	toggle.title = `Toggle Chat (${keys('⌥⌘B', 'Ctrl+Alt+B')})`;
	toggle.setAttribute('aria-label', 'Toggle Chat');
	const icon = codicon('layout-sidebar-right');
	toggle.append(icon);
	toggle.addEventListener('click', () => chat.toggle());
	toggle.addEventListener('contextmenu', (event) => {
		event.preventDefault();
		openMenu({ x: event.clientX, y: event.clientY }, [
			{ label: 'Chat on the Left', icon: 'layout-sidebar-left', checked: chat.side === 'left', run: () => chat.setSide('left') },
			{ label: 'Chat on the Right', icon: 'layout-sidebar-right', checked: chat.side === 'right', run: () => chat.setSide('right') },
		], 'Chat position');
	});
	const pressed = (): void => {
		toggle.setAttribute('aria-pressed', String(!document.body.classList.contains('chat-hidden')));
		const left = document.body.classList.contains('chat-left');
		icon.classList.toggle('codicon-layout-sidebar-left', left);
		icon.classList.toggle('codicon-layout-sidebar-right', !left);
	};
	pressed();
	new MutationObserver(pressed).observe(document.body, { attributes: true, attributeFilter: ['class'] });
	bar.append(commands, separator, commandsButton, toggle);
	titlebar.append(bar);
	window.hoverdeck.chat.onAction((action) => {
		if (action.kind === 'context' && action.key === 'keepAwakeActive') {
			const cup = byId.get('keepAwake')!;
			cup.classList.toggle('active', action.value);
			cup.title = action.value ? 'Keep Awake: on' : 'Keep Awake';
			cup.setAttribute('aria-label', cup.title);
		}
	});
}
