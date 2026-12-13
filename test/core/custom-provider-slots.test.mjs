import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-provider-slots-test'));
process.env.CONFIG_DIR = path.join(temp, 'config');
const { loadConfig, CONFIG_DIR } = await import('../../src/core/config.mjs');
const { applyCustomProviderSelection, customProviderModelEntries, customProviderSlots, parseCustomProviderSelector, resolveCustomProvider } = await import('../../src/core/custom-providers.mjs');
const { connectCustomProvider } = await import('../../src/core/bootstrap.mjs');
assert.equal(CONFIG_DIR, process.env.CONFIG_DIR, 'CONFIG_DIR should match process.env');
test.after(() => fs.rmSync(temp, { recursive: true, force: true }));

// loadConfig layers the global config.env over process.env, so a file left by
// an earlier test would leak into the next one. Every test starts from empty.
const envFile = path.join(CONFIG_DIR, 'config.env');
const writeEnv = (...lines) => {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(envFile, lines.join('\n'));
};
test.beforeEach(() => {
  fs.rmSync(envFile, { force: true });
});

test('backwards compatibility: API_BASE/API_KEY treated as slot 1', () => {
  writeEnv('API_BASE=http://localhost:11434/v1', 'API_KEY=secret');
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
  writeEnv(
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
  );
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
  writeEnv(
    'CUSTOM_1_NAME=MyCustom',
    'CUSTOM_1_API_BASE=http://custom.example/v1',
    'CUSTOM_1_API_KEY=custom-key',
    'API_BASE=http://other.example/v1',
    'API_KEY=other-key',
  );
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'MyCustom');
  assert.equal(config.customProvider1ApiBase, 'http://custom.example/v1');
  assert.equal(config.customProvider1ApiKey, 'custom-key');
  assert.equal(config.apiBase, 'http://other.example/v1');
  assert.equal(config.apiKey, 'other-key');
});

test('partially filled slots default missing fields', () => {
  writeEnv(
    'CUSTOM_1_NAME=Partial',
    'CUSTOM_1_API_BASE=http://example.com/v1',
  );
  const config = loadConfig(path.join(temp, '.env'));
  assert.equal(config.customProvider1Name, 'Partial');
  assert.equal(config.customProvider1ApiBase, 'http://example.com/v1');
  assert.equal(config.customProvider1ApiKey, '');
});

test('selecting slot 3 resolves its key and base', () => {
  writeEnv(
    'CUSTOM_3_NAME=LocalThree',
    'CUSTOM_3_API_BASE=http://localhost:11435/v1',
    'CUSTOM_3_API_KEY=slot-three-key',
    'CUSTOM_3_MODEL=llama3',
  );
  const config = loadConfig(path.join(temp, '.env'));
  assert.deepEqual(customProviderSlots(config).map(slot => slot.id), ['custom3']);

  // `custom3` uses the slot's configured model; `custom3/<model>` overrides it.
  const slot = resolveCustomProvider(config, 'custom3');
  assert.equal(slot.name, 'LocalThree');
  assert.equal(slot.apiBase, 'http://localhost:11435/v1');
  assert.equal(slot.apiKey, 'slot-three-key');
  assert.equal(slot.model, 'llama3');
  assert.equal(resolveCustomProvider(config, 'custom3/mistral').model, 'mistral');

  // Applying the selector points the session at slot 3 exactly like API_BASE.
  const selected = applyCustomProviderSelection(config, 'custom3');
  assert.equal(selected.id, 'custom3');
  assert.equal(config.provider, 'custom');
  assert.equal(config.apiBase, 'http://localhost:11435/v1');
  assert.equal(config.apiKey, 'slot-three-key');
  assert.equal(config.model, 'llama3');

  // Unknown, out-of-range and unconfigured selectors are not slot selections.
  assert.equal(resolveCustomProvider(config, 'custom6'), null);
  assert.equal(resolveCustomProvider(config, 'custom2'), null);
  assert.equal(resolveCustomProvider(config, 'gpt-4o'), null);
});

test('connecting a slot uses its key/base and trusts an empty model list', async () => {
  writeEnv(
    'CUSTOM_3_NAME=LocalThree',
    'CUSTOM_3_API_BASE=http://localhost:11435/v1',
    'CUSTOM_3_API_KEY=slot-three-key',
  );
  const config = loadConfig(path.join(temp, '.env'));
  const slot = resolveCustomProvider(config, 'custom3/my-model');
  let options;
  class FakeClient {
    constructor(input) { options = input; }
    async models() { return []; }
  }
  const connection = await connectCustomProvider({ slot, config, model: slot.model, useTools: true, CompatibleClientClass: FakeClient });
  assert.equal(options.apiBase, 'http://localhost:11435/v1');
  assert.equal(options.apiKey, 'slot-three-key');
  assert.equal(options.model, 'my-model');
  assert.equal(connection.model, 'my-model');
  assert.deepEqual(connection.models, []);
});

test('empty env results in empty slots', () => {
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
  assert.deepEqual(customProviderSlots(config), []);
});

test('selectors accept slots with a model and reject lookalikes', () => {
  assert.deepEqual(parseCustomProviderSelector('custom2'), { index: 2, model: '' });
  assert.deepEqual(parseCustomProviderSelector('CUSTOM2/mistral:7b'), { index: 2, model: 'mistral:7b' });
  assert.deepEqual(parseCustomProviderSelector('custom5:foo'), { index: 5, model: 'foo' });
  assert.equal(parseCustomProviderSelector('custom0'), null);
  assert.equal(parseCustomProviderSelector('custom6'), null);
  assert.equal(parseCustomProviderSelector('custom'), null);
  assert.equal(parseCustomProviderSelector('gpt-4o'), null);
});

test('model picker entries list only configured slots', () => {
  writeEnv(
    'CUSTOM_1_NAME=One',
    'CUSTOM_1_API_BASE=http://one.example/v1',
    'CUSTOM_1_MODEL=model-one',
    'CUSTOM_3_NAME=Three',
    'CUSTOM_3_API_BASE=http://three.example/v1',
  );
  const config = loadConfig(path.join(temp, '.env'));
  assert.deepEqual(customProviderModelEntries(config), [
    { id: 'custom1/model-one', name: 'model-one', vendor: 'One', context: null, tools: null, customProvider: 'custom1', apiBase: 'http://one.example/v1' },
    { id: 'custom3', name: 'Three · auto', vendor: 'Three', context: null, tools: null, customProvider: 'custom3', apiBase: 'http://three.example/v1' },
  ]);
});
