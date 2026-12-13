/**
 * Phone pairing protocol shared by the desktop service, its tests and the
 * renderer. Invitation codes are short-lived and single-use; the long-lived
 * device token is only ever returned over the authenticated HTTPS response
 * after the desktop owner approves the request.
 */

export const PHONE_PAIRING_PROTOCOL_VERSION = 1;
export const PHONE_PAIRING_ROOT = '/v1/ankita-companion'; // Same root as the mobile companion client.
export const PAIRING_LINK_SCHEME = 'chief';
export const PAIRING_LINK_HOST = 'pair';

export const INVITATION_TTL_MS = 120000; // Two minutes: long enough to scan, short enough to limit guessing.
export const INVITATION_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // No 0/1/I/L/O: unambiguous when typed by hand.
export const INVITATION_CODE_LENGTH = 8; // ~39 bits from the alphabet above.
export const INVITATION_CODE_GROUP_SIZE = 4; // Display grouping only; stored code has no separators.
export const MAX_INVITATION_ATTEMPTS = 5; // Wrong guesses before the invitation is burned.
export const PENDING_APPROVAL_TTL_MS = 120000; // How long a scanned invitation waits on the desktop owner.
export const MAX_PENDING_PAIRINGS = 3; // Concurrent phones awaiting approval.
export const DEVICE_TOKEN_BYTES = 32; // 256-bit per-phone credential.
export const PAIR_SECRET_BYTES = 32; // Capability for polling one pairing request.
export const MAX_PAIRED_DEVICES = 10;
export const DEVICE_ONLINE_WINDOW_MS = 60000; // A request within a minute counts as connected.
export const MAX_DEVICE_NAME_CHARS = 64;
export const MAX_PLATFORM_CHARS = 32;

export const RUN_TIMEOUT_MS = 300000; // Overall phone run budget, matching the companion contract.
export const RUN_RETENTION_MS = 600000; // Finished runs stay readable for late polls.
export const MAX_RUNS = 20;
export const MAX_RUN_EVENTS = 128;
export const MAX_PROMPT_CHARS = 8000;
export const MAX_REPLY_CHARS = 24000;
export const MAX_EVENT_DETAIL_CHARS = 2400;
export const MAX_REQUEST_BYTES = 16384;
export const CALL_FRAME_BYTES = 400 * 1024; // Bytes: one base64 JPEG from the phone camera; larger is not a frame.
export const CALL_RING_TTL_MS = 45000; // Milliseconds a ringing call waits before it expires on its own.
export const CALL_ACTIVE_MAX_MS = 30 * 60 * 1000; // Milliseconds: hard cap on one active call, independent of use.
export const CALL_MESSAGE_CHARS = 240; // Characters shown on the phone ring screen under the caller name.
export const CALL_FRAME_MIN_INTERVAL_MS = 1200; // Milliseconds between accepted phone frames, so uploads stay bounded.
export const CALL_SIGNAL_BYTES = 64 * 1024; // Bytes per WebRTC offer/answer/ICE payload; an SDP fits comfortably.
export const CALL_SIGNAL_ENTRIES = 128; // Retained signals per call, so a stale poller cannot grow memory.

// Additive browser continuity contract; native v1 {version,prompt} stays valid.
export const PHONE_CLIENT_ROOT = `${PHONE_PAIRING_ROOT}/phone`;
export const PHONE_ROUTES = Object.freeze({ pair: `${PHONE_PAIRING_ROOT}/pair`, revoke: `${PHONE_PAIRING_ROOT}/pair/revoke`, capabilities: `${PHONE_PAIRING_ROOT}/capabilities`, runs: `${PHONE_PAIRING_ROOT}/runs`, history: `${PHONE_PAIRING_ROOT}/history`, tasks: `${PHONE_PAIRING_ROOT}/tasks`, context: `${PHONE_PAIRING_ROOT}/context`, sessions: `${PHONE_PAIRING_ROOT}/sessions`, push: `${PHONE_PAIRING_ROOT}/push`, pushRegister: `${PHONE_PAIRING_ROOT}/push/register`,
  callsCurrent: `${PHONE_PAIRING_ROOT}/calls/current`, callAccept: `${PHONE_PAIRING_ROOT}/calls/accept`, callDecline: `${PHONE_PAIRING_ROOT}/calls/decline`,
  callEnd: `${PHONE_PAIRING_ROOT}/calls/end`, callSource: `${PHONE_PAIRING_ROOT}/calls/source`, callFrame: `${PHONE_PAIRING_ROOT}/calls/frame`, callSee: `${PHONE_PAIRING_ROOT}/calls/see`, callSignal: `${PHONE_PAIRING_ROOT}/calls/signal`, callCameras: `${PHONE_PAIRING_ROOT}/calls/cameras`, callDevice: `${PHONE_PAIRING_ROOT}/calls/device`, callStream: `${PHONE_PAIRING_ROOT}/calls/stream`, callReasons: `${PHONE_PAIRING_ROOT}/calls/reasons`, callAct: `${PHONE_PAIRING_ROOT}/calls/act` });
export const PHONE_HISTORY_LIMIT = 40; // Visible user/assistant messages, never raw tools or hidden history.
export const PHONE_HISTORY_CHARS = 24000; // Total excerpt characters returned per history request.
export const PHONE_TASK_LIMIT = 30; // Most recent tasks in the assigned conversation.
export const PHONE_TASK_DETAIL_BYTES = 12000; // Combined JSON-encoded text bytes per phone task preview.
export const PHONE_TASK_DETAIL_ITEMS = 20; // Per checklist/reference/receipt list; full records remain on desktop.
export const PHONE_CONTEXT_TITLE_CHARS = 120; // Reviewed source label, not a file path.
export const PHONE_CONTEXT_TEXT_CHARS = 4000; // Fits the task store's bounded UTF-8 attachment metadata.
export const PHONE_CONTEXT_BYTES = 6000; // Reject oversized Unicode excerpts before attachment encoding.
export const PHONE_CONTEXT_TTL_MS = 120000; // A reviewed excerpt expires after two minutes without a send.
export const PHONE_CONTEXT_LIMIT = 20; // Maximum unconsumed previews across all devices.
export const PHONE_POLL_MS = 1000; // Browser run and pairing refresh interval in milliseconds.
export const PHONE_REQUEST_TIMEOUT_MS = 15000; // Browser HTTP request budget, independent of assistant run duration.
export const PHONE_SESSION_KEY = 'ankita-phone-session'; // Per-tab sessionStorage only; never localStorage/cookies.

// Session browsing: a paired phone may list and message any teammate on this computer.
export const PHONE_SESSION_ID_SOURCE = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'; // Teammate ids are slugs, never UUIDs.
export const PHONE_SESSION_ID_PATTERN = new RegExp(`^${PHONE_SESSION_ID_SOURCE}$`);
export const PHONE_SESSION_LIMIT = 24; // Most recent teammates returned in one list.
export const PHONE_SESSION_MESSAGE_LIMIT = 40; // Visible user/assistant messages per session read.
export const PHONE_SESSION_TOOL_LIMIT = 20; // Tool receipts per session read.
export const PHONE_SESSION_TRANSCRIPT_CHARS = 24000; // Total excerpt characters returned per session read.
export const MAX_SESSION_EVENTS = 256; // Ring-buffer depth per watched session.
export const SESSION_WATCH_TTL_MS = 120000; // An idle watch expires after two minutes without a poll.
export const MAX_SESSION_WATCHERS = 12; // Concurrent watches across all devices.
export const MAX_WATCHERS_PER_DEVICE = 4; // Concurrent watches one phone may hold.
export const WATCH_SWEEP_MS = 30000; // Background sweep interval for expired watches.
export const PHONE_SESSION_READ_BYTES = 262144; // Bytes: JSON-encoded transcript entries returned per session read.
export const PHONE_SESSION_PENDING_LIMIT = 8; // Pending approvals included per session read.
export const DEVICE_RATE_WINDOW_MS = 60000; // Counting window for per-device request limits.
export const DEVICE_RATE_LIMITS = Object.freeze({ message: 12, approval: 40, stop: 10, read: 480, call: 600 }); // Calls: 2 fps frames + 2.5 Hz signaling + state + snapshots fit comfortably. // Requests per window; reads cover run polling every 300 ms.
export const DEVICE_TURN_WINDOW_MS = 3600000; // Hourly window for turns started from one device.
export const DEVICE_TURNS_PER_WINDOW = 30; // Turns one phone may start per hour.
export const DEVICE_ACTIVITY_LIMIT = 50; // Audit entries kept in memory.
export const EMIT_DEBOUNCE_MS = 250; // Trailing debounce for renderer snapshots during polling.

// Expo push delivery for phones that are away from the app.
export const PUSH_TOKEN_PATTERN = /^(ExponentPushToken|ExpoPushToken)\[[A-Za-z0-9_-]+\]$/;
export const PUSH_SEND_URL = 'https://exp.host/--/api/v2/push/send';
export const PUSH_MIN_INTERVAL_MS = 20000; // Per-device floor between alerts.
export const PUSH_DEDUPE_MS = 60000; // Same turn/approval is never alerted twice.
export const PUSH_MAX_PER_HOUR = 30; // Alerts per device per hour.
export const PUSH_SCOPE = Object.freeze({ assigned: 'assigned', all: 'all' });
export const PUSH_LABEL_CHARS = 80; // Teammate/computer labels in the alert body.
export const PUSH_FILE = 'phone-push-tokens.json'; // Token and ticket store beside the device list.
export const PUSH_TIMEOUT_MS = 10000; // Outbound Expo push request budget.
export const PUSH_RESPONSE_BYTES = 65536; // Expo push response ceiling before JSON parsing.
export const PUSH_RECEIPT_URL = 'https://exp.host/--/api/v2/push/getReceipts';
export const PUSH_RECEIPT_DELAY_MS = 900000; // Expo usually has receipts within 15 minutes.
export const PUSH_TICK_MS = 60000; // Background receipt sweep interval.

export function phoneBrowserUrl({ address, code, fingerprint }) {
  const url = new URL(address);
  url.pathname = PHONE_CLIENT_ROOT;
  url.search = '';
  url.hash = new URLSearchParams({ code: normalizePairingCode(code), fingerprint }).toString();
  return url.toString();
}

export const PAIRING_CONFIG_FILE = 'phone-pairing.json'; // Port and encrypted TLS material in the config directory.
export const PAIRING_DEVICES_FILE = 'phone-devices.json'; // Device metadata and token hashes only.
export const PAIRING_CERTIFICATE_FILE = 'ankita-desktop-ca.crt'; // Public certificate the phone owner installs.
export const PAIRING_SERVICE_NAME = 'Ankita desktop';

export const PAIRING_STATUS = Object.freeze({
  PENDING: 'pending',
  APPROVED: 'approved',
  CLAIMED: 'claimed',
  REJECTED: 'rejected',
  EXPIRED: 'expired',
});

export const PAIRING_STATE = Object.freeze({
  STARTING: 'starting',
  READY: 'ready',
  OFFLINE: 'offline',
  UNSUPPORTED: 'unsupported',
  ERROR: 'error',
});

export const FINGERPRINT_PATTERN = /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/; // SHA-256 rendered as colon-separated bytes.

// Renderer/main IPC names. Kept here so both sides cannot drift.
export const PHONE_PAIRING_ACTIONS = Object.freeze({
  status: 'phonePairingStatus',
  restart: 'phonePairingRestart',
  invite: 'phonePairingInvite',
  cancelInvite: 'phonePairingCancelInvite',
  respond: 'phonePairingRespond',
  revoke: 'phonePairingRevoke',
  assign: 'phonePairingAssign',
  selectAddress: 'phonePairingSelectAddress',
  saveCertificate: 'phonePairingSaveCertificate',
});

export function normalizePairingCode(value) {
  const raw = String(value || '').toUpperCase().replace(/[^A-Z2-9]/g, '');
  if (raw.length !== INVITATION_CODE_LENGTH) return '';
  for (const character of raw) if (!INVITATION_CODE_ALPHABET.includes(character)) return '';
  return raw;
}

export function formatPairingCode(code) {
  const raw = normalizePairingCode(code);
  if (!raw) return '';
  const groups = [];
  for (let index = 0; index < raw.length; index += INVITATION_CODE_GROUP_SIZE) groups.push(raw.slice(index, index + INVITATION_CODE_GROUP_SIZE));
  return groups.join('-');
}

export function pairingUri({ address, code, fingerprint, name }) {
  const url = new URL('pair', `${PAIRING_LINK_SCHEME}://${PAIRING_LINK_HOST}`);
  url.searchParams.set('u', String(address || ''));
  url.searchParams.set('c', normalizePairingCode(code));
  url.searchParams.set('f', String(fingerprint || '').toUpperCase());
  if (name) url.searchParams.set('n', String(name));
  return url.toString();
}

export function parsePairingUri(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { return null; }
  if (url.protocol !== `${PAIRING_LINK_SCHEME}:` || url.hostname !== PAIRING_LINK_HOST) return null;
  const address = url.searchParams.get('u') || '';
  const code = normalizePairingCode(url.searchParams.get('c') || '');
  const fingerprint = (url.searchParams.get('f') || '').toUpperCase();
  let target;
  try { target = new URL(address); } catch { return null; }
  if (target.protocol !== 'https:' || target.username || target.password || target.search || target.hash) return null;
  if (['localhost', '127.0.0.1', '[::1]', '::1'].includes(target.hostname.toLowerCase())) return null; // A phone cannot reach the desktop's loopback.
  if (target.pathname.replace(/\/+$/, '') !== PHONE_PAIRING_ROOT) return null;
  if (!code || !FINGERPRINT_PATTERN.test(fingerprint)) return null;
  return {
    address: `${target.origin}${PHONE_PAIRING_ROOT}`,
    origin: target.origin,
    code,
    fingerprint,
    name: (url.searchParams.get('n') || '').slice(0, MAX_DEVICE_NAME_CHARS),
  };
}
