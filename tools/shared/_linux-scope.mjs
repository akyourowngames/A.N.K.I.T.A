import { spawnSync } from 'node:child_process';

// Milliseconds: a probe must never delay spawning the user's command.
const PROBE_TIMEOUT_MS = 3000;
const UNIT_PREFIX = 'ankita-job'; // Transient user-scope unit name prefix, one per job.
const SYSTEMD_RUN = 'systemd-run';
const SYSTEMCTL = 'systemctl';

const defaultProbe = () => {
  const result = spawnSync(SYSTEMD_RUN, ['--user', '--version'], { stdio: 'ignore', timeout: PROBE_TIMEOUT_MS, windowsHide: true });
  if (result.status !== 0) throw new Error('systemd-run --user is unavailable');
};

/** Linux with a live user systemd manager can give each job its own cgroup; elsewhere null. */
export function linuxScopeSupport(platform = process.platform, probe = defaultProbe) {
  if (platform !== 'linux') return null;
  try { probe(); return true; } catch { return null; }
}

export function scopeUnitName(pid, jobId) { return `${UNIT_PREFIX}-${pid}-${jobId}`; }

/** Run the shell inside a transient scope so Stop can kill setsid grandchildren too. */
export function scopeLaunch(command, args, unit) {
  return { command: SYSTEMD_RUN, args: ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, command, ...args] };
}

export function stopScope(unit, run = spawnSync) {
  try { run(SYSTEMCTL, ['--user', 'stop', unit], { stdio: 'ignore', timeout: PROBE_TIMEOUT_MS, windowsHide: true }); } catch { /* Fall back to the process tree. */ }
}
