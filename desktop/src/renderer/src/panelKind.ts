// What a panel of the workbench is, by its id: for the sidebar's rows and the title bar's address.
import { browserPanel } from './browserPanel';
import { terminalPanel } from './terminalPanel';

export type PanelKind = 'web' | 'file' | 'terminal' | 'other';

export function panelKind(panelId: string): PanelKind {
	if (panelId.startsWith('file:') || panelId.startsWith('view:')) {
		return 'file';
	}
	if (browserPanel(panelId)) {
		return 'web';
	}
	if (terminalPanel(panelId)) {
		return 'terminal';
	}
	return 'other';
}

/** The path a file panel shows, relative to its project. */
export function panelPath(panelId: string): string {
	return panelId.slice(panelId.indexOf(':') + 1);
}
