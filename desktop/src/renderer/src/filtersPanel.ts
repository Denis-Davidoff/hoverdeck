// "My Filters": the user's own page filters in a tab — what was hidden by pointing at it, where,
// and whether it still does anything. Each can be switched off, edited in place or removed, and
// the open pages follow at once. The whole list is also a text, one filter a line in uBlock
// Origin's syntax, for editing by hand, pasting a list in or carrying it elsewhere.
//
// Rows are kept by filter and refilled, never rebuilt under a press or a caret (rule #365 of
// the root CLAUDE.md).
import type { DockviewPanelApi, GroupPanelPartInitParameters, IContentRenderer } from 'dockview-core';
import { filterLine, normalizeDraft, plainSelector, parseBody, ublockLine, whereMatches, type PageFilter } from '../../shared/pageFilters';
import { codicon } from './iconTab';

export const filtersPanelId = 'filters';

let opener: () => void = () => undefined;
/** How the tab is opened is the workbench's (main.ts); who asks need not know it. */
export function setFiltersOpener(open: () => void): void {
	opener = open;
}
export function openFilters(): void {
	opener();
}

function button(icon: string, label: string, run: () => void, text = ''): HTMLButtonElement {
	const el = document.createElement('button');
	el.type = 'button';
	el.className = text ? 'filters-button' : 'filters-icon';
	el.title = label;
	el.setAttribute('aria-label', text || label);
	el.append(codicon(icon));
	if (text) el.append(` ${text}`);
	el.addEventListener('click', run);
	return el;
}

/** What is wrong with a filter as typed, in words; the selector is asked of the browser itself. */
function problemOf(where: string, body: string): string | undefined {
	const action = parseBody(body);
	if (!action) return 'This filter cannot be read.';
	const css = plainSelector(action);
	if (css !== undefined) {
		try {
			document.createDocumentFragment().querySelector(css);
		} catch {
			return 'This is not a CSS selector.';
		}
	}
	if (!normalizeDraft({ where, body: '.x' })) return 'Where: a site, an address, or a pattern with *.';
	return normalizeDraft({ where, body }) ? undefined : 'This filter would hide the whole page.';
}

function usedText(filter: PageFilter): string {
	if (!filter.usedAt) return 'Not seen at work yet';
	const days = Math.floor((Date.now() - filter.usedAt) / 86_400_000);
	return days < 1 ? 'Worked today' : days < 2 ? 'Worked yesterday' : `Last worked ${days} days ago`;
}

class FilterRow {
	readonly element = document.createElement('div');
	private readonly on = document.createElement('input');
	private readonly where = document.createElement('input');
	private readonly body = document.createElement('input');
	private readonly note = document.createElement('div');
	private problem: string | undefined;

	constructor(public filter: PageFilter) {
		this.element.className = 'filter-row';
		this.element.dataset.id = filter.id;
		this.on.type = 'checkbox';
		this.on.setAttribute('aria-label', 'Filter is on');
		this.on.addEventListener('change', () => void this.save());
		for (const [field, name, label] of [[this.where, 'filter-where', 'Where'], [this.body, 'filter-body', 'Filter']] as const) {
			field.type = 'text';
			field.className = `filter-field ${name}`;
			field.spellcheck = false;
			field.setAttribute('aria-label', label);
			field.addEventListener('change', () => void this.save());
			field.addEventListener('keydown', (event) => {
				if (event.isComposing) return;
				if (event.key === 'Enter') field.blur();
				if (event.key === 'Escape') {
					event.stopPropagation();
					this.problem = undefined;
					this.fill(this.filter, true);
				}
			});
		}
		this.note.className = 'filter-note';
		const fields = document.createElement('div');
		fields.className = 'filter-fields';
		fields.append(this.where, this.body);
		const main = document.createElement('div');
		main.className = 'filter-main';
		main.append(fields, this.note);
		this.element.append(this.on, main, button('trash', 'Remove this filter', () => void window.hoverdeck.adblock.removeFilters([this.filter.id])));
		this.fill(filter);
	}

	fill(filter: PageFilter, force = false): void {
		this.filter = filter;
		this.on.checked = filter.enabled;
		this.element.classList.toggle('off', !filter.enabled);
		if (!this.problem) {
			for (const [field, value] of [[this.where, filter.where], [this.body, filter.body]] as const) {
				if ((force || document.activeElement !== field) && field.value !== value) field.value = value;
				field.title = value;
			}
		}
		this.element.classList.toggle('bad', !!this.problem);
		const text = this.problem ?? [filter.note, usedText(filter)].filter(Boolean).join(' · ');
		if (this.note.textContent !== text) this.note.textContent = text;
	}

	private async save(): Promise<void> {
		const where = this.where.value;
		const body = this.body.value;
		const draft = { where, body, enabled: this.on.checked };
		this.problem = problemOf(where, body);
		if (!this.problem) {
			this.problem = await window.hoverdeck.adblock.saveFilter(this.filter.id, draft).catch(() => 'The filter could not be saved.');
		}
		// The host's own spelling comes back with the change; a refusal stays to be corrected.
		this.fill(this.filter);
	}
}

export class FiltersPanel implements IContentRenderer {
	readonly element = document.createElement('div');
	private readonly summary = document.createElement('div');
	private readonly list = document.createElement('div');
	private readonly empty = document.createElement('div');
	private readonly search = document.createElement('input');
	private readonly textView = document.createElement('div');
	private readonly text = document.createElement('textarea');
	private readonly textStatus = document.createElement('div');
	private readonly add = document.createElement('form');
	private readonly rows = new Map<string, FilterRow>();
	private toText!: HTMLButtonElement;
	private filters: PageFilter[] = [];
	/** The filters the text was written from, while it is open. */
	private known: string[] | undefined;
	private generation = 0;
	private api: DockviewPanelApi | undefined;
	private readonly cleanup: Array<() => void> = [];

	init(params: GroupPanelPartInitParameters): void {
		this.api = params.api;
		this.element.className = 'filters-panel';
		const bar = document.createElement('div');
		bar.className = 'filters-bar';
		const title = document.createElement('div');
		title.className = 'filters-title';
		title.append(codicon('eye-closed'), ' My Filters');
		this.search.type = 'search';
		this.search.className = 'filter-field filters-search';
		this.search.placeholder = 'Search, or an address to see what applies there';
		this.search.setAttribute('aria-label', 'Search filters');
		this.search.addEventListener('input', () => this.draw());
		this.toText = button('edit', 'Edit the whole list as text', () => this.setText(!this.known), 'As Text');
		bar.append(title, this.search, this.toText, button('copy', 'Copy the list for uBlock Origin, AdGuard or Brave', () => {
			window.hoverdeck.clipboard.writeText(`${this.filters.filter((f) => f.enabled).map(ublockLine).join('\n')}\n`);
			this.say(`Copied ${this.filters.filter((f) => f.enabled).length} filters.`);
		}, 'Copy for uBlock'));

		this.summary.className = 'filters-summary muted';
		this.summary.setAttribute('aria-live', 'polite');

		this.add.className = 'filters-add';
		const where = document.createElement('input');
		const body = document.createElement('input');
		where.placeholder = 'example.com, example.com/news/*, or *';
		body.placeholder = '.selector, .card:has-text(Sponsored), or ||ads.example.net^';
		for (const [field, name, label] of [[where, 'filter-where', 'Where'], [body, 'filter-body', 'Filter']] as const) {
			field.type = 'text';
			field.className = `filter-field ${name}`;
			field.spellcheck = false;
			field.setAttribute('aria-label', `New filter: ${label.toLowerCase()}`);
		}
		const submit = document.createElement('button');
		submit.className = 'filters-button';
		submit.append(codicon('add'), ' Add');
		this.add.append(where, body, submit);
		this.add.addEventListener('submit', (event) => {
			event.preventDefault();
			void (async () => {
				const problem = problemOf(where.value, body.value) ?? await window.hoverdeck.adblock.saveFilter(undefined, { where: where.value, body: body.value }).catch(() => 'The filter could not be saved.');
				this.say(problem ?? 'Added.', !!problem);
				if (!problem) body.value = '';
			})();
		});

		this.list.className = 'filters-list';
		this.empty.className = 'filters-empty muted';
		this.textView.className = 'filters-text';
		this.textView.hidden = true;
		this.text.spellcheck = false;
		this.text.setAttribute('aria-label', 'Filters as text, one a line');
		this.textStatus.className = 'filters-text-status';
		const foot = document.createElement('div');
		foot.className = 'filters-foot';
		foot.append(this.textStatus, button('discard', 'Leave the list as it was', () => this.setText(false), 'Cancel'), button('check', 'Replace the list with this text', () => void this.saveText(), 'Save'));
		this.textView.append(this.text, foot);
		this.element.append(bar, this.add, this.summary, this.list, this.empty, this.textView);

		this.cleanup.push(window.hoverdeck.adblock.onChanged((tabId) => {
			if (tabId === undefined) void this.refresh();
		}));
		// "Worked today" changes without a word: asked again when the tab comes to the front.
		const visible = params.api.onDidVisibilityChange(() => {
			if (this.api?.isVisible) void this.refresh();
		});
		this.cleanup.push(() => visible.dispose());
		void this.refresh();
	}

	private said = 0;
	private say(text: string, bad = false): void {
		clearTimeout(this.said);
		this.summary.textContent = text;
		this.summary.classList.toggle('bad', bad);
		this.said = window.setTimeout(() => {
			this.said = 0;
			this.draw();
		}, bad ? 8000 : 3000);
	}

	private async refresh(): Promise<void> {
		const generation = ++this.generation;
		const filters = await window.hoverdeck.adblock.filters().catch(() => undefined);
		if (!filters || generation !== this.generation) return;
		// By place, the newest first within one: what was just hidden is easy to find.
		const newest = new Map<string, number>();
		for (const f of filters) newest.set(f.where, Math.max(newest.get(f.where) ?? 0, f.createdAt));
		this.filters = [...filters].sort((a, b) => newest.get(b.where)! - newest.get(a.where)! || a.where.localeCompare(b.where) || b.createdAt - a.createdAt);
		this.draw();
	}

	private draw(): void {
		const query = this.search.value.trim().toLowerCase();
		const address = /^https?:\/\//.test(query) ? this.search.value.trim() : undefined;
		const shown = this.filters.filter((f) => (address ? whereMatches(f.where, address) : !query || `${f.where} ${f.body} ${f.note ?? ''}`.toLowerCase().includes(query)));
		const keep = new Set(this.filters.map((f) => f.id));
		for (const [id, row] of this.rows) {
			if (!keep.has(id)) {
				row.element.remove();
				this.rows.delete(id);
			}
		}
		const visible = new Set(shown.map((f) => f.id));
		let before: Element | null = this.list.firstElementChild;
		for (const filter of this.filters) {
			let row = this.rows.get(filter.id);
			if (row) row.fill(filter);
			else this.rows.set(filter.id, (row = new FilterRow(filter)));
			row.element.hidden = !visible.has(filter.id);
			// Moved only when out of place: moving an element takes the focus from it.
			if (row.element === before) before = before.nextElementSibling;
			else this.list.insertBefore(row.element, before);
		}
		const none = this.filters.length === 0;
		this.empty.hidden = !!this.known || shown.length > 0;
		this.empty.textContent = none ? 'Nothing here yet. Right-click anything on a page and choose “Hide Element…”, or press the shield and choose “Find Ads on This Page…”.' : 'No filter matches.';
		if (!this.said) {
			const on = this.filters.filter((f) => f.enabled).length;
			this.summary.classList.remove('bad');
			this.summary.textContent = none ? '' : `${this.filters.length} ${this.filters.length === 1 ? 'filter' : 'filters'}, ${on} on${query ? `, ${shown.length} shown` : ''}`;
		}
	}

	private setText(on: boolean): void {
		this.known = on ? this.filters.map((f) => f.id) : undefined;
		this.textView.hidden = !on;
		this.list.hidden = on;
		this.add.hidden = on;
		this.toText.setAttribute('aria-pressed', String(on));
		if (on) {
			this.text.value = this.filters.length ? `${this.filters.map(filterLine).join('\n')}\n` : '';
			this.textStatus.textContent = 'One filter a line; “!off ” before one switches it off. A list from uBlock Origin can be pasted in.';
			this.textStatus.classList.remove('bad');
			this.text.focus();
		}
		this.draw();
	}

	private async saveText(): Promise<void> {
		if (!this.known) return;
		try {
			const { count, refused, known } = await window.hoverdeck.adblock.replaceFilters(this.text.value, this.known);
			if (!refused.length) {
				this.setText(false);
				this.say(`Saved ${count} filters.`);
				return;
			}
			// What could be read is in the list; the rest stays in the text to be corrected.
			// Not every filter there is now: one the picker added meanwhile is not in the text.
			this.known = known;
			this.textStatus.textContent = `Saved ${count}. Not understood: ${refused.slice(0, 3).map((r) => `line ${r.line} (${r.text.slice(0, 40)})`).join(', ')}${refused.length > 3 ? ` and ${refused.length - 3} more` : ''}.`;
			this.textStatus.classList.add('bad');
		} catch {
			this.textStatus.textContent = 'The filters could not be saved.';
			this.textStatus.classList.add('bad');
		}
	}

	dispose(): void {
		clearTimeout(this.said);
		for (const undo of this.cleanup.splice(0)) undo();
	}
}
