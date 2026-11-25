// An icon for a file or folder: a codicon by kind, tinted by the file's language. The
// extension reads the editor's file icon theme; this application has no editor to read one
// from, so it carries a small table of its own.

const code = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'py', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'h', 'cc', 'cpp', 'hpp', 'cs', 'rb', 'php', 'lua', 'dart', 'scala', 'sh', 'zsh', 'bash', 'fish', 'ps1', 'sql', 'vue', 'svelte', 'html', 'htm', 'css', 'scss', 'less', 'xml', 'yaml', 'yml', 'toml', 'ini']);
const media = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif', 'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm', 'mov']);
const archive = new Set(['zip', 'tar', 'gz', 'tgz', 'bz2', 'xz', '7z', 'rar', 'vsix']);

/** The tint, a class of `.file-icon`: what VS Code's Seti theme gives the language. */
const tints: Record<string, string> = {
	ts: 'blue', tsx: 'blue', mts: 'blue', cts: 'blue', js: 'yellow', jsx: 'yellow', mjs: 'yellow', cjs: 'yellow',
	json: 'yellow', md: 'sky', py: 'blue', go: 'sky', rs: 'orange', java: 'red', kt: 'orange', swift: 'orange',
	c: 'blue', h: 'purple', cpp: 'blue', cs: 'green', rb: 'red', php: 'purple', sh: 'green', zsh: 'green', bash: 'green',
	html: 'orange', htm: 'orange', css: 'blue', scss: 'pink', less: 'blue', vue: 'green', svelte: 'red', sql: 'pink',
	yaml: 'purple', yml: 'purple', toml: 'grey', xml: 'orange', svg: 'yellow', pdf: 'red',
};

export function extensionOf(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function fileIcon(name: string, kind: 'file' | 'dir', expanded = false): { icon: string; tint?: string } {
	if (kind === 'dir') {
		return { icon: expanded ? 'folder-opened' : 'folder' };
	}
	const lower = name.toLowerCase();
	if (lower === 'package.json' || lower === 'package-lock.json') {
		return { icon: 'package', tint: 'red' };
	}
	if (lower.startsWith('.env') || lower.endsWith('.lock') || lower === 'license' || lower.startsWith('license.')) {
		return { icon: lower.startsWith('license') ? 'law' : 'lock', tint: 'grey' };
	}
	if (lower.startsWith('.git')) {
		return { icon: 'source-control', tint: 'orange' };
	}
	if (lower === 'dockerfile' || lower.endsWith('.dockerfile')) {
		return { icon: 'server-environment', tint: 'blue' };
	}
	const ext = extensionOf(name);
	const tint = tints[ext];
	if (ext === 'md' || ext === 'markdown') {
		return { icon: 'markdown', tint: 'sky' };
	}
	if (ext === 'json' || ext === 'jsonc') {
		return { icon: 'json', tint: 'yellow' };
	}
	if (ext === 'pdf') {
		return { icon: 'file-pdf', tint };
	}
	if (media.has(ext)) {
		return { icon: 'file-media', tint: tint ?? 'purple' };
	}
	if (archive.has(ext)) {
		return { icon: 'file-zip', tint: 'grey' };
	}
	if (code.has(ext)) {
		return { icon: 'file-code', tint };
	}
	return { icon: 'file' };
}
