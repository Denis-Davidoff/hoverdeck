/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

/*
 * The page scripts are JavaScript inside String.raw template literals, so the
 * typecheck never reads them: a name declared twice, or a stray backtick,
 * compiles cleanly and the script then fails to load in every page — every
 * suggestion, capture and browser_sign_in step silently gone. Read as text
 * (the modules import each other, which `npm test` cannot load), each script
 * has its interpolations replaced by a string and must parse.
 */
function templateBodies(file: string): string[] {
	const source = readFileSync(`src/logins/${file}`, 'utf8');
	const bodies: string[] = [];
	// Only a page script — a template in code that opens an arrow IIFE — never
	// the words in a comment that name it, nor a small template such as a name. A plain template is cooked (its escapes
	// processed) the way the page receives it; String.raw is taken as written.
	for (const match of source.matchAll(/(?:return|=)\s+(String\.raw)?`(?=\(\(\) => \{)/g)) {
		const start = match.index + match[0].length;
		const end = source.indexOf('`', start);
		assert.ok(end > start, `${file}: an unclosed template`);
		const body = source.slice(start, end).replace(/\$\{[^}]*\}/g, '"x"');
		bodies.push(match[1] ? body : new Function(`return \`${body}\`;`)() as string);
	}
	return bodies;
}

for (const file of ['loginFormScript.ts', 'loginSuggestScript.ts', 'passkeyGate.ts']) {
	test(`${file}: every page script parses`, () => {
		const bodies = templateBodies(file);
		assert.ok(bodies.length > 0, `${file}: no page script found`);
		for (const body of bodies) {
			assert.doesNotThrow(() => new Function(body), `${file}: the page script does not parse`);
		}
	});
}
