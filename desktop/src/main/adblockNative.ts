// Brave's adblock-rust (MPL-2.0), through the N-API binding its npm package `adblock-rs` builds
// with cargo at install (`node_modules/adblock-rs/js/index.node`, staged into the application by
// scripts/package-mac.mjs). The functions are called directly rather than through the package's
// JavaScript wrapper: main is bundled, and the binding is loaded with `createRequire`, which the
// bundler leaves alone.
import { createRequire } from 'node:module';

export interface CheckResult {
	should_block: boolean;
	important: boolean;
	/** A `data:` URL to answer with instead (a `$redirect` filter). */
	redirect: string | null;
	/** The address with parameters removed (`$removeparam`). */
	rewritten_url: string | null;
	exception: string | null;
}

export interface CosmeticResources {
	hide_selectors: string[];
	/** JSON of uBlock Origin's procedural filters (`:has-text`, `:upward`, …). */
	procedural_actions: string[];
	exceptions: string[];
	injected_script: string;
	generichide: boolean;
}

export interface Native {
	FilterSet_constructor(debug: boolean): unknown;
	FilterSet_addFilters(set: unknown, text: string, options?: { format?: 'standard' | 'hosts'; permissions?: number }): unknown;
	Engine_constructor(set: unknown): unknown;
	Engine_check(engine: unknown, url: string, source: string, type: string, method: string, debug: true): CheckResult;
	/** Only whether to block: about a microsecond less than the full answer. */
	Engine_check(engine: unknown, url: string, source: string, type: string, method: string, debug: false): boolean;
	Engine_urlCosmeticResources(engine: unknown, url: string): CosmeticResources;
	Engine_hiddenClassIdSelectors(engine: unknown, classes: string[], ids: string[], exceptions: string[]): string[];
	Engine_serialize(engine: unknown): ArrayBuffer;
	Engine_deserialize(engine: unknown, data: ArrayBuffer): null;
	Engine_useResources(engine: unknown, resources: unknown[]): null;
}

let loaded: Native | null | undefined;

/** The binding, or `null` when it is not there (not built: `npm install` without cargo). */
export function adblockNative(): Native | null {
	if (loaded === undefined) {
		try {
			loaded = createRequire(__filename)('adblock-rs/js/index.node') as Native;
		} catch (error) {
			console.error('[hoverdeck] the ad blocker could not be loaded', error);
			loaded = null;
		}
	}
	return loaded;
}
