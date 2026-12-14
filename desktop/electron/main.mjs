import { PERSONALITY_ACTIONS } from '../../src/core/personality.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain, shell, Menu, screen, safeStorage, Tray, Notification, nativeImage, powerMonitor, dialog, clipboard } from 'electron';
import fs from 'node:fs';
import { DesktopEngine } from './engine.mjs';
import { windowChrome } from './window-chrome.mjs';
import { loadWindowState, saveWindowState, visibleBounds } from './window-state.mjs';
import { islandBounds, islandFittedBounds, islandCoord, islandSizeFor, islandLookupPoint, islandYFor, ISLAND_PEEK_PX, ISLAND_VIEW_PETIT, ISLAND_VIEW_TUCKED } from './island.mjs';
import { menuTemplate } from './menu.mjs';
import { setupUpdater } from './updater.mjs';
import { maybeSendHeartbeat } from './heartbeat.mjs';
import { renderPdfPages } from './pdf-render.mjs';
import { IPC_CONTRACT } from '../shared/version.mjs';
import { COMPUTER_USE_ACTIONS } from '../shared/computer-use.mjs';
import { BROWSER_PREVIEW_POLL } from '../shared/browser-progress.mjs';
import { CONFIG_DIR } from '../../src/core/config.mjs';
import { shutdownFileToolWorkers } from '../../src/tooling/tool-worker.mjs';
import { CompanionCapture } from './companion-capture.mjs';
import { PhonePairing } from './phone-pairing.mjs';
import { PhoneCalls } from './phone-calls.mjs';
import { CallReasons } from './call-reasons.mjs';
import { CallPresence } from './call-presence.mjs';
import { VideoCapture } from './video-capture.mjs';
import { CallAudio } from './call-audio.mjs';
import { CALL_ACTIONS } from '../shared/calls.mjs';
import { CALL_REASON_IPC } from '../shared/call-reason.mjs';
import { PHONE_PAIRING_ACTIONS, PAIRING_CONFIG_FILE, PAIRING_DEVICES_FILE } from '../shared/phone-pairing.mjs';
import { BACKGROUND_TASK_ACTIONS } from '../shared/background-task.mjs';
import { runCaptureAction } from './capture-actions.mjs';
import { CAPTURE_ACTIONS, CAPTURE_EVENT } from '../browser-helper/protocol.mjs';
import { CONTROL_ACTIONS } from '../browser-helper/control-protocol.mjs';
import { runBrowserControlAction } from './browser-control-actions.mjs';
import { CHATGPT_CONNECTION_ACTIONS } from '../shared/chatgpt-browser.mjs';
import { chatgptResourcePaths } from './chatgpt-resources.mjs';
import { desktopCredentialFile } from './credential-profile.mjs';
import { VOICE_ACTIONS } from '../shared/voice.mjs';
import { runVoiceAction } from './voice-actions.mjs';
import { ASSISTANT_ACTIONS } from '../shared/assistant.mjs';
import { runAssistantAction } from './assistant-actions.mjs';
import { assertOwnSender } from './ipc-guard.mjs';
import { captureWindowAtPoint, createAskOverlay, delay, OVERLAY_SETTLE_MS } from './ask-window.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const APP_NAME = 'Ankita';
const APP_ID = 'com.ankita.desktop';
const CHATGPT_PROVIDER_REQUIRED_MESSAGE = 'Save ChatGPT Browser as your provider first'; // Shared owner-window setup prerequisite, including app-name settings.
// Dev and packaged share one profile by default; on Windows a running packaged
// instance holds the disk-cache files, so the dev instance fails Chromium's
// cache move with "Access is denied (0x5)" and its single-instance lock is
// refused too. A separate profile keeps dev cache/settings out of the race.
const DEV_PROFILE_SUFFIX = '-dev';
const BROWSER_UPLOAD_PICKER = Object.freeze({ title: 'Choose a file to upload', buttonLabel: 'Choose file', properties: ['openFile'] }); // Native one-file consent; no model-provided paths or defaults.
const isDev = Boolean(process.env.ANKITA_DESKTOP_DEV_URL);
const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);
const windowStateFile = () => path.join(app.getPath('userData'), 'window-state.json');

let window = null;
let island = null;
let askOverlay = null;
let islandAnchorCX = null;
let islandSurface = ISLAND_VIEW_TUCKED;
let engine = null;
let updater = null;
let saveTimer = null;
let crashes = 0;
let tray = null;
let quitting = false;
let drainingQuit = false;
let companionCapture = null;
let captureStartup = null;
let phonePairing = null;
let phoneCalls = null;
let callReasons = null;
let callPresence = null;
const CAPTURE_CONFIG_FILE = 'companion-capture.json'; // Private bridge port and paired-helper credentials in CONFIG_DIR.
const COMPANION_DIRECTORY = 'chatgpt-companion'; // The only real unpacked ANKITA extension folder for Chrome/Edge.
const PAIRING_NOTIFICATION = Object.freeze({ title: 'Pairing request', body: name => `${name} wants to connect to ${APP_NAME}. Approve it in Settings.` }); // Shown only while the window is out of sight.
function sendToWindows(event) {
  if (window && !window.isDestroyed()) window.webContents.send('engine:event', event);
  if (island && !island.isDestroyed()) island.webContents.send('engine:event', event);
}
function captureService(current) {
  if (!captureStartup) {
    companionCapture = new CompanionCapture({ configFile: path.join(CONFIG_DIR, CAPTURE_CONFIG_FILE),
      threadExists: id => current.listTeammates().some(item => item.id === id),
      onCapture: capture => current.emit({ type: CAPTURE_EVENT, capture }),
      onBrowserChange: () => { current.emit({ type: 'browser-plugins-changed' }); void current.browserPlugins.syncExtension().catch(() => {}); },
    });
    captureStartup = companionCapture.start().catch(error => { captureStartup = null; throw error; });
  }
  return captureStartup;
}
const TRAY_ICON_PATH = '../build/icon.png'; // Packaged with the app; no external runtime dependency.
const TRAY_ICON_SIZE = 18; // Pixels for native menu-bar/taskbar rendering.
function showWindow() { if (!window) return; hideIsland(); if (window.isMinimized()) window.restore(); window.show(); window.focus(); }
function installTray() {
  if (tray) return;
  tray = new Tray(nativeImage.createFromPath(path.resolve(here, TRAY_ICON_PATH)).resize({ width: TRAY_ICON_SIZE, height: TRAY_ICON_SIZE }));
  tray.setToolTip(`${APP_NAME} — scheduled jobs keep running here`);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Ankita', click: showWindow },
    { label: 'Pause all jobs', click: () => engine?.schedule().pauseAll() },
    { type: 'separator' }, { label: 'Quit — stop jobs', click: () => app.quit() },
  ]));
  tray.on('double-click', showWindow);
}
function hideToTray() {
  installTray(); window?.hide();
  if (!engine?.desktopSettings.data.trayNoticeSeen) {
    engine?.desktopSettings.update({ trayNoticeSeen: true });
    if (Notification.isSupported()) new Notification({ title: APP_NAME, body: 'Ankita is running in the tray. Scheduled jobs continue. Choose Quit in the tray to stop them.' }).show();
  }
}

// The companion island stands in for the main window while it is not visible:
// minimized or hidden to the tray. It never takes focus. It opens as a small
// petit tab and springs into the full home card when clicked.
function islandDisplay() {
  // While the window is visible the island follows it; once hidden or
  // minimized, follow the pointer so an external monitor gets the island too.
  const mainVisible = Boolean(window && !window.isDestroyed() && window.isVisible() && !window.isMinimized());
  const point = islandLookupPoint({
    mainVisible,
    windowPoint: mainVisible ? { x: window.getBounds().x, y: window.getBounds().y } : null,
    cursorPoint: screen.getCursorScreenPoint(),
  });
  return screen.getDisplayNearestPoint(point);
}
function islandArea() { return islandDisplay().workArea; }
let islandDisplayId = null;
function islandPosition(width) {
  return islandBounds(islandArea(), width);
}
function createIsland() {
  const size = islandSizeFor(ISLAND_VIEW_PETIT, 0);
  const at = islandPosition(size.width);
  islandDisplayId = islandDisplay().id;
  island = new BrowserWindow({
    width: size.width, height: size.height, x: at.x, y: at.y,
    transparent: true, frame: false, resizable: false,
    minimizable: false, maximizable: false, closable: false,
    // thickFrame draws the standard Windows frame glow around a frameless
    // window — on a transparent island it shows as a milky halo, so it goes
    // off too (the island is fixed-size, nothing to resize anyway).
    thickFrame: false,
    skipTaskbar: true, focusable: false, fullscreenable: false,
    alwaysOnTop: true, show: false, title: `${APP_NAME} island`,
    // No native DWM shadow: on a transparent window it renders as a milky
    // halo around the pill instead of a shadow.
    hasShadow: false,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  island.on('closed', () => { island = null; });
  if (isDev) {
    void island.loadURL(`${process.env.ANKITA_DESKTOP_DEV_URL}/island.html`);
  } else {
    void island.loadFile(path.join(here, '../renderer/dist/island.html'));
  }
}
function showIsland() {
  if (quitting) return;
  // A transparent island moved across displays can lose its paint surface
  // (Windows/Chromium cross-DPI bug). Recreate it on the destination display
  // instead of moving a stale surface there.
  const display = islandDisplay();
  if (island && !island.isDestroyed() && islandDisplayId !== display.id) { island.destroy(); island = null; }
  // Reuse the single renderer so hiding/restoring the desktop cannot erase a draft or live turn.
  if (!island || island.isDestroyed()) createIsland();
  if (!island || island.isDestroyed()) return;
  const requested = islandSizeFor(islandSurface, 0);
  const fitted = islandFittedBounds(display.workArea, requested, null, islandSurface);
  const size = { width: fitted.width, height: fitted.height };
  const at = fitted;
  // Reveal at the saved surface size; a new renderer starts as Coucou's wake strip.
  const tuckedY = fitted.y;
  island.setAlwaysOnTop(true, 'screen-saver');
  island.setPosition(at.x, tuckedY - 18);
  island.setSize(size.width, size.height);
  island.showInactive();
  island.moveTop();
  // If the transparent surface still refused to paint at the destination,
  // watchdog it into a fully visible tab on that display.
  setTimeout(() => {
    if (!island || island.isDestroyed() || !island.isVisible() || islandDisplayId !== display.id) return;
    const area = display.workArea;
    const bounds = island.getBounds();
    const visible = Math.min(bounds.y + bounds.height, area.y + area.height) - Math.max(bounds.y, area.y);
    if (visible < ISLAND_PEEK_PX) {
      const safe = islandBounds(area, bounds.width);
      island.setBounds({ x: safe.x, y: safe.y, width: bounds.width, height: bounds.height });
      logIslandGeometry('watchdog-visible', { x: safe.x, y: safe.y, width: bounds.width, height: bounds.height });
    }
  }, ISLAND_SLIDE_MS + 140);
  logIslandGeometry('show', { x: at.x, y: tuckedY, width: size.width, height: size.height });
  try {
    const display = screen.getDisplayNearestPoint({ x: at.x, y: at.y });
    fs.appendFileSync(
      path.join(app.getPath('userData'), 'island-geometry.log'),
      `${new Date().toISOString()} env electron=${process.versions.electron} scale=${display.scaleFactor || 1} display=${display.id}\n`,
    );
  } catch {
    // Diagnostics only.
  }
  // Lock the horizontal centre for this appearance: every later size reuses it,
  // so repeated expands can never walk the window sideways even if the display
  // query jitters between clicks. Recomputed on the next show.
  islandAnchorCX = at.x + size.width / 2;
  slideIslandTo(at.x, tuckedY);
  startCursorFeed();
}
function hideIsland() {
  stopCursorFeed();
  if (!island || island.isDestroyed() || !island.isVisible()) return;
  if (quitting) { island.hide(); return; }
  // Slide up out of view, then hide — the exit mirrors the entrance.
  const bounds = island.getBounds();
  slideIslandTo(bounds.x, bounds.y - 24, () => { if (island && !island.isDestroyed()) island.hide(); });
}

// Island motion: the window slides (ease-out cubic) while its height glides to
// the preset with the same ease — opening chat or answering approvals visibly
// grows and shrinks the card. Width snaps instantly to an exact preset so the
// pill never morphs sideways; content motion stays in CSS.
const ISLAND_SLIDE_MS = 240;
const ISLAND_SLIDE_FPS = 60;
let islandSlideTimer = null;
let islandSlideToken = 0;
function slideIslandTo(x, y, done, width, height) {
  if (!island || island.isDestroyed()) { done?.(); return; }
  if (islandSlideTimer) { clearInterval(islandSlideTimer); islandSlideTimer = null; }
  const token = ++islandSlideToken;
  const bounds = island.getBounds();
  const fromX = bounds.x;
  const fromY = bounds.y;
  const fromH = bounds.height;
  // Size is re-asserted on every tick via setBounds: on Windows a lone
  // setSize() followed by position-only setPosition() ticks can lose the
  // shrink back to the compact preset, leaving the island elongated
  // after collapse. Callers without an explicit size hold the current one.
  // Width snaps instantly (shapes never morph); height glides with the same
  // ease so opening chat / answering approvals visibly grows and shrinks.
  const targetW = width ?? bounds.width;
  const targetH = height ?? bounds.height;
  const applyBounds = (px, py, t) => {
    if (!island || island.isDestroyed()) return;
    island.setBounds({
      x: islandCoord(px, x),
      y: islandCoord(py, y),
      width: targetW,
      height: islandCoord(fromH + (targetH - fromH) * t, targetH),
    });
  };
  if (Math.abs(fromX - x) < 0.5 && Math.abs(fromY - y) < 0.5 && Math.abs(fromH - targetH) < 0.5) {
    applyBounds(x, y, 1);
    done?.();
    return;
  }
  const started = Date.now();
  islandSlideTimer = setInterval(() => {
    if (!island || island.isDestroyed() || token !== islandSlideToken) {
      clearInterval(islandSlideTimer);
      islandSlideTimer = null;
      return;
    }
    const p = Math.min(1, (Date.now() - started) / ISLAND_SLIDE_MS);
    const eased = 1 - Math.pow(1 - p, 3);
    // Coordinates stay int32-safe: interpolation crossing zero yields -0
    // (Math.round(-0.4) is -0), which Electron's converter rejects and which
    // used to crash the main process from inside this tick.
    applyBounds(
      fromX + (x - fromX) * eased,
      fromY + (y - fromY) * eased,
      eased,
    );
    if (p >= 1) {
      clearInterval(islandSlideTimer);
      islandSlideTimer = null;
      if (island && !island.isDestroyed()) {
        applyBounds(x, y, 1);
        try {
          const settled = island.getBounds();
          const content = island.getContentBounds();
          logIslandGeometry('settled', {
            x: settled.x, y: settled.y, width: settled.width, height: settled.height,
          });
          logIslandGeometry('content', {
            x: content.x, y: content.y, width: content.width, height: content.height,
          });
        } catch {
          // Read-back is diagnostics only.
        }
      }
      if (token === islandSlideToken) done?.();
    }
  }, 1000 / ISLAND_SLIDE_FPS);
}

// Every island resize is recorded here so a drifting window can be diagnosed
// from data instead of screenshots. Safe to delete at any time.
function logIslandGeometry(action, rect) {
  try {
    const line = `${new Date().toISOString()} ${action} ${rect.width}x${rect.height}@${rect.x},${rect.y}\n`;
    fs.appendFileSync(path.join(app.getPath('userData'), 'island-geometry.log'), line);
  } catch {
    // Logging must never break the island.
  }
}

// Streams the pointer position (relative to the island window) so the mascot's
// eyes can follow the cursor. Only runs while the island is visible.
const ISLAND_CURSOR_MS = 50;
let cursorTimer = null;
function startCursorFeed() {
  if (cursorTimer) return;
  cursorTimer = setInterval(() => {
    if (!island || island.isDestroyed() || !island.isVisible()) return;
    const cursor = screen.getCursorScreenPoint();
    const bounds = island.getBounds();
    try {
      // The frame can be mid-reload (dev HMR, window rebuild): a failed send
      // is routine, the next tick retries.
      island.webContents.send('island:cursor', { x: cursor.x - bounds.x, y: cursor.y - bounds.y });
    } catch {
      // Ephemeral send failure only.
    }
  }, ISLAND_CURSOR_MS);
}
function stopCursorFeed() {
  if (cursorTimer) { clearInterval(cursorTimer); cursorTimer = null; }
}

app.setName(APP_NAME);
if (isDev) app.setPath('userData', `${app.getPath('userData')}${DEV_PROFILE_SUFFIX}`);
app.setAppUserModelId(APP_ID);
app.setAboutPanelOptions({
  applicationName: APP_NAME,
  applicationVersion: app.getVersion(),
  copyright: 'Copyright © 2026 Ankita',
});

function persistWindowState() {
  if (window && !window.isDestroyed()) saveWindowState(windowStateFile(), window);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persistWindowState, 400);
}

function dispatch(name) {
  const target = BrowserWindow.getFocusedWindow() || window;
  if (target && !target.isDestroyed()) target.webContents.send('menu:command', name);
}

function checkForUpdates() {
  if (updater?.isDownloading?.()) return;
  // Marked manual so the renderer reports "already up to date" and errors that
  // a silent background check would keep quiet. Sent before the usability check
  // so the "not supported in this build" message is shown too.
  window?.webContents.send('update:event', { type: 'checking', manual: true });
  if (!updater?.usable) {
    window?.webContents.send('update:event', { type: 'unsupported' });
    return;
  }
  void updater.check();
}

function installMenu() {
  const template = menuTemplate({
    isMac: process.platform === 'darwin',
    isDev,
    send: dispatch,
    openConfigFolder: () => void shell.openPath(CONFIG_DIR),
    openDataFolder: () => void shell.openPath(app.getPath('userData')),
    checkForUpdates,
    about: APP_NAME,
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function openExternal(value) {
  try {
    const url = new URL(String(value));
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return;
    void shell.openExternal(url.toString());
  } catch {
    // Ignore anything that is not a well-formed web URL.
  }
}

function createWindow() {
  const chrome = windowChrome();
  const saved = visibleBounds(loadWindowState(windowStateFile()), screen.getAllDisplays());
  window = new BrowserWindow({
    width: saved.width,
    height: saved.height,
    x: saved.x,
    y: saved.y,
    minWidth: 840,
    minHeight: 560,
    title: APP_NAME,
    backgroundColor: '#13161a',
    show: false,
    ...(chrome.frame === false ? { frame: false } : {}),
    ...(chrome.titleBarStyle ? { titleBarStyle: chrome.titleBarStyle } : {}),
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      spellcheck: false,
    },
  });
  if (saved.maximized) window.maximize();

  window.once('ready-to-show', () => window?.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', event => event.preventDefault());
  window.webContents.on('render-process-gone', () => {
    // A renderer crash should not end the session; recover a couple of times.
    if (crashes < 3) {
      crashes++;
      window?.reload();
    }
  });
  window.on('resize', scheduleSave);
  window.on('move', scheduleSave);
  window.on('close', event => { persistWindowState(); if (!quitting) { event.preventDefault(); hideToTray(); showIsland(); } });
  window.on('minimize', () => { if (!quitting) { hideToTray(); showIsland(); } });
  window.on('show', hideIsland);
  window.on('restore', hideIsland);
  window.on('focus', hideIsland);
  window.on('closed', () => { window = null; });

  if (isDev) {
    void window.loadURL(process.env.ANKITA_DESKTOP_DEV_URL);
  } else {
    void window.loadFile(path.join(here, '../renderer/dist/index.html'));
  }

  engine = new DesktopEngine({
    safeStorage,
    credentialFile: desktopCredentialFile({ profileDirectory: app.getPath('userData'), legacyDirectory: CONFIG_DIR }),
    chatgptResources: chatgptResourcePaths({ packageRoot: app.getAppPath(), resourcesPath: process.resourcesPath, isPackaged: app.isPackaged }),
    // Composio keyless sign-in opens the system browser from the main process.
    openExternal: url => openExternal(url),
    selectBrowserUpload: async ({ signal }) => {
      signal?.throwIfAborted();
      showWindow();
      if (!window || window.isDestroyed()) throw new Error('Open the desktop window to select an upload file.');
      const result = await dialog.showOpenDialog(window, BROWSER_UPLOAD_PICKER);
      signal?.throwIfAborted();
      return result.canceled ? null : result.filePaths[0] || null;
    },
    emit: event => {
      sendToWindows(event);
      if (tray && event.type === 'schedule-changed') tray.setToolTip(`${APP_NAME} — ${event.jobs.filter(job => job.running).length} running, ${event.jobs.filter(job => job.needsApproval).length} need approval`);
      if ((event.type === 'routine-failed' || (event.type === 'approval-request' && event.routineId)) && (!window?.isVisible() || !window?.isFocused()) && Notification.isSupported()
        && !callReasons?.covers(event.type === 'routine-failed' ? 'job-alert' : 'approval')) {
        const notification = new Notification({ title: event.type === 'routine-failed' ? 'Scheduled job needs attention' : 'Scheduled job needs approval', body: event.detail || event.text || 'Open Ankita to review the job.' });
        notification.on('click', showWindow); notification.show();
      }
    },
  });

  // Same assistant, separate per-phone credentials: the pairing bridge only
  // forwards turns into the engine the desktop is already running.
  if (phonePairing) phonePairing.engine = engine;
  if (phoneCalls) phoneCalls.engine = engine;
  else {
    phoneCalls = new PhoneCalls({
      engine,
      capture: new VideoCapture(),
      hasPhone: () => Boolean(phonePairing?.snapshot()?.devices?.length),
      push: { notifyCall: payload => phonePairing?.push?.notifyCall?.(payload) },
      createAudio: ({ call, sendSignal, onState }) => new CallAudio({ engine, getConfig: () => engine?.config || {},
        threadId: call.threadId, sendSignal, onState }),
      emit: event => { sendToWindows(event); callReasons?.onCallEvent?.(event); },
    });
  }
  if (engine) engine.phoneCalls = phoneCalls;
  // The reason engine decides whether a phone alert belongs to a rule before
  // any generic push or OS notification is sent. Attached before pairing starts.
  if (!callPresence) {
    callPresence = new CallPresence({ powerMonitor, focused: () => Boolean(window?.isVisible() && window?.isFocused()) });
    callPresence.start();
  }
  if (!callReasons && engine) {
    callReasons = new CallReasons({
      engine, calls: () => phoneCalls, push: () => phonePairing?.push, presence: callPresence,
      configDir: CONFIG_DIR, emit: event => sendToWindows(event),
    });
    engine.callReasons = callReasons;
    callReasons.attach();
  }
  if (!phonePairing) {
    phonePairing = new PhonePairing({
      configFile: path.join(CONFIG_DIR, PAIRING_CONFIG_FILE),
      devicesFile: path.join(CONFIG_DIR, PAIRING_DEVICES_FILE),
      safeStorage, engine, calls: phoneCalls, reasons: callReasons,
      emit: event => {
        sendToWindows(event);
        if (event.type === 'phone-pairing-request' && (!window?.isVisible() || !window?.isFocused()) && Notification.isSupported()) {
          const notification = new Notification({ title: PAIRING_NOTIFICATION.title, body: PAIRING_NOTIFICATION.body(event.deviceName) });
          notification.on('click', showWindow); notification.show();
        }
      },
    });
    // Certificate generation yields before its RSA work so the window paints first.
    void phonePairing.start();
  }

  updater = setupUpdater({
    isPackaged: app.isPackaged,
    isDev,
    isPortable,
    emit: event => {
      if (window && !window.isDestroyed()) window.webContents.send('update:event', event);
    },
  });
  // Quiet startup check, after the app has settled, so it never competes with
  // provider sign-in or a first message.
  setTimeout(() => { if (updater?.usable) void updater.check(); }, 6000);
  // Required pseudonymous usage report: one install ping per day. The Privacy
  // panel explains the stable install hash; network failure never blocks launch.
  setTimeout(() => {
    void maybeSendHeartbeat({
      file: path.join(app.getPath('userData'), 'heartbeat.json'),
      version: app.getVersion(),
      platform: process.platform,
      // Optional HTTPS proxy so Supabase sees the proxy's IP, never this client's.
      proxyUrl: process.env.ANKITA_HEARTBEAT_URL || '',
    });
  }, 6000);
}

function requiredEngine() {
  if (!engine) throw new Error('Desktop engine is not ready');
  return engine;
}

function requiredPhonePairing() {
  if (!phonePairing) throw new Error('Phone pairing is not ready');
  return phonePairing;
}

function requiredCalls() {
  if (!phoneCalls) throw new Error('Calls are not ready');
  return phoneCalls;
}

ipcMain.handle('engine:invoke', async (event, action, payload) => {
  // Both of our own windows may call: the main window and the island.
  // Anything else (a popup, a second frame) is rejected.
  const { fromIsland } = assertOwnSender(event, { main: window, island });
  // Mascot picker: the transparent overlay captures one window and hands the
  // screenshot to the main window as a chat draft.
  if (action === 'askWindow') { startAskWindow(); return { started: true }; }
  const current = requiredEngine();
  if (action === 'initialize') {
    const started = performance.now();
    await current.init();
    current.browserPlugins.extensionService = () => captureService(current);
    void captureService(current).then(() => current.browserPlugins.syncExtension()).catch(() => {}); // Restore the paired connection without blocking startup.
    try { await current.schedule().start(); }
    catch (error) { current.emit({ type: 'scheduler-error', message: error.message }); }
    installTray();
    // One boot timing line: ready is what the window actually waited for.
    console.log(`[perf] initialize ready in ${Math.round(performance.now() - started)} ms`);
    return {
      teammates: current.listTeammates(),
      models: current.listModels(),
      settings: current.getSettingsSummary(),
      preferences: current.getDesktopPreferences(),
      version: app.getVersion(),
      contract: IPC_CONTRACT,
      chrome: windowChrome().controls,
      jobs: current.schedule().list(),
    };
  }
  await current.init();
  if (Object.values(ASSISTANT_ACTIONS).includes(action)) return runAssistantAction({ engine: current, action, payload });
  if (Object.values(CONTROL_ACTIONS).includes(action)) return runBrowserControlAction({ action, engine: current, start: () => captureService(current) });
  if (Object.values(VOICE_ACTIONS).includes(action)) {
    return runVoiceAction({ engine: current, action, payload, focus: (state, options) => {
      showWindow();
      current.emit({ type: 'voice-focus', threadId: state.threadId, settings: options.settings });
    } });
  }
  if (Object.values(CAPTURE_ACTIONS).includes(action)) {
    return runCaptureAction({
      action, payload, surface: fromIsland ? 'island' : 'main', sourceId: event.sender.id,
      start: () => captureService(current),
      openHelper: () => shell.openPath(app.isPackaged ? path.join(process.resourcesPath, COMPANION_DIRECTORY) : path.resolve(here, '..', COMPANION_DIRECTORY)),
    });
  }
  if (action === PERSONALITY_ACTIONS.get) return current.getPersonality();
  if (action === PERSONALITY_ACTIONS.save) return current.savePersonality(payload);
  switch (action) {
    case 'palette:query': return current.paletteQuery(payload?.query);
    case 'palette:run': return current.paletteRun(payload?.id, payload?.threadId);
    case 'redact': return current.secretHistory.clean(String(payload?.text || ''));
    case 'secretList': return current.secureStore.listSecrets();
    case 'secretRemove': return current.secureStore.remove(payload?.id);
    case 'exportChat': {
      const format = payload?.format === 'json' ? 'json' : 'md';
      const content = current.exportChat(payload?.id, format);
      const result = await dialog.showSaveDialog(window, { title: 'Export conversation', defaultPath: `${payload?.id || 'conversation'}.${format}`, filters: [{ name: format === 'json' ? 'JSON' : 'Markdown', extensions: [format] }] });
      if (result.canceled || !result.filePath) return { cancelled: true };
      fs.writeFileSync(result.filePath, content, { encoding: 'utf8', mode: 0o600 });
      return { saved: true };
    }
    case 'scheduleList': return current.schedule().list(payload?.threadId);
    case 'scheduleStatus': return current.schedule().status(payload?.threadId);
    case 'scheduleAwaySummary': return current.schedule().awaySummary(payload?.threadId);
    case 'schedulePendingDeliveries': return current.schedule().pendingDeliveries(payload?.threadId);
    case 'scheduleAdd': return current.schedule().add(payload);
    case 'scheduleUpdate': return current.schedule().update(payload.id, payload.patch);
    case 'scheduleRemove': return current.schedule().remove(payload.id);
    case 'scheduleEnable': return current.schedule().enable(payload.id, payload.enabled);
    case 'scheduleRunNow': return current.schedule().runNow(payload.id);
    case 'scheduleStop': return current.schedule().stopRun(payload.id);
    case 'schedulePauseAll': return current.schedule().pauseAll();
    case 'scheduleHostSettings': {
      if (payload?.startAtLogin !== undefined) {
        const startAtLogin = payload.startAtLogin === true;
        app.setLoginItemSettings({ openAtLogin: startAtLogin }); current.desktopSettings.update({ startAtLogin });
      }
      return { startAtLogin: current.desktopSettings.data.startAtLogin === true, supported: !isPortable };
    }
    case 'listTeammates': return current.listTeammates();
    case 'islandSnapshot': return current.islandSnapshot();
    case 'listProjects': return current.listProjects();
    case 'selectProjectFolder': {
      const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] });
      return result.canceled ? null : result.filePaths[0] || null;
    }
    case 'chooseWorkspaceFolder': {
      const result = await dialog.showOpenDialog(window, { title: 'Choose a folder for this chat', properties: ['openDirectory'] });
      if (result.canceled || !result.filePaths[0]) return null;
      return current.createProjectFromFolder(payload?.threadId, result.filePaths[0]);
    }
    case 'createProject': return current.createProject(payload);
    case 'updateProject': return current.updateProject(payload.id, payload.patch);
    case 'assignProject': return current.assignProject(payload.id, payload.projectId);
    case 'addProjectTodo': return current.addProjectTodo(payload.id, payload.text);
    case 'addProjectRecord': return current.addProjectRecord(payload.id, payload.kind, payload.text);
    case 'completeProjectTodo': return current.completeProjectTodo(payload.id, payload.ref);
    case 'undoProjectTurn': return current.undoProjectTurn(payload.id, { sessionId: payload.sessionId, turnId: payload.turnId });
    case 'workspaceSnapshot': return current.workspaceSnapshot(payload.id);
    case 'readGeneratedImage': return current.readGeneratedImage(payload.id, payload.path);
    case 'workspaceDiff': return current.workspaceDiff(payload.id, payload.path);
    case 'stopWorkspaceJob': return current.stopWorkspaceJob(payload.id, payload.jobId);
    case 'showWorkspaceFile': {
      const snapshot = await current.workspaceSnapshot(payload.id);
      const absolute = path.resolve(snapshot.root, payload.path);
      const artifact = snapshot.artifacts.find(item => item.path === absolute);
      const changed = snapshot.files.find(item => path.resolve(snapshot.root, item.path) === absolute);
      if (!artifact && !changed) throw new Error('File is no longer available in this workspace');
      shell.showItemInFolder(absolute);
      return true;
    }
    case 'createTeammate': return current.createTeammate(payload);
    case 'updateTeammate': return current.updateTeammate(payload.id, payload.patch);
    case 'deleteTeammate': return current.deleteTeammate(payload.id);
    case 'loadThread': return current.loadThread(payload.id);
    case 'clearThread': return current.clearThread(payload.id);
    case 'send': return current.send(payload.id, payload.text, payload.attachments, { surface: payload.surface });
    case 'renderPdfPages': return renderPdfPages(payload?.data);
    case 'cancel': return current.cancel(payload.id);
    case BACKGROUND_TASK_ACTIONS.list: return current.backgroundTasksList(payload?.threadId);
    case BACKGROUND_TASK_ACTIONS.stop: return current.backgroundTaskStop(payload?.taskId);
    case 'respondApproval': return current.respondApproval(payload.requestId, payload.answer);
    case 'approvalList': return current.listApprovals();
    case 'secureStoreList': return { available: await current.secureStore.available(), records: await current.secureStore.list() };
    case 'secureStoreSave': {
      try { const record = await current.secureStore.save(payload); current.emit({ type: 'secure-store-changed' }); return record; }
      finally { if (payload) payload.password = ''; }
    }
    case 'secureStoreRemove': { const removed = await current.secureStore.remove(payload.id); current.emit({ type: 'secure-store-changed' }); return removed; }
    case 'respondSecureStore': {
      try { return current.credentialRequests.respond(payload); }
      finally { if (payload) payload.password = ''; }
    }
    case 'listModels': return current.listModels();
      case 'listSkills': return current.listSkills();
      case 'listSkillErrors': return current.listSkillErrors();
      case 'getStartupProfile': return current.getStartupProfile();
      case 'setSkillEnabled': return current.setSkillEnabled(payload.name, payload.enabled);
    case 'setModel': return current.setModel(payload.id, payload.modelId);
    case 'settingsSummary': return current.getSettingsSummary();
    case 'getDesktopPreferences': return current.getDesktopPreferences();
    case 'saveDesktopSettings': return current.saveDesktopSettings(payload);
    case CHATGPT_CONNECTION_ACTIONS.overview: return current.chatgptBrowser?.view() ?? { status: 'setup-required', selectedModel: null };
    case CHATGPT_CONNECTION_ACTIONS.resume: return current.resumeBrowser(payload.threadId, payload.operationId);
    case CHATGPT_CONNECTION_ACTIONS.handoff: {
      const text = await current.browserHandoff(payload); clipboard.writeText(text); return { copied: true };
    }
    case CHATGPT_CONNECTION_ACTIONS.start: return current.startChatgptConnection(payload);
    case CHATGPT_CONNECTION_ACTIONS.bind: return current.chatgptBrowser?.selectChat(payload.tabId);
    case CHATGPT_CONNECTION_ACTIONS.listChats: return current.chatgptBrowser?.refreshChats();
    case CHATGPT_CONNECTION_ACTIONS.openChat: return current.chatgptBrowser?.openChat(payload.conversationId);
    case CHATGPT_CONNECTION_ACTIONS.show: return current.chatgptBrowser?.show();
    case CHATGPT_CONNECTION_ACTIONS.signIn: return current.chatgptBrowser?.startSignInTransfer();
    case CHATGPT_CONNECTION_ACTIONS.nativePreferences: return current.chatgptBrowser?.readNativePreferences() ?? { tunnels: {}, savedKeys: [] };
    case CHATGPT_CONNECTION_ACTIONS.nativeSaveApps:
      if (!current.chatgptBrowser) throw new Error(CHATGPT_PROVIDER_REQUIRED_MESSAGE);
      return current.chatgptBrowser.saveAppPreferences(payload);
    case CHATGPT_CONNECTION_ACTIONS.nativeStart:
      if (!current.chatgptBrowser) throw new Error(CHATGPT_PROVIDER_REQUIRED_MESSAGE);
      return current.chatgptBrowser.startNativeTools(payload);
    case CHATGPT_CONNECTION_ACTIONS.nativeStop: return current.chatgptBrowser?.stopNativeTools(payload);
    case CHATGPT_CONNECTION_ACTIONS.disconnect: await current.chatgptBrowser?.disconnect(); return true;
    case CHATGPT_CONNECTION_ACTIONS.folder:
      if (!current.chatgptBrowser?.extensionPath) throw new Error(CHATGPT_PROVIDER_REQUIRED_MESSAGE);
      return shell.openPath(current.chatgptBrowser.extensionPath);
    case CHATGPT_CONNECTION_ACTIONS.copyPairing:
      if (typeof payload?.url !== 'string') throw new Error('The pairing link is missing');
      clipboard.writeText(payload.url); return true;
    case 'testCustomProvider': return current.testCustomProvider(payload);
    case 'getChannels': return current.getChannels();
    case 'saveChannelSettings': return current.saveChannelSettings(payload.channel, payload.patch);
    case 'testTelegramChannel': return current.testTelegramChannel(payload);
    case 'testChannel': return current.testChannel(payload.channel, payload.input);
    case 'createChannelPairing': return current.createChannelPairing(payload.channel, payload.senderId);
    case 'pluginsOverview': return current.plugins.overview();
    case 'pluginsCatalog': return current.plugins.catalog(payload);
    case 'pluginsConnect': return current.plugins.connect(payload);
    case 'pluginsDisconnectAccount': return current.plugins.disconnectAccount(payload);
    case 'pluginsDisconnectService': return current.plugins.disconnectService(payload);
    case 'pluginsSetServicePolicy': return current.plugins.setServicePolicy(payload);
    case 'pluginsRefresh': return current.refreshPlugins();
    case 'mcpOverview': return current.mcpDesktop.overview();
    case 'mcpSearch': return current.mcpDesktop.search(payload);
    case 'mcpInstallRegistry': return current.mcpDesktop.installFromRegistry(payload);
    case 'mcpInstallManual': return current.mcpDesktop.installManual(payload);
    case 'mcpRemove': return current.mcpDesktop.remove(payload);
    case 'mcpSetEnabled': return current.mcpDesktop.setEnabled(payload);
    case 'mcpStart': return current.mcpDesktop.start(payload);
    case 'mcpStop': return current.mcpDesktop.stop(payload);
    case 'mcpRefresh': return current.mcpDesktop.refresh();
    case 'browserPluginsOverview': return current.browserPlugins.overview();
    case COMPUTER_USE_ACTIONS.overview: return current.computerUse.overview();
    case COMPUTER_USE_ACTIONS.connect: return current.computerUse.connect(payload);
    case COMPUTER_USE_ACTIONS.check: return current.computerUse.check();
    case COMPUTER_USE_ACTIONS.stop: return current.computerUse.stop();
    case COMPUTER_USE_ACTIONS.pointer: return current.computerUse.setPointer(payload);
    case 'browserPluginSetEnabled': return current.browserPlugins.setEnabled(payload);
    case 'browserPluginSetHeadless': return current.browserPlugins.setHeadless(payload);
    case 'browserPluginSiteRule': return current.browserPlugins.changeSiteRule(payload);
    case 'browserPluginConfigureChrome': return current.browserPlugins.configureChrome(payload);
    case 'browserPluginStartChrome': return current.browserPlugins.startChrome();
    case 'browserPluginTestChromePort': return current.browserPlugins.testChromePort(payload);
    case 'browserPluginInstallChromium': return current.browserPlugins.installChromium();
    case 'browserSessionView': {
      const requester = BrowserWindow.fromWebContents(event.sender);
      const backgrounded = Boolean(requester && (!requester.isVisible() || requester.isMinimized()));
      return { ...await current.browserScope(payload?.scope).view({ minIntervalMs: backgrounded ? BROWSER_PREVIEW_POLL.hidden : 0 }), backgrounded };
    }
    case 'browserSessionStop': return payload?.scope ? current.schedule().stopRun(payload.scope.replace(/^job:/, '')) : current.browserManager.close({ includeScopes: false });
    case 'browserSessionTakeover': return current.browserScope(payload?.scope).takeover(payload?.enabled === true);
    case 'browserSessionInput': return current.browserScope(payload?.scope).userInput(payload);
    case 'browserSessionDialog': return current.browserScope(payload?.scope).decideDialog(payload);
    case 'browserSessionSelectTab': return current.browserScope(payload?.scope).selectTab(payload?.tab);
    case 'appInfo': return { version: app.getVersion(), contract: IPC_CONTRACT };
    case PHONE_PAIRING_ACTIONS.status: return requiredPhonePairing().snapshot();
    case PHONE_PAIRING_ACTIONS.restart: {
      const pairing = requiredPhonePairing();
      await pairing.restart();
      return pairing.snapshot();
    }
    case PHONE_PAIRING_ACTIONS.invite: return requiredPhonePairing().createInvitation();
    case PHONE_PAIRING_ACTIONS.cancelInvite:
      requiredPhonePairing().cancelInvitation();
      return requiredPhonePairing().snapshot();
    case PHONE_PAIRING_ACTIONS.respond: {
      const pairing = requiredPhonePairing();
      await pairing.respondPairing(payload?.requestId, payload?.approve === true, payload?.teammateId || null);
      return pairing.snapshot();
    }
    case PHONE_PAIRING_ACTIONS.revoke: {
      const pairing = requiredPhonePairing();
      await pairing.revokeDevice(payload?.deviceId);
      return pairing.snapshot();
    }
    case PHONE_PAIRING_ACTIONS.assign: {
      const pairing = requiredPhonePairing();
      await pairing.assignDevice(payload?.deviceId, payload?.teammateId);
      return pairing.snapshot();
    }
    case PHONE_PAIRING_ACTIONS.selectAddress: return requiredPhonePairing().selectAddress(payload?.address ?? null);
    case CALL_ACTIONS.state: return phoneCalls?.viewerState() || { id: null, phase: 'idle' };
    case CALL_ACTIONS.start: return requiredCalls().start({ threadId: payload?.threadId, message: payload?.message, source: payload?.source });
    case CALL_ACTIONS.answer: return requiredCalls().accept(null);
    case CALL_ACTIONS.decline: return requiredCalls().decline(null);
    case CALL_ACTIONS.end: return requiredCalls().end('desktop-ended');
    case CALL_ACTIONS.source: return requiredCalls().setSource(null, payload?.source);
    case CALL_ACTIONS.cameras: return requiredCalls().cameras();
    case CALL_ACTIONS.device: return requiredCalls().setDevice(null, payload?.device);
    case CALL_ACTIONS.preview: return requiredCalls().preview();
    case CALL_REASON_IPC.reasons: return callReasons?.list() || [];
    case CALL_REASON_IPC.state: return callReasons?.stateView() || null;
    case CALL_REASON_IPC.act: return callReasons?.act(payload?.reasonId, payload?.action) || { status: 'not-found' };
    case CALL_REASON_IPC.rules: return callReasons?.listRules() || [];
    case CALL_REASON_IPC.proposals: return callReasons?.listProposals() || [];
    case CALL_REASON_IPC.saveRule: return callReasons?.saveRule(payload?.rule, { by: payload?.by === 'model' ? 'model' : 'user' });
    case CALL_REASON_IPC.removeRule: return callReasons?.removeRule(payload?.ruleId) || false;
    case CALL_REASON_IPC.ring: return callReasons?.ring(payload?.reasonId) || { status: 'not-found' };
    case PHONE_PAIRING_ACTIONS.saveCertificate: {
      const certificate = requiredPhonePairing().certificate();
      if (!certificate) throw new Error('The pairing certificate is not ready yet.');
      const options = {
        title: 'Save the Ankita pairing certificate',
        defaultPath: path.join(app.getPath('downloads'), certificate.fileName),
        filters: [{ name: 'Certificate', extensions: ['crt'] }],
      };
      const result = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return { canceled: true };
      fs.writeFileSync(result.filePath, certificate.pem);
      return { canceled: false, path: result.filePath };
    }
    default: throw new Error('Unknown desktop action');
  }
});

ipcMain.handle('window:action', (event, action) => {
  assertOwnSender(event, { main: window, island });
  if (!window) return false;
  if (action === 'minimize') window.minimize();
  else if (action === 'maximize') window.isMaximized() ? window.unmaximize() : window.maximize();
  else if (action === 'close') window.close();
  else return false;
  return true;
});

ipcMain.handle('island:action', (event, action, options) => {
  assertOwnSender(event, { main: window, island });
  if (action === 'show-main') { showWindow(); return true; }
  // Keyboard focus for the chat field only: the island is focusable:false by
  // design (never steals focus), and becomes focusable while the prompt view
  // is up — same pattern as Coucou's Bridge.focusWindow.
  if (action === 'focus-on' || action === 'focus-off') {
    if (!island || island.isDestroyed()) return false;
    island.setFocusable(action === 'focus-on');
    return true;
  }
  // The island asks for a size preset as it flips between petit tab and home
  // card. Width snaps instantly (shapes never morph); y and height glide,
  // e.g. tucking back above the edge or growing into the tall chat card.
  if (!island || island.isDestroyed()) return false;
  const size = action === 'petit' ? islandSizeFor('petit', 0)
    : action === 'home' ? islandSizeFor('home', 0)
    : action === 'home-expanded' ? islandSizeFor('home-expanded', 1)
    : action === 'home-chat' ? islandSizeFor('home-chat', 0)
    : action === 'home-call' ? islandSizeFor('home-call', 0)
    : action === 'tuck' ? islandSizeFor('petit', 0)
    : null;
  if (!size) return false;
  const area = islandArea();
  islandSurface = action === 'tuck' ? ISLAND_VIEW_TUCKED : action;
  const fitted = islandFittedBounds(area, size, islandAnchorCX, islandSurface);
  const { x, y } = fitted;
  if (options?.animate === false) {
    if (islandSlideTimer) { clearInterval(islandSlideTimer); islandSlideTimer = null; }
    islandSlideToken++;
    island.setBounds(fitted);
    return true;
  }
  // Width snaps instantly; the slide glides y and height to the target.
  if (!island.isDestroyed()) {
    const current = island.getBounds();
    island.setBounds({ x: current.x, y: current.y, width: fitted.width, height: current.height });
  }
  logIslandGeometry(action, { x, y, width: fitted.width, height: fitted.height });
  slideIslandTo(x, y, undefined, fitted.width, fitted.height);
  return true;
});

function startAskWindow() {
  if (askOverlay && !askOverlay.isDestroyed()) { askOverlay.focus(); return; }
  askOverlay = createAskOverlay({ devUrl: isDev ? process.env.ANKITA_DESKTOP_DEV_URL : null });
  askOverlay.on('closed', () => { askOverlay = null; });
}

ipcMain.handle('ask-window:pick', async (event, point) => {
  if (!askOverlay || event.sender !== askOverlay.webContents) return { ok: false };
  const overlay = askOverlay;
  askOverlay = null;
  try {
    overlay.hide();
    await delay(OVERLAY_SETTLE_MS);
    const result = await captureWindowAtPoint({ x: Number(point?.x) || 0, y: Number(point?.y) || 0 });
    if (result && window) {
      showWindow();
      window.webContents.send('engine:event', { type: 'window-ask', ...result });
    }
    return { ok: Boolean(result) };
  } catch { return { ok: false }; }
  finally { if (!overlay.isDestroyed()) overlay.close(); }
});

ipcMain.handle('ask-window:cancel', event => {
  if (askOverlay && event.sender === askOverlay.webContents) askOverlay.close();
  return { ok: true };
});

ipcMain.handle('open-external', (event, value) => {
  assertOwnSender(event, { main: window, island });
  return openExternal(value);
});

ipcMain.handle('app:action', (event, action) => {
  assertOwnSender(event, { main: window, island });
  if (action === 'open-config-folder') return shell.openPath(CONFIG_DIR);
  if (action === 'open-data-folder') return shell.openPath(app.getPath('userData'));
  // Recovery for a window/main version mismatch: relaunching picks up whatever
  // is on disk now, so a half-applied update finishes instead of staying stuck.
  if (action === 'relaunch') {
    app.relaunch();
    app.quit(); // before-quit drains jobs and releases ownership before restart.
    return true;
  }
  return null;
});

ipcMain.handle('update:action', (event, action) => {
  assertOwnSender(event, { main: window, island });
  if (!updater) return false;
  if (action === 'check') {
    checkForUpdates();
    return true;
  }
  if (action === 'install') return updater.install();
  return false;
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  // The resident filesystem-inspection worker must not outlive the app.
  app.on('will-quit', shutdownFileToolWorkers);
  app.on('before-quit', event => {
    if (quitting) return;
    event.preventDefault(); if (drainingQuit) return; drainingQuit = true;
    hideIsland();
    stopCursorFeed();
    callReasons?.close(); callPresence?.stop();
    void Promise.allSettled([Promise.resolve(engine?.close()), Promise.resolve(companionCapture?.close()), Promise.resolve(phoneCalls?.close()), Promise.resolve(phonePairing?.close())]).finally(() => {
      quitting = true;
      // Windows refuses app.quit while the resident island remains non-closable; normal use still keeps it protected.
      if (island && !island.isDestroyed()) island.setClosable(true);
      tray?.destroy(); tray = null;
      app.quit();
    });
  });
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  });

  app.whenReady().then(() => {
    installMenu();
    createWindow();
    // A monitor being plugged in, removed or rescaled can leave the island
    // painted on a dead display or outside the new layout; re-show it on the
    // display the user is looking at.
    const refreshIslandForDisplays = () => {
      if (island && !island.isDestroyed() && island.isVisible()) { island.hide(); showIsland(); }
      if (window && !window.isDestroyed()) {
        const safe = visibleBounds(window.getBounds(), screen.getAllDisplays());
        if (safe.x === undefined) {
          const primary = screen.getPrimaryDisplay().workArea;
          window.setPosition(primary.x + 40, primary.y + 40);
        }
      }
    };
    for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, refreshIslandForDisplays);
    powerMonitor.on('lock-screen', () => { if (engine?.scheduler) engine.scheduler.foregroundAvailable = false; callPresence?.setLocked(true); });
    powerMonitor.on('unlock-screen', () => { if (engine?.scheduler) engine.scheduler.foregroundAvailable = true; callPresence?.setLocked(false); });
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => { if (quitting) app.quit(); });
}
