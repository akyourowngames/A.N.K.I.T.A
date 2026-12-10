// Heartbeat proxy: the only component that talks to Supabase.
// The desktop client posts the four anonymised fields here; this function adds
// the service key upstream. It never logs bodies, headers or client addresses.
const MAX_BODY_BYTES = 4096; // Bytes: the payload is four short fields; anything larger is not a heartbeat.
const SUPABASE_TIMEOUT_MS = 5000;
const HASH = /^[a-f0-9]{64}$/i;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const VERSION = /^[\w.+-]{1,40}$/; // App versions only; no free text.
const PLATFORM = new Set(['win32', 'darwin', 'linux', 'web', 'android', 'ios']);
const FIELDS = Object.freeze(['install_id_hash', 'app_version', 'platform', 'day']);
const BEARER_PREFIX = 'Bearer ';

function send(response, statusCode, payload) {
  response.statusCode = statusCode;
  response.setHeader('Cache-Control', 'private, no-store, max-age=0');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (payload === undefined) { response.end(); return; }
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(JSON.stringify(payload));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('too large'), { status: 413 })); request.destroy?.(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

export function validHeartbeat(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const keys = Object.keys(value).sort();
  if (keys.join(',') !== [...FIELDS].sort().join(',')) return null;
  if (typeof value.install_id_hash !== 'string' || !HASH.test(value.install_id_hash)) return null;
  if (typeof value.app_version !== 'string' || !VERSION.test(value.app_version)) return null;
  if (typeof value.platform !== 'string' || !PLATFORM.has(value.platform)) return null;
  if (typeof value.day !== 'string' || !DAY.test(value.day)) return null;
  return { install_id_hash: value.install_id_hash.toLowerCase(), app_version: value.app_version, platform: value.platform, day: value.day };
}

export default async function heartbeats(request, response) {
  if (request.method !== 'POST') {
    response.setHeader('Allow', 'POST');
    send(response, 405, { error: 'method_not_allowed' });
    return;
  }
  const projectUrl = process.env.SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  if (!projectUrl || !secretKey) { send(response, 503, { error: 'proxy_not_configured' }); return; }

  let raw;
  try { raw = await readBody(request); }
  catch (error) { send(response, error.status || 400, { error: 'invalid_body' }); return; }
  let parsed;
  try { parsed = JSON.parse(raw); } catch { send(response, 400, { error: 'invalid_json' }); return; }
  const payload = validHeartbeat(parsed);
  if (!payload) { send(response, 400, { error: 'invalid_heartbeat' }); return; }

  try {
    const upstream = await fetch(`${projectUrl.replace(/\/+$/, '')}/rest/v1/heartbeats`, {
      method: 'POST',
      headers: {
        apikey: secretKey,
        Authorization: `${BEARER_PREFIX}${secretKey}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
    });
    // A duplicate is already counted; the client treats 409 as counted too.
    if (upstream.ok || upstream.status === 409) { send(response, 204); return; }
    await upstream.body?.cancel?.();
    send(response, 502, { error: 'upstream_unavailable' });
  } catch {
    send(response, 502, { error: 'upstream_unavailable' });
  }
}
