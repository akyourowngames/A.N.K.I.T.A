import test from 'node:test';
import assert from 'node:assert/strict';

test('Chrome receives a ChatGPT window request regardless of its current process state', async () => {
  const module = await import('../../desktop/electron/chatgpt-chrome-launch.mjs').catch(() => ({}));
  assert.equal(typeof module.openChromeSession, 'function', 'the current Chrome profile must receive the requested ChatGPT session');
  const calls = [];
  const options = { platform: 'win32', env: { LOCALAPPDATA: 'C:\\fixture-local', ProgramFiles: 'C:\\fixture-programs' },
    usable: value => value.startsWith('C:\\fixture-programs'), launch: async (file, args) => { calls.push({ file, args }); } };
  assert.equal(await module.openChromeSession('https://chatgpt.com/', options), true);
  assert.equal(calls.length, 1, 'the Chrome command is issued so an existing process can receive the URL');
  assert.ok(calls[0].args.includes('--new-window'));
  assert.ok(calls[0].args.includes('https://chatgpt.com/'));
  assert.equal(await module.openChromeSession('https://chatgpt.com/', options), true);
  assert.equal(calls.length, 2, 'the same command opens Chrome when no process is running');
  assert.match(calls[0].file, /Google\\Chrome\\Application\\chrome.exe$/);
  const control = new AbortController();
  control.abort();
  await assert.rejects(module.openChromeSession('https://chatgpt.com/', { ...options, signal: control.signal }), /abort/i);
  assert.equal(calls.length, 2, 'a cancelled setup cannot launch Chrome afterwards');
});
