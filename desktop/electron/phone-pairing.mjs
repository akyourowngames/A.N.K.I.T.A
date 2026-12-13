import https from 'node:https';
import { randomBytes, randomUUID, createHash, createPrivateKey, timingSafeEqual, X509Certificate } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isIP } from 'node:net';
import { networkInterfaces, hostname as osHostname } from 'node:os';
import forge from 'node-forge';
import QRCode from 'qrcode';
import { PhonePush } from './phone-push.mjs';
import { RESUMABLE_TASK_STATES } from '../shared/assistant.mjs';
import { CALL_REASON_ACTIONS } from '../shared/call-reason.mjs';
import {
  PHONE_PAIRING_PROTOCOL_VERSION, PHONE_PAIRING_ROOT,
  INVITATION_TTL_MS, INVITATION_CODE_ALPHABET, INVITATION_CODE_LENGTH,
  MAX_INVITATION_ATTEMPTS, PENDING_APPROVAL_TTL_MS, MAX_PENDING_PAIRINGS,
  DEVICE_TOKEN_BYTES, PAIR_SECRET_BYTES, MAX_PAIRED_DEVICES, DEVICE_ONLINE_WINDOW_MS,
  MAX_DEVICE_NAME_CHARS, MAX_PLATFORM_CHARS,
  RUN_TIMEOUT_MS, RUN_RETENTION_MS, MAX_RUNS, MAX_RUN_EVENTS, MAX_PROMPT_CHARS,
  MAX_REPLY_CHARS, MAX_EVENT_DETAIL_CHARS, MAX_REQUEST_BYTES, CALL_FRAME_BYTES, CALL_SIGNAL_BYTES,
  PAIRING_CONFIG_FILE, PAIRING_DEVICES_FILE, PAIRING_CERTIFICATE_FILE, PAIRING_SERVICE_NAME,
  PAIRING_STATUS, PAIRING_STATE,
  normalizePairingCode, formatPairingCode, pairingUri,
  PHONE_CLIENT_ROOT, PHONE_ROUTES, PHONE_HISTORY_LIMIT, PHONE_HISTORY_CHARS, PHONE_TASK_LIMIT,
  PHONE_TASK_DETAIL_BYTES, PHONE_TASK_DETAIL_ITEMS,
  PHONE_CONTEXT_TITLE_CHARS, PHONE_CONTEXT_TEXT_CHARS, PHONE_CONTEXT_BYTES, PHONE_CONTEXT_TTL_MS, PHONE_CONTEXT_LIMIT, phoneBrowserUrl,
  PHONE_SESSION_ID_SOURCE, PHONE_SESSION_ID_PATTERN, PHONE_SESSION_LIMIT, PHONE_SESSION_MESSAGE_LIMIT,
  PHONE_SESSION_TOOL_LIMIT, PHONE_SESSION_TRANSCRIPT_CHARS, MAX_SESSION_EVENTS, SESSION_WATCH_TTL_MS,
  MAX_SESSION_WATCHERS, MAX_WATCHERS_PER_DEVICE, WATCH_SWEEP_MS, PHONE_SESSION_READ_BYTES,
  PHONE_SESSION_PENDING_LIMIT, DEVICE_RATE_WINDOW_MS, DEVICE_RATE_LIMITS, DEVICE_TURN_WINDOW_MS,
  DEVICE_TURNS_PER_WINDOW, DEVICE_ACTIVITY_LIMIT, EMIT_DEBOUNCE_MS, PUSH_FILE,
} from '../shared/phone-pairing.mjs';

const CONFIG_VERSION = 1; // On-disk pairing configuration schema.
const DEVICES_VERSION = 1; // On-disk paired-device schema.
const PRIVATE_MODE = 0o600; // Owner-only files on platforms with POSIX permissions.
const LOOPBACK_IPV4 = '127.0.0.1'; // Included in the certificate so local smoke tests can verify TLS.
const TLS_KEY_BITS = 2048; // RSA key size for the local certificate authority and leaf.
const TLS_VALIDITY_DAYS = 3650; // Long-lived local CA; the phone owner installs it explicitly.
const TLS_RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000; // Regenerate the leaf a month before expiry.
const IPV4_FAMILY = 4;
const IPV4_FAMILY_NAME = 'IPv4'; // os.networkInterfaces reports the family as a string on current Node.
const PRIVATE_IPV4 = /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/;
const VIRTUAL_INTERFACE = /vethernet|virtualbox|vmware|hyper-v|loopback|tailscale|zerotier|docker|wsl/i;
const DNS_SAN = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url without padding.
const SHA256_HEX = /^[0-9a-f]{64}$/;
const REQUEST_SOCKET_TIMEOUT_MS = 15000;
const QR_WIDTH_PX = 320;
const QR_MARGIN_MODULES = 2;
const QR_DARK = '#13161a';
const QR_LIGHT = '#ffffff';
const ROUTE_PAIR = PHONE_ROUTES.pair;
const ROUTE_REVOKE = PHONE_ROUTES.revoke;
const ROUTE_CAPABILITIES = PHONE_ROUTES.capabilities;
const ROUTE_RUNS = PHONE_ROUTES.runs;
const UUID_SOURCE = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'; // Generated task/run/device identities, never paths.
const UUID_PATTERN = new RegExp(`^${UUID_SOURCE}$`, 'i');
const PAIR_ROUTE = new RegExp(`^${ROUTE_PAIR}/(${UUID_SOURCE})$`, 'i');
const RUN_ROUTE = new RegExp(`^${ROUTE_RUNS}/(${UUID_SOURCE})$`, 'i');
const APPROVAL_ROUTE = new RegExp(`^${ROUTE_RUNS}/(${UUID_SOURCE})/approvals/(${UUID_SOURCE})$`, 'i');
const TASK_RESUME_ROUTE = new RegExp(`^${PHONE_ROUTES.tasks}/(${UUID_SOURCE})/resume$`, 'i');
const CONTEXT_ROUTE = new RegExp(`^${PHONE_ROUTES.context}/(${UUID_SOURCE})$`, 'i');
const ROUTE_SESSIONS = PHONE_ROUTES.sessions;
const SESSION_ROUTE = new RegExp(`^${ROUTE_SESSIONS}/(${PHONE_SESSION_ID_SOURCE})$`);
const SESSION_EVENTS_ROUTE = new RegExp(`^${ROUTE_SESSIONS}/(${PHONE_SESSION_ID_SOURCE})/events$`);
const SESSION_MESSAGES_ROUTE = new RegExp(`^${ROUTE_SESSIONS}/(${PHONE_SESSION_ID_SOURCE})/messages$`);
const SESSION_STOP_ROUTE = new RegExp(`^${ROUTE_SESSIONS}/(${PHONE_SESSION_ID_SOURCE})/stop$`);
const SESSION_APPROVAL_ROUTE = new RegExp(`^${ROUTE_SESSIONS}/(${PHONE_SESSION_ID_SOURCE})/approvals/(${UUID_SOURCE})$`, 'i');
const CLIENT_DIRECTORY = new URL('../phone-client/', import.meta.url); // Packaged alongside this service.
const CLIENT_ASSETS = new Map([
  [PHONE_CLIENT_ROOT, { file: new URL('index.html', CLIENT_DIRECTORY), type: 'text/html; charset=utf-8' }],
  [`${PHONE_CLIENT_ROOT}/app.mjs`, { file: new URL('app.mjs', CLIENT_DIRECTORY), type: 'text/javascript; charset=utf-8' }],
  [`${PHONE_CLIENT_ROOT}/style.css`, { file: new URL('style.css', CLIENT_DIRECTORY), type: 'text/css; charset=utf-8' }],
  [`${PHONE_CLIENT_ROOT}/contract.mjs`, { file: new URL('../shared/phone-pairing.mjs', import.meta.url), type: 'text/javascript; charset=utf-8' }],
]); // Fixed allowlist only: request paths never become filesystem paths.
const CLIENT_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const CLIENT_ROOT_MARKER = '{{PHONE_CLIENT_ROOT}}'; // HTML entrypoint uses the shared route instead of duplicating it.
const RESUMABLE_PHONE_STATES = new Set(RESUMABLE_TASK_STATES);
const HTTPS_DEFAULT_PORT = 443; // Standard HTTPS port when URL parsing omits the explicit default.
const ADDRESS_DENIED = 'This desktop address is not allowed.';
const CALL_STREAM_BACKLOG_BYTES = 1024 * 1024; // Bytes queued on one phone socket; beyond this frames are skipped, not queued.

function httpError(status, message) { return Object.assign(new Error(message), { status }); }
function fingerprint(pem) { return new X509Certificate(pem).fingerprint256; }
function randomSerial() { const bytes = randomBytes(16); bytes[0] &= 0x7f; return bytes.toString('hex'); } // Positive X.509 serial.
function tokenHash(token) { return createHash('sha256').update(token).digest('hex'); }
function equal(left, right) {
  const a = Buffer.from(String(left || '')), b = Buffer.from(String(right || ''));
  return a.length === b.length && timingSafeEqual(a, b);
}
function safeName(value, limit) { return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limit); }
function iso(value) { return value ? new Date(value).toISOString() : null; }
function uniqueAddresses(values) { return [...new Set(values.filter(Boolean))]; }

/** LAN addresses a phone could plausibly reach; loopback and virtual adapters are excluded. */
export function lanAddresses(interfaces = networkInterfaces()) {
  const physical = [], other = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      if (entry.internal || (entry.family !== IPV4_FAMILY_NAME && Number(entry.family) !== IPV4_FAMILY) || entry.address.startsWith('169.254.')) continue;
      (VIRTUAL_INTERFACE.test(name) ? other : physical).push(entry.address);
    }
  }
  const rank = list => [...new Set(list)].sort((a, b) => Number(PRIVATE_IPV4.test(b)) - Number(PRIVATE_IPV4.test(a)));
  return uniqueAddresses([...rank(physical), ...rank(other)]);
}

function certificateAuthority() {
  const keys = forge.pki.rsa.generateKeyPair(TLS_KEY_BITS);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = randomSerial();
  certificate.validity.notBefore = new Date(Date.now() - 60 * 60 * 1000);
  certificate.validity.notAfter = new Date(Date.now() + TLS_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  const subject = [{ name: 'commonName', value: `${PAIRING_SERVICE_NAME} pairing CA` }, { name: 'organizationName', value: 'Ankita' }];
  certificate.setSubject(subject);
  certificate.setIssuer(subject);
  certificate.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  certificate.sign(keys.privateKey, forge.md.sha256.create());
  return { certPem: forge.pki.certificateToPem(certificate), keyPem: forge.pki.privateKeyToPem(keys.privateKey) };
}

function leafCertificate({ caCertPem, caKeyPem, addresses, hostname }) {
  const caCertificate = forge.pki.certificateFromPem(caCertPem);
  const caKey = forge.pki.privateKeyFromPem(caKeyPem);
  const keys = forge.pki.rsa.generateKeyPair(TLS_KEY_BITS);
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = keys.publicKey;
  certificate.serialNumber = randomSerial();
  certificate.validity.notBefore = new Date(Date.now() - 60 * 60 * 1000);
  certificate.validity.notAfter = new Date(Date.now() + TLS_VALIDITY_DAYS * 24 * 60 * 60 * 1000);
  certificate.setSubject([{ name: 'commonName', value: PAIRING_SERVICE_NAME }, { name: 'organizationName', value: 'Ankita' }]);
  certificate.setIssuer(caCertificate.subject.attributes);
  const altNames = [...uniqueAddresses([LOOPBACK_IPV4, ...addresses])].map(ip => ({ type: 7, ip }));
  for (const name of [hostname, `${hostname}.local`, 'localhost']) if (DNS_SAN.test(name || '')) altNames.push({ type: 2, value: name });
  certificate.setExtensions([
    { name: 'basicConstraints', cA: false, critical: true },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    { name: 'subjectAltName', altNames },
    { name: 'subjectKeyIdentifier' },
    { name: 'authorityKeyIdentifier' },
  ]);
  certificate.sign(caKey, forge.md.sha256.create());
  return { certPem: forge.pki.certificateToPem(certificate), keyPem: forge.pki.privateKeyToPem(keys.privateKey) };
}

async function writePrivate(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, value, { mode: PRIVATE_MODE, flag: 'wx' });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
}

/**
 * LAN pairing and run bridge. It owns the HTTPS server, invitation/approval
 * state and per-phone tokens; the desktop engine keeps owning the assistant,
 * tool approvals and thread history.
 */
export class PhonePairing {
  constructor({ configFile, devicesFile, safeStorage, engine, emit = () => {}, addresses, hostname = osHostname(), now = Date.now, platform = process.platform, calls = null, reasons = null }) {
    if (!engine) throw new Error('Phone pairing needs the desktop engine');
    this.configFile = configFile;
    this.devicesFile = devicesFile;
    this.safeStorage = safeStorage;
    this.engine = engine;
    this.emit = emit;
    this.calls = calls;
    this.reasons = reasons;
    this.addressProvider = addresses ? () => addresses : () => lanAddresses();
    this.hostname = hostname;
    this.now = now;
    this.platform = platform;
    this.state = PAIRING_STATE.STARTING;
    this.error = null;
    this.server = null;
    this.port = 0;
    this.addresses = [];
    this.preferredAddress = null;
    this.ca = null;
    this.leaf = null;
    this.invitation = null;
    this.invitationTimer = null;
    this.pending = new Map();
    this.pendingTimers = new Map();
    this.devices = [];
    this.runs = new Map();
    this.sessionWatchers = new Map();
    this.rateLimits = new Map();
    this.activity = [];
    this.emitTimer = null;
    this.watchTimer = null;
    this.push = null;
    this.contextPreviews = new Map();
    this.saveTail = Promise.resolve();
    this.lastSeenWrites = new Map();
    this.closed = false;
  }

  async available() {
    try {
      return Boolean(this.safeStorage?.encryptStringAsync && this.safeStorage?.decryptStringAsync &&
        await this.safeStorage.isAsyncEncryptionAvailable() &&
        !(this.platform === 'linux' && this.safeStorage.getSelectedStorageBackend?.() === 'basic_text'));
    } catch { return false; }
  }

  async #encrypt(value) {
    const bytes = await this.safeStorage.encryptStringAsync(value);
    try { return bytes.toString('base64'); } finally { bytes.fill(0); }
  }

  async #decrypt(encoded) {
    const bytes = Buffer.from(String(encoded || ''), 'base64');
    try { return (await this.safeStorage.decryptStringAsync(bytes)).result; } finally { bytes.fill(0); }
  }

  async #loadConfig() {
    let data;
    try { data = JSON.parse(await fs.readFile(this.configFile, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw new Error('The phone pairing configuration could not be read.'); }
    if (data?.version !== CONFIG_VERSION || !Number.isInteger(data.port) || data.port < 0 || data.port > 65535 ||
        typeof data.caCert !== 'string' || typeof data.caKey !== 'string' || !data.caCert || !data.caKey ||
        typeof data.leafCert !== 'string' || typeof data.leafKey !== 'string' || !data.leafCert || !data.leafKey ||
        (data.address !== null && typeof data.address !== 'string') ||
        !Array.isArray(data.addresses) || data.addresses.some(item => typeof item !== 'string')) throw new Error('The phone pairing configuration is invalid.');
    return data;
  }

  async #loadDevices() {
    let data;
    try { data = JSON.parse(await fs.readFile(this.devicesFile, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw new Error('The paired-phone list could not be read.'); }
    if (data?.version !== DEVICES_VERSION || !Array.isArray(data.devices) || data.devices.length > MAX_PAIRED_DEVICES) throw new Error('The paired-phone list is invalid.');
    for (const device of data.devices) {
      if (typeof device?.id !== 'string' || typeof device.name !== 'string' || typeof device.platform !== 'string' ||
          typeof device.teammateId !== 'string' || !SHA256_HEX.test(device.tokenHash || '') || typeof device.createdAt !== 'string' ||
          (device.lastSeenAt !== null && typeof device.lastSeenAt !== 'string') || typeof device.revokedAt !== 'undefined') throw new Error('The paired-phone list is invalid.');
    }
    return data.devices;
  }

  async #saveDevices() {
    const payload = JSON.stringify({ version: DEVICES_VERSION, devices: this.devices });
    this.saveTail = this.saveTail.catch(() => {}).then(() => writePrivate(this.devicesFile, payload));
    return this.saveTail;
  }

  async #saveConfig() {
    const config = {
      version: CONFIG_VERSION, port: this.port,
      caCert: this.ca.certPem, caKey: await this.#encrypt(this.ca.keyPem),
      leafCert: this.leaf.certPem, leafKey: await this.#encrypt(this.leaf.keyPem),
      addresses: this.addresses, address: this.preferredAddress || null,
    };
    await writePrivate(this.configFile, JSON.stringify(config));
  }

  async #ensureCertificates(config) {
    const hostname = this.hostname;
    let ca = null;
    if (config) {
      try {
        const caKeyPem = await this.#decrypt(config.caKey), certificate = new X509Certificate(config.caCert);
        if (caKeyPem && certificate.validToDate.getTime() > this.now() + TLS_RENEW_BEFORE_MS && certificate.checkPrivateKey(createPrivateKey(caKeyPem))) {
          ca = { certPem: config.caCert, keyPem: caKeyPem };
        }
      } catch { ca = null; }
    }
    let refreshedCa = false;
    if (!ca) { ca = certificateAuthority(); refreshedCa = true; }
    // First run generates two 2048-bit keys; yield between them so the window
    // paints before the second blocking generation.
    if (refreshedCa) await new Promise(resolve => setImmediate(resolve));

    let leaf = null;
    if (config) {
      try {
        const certificate = new X509Certificate(config.leafCert);
        const coversAddresses = JSON.stringify(config.addresses) === JSON.stringify(this.addresses);
        if (coversAddresses && certificate.checkIssued(new X509Certificate(config.caCert)) &&
            certificate.validToDate.getTime() > this.now() + TLS_RENEW_BEFORE_MS) leaf = { certPem: config.leafCert, keyPem: await this.#decrypt(config.leafKey) };
      } catch { leaf = null; }
    }
    leaf ||= leafCertificate({ caCertPem: ca.certPem, caKeyPem: ca.keyPem, addresses: this.addresses, hostname });
    return { ca, leaf };
  }

  async start() {
    if (this.server) return this;
    this.closed = false;
    this.state = PAIRING_STATE.STARTING; this.error = null;
    try {
      if (!await this.available()) {
        this.state = PAIRING_STATE.UNSUPPORTED;
        this.error = 'Secure OS encryption is unavailable, so the desktop cannot store its pairing certificate.';
        this.emitChanged(); return this;
      }
      this.addresses = uniqueAddresses(this.addressProvider());
      if (!this.addresses.length) {
        this.state = PAIRING_STATE.OFFLINE;
        this.error = 'Connect this computer to Wi-Fi or Ethernet so a phone can reach it.';
        this.emitChanged(); return this;
      }
      this.devices = await this.#loadDevices();
      const config = await this.#loadConfig();
      this.preferredAddress = this.addresses.includes(config?.address) ? config.address : null;
      const { ca, leaf } = await this.#ensureCertificates(config);
      this.ca = ca; this.leaf = leaf;
      const tls = { key: leaf.keyPem, cert: `${leaf.certPem}\n${ca.certPem}`, minVersion: 'TLSv1.2' };
      this.server = https.createServer(tls, (request, response) => { void this.#handle(request, response); });
      this.server.requestTimeout = REQUEST_SOCKET_TIMEOUT_MS;
      this.server.headersTimeout = REQUEST_SOCKET_TIMEOUT_MS;
      const requestedPort = config?.port ?? 0;
      try { await this.#listen(requestedPort); }
      catch (error) { if (error.code !== 'EADDRINUSE' || !requestedPort) throw error; await this.#listen(0); }
      this.port = this.server.address().port;
      await this.#saveConfig();
      this.state = PAIRING_STATE.READY;
      this.watchTimer = setInterval(() => this.#sweepWatchers(), WATCH_SWEEP_MS);
      this.watchTimer.unref?.();
      this.push = new PhonePush({
        file: path.join(path.dirname(this.devicesFile), PUSH_FILE),
        engine: this.engine,
        teammates: () => this.#teammates(),
        deviceFor: id => this.devices.find(item => item.id === id),
        watching: (deviceId, sessionId) => {
          const watcher = this.sessionWatchers.get(`${deviceId}:${sessionId}`);
          return Boolean(watcher && this.now() - watcher.lastPollAt < DEVICE_ONLINE_WINDOW_MS);
        },
        owned: kind => this.reasons?.covers?.(kind) === true,
        computer: this.hostname,
        now: this.now,
      });
      this.push.attach();
      this.emitChanged();
    } catch (error) {
      this.state = PAIRING_STATE.ERROR;
      this.error = this.#clean(error.message || String(error), 240);
      await this.#stopServer();
    }
    this.emitChanged();
    return this;
  }

  async #listen(port) {
    await new Promise((resolve, reject) => {
      const onError = error => { this.server.off('listening', onListening); reject(error); };
      const onListening = () => { this.server.off('error', onError); resolve(); };
      this.server.once('error', onError);
      this.server.once('listening', onListening);
      this.server.listen(port, '0.0.0.0');
    });
  }

  async restart() {
    await this.close({ keepClosed: true });
    return this.start();
  }

  async close({ keepClosed = false } = {}) {
    this.closed = !keepClosed;
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    if (this.emitTimer) clearTimeout(this.emitTimer);
    this.emitTimer = null;
    this.push?.close();
    for (const run of this.runs.values()) this.#cancelRun(run);
    this.runs.clear();
    for (const key of [...this.sessionWatchers.keys()]) this.#dropWatcher(key);
    this.contextPreviews.clear();
    this.#clearInvitation();
    for (const timer of this.pendingTimers.values()) clearTimeout(timer);
    this.pendingTimers.clear(); this.pending.clear();
    await this.saveTail.catch(() => {});
    await this.#stopServer();
  }

  async #stopServer() {
    const server = this.server;
    this.server = null;
    if (!server?.listening) return;
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
  }

  get address() {
    const address = this.preferredAddress && this.addresses.includes(this.preferredAddress) ? this.preferredAddress : this.addresses[0];
    return address ? `https://${address}:${this.port}${PHONE_PAIRING_ROOT}` : null;
  }

  fingerprint() { return this.ca ? fingerprint(this.ca.certPem) : null; }

  certificate() {
    return this.ca ? { pem: this.ca.certPem, fingerprint: fingerprint(this.ca.certPem), fileName: PAIRING_CERTIFICATE_FILE } : null;
  }

  #teammates() { try { return this.engine.listTeammates(); } catch { return []; } }

  #deviceView(device) {
    const teammate = this.#teammates().find(item => item.id === device.teammateId);
    const lastSeen = device.lastSeenAt ? Date.parse(device.lastSeenAt) : 0;
    const active = [...this.runs.values()].find(run => run.deviceId === device.id && !run.finished);
    const watches = [...this.sessionWatchers.values()].filter(item => item.deviceId === device.id);
    const counters = this.rateLimits.get(device.id)?.counts || {};
    const lastAction = [...this.activity].reverse().find(item => item.deviceId === device.id);
    const lastPoll = watches.reduce((latest, item) => Math.max(latest, item.lastPollAt), 0);
    return {
      id: device.id, name: device.name, platform: device.platform,
      teammateId: device.teammateId, teammateName: teammate?.name || 'Removed teammate',
      createdAt: device.createdAt, lastSeenAt: device.lastSeenAt || null,
      online: Boolean(lastSeen && this.now() - lastSeen < DEVICE_ONLINE_WINDOW_MS),
      activeRun: active ? active.status : null,
      activity: {
        watching: watches.map(item => ({ sessionId: item.sessionId, lastPollAt: iso(item.lastPollAt) })),
        lastPollAt: iso(lastPoll || null), lastActionAt: lastAction?.at || null,
        counters: { messages: counters.message || 0, approvals: counters.approval || 0, stops: counters.stop || 0, reads: counters.read || 0 },
      },
    };
  }

  #invitationView() {
    if (!this.invitation) return null;
    const code = formatPairingCode(this.invitation.code);
    return {
      id: this.invitation.id, code, expiresAt: iso(this.invitation.expiresAt),
      address: this.address, fingerprint: this.fingerprint(), attemptsLeft: MAX_INVITATION_ATTEMPTS - this.invitation.attempts,
    };
  }

  snapshot() {
    return {
      state: this.state, error: this.error,
      address: this.address, browserUrl: this.address ? new URL(PHONE_CLIENT_ROOT, this.address).toString() : null, name: this.hostname, port: this.port || null,
      fingerprint: this.fingerprint(), addresses: [...this.addresses], preferredAddress: this.preferredAddress,
      running: this.state === PAIRING_STATE.READY,
      invitation: this.#invitationView(),
      pending: [...this.pending.values()].filter(item => item.status === PAIRING_STATUS.PENDING).map(item => ({
        requestId: item.requestId, deviceName: item.deviceName, platform: item.platform,
        createdAt: iso(item.createdAt), expiresAt: iso(item.expiresAt),
      })),
      devices: this.devices.map(device => this.#deviceView(device)),
      teammates: this.#teammates().map(item => ({ id: item.id, name: item.name })),
      activity: this.activity.slice(-8),
      push: this.push ? this.push.summary() : { enabled: false, registered: 0 },
    };
  }

  emitChanged() {
    if (this.closed) return;
    try { this.emit({ type: 'phone-pairing-changed', snapshot: this.snapshot() }); } catch {}
  }

  #clearInvitation() {
    if (this.invitationTimer) clearTimeout(this.invitationTimer);
    this.invitationTimer = null; this.invitation = null;
  }

  async createInvitation() {
    if (this.state !== PAIRING_STATE.READY || !this.address) throw new Error('Phone pairing is not available on this computer yet.');
    this.#clearInvitation();
    const bytes = randomBytes(INVITATION_CODE_LENGTH);
    const code = [...bytes].map(byte => INVITATION_CODE_ALPHABET[byte % INVITATION_CODE_ALPHABET.length]).join('');
    const invitation = { id: randomUUID(), code, attempts: 0, expiresAt: this.now() + INVITATION_TTL_MS };
    this.invitation = invitation;
    this.invitationTimer = setTimeout(() => { if (this.invitation === invitation) { this.#clearInvitation(); this.emitChanged(); } }, INVITATION_TTL_MS + 25);
    this.invitationTimer.unref?.();
    const uri = pairingUri({ address: this.address, code, fingerprint: this.fingerprint(), name: this.hostname });
    const qr = await QRCode.toDataURL(uri, { errorCorrectionLevel: 'M', margin: QR_MARGIN_MODULES, width: QR_WIDTH_PX, color: { dark: QR_DARK, light: QR_LIGHT } });
    const browserUrl = phoneBrowserUrl({ address: this.address, code, fingerprint: this.fingerprint() });
    const browserQr = await QRCode.toDataURL(browserUrl, { errorCorrectionLevel: 'M', margin: QR_MARGIN_MODULES, width: QR_WIDTH_PX, color: { dark: QR_DARK, light: QR_LIGHT } });
    this.emitChanged();
    return { ...this.#invitationView(), uri, qr, browserUrl, browserQr };
  }

  cancelInvitation() {
    this.#clearInvitation();
    this.emitChanged();
    return true;
  }

  selectAddress(address) {
    if (address !== null && !this.addresses.includes(address)) throw new Error('That address is not available on this computer.');
    this.preferredAddress = address;
    this.#saveConfig().catch(() => {});
    this.emitChanged();
    return this.snapshot();
  }

  async respondPairing(requestId, approve, teammateId = null) {
    const pending = this.pending.get(String(requestId || ''));
    if (!pending || pending.status !== PAIRING_STATUS.PENDING) throw new Error('This pairing request is no longer waiting.');
    if (pending.expiresAt <= this.now()) { this.#expirePending(pending); throw new Error('This pairing request expired. Generate a new code.'); }
    if (!approve) {
      pending.status = PAIRING_STATUS.REJECTED;
      this.#clearPendingTimer(pending.requestId);
      this.emitChanged();
      return { status: PAIRING_STATUS.REJECTED };
    }
    const teammate = this.#teammates().find(item => item.id === teammateId) || this.#teammates()[0];
    if (!teammate) throw new Error('Create a teammate before approving this phone.');
    if (this.devices.length >= MAX_PAIRED_DEVICES) throw new Error('Remove a paired phone before adding another.');
    const token = randomBytes(DEVICE_TOKEN_BYTES).toString('base64url');
    pending.status = PAIRING_STATUS.APPROVED;
    pending.teammateId = teammate.id;
    pending.token = token;
    this.emitChanged();
    return { status: PAIRING_STATUS.APPROVED, teammate: { id: teammate.id, name: teammate.name } };
  }

  async revokeDevice(deviceId) {
    const device = this.devices.find(item => item.id === deviceId);
    if (!device) throw new Error('That phone is not paired.');
    this.calls?.deviceGone(device.id);
    for (const [id, run] of this.runs) if (run.deviceId === device.id) { this.#cancelRun(run); this.runs.delete(id); }
    this.#dropDeviceWatchers(device.id);
    this.push?.removeDevice(device.id);
    for (const [id, preview] of this.contextPreviews) if (preview.deviceId === device.id) this.contextPreviews.delete(id);
    this.devices = this.devices.filter(item => item.id !== device.id);
    await this.#saveDevices();
    this.emitChanged();
    return true;
  }

  async assignDevice(deviceId, teammateId) {
    const device = this.devices.find(item => item.id === deviceId);
    if (!device) throw new Error('That phone is not paired.');
    if (!this.#teammates().some(item => item.id === teammateId)) throw new Error('Choose an existing teammate.');
    this.calls?.deviceGone(device.id);
    for (const [id, run] of this.runs) if (run.deviceId === device.id) { this.#cancelRun(run); this.runs.delete(id); }
    this.#dropDeviceWatchers(device.id);
    this.push?.removeDevice(device.id);
    for (const [id, preview] of this.contextPreviews) if (preview.deviceId === device.id) this.contextPreviews.delete(id);
    device.teammateId = teammateId;
    await this.#saveDevices();
    this.emitChanged();
    return this.snapshot();
  }

  #newPairingRequest({ deviceName, platform }) {
    for (const [id, item] of this.pending) if (item.status !== PAIRING_STATUS.PENDING && this.now() - item.createdAt > PENDING_APPROVAL_TTL_MS * 2) this.pending.delete(id);
    if ([...this.pending.values()].filter(item => item.status === PAIRING_STATUS.PENDING).length >= MAX_PENDING_PAIRINGS) throw httpError(409, 'Finish the earlier pairing request first.');
    const requestId = randomUUID();
    const secret = randomBytes(PAIR_SECRET_BYTES).toString('base64url');
    const pending = {
      requestId, secret, deviceName: safeName(deviceName, MAX_DEVICE_NAME_CHARS) || 'Phone',
      platform: safeName(platform, MAX_PLATFORM_CHARS) || 'unknown',
      createdAt: this.now(), expiresAt: this.now() + PENDING_APPROVAL_TTL_MS,
      status: PAIRING_STATUS.PENDING, teammateId: null, token: null,
    };
    this.pending.set(requestId, pending);
    const timer = setTimeout(() => { if (this.pending.get(requestId) === pending) this.#expirePending(pending); }, PENDING_APPROVAL_TTL_MS + 25);
    timer.unref?.();
    this.pendingTimers.set(requestId, timer);
    this.emitChanged();
    try { this.emit({ type: 'phone-pairing-request', requestId, deviceName: pending.deviceName, platform: pending.platform }); } catch {}
    return pending;
  }

  #clearPendingTimer(requestId) {
    const timer = this.pendingTimers.get(requestId);
    if (timer) clearTimeout(timer);
    this.pendingTimers.delete(requestId);
  }

  #expirePending(pending) {
    if (pending.status === PAIRING_STATUS.CLAIMED) return;
    pending.status = PAIRING_STATUS.EXPIRED;
    pending.token = null;
    this.#clearPendingTimer(pending.requestId);
    this.emitChanged();
  }

  async #claimPairing(requestId, secret) {
    const pending = this.pending.get(requestId);
    if (!pending || !equal(pending.secret, secret)) throw httpError(404, 'Pairing request was not found.');
    if (pending.status === PAIRING_STATUS.CLAIMED) return { status: PAIRING_STATUS.CLAIMED };
    if (pending.status === PAIRING_STATUS.APPROVED) {
      if (pending.expiresAt <= this.now()) { this.#expirePending(pending); return { status: PAIRING_STATUS.EXPIRED }; }
      const token = pending.token;
      if (!token) return { status: PAIRING_STATUS.EXPIRED };
      const device = {
        id: randomUUID(), name: pending.deviceName, platform: pending.platform,
        teammateId: pending.teammateId, tokenHash: tokenHash(token),
        createdAt: new Date(this.now()).toISOString(), lastSeenAt: null,
      };
      this.devices.push(device);
      pending.status = PAIRING_STATUS.CLAIMED;
      pending.token = null;
      this.#clearPendingTimer(pending.requestId);
      await this.#saveDevices();
      this.emitChanged();
      return { status: PAIRING_STATUS.CLAIMED, token, device: { id: device.id, name: device.name } };
    }
    return { status: pending.status };
  }

  #authenticate(request) {
    const header = String(request.headers.authorization || '');
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!TOKEN_PATTERN.test(token)) return null;
    const hash = Buffer.from(tokenHash(token), 'hex');
    const device = this.devices.find(item => { const stored = Buffer.from(item.tokenHash, 'hex'); return stored.length === hash.length && timingSafeEqual(stored, hash); });
    if (!device) return null;
    device.lastSeenAt = new Date(this.now()).toISOString();
    const lastWrite = this.lastSeenWrites.get(device.id) || 0;
    if (this.now() - lastWrite > DEVICE_ONLINE_WINDOW_MS) {
      this.lastSeenWrites.set(device.id, this.now());
      void this.#saveDevices().catch(() => {});
    }
    return device;
  }

  #clean(value, limit = MAX_EVENT_DETAIL_CHARS) {
    const redacted = (() => { try { return this.engine.secretHistory?.clean?.(String(value ?? '')) ?? String(value ?? ''); } catch { return String(value ?? ''); } })();
    return redacted.slice(0, limit);
  }

  #emitSoon() {
    if (this.closed || this.emitTimer) return;
    this.emitTimer = setTimeout(() => { this.emitTimer = null; this.emitChanged(); }, EMIT_DEBOUNCE_MS);
    this.emitTimer.unref?.();
  }

  #rateEntry(device) {
    const now = this.now();
    let entry = this.rateLimits.get(device.id);
    if (!entry) { entry = { windowStart: now, counts: {}, turnWindowStart: now, turns: 0 }; this.rateLimits.set(device.id, entry); }
    else if (now - entry.windowStart >= DEVICE_RATE_WINDOW_MS) { entry.windowStart = now; entry.counts = {}; }
    return entry;
  }

  #rate(device, action) {
    const limit = DEVICE_RATE_LIMITS[action];
    if (!limit) return;
    const entry = this.#rateEntry(device);
    const used = entry.counts[action] || 0;
    if (used >= limit) {
      const error = httpError(429, 'Too many requests from this phone. Wait a moment.');
      error.retryAfter = Math.max(1, Math.ceil((entry.windowStart + DEVICE_RATE_WINDOW_MS - this.now()) / 1000));
      throw error;
    }
    entry.counts[action] = used + 1;
  }

  #recordTurn(device) {
    const now = this.now();
    const entry = this.#rateEntry(device);
    if (now - entry.turnWindowStart >= DEVICE_TURN_WINDOW_MS) { entry.turnWindowStart = now; entry.turns = 0; }
    if (entry.turns >= DEVICE_TURNS_PER_WINDOW) {
      const error = httpError(429, 'This phone reached its hourly limit for starting turns.');
      error.retryAfter = Math.max(1, Math.ceil((entry.turnWindowStart + DEVICE_TURN_WINDOW_MS - now) / 1000));
      throw error;
    }
    entry.turns += 1;
  }

  /** Action log for the desktop panel; never stores message text or tool arguments. */
  #audit(device, action, { sessionId = null, outcome = 'ok' } = {}) {
    this.activity.push({ at: new Date(this.now()).toISOString(), deviceId: device.id, deviceName: device.name, action, sessionId, outcome });
    if (this.activity.length > DEVICE_ACTIVITY_LIMIT) this.activity.splice(0, this.activity.length - DEVICE_ACTIVITY_LIMIT);
    this.#emitSoon();
  }

  #requestOrigin(request) {
    const host = String(request.headers.host || '');
    let target;
    try { target = new URL(`https://${host}`); } catch { throw httpError(403, ADDRESS_DENIED); }
    const allowed = new Set([LOOPBACK_IPV4, 'localhost', ...this.addresses]);
    for (const name of [this.hostname, `${this.hostname}.local`]) if (DNS_SAN.test(name || '')) allowed.add(name.toLowerCase());
    const certificate = new X509Certificate(this.leaf.certPem);
    const name = target.hostname.toLowerCase();
    const certified = isIP(name) ? certificate.checkIP(name) : certificate.checkHost(name);
    if (!allowed.has(name) || !certified || target.username || target.password || target.pathname !== '/' || target.search || target.hash ||
        target.host !== host.toLowerCase() || Number(target.port || HTTPS_DEFAULT_PORT) !== this.port) throw httpError(403, ADDRESS_DENIED);
    const origin = request.headers.origin;
    if ((origin !== undefined && origin !== target.origin) || request.headers['sec-fetch-site'] === 'cross-site') throw httpError(403, 'Open the phone page on this desktop address.');
    return target.origin;
  }

  #assignedTeammate(device) {
    const teammate = this.#teammates().find(item => item.id === device.teammateId);
    if (!teammate) throw httpError(409, 'Choose an existing teammate for this phone in desktop Settings.');
    return teammate;
  }

  #ownedTask(device, id) {
    // Owner mismatch and nonexistent task have the same response, including corrupt caller identities.
    if (!UUID_PATTERN.test(id || '')) throw httpError(404, 'Saved request was not found.');
    this.#assignedTeammate(device);
    const task = this.engine.assistant().tasks.list({ ownerId: device.teammateId }).find(item => item.id === id);
    if (!task) throw httpError(404, 'Saved request was not found.');
    return task;
  }

  #taskView(task) {
    let remaining = PHONE_TASK_DETAIL_BYTES, detailsOmitted = false;
    const excerpt = (value, limit = MAX_EVENT_DETAIL_CHARS) => {
      const safe = this.#clean(value, limit);
      let low = 0, high = safe.length;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (Buffer.byteLength(JSON.stringify(safe.slice(0, middle))) <= remaining) low = middle;
        else high = middle - 1;
      }
      const result = safe.slice(0, low);
      remaining = Math.max(0, remaining - Buffer.byteLength(JSON.stringify(result)));
      detailsOmitted ||= result.length < String(value || '').length;
      return result;
    };
    const items = (values, recent = false) => {
      detailsOmitted ||= values.length > PHONE_TASK_DETAIL_ITEMS;
      return recent ? values.slice(-PHONE_TASK_DETAIL_ITEMS) : values.slice(0, PHONE_TASK_DETAIL_ITEMS);
    };
    const goal = excerpt(task.goal, MAX_PROMPT_CHARS), reply = excerpt(task.reply);
    const checklist = items(task.checklist).map(item => ({ content: excerpt(item.content), status: item.status })).filter(item => item.content);
    const references = items(task.context?.references || []).map(item => ({ name: excerpt(item.name, PHONE_CONTEXT_TITLE_CHARS), excerpt: excerpt(item.excerpt), truncated: Boolean(item.truncated) })).filter(item => item.name);
    const receipts = items(task.steps, true).map(step => ({ tool: excerpt(step.tool), phase: step.phase, result: excerpt(step.result), failed: Boolean(step.isError) })).filter(item => item.tool);
    return {
      id: task.id, goal, status: task.status, updatedAt: task.updatedAt,
      resumable: RESUMABLE_PHONE_STATES.has(task.status), reply, checklist, receipts, references, detailsOmitted,
    };
  }

  #previewFor(device, id, taskId = null) {
    const preview = this.contextPreviews.get(id);
    if (!preview || preview.deviceId !== device.id || preview.ownerId !== device.teammateId || preview.expiresAt <= this.now() || preview.taskId !== taskId || preview.claimed) throw httpError(404, 'Review the selected context again before sending.');
    return preview;
  }

  #recordEvent(target, event, max = target.maxEvents || MAX_RUN_EVENTS) {
    if (target.events.length >= max) target.events.splice(0, target.events.length - max + 1);
    target.events.push({ sequence: ++target.sequence, ...event, ...(typeof event.detail === 'string' ? { detail: event.detail.slice(0, MAX_EVENT_DETAIL_CHARS) } : {}) });
  }

  #flushText(target) {
    if (!target.textBuffer) return;
    const text = target.textBuffer; target.textBuffer = '';
    this.#recordEvent(target, { type: 'message', detail: text });
  }

  #finishRun(run, status) {
    if (run.finished) return;
    this.#flushText(run);
    run.finished = Date.now();
    run.status = status;
    run.pending = null;
    if (run.timer) clearTimeout(run.timer);
    run.timer = null;
    run.unsubscribe?.();
    run.unsubscribe = null;
    this.#recordEvent(run, { type: 'done', detail: status });
    for (const [id, item] of this.runs) if (item.finished && Date.now() - item.finished > RUN_RETENTION_MS) this.runs.delete(id);
    this.emitChanged();
  }

  #cancelRun(run) {
    if (run.finished) return;
    run.cancelled = true;
    if (this.engine.turnIds?.get(run.threadId) === run.turnId) { try { this.engine.cancel(run.threadId); } catch {} }
    this.#finishRun(run, 'cancelled');
  }

  #onEngineEvent(run, event) {
    if (run.finished || event.threadId !== run.threadId) return;
    if (run.turnId && event.turnId && event.turnId !== run.turnId) return;
    this.#dispatchEngineEvent(run, event, { notify: () => this.emitChanged() });
  }

  #dispatchEngineEvent(target, event, { notify = () => {}, watching = false } = {}) {
    switch (event.type) {
      case 'turn-start':
        if (watching) {
          target.turnId = event.turnId || target.turnId;
          target.status = 'running';
          target.error = null;
          target.pending = null;
          target.pendingById?.clear();
        } else target.turnId ||= event.turnId || null;
        this.#recordEvent(target, { type: 'status', detail: 'Working on your request' });
        break;
      case 'assistant-delta':
        target.textBuffer += String(event.text || '');
        if (typeof target.replyText === 'string') target.replyText = (target.replyText + String(event.text || '')).slice(0, MAX_REPLY_CHARS);
        if (target.textBuffer.length >= 160) this.#flushText(target);
        break;
      case 'message-end':
        this.#flushText(target);
        break;
      case 'tool-call':
        this.#flushText(target);
        target.toolNames?.set(event.callId, event.name);
        this.#recordEvent(target, { type: 'tool', name: event.name, detail: typeof event.args === 'string' ? event.args : JSON.stringify(event.args ?? {}) });
        break;
      case 'tool-result':
        this.#flushText(target);
        this.#recordEvent(target, { type: 'tool-result', name: target.toolNames?.get(event.callId) || 'tool', detail: String(event.text || ''), failed: Boolean(event.isError) });
        break;
      case 'approval-request':
        if (event.routineId) break;
        this.#flushText(target);
        target.pending = { id: event.requestId, name: event.toolName, detail: this.#clean(event.detail) };
        target.pendingById?.set(event.requestId, { requestId: event.requestId, name: event.toolName, detail: this.#clean(event.detail) });
        if (!target.finished) target.status = 'waiting';
        this.#recordEvent(target, { type: 'approval', name: event.toolName, detail: this.#clean(event.detail) });
        notify();
        break;
      case 'approval-resolved':
        if (target.pendingById) {
          target.pendingById.delete(event.requestId);
          this.#recordEvent(target, { type: 'approval-resolved', name: event.requestId, detail: 'resolved', ...(event.threadId ? { threadId: event.threadId } : {}) });
        }
        break;
      case 'error':
        this.#flushText(target);
        target.error = this.#clean(event.message);
        this.#recordEvent(target, { type: 'error', detail: target.error, failed: true });
        break;
      case 'turn-end':
        if (target.turnId && event.turnId !== target.turnId) break;
        this.#flushText(target);
        if (watching) {
          target.status = target.error ? 'failed' : 'completed';
          target.pending = null;
          target.pendingById?.clear();
          this.#recordEvent(target, { type: 'done', detail: target.status });
        }
        break;
      default:
        break;
    }
  }

  async #startRun(device, prompt, { taskId, preview } = {}) {
    this.#assignedTeammate(device);
    if (this.engine.turns?.has(device.teammateId)) throw httpError(409, 'The desktop assistant is busy with another reply on this teammate.');
    if ([...this.runs.values()].some(run => run.deviceId === device.id && !run.finished)) throw httpError(409, 'This phone already has a running request.');
    if (this.runs.size >= MAX_RUNS) for (const [id, run] of this.runs) if (run.finished) this.runs.delete(id);
    const run = {
      id: randomUUID(), deviceId: device.id, threadId: device.teammateId, turnId: null,
      status: 'running', sequence: 0, events: [], textBuffer: '', replyText: '', reply: '',
      pending: null, error: null, finished: null, cancelled: false, timer: null,
      unsubscribe: null, toolNames: new Map(),
    };
    run.unsubscribe = this.engine.onEvent?.(event => this.#onEngineEvent(run, event)) || null;
    this.runs.set(run.id, run);
    run.timer = setTimeout(() => this.#cancelRun(run), RUN_TIMEOUT_MS);
    run.timer.unref?.();
    let started;
    try {
      if (preview) preview.claimed = true;
      await this.engine.init();
      // Recheck after init: revocation/reassignment may happen while initialization awaits.
      if (!this.devices.includes(device) || device.teammateId !== run.threadId) throw new Error('This phone assignment changed. Connect again.');
      const attachments = preview ? [{ name: `${preview.context.title}.txt`, data: Buffer.from(preview.context.text, 'utf8').toString('base64') }] : null;
      started = taskId
        ? await this.engine.assistant().resume({ id: run.threadId, taskId, surface: 'phone', attachments })
        : await this.engine.send(run.threadId, prompt, attachments, { surface: 'phone' });
      if (preview) this.contextPreviews.delete(preview.id);
    }
    catch (error) {
      if (preview) preview.claimed = false;
      run.error = this.#clean(error.message || String(error));
      this.#finishRun(run, 'failed');
      throw httpError(409, run.error);
    }
    run.turnId = started?.turnId || run.turnId;
    const answer = this.engine.waitForTurn(device.teammateId);
    void Promise.resolve(answer).then(reply => {
      if (run.finished) return;
      run.reply = this.#clean(typeof reply === 'string' && reply.trim() ? reply : run.replyText, MAX_REPLY_CHARS);
      this.#finishRun(run, 'completed');
    }).catch(error => {
      if (run.finished) return;
      run.error ||= this.#clean(error?.message || String(error));
      this.#finishRun(run, 'failed');
    });
    return run;
  }

  #runView(run, after) {
    if (run.pending && !this.engine.approvals?.pending?.has(run.pending.id)) {
      run.pending = null;
      if (run.status === 'waiting' && !run.finished) run.status = 'running';
    }
    this.#flushText(run);
    return {
      id: run.id, status: run.status, pending: run.pending, reply: run.reply,
      ...(run.error ? { error: run.error } : {}),
      events: run.events.filter(event => event.sequence > after),
    };
  }

  #sessionTeammate(rawId) {
    const id = String(rawId || '');
    if (!PHONE_SESSION_ID_PATTERN.test(id)) throw httpError(404, 'Session was not found.');
    const teammate = this.#teammates().find(item => item.id === id);
    if (!teammate) throw httpError(404, 'Session was not found.');
    return teammate;
  }

  #projectNames() {
    try { return this.engine.listProjects?.() || []; } catch { return []; }
  }

  #pendingFor(sessionId) {
    try {
      return this.engine.listApprovals().filter(item => item.threadId === sessionId).map(item => ({ requestId: item.requestId, name: item.toolName, detail: this.#clean(item.detail) }));
    } catch { return []; }
  }

  #sessionsView() {
    const projects = this.#projectNames();
    let pending = [];
    try { pending = this.engine.listApprovals(); } catch { pending = []; }
    const counts = new Map();
    for (const item of pending) counts.set(item.threadId, (counts.get(item.threadId) || 0) + 1);
    const recency = value => { const parsed = Date.parse(value || ''); return Number.isFinite(parsed) ? parsed : 0; };
    return this.#teammates().map(item => ({
      id: item.id, name: item.name, color: item.color || null, emoji: item.emoji || null,
      projectId: item.projectId || null, projectName: projects.find(project => project.id === item.projectId)?.name || null,
      lastMessage: this.#clean(item.lastMessage || ''), lastMessageAt: item.lastMessageAt || null,
      running: Boolean(this.engine.turns?.has(item.id)), pendingApprovals: counts.get(item.id) || 0,
    })).sort((left, right) => recency(right.lastMessageAt) - recency(left.lastMessageAt)).slice(0, PHONE_SESSION_LIMIT);
  }

  #sessionView(teammate) {
    let thread = [];
    try { thread = this.engine.loadThread(teammate.id) || []; } catch { thread = []; }
    let remaining = PHONE_SESSION_READ_BYTES;
    let truncated = false;
    const cost = entry => Buffer.byteLength(JSON.stringify(entry));
    // Newest entries survive first; older ones are dropped when the budget runs out.
    const take = (list, cap) => {
      const kept = [];
      for (let index = list.length - 1; index >= 0 && kept.length < cap; index--) {
        const bytes = cost(list[index]);
        if (bytes > remaining) { truncated = true; break; }
        remaining -= bytes; kept.unshift(list[index]);
      }
      if (kept.length < Math.min(list.length, cap)) truncated = true;
      return kept;
    };
    const pending = this.#pendingFor(teammate.id).slice(0, PHONE_SESSION_PENDING_LIMIT);
    for (let index = pending.length - 1; index >= 0; index--) {
      const bytes = cost(pending[index]);
      if (bytes > remaining) { pending.splice(index, 1); truncated = true; }
      else remaining -= bytes;
    }
    const messages = take(thread.filter(item => ['user', 'assistant'].includes(item.role)).slice(-PHONE_SESSION_MESSAGE_LIMIT).map((item, index) => ({
      id: String(item.id || `message-${index}`), role: item.role, content: this.#clean(item.content, MAX_PROMPT_CHARS),
    })).filter(item => item.content), PHONE_SESSION_MESSAGE_LIMIT);
    const tools = take(thread.filter(item => item.role === 'tool' && !item.hidden).slice(-PHONE_SESSION_TOOL_LIMIT).map((item, index) => ({
      id: String(item.id || item.callId || `tool-${index}`), name: String(item.name || 'tool'),
      status: item.isError ? 'failed' : 'succeeded',
      detail: this.#clean(typeof item.args === 'string' ? item.args : JSON.stringify(item.args ?? {})),
      result: this.#clean(String(item.result || '')), failed: Boolean(item.isError),
    })), PHONE_SESSION_TOOL_LIMIT);
    const project = this.#projectNames().find(item => item.id === teammate.projectId);
    return {
      session: {
        id: teammate.id, name: teammate.name, color: teammate.color || null, emoji: teammate.emoji || null,
        projectId: teammate.projectId || null, projectName: project?.name || null,
        running: Boolean(this.engine.turns?.has(teammate.id)), turnId: this.engine.turnIds?.get(teammate.id) || null,
      },
      messages, tools, pending, truncated,
    };
  }

  #watch(device, sessionId) {
    const key = `${device.id}:${sessionId}`;
    const existing = this.sessionWatchers.get(key);
    if (existing) {
      existing.sessionId = sessionId;
      existing.lastPollAt = this.now();
      existing.expiresAt = this.now() + SESSION_WATCH_TTL_MS;
      return existing;
    }
    this.#sweepWatchers();
    const owned = [...this.sessionWatchers.values()].filter(item => item.deviceId === device.id).length;
    if (owned >= MAX_WATCHERS_PER_DEVICE) throw httpError(409, 'Too many sessions are open. Close one on the phone.');
    while (this.sessionWatchers.size >= MAX_SESSION_WATCHERS) {
      let oldest = null;
      for (const item of this.sessionWatchers.values()) if (!oldest || item.lastPollAt < oldest.lastPollAt) oldest = item;
      if (!oldest) break;
      this.#dropWatcher(`${oldest.deviceId}:${oldest.sessionId}`);
    }
    const running = Boolean(this.engine.turns?.has(sessionId));
    const watcher = {
      deviceId: device.id, sessionId, sequence: 0, events: [], textBuffer: '', maxEvents: MAX_SESSION_EVENTS,
      turnId: this.engine.turnIds?.get(sessionId) || null, status: running ? 'running' : 'idle',
      pending: null, pendingById: new Map(), toolNames: new Map(), error: null,
      lastPollAt: this.now(), expiresAt: this.now() + SESSION_WATCH_TTL_MS, unsubscribe: null,
    };
    watcher.unsubscribe = this.engine.onEvent?.(event => this.#onWatchEvent(watcher, event)) || null;
    this.sessionWatchers.set(key, watcher);
    this.#audit(device, 'watch', { sessionId });
    return watcher;
  }

  #onWatchEvent(watcher, event) {
    if (event.type === 'approval-resolved') {
      if (event.threadId !== watcher.sessionId && !watcher.pendingById.has(event.requestId)) return;
      this.#dispatchEngineEvent(watcher, event, { watching: true });
      return;
    }
    if (event.threadId !== watcher.sessionId) return;
    if (watcher.turnId && event.turnId && event.turnId !== watcher.turnId && event.type !== 'turn-start') return;
    this.#dispatchEngineEvent(watcher, event, { watching: true });
  }

  #watchView(watcher, after) {
    this.#flushText(watcher);
    const oldest = watcher.events[0]?.sequence ?? watcher.sequence + 1;
    return {
      id: watcher.sessionId, sequence: watcher.sequence, oldestSequence: oldest,
      reset: after > watcher.sequence || (watcher.events.length > 0 && after < oldest - 1),
      running: Boolean(this.engine.turns?.has(watcher.sessionId)), turnId: watcher.turnId,
      pending: this.#pendingFor(watcher.sessionId),
      events: watcher.events.filter(event => event.sequence > after),
    };
  }

  #dropWatcher(key) {
    const watcher = this.sessionWatchers.get(key);
    if (!watcher) return;
    try { watcher.unsubscribe?.(); } catch {}
    this.sessionWatchers.delete(key);
  }

  #dropDeviceWatchers(deviceId) {
    for (const [key, watcher] of this.sessionWatchers) if (watcher.deviceId === deviceId) this.#dropWatcher(key);
  }

  #sweepWatchers() {
    const now = this.now();
    const known = this.sessionWatchers.size ? new Set(this.#teammates().map(item => item.id)) : null;
    for (const [key, watcher] of this.sessionWatchers) {
      if (watcher.expiresAt <= now || (known && !known.has(watcher.sessionId))) this.#dropWatcher(key);
    }
  }

  async #startSessionMessage(device, teammate, text) {
    this.#rate(device, 'message');
    this.#recordTurn(device);
    await this.engine.init();
    if (!this.devices.includes(device)) throw httpError(401, 'Pair this phone with the desktop first.');
    if (!this.#teammates().some(item => item.id === teammate.id)) throw httpError(404, 'Session was not found.');
    if (this.engine.turns?.has(teammate.id)) throw httpError(409, 'The assistant is already replying on this computer.');
    const watcher = this.#watch(device, teammate.id);
    let started;
    try { started = await this.engine.send(teammate.id, text, null, { surface: 'phone' }); }
    catch (error) {
      this.#dropWatcher(`${device.id}:${teammate.id}`);
      throw httpError(409, this.#clean(error.message || String(error)));
    }
    watcher.turnId = started?.turnId || watcher.turnId;
    watcher.status = 'running';
    this.#audit(device, 'message', { sessionId: teammate.id });
    return started;
  }

  async #readBody(request, maxBytes = MAX_REQUEST_BYTES) {
    const declared = Number(request.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) throw httpError(413, 'The request is too large.');
    const type = String(request.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw httpError(415, 'Send JSON to this endpoint.');
    const chunks = []; let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > maxBytes) throw httpError(413, 'The request is too large.');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { throw httpError(400, 'The request could not be read.'); }
  }

  async #handle(request, response) {
    const reply = (status, data, extraHeaders = {}) => {
      if (response.headersSent) return;
      response.writeHead(status, {
        'content-type': 'application/json', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'",
        ...extraHeaders,
      });
      response.end(JSON.stringify(data));
    };
    try {
      // Native clients omit Origin. Browsers must use this exact certified listener;
      // no CORS headers, cookies, arbitrary Host names or origin reflection.
      this.#requestOrigin(request);
      this.#sweepWatchers();
      const url = new URL(request.url || '/', 'https://pairing.invalid');
      const pathname = url.pathname.replace(/\/+$/, '') || '/';
      if (CLIENT_ASSETS.has(pathname) && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported phone page address.');
        const asset = CLIENT_ASSETS.get(pathname);
        const source = await fs.readFile(fileURLToPath(asset.file));
        const bytes = pathname === PHONE_CLIENT_ROOT ? source.toString('utf8').replaceAll(CLIENT_ROOT_MARKER, PHONE_CLIENT_ROOT) : source;
        response.writeHead(200, { 'content-type': asset.type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer', 'content-security-policy': CLIENT_CSP, 'x-frame-options': 'DENY',
          'permissions-policy': 'camera=(), microphone=(), geolocation=()' });
        response.end(bytes); return;
      }
      if (pathname === ROUTE_PAIR && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['code', 'deviceName', 'platform'].includes(key))) throw httpError(400, 'Unsupported pairing request.');
        const code = normalizePairingCode(input.code);
        const invitation = this.invitation;
        if (!invitation || invitation.expiresAt <= this.now()) { this.#clearInvitation(); throw httpError(410, 'This pairing code expired. Generate a new one on the computer.'); }
        if (!code || !equal(code, invitation.code)) {
          invitation.attempts++;
          if (invitation.attempts >= MAX_INVITATION_ATTEMPTS) this.#clearInvitation();
          this.emitChanged();
          throw httpError(403, 'That pairing code is not correct. Check the computer and try again.');
        }
        this.#clearInvitation();
        if (typeof input.deviceName !== 'string' || typeof input.platform !== 'string') throw httpError(400, 'Name this phone first.');
        const pending = this.#newPairingRequest({ deviceName: input.deviceName, platform: input.platform });
        reply(202, { status: PAIRING_STATUS.PENDING, requestId: pending.requestId, secret: pending.secret, expiresAt: iso(pending.expiresAt) });
        return;
      }
      const claim = pathname.match(PAIR_ROUTE);
      if (claim && request.method === 'GET') {
        const secret = String(request.headers['x-pair-secret'] || '');
        if (!secret || secret.length > 128) throw httpError(401, 'Pairing request secret is missing.');
        reply(200, await this.#claimPairing(claim[1], secret));
        return;
      }
      if (pathname === ROUTE_REVOKE && request.method === 'POST') {
        const device = this.#authenticate(request);
        if (!device) throw httpError(401, 'Pair this phone with the desktop first.');
        await this.revokeDevice(device.id);
        reply(200, { revoked: true });
        return;
      }
      const device = this.#authenticate(request);
      if (!device) throw httpError(401, 'Pair this phone with the desktop first.');
      // When a phone names a call, it must be the current one; stale taps lose politely.
      const callId = value => {
        if (value === undefined) return;
        const current = this.calls?.viewerState?.().id;
        if (typeof value !== 'string' || !current || value !== current) throw httpError(404, 'This call is no longer current.');
      };
      if (pathname === PHONE_ROUTES.callsCurrent && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported call query.');
        this.#rate(device, 'call');
        const call = this.calls?.viewerState?.() || { phase: 'idle', videoReady: false, source: 'camera' };
        reply(200, { call, video: { ready: call.videoReady === true, source: call.source || 'camera', capabilities: ['camera', 'screen', 'see', 'stream'] } });
        return;
      }
      if (pathname === PHONE_ROUTES.callAccept && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'id')) throw httpError(400, 'Unsupported call answer.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, { call: await this.calls.accept(device) }); return;
      }
      if (pathname === PHONE_ROUTES.callDecline && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => key !== 'id')) throw httpError(400, 'Unsupported call answer.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, { call: await this.calls.decline(device) }); return;
      }
      if (pathname === PHONE_ROUTES.callEnd && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['id', 'reason'].includes(key)) ||
          (input.reason !== undefined && typeof input.reason !== 'string')) throw httpError(400, 'Unsupported call end.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, { call: await this.calls.end('phone-ended') }); return;
      }
      if (pathname === PHONE_ROUTES.callSource && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['id', 'source'].includes(key)) ||
          typeof input.source !== 'string' || !['camera', 'screen'].includes(input.source)) throw httpError(400, 'Choose the camera or the screen.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, { call: await this.calls.setSource(device, input.source) }); return;
      }
      if (pathname === PHONE_ROUTES.callReasons && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported reason query.');
        if (!this.reasons) throw httpError(503, 'Call reasons are not ready on this computer yet.');
        this.#rate(device, 'read');
        reply(200, { reasons: this.reasons.list(), state: this.reasons.stateView(), proposals: this.reasons.listProposals() });
        return;
      }
      if (pathname === PHONE_ROUTES.callAct && request.method === 'POST') {
        const input = await this.#readBody(request);
        const actions = Object.values(CALL_REASON_ACTIONS);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['reasonId', 'action'].includes(key))
          || typeof input.reasonId !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(input.reasonId) || !actions.includes(input.action)) {
          throw httpError(400, 'Unsupported reason action.');
        }
        if (!this.reasons) throw httpError(503, 'Call reasons are not ready on this computer yet.');
        this.#rate(device, 'call');
        const result = await this.reasons.act(input.reasonId, input.action);
        if (['approve', 'decline'].includes(input.action) && result.reason) this.#audit(device, 'approval', { sessionId: result.reason.threadId || null, outcome: input.action });
        reply(result.status === 'resolved' ? 200 : result.status === 'conflict' ? 409 : result.status === 'invalid' ? 400 : 404, result);
        return;
      }
      if (pathname === PHONE_ROUTES.callFrame && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported call frame query.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        this.#rate(device, 'call');
        reply(200, { frame: await this.calls.frame(device) }); return;
      }
      if (pathname === PHONE_ROUTES.callStream && request.method === 'GET') {
        // One frame per line over the paired TLS connection: the phone's pinned
        // transport cannot trust a plain WebSocket, and polling was the snapshot.
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        const active = this.calls.viewerState?.() || {};
        const wanted = url.searchParams.get('call') || '';
        if (!active.id || active.phase !== 'active' || wanted !== active.id) throw httpError(404, 'This call is no longer current.');
        this.#rate(device, 'call');
        const subscription = this.calls.openStream(device, jpeg => {
          if (response.writableEnded) return;
          if (response.writableLength > CALL_STREAM_BACKLOG_BYTES) return; // A queued frame is stale by the time it drains.
          response.write(`${JSON.stringify({ t: 'frame', jpeg })}\n`);
        }, () => { try { response.end(); } catch {} });
        if (!subscription) throw httpError(503, 'Live video is not ready on this computer.');
        response.writeHead(200, { 'content-type': 'application/x-ndjson', 'cache-control': 'no-store',
          'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' });
        response.flushHeaders?.(); // Headers only flush with the first body write otherwise.
        const done = () => { try { subscription.close(); } catch {} };
        request.on('close', done);
        response.on('close', done);
        response.on('error', done);
        return;
      }
      if (pathname === PHONE_ROUTES.callSee && request.method === 'POST') {
        const input = await this.#readBody(request, CALL_FRAME_BYTES + 4096);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['id', 'jpeg'].includes(key)) || typeof input.jpeg !== 'string') throw httpError(400, 'Unsupported camera frame.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, this.calls.receivePhoneFrame(device, input.jpeg)); return;
      }
      if (pathname === PHONE_ROUTES.callCameras && request.method === 'GET') {
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        this.#rate(device, 'call');
        reply(200, { cameras: await this.calls.cameras() }); return;
      }
      if (pathname === PHONE_ROUTES.callDevice && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['id', 'device'].includes(key)) ||
          typeof input.device !== 'string' || !input.device.trim()) throw httpError(400, 'Choose a camera on this computer.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, { call: await this.calls.setDevice(device, input.device) }); return;
      }
      if (pathname === PHONE_ROUTES.callSignal && request.method === 'POST') {
        const input = await this.#readBody(request, CALL_SIGNAL_BYTES + 1024);
        if (!input || typeof input !== 'object' || Object.keys(input).some(key => !['id', 'kind', 'payload'].includes(key)) ||
          !['offer', 'ice'].includes(input.kind) || !input.payload || typeof input.payload !== 'object') throw httpError(400, 'Unsupported call signal.');
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        callId(input.id);
        this.#rate(device, 'call');
        reply(200, await this.calls.signal(device, { kind: input.kind, payload: input.payload })); return;
      }
      if (pathname === PHONE_ROUTES.callSignal && request.method === 'GET') {
        if (!this.calls) throw httpError(503, 'Calls are not ready on this computer yet.');
        this.#rate(device, 'call');
        const after = Number(url.searchParams.get('after') || 0);
        reply(200, this.calls.pollSignals(device, Number.isSafeInteger(after) ? after : 0)); return;
      }
      if (pathname === PHONE_ROUTES.push && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported push query.');
        this.#rate(device, 'read');
        if (!this.push) throw httpError(503, 'Computer notifications are not ready yet.');
        reply(200, this.push.status(device.id));
        return;
      }
      if (pathname === PHONE_ROUTES.pushRegister && request.method === 'POST') {
        this.#rate(device, 'message');
        if (!this.push) throw httpError(503, 'Computer notifications are not ready yet.');
        const input = await this.#readBody(request);
        if (!input || Object.keys(input).some(key => !['token', 'scope', 'platform'].includes(key))) throw httpError(400, 'Unsupported notification registration.');
        const registered = this.push.register(device.id, input);
        reply(201, registered);
        return;
      }
      if (pathname === PHONE_ROUTES.pushRegister && request.method === 'DELETE') {
        this.#rate(device, 'read');
        this.push?.removeDevice(device.id);
        reply(200, { removed: true });
        return;
      }
      if (pathname === ROUTE_SESSIONS && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        this.#rate(device, 'read');
        reply(200, { computer: this.hostname, sessions: this.#sessionsView() });
        return;
      }
      const sessionMatch = pathname.match(SESSION_ROUTE);
      if (sessionMatch && request.method === 'GET') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        this.#rate(device, 'read');
        reply(200, this.#sessionView(this.#sessionTeammate(sessionMatch[1])));
        return;
      }
      const eventsMatch = pathname.match(SESSION_EVENTS_ROUTE);
      if (eventsMatch && request.method === 'DELETE') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        this.#rate(device, 'read');
        const teammate = this.#sessionTeammate(eventsMatch[1]);
        this.#dropWatcher(`${device.id}:${teammate.id}`);
        reply(200, { watching: false });
        return;
      }
      if (eventsMatch && request.method === 'GET') {
        if (url.search && !/^\?after=\d+$/.test(url.search)) throw httpError(400, 'Invalid event cursor.');
        const after = Number(url.searchParams.get('after') ?? 0);
        if (!Number.isSafeInteger(after) || after < 0) throw httpError(400, 'Invalid event cursor.');
        this.#rate(device, 'read');
        const teammate = this.#sessionTeammate(eventsMatch[1]);
        reply(200, this.#watchView(this.#watch(device, teammate.id), after));
        return;
      }
      const sendMatch = pathname.match(SESSION_MESSAGES_ROUTE);
      if (sendMatch && request.method === 'POST') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        const teammate = this.#sessionTeammate(sendMatch[1]);
        const input = await this.#readBody(request);
        if (!input || typeof input.text !== 'string' || !input.text.trim() || input.text.length > MAX_PROMPT_CHARS || Object.keys(input).some(key => key !== 'text')) throw httpError(400, 'Write a message for this session.');
        const started = await this.#startSessionMessage(device, teammate, input.text.trim());
        reply(202, { turnId: started?.turnId || null });
        return;
      }
      const stopMatch = pathname.match(SESSION_STOP_ROUTE);
      if (stopMatch && request.method === 'POST') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        const teammate = this.#sessionTeammate(stopMatch[1]);
        this.#rate(device, 'stop');
        const running = Boolean(this.engine.turns?.has(teammate.id));
        if (running) { try { this.engine.cancel(teammate.id); } catch {} }
        this.#audit(device, 'stop', { sessionId: teammate.id, outcome: running ? 'ok' : 'denied' });
        reply(200, { stopped: running });
        return;
      }
      const sessionApproval = pathname.match(SESSION_APPROVAL_ROUTE);
      if (sessionApproval && request.method === 'POST') {
        if (url.search) throw httpError(400, 'Unsupported session query.');
        const teammate = this.#sessionTeammate(sessionApproval[1]);
        this.#rate(device, 'approval');
        const input = await this.#readBody(request);
        if (!input || typeof input.allow !== 'boolean' || Object.keys(input).length !== 1) throw httpError(400, 'Invalid approval.');
        const entry = this.engine.approvals?.pending?.get(sessionApproval[2]);
        if (!entry) throw httpError(409, 'This approval is no longer pending.');
        if (entry.threadId !== teammate.id) throw httpError(404, 'This approval belongs to another session.');
        const accepted = this.engine.respondApproval(sessionApproval[2], input.allow ? 'yes' : 'no');
        if (!accepted) throw httpError(409, 'This approval is no longer pending.');
        this.#audit(device, 'approval', { sessionId: teammate.id, outcome: input.allow ? 'ok' : 'denied' });
        reply(200, { accepted: true });
        return;
      }
      if ([PHONE_ROUTES.history, PHONE_ROUTES.tasks].includes(pathname) && request.method === 'GET') {
        if (url.search) throw httpError(400, 'The phone can only read its assigned conversation.');
        this.#rate(device, 'read');
        const teammate = this.#assignedTeammate(device);
        if (pathname === PHONE_ROUTES.tasks) {
          reply(200, { tasks: this.engine.assistant().tasks.list({ ownerId: teammate.id }).slice(0, PHONE_TASK_LIMIT).map(task => this.#taskView(task)) });
        } else {
          let remaining = PHONE_HISTORY_CHARS;
          const messages = this.engine.loadThread(teammate.id).filter(item => ['user', 'assistant'].includes(item.role)).slice(-PHONE_HISTORY_LIMIT).reverse().map(item => {
            const content = this.#clean(item.content, Math.min(remaining, MAX_PROMPT_CHARS)); remaining -= content.length;
            return { role: item.role, content };
          }).filter(item => item.content).reverse();
          reply(200, { teammate: { id: teammate.id, name: teammate.name }, messages });
        }
        return;
      }
      if (pathname === PHONE_ROUTES.context && request.method === 'POST') {
        this.#assignedTeammate(device);
        const input = await this.#readBody(request);
        if (!input || Object.keys(input).some(key => !['title', 'text', 'taskId'].includes(key)) || typeof input.title !== 'string' || !input.title.trim() || input.title.length > PHONE_CONTEXT_TITLE_CHARS ||
            typeof input.text !== 'string' || !input.text.trim() || input.text.length > PHONE_CONTEXT_TEXT_CHARS || Buffer.byteLength(input.text) > PHONE_CONTEXT_BYTES) throw httpError(400, 'Add a short source name and a bounded text excerpt to review.');
        if (input.taskId !== undefined) this.#ownedTask(device, input.taskId);
        for (const [id, preview] of this.contextPreviews) if (preview.expiresAt <= this.now()) this.contextPreviews.delete(id);
        if (this.contextPreviews.size >= PHONE_CONTEXT_LIMIT) throw httpError(409, 'Finish or remove an earlier context preview first.');
        const preview = { id: randomUUID(), deviceId: device.id, ownerId: device.teammateId, taskId: input.taskId ?? null,
          context: { title: this.#clean(safeName(input.title, PHONE_CONTEXT_TITLE_CHARS), PHONE_CONTEXT_TITLE_CHARS), text: this.#clean(input.text.trim(), PHONE_CONTEXT_TEXT_CHARS) }, expiresAt: this.now() + PHONE_CONTEXT_TTL_MS };
        this.contextPreviews.set(preview.id, preview);
        reply(201, { id: preview.id, context: preview.context, expiresAt: iso(preview.expiresAt) }); return;
      }
      const contextMatch = pathname.match(CONTEXT_ROUTE);
      if (contextMatch && request.method === 'DELETE') {
        const preview = this.contextPreviews.get(contextMatch[1]);
        if (preview?.deviceId === device.id) this.contextPreviews.delete(preview.id);
        reply(200, { removed: true }); return;
      }
      const taskMatch = pathname.match(TASK_RESUME_ROUTE);
      if (taskMatch && request.method === 'POST') {
        const task = this.#ownedTask(device, taskMatch[1]);
        const input = await this.#readBody(request);
        if (!input || input.version !== PHONE_PAIRING_PROTOCOL_VERSION || Object.keys(input).some(key => !['version', 'contextId'].includes(key))) throw httpError(400, 'Unsupported saved request.');
        if (!RESUMABLE_PHONE_STATES.has(task.status)) throw httpError(409, 'This request cannot be continued now.');
        const preview = input.contextId === undefined ? null : this.#previewFor(device, input.contextId, task.id);
        const run = await this.#startRun(device, null, { taskId: task.id, preview });
        reply(202, { id: run.id }); return;
      }
      if (pathname === ROUTE_CAPABILITIES && request.method === 'GET') {
        const teammate = this.#teammates().find(item => item.id === device.teammateId);
        reply(200, {
          version: PHONE_PAIRING_PROTOCOL_VERSION, tools: ['desktop_run'], approvals: true,
          device: { id: device.id, name: device.name }, teammate: teammate ? { id: teammate.id, name: teammate.name } : null,
          app: { name: PAIRING_SERVICE_NAME }, computer: this.hostname, fingerprint: this.fingerprint(), continuity: true,
          sessions: true, push: Boolean(this.push),
          calls: Boolean(this.calls), callVideo: this.calls ? ['camera', 'screen', 'see'] : [], callAudio: Boolean(this.calls),
        });
        return;
      }
      if (pathname === ROUTE_RUNS && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || input.version !== PHONE_PAIRING_PROTOCOL_VERSION || typeof input.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > MAX_PROMPT_CHARS || Object.keys(input).some(key => !['version', 'prompt', 'contextId'].includes(key))) throw httpError(400, 'Unsupported desktop request.');
        const preview = input.contextId === undefined ? null : this.#previewFor(device, input.contextId);
        this.#rate(device, 'message');
        this.#recordTurn(device);
        const run = await this.#startRun(device, input.prompt.trim(), { preview });
        this.#audit(device, 'message', { sessionId: run.threadId });
        reply(202, { id: run.id });
        return;
      }
      const runMatch = pathname.match(RUN_ROUTE);
      if (runMatch) {
        const run = this.runs.get(runMatch[1]);
        if (!run || run.deviceId !== device.id) throw httpError(404, 'Desktop request was not found.');
        if (request.method === 'DELETE') { this.#rate(device, 'stop'); this.#cancelRun(run); this.#audit(device, 'stop', { sessionId: run.threadId }); reply(200, { cancelled: true }); return; }
        if (request.method === 'GET') {
          this.#rate(device, 'read');
          const after = Number(url.searchParams.get('after') || 0);
          if (!Number.isSafeInteger(after) || after < 0) throw httpError(400, 'Invalid event cursor.');
          reply(200, this.#runView(run, after));
          return;
        }
      }
      const approval = pathname.match(APPROVAL_ROUTE);
      if (approval && request.method === 'POST') {
        const input = await this.#readBody(request);
        if (!input || typeof input.allow !== 'boolean' || Object.keys(input).length !== 1) throw httpError(400, 'Invalid approval.');
        const run = this.runs.get(approval[1]);
        if (!run || run.deviceId !== device.id) throw httpError(404, 'Desktop request was not found.');
        if (!run.pending || run.pending.id !== approval[2] || run.finished) throw httpError(409, 'This approval is no longer pending.');
        this.#rate(device, 'approval');
        const accepted = this.engine.respondApproval(approval[2], input.allow ? 'yes' : 'no');
        if (!accepted) throw httpError(409, 'This approval is no longer pending.');
        this.#audit(device, 'approval', { sessionId: run.threadId, outcome: input.allow ? 'ok' : 'denied' });
        run.pending = null;
        if (run.status === 'waiting') run.status = 'running';
        reply(200, { accepted: true });
        return;
      }
      throw httpError(404, 'Unknown desktop operation.');
    } catch (error) {
      reply(error.status || 500, { error: error.status ? error.message : 'The desktop request could not be processed.' }, error.retryAfter ? { 'retry-after': String(error.retryAfter) } : {});
    }
  }
}

export { PAIRING_CONFIG_FILE, PAIRING_DEVICES_FILE, PAIRING_CERTIFICATE_FILE };
