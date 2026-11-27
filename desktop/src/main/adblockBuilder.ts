// The ad blocker's engine is built here, in a utility process of its own (adblock.ts forks it):
// parsing a quarter of a million filters takes a few hundred megabytes for a moment, which then
// go back to the system with the process instead of staying in main's heap. The engine is
// written to disk serialized; main loads it in a few milliseconds.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { adblockNative } from './adblockNative';

interface Job {
	lists: { path: string; permissions?: number }[];
	out: string;
}

const port = (process as unknown as { parentPort: { on(event: 'message', listener: (event: { data: Job }) => void): void; postMessage(message: unknown): void } }).parentPort;

port.on('message', ({ data }) => {
	try {
		const native = adblockNative();
		if (!native) throw new Error('The ad blocker is not built.');
		const set = native.FilterSet_constructor(false);
		let lists = 0;
		for (const list of data.lists) {
			let text: string;
			try {
				text = readFileSync(list.path, 'utf8');
			} catch {
				continue;
			}
			// An explicit `undefined` options argument is refused by the binding ("failed to downcast").
			native.FilterSet_addFilters(set, text, { permissions: list.permissions ?? 0 });
			lists++;
		}
		const engine = native.Engine_constructor(set);
		const temp = `${data.out}.${process.pid}.tmp`;
		writeFileSync(temp, Buffer.from(native.Engine_serialize(engine)));
		renameSync(temp, data.out);
		port.postMessage({ ok: true, lists });
	} catch (error) {
		port.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
	}
});
