import fs from 'node:fs';
import path from 'node:path';
import { NATIVE_TUNNEL_RESOURCE_DIRECTORY } from '../../src/integrations/chatgpt-browser/native-tunnel.mjs';

const COMPANION_DIRECTORY = 'chatgpt-companion'; // Chrome needs ordinary files outside an Electron ASAR.
const DESKTOP_DIRECTORY = 'desktop'; // Development resources live beside the renderer/electron folders.
const REQUIRED_COMPANION_FILES = Object.freeze(['manifest.json', 'LICENSE-CoS', 'wire.mjs', 'background.mjs', 'extension-background.mjs', 'discovery.mjs', 'sign-in.mjs', 'commands.mjs', 'content.mjs', 'popup.html', 'popup.mjs',
  'browser-helper/background.mjs', 'browser-helper/browser-operations.mjs', 'browser-helper/connection.mjs', 'browser-helper/content.js',
  'browser-helper/content.mjs', 'browser-helper/context-extraction.mjs', 'browser-helper/control-protocol.mjs', 'browser-helper/keyboard.mjs',
  'browser-helper/page-operations.mjs', 'browser-helper/popup-controls.mjs', 'browser-helper/protocol.mjs',
  'upstream/readers.js', 'upstream/request-origins.js', 'upstream/app-mentions.js', 'upstream/delivery.js']); // Complete executable extension entry graph.
export function chatgptResourcePaths({ packageRoot, resourcesPath, isPackaged = false } = {}) {
  if (!path.isAbsolute(packageRoot ?? '') || (isPackaged && !path.isAbsolute(resourcesPath ?? ''))) throw new Error('Discover absolute ChatGPT resource paths from the desktop runtime');
  const root = isPackaged ? resourcesPath : path.join(packageRoot, DESKTOP_DIRECTORY);
  return { resourceRoot: packageRoot, companionPath: path.join(root, COMPANION_DIRECTORY), nativeResourceRoot: path.join(root, NATIVE_TUNNEL_RESOURCE_DIRECTORY) };
}
export function verifyCompanionResources(directory) {
  if (REQUIRED_COMPANION_FILES.some(file => !fs.existsSync(path.join(directory, file)))) throw new Error('The bundled ChatGPT companion is missing required resources');
  return true;
}
