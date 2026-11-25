// node-pty's macOS prebuilds come out of the npm tarball without the execute bit on
// `spawn-helper`, and every spawn then fails with `posix_spawnp failed`. Run before dev and
// build; the extension's `scripts/stage-terminal.mjs` does the same for its staged copy.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

const prebuilds = join(root, 'node_modules', 'node-pty', 'prebuilds');
if (!existsSync(prebuilds)) {
	console.error('node-pty is not installed: run npm install in desktop/.');
	process.exit(1);
}
for (const target of readdirSync(prebuilds)) {
	const helper = join(prebuilds, target, 'spawn-helper');
	if (existsSync(helper)) {
		chmodSync(helper, 0o755);
	}
}
