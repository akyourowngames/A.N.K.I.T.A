import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run } from '../../tools/process/run-command.mjs';

const context = (cwd) => ({ ...(cwd ? { cwd } : {}), state: {}, signal: new AbortController().signal });
const printFolder = process.platform === 'win32' ? '(Get-Location).Path' : 'pwd';

test('a missing working folder fails clearly before any command runs', async () => {
  const missing = path.join(os.tmpdir(), `ankita-missing-${process.pid}-${Date.now()}`);
  const result = await run({ command: printFolder }, context(missing));
  assert.match(result, /^Error: working folder ".+" does not exist or is not a folder/);
  assert.doesNotMatch(result, /ENOENT/, 'the failure must name the folder instead of exposing a spawn error');
});

test('a command starts in the explicitly selected folder', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-command-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const result = await run({ command: printFolder, yield_ms: 10000 }, context(directory));
  assert.match(result, /^exit code: 0/m);
  const reported = result.split(/\r?\n/).map(line => line.trim()).filter(Boolean).at(-1) || '';
  // Compare file identity, not spelling: on CI os.tmpdir() yields an 8.3 short
  // name (RUNNER~1) while PowerShell reports the long form of the same folder.
  const asIdentity = p => { try { const s = fs.statSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; } catch { return null; } };
  const reportedId = asIdentity(reported), expectedId = asIdentity(directory);
  assert.ok(reportedId && reportedId === expectedId, `the reported folder is the selected one (reported ${JSON.stringify(reported)}, expected ${JSON.stringify(directory)})`);
});
