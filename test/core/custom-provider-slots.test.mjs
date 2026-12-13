import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-provider-slots-test'));
process.env.CONFIG_DIR = path.join(temp, 'config');
const { loadConfig, CONFIG_DIR } = await import('../../src/core/config.mjs');
assert.equal(CONFIG_DIR, process.env.CONFIG_DIR, 'CONFIG_DIR should match process.env');
test.after(() => { fs.rmSync(temp, { recursive: true, force: true }); fs.rmSync(path.join(os.homedir(), '.copilot-chat-cli', 'config.env'), { force: true }); });

test('backwards compatibility: API_BASE/API_KEY treated as slot 1', () => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(CONFIG_DIR, 'config.env'), 'API_BASE=http://localhost:11434/v1\nAPI_KEY=secret\n');
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'Custom provider 1');
  assert.equal(config.customProvider1ApiBase, 'http://localhost:11434/v1');
  assert.equal(config.customProvider1ApiKey, 'secret');
  assert.equal(config.customProvider2Name, '');
  assert.equal(config.customProvider2ApiBase, '');
  assert.equal(config.customProvider2ApiKey, '');
  assert.equal(config.customProvider3Name, '');
  assert.equal(config.customProvider3ApiBase, '');
  assert.equal(config.customProvider3ApiKey, '');
  assert.equal(config.customProvider4Name, '');
  assert.equal(config.customProvider4ApiBase, '');
  assert.equal(config.customProvider4ApiKey, '');
  assert.equal(config.customProvider5Name, '');
  assert.equal(config.customProvider5ApiBase, '');
  assert.equal(config.customProvider5ApiKey, '');
});

test('CUSTOM_1_* through CUSTOM_5_* env vars are parsed', () => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(CONFIG_DIR, 'config.env'), [
    'CUSTOM_1_NAME=Ollama',
    'CUSTOM_1_API_BASE=http://localhost:11434/v1',
    'CUSTOM_1_API_KEY=ollama-key',
    'CUSTOM_2_NAME=CloudGateway',
    'CUSTOM_2_API_BASE=https://api.example.com/v1',
    'CUSTOM_2_API_KEY=cloud-key',
    'CUSTOM_3_NAME=Ollama2',
    'CUSTOM_3_API_BASE=http://localhost:11435/v1',
    'CUSTOM_3_API_KEY=ollama2-key',
    'CUSTOM_4_NAME=',
    'CUSTOM_4_API_BASE=',
    'CUSTOM_4_API_KEY=',
    'CUSTOM_5_NAME=',
    'CUSTOM_5_API_BASE=',
    'CUSTOM_5_API_KEY=',
  ].join('\n'));
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'Ollama');
  assert.equal(config.customProvider1ApiBase, 'http://localhost:11434/v1');
  assert.equal(config.customProvider1ApiKey, 'ollama-key');
  assert.equal(config.customProvider2Name, 'CloudGateway');
  assert.equal(config.customProvider2ApiBase, 'https://api.example.com/v1');
  assert.equal(config.customProvider2ApiKey, 'cloud-key');
  assert.equal(config.customProvider3Name, 'Ollama2');
  assert.equal(config.customProvider3ApiBase, 'http://localhost:11435/v1');
  assert.equal(config.customProvider3ApiKey, 'ollama2-key');
  assert.equal(config.customProvider4Name, '');
  assert.equal(config.customProvider4ApiBase, '');
  assert.equal(config.customProvider4ApiKey, '');
  assert.equal(config.customProvider5Name, '');
  assert.equal(config.customProvider5ApiBase, '');
  assert.equal(config.customProvider5ApiKey, '');
});

test('CUSTOM_1_* takes precedence over API_BASE/API_KEY', () => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(CONFIG_DIR, 'config.env'), [
    'CUSTOM_1_NAME=MyCustom',
    'CUSTOM_1_API_BASE=http://custom.example/v1',
    'CUSTOM_1_API_KEY=custom-key',
    'API_BASE=http://other.example/v1',
    'API_KEY=other-key',
  ].join('\n'));
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'MyCustom');
  assert.equal(config.customProvider1ApiBase, 'http://custom.example/v1');
  assert.equal(config.customProvider1ApiKey, 'custom-key');
  assert.equal(config.apiBase, 'http://other.example/v1');
  assert.equal(config.apiKey, 'other-key');
});

test('partially filled slots default missing fields', () => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(path.join(CONFIG_DIR, 'config.env'), [
    'CUSTOM_1_NAME=Partial',
    'CUSTOM_1_API_BASE=http://example.com/v1',
  ].join('\n'));
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'Partial');
  assert.equal(config.customProvider1ApiBase, 'http://example.com/v1');
  assert.equal(config.customProvider1ApiKey, '');
});

test('empty env results in empty slots', () => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, '');
  assert.equal(config.customProvider1ApiBase, '');
  assert.equal(config.customProvider1ApiKey, '');
  assert.equal(config.customProvider2Name, '');
  assert.equal(config.customProvider2ApiBase, '');
  assert.equal(config.customProvider2ApiKey, '');
  assert.equal(config.customProvider3Name, '');
  assert.equal(config.customProvider3ApiBase, '');
  assert.equal(config.customProvider3ApiKey, '');
  assert.equal(config.customProvider4Name, '');
  assert.equal(config.customProvider4ApiBase, '');
  assert.equal(config.customProvider4ApiKey, '');
  assert.equal(config.customProvider5Name, '');
  assert.equal(config.customProvider5ApiBase, '');
  assert.equal(config.customProvider5ApiKey, '');
});
