// A Markdown file's preview. It follows the document an editor has open (the same model, so
// what is typed shows as it is typed), or the file on disk through it.
//
// markdown-it reads CommonMark and GitHub's tables and strikethrough, with HTML allowed, as
// READMEs use it; DOMPurify then removes everything that runs or submits: scripts, event
// handlers, frames, forms, `style` attributes. Pictures: a relative one is the folder's file,
// through `hoverdeck-file:`; an https one is loaded as VS Code's preview loads it; any other
// scheme is dropped. Links never navigate the window: a page address opens a browser tab, a
// relative one the file, `#heading` scrolls.
import DOMPurify from 'dompurify';
import MarkdownIt from 'markdown-it';
import { Doc, openDoc, releaseDoc } from '../editor/documents';
import { editorFont } from '../editor/editorPanel';
import { highlightCode } from '../editor/monaco';
import { openLink, openPath, resolveRelative } from './kinds';
import type { Viewer, ViewerHost } from './viewerPanel';

function slug(text: string): string {
	return text
		.trim()
		.toLowerCase()
		.replace(/[^\p{L}\p{N}\s-]/gu, '')
		.replace(/\s+/g, '-');
}

function createRenderer(): InstanceType<typeof MarkdownIt> {
	const md = new MarkdownIt({ html: true, linkify: true, typographer: false });
	// Ids on headings, as GitHub writes them, so `#section` links land.
	md.core.ruler.push('heading_ids', (state) => {
		const seen = new Map<string, number>();
		for (let i = 0; i < state.tokens.length; i++) {
			const token = state.tokens[i]!;
			if (token.type !== 'heading_open') {
				continue;
			}
			const base = slug(state.tokens[i + 1]?.content ?? '') || 'section';
			const count = seen.get(base) ?? 0;
			seen.set(base, count + 1);
			token.attrSet('id', count ? `${base}-${count}` : base);
		}
	});
	// A fenced block keeps its language for the highlighter, which colours it after the sanitizer.
	md.renderer.rules.fence = (tokens, index) => {
		const token = tokens[index]!;
		const language = token.info.trim().split(/\s+/)[0] ?? '';
		return `<pre class="md-code"${language ? ` data-lang="${md.utils.escapeHtml(language)}"` : ''}><code>${md.utils.escapeHtml(token.content)}</code></pre>\n`;
	};
	return md;
}

const forbiddenTags = ['style', 'script', 'iframe', 'frame', 'object', 'embed', 'form', 'input', 'button', 'textarea', 'select', 'option', 'link', 'meta', 'base', 'template', 'svg', 'math'];

function sanitize(html: string): DocumentFragment {
	const purify = DOMPurify(window);
	purify.addHook('afterSanitizeAttributes', (node) => {
		if (node.tagName === 'IMG' || node.tagName === 'SOURCE' || node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
			const src = node.getAttribute('src');
			node.removeAttribute('srcset');
			if (src && !/^(https:|data:image\/)/i.test(src)) {
				node.removeAttribute('src');
				if (!/^[a-z][a-z0-9+.-]*:/i.test(src)) {
					node.setAttribute('data-local-src', src);
				}
			}
		}
		if (node.tagName === 'A' && node.getAttribute('href')) {
			node.setAttribute('data-href', node.getAttribute('href')!);
			node.setAttribute('href', '#');
		}
	});
	return purify.sanitize(html, { FORBID_TAGS: forbiddenTags, FORBID_ATTR: ['style', 'srcset'], RETURN_DOM_FRAGMENT: true });
}

export async function createMarkdownViewer(host: ViewerHost): Promise<Viewer> {
	const element = document.createElement('div');
	element.className = 'markdown-viewer';
	element.tabIndex = 0;
	const body = document.createElement('article');
	body.className = 'markdown-body';
	body.style.setProperty('--md-code-font', editorFont.family);
	element.append(body);
	const md = createRenderer();

	const opened = await openDoc(host.path);
	if (!(opened instanceof Doc)) {
		host.showMessage(opened.error);
		return { element, dispose: () => {} };
	}
	const doc = opened;
	let timer = 0;
	let generation = 0;

	const render = async (): Promise<void> => {
		const mine = ++generation;
		const fragment = sanitize(md.render(doc.model.getValue()));
		// Task list items, as GitHub draws them.
		for (const item of fragment.querySelectorAll('li')) {
			const first = item.firstChild;
			const text = first?.nodeType === Node.TEXT_NODE ? first : first?.firstChild?.nodeType === Node.TEXT_NODE && first.nodeName === 'P' ? first.firstChild : undefined;
			const match = text?.textContent ? /^\[([ xX])\]\s/.exec(text.textContent) : null;
			if (text && match) {
				text.textContent = text.textContent!.slice(match[0].length);
				const box = document.createElement('span');
				box.className = `md-task codicon codicon-${match[1] === ' ' ? 'circle-large-outline' : 'pass-filled'}`;
				box.setAttribute('aria-label', match[1] === ' ' ? 'Not done' : 'Done');
				item.classList.add('md-task-item');
				item.prepend(box);
			}
		}
		const pictures = [...fragment.querySelectorAll<HTMLElement>('[data-local-src]')];
		const blocks = [...fragment.querySelectorAll<HTMLElement>('pre.md-code[data-lang]')];
		body.replaceChildren(fragment);
		host.setStatus([{ text: `${doc.model.getLineCount().toLocaleString()} lines` }, { text: doc.dirty ? 'Unsaved changes shown' : '', title: 'The preview follows the text in the editor' }]);
		for (const picture of pictures) {
			const raw = picture.getAttribute('data-local-src') ?? '';
			let target: string | undefined;
			try {
				target = resolveRelative(host.path, decodeURI(raw.split(/[?#]/)[0] ?? ''));
			} catch {
				target = undefined;
			}
			const url = target ? await window.hoverdeck.workspace.fileUrl(target) : undefined;
			if (mine !== generation) {
				return;
			}
			if (url) {
				picture.setAttribute('src', url);
			} else {
				picture.classList.add('md-missing');
				picture.title = `${raw} is not in the open folder`;
			}
		}
		for (const block of blocks) {
			const code = block.textContent ?? '';
			const lines = await highlightCode(code.endsWith('\n') ? code.slice(0, -1) : code, block.dataset.lang ?? '');
			if (mine !== generation) {
				return;
			}
			if (!lines) {
				continue;
			}
			const out = document.createElement('code');
			lines.forEach((line, index) => {
				for (const run of line) {
					const span = document.createElement('span');
					span.textContent = run.text;
					if (run.color) {
						span.style.color = run.color;
					}
					if (run.fontStyle & 1) {
						span.style.fontStyle = 'italic';
					}
					if (run.fontStyle & 2) {
						span.style.fontWeight = 'bold';
					}
					out.append(span);
				}
				if (index < lines.length - 1) {
					out.append('\n');
				}
			});
			block.replaceChildren(out);
		}
	};
	const schedule = (): void => {
		clearTimeout(timer);
		timer = window.setTimeout(() => void render(), 120);
	};
	const contentListener = doc.model.onDidChangeContent(schedule);
	const scheme = window.matchMedia('(prefers-color-scheme: dark)');
	scheme.addEventListener('change', schedule);

	body.addEventListener('click', (event) => {
		const link = (event.target as HTMLElement).closest<HTMLElement>('a[data-href]');
		if (!link) {
			return;
		}
		event.preventDefault();
		const href = link.dataset.href ?? '';
		if (href.startsWith('#')) {
			const id = decodeURIComponent(href.slice(1));
			body.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'start' });
		} else if (/^https?:/i.test(href)) {
			openLink(href);
		} else if (!/^[a-z][a-z0-9+.-]*:/i.test(href)) {
			let target: string | undefined;
			try {
				target = resolveRelative(host.path, decodeURI(href.split('#')[0] ?? ''));
			} catch {
				target = undefined;
			}
			if (target) {
				openPath(target);
			}
		}
	});

	await render();
	return {
		element,
		focus: () => element.focus({ preventScroll: true }),
		docs: () => [doc],
		dispose: () => {
			generation++;
			clearTimeout(timer);
			contentListener.dispose();
			scheme.removeEventListener('change', schedule);
			releaseDoc(doc);
		},
	};
}
