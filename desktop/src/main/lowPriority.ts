// Background work of our own runs in the Darwin background band (`taskpolicy -b -p`: priority 4,
// efficiency cores, throttled I/O; no root needed). Used for the ad blocker's engine build, a
// utility process started a second after launch — exactly when pages open. macOS only.
import { execFile } from 'node:child_process';

export function lowerPriority(pid: number | undefined): void {
	if (process.platform === 'darwin' && pid) {
		execFile('/usr/sbin/taskpolicy', ['-b', '-p', String(pid)], { timeout: 2000 }, () => undefined);
	}
}
