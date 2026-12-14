import { BrowserWindow, desktopCapturer, screen } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fitCaptureRect } from './window-bounds.mjs';

// Mascot-guided window picker: a full-screen transparent overlay on the display
// under the cursor. A click names the window under the pointer (Win32
// WindowFromPoint + GetWindowRect), hides the overlay, captures that display
// and crops to the window. Falls back to the whole display when the lookup
// fails, so the picker never blocks on Windows quirks.

const here = path.dirname(fileURLToPath(import.meta.url));
const WINDOW_QUERY_TIMEOUT_MS = 1500; // ms — a stuck PowerShell must not trap the overlay.
const OVERLAY_SETTLE_MS = 120; // ms — let the transparent overlay hide before capture.
const MAX_CAPTURE_WIDTH = 1600; // px — keeps window shots affordable for vision models.
const ATTACHMENT_NAME = 'window.png';
const QUESTION = 'What do you want done with this window?';
const WINDOW_QUERY_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class AnkitaWin32 {
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  public struct POINT { public int X; public int Y; }
  public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
}
'@
$p = New-Object AnkitaWin32+POINT
$p.X = [int]$env:ANKITA_PICK_X
$p.Y = [int]$env:ANKITA_PICK_Y
$h = [AnkitaWin32]::WindowFromPoint($p)
if ($h -ne [IntPtr]::Zero) { $h = [AnkitaWin32]::GetAncestor($h, 2) }
$r = New-Object AnkitaWin32+RECT
[AnkitaWin32]::GetWindowRect($h, [ref]$r) | Out-Null
$sb = New-Object System.Text.StringBuilder 256
[AnkitaWin32]::GetWindowText($h, $sb, 256) | Out-Null
@{ x = $r.Left; y = $r.Top; width = $r.Right - $r.Left; height = $r.Bottom - $r.Top; title = $sb.ToString() } | ConvertTo-Json -Compress
`;

export const ASK_WINDOW_QUESTION = QUESTION;

function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

/** One transparent overlay across the display under the pointer. */
export function createAskOverlay({ devUrl = null } = {}) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const overlay = new BrowserWindow({
    x: display.bounds.x, y: display.bounds.y, width: display.bounds.width, height: display.bounds.height,
    frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
    fullscreenable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: path.join(here, 'overlay-preload.cjs') },
  });
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setMenuBarVisibility(false);
  overlay.once('ready-to-show', () => { overlay.show(); overlay.focus(); });
  if (devUrl) void overlay.loadURL(`${devUrl}/overlay.html`);
  else void overlay.loadFile(path.join(here, '../renderer/dist/overlay.html'));
  return overlay;
}

/** Physical window rectangle under a global physical point, or null. */
export function windowRectAtPhysicalPoint({ x, y }) {
  if (process.platform !== 'win32') return Promise.resolve(null);
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOW_QUERY_SCRIPT], {
      timeout: WINDOW_QUERY_TIMEOUT_MS, windowsHide: true, encoding: 'utf8',
      env: { ...process.env, ANKITA_PICK_X: String(x), ANKITA_PICK_Y: String(y) },
    }, (error, stdout) => {
      if (error) return resolve(null);
      try {
        const rect = JSON.parse(String(stdout).trim());
        if (!rect || !(rect.width > 0) || !(rect.height > 0)) return resolve(null);
        resolve({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, title: String(rect.title || '') });
      } catch { resolve(null); }
    });
  });
}

/**
 * Capture the window under a global DIP point on its display. Returns the
 * attachment for the chat draft, or null when no screen source is available.
 */
export async function captureWindowAtPoint(point) {
  const display = screen.getDisplayNearestPoint(point);
  const scale = display.scaleFactor;
  const physicalDisplay = { width: Math.round(display.bounds.width * scale), height: Math.round(display.bounds.height * scale) };
  const physicalPoint = { x: Math.round(point.x * scale), y: Math.round(point.y * scale) };
  const windowRect = await windowRectAtPhysicalPoint(physicalPoint);
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: physicalDisplay });
  if (!sources.length) return null;
  const source = sources.find(item => item.display_id === String(display.id)) || sources[0];
  const thumbnail = source.thumbnail;
  const localRect = windowRect
    ? { x: windowRect.x - Math.round(display.bounds.x * scale), y: windowRect.y - Math.round(display.bounds.y * scale), width: windowRect.width, height: windowRect.height }
    : { x: 0, y: 0, width: physicalDisplay.width, height: physicalDisplay.height };
  let image = thumbnail.crop(fitCaptureRect({ windowRect: localRect, display: physicalDisplay, thumbnail: thumbnail.getSize() }));
  if (image.getSize().width > MAX_CAPTURE_WIDTH) image = image.resize({ width: MAX_CAPTURE_WIDTH });
  const dataUrl = image.toDataURL();
  return {
    attachment: { name: ATTACHMENT_NAME, image: true, data: dataUrl, preview: dataUrl },
    question: QUESTION,
    title: windowRect?.title || '',
  };
}

export { delay, OVERLAY_SETTLE_MS };
