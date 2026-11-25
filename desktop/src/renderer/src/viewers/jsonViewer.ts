// A JSON file as a tree. It follows the document an editor has open, like the Markdown
// preview, and reads with jsonc-parser, so comments and trailing commas (tsconfig.json,
// settings.json) are fine and an error leaves the rest readable. Children are built when a
// node is opened, a long array a hundred at a time.
import { parseTree, printParseErrorCode, type Node as JsonNode, type ParseError } from 'jsonc-parser';
import { Doc, openDoc, releaseDoc } from '../editor/documents';
import { codicon } from '../iconTab';
import { openMenu } from '../menu';
import type { Viewer, ViewerHost } from './viewerPanel';

const chunk = 100;

function pathOf(node: JsonNode): string {
	const parts: string[] = [];
	let current: JsonNode | undefined = node;
	while (current?.parent) {
		const parent: JsonNode = current.parent;
		if (parent.type === 'property') {
			const key = String(parent.children?.[0]?.value ?? '');
			parts.unshift(/^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`);
			current = parent.parent;
		} else if (parent.type === 'array') {
			parts.unshift(`[${parent.children?.indexOf(current) ?? 0}]`);
			current = parent;
		} else {
			current = parent;
		}
	}
	return `$${parts.join('')}`;
}

function valueOf(node: JsonNode): unknown {
	switch (node.type) {
		case 'object':
			return Object.fromEntries((node.children ?? []).map((p) => [String(p.children?.[0]?.value ?? ''), p.children?.[1] ? valueOf(p.children[1]) : null]));
		case 'array':
			return (node.children ?? []).map(valueOf);
		default:
			return node.value;
	}
}

export async function createJsonViewer(host: ViewerHost): Promise<Viewer> {
	const element = document.createElement('div');
	element.className = 'json-viewer';
	element.tabIndex = 0;
	element.setAttribute('role', 'tree');
	const opened = await openDoc(host.path);
	if (!(opened instanceof Doc)) {
		host.showMessage(opened.error);
		return { element, dispose: () => {} };
	}
	const doc = opened;
	/** Paths opened by the user, kept across a reparse. */
	const expanded = new Set<string>(['$']);
	let timer = 0;

	const row = (label: string | undefined, node: JsonNode, depth: number): HTMLElement => {
		const line = document.createElement('div');
		line.className = 'json-row';
		line.setAttribute('role', 'treeitem');
		line.tabIndex = -1;
		line.style.paddingLeft = `${8 + depth * 16}px`;
		const container = node.type === 'object' || node.type === 'array';
		const path = pathOf(node);
		const twisty = codicon(container ? (expanded.has(path) ? 'chevron-down' : 'chevron-right') : 'blank', 'json-twisty');
		line.append(twisty);
		if (label !== undefined) {
			const key = document.createElement('span');
			key.className = 'json-key';
			key.textContent = label;
			line.append(key, ': ');
		}
		const value = document.createElement('span');
		if (container) {
			const count = node.children?.length ?? 0;
			value.className = 'json-summary';
			value.textContent = node.type === 'object' ? `{ ${count} ${count === 1 ? 'key' : 'keys'} }` : `[ ${count} ${count === 1 ? 'item' : 'items'} ]`;
			line.setAttribute('aria-expanded', String(expanded.has(path)));
		} else {
			value.className = `json-value json-${node.type}`;
			const text = node.type === 'string' ? JSON.stringify(node.value) : String(node.value);
			value.textContent = text.length > 400 ? `${text.slice(0, 400)}…` : text;
			if (text.length > 400) {
				value.title = text.slice(0, 4000);
			}
		}
		line.append(value);
		const children = document.createElement('div');
		children.className = 'json-children';
		const wrapper = document.createElement('div');
		wrapper.append(line, children);
		const fill = (): void => {
			children.replaceChildren();
			const items = node.children ?? [];
			const show = (from: number): void => {
				for (let index = from; index < Math.min(items.length, from + chunk); index++) {
					const item = items[index]!;
					if (node.type === 'object') {
						const keyNode = item.children?.[0];
						const valueNode = item.children?.[1];
						if (keyNode && valueNode) {
							children.append(row(String(keyNode.value), valueNode, depth + 1));
						}
					} else {
						children.append(row(String(index), item, depth + 1));
					}
				}
				if (from + chunk < items.length) {
					const more = document.createElement('button');
					more.className = 'json-more';
					more.style.marginLeft = `${24 + (depth + 1) * 16}px`;
					more.textContent = `Show ${Math.min(chunk, items.length - from - chunk)} more of ${items.length - from - chunk}`;
					more.addEventListener('click', () => {
						more.remove();
						show(from + chunk);
					});
					children.append(more);
				}
			};
			show(0);
		};
		if (container && expanded.has(path)) {
			fill();
		}
		const toggle = (): void => {
			if (!container) {
				return;
			}
			if (expanded.has(path)) {
				expanded.delete(path);
				children.replaceChildren();
			} else {
				expanded.add(path);
				fill();
			}
			twisty.className = `codicon codicon-${expanded.has(path) ? 'chevron-down' : 'chevron-right'} json-twisty`;
			line.setAttribute('aria-expanded', String(expanded.has(path)));
		};
		line.addEventListener('click', () => {
			line.focus();
			toggle();
		});
		line.addEventListener('keydown', (event) => {
			if (event.key === 'Enter' || event.key === ' ' || (event.key === 'ArrowRight' && container && !expanded.has(path)) || (event.key === 'ArrowLeft' && container && expanded.has(path))) {
				event.preventDefault();
				toggle();
			}
		});
		line.addEventListener('contextmenu', (event) => {
			event.preventDefault();
			openMenu({ x: event.clientX, y: event.clientY }, [
				{ label: 'Copy Value', run: () => window.hoverdeck.clipboard.writeText(container ? JSON.stringify(valueOf(node), null, 2) : node.type === 'string' ? String(node.value) : String(node.value)) },
				{ label: 'Copy Path', run: () => window.hoverdeck.clipboard.writeText(path) },
				...(label !== undefined ? [{ label: 'Copy Key', run: () => window.hoverdeck.clipboard.writeText(label) }] : []),
			], 'JSON node');
		});
		return wrapper;
	};

	const render = (): void => {
		const errors: ParseError[] = [];
		const text = doc.model.getValue();
		const tree = parseTree(text, errors, { allowTrailingComma: true, disallowComments: false });
		element.replaceChildren(tree ? row(undefined, tree, 0) : document.createTextNode(''));
		if (errors.length) {
			const first = errors[0]!;
			const at = doc.model.getPositionAt(first.offset);
			host.showBar(`${errors.length === 1 ? 'An error' : `${errors.length} errors`} in the JSON: ${printParseErrorCode(first.error)} at line ${at.lineNumber}, column ${at.column}. The tree shows what could be read.`, 'warning');
		} else {
			host.hideBar();
		}
		host.setStatus([{ text: tree ? (tree.type === 'array' ? `Array of ${tree.children?.length ?? 0}` : tree.type === 'object' ? `Object of ${tree.children?.length ?? 0} keys` : tree.type) : 'Empty' }]);
	};
	const schedule = (): void => {
		clearTimeout(timer);
		timer = window.setTimeout(render, 150);
	};
	const contentListener = doc.model.onDidChangeContent(schedule);
	element.addEventListener('keydown', (event) => {
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
			return;
		}
		const rows = [...element.querySelectorAll<HTMLElement>('.json-row')];
		const index = rows.indexOf(document.activeElement as HTMLElement);
		const next = rows[Math.max(0, Math.min(rows.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))];
		if (next) {
			event.preventDefault();
			next.focus();
		}
	});
	render();
	return {
		element,
		focus: () => (element.querySelector<HTMLElement>('.json-row') ?? element).focus({ preventScroll: true }),
		docs: () => [doc],
		actions: () => [
			{ label: 'Expand All', run: () => {
				const walk = (node: JsonNode | undefined): void => {
					if (node && (node.type === 'object' || node.type === 'array')) {
						expanded.add(pathOf(node));
						for (const child of node.children ?? []) {
							walk(node.type === 'object' ? child.children?.[1] : child);
						}
					}
				};
				walk(parseTree(doc.model.getValue(), [], { allowTrailingComma: true }));
				render();
			} },
			{ label: 'Collapse All', run: () => {
				expanded.clear();
				expanded.add('$');
				render();
			} },
		],
		dispose: () => {
			clearTimeout(timer);
			contentListener.dispose();
			releaseDoc(doc);
		},
	};
}
