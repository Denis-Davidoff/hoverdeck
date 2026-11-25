// dockview-core 8 ships its stylesheet only inside the UMD bundle, where it is injected
// as an inline <style> element at load time. The application's renderer has a CSP
// without 'unsafe-inline', so the stylesheet is taken out of that bundle here and
// written as a plain .css file the renderer imports.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const bundle = join(dirname(require.resolve('dockview-core/package.json')), 'dist', 'dockview-core.js');
const source = readFileSync(bundle, 'utf8');

const region = source.indexOf('cssinject:');
if (region < 0) {
	throw new Error(`dockview-core: no cssinject region in ${bundle}; its packaging changed`);
}
const match = /\.textContent\s*=\s*("(?:[^"\\]|\\.)*")/.exec(source.slice(region));
if (!match) {
	throw new Error(`dockview-core: the stylesheet string was not found in ${bundle}`);
}
const css = JSON.parse(match[1]);
if (!css.includes('.dv-tab')) {
	throw new Error('dockview-core: the extracted text does not look like its stylesheet');
}

const out = join(root, 'src', 'renderer', 'src', 'vendor', 'dockview.css');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `/* Extracted from dockview-core's UMD bundle by scripts/vendor-dockview-css.mjs. Do not edit. */\n${css}`);
console.log(`dockview.css: ${css.length} characters`);
