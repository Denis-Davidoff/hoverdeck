// Writes third-party/adblock-rs-crates.md: the notices of every Rust crate statically linked into
// adblock-rs's N-API binding (`node_modules/adblock-rs/js/index.node`), which the packaged
// application ships. MIT, Apache-2.0, ISC, Unicode-3.0 and MPL-2.0 all ask for their notice and
// licence text to travel with a binary; adblock-rust's own notice (THIRD-PARTY-NOTICES.md) does
// not cover the crates beneath it.
//
// The list is cargo's own: `cargo tree -e normal,no-proc-macro` in the binding's folder (build
// scripts and proc macros run at build time and are not in the binary). Each crate's licence
// files are read from cargo's registry, where the build left them; identical texts are written
// once, with every crate that ships them. Run after adblock-rs is installed or upgraded:
// `node scripts/adblock-notices.mjs`, then commit the file. `package:mac` copies it beside
// index.node and fails when it names another version of adblock-rs than the one installed.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const binding = join(desktop, 'node_modules', 'adblock-rs', 'js');
const out = join(desktop, 'third-party', 'adblock-rs-crates.md');

const tree = execFileSync('cargo', ['tree', '--offline', '--locked', '-e', 'normal,no-proc-macro', '--prefix', 'none', '--format', '{p}|{l}'], { cwd: binding, encoding: 'utf8' });
const crates = new Map();
for (const line of tree.split('\n')) {
	const match = /^(\S+) v(\S+)(?: \(([^)]*)\))?(?: \(\*\))?\|(.*)$/.exec(line.trim());
	if (!match) continue;
	const [, name, version, path, license] = match;
	// adblock-rust itself (and its binding): MPL-2.0, its own section in THIRD-PARTY-NOTICES.md.
	if (path && path.startsWith('/')) continue;
	crates.set(`${name} ${version}`, { name, version, license: license.trim() });
}
if (!crates.size) throw new Error('cargo tree listed no crates');

const registry = join(homedir(), '.cargo', 'registry', 'src');
const roots = existsSync(registry) ? readdirSync(registry).map((d) => join(registry, d)) : [];
const licenceFile = /^(licen[cs]e|copying|copyright|notice|unlicense)([-._].*)?$/i;

const texts = new Map(); // hash -> { text, crates: [] }
const missing = [];
for (const crate of [...crates.values()].sort((a, b) => a.name.localeCompare(b.name))) {
	const folder = roots.map((root) => join(root, `${crate.name}-${crate.version}`)).find((f) => existsSync(f));
	const files = folder ? readdirSync(folder).filter((f) => licenceFile.test(f)).sort() : [];
	if (!files.length) {
		missing.push(crate);
		continue;
	}
	for (const file of files) {
		const text = readFileSync(join(folder, file), 'utf8').replace(/\r\n/g, '\n').trim();
		const hash = createHash('sha256').update(text).digest('hex');
		const entry = texts.get(hash) ?? { text, crates: [] };
		entry.crates.push(`${crate.name} ${crate.version} (${file})`);
		texts.set(hash, entry);
	}
}
// A few crates publish no licence file (flatbuffers, seahash, selectors): their licence is the one
// their manifest declares, with their authors as the holders. MIT is written out from its
// standard text; Apache-2.0 and MPL-2.0 are taken from a crate here that ships the text whole.
const standard = (spdx) => {
	if (spdx === 'MIT') {
		return (holders) => `MIT License\n\nCopyright (c) ${holders}\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software and associated documentation files (the "Software"), to deal\nin the Software without restriction, including without limitation the rights\nto use, copy, modify, merge, publish, distribute, sublicense, and/or sell\ncopies of the Software, and to permit persons to whom the Software is\nfurnished to do so, subject to the following conditions:\n\nThe above copyright notice and this permission notice shall be included in all\ncopies or substantial portions of the Software.\n\nTHE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR\nIMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,\nFITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE\nAUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER\nLIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,\nOUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE\nSOFTWARE.`;
	}
	const source = spdx === 'Apache-2.0' ? /^\s*Apache License\s*\n\s*Version 2\.0, January 2004/ : spdx === 'MPL-2.0' ? /^Mozilla Public License Version 2\.0/ : undefined;
	const whole = source && [...texts.values()].map((t) => t.text).find((t) => source.test(t));
	const mpl = spdx === 'MPL-2.0' && !whole ? readFileSync(join(desktop, 'node_modules', 'adblock-rs', 'LICENSE'), 'utf8').trim() : undefined;
	const text = whole ?? mpl;
	return text ? (holders) => `Copyright ${holders}\n\n${text}` : undefined;
};
for (const crate of missing) {
	const folder = roots.map((root) => join(root, `${crate.name}-${crate.version}`)).find((f) => existsSync(f));
	const manifest = folder ? readFileSync(join(folder, 'Cargo.toml'), 'utf8') : '';
	const authors = /^authors\s*=\s*\[([^\]]*)\]/m.exec(manifest)?.[1]?.match(/"([^"]+)"/g)?.map((a) => a.slice(1, -1)).join(', ') || `the ${crate.name} authors`;
	const write = standard(crate.license);
	if (!write) throw new Error(`No licence file and no standard text for ${crate.name} ${crate.version} (${crate.license})`);
	const text = write(authors);
	const hash = createHash('sha256').update(text).digest('hex');
	const entry = texts.get(hash) ?? { text, crates: [] };
	entry.crates.push(`${crate.name} ${crate.version} (no licence file published; ${crate.license} as its manifest declares)`);
	texts.set(hash, entry);
}

const version = JSON.parse(readFileSync(join(desktop, 'node_modules', 'adblock-rs', 'package.json'), 'utf8')).version;
const fence = (text) => {
	let ticks = '```';
	while (text.includes(ticks)) ticks += '`';
	return `${ticks}text\n${text}\n${ticks}`;
};
const lines = [
	'# Crates linked into adblock-rs\'s N-API binding',
	'',
	`<!-- adblock-rs ${version}; written by desktop/scripts/adblock-notices.mjs, do not edit by hand -->`,
	'',
	`The HoverDeck desktop application ships \`adblock-rs\` ${version}'s N-API binding (\`index.node\`), which statically links the`,
	'Rust crates below besides adblock-rust itself (MPL-2.0, see THIRD-PARTY-NOTICES.md). Where a crate offers a choice of',
	'licences, HoverDeck takes it under each of the licences whose texts follow.',
	'',
	'| Crate | Version | Licence |',
	'|---|---|---|',
	...[...crates.values()].sort((a, b) => a.name.localeCompare(b.name)).map((c) => `| ${c.name} | ${c.version} | ${c.license} |`),
	'',
	'## Licence and notice texts',
	'',
];
for (const { text, crates: holders } of [...texts.values()].sort((a, b) => a.crates[0].localeCompare(b.crates[0]))) {
	lines.push(`### ${holders.join(', ')}`, '', fence(text), '');
}
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${lines.join('\n')}\n`);
console.log(`${crates.size} crates, ${texts.size} distinct texts → ${out}`);
