import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import heartbeats, { validHeartbeat } from '../../admin/api/heartbeats.mjs';

const PAYLOAD = { install_id_hash: 'a'.repeat(64), app_version: '2.8.0', platform: 'win32', day: '2026-12-10' };
function createResponse() {
  return { headers: {}, statusCode: 200, body: '',
    setHeader(name, value) { this.headers[name] = value; }, end(value) { this.body = value ?? ''; } };
}
function createRequest(method, body) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))]);
  request.method = method;
  return request;
}
function env(t) {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_SECRET_KEY = 'fixture-secret';
  t.after(() => { delete process.env.SUPABASE_URL; delete process.env.SUPABASE_SECRET_KEY; });
}

test('the proxy accepts only a strict four-field heartbeat and adds upstream credentials', async t => {
  env(t);
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => { calls.push({ url, options }); return { ok: true, status: 201 }; };
  t.after(() => { globalThis.fetch = original; });
  const response = createResponse();
  await heartbeats(createRequest('POST', PAYLOAD), response);
  assert.equal(response.statusCode, 204);
  assert.equal(calls[0].url, 'https://example.supabase.co/rest/v1/heartbeats');
  assert.equal(calls[0].options.headers.apikey, 'fixture-secret');
  assert.deepEqual(JSON.parse(calls[0].options.body), PAYLOAD);
  assert.equal(response.headers['Cache-Control'], 'private, no-store, max-age=0');
});

test('the proxy rejects wrong methods, malformed or oversized bodies and smuggled fields', async t => {
  env(t);
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('upstream must not be called'); };
  t.after(() => { globalThis.fetch = original; });
  const wrongMethod = createResponse();
  await heartbeats(createRequest('GET'), wrongMethod);
  assert.equal(wrongMethod.statusCode, 405);
  const malformed = createResponse();
  await heartbeats(createRequest('POST', 'not json'), malformed);
  assert.equal(malformed.statusCode, 400);
  const smuggled = createResponse();
  await heartbeats(createRequest('POST', { ...PAYLOAD, ip: '1.2.3.4' }), smuggled);
  assert.equal(smuggled.statusCode, 400);
  const oversized = createResponse();
  await heartbeats(createRequest('POST', 'x'.repeat(5000)), oversized);
  assert.equal(oversized.statusCode, 413);
  assert.equal(validHeartbeat({ ...PAYLOAD, day: '10-12-2026' }), null);
  assert.equal(validHeartbeat({ ...PAYLOAD, platform: 'free text' }), null);
});

test('duplicates count as accepted and upstream failures stay opaque', async t => {
  env(t);
  const original = globalThis.fetch;
  let status = 409;
  globalThis.fetch = async () => ({ ok: false, status, body: { cancel: async () => {} } });
  t.after(() => { globalThis.fetch = original; });
  const duplicate = createResponse();
  await heartbeats(createRequest('POST', PAYLOAD), duplicate);
  assert.equal(duplicate.statusCode, 204);
  status = 503;
  const failed = createResponse();
  await heartbeats(createRequest('POST', PAYLOAD), failed);
  assert.equal(failed.statusCode, 502);
  assert.deepEqual(JSON.parse(failed.body), { error: 'upstream_unavailable' });
});
