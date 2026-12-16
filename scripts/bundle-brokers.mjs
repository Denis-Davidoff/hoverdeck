// Bundles the broker drivers (pg, pg-cursor, ssh2 and what they depend on) into
// out/brokers/brokerConnections.js, over the file tsc wrote, so the VSIX keeps no node_modules:
// `vsce package --no-dependencies` (see .claude/rules/build.md). The drivers are devDependencies,
// build-time inputs like node-pty and xterm. Runs after tsc in `build-ext`.
//
// Left out on purpose, each behind a guard in the package that asks for it:
// - `cpu-features` and ssh2's `sshcrypto.node`: native, built for one machine; ssh2 loads both in
//   try/catch and falls back to its pure-JS ciphers (`lib/protocol/constants.js`, `crypto.js`).
// - `pg-native` and `pg-cloudflare`: reached only through `pg.native` and the Cloudflare Workers
//   stream, neither of which the broker uses.
//
// Beside the bundle goes `brokerConnections.licenses.txt`: the licence text of every package the
// bundle took code from, read from esbuild's own list of inputs, so it cannot fall out of step.
import { build } from "esbuild";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
const outfile = join(root, "out", "brokers", "brokerConnections.js");

const result = await build({
	entryPoints: [join(root, "src", "brokers", "brokerConnections.ts")],
	outfile,
	bundle: true,
	platform: "node",
	format: "cjs",
	target: "node20",
	external: ["vscode", "cpu-features", "pg-native", "pg-cloudflare", "*.node"],
	legalComments: "none",
	// Whitespace and syntax only: identifiers are kept, so stack traces from the drivers stay readable.
	minifyWhitespace: true,
	minifySyntax: true,
	metafile: true,
	logLevel: "warning",
});

// node_modules/<name> or node_modules/@scope/<name>, the innermost one of a nested path.
const packages = new Map();
for (const input of Object.keys(result.metafile.inputs)) {
	const parts = input.split(/[\\/]/);
	const at = parts.lastIndexOf("node_modules");
	if (at < 0) { continue; }
	const name = parts[at + 1].startsWith("@") ? parts.slice(at + 1, at + 3).join("/") : parts[at + 1];
	const dir = join(root, ...parts.slice(0, at + 1), ...name.split("/"));
	packages.set(name, dir);
}
if (!packages.has("pg") || !packages.has("ssh2")) {
	throw new Error("bundle-brokers: pg or ssh2 is missing from the bundle — check the imports in brokerConnections.ts.");
}

// The licence file, or — for the packages that ship none (pg-types, pgpass) — the "License"
// section of the readme, which carries the full text there. A package with neither fails the build.
function licenceText(name, dir) {
	const file = ["LICENSE", "LICENSE.md", "LICENSE.txt", "license", "LICENCE"].map(f => join(dir, f)).find(existsSync);
	if (file) { return readFileSync(file, "utf8").trim(); }
	const readme = ["README.md", "readme.md", "Readme.md"].map(f => join(dir, f)).find(existsSync);
	const section = readme && /^#+\s*licen[cs]e\b[^\n]*\n([\s\S]*?)(?=^#+\s|(?![\s\S]))/im.exec(readFileSync(readme, "utf8"));
	if (section?.[1].trim()) { return section[1].trim(); }
	throw new Error(`bundle-brokers: ${name} has no licence text to ship.`);
}

const sections = [];
for (const [name, dir] of [...packages].sort(([a], [b]) => a.localeCompare(b))) {
	const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	sections.push(`${name} ${manifest.version} (${manifest.license ?? "see text"})\n\n${licenceText(name, dir)}\n`);
}
writeFileSync(join(root, "out", "brokers", "brokerConnections.licenses.txt"),
	"Packages bundled into brokerConnections.js, with their licences.\n\n" + sections.join("\n" + "-".repeat(72) + "\n\n"));

const size = (result.metafile.outputs[Object.keys(result.metafile.outputs)[0]].bytes / 1024).toFixed(0);
console.log(`bundle-brokers: ${packages.size} packages into out${sep}brokers${sep}brokerConnections.js (${size} KB)`);
