// A recording in Chromium's own player. Video and audio seek with Range requests, which the
// `hoverdeck-file:` handler answers.
import { formatBytes, viewerKind } from './kinds';
import type { Viewer, ViewerHost } from './viewerPanel';

function duration(seconds: number): string {
	if (!Number.isFinite(seconds)) {
		return '';
	}
	const whole = Math.round(seconds);
	const h = Math.floor(whole / 3600);
	const m = Math.floor((whole % 3600) / 60);
	const s = String(whole % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

export function createMediaViewer(host: ViewerHost): Viewer {
	const video = viewerKind(host.path) === 'video';
	const element = document.createElement('div');
	element.className = `media-viewer ${video ? 'media-video' : 'media-audio'}`;
	const player = document.createElement(video ? 'video' : 'audio');
	player.className = 'media-player';
	player.controls = true;
	player.preload = 'metadata';
	element.append(player);
	let size: number | undefined;

	const renderStatus = (): void => {
		const items = [
			{ text: video && (player as HTMLVideoElement).videoWidth ? `${(player as HTMLVideoElement).videoWidth}×${(player as HTMLVideoElement).videoHeight}` : '', title: 'Picture size' },
			{ text: duration(player.duration), title: 'Duration' },
			{ text: size !== undefined ? formatBytes(size) : '', title: 'File size' },
		];
		host.setStatus(items);
	};
	player.addEventListener('loadedmetadata', renderStatus);
	player.addEventListener('error', () => {
		host.showBar(`This ${video ? 'video' : 'recording'} cannot be played here: its format or codec is not one Chromium plays.`, 'warning');
	});

	const load = async (): Promise<void> => {
		const url = await host.url();
		if (!url) {
			host.showMessage('This file is gone, or outside the open folder.');
			return;
		}
		const at = player.currentTime;
		const playing = !player.paused;
		player.src = url;
		if (at) {
			player.currentTime = at;
		}
		if (playing) {
			void player.play().catch(() => {});
		}
		try {
			const head = await fetch(url, { method: 'HEAD' });
			size = Number(head.headers.get('content-length')) || 0;
		} catch {
			size = undefined;
		}
		renderStatus();
	};
	void load();
	return {
		element,
		reload: () => void load(),
		focus: () => player.focus(),
		dispose: () => {
			player.pause();
			player.removeAttribute('src');
			player.load();
		},
	};
}
