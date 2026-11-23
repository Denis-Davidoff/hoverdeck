/*
 * Releases every package at a new version, whether or not its contents changed:
 * `node scripts/release-all.mjs [options]` (or `npm run release:all -- [options]`).
 *
 * Why: Open VSX, the Marketplace and the Chrome Web Store show the date of the last version,
 * and a listing whose date never moves reads as abandoned. So each package's version is
 * bumped and the package rebuilt and uploaded, relying on the version alone.
 *
 * Packages, in the order they go out (the listings depend on HoverDeck, so it goes first):
 *
 *   main      HoverDeck            package.json (+ package-lock.json)   -> Open VSX        (npm run publish:ovsx)
 *   listings  per-agent listings   listings/listings.json               -> Open VSX        (npm run publish:ovsx:listings)
 *   promo     Marketplace listing  vscode-marketplace/package.json      -> VS Code Marketplace (npm run publish in that folder)
 *   chrome    Chrome side panel    chrome-extension/manifest.json       -> a ZIP only; the Web Store has no upload here
 *
 * All packages get one version: the highest current version among them, bumped (patch by
 * default), so after a release every listing carries the same number. `--separate` bumps each
 * package's own version instead; `--version x.y.z` sets one outright.
 *
 * Options:
 *   --dry-run          print what would change and stop; nothing is written or uploaded
 *   --no-publish       bump and package, upload nothing
 *   --minor / --major  bump that part instead of the patch
 *   --only a,b         only these packages (main, listings, promo, chrome)
 *   --skip a,b         every package but these
 *   --note "text"      the changelog line (default: a maintenance-release sentence)
 *   --allow-dirty      run with uncommitted changes in the working tree (they ship!)
 *   --commit           commit the bumped files and the rebuilt hoverdeck.vsix afterwards
 *   --no-bump          release the versions already on disk (to resume a run that failed)
 *   --bump-only        write the new versions and stop: no changelog lines, no packaging, no upload
 *   --separate         bump each package's own version rather than one shared version
 *   --version x.y.z    the version to release (must be above every selected package's current one)
 *
 * Tokens: Open VSX from OVSX_PAT or the keychain (`npm run verify-pat`), the Marketplace from
 * VSCE_PAT or the keychain — see PUBLISHING.md. All versions and changelog lines are written
 * before the first upload; if one package fails, the script prints the `--no-bump --only …`
 * command that releases the rest (a registry refuses a version it already has).
 */

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = name => args.includes(name);
const value = name => {
	const at = args.indexOf(name);
	if (at < 0) { return undefined; }
	const next = args[at + 1];
	if (next === undefined || next.startsWith('--')) { fail(`${name} needs a value.`); }
	return next;
};
const list = name => (value(name) ?? '').split(',').map(s => s.trim()).filter(Boolean);

const dryRun = flag('--dry-run');
const publish = !flag('--no-publish');
const bump = !flag('--no-bump');
const part = flag('--major') ? 'major' : flag('--minor') ? 'minor' : 'patch';
const today = new Date().toISOString().slice(0, 10);
const note = value('--note') ?? 'Maintenance release: rebuilt and republished, no changes in behaviour.';

const known = ['main', 'listings', 'promo', 'chrome'];
const only = list('--only');
const skip = list('--skip');
for (const name of [...only, ...skip]) {
	if (!known.includes(name)) { fail(`Unknown package "${name}". Known: ${known.join(', ')}.`); }
}
const selected = known.filter(name => (!only.length || only.includes(name)) && !skip.includes(name));
if (!selected.length) { fail('No package selected.'); }

// ---------------------------------------------------------------------------------------------
// Where each package keeps its version.

const files = {
	main: 'package.json',
	lock: 'package-lock.json',
	listings: 'listings/listings.json',
	promo: 'vscode-marketplace/package.json',
	chrome: 'chrome-extension/manifest.json',
	changelog: 'CHANGELOG.md',
	promoChangelog: 'vscode-marketplace/CHANGELOG.md',
};

const bumpOnly = flag('--bump-only');
const explicit = value('--version');
const currents = selected.map(name => ({ name, file: files[name], current: readJson(files[name]).version }));
for (const c of currents) { nextVersion(c.current, part); } // fails on a version it cannot read

// What the registries already have. The repository can be behind them (a release made from
// another checkout), and a registry refuses any version it has, so the new version has to be
// above what is published as well as above what is on disk. Unknown (offline, no API: the
// Chrome Web Store) counts as nothing published.
const publishedByName = {};
const listingNames = readJson(files.listings).listings.map(l => l.name);
const published = await publishedVersions();
const ahead = c => max([c.current, ...(published[c.name] ?? [])]);

const highest = max(currents.map(ahead));
let shared;
if (explicit !== undefined) {
	if (!/^\d+\.\d+\.\d+$/.test(explicit)) { fail(`--version "${explicit}" is not x.y.z.`); }
	const behind = currents.filter(c => compareVersions(explicit, ahead(c)) <= 0);
	if (behind.length) { fail(`--version ${explicit} is not above ${behind.map(c => `${c.name} ${ahead(c)}`).join(', ')}: a registry refuses it.`); }
	shared = explicit;
} else if (!flag('--separate')) {
	shared = nextVersion(highest, part);
}
const plan = currents.map(c => ({ ...c, next: !bump ? c.current : shared ?? nextVersion(ahead(c), part) }));

console.log(`${dryRun ? '[dry run] ' : ''}Release ${today}${publish ? '' : ' (no upload)'}:`);
for (const p of plan) {
	const remote = published[p.name]?.length ? `  (published: ${[...new Set(published[p.name])].join(', ')})` : '';
	console.log(`  ${p.name.padEnd(9)} ${p.current}${bump ? ` -> ${p.next}` : ' (as is)'}${remote}`);
}
if (!bump) {
	const stale = plan.filter(p => (published[p.name] ?? []).some(v => compareVersions(v, p.next) > 0));
	if (stale.length) {
		fail(`\nThe registry is ahead of the disk: ${stale.map(p => `${p.name} ${p.next} < ${max(published[p.name])}`).join(', ')}. Run without --no-bump to move past it.`);
	}
}
if (dryRun) { process.exit(0); }

// ---------------------------------------------------------------------------------------------
// Refuse to ship work in progress by accident: whatever is in the working tree is what gets
// packaged, so an unfinished change would go out under a "no changes" changelog line.

// Resuming (`--no-bump`): the failed run wrote the versions and changelog lines and committed
// nothing, so those files are expected to be dirty. They are this release, not work in
// progress — and they go into the commit `--commit` makes.
const releaseFiles = new Set(Object.values(files));
const statusPath = line => line.slice(3).replace(/^"(.*)"$/, '$1');
const dirty = git(['status', '--porcelain']).split('\n').filter(Boolean)
	.filter(line => !line.endsWith('.vsix') && !line.endsWith('.zip'))
	.filter(line => bump || !releaseFiles.has(statusPath(line)));
const resumed = bump ? [] : git(['status', '--porcelain']).split('\n').filter(Boolean)
	.map(statusPath).filter(path => releaseFiles.has(path));
if (dirty.length && !bumpOnly && !flag('--allow-dirty')) {
	fail(`The working tree has uncommitted changes, and they would ship:\n${dirty.map(l => `  ${l}`).join('\n')}\n`
		+ 'Commit or stash them, or pass --allow-dirty.');
}

// ---------------------------------------------------------------------------------------------
// 1. Write the new versions and changelog lines, all before anything is uploaded, so a failure
//    halfway leaves the disk in one consistent state and `--no-bump` can resume it.

const touched = new Set(resumed);
if (bump) {
	// CHANGELOG.md's own layout: `**x.y.z** — text`, no date, HoverDeck's paragraph above the
	// Chrome plugin's. Collected and written once, in that order.
	const paragraphs = [];
	for (const p of plan) {
		setVersion(p.file, p.next);
		touched.add(p.file);
		if (bumpOnly) { if (p.name === 'main') { bumpLock(p.next, touched); } continue; }
		if (p.name === 'main') {
			bumpLock(p.next, touched);
			paragraphs.push(`**${p.next}** — ${note}`);
		}
		if (p.name === 'promo') {
			prependSection(files.promoChangelog, `## ${p.next}\n\n${note}`);
			touched.add(files.promoChangelog);
		}
		if (p.name === 'chrome') {
			paragraphs.push(`**Chrome plugin ${p.next}** — ${note}`);
		}
	}
	if (paragraphs.length) {
		prependParagraph(files.changelog, paragraphs.join('\n\n'));
		touched.add(files.changelog);
	}
}

if (bumpOnly) {
	console.log(`\nVersions written: ${[...touched].join(', ')}. No changelog lines, nothing packaged.`);
	process.exit(0);
}

// ---------------------------------------------------------------------------------------------
// 2. Package and upload, one package at a time, stopping at the first failure.

const done = [];
for (const p of plan) {
	console.log(`\n=== ${p.name} ${p.next} ===`);
	// Resuming: a package that already went out with this version is skipped, not re-uploaded.
	const missing = p.name === 'listings'
		? listingNames.filter(n => !(publishedByName[n] && compareVersions(publishedByName[n], p.next) >= 0))
		: undefined;
	if (publish && p.name !== 'chrome' && (p.name === 'listings' ? !missing.length : (published[p.name] ?? []).includes(p.next))) {
		console.log('already published, skipped');
		done.push(p);
		continue;
	}
	try {
		switch (p.name) {
			case 'main':
				run('npm', ['run', publish ? 'publish:ovsx' : 'package']);
				touched.add('hoverdeck.vsix');
				break;
			case 'listings':
				run('node', ['scripts/package-listings.mjs', ...(publish ? ['--publish', ...missing] : [])]);
				break;
			case 'promo':
				run('npm', ['run', publish ? 'publish' : 'package'], join(root, 'vscode-marketplace'));
				break;
			case 'chrome':
				// The Chrome Web Store has no upload from here: the ZIP is built and named.
				run('npm', ['run', 'package-chrome']);
				break;
		}
		done.push(p);
	} catch {
		const left = plan.filter(q => !done.includes(q)).map(q => q.name);
		console.error(`\n${p.name} failed. Released: ${done.map(q => `${q.name} ${q.next}`).join(', ') || 'nothing'}.`);
		console.error(`The versions are already bumped on disk. To retry: node scripts/release-all.mjs --no-bump --only ${left.join(',')}${flag('--allow-dirty') ? ' --allow-dirty' : ''}`);
		process.exit(1);
	}
}

// ---------------------------------------------------------------------------------------------
// 3. Report, and commit if asked.

console.log('\nDone:');
for (const p of done) {
	const where = !publish ? 'packaged'
		: p.name === 'chrome' ? `ZIP built — upload chrome-extension/hoverdeck-chrome-${p.next}.zip to the Chrome Web Store by hand`
			: p.name === 'promo' ? 'published to the VS Code Marketplace'
				: 'published to Open VSX';
	console.log(`  ${p.name.padEnd(9)} ${p.next}  ${where}`);
}

if (flag('--commit') && touched.size) {
	git(['add', '--', ...touched]);
	const summary = done.map(p => `${p.name} ${p.next}`).join(', ');
	git(['commit', '-m', `chore(release): ${summary}`]);
	console.log(`\nCommitted: chore(release): ${summary}`);
} else if (touched.size) {
	console.log(`\nChanged files (commit them): ${[...touched].join(', ')}`);
}

// ---------------------------------------------------------------------------------------------

function nextVersion(version, which) {
	const match = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(version ?? '');
	if (!match) { fail(`Cannot bump "${version}": not a plain x.y.z version.`); }
	let [major, minor, patch] = match.slice(1, 4).map(Number);
	if (which === 'major') { major++; minor = 0; patch = 0; }
	else if (which === 'minor') { minor++; patch = 0; }
	else { patch++; }
	return `${major}.${minor}.${patch}`;
}

async function publishedVersions() {
	const result = {};
	const openVsx = async name => {
		try {
			const response = await fetch(`https://open-vsx.org/api/DenysDavydov/${name}`, { signal: AbortSignal.timeout(10000) });
			if (!response.ok) { return undefined; }
			const version = (await response.json()).version;
			return typeof version === 'string' && /^\d+(\.\d+)*$/.test(version) ? version : undefined;
		} catch { return undefined; }
	};
	const main = await openVsx(readJson(files.main).name);
	if (main) { result.main = [main]; }
	for (const name of listingNames) {
		const v = await openVsx(name);
		if (v) { publishedByName[name] = v; }
	}
	const listingVersions = Object.values(publishedByName);
	if (listingVersions.length) { result.listings = listingVersions; }
	try {
		const promo = readJson(files.promo);
		const response = await fetch('https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Accept: 'application/json;api-version=3.0-preview.1' },
			body: JSON.stringify({ filters: [{ criteria: [{ filterType: 7, value: `${promo.publisher}.${promo.name}` }] }], flags: 1 }),
			signal: AbortSignal.timeout(10000),
		});
		const versions = (await response.json()).results?.[0]?.extensions?.[0]?.versions?.map(v => v.version)
			.filter(v => typeof v === 'string' && /^\d+(\.\d+)*$/.test(v));
		if (versions?.length) { result.promo = versions; }
	} catch { /* offline: nothing known */ }
	return result;
}

function max(versions) {
	return versions.reduce((a, b) => (compareVersions(a, b) >= 0 ? a : b));
}

function compareVersions(a, b) {
	const x = a.split('.').map(Number), y = b.split('.').map(Number);
	for (let i = 0; i < Math.max(x.length, y.length); i++) {
		const d = (x[i] ?? 0) - (y[i] ?? 0);
		if (d) { return d; }
	}
	return 0;
}

function bumpLock(version, touched) {
	if (!existsSync(join(root, files.lock))) { return; }
	const lock = readJson(files.lock);
	lock.version = version;
	if (lock.packages?.['']) { lock.packages[''].version = version; }
	writeJson(files.lock, lock);
	touched.add(files.lock);
}

/** Replaces the top-level "version" in place, keeping the file's own formatting. */
function setVersion(file, version) {
	const path = join(root, file);
	const text = readFileSync(path, 'utf8');
	const pattern = /^(\s*"version"\s*:\s*")[^"]*(")/m;
	if (!pattern.test(text)) { fail(`${file} has no "version".`); }
	writeFileSync(path, text.replace(pattern, `$1${version}$2`));
	if (readJson(file).version !== version) { fail(`${file}: the first "version" in the file is not the top-level one.`); }
}

/** CHANGELOG.md: a paragraph per release under the `# Changelog` heading, newest first. */
function prependParagraph(file, paragraph) {
	const path = join(root, file);
	const text = readFileSync(path, 'utf8');
	const heading = /^# .*\n+/.exec(text);
	const at = heading ? heading[0].length : 0;
	writeFileSync(path, `${text.slice(0, at)}${paragraph}\n\n${text.slice(at)}`);
}

/** vscode-marketplace/CHANGELOG.md: a `## version` section per release, newest first. */
function prependSection(file, section) {
	const path = join(root, file);
	const text = readFileSync(path, 'utf8');
	const first = text.search(/^## /m);
	const at = first < 0 ? text.length : first;
	writeFileSync(path, `${text.slice(0, at)}${section}\n\n${text.slice(at)}`);
}

function readJson(file) { return JSON.parse(readFileSync(join(root, file), 'utf8')); }
function writeJson(file, data) { writeFileSync(join(root, file), JSON.stringify(data, null, '\t') + '\n'); }

function run(command, argv, cwd = root) {
	execFileSync(command, argv, { cwd, stdio: 'inherit', shell: process.platform === 'win32' });
}

function git(argv) {
	return execFileSync('git', argv, { cwd: root, encoding: 'utf8' }).trim();
}

function fail(message) {
	console.error(message);
	process.exit(1);
}
