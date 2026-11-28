import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CHATGPT_ORIGIN, CHATGPT_WINDOW_BOUNDS } from '../../services/chatgpt-bridge/config.mjs';

const WIN_PARTS = ['Google', 'Chrome', 'Application', 'chrome.exe']; // Standard Chrome installation candidates under discovered OS roots, verified before launch.
const MAC_BUNDLE = ['Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome']; // Standard macOS bundle path components; not assumed installed.
const LINUX_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser']; // Selected Chromium family only; resolve from PATH and verify executable files.
const NEW_WINDOW_ARGUMENT = '--new-window'; // Ask Chrome to open the owned chat in the current profile even when a Chrome process is already running.
const WINDOW_SIZE_ARGUMENT = (width, height) => `--window-size=${width},${height}`; // Pixel dimensions come from the shared browser window config.
function candidates(platform, env) {
  if (platform === 'win32') return [env.LOCALAPPDATA, env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean).map(root => path.win32.join(root, ...WIN_PARTS));
  if (platform === 'darwin') return [path.posix.join('/Applications', ...MAC_BUNDLE), path.posix.join(os.homedir(), 'Applications', ...MAC_BUNDLE)];
  if (platform === 'linux') return (env.PATH ?? '').split(path.posix.delimiter).filter(Boolean).flatMap(root => LINUX_NAMES.map(name => path.posix.join(root, name)));
  return [];
}
async function launch(file, args) {
  const child = spawn(file, args, { detached: true, windowsHide: true, stdio: 'ignore' });
  await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); }); child.unref();
}
/** Ask Chrome to open the ChatGPT session; Chrome forwards this to its current profile if already running. */
export async function openChromeSession(url, { platform = process.platform, env = process.env, signal,
  usable = file => { try { if (!fs.statSync(file).isFile()) return false; if (platform !== 'win32') fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; } }, launch: start = launch } = {}) {
  if (new URL(url).origin !== CHATGPT_ORIGIN) throw new Error('Chrome must open the owned ChatGPT page');
  signal?.throwIfAborted();
  const file = candidates(platform, env).find(usable);
  if (!file) throw new Error('Chrome was not found. Use In ANKITA, or install Chrome with the ANKITA companion.');
  signal?.throwIfAborted();
  await start(file, [NEW_WINDOW_ARGUMENT, WINDOW_SIZE_ARGUMENT(CHATGPT_WINDOW_BOUNDS.width, CHATGPT_WINDOW_BOUNDS.height), url]);
  return true;
}
