// The page of an empty tab: the New Tab box (addressBox.ts) in the middle of the panel, in place of
// a white about:blank. It is HTML of the workbench, so the tab's own view stays hidden while it shows
// (browserPanel.ts `measure`); what is chosen opens in this same tab.
import { createAddressBox, type AddressBox } from './addressBox';
import { focusField } from './keyboard';
import type { Candidate } from '../../shared/launcherSuggest';

export interface StartPageHost {
	candidates(): Candidate[];
	/** Opens an address or a search in this tab; answers why not. */
	go(input: string): Promise<string | undefined>;
	switchTo(id: string): void;
}

export class StartPage {
	readonly element = document.createElement('div');
	private readonly box: AddressBox;
	private readonly note = document.createElement('p');

	constructor(host: StartPageHost) {
		this.element.className = 'start-page';
		this.element.hidden = true;
		this.box = createAddressBox({
			candidates: () => host.candidates(),
			open: (input) => void host.go(input).then((error) => this.say(error)),
			switchTo: (id) => host.switchTo(id),
		}, {
			inputClass: 'start-input',
			// The tab stays, so Escape only empties the field.
			escape: () => this.box.clear(),
		});
		this.note.className = 'start-note';
		this.note.setAttribute('role', 'alert');
		this.note.hidden = true;
		const box = document.createElement('div');
		box.className = 'start-box';
		box.append(this.box.field, this.note, this.box.list);
		this.element.append(box);
		this.box.input.addEventListener('focus', () => this.box.refresh());
		this.box.input.addEventListener('input', () => this.say(undefined));
		// A press beside the box keeps the caret in the field: there is nothing else to press here.
		this.element.addEventListener('mousedown', (event) => {
			if (event.target === this.element) {
				event.preventDefault();
				this.focus();
			}
		});
	}

	get shown(): boolean {
		return !this.element.hidden;
	}

	show(shown: boolean): void {
		if (shown === this.shown) {
			return;
		}
		this.element.hidden = !shown;
		if (shown) {
			this.box.refresh();
		} else {
			this.say(undefined);
			this.box.clear();
		}
	}

	focus(): void {
		focusField(this.box.input);
	}

	private say(error: string | undefined): void {
		this.note.hidden = !error;
		this.note.textContent = error ?? '';
	}
}
