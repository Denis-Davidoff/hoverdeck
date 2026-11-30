// A QuickPick label as VS Code draws it, for the chat's questions (palette.ts `askQuestion`):
// the extension writes `$(account) name`, `$(add) Save the login…`. A leaf, under `npm test`.

/**
 * A QuickPick label as VS Code draws it: a leading `$(name)` is the row's icon, and any other
 * `$(name)` is drawn in the text. Only codicon names are read; everything else stays text.
 */
export function quickPickLabel(label: string): { icon?: string; parts: Array<string | { codicon: string }> } {
	const pattern = /\$\(([a-z0-9-]+)(?:~spin)?\)/g;
	let rest = label;
	let icon: string | undefined;
	const leading = /^\s*\$\(([a-z0-9-]+)(?:~spin)?\)\s*/.exec(rest);
	if (leading) {
		icon = leading[1];
		rest = rest.slice(leading[0].length);
	}
	const parts: Array<string | { codicon: string }> = [];
	let at = 0;
	for (const match of rest.matchAll(pattern)) {
		if (match.index > at) {
			parts.push(rest.slice(at, match.index));
		}
		parts.push({ codicon: match[1] });
		at = match.index + match[0].length;
	}
	if (at < rest.length) {
		parts.push(rest.slice(at));
	}
	return icon ? { icon, parts } : { parts };
}
