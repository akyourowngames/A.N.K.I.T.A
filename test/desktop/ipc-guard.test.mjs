import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOwnSender, IPC_SENDER_DENIED } from '../../desktop/electron/ipc-guard.mjs';

function windowWithId(id) {
  const mainFrame = { id: `${id}-main` };
  const sender = { id, mainFrame };
  return { sender, webContents: sender, mainFrame };
}

test('the main window and the island may call, from their top frame only', () => {
  const main = windowWithId('main'), island = windowWithId('island');
  const event = { sender: main.webContents, senderFrame: main.mainFrame };
  assert.deepEqual(assertOwnSender(event, { main, island }), { fromMain: true, fromIsland: false });
  const islandEvent = { sender: island.webContents, senderFrame: island.mainFrame };
  assert.deepEqual(assertOwnSender(islandEvent, { main, island }), { fromMain: false, fromIsland: true });
});

test('foreign renderers and embedded frames are rejected', () => {
  const main = windowWithId('main'), island = windowWithId('island');
  const foreign = windowWithId('popup');
  assert.throws(() => assertOwnSender({ sender: foreign.webContents, senderFrame: foreign.mainFrame }, { main, island }), new RegExp(IPC_SENDER_DENIED));
  const subframe = { sender: main.webContents, senderFrame: { id: 'child-frame' } };
  assert.throws(() => assertOwnSender(subframe, { main, island }), new RegExp(IPC_SENDER_DENIED));
  assert.throws(() => assertOwnSender({ sender: main.webContents, senderFrame: main.mainFrame }, {}), new RegExp(IPC_SENDER_DENIED));
});
