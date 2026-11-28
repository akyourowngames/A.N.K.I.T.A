import fs from 'node:fs';
import { companionManifest, browserWire } from '../services/chatgpt-bridge/config.mjs';

const directory = new URL('../desktop/chatgpt-companion/', import.meta.url);
const browserSource = new URL('../desktop/browser-helper/', import.meta.url);
const browserDestination = new URL('browser-helper/', directory);
const BROWSER_EXTENSION_MODULES = Object.freeze(['background.mjs', 'browser-operations.mjs', 'connection.mjs', 'content.js', 'content.mjs',
  'context-extraction.mjs', 'control-protocol.mjs', 'keyboard.mjs', 'page-operations.mjs', 'popup-controls.mjs', 'protocol.mjs']);
fs.mkdirSync(directory, { recursive: true });
fs.writeFileSync(new URL('manifest.json', directory), JSON.stringify(companionManifest, null, 2) + '\n');
fs.writeFileSync(new URL('extension-background.mjs', directory), '// Generated extension-only service worker; keep browser APIs out of the desktop Node import graph.\nimport \'./background.mjs\';\nimport \'./browser-helper/background.mjs\';\n');
fs.writeFileSync(new URL('wire.mjs', directory), '// Generated from services/chatgpt-bridge/config.mjs; regenerate with scripts/build-chatgpt-companion.mjs.\nexport const wire = Object.freeze(' + JSON.stringify(browserWire, null, 2) + ');\n');
fs.mkdirSync(browserDestination, { recursive: true });
for (const file of BROWSER_EXTENSION_MODULES) fs.copyFileSync(new URL(file, browserSource), new URL(file, browserDestination));
console.log('Generated the unified companion manifest, shared wire config and browser controls.');
