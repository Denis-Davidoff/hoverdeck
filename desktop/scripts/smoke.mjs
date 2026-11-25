// Starts the built application, waits for the workbench, prints what the renderer logged,
// saves a screenshot of the application renderer, and quits.
//
//   npm run build && node scripts/smoke.mjs [out.png] [--wait=ms]
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { connect, launch, sleep } from './cdp.mjs';

const out = resolve(process.argv.slice(2).find((a) => !a.startsWith('--')) ?? 'smoke.png');
const waitMs = Number(process.argv.find((a) => a.startsWith('--wait='))?.slice(7) ?? 1500);

const app = await launch({ layout: 'sidebar' });
try {
	const page = await connect(await app.waitFor((t) => t.type === 'page' && t.url.startsWith('hoverdeck://'), 'the application window'));
	await sleep(waitMs);
	const tabs = await page.evaluate('JSON.stringify([...document.querySelectorAll(".dv-tab")].map(t => t.textContent))');
	const shot = await page.send('Page.captureScreenshot', { format: 'png' });
	writeFileSync(out, Buffer.from(shot.result.data, 'base64'));
	console.log(`tabs: ${tabs}`);
	console.log(page.logs.length ? page.logs.join('\n') : 'no console output');
	console.log(`screenshot: ${out}`);
	page.close();
} finally {
	app.close();
}
