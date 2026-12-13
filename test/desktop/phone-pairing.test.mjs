import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { DesktopEngine } from '../../desktop/electron/engine.mjs';
import { PhonePairing, lanAddresses } from '../../desktop/electron/phone-pairing.mjs';
import { parsePairingUri, formatPairingCode, normalizePairingCode, FINGERPRINT_PATTERN, PHONE_PAIRING_ROOT, PHONE_ROUTES, MAX_SESSION_EVENTS } from '../../desktop/shared/phone-pairing.mjs';

const LOOPBACK = '127.0.0.1';
const TEST_LAN_ADDRESS = '192.0.2.10'; // TEST-NET-1: advertised, never dialled.
const SAFE_STORAGE = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async value => Buffer.from(`enc:${value}`),
  decryptStringAsync: async buffer => ({ result: buffer.toString().replace(/^enc:/, '') }),
};

function temporaryDirectory(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ankita-phone-pairing-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

class PhoneAgent {
  constructor(options) {
    this.options = options;
    this.messages = [{ role: 'system', content: 'system' }];
    this.state = {};
    this.model = 'fast';
    this.stopped = false;
    this.release = null;
  }
  async send(text, callbacks) {
    this.messages.push({ role: 'user', content: text });
    callbacks.onMessageStart?.();
    callbacks.onDelta?.('Desktop ');
    if (text.includes('approve')) {
      const allowed = await this.options.confirm('write_file', 'Create notes.txt', {});
      callbacks.onDelta?.(allowed ? 'approved ' : 'denied ');
    }
    if (text.includes('slow')) await new Promise(resolve => { this.release = resolve; });
    if (this.stopped) throw new Error('The reply was stopped');
    callbacks.onDelta?.('reply');
    callbacks.onMessageEnd?.();
    const content = `Desktop reply for ${text}`;
    this.messages.push({ role: 'assistant', content });
    return content;
  }
  cancel() { this.stopped = true; this.release?.(); return true; }
}

async function makeEngine(t) {
  const directory = temporaryDirectory(t);
  const engine = new DesktopEngine({
    teammateFile: path.join(directory, 'teammates.json'),
    settingsFile: path.join(directory, 'settings.json'),
    channelsFile: path.join(directory, 'channels.json'),
    sessionsDir: directory,
    AgentClass: PhoneAgent,
    bootstrap: async () => ({ client: {}, tool: null, models: [{ id: 'fast', tools: true }], model: 'fast', provider: { name: 'test' } }),
    config: { provider: 'test', tools: true, model: '', memoryConsolidation: false },
    mcp: { reconcile: async () => {}, ensureComposio: async () => {}, summaries: () => [], alwaysOnIds: () => [], specs: () => [], has: () => false, closeAll: async () => {} },
  });
  await engine.init();
  t.after(() => engine.close());
  return { engine, directory };
}

async function makePairing(t, { engine, directory }, options = {}) {
  const events = [];
  const service = new PhonePairing({
    configFile: path.join(directory, 'phone-pairing.json'),
    devicesFile: path.join(directory, 'phone-devices.json'),
    safeStorage: SAFE_STORAGE,
    engine,
    calls: options.calls ?? null,
    reasons: options.reasons ?? null,
    addresses: options.addresses ?? [TEST_LAN_ADDRESS],
    hostname: 'ankita-test',
    emit: event => events.push(event),
  });
  await service.start();
  t.after(() => service.close());
  return { service, events };
}

function call(service, pathname, { method = 'GET', body, token, secret, ca, signal, headers = {} } = {}) {
  headers = { ...headers };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  if (secret) headers['x-pair-secret'] = secret;
  return new Promise((resolve, reject) => {
    const request = https.request(`https://${LOOPBACK}:${service.port}${PHONE_PAIRING_ROOT}${pathname}`, {
      method, headers, ca: ca === null ? undefined : ca ?? service.certificate().pem, rejectUnauthorized: true, servername: 'localhost', signal,
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: response.statusCode, text, headers: response.headers, json: response.headers['content-type']?.includes('application/json') && text ? JSON.parse(text) : null });
      });
    });
    request.on('error', reject);
    if (body !== undefined) request.write(JSON.stringify(body));
    request.end();
  });
}

async function waitFor(check, { timeoutMs = 8000, intervalMs = 25 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, intervalMs));
  }
  throw new Error('Timed out waiting for the pairing service');
}

async function pair(service, { name = 'Krish phone', platform = 'android' } = {}) {
  const invitation = await service.createInvitation();
  const started = await call(service, '/pair', { method: 'POST', body: { code: invitation.code, deviceName: name, platform } });
  assert.equal(started.status, 202);
  await service.respondPairing(started.json.requestId, true);
  const claimed = await call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret });
  assert.equal(claimed.status, 200);
  assert.equal(claimed.json.status, 'claimed');
  assert.equal(typeof claimed.json.token, 'string');
  return { token: claimed.json.token, requestId: started.json.requestId, secret: started.json.secret, deviceId: claimed.json.device.id, invitation };
}

test('LAN discovery accepts both IPv4 family shapes and skips unusable adapters', () => {
  const addresses = lanAddresses({
    'Wi-Fi': [{ address: '192.168.1.36', family: 'IPv4', internal: false }],
    Ethernet: [{ address: '10.0.0.5', family: 4, internal: false }],
    Loopback: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
    LinkLocal: [{ address: '169.254.1.2', family: 'IPv4', internal: false }],
    'Wi-Fi 6': [{ address: 'fe80::1', family: 'IPv6', internal: false }],
  });
  assert.deepEqual([...addresses].sort(), ['10.0.0.5', '192.168.1.36']);
});

test('invitation format, local QR generation and LAN-only address', async t => {
  const context = await makeEngine(t);
  const { service, events } = await makePairing(t, context);
  assert.equal(service.state, 'ready');
  assert.equal(service.snapshot().address, `https://${TEST_LAN_ADDRESS}:${service.port}${PHONE_PAIRING_ROOT}`);
  assert.equal(service.snapshot().address.includes('localhost'), false);
  assert.match(service.fingerprint(), FINGERPRINT_PATTERN);

  const invitation = await service.createInvitation();
  assert.match(invitation.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normalizePairingCode(invitation.code), normalizePairingCode(invitation.code.replace('-', '')));
  assert.equal(formatPairingCode(normalizePairingCode(invitation.code)), invitation.code);
  assert.equal(invitation.qr.startsWith('data:image/png;base64,'), true);
  assert.ok(events.some(event => event.type === 'phone-pairing-changed'));
  const parsed = parsePairingUri(invitation.uri);
  assert.deepEqual(parsed, {
    address: service.snapshot().address, origin: `https://${TEST_LAN_ADDRESS}:${service.port}`,
    code: normalizePairingCode(invitation.code), fingerprint: service.fingerprint(), name: 'ankita-test',
  });
  assert.equal(invitation.uri.length < 500, true, 'QR payload stays free of long-lived credentials');
  assert.equal(invitation.uri.includes('Bearer'), false);
});

test('expired, replayed and over-guessed invitations are rejected', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });

  const expired = await service.createInvitation();
  service.invitation.expiresAt = Date.now() - 1;
  const late = await call(service, '/pair', { method: 'POST', body: { code: expired.code, deviceName: 'Phone', platform: 'ios' } });
  assert.equal(late.status, 410);

  const guessed = await service.createInvitation();
  for (let attempt = 0; attempt < 5; attempt++) {
    const wrong = await call(service, '/pair', { method: 'POST', body: { code: 'AAAA-AAAA', deviceName: 'Phone', platform: 'ios' } });
    assert.equal(wrong.status, 403);
  }
  assert.equal(service.snapshot().invitation, null, 'the invitation burns after the attempt limit');
  const afterBurn = await call(service, '/pair', { method: 'POST', body: { code: guessed.code, deviceName: 'Phone', platform: 'ios' } });
  assert.equal(afterBurn.status, 410);

  const single = await service.createInvitation();
  const first = await call(service, '/pair', { method: 'POST', body: { code: single.code, deviceName: 'Phone', platform: 'ios' } });
  assert.equal(first.status, 202);
  const replay = await call(service, '/pair', { method: 'POST', body: { code: single.code, deviceName: 'Other', platform: 'ios' } });
  assert.equal(replay.status, 410, 'a successful scan consumes the invitation');
});

test('approval, rejection, expiry and one-time token claim', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const invitation = await service.createInvitation();
  const started = await call(service, '/pair', { method: 'POST', body: { code: invitation.code, deviceName: 'Krish phone', platform: 'android' } });
  assert.equal(started.status, 202);

  const waiting = await call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret });
  assert.deepEqual(waiting.json, { status: 'pending' });
  assert.equal(service.snapshot().pending.length, 1);
  assert.equal(service.snapshot().devices.length, 0);

  const rejected = await call(service, '/pair', { method: 'POST', body: { code: (await service.createInvitation()).code, deviceName: 'Other phone', platform: 'ios' } });
  assert.equal(rejected.status, 202);
  const other = service.snapshot().pending.find(item => item.requestId === rejected.json.requestId);
  await service.respondPairing(other.requestId, false);
  const denied = await call(service, `/pair/${rejected.json.requestId}`, { secret: rejected.json.secret });
  assert.deepEqual(denied.json, { status: 'rejected' });

  await service.respondPairing(started.json.requestId, true, engine.listTeammates()[0].id);
  const approved = await call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret });
  assert.equal(approved.json.status, 'claimed');
  assert.match(approved.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(service.snapshot().devices.length, 1);
  const replayClaim = await call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret });
  assert.deepEqual(replayClaim.json, { status: 'claimed' }, 'the token is returned exactly once');
  assert.equal(JSON.stringify(service.snapshot()).includes(approved.json.token), false);

  const deviceFile = fs.readFileSync(path.join(directory, 'phone-devices.json'), 'utf8');
  assert.equal(deviceFile.includes(approved.json.token), false);
  assert.match(deviceFile, /"tokenHash":"[0-9a-f]{64}"/);

  const expiring = await service.createInvitation();
  const expiringRequest = await call(service, '/pair', { method: 'POST', body: { code: expiring.code, deviceName: 'Late phone', platform: 'ios' } });
  await service.respondPairing(expiringRequest.json.requestId, true);
  service.pending.get(expiringRequest.json.requestId).expiresAt = Date.now() - 1;
  const expiredClaim = await call(service, `/pair/${expiringRequest.json.requestId}`, { secret: expiringRequest.json.secret });
  assert.deepEqual(expiredClaim.json, { status: 'expired' });
  assert.equal(service.snapshot().devices.length, 1);
});

test('a paired phone runs the real desktop engine, owns its runs and can be revoked', async t => {
  const { engine, directory } = await makeEngine(t);
  const teammates = engine.listTeammates();
  engine.createTeammate({ name: 'Research desk' });
  const { service } = await makePairing(t, { engine, directory });
  const first = await pair(service, { name: 'Krish phone' });

  const capabilities = await call(service, '/capabilities', { token: first.token });
  assert.equal(capabilities.status, 200);
  assert.deepEqual(capabilities.json.tools, ['desktop_run']);
  assert.equal(capabilities.json.version, 1);
  assert.equal(capabilities.json.teammate.id, teammates[0].id);

  const started = await call(service, '/runs', { method: 'POST', token: first.token, body: { version: 1, prompt: 'Summarise the notes' } });
  assert.equal(started.status, 202);
  const finished = await waitFor(async () => {
    const poll = await call(service, `/runs/${started.json.id}?after=0`, { token: first.token });
    return poll.json.status === 'completed' ? poll.json : null;
  });
  assert.equal(finished.reply, 'Desktop reply for Summarise the notes');
  assert.ok(finished.events.some(event => event.type === 'message' && event.detail.includes('Desktop ')));
  assert.ok(engine.loadThread(teammates[0].id).some(message => message.content === 'Desktop reply for Summarise the notes'));

  const second = await pair(service, { name: 'Tablet' });
  const foreignRead = await call(service, `/runs/${started.json.id}`, { token: second.token });
  assert.equal(foreignRead.status, 404, 'another phone cannot read the run');
  const foreignApproval = await call(service, `/runs/${started.json.id}/approvals/${'0'.repeat(36)}`, { method: 'POST', token: second.token, body: { allow: true } });
  assert.equal(foreignApproval.status, 404);
  assert.equal((await call(service, '/capabilities')).status, 401);

  const secondRun = await call(service, '/runs', { method: 'POST', token: second.token, body: { version: 1, prompt: 'Its own reply' } });
  assert.equal(secondRun.status, 202, 'the second phone still works after its own isolation checks');
  await waitFor(async () => { const poll = await call(service, `/runs/${secondRun.json.id}`, { token: second.token }); return poll.json.status === 'completed'; });

  const active = await call(service, '/runs', { method: 'POST', token: first.token, body: { version: 1, prompt: 'slow work' } });
  assert.equal(active.status, 202);
  await service.revokeDevice(first.deviceId);
  assert.equal((await call(service, '/capabilities', { token: first.token })).status, 401);
  assert.equal(service.snapshot().devices.some(device => device.id === first.deviceId), false);
  assert.equal([...service.runs.values()].some(run => run.deviceId === first.deviceId && !run.finished), false, 'revocation cancels active work');
});

test('phone approvals and cancellation flow through the desktop engine', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const phone = await pair(service);

  const approvalRun = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'approve this action' } });
  assert.equal(approvalRun.status, 202);
  const waiting = await waitFor(async () => {
    const poll = await call(service, `/runs/${approvalRun.json.id}`, { token: phone.token });
    return poll.json.pending ? poll.json : null;
  });
  assert.equal(waiting.pending.name, 'write_file');
  assert.match(waiting.pending.detail, /notes\.txt/);
  assert.equal(engine.listApprovals().length, 1);
  const decision = await call(service, `/runs/${approvalRun.json.id}/approvals/${waiting.pending.id}`, { method: 'POST', token: phone.token, body: { allow: true } });
  assert.equal(decision.status, 200);
  const completed = await waitFor(async () => {
    const poll = await call(service, `/runs/${approvalRun.json.id}`, { token: phone.token });
    return poll.json.status === 'completed' ? poll.json : null;
  });
  assert.ok(completed.events.some(event => event.type === 'approval' && event.name === 'write_file'));
  assert.ok(completed.events.some(event => event.type === 'message' && event.detail.includes('approved')));
  assert.equal(engine.listApprovals().length, 0);

  const slow = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'slow work' } });
  assert.equal(slow.status, 202);
  const cancelled = await call(service, `/runs/${slow.json.id}`, { method: 'DELETE', token: phone.token });
  assert.equal(cancelled.status, 200);
  const stopped = await waitFor(async () => {
    const poll = await call(service, `/runs/${slow.json.id}`, { token: phone.token });
    return poll.json.status === 'cancelled' ? poll.json : null;
  });
  assert.ok(stopped.events.some(event => event.type === 'done' && event.detail === 'cancelled'));
});

test('pairing survives restart, keeps the certificate and forgets invitations', async t => {
  const { engine, directory } = await makeEngine(t);
  const first = await makePairing(t, { engine, directory });
  const phone = await pair(first.service);
  const fingerprint = first.service.fingerprint();
  const { port } = first.service;
  await first.service.close();

  const events = [];
  const restored = new PhonePairing({
    configFile: path.join(directory, 'phone-pairing.json'),
    devicesFile: path.join(directory, 'phone-devices.json'),
    safeStorage: SAFE_STORAGE, engine, addresses: [TEST_LAN_ADDRESS], hostname: 'ankita-test',
    emit: event => events.push(event),
  });
  await restored.start();
  t.after(() => restored.close());
  assert.equal(restored.state, 'ready');
  assert.equal(restored.port, port, 'the firewall-friendly port is reused');
  assert.equal(restored.fingerprint(), fingerprint, 'the installed certificate stays valid');
  assert.equal(restored.snapshot().invitation, null);
  assert.equal(restored.snapshot().devices.length, 1);
  assert.equal((await call(restored, '/capabilities', { token: phone.token })).status, 200);
  assert.equal(events.some(event => event.type === 'phone-pairing-changed'), true);

  const config = JSON.parse(fs.readFileSync(path.join(directory, 'phone-pairing.json'), 'utf8'));
  assert.match(config.caKey, /^[A-Za-z0-9+/=]+$/, 'the CA key is encrypted at rest');
  assert.equal(config.caKey.includes('PRIVATE KEY'), false);
});

test('TLS stays strict and browser origins are refused', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  await assert.rejects(call(service, '/pair', { method: 'POST', body: { code: 'AAAA-AAAA', deviceName: 'x', platform: 'y' }, ca: null }), /self-signed|unable to verify|certificate/i);
  await assert.rejects(new Promise((resolve, reject) => {
    https.get(`https://${LOOPBACK}:${service.port}${PHONE_PAIRING_ROOT}/capabilities`, { ca: service.certificate().pem, rejectUnauthorized: true, servername: 'wrong.example' }, resolve).on('error', reject);
  }), /altnames|IP|hostname|certificate/i);
  const origin = await new Promise((resolve, reject) => {
    const request = https.request(`https://${LOOPBACK}:${service.port}${PHONE_PAIRING_ROOT}/pair`, { method: 'POST', ca: service.certificate().pem, headers: { 'content-type': 'application/json', origin: 'https://evil.example' } }, response => {
      const chunks = []; response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    request.on('error', reject); request.end(JSON.stringify({ code: 'AAAA-AAAA', deviceName: 'x', platform: 'y' }));
  });
  assert.equal(origin.status, 403);
});

test('the fixed phone client admits only its served HTTPS origin and certificate hosts', async t => {
  const context = await makeEngine(t);
  const { service } = await makePairing(t, context);
  const page = await call(service, '/phone');
  assert.equal(page.status, 200, 'a phone can open the browser entrypoint');
  assert.match(page.text, /Pair this phone/);
  assert.match(page.headers['content-security-policy'], /connect-src 'self'/);
  assert.equal(page.headers['cache-control'], 'no-store');
  assert.equal((await call(service, '/phone/app.mjs')).status, 200);
  assert.equal((await call(service, '/phone/contract.mjs')).status, 200);
  assert.notEqual((await call(service, '/phone/%2e%2e/%2e%2e/package.json')).status, 200);
  const invitation = await service.createInvitation();
  assert.match(invitation.browserUrl, /^https:\/\/192\.0\.2\.10:\d+\/v1\/ankita-companion\/phone#/);
  assert.ok(invitation.browserQr.startsWith('data:image/png;base64,'));
  const origin = `https://${LOOPBACK}:${service.port}`;
  const started = await call(service, '/pair', { method: 'POST', headers: { origin }, body: { code: invitation.code, deviceName: 'Browser phone', platform: 'browser' } });
  assert.equal(started.status, 202, 'same-origin pairing reaches desktop approval');
  assert.equal((await call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret, headers: { origin } })).json.status, 'pending');
  for (const headers of [
    { origin: 'null' }, { origin: 'https://evil.example' }, { origin: `${origin}0` },
    { host: `rebinding.example:${service.port}`, origin: `https://rebinding.example:${service.port}` },
    { host: `${LOOPBACK}:1` }, { 'sec-fetch-site': 'cross-site' },
  ]) assert.equal((await call(service, '/phone', { headers })).status, 403, JSON.stringify(headers));
  assert.equal((await call(service, '/history', { headers: { origin } })).status, 401, 'origin never replaces bearer authentication');
});

test('history and tasks are assigned-owner only and reviewed context is bounded and single-use', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const other = engine.createTeammate({ name: 'Private desk' }).id;
  const phone = await pair(service);
  const store = engine.assistant().tasks;
  const mine = store.create({ ownerId: owner, goal: 'Continue the trip plan', surface: 'desktop' });
  store.finish(mine.id, { status: 'interrupted' });
  const foreign = store.create({ ownerId: other, goal: 'PRIVATE_OTHER_OWNER', surface: 'channel' });
  store.finish(foreign.id, { status: 'interrupted' });
  await engine.send(owner, 'My visible history'); await engine.waitForTurn(owner);
  await engine.send(other, 'PRIVATE_OTHER_OWNER'); await engine.waitForTurn(other);
  const history = await call(service, '/history', { token: phone.token });
  assert.equal(history.status, 200);
  assert.ok(history.json.messages.some(message => message.content === 'My visible history'));
  assert.equal(JSON.stringify(history.json).includes('PRIVATE_OTHER_OWNER'), false);
  assert.equal((await call(service, `/history?threadId=${other}`, { token: phone.token })).status, 400);
  const tasks = await call(service, '/tasks', { token: phone.token });
  assert.equal(tasks.status, 200);
  assert.ok(tasks.json.tasks.some(task => task.id === mine.id));
  assert.equal(JSON.stringify(tasks.json).includes('PRIVATE_OTHER_OWNER'), false);
  const deniedResume = await call(service, `/tasks/${foreign.id}/resume`, { method: 'POST', token: phone.token, body: { version: 1 } });
  assert.equal(deniedResume.status, 404);
  assert.equal((await call(service, '/context', { method: 'POST', token: phone.token, body: { title: 'Notes', text: 'x'.repeat(7000) } })).status, 400);
  const preview = await call(service, '/context', { method: 'POST', token: phone.token, body: { title: 'Travel notes', text: 'Take the late train.' } });
  assert.equal(preview.status, 201);
  assert.deepEqual(preview.json.context, { title: 'Travel notes', text: 'Take the late train.' });
  const second = await pair(service, { name: 'Different browser' });
  assert.equal((await call(service, '/runs', { method: 'POST', token: second.token, body: { version: 1, prompt: 'Explain this', contextId: preview.json.id } })).status, 404);
  const run = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'Explain this', contextId: preview.json.id } });
  assert.equal(run.status, 202);
  await waitFor(async () => (await call(service, `/runs/${run.json.id}`, { token: phone.token })).json.status === 'completed');
  assert.equal((await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'Again', contextId: preview.json.id } })).status, 404, 'reviewed context is used for exactly one accepted request');
  const plain = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'Without context' } });
  assert.equal(plain.status, 202, 'the native v1 request remains valid');
  await waitFor(async () => (await call(service, `/runs/${plain.json.id}`, { token: phone.token })).json.status === 'completed');
  await service.revokeDevice(phone.deviceId);
  assert.equal((await call(service, '/history', { token: phone.token })).status, 401);
  assert.equal((await call(service, '/tasks', { token: phone.token })).status, 401);
});

test('changing a phone assignment removes access to old run events and pending approvals', async t => {
  const { engine, directory } = await makeEngine(t);
  const other = engine.createTeammate({ name: 'New assignment' }).id;
  const { service } = await makePairing(t, { engine, directory });
  const phone = await pair(service);
  const started = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'approve this action' } });
  const waiting = await waitFor(async () => { const result = await call(service, `/runs/${started.json.id}`, { token: phone.token }); return result.json.pending ? result.json : null; });
  await service.assignDevice(phone.deviceId, other);
  assert.equal((await call(service, `/runs/${started.json.id}`, { token: phone.token })).status, 404);
  assert.equal((await call(service, `/runs/${started.json.id}/approvals/${waiting.pending.id}`, { method: 'POST', token: phone.token, body: { allow: true } })).status, 404);
  assert.equal((await call(service, '/capabilities', { token: phone.token })).json.teammate.id, other);
  assert.equal(engine.listApprovals().length, 0);
});

test('phone saved-work details have a small total excerpt budget instead of returning every receipt', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const phone = await pair(service), ownerId = engine.listTeammates()[0].id, store = engine.assistant().tasks;
  const task = store.create({ ownerId, goal: 'G'.repeat(8000) }); store.start(task.id, { ownerId });
  for (let index = 0; index < 16; index++) {
    const call = { id: `read-${index}`, name: 'read_file', arguments: { path: `file-${index}` } };
    store.requested(task.id, call, { mutation: false }); store.started(task.id, call); store.settled(task.id, call, { content: [{ type: 'text', text: 'R'.repeat(1200) }] });
  }
  store.finish(task.id, { status: 'interrupted' });
  const response = await call(service, '/tasks', { token: phone.token });
  assert.equal(response.status, 200);
  assert.ok(Buffer.byteLength(response.text) < 24000, 'a long task remains a phone-sized preview');
  assert.equal(response.json.tasks[0].detailsOmitted, true);
});

test('sessions list every teammate with running and pending flags', async t => {
  const { engine, directory } = await makeEngine(t);
  const extra = engine.createTeammate({ name: 'Research desk' });
  const { service } = await makePairing(t, { engine, directory });
  const phone = await pair(service);

  const listed = await call(service, '/sessions', { token: phone.token });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.computer, 'ankita-test');
  const ids = listed.json.sessions.map(item => item.id);
  for (const teammate of engine.listTeammates()) assert.ok(ids.includes(teammate.id), `lists ${teammate.id}`);
  assert.ok(ids.includes(extra.id), 'an unassigned teammate is visible too');
  assert.ok(listed.json.sessions.every(item => item.running === false && item.pendingApprovals === 0));

  const started = await engine.send(extra.id, 'approve this action');
  const waiting = await waitFor(() => engine.listApprovals().length ? engine.listApprovals() : null);
  assert.equal(waiting[0].threadId, extra.id);
  const updated = await call(service, '/sessions', { token: phone.token });
  const row = updated.json.sessions.find(item => item.id === extra.id);
  assert.equal(row.running, true);
  assert.equal(row.pendingApprovals, 1);
  assert.equal((await call(service, '/sessions', {})).status, 401, 'sessions need the device token');
  assert.equal((await call(service, '/sessions/not-a-teammate', { token: phone.token })).status, 404);
  engine.respondApproval(waiting[0].requestId, 'no');
  await engine.waitForTurn(extra.id).catch(() => {});
  assert.ok(started.turnId);
});

test('a session read returns a bounded transcript and pending approvals', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);
  await engine.send(owner, 'Hello from the desktop');
  await engine.waitForTurn(owner);

  const read = await call(service, `/sessions/${owner}`, { token: phone.token });
  assert.equal(read.status, 200);
  assert.equal(read.json.session.id, owner);
  assert.equal(read.json.session.running, false);
  assert.ok(read.json.messages.some(message => message.content === 'Hello from the desktop'));
  assert.ok(read.json.messages.every(message => ['user', 'assistant'].includes(message.role)));
  assert.deepEqual(read.json.pending, []);
  assert.equal(Buffer.byteLength(read.text) < 30000, true);
  assert.equal((await call(service, `/sessions/${owner}?x=1`, { token: phone.token })).status, 400);
});

test('watching a desktop-started turn streams tools, approval and completion', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);

  const initial = await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token });
  assert.equal(initial.status, 200);
  assert.equal(initial.json.sequence, 0);
  const started = await engine.send(owner, 'approve this action');

  const seen = [];
  const waiting = await waitFor(async () => {
    const poll = await call(service, `/sessions/${owner}/events?after=${seen.at(-1)?.sequence || 0}`, { token: phone.token });
    assert.equal(poll.status, 200);
    for (const event of poll.json.events) seen.push(event);
    return poll.json.pending.length ? { poll, requestId: poll.json.pending[0].requestId } : null;
  });
  assert.equal(waiting.poll.json.running, true);
  assert.equal(waiting.poll.json.turnId, started.turnId);
  assert.ok(seen.some(event => event.type === 'approval' && event.name === 'write_file'));
  const sequences = seen.map(event => event.sequence);
  assert.deepEqual(sequences, [...sequences].sort((a, b) => a - b), 'events arrive in order');

  const answer = await call(service, `/sessions/${owner}/approvals/${waiting.requestId}`, { method: 'POST', token: phone.token, body: { allow: true } });
  assert.equal(answer.status, 200);
  const done = await waitFor(async () => {
    const poll = await call(service, `/sessions/${owner}/events?after=${seen.at(-1)?.sequence || 0}`, { token: phone.token });
    for (const event of poll.json.events) seen.push(event);
    return poll.json.events.some(event => event.type === 'done') ? poll.json : null;
  });
  assert.equal(done.running, false);
  assert.ok(seen.some(event => event.type === 'approval-resolved' && event.threadId === owner));
  assert.ok(seen.some(event => event.type === 'message' && event.detail.includes('approved')));
  assert.equal(engine.listApprovals().length, 0);
});

test('the phone can message a teammate it was not assigned to and is refused while busy', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const other = engine.listTeammates().find(item => item.id !== owner).id;
  const phone = await pair(service);

  const sent = await call(service, `/sessions/${other}/messages`, { method: 'POST', token: phone.token, body: { text: 'Phone message' } });
  assert.equal(sent.status, 202);
  assert.equal(typeof sent.json.turnId, 'string');
  const completed = await waitFor(async () => {
    const poll = await call(service, `/sessions/${other}/events?after=0`, { token: phone.token });
    return poll.json.events.some(event => event.type === 'done') ? poll.json : null;
  });
  assert.equal(completed.running, false);
  assert.ok(engine.loadThread(other).some(message => message.content === 'Phone message'));

  const slow = await engine.send(other, 'slow work');
  const busy = await call(service, `/sessions/${other}/messages`, { method: 'POST', token: phone.token, body: { text: 'Second' } });
  assert.equal(busy.status, 409);
  const stopped = await call(service, `/sessions/${other}/stop`, { method: 'POST', token: phone.token });
  assert.equal(stopped.json.stopped, true);
  await waitFor(() => !engine.turns.has(other));
  assert.equal((await call(service, `/sessions/${other}`, { token: phone.token })).json.session.running, false);
  assert.ok(slow.turnId);
  assert.equal((await call(service, `/sessions/${other}/messages`, { method: 'POST', token: phone.token, body: { text: '' } })).status, 400);
});

test('an approval answered twice is accepted once and refused the second time', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const first = await pair(service, { name: 'Krish phone' });
  const second = await pair(service, { name: 'Tablet' });
  await engine.send(owner, 'approve this action');
  const waiting = await waitFor(() => engine.listApprovals().length ? engine.listApprovals() : null);
  const requestId = waiting[0].requestId;
  const ok = await call(service, `/sessions/${owner}/approvals/${requestId}`, { method: 'POST', token: first.token, body: { allow: true } });
  assert.equal(ok.status, 200);
  const late = await call(service, `/sessions/${owner}/approvals/${requestId}`, { method: 'POST', token: second.token, body: { allow: false } });
  assert.equal(late.status, 409);
  await engine.waitForTurn(owner).catch(() => {});
  assert.equal((await call(service, `/sessions/${owner}/approvals/${'00000000-0000-0000-0000-000000000000'}`, { method: 'POST', token: first.token, body: { allow: true } })).status, 409);
});

test('session watchers expire, bound their buffer and coexist with legacy runs', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);

  const first = await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token });
  assert.equal(first.status, 200);
  const key = `${phone.deviceId}:${owner}`;
  assert.equal(service.sessionWatchers.size, 1);
  service.sessionWatchers.get(key).expiresAt = Date.now() - 1;
  await call(service, '/sessions', { token: phone.token });
  assert.equal(service.sessionWatchers.size, 0, 'an idle watch is dropped');

  await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token });
  for (let index = 0; index < 120; index++) { await engine.send(owner, `Turn ${index}`); await engine.waitForTurn(owner); }
  const overflow = await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token });
  assert.equal(overflow.status, 200);
  assert.equal(overflow.json.reset, true);
  assert.ok(overflow.json.oldestSequence > 1);
  assert.ok(overflow.json.events.length <= MAX_SESSION_EVENTS);

  const run = await call(service, '/runs', { method: 'POST', token: phone.token, body: { version: 1, prompt: 'Legacy run' } });
  assert.equal(run.status, 202);
  await waitFor(async () => (await call(service, `/runs/${run.json.id}`, { token: phone.token })).json.status === 'completed');
  assert.equal((await call(service, `/sessions/${owner}/events?after=-1`, { token: phone.token })).status, 400);
  await service.revokeDevice(phone.deviceId);
  assert.equal(service.sessionWatchers.size, 0, 'revocation drops the phone’s watches');
});

test('session reads stay within a shared byte budget and keep the newest entries', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);
  await engine.send(owner, 'seed');
  await engine.waitForTurn(owner);
  const agent = engine.agents.get(owner);
  for (let index = 0; index < 50; index++) agent.messages.push({ role: 'user', content: `NEW-${index}-` + 'x'.repeat(7800) });
  const read = await call(service, `/sessions/${owner}`, { token: phone.token });
  assert.equal(read.status, 200);
  assert.equal(read.json.truncated, true);
  assert.ok(Buffer.byteLength(JSON.stringify(read.json.messages)) <= 262144);
  assert.ok(read.json.messages.at(-1).content.startsWith('NEW-49-'), 'the newest message survives');
  assert.ok(read.json.messages.length < 40);
});

test('per-device limits return 429 with a retry hint', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);
  for (let index = 0; index < 10; index++) assert.equal((await call(service, `/sessions/${owner}/stop`, { method: 'POST', token: phone.token })).status, 200);
  const limited = await call(service, `/sessions/${owner}/stop`, { method: 'POST', token: phone.token });
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers['retry-after']) > 0);
});

test('the activity log records actions without message text and watches can be released', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);
  await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token });
  const sent = await call(service, `/sessions/${owner}/messages`, { method: 'POST', token: phone.token, body: { text: 'PRIVATE MESSAGE TEXT' } });
  assert.equal(sent.status, 202);
  await waitFor(async () => (await call(service, `/sessions/${owner}/events?after=0`, { token: phone.token })).json.running === false);
  const snapshot = service.snapshot();
  assert.equal(snapshot.devices[0].activity.counters.messages, 1);
  assert.ok(snapshot.activity.some(entry => entry.action === 'message' && entry.sessionId === owner));
  assert.equal(JSON.stringify(snapshot.activity).includes('PRIVATE MESSAGE TEXT'), false);
  const released = await call(service, `/sessions/${owner}/events`, { method: 'DELETE', token: phone.token });
  assert.equal(released.status, 200);
  assert.equal(released.json.watching, false);
  assert.equal(service.sessionWatchers.size, 0);
});

test('push routes register, report and remove a phone token', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const phone = await pair(service);
  const invalid = await call(service, '/push/register', { method: 'POST', token: phone.token, body: { token: 'bad', scope: 'all' } });
  assert.equal(invalid.status, 400);
  const registered = await call(service, '/push/register', { method: 'POST', token: phone.token, body: { token: 'ExponentPushToken[route-fixture]', scope: 'all', platform: 'android' } });
  assert.equal(registered.status, 201);
  assert.deepEqual(registered.json, { registered: true, scope: 'all' });
  assert.equal(registered.text.includes('route-fixture'), false, 'the token is never echoed');
  assert.deepEqual((await call(service, '/push', { token: phone.token })).json, { registered: true, scope: 'all' });
  assert.deepEqual((await call(service, '/push/register', { method: 'DELETE', token: phone.token })).json, { removed: true });
  assert.deepEqual((await call(service, '/push', { token: phone.token })).json, { registered: false, scope: null });
  assert.equal((await call(service, '/push')).status, 401);
  assert.equal((await call(service, '/push/register', { method: 'POST', token: phone.token, body: { token: `ExponentPushToken[${'x'.repeat(20_000)}]`, scope: 'all' } })).status, 413, 'oversized bodies are rejected before parsing');
  await call(service, '/push/register', { method: 'POST', token: phone.token, body: { token: 'ExponentPushToken[again]', scope: 'assigned' } });
  await service.revokeDevice(phone.deviceId);
  assert.equal(service.snapshot().push.registered, 0, 'revocation drops the push token');
});

test('concurrent claims create one device and return the key once', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service } = await makePairing(t, { engine, directory });
  const invitation = await service.createInvitation();
  const started = await call(service, '/pair', { method: 'POST', body: { code: invitation.code, deviceName: 'Phone', platform: 'android' } });
  await service.respondPairing(started.json.requestId, true);
  const [first, second] = await Promise.all([
    call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret }),
    call(service, `/pair/${started.json.requestId}`, { secret: started.json.secret }),
  ]);
  assert.deepEqual([first.json.status, second.json.status].sort(), ['claimed', 'claimed']);
  assert.equal([first.json.token, second.json.token].filter(Boolean).length, 1, 'the device key is returned exactly once');
  assert.equal(service.snapshot().devices.length, 1);
});

test('phone activity updates are coalesced for the renderer', async t => {
  const { engine, directory } = await makeEngine(t);
  const { service, events } = await makePairing(t, { engine, directory });
  const owner = engine.listTeammates()[0].id;
  const phone = await pair(service);
  await new Promise(resolve => setTimeout(resolve, 350));
  const count = () => events.filter(event => event.type === 'phone-pairing-changed').length;
  const before = count();
  await Promise.all([
    call(service, `/sessions/${owner}/stop`, { method: 'POST', token: phone.token }),
    call(service, `/sessions/${owner}/stop`, { method: 'POST', token: phone.token }),
  ]);
  await new Promise(resolve => setTimeout(resolve, 350));
  assert.equal(count() - before, 1, 'two audits within the window emit one snapshot');
});

test('call routes ring, answer, stream a frame and reject smuggled fields', async t => {
  const { engine, directory } = await makeEngine(t);
  const { PhoneCalls } = await import('../../desktop/electron/phone-calls.mjs');
  const CALL_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 0xff, 0xd9]);
  const calls = new PhoneCalls({
    engine,
    capture: { start: async () => {}, stop: async () => {}, latest: async () => CALL_JPEG, close: async () => {} },
    push: { notifyCall: () => true }, hasPhone: () => true, ringTtlMs: 5000, activeMaxMs: 60000,
    createAudio: ({ sendSignal }) => ({ sendSignal, signal: async kind => ({ answered: kind === 'offer' }), close: async () => {} }),
  });
  t.after(() => calls.close());
  const { service } = await makePairing(t, { engine, directory }, { calls });
  const phone = await pair(service);
  assert.equal((await call(service, '/calls/current')).status, 401, 'a call state needs the paired phone key');
  const idle = await call(service, '/calls/current', { token: phone.token });
  assert.equal(idle.json.call.phase, 'idle');
  calls.start({ threadId: engine.listTeammates()[0].id, message: 'Lunch is ready' });
  const ringing = await call(service, '/calls/current', { token: phone.token });
  assert.equal(ringing.json.call.phase, 'ringing');
  assert.equal(ringing.json.call.message, 'Lunch is ready');
  assert.deepEqual(ringing.json.video.capabilities, ['camera', 'screen', 'see', 'stream']);
  const answered = await call(service, '/calls/accept', { method: 'POST', token: phone.token, body: {} });
  assert.equal(answered.status, 200);
  assert.equal(answered.json.call.phase, 'active');
  const frame = await call(service, '/calls/frame', { token: phone.token });
  assert.match(frame.json.frame.jpeg, /^data:image\/jpeg;base64,/);
  const seen = await call(service, '/calls/see', { method: 'POST', token: phone.token, body: { jpeg: CALL_JPEG.toString('base64') } });
  assert.equal(seen.status, 200);
  const smuggled = await call(service, '/calls/see', { method: 'POST', token: phone.token, body: { jpeg: 'x', path: '/etc' } });
  assert.equal(smuggled.status, 400, 'unknown fields are rejected');
  const offer = await call(service, '/calls/signal', { method: 'POST', token: phone.token,
    body: { id: calls.viewerState().id, kind: 'offer', payload: { sdp: 'v=0 m=audio 9 UDP/TLS/RTP/SAVPF 0' } } });
  assert.equal(offer.status, 200);
  assert.equal(offer.json.answered, true);
  const signals = await call(service, '/calls/signal?after=0', { token: phone.token });
  assert.equal(signals.status, 200);
  assert.equal(Array.isArray(signals.json.signals), true);
  const badSignal = await call(service, '/calls/signal', { method: 'POST', token: phone.token, body: { id: calls.viewerState().id, kind: 'renegotiate', payload: {} } });
  assert.equal(badSignal.status, 400, 'only offer and ICE are accepted from the phone');
  const caps = await call(service, '/capabilities', { token: phone.token });
  assert.equal(caps.json.calls, true);
  const ended = await call(service, '/calls/end', { method: 'POST', token: phone.token, body: {} });
  assert.equal(ended.json.call.phase, 'idle');
});

test('reason cards are listed and actions resolve through the paired phone', async t => {
  const { engine, directory } = await makeEngine(t);
  const received = [];
  const reasons = {
    list: () => [{ id: 'reason-1', reason: 'Build failed on main', detail: '2 failures', urgency: 'urgent', chips: [], actions: ['approve', 'decline', 'snooze', 'text'], delivery: 'ring', at: new Date().toISOString(), expiresAt: new Date().toISOString() }],
    stateView: () => ({ presence: 'away', quietHours: '', spent: { normal: 0, urgent: 0 }, caps: { normal: 3, urgent: 3 }, held: 0, rulesEnabled: 1, mode: 'auto' }),
    listProposals: () => [],
    act: async (id, action) => { received.push([id, action]); return id === 'reason-1' ? { status: 'resolved', reason: { id: 'reason-1', threadId: 'chief' } } : { status: 'not-found' }; },
  };
  const { service } = await makePairing(t, { engine, directory }, { reasons });
  const phone = await pair(service);
  assert.equal((await call(service, '/calls/reasons')).status, 401, 'reason cards need the device token');
  const listed = await call(service, '/calls/reasons', { token: phone.token });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.reasons.length, 1);
  assert.equal(listed.json.reasons[0].urgency, 'urgent');
  assert.equal(listed.json.state.caps.normal, 3);
  const resolved = await call(service, '/calls/act', { method: 'POST', token: phone.token, body: { reasonId: 'reason-1', action: 'approve' } });
  assert.equal(resolved.status, 200);
  assert.deepEqual(received[0], ['reason-1', 'approve']);
  assert.equal((await call(service, '/calls/act', { method: 'POST', token: phone.token, body: { reasonId: 'reason-1', action: 'explode' } })).status, 400, 'only known actions');
  assert.equal((await call(service, '/calls/act', { method: 'POST', token: phone.token, body: { reasonId: 'reason-1', action: 'approve', extra: true } })).status, 400, 'unknown fields are rejected');
  assert.equal((await call(service, '/calls/act', { method: 'POST', token: phone.token, body: { reasonId: 'reason-2', action: 'approve' } })).status, 404, 'a stale reason loses politely');
});

test('the live stream authenticates, pushes frame lines and ends with the call', async t => {
  const { engine, directory } = await makeEngine(t);
  const pushed = [], ended = [];
  const calls = {
    active: true,
    viewerState: () => calls.active
      ? { id: 'call-abc123', phase: 'active', videoReady: true, source: 'camera' }
      : { id: null, phase: 'idle', videoReady: false, source: 'camera' },
    openStream: (device, send, onClosed) => { pushed.push(send); ended.push(onClosed); return { close: onClosed }; },
  };
  const { service } = await makePairing(t, { engine, directory }, { calls });
  const phone = await pair(service);
  assert.equal((await call(service, '/calls/stream?call=call-abc123')).status, 401, 'no device token, no stream');
  assert.equal((await call(service, '/calls/stream?call=stale-call', { token: phone.token })).status, 404, 'only the current call can stream');
  calls.active = false;
  assert.equal((await call(service, '/calls/stream?call=call-abc123', { token: phone.token })).status, 404, 'an idle desktop refuses the stream');
  calls.active = true;

  const response = await new Promise((resolve, reject) => {
    const request = https.request(`https://${LOOPBACK}:${service.port}${PHONE_ROUTES.callStream}?call=call-abc123`, {
      headers: { authorization: `Bearer ${phone.token}` },
      ca: service.certificate().pem, servername: 'localhost',
    }, resolve);
    request.on('error', reject);
    request.end();
  });
  t.after(() => response.destroy());
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['content-type'], 'application/x-ndjson');
  const frames = [];
  let buffer = '';
  response.on('data', chunk => {
    buffer += String(chunk);
    for (let index = buffer.indexOf('\n'); index >= 0; index = buffer.indexOf('\n')) {
      frames.push(JSON.parse(buffer.slice(0, index)));
      buffer = buffer.slice(index + 1);
    }
  });
  await waitFor(() => pushed.length === 1);
  pushed[0]('QUJD');
  await waitFor(() => frames.length === 1);
  assert.deepEqual(frames[0], { t: 'frame', jpeg: 'QUJD' });
  const finished = new Promise(resolve => response.once('end', resolve));
  ended[0]();
  await finished;
  assert.equal(response.complete, true, 'the stream ends when the call ends');
});
