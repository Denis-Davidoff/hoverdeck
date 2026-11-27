// The application's icon is the VS Code extension's own, `../media/icon.png` (512 px), so the two
// never drift: this copies it into `resources/` (gitignored) for the window icon on Windows and
// Linux, and on macOS also makes the Dock image and an `.icns` for `scripts/dev-bundle.mjs`.
//
// macOS draws an application icon on Apple's 1024 grid with the artwork inside 824 px; an image
// that fills the canvas looks a size too large beside the other Dock icons. So the macOS copies
// carry a transparent margin, and the plain copy does not (a Windows or Linux window icon fills
// its square). `sips` and `iconutil` are part of macOS; nothing is installed for this.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, '..', 'media', 'icon.png');
const out = join(root, 'resources');
const plain = join(out, 'icon.png');
const dock = join(out, 'icon-macos.png');
const icns = join(out, 'icon.icns');

if (!existsSync(source)) {
	throw new Error(`prepare-icons: ${source} is missing; it is the extension's icon and the app's`);
}
mkdirSync(out, { recursive: true });
const fresh = (file) => existsSync(file) && statSync(file).mtimeMs >= statSync(source).mtimeMs;

if (!fresh(plain)) {
	copyFileSync(source, plain);
}

if (process.platform === 'darwin' && !(fresh(dock) && fresh(icns))) {
	const work = mkdtempSync(join(tmpdir(), 'hoverdeck-icons-'));
	try {
		const sips = (...args) => execFileSync('sips', args, { stdio: 'ignore' });
		// 824 of 1024, centred: Apple's icon grid. The padding `sips` adds is transparent.
		const art = join(work, 'art.png');
		sips('-z', '824', '824', source, '--out', art);
		sips('-p', '1024', '1024', art, '--out', dock);
		const set = join(work, 'icon.iconset');
		mkdirSync(set);
		for (const size of [16, 32, 128, 256, 512]) {
			sips('-z', String(size), String(size), dock, '--out', join(set, `icon_${size}x${size}.png`));
			sips('-z', String(size * 2), String(size * 2), dock, '--out', join(set, `icon_${size}x${size}@2x.png`));
		}
		execFileSync('iconutil', ['-c', 'icns', set, '-o', icns]);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
