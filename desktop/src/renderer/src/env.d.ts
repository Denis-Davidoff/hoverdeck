/// <reference types="vite/client" />
import type { HoverDeckApi } from '../../shared/api';

declare global {
	interface Window {
		readonly hoverdeck: HoverDeckApi;
	}
}
