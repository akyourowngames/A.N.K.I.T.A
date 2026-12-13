import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import tls from "node:tls";
import { spawn, spawnSync } from "node:child_process";
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

/**
 * Voice I/O for the CLI. Zero npm dependencies:
 * - mic + playback need the ffmpeg/ffplay binaries on PATH
 * - speech-to-text uses Groq's Whisper API (needs GROQ_API_KEY) or Sarvam
 *   AI's Saaras model (needs SARVAM_API_KEY, much better on Hinglish)
 * - text-to-speech uses Microsoft Edge's free endpoint (no key) over a
 *   WebSocket, which Node 22+ provides globally, or Groq/Sarvam
 */

export const DEFAULT_STT_MODEL = "whisper-large-v3-turbo";
export const DEFAULT_TTS_MODEL = "canopylabs/orpheus-v1-english";
export const DEFAULT_GROQ_VOICE = "tara";
export const DEFAULT_EDGE_VOICE = "en-US-AriaNeural";
export const GROQ_TRANSCRIBE_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
export const GROQ_SPEECH_URL = "https://api.groq.com/openai/v1/audio/speech";

/* Sarvam AI (https://docs.sarvam.ai). One base URL, a custom auth header and
 * base64 audio in the response, so it needs its own code path rather than an
 * OpenAI-compatible base-URL swap. */
export const SARVAM_API_BASE = "https://api.sarvam.ai";
export const SARVAM_STT_URL = `${SARVAM_API_BASE}/speech-to-text`;
export const SARVAM_TTS_URL = `${SARVAM_API_BASE}/text-to-speech`;
export const SARVAM_TTS_STREAM_URL = `${SARVAM_TTS_URL}/stream`; // Official binary MP3 HTTP stream endpoint.
export const VOICE_STREAM_UNSUPPORTED = 'VOICE_STREAM_UNSUPPORTED'; // Only pre-audio capability failures permit a buffered retry.
const SARVAM_STREAM_UNSUPPORTED_STATUSES = new Set([404, 405, 415, 422, 501]); // HTTP capability/model failures, never auth/rate-limit failures.
const SPEECH_REQUEST_TIMEOUT_MS = 60000; // Milliseconds: bound synthesis, including the streamed response body.
const STREAM_AUDIO_CONTENT_TYPE = /^(audio\/|application\/octet-stream)/i; // Provider-documented binary audio, not JSON error pages.
const SARVAM_KEY_REQUIRED = 'set SARVAM_API_KEY in .env (dashboard.sarvam.ai)'; // Shared setup error across the Sarvam speech transports.
const EMPTY_SPEECH_TEXT = 'nothing speakable in that text'; // Shared synthesis validation, after Markdown cleanup.
/** Sarvam's auth header name; NOT `Authorization: Bearer`. */
export const SARVAM_AUTH_HEADER = "api-subscription-key";
export const DEFAULT_SARVAM_STT_MODEL = "saaras:v4";
/** `translit` keeps Hinglish commands in Latin script, which keeps tool and
 *  path names readable when they are echoed back. */
export const DEFAULT_SARVAM_STT_MODE = "translit";
export const DEFAULT_SARVAM_TTS_MODEL = "bulbul:v4-flash";
export const DEFAULT_SARVAM_SPEAKER_HI = "sanchita_hi_assistant";
export const DEFAULT_SARVAM_SPEAKER_EN = "sanchita_en_companion";
/** Spoken language when neither the text nor the transcript says otherwise. */
export const DEFAULT_SARVAM_TTS_LANGUAGE = "en-IN";
/** Devanagari block; a Hindi reply should never be read by an English voice. */
const DEVANAGARI = /[\u0900-\u097F]/;
/** Hard per-request cap for bulbul:v4-flash; longer text must be chunked. */
export const SARVAM_TTS_MAX_CHARS = 2000;
/** Documented cap on `keyterms`, used to bias recognition of names/tools. */
export const SARVAM_MAX_KEYTERMS = 50;
/** Retry once on 429/5xx; Sarvam's pay-as-you-go tier allows 60 req/min. */
export const SARVAM_RETRY_STATUSES = [429, 500, 502, 503, 504];
export const SARVAM_RETRY_DELAY_MS = 700;

/** Orpheus English voices (Groq TTS). */
export const GROQ_VOICES = [
  { id: "tara", gender: "Female" },
  { id: "leah", gender: "Female" },
  { id: "jess", gender: "Female" },
  { id: "mia", gender: "Female" },
  { id: "zoe", gender: "Female" },
  { id: "leo", gender: "Male" },
  { id: "dan", gender: "Male" },
  { id: "zac", gender: "Male" },
  { id: "austin", gender: "Male" },
];

/** "auto" picks groq when a key exists, else edge. Sarvam is opt-in only. */
export function resolveTtsProvider(config) {
  const want = String(config.ttsProvider || "auto").toLowerCase();
  if (want === "groq" || want === "edge" || want === "sarvam") return want;
  return config.groqApiKey ? "groq" : "edge";
}

export function resolveTtsVoice(config, provider, languageCode = "") {
  if (config.ttsVoice) return config.ttsVoice;
  if (provider === "sarvam") return resolveSarvamSpeaker(config, languageCode);
  return provider === "groq" ? DEFAULT_GROQ_VOICE : DEFAULT_EDGE_VOICE;
}

/**
 * Sarvam speakers are per language, so the voice follows whatever the
 * transcriber detected: Hindi audio gets the Hindi assistant voice rather than
 * an English speaker mangling Devanagari.
 */
export function resolveSarvamSpeaker(config, languageCode = "") {
  if (config?.ttsVoice) return config.ttsVoice;
  const hindi = /^hi(-|$)/i.test(String(languageCode || ""));
  return hindi
    ? config?.sarvamSpeakerHi || DEFAULT_SARVAM_SPEAKER_HI
    : config?.sarvamSpeakerEn || DEFAULT_SARVAM_SPEAKER_EN;
}

/**
 * Pick the language Bulbul should speak in.
 *
 * Auto-detect on Hinglish is not stable — the same clip came back as hi-IN one
 * run and pa-IN the next. Speaking Hinglish with a Punjabi voice would mangle
 * it, so the reply's own script decides first, and the transcript language is
 * only a hint: Devanagari -> Hindi, otherwise Hindi speech still means a Hindi
 * voice reading Latin-script Hinglish.
 */
export function chooseSarvamLanguage({ text = "", detected = "", fallback = DEFAULT_SARVAM_TTS_LANGUAGE } = {}) {
  if (DEVANAGARI.test(String(text))) return "hi-IN";
  const lang = String(detected || "").toLowerCase();
  if (lang.startsWith("hi")) return "hi-IN";
  if (lang.startsWith("en")) return "en-IN";
  return fallback;
}

/**
 * "auto" keeps today's behaviour (Groq when a key exists) and only switches to
 * Sarvam when it is the sole key available. An explicit STT_PROVIDER wins.
 */
export function resolveSttProvider(config) {
  const want = String(config.sttProvider || "auto").toLowerCase();
  if (want === "groq" || want === "sarvam") return want;
  if (!config.groqApiKey && config.sarvamApiKey) return "sarvam";
  return "groq";
}

/** Which STT providers this config can actually call right now. */
export function sttKeysMissing(config) {
  const provider = resolveSttProvider(config);
  if (provider === "sarvam" && !config.sarvamApiKey) return "SARVAM_API_KEY";
  if (provider === "groq" && !config.groqApiKey) return "GROQ_API_KEY";
  return "";
}

/** Split a comma/space separated SARVAM_KEYTERMS value into Sarvam's array. */
export function parseKeyterms(value) {
  const list = Array.isArray(value) ? value : String(value ?? "").split(/[,;\n]/);
  return list
    .map((term) => String(term ?? "").trim())
    .filter(Boolean)
    .slice(0, SARVAM_MAX_KEYTERMS);
}
const EDGE_VOICES_URL =
  "https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=6A5AA1D4EAFF4E9FB37E23D68491D6F4";

export function voiceRuntimeCheck() {
  // Speech runs over node:tls/net + fetch — available on every supported Node.
  // The mic and playback still need the ffmpeg/ffplay binaries (checked separately).
  return null;
}

function which(cmd) {
  try {
    if (process.platform === "win32") {
      return spawnSync("where", [cmd], { windowsHide: true, stdio: "ignore" }).status === 0;
    }
    return spawnSync("which", [cmd], { stdio: "ignore" }).status === 0;
  } catch {
    return false;
  }
}

/** { ffmpeg, ffplay } — both ship in standard ffmpeg builds (winget Gyan.FFmpeg). */
export function audioDeps() {
  return { ffmpeg: which("ffmpeg"), ffplay: which("ffplay") };
}

export function tmpVoiceFile(ext) {
  return path.join(os.tmpdir(), `ankita-voice-${process.pid}-${crypto.randomBytes(4).toString("hex")}.${ext}`);
}

/* ------------------------------------------------------------------ */
/* mic                                                                 */
/* ------------------------------------------------------------------ */

/**
 * Parse `ffmpeg -list_devices` stderr into [{ name, alt }] for audio devices.
 * Each device's "Alternative name" line follows its own name line, so pair
 * them line-by-line — otherwise interleaved video devices shift the alts.
 */
export function parseDevices(stderr, kind) {
  const devices = [];
  let pending = null;
  for (const line of String(stderr).split(String.fromCharCode(10))) {
    const dev = line.match(/"([^"]+)"\s*\((audio|video)\)/);
    if (dev) {
      pending = { name: dev[1], kind: dev[2], alt: "" };
      devices.push(pending);
      continue;
    }
    const alt = line.match(/Alternative name\s+"([^"]+)"/);
    if (alt && pending) {
      pending.alt = alt[1];
      pending = null;
    }
  }
  return devices.filter((d) => d.kind === kind).map(({ name, alt }) => ({ name, alt }));
}

export function parseMicList(stderr) { return parseDevices(stderr, "audio"); }

export async function listMicrophones() {
  const args =
    process.platform === "win32"
      ? ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"]
      : ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""];
  const out = await new Promise((resolve) => {
    const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(stderr));
  });
  return parseMicList(out);
}

// Capture tools frequently register a virtual webcam (OBS, EShare, DroidCam).
// A call must prefer the real hardware camera unless the owner picks otherwise.
const VIRTUAL_CAMERA = /virtual|obs|eshare|manycam|snap\s*camera|droidcam|epoccam|iriun|ndi|screen capture/i;

export function pickCamera(devices = []) {
  const list = devices.filter(device => device && typeof device.name === 'string');
  const physical = list.filter(device => !VIRTUAL_CAMERA.test(device.name));
  return physical.find(device => /integrated|webcam|usb|camera/i.test(device.name)) || physical[0] || list[0] || null;
}

export async function listCameras() {
  const args =
    process.platform === "win32"
      ? ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"]
      : ["-hide_banner", "-f", "avfoundation", "-list_devices", "true", "-i", ""];
  const out = await new Promise((resolve) => {
    const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
    let stderr = "";
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(stderr));
  });
  return parseDevices(out, "video");
}

export async function detectMic(preferred = "") {
  const mics = await listMicrophones();
  if (preferred) {
    const hit =
      mics.find((m) => m.name.toLowerCase().includes(preferred.toLowerCase())) ||
      mics.find((m) => m.alt.toLowerCase().includes(preferred.toLowerCase()));
    if (hit) return hit;
  }
  return mics[0] || null;
}

function micInputArgs(device) {
  if (process.platform === "win32") {
    return ["-f", "dshow", "-rtbufsize", "100M", "-i", `audio=${device}`];
  }
  if (process.platform === "darwin") {
    return ["-f", "avfoundation", "-i", `:${device || "0"}`];
  }
  return ["-f", "alsa", "-i", device || "default"];
}

/**
 * Start recording the mic to 16kHz mono WAV. Returns { stop() } — stop()
 * quits ffmpeg gracefully ('q') so the WAV header is valid, and resolves
 * true when the file is usable.
 */
export async function startRecording(outFile, device) {
  const args = [
    "-hide_banner",
    "-loglevel",
    "error",
    ...micInputArgs(device),
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    "-y",
    outFile,
  ];
  const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });

  const earlyExit = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 1200);
    child.once("error", (err) => {
      clearTimeout(timer);
      resolve(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      resolve(new Error(`ffmpeg exited immediately (code ${code}) — bad mic device?`));
    });
  });
  if (earlyExit) {
    try {
      child.kill("SIGKILL");
    } catch {}
    throw earlyExit;
  }

  let stderr = "";
  child.stderr?.on("data", (d) => (stderr += d.toString()));

  return {
    child,
    stop: () =>
      new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          try {
            const stat = fs.statSync(outFile);
            resolve(stat.size > 1000);
          } catch {
            resolve(false);
          }
        };
        child.once("close", finish);
        try {
          child.stdin.write("q");
        } catch {}
        setTimeout(() => {
          if (!done) {
            try {
              child.kill("SIGKILL");
            } catch {}
            setTimeout(finish, 400);
          }
        }, 3000);
      }),
  };
}

/* ------------------------------------------------------------------ */
/* voice activity detection (ffmpeg silencedetect)                     */
/*                                                                     */
/* A single ffmpeg process both records the mic and streams speech     */
/* boundaries on stderr, so hands-free turns and barge-in need no      */
/* extra device or dependency.                                         */
/* ------------------------------------------------------------------ */

/** `silencedetect=noise=-35dB:d=1.2` — silence below noiseDb lasting silenceSec. */
export function buildSilenceFilter({ noiseDb = -35, silenceSec = 1.2 } = {}) {
  const db = Number(noiseDb);
  const secs = Number(silenceSec);
  const noise = Number.isFinite(db) ? db : -35;
  const duration = Number.isFinite(secs) ? Math.max(0.2, secs) : 1.2;
  return `silencedetect=noise=${noise}dB:d=${duration}`;
}

/** One ffmpeg stderr line -> { type, at, duration? } or null. */
export function parseSilenceLine(line) {
  const s = String(line);
  let m = s.match(/silence_start:\s*(-?[\d.]+)/);
  if (m) return { type: "silence_start", at: Number(m[1]) };
  m = s.match(/silence_end:\s*(-?[\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/);
  if (m) return { type: "silence_end", at: Number(m[1]), duration: Number(m[2]) };
  return null;
}

/** Stateful line splitter: feed stderr chunks, get parsed events back. */
export function createSilenceParser(parseLine = parseSilenceLine) {
  let buf = "";
  const drain = () => {
    const events = [];
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const ev = parseLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
      if (ev) events.push(ev);
    }
    return events;
  };
  return {
    push(chunk) {
      buf += String(chunk);
      return drain();
    },
    flush() {
      const ev = parseLine(buf);
      buf = "";
      return ev ? [ev] : [];
    },
  };
}

const VOICE_RMS_METADATA = 'lavfi.astats.Overall.RMS_level'; // ffmpeg astats protocol key, shared by filter and parser.
const VOICE_RMS_LINE = new RegExp(`${VOICE_RMS_METADATA.replaceAll('.', '\\.')}=(-inf|-?\\d+(?:\\.\\d+)?)(?:\\s|$)`);
const VOICE_RMS_FLOOR_DB = -65; // dBFS: ignore the quiet device floor for visual movement, independent of VAD.
const VOICE_RMS_CEILING_DB = -12; // dBFS: normal loud speech fills the visual range before clipping.
const VOICE_METER_FILTER = `astats=metadata=1:reset=1,ametadata=print:key=${VOICE_RMS_METADATA}`;

export function buildVoiceInputFilter(options = {}) {
  const silence = buildSilenceFilter(options);
  return options.meter ? `${silence},${VOICE_METER_FILTER}` : silence;
}

export function createVoiceMeterParser() {
  return createSilenceParser(line => {
    const match = String(line).match(VOICE_RMS_LINE);
    if (!match) return null;
    const db = Number(match[1]);
    const level = Number.isFinite(db) ? Math.max(0, Math.min(1, (db - VOICE_RMS_FLOOR_DB) / (VOICE_RMS_CEILING_DB - VOICE_RMS_FLOOR_DB))) : 0;
    return { type: 'level', level };
  });
}

/** Parse a full stderr blob into silence events (order preserved). */
export function parseSilenceEvents(stderr) {
  const parser = createSilenceParser();
  return [...parser.push(stderr), ...parser.flush()];
}

/**
 * Turn-boundary detector fed by silencedetect events. Returns 'speech' when
 * sound starts after silence, 'end' when a pause closes a spoken utterance,
 * else null. Shared by hands-free capture and barge-in.
 */
export function createTurnDetector() {
  let heard = false;
  return {
    get heard() {
      return heard;
    },
    feed(ev) {
      if (!ev) return null;
      if (ev.type === "silence_end" && !heard) {
        heard = true;
        return "speech";
      }
      if (ev.type === "silence_start" && heard) {
        heard = false;
        return "end";
      }
      return null;
    },
    reset() {
      heard = false;
    },
  };
}

/**
 * Open the mic once, recording to outFile while emitting VAD events.
 * Returns a handle: { child, ready, stop, onEvent, stderr }. `ready`
 * rejects if ffmpeg dies immediately (bad device); assign `onEvent`
 * after creation to receive { type: 'silence_start' | 'silence_end', at }.
 */
export function openVoiceInput({ device, outFile, noiseDb, silenceSec, onEvent, meter = false } = {}) {
  const args = [
    "-hide_banner",
    "-loglevel",
    "info",
    ...micInputArgs(device),
    "-af",
    buildVoiceInputFilter({ noiseDb, silenceSec, meter }),
    "-ac",
    "1",
    "-ar",
    "16000",
    "-c:a",
    "pcm_s16le",
    "-y",
    outFile,
  ];
  const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["pipe", "ignore", "pipe"] });
  const parser = createSilenceParser();
  const meterParser = meter ? createVoiceMeterParser() : null;
  const handle = { child, onEvent: typeof onEvent === "function" ? onEvent : null, stderr: "" };

  child.stderr?.on("data", (d) => {
    const text = d.toString();
    handle.stderr += text;
    for (const ev of parser.push(text)) handle.onEvent?.(ev);
    if (meterParser) for (const ev of meterParser.push(text)) handle.onEvent?.(ev);
  });

  handle.ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve(true), 1000);
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      reject(new Error(`ffmpeg exited immediately (code ${code}) — bad mic device?`));
    });
  });

  handle.stop = () =>
    new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        try {
          resolve(fs.statSync(outFile).size > 1000);
        } catch {
          resolve(false);
        }
      };
      child.once("close", finish);
      try {
        child.stdin.write("q");
      } catch {}
      setTimeout(() => {
        if (!done) {
          try {
            child.kill("SIGKILL");
          } catch {}
          setTimeout(finish, 400);
        }
      }, 3000);
    });

  return handle;
}

/* ------------------------------------------------------------------ */
/* Groq Whisper STT                                                    */
/* ------------------------------------------------------------------ */

export async function transcribeGroq({ apiKey, model = DEFAULT_STT_MODEL, wavPath, language = "en" }) {
  if (!apiKey) throw new Error("set GROQ_API_KEY in .env (free key at console.groq.com)");
  const buf = await fs.promises.readFile(wavPath);
  const form = new FormData();
  form.append("file", new Blob([buf], { type: "audio/wav" }), "mic.wav");
  form.append("model", model);
  form.append("response_format", "json");
  form.append("temperature", "0");
  if (language) form.append("language", language);

  const res = await fetch(GROQ_TRANSCRIBE_URL, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Groq STT ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const data = await res.json();
  return String(data.text || "").trim();
}

/* ------------------------------------------------------------------ */
/* Edge TTS                                                            */
/* ------------------------------------------------------------------ */

export function escapeXml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function buildSsml({ voice, rate = "+0%", pitch = "+0Hz", volume = "+0%", text }) {
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>` +
    `<voice name='${voice}'><prosody pitch='${pitch}' rate='${rate}' volume='${volume}'>${escapeXml(text)}</prosody></voice></speak>`
  );
}

/* ------------------------------------------------------------------ */
/* Edge handshake: Sec-MS-GEC token + raw WebSocket over TLS           */
/*                                                                     */
/* Microsoft requires a time-windowed SHA-256 token, a ConnectionId and */
/* browser-like handshake headers (mirrors the edge-tts package). The  */
/* global WebSocket cannot set those headers, so the minimal framing   */
/* needed here (masked text frames out, text/binary frames in) is      */
/* implemented directly on node:tls with zero dependencies.            */
/* ------------------------------------------------------------------ */

const EDGE_HOST = "speech.platform.bing.com";
const EDGE_PATH = "/consumer/speech/synthesize/readaloud/edge/v1";
const EDGE_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_GEC_VERSION = "1-143.0.3650.75";
const EDGE_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const WIN_EPOCH = 11644473600;

let clockSkewSec = 0;

/**
 * Replicates edge-tts DRM.generate_sec_ms_gec float-for-float:
 * windows-epoch seconds, floored to a 5-minute window, scaled to
 * 100ns ticks, hashed with the trusted client token.
 */
export function generateSecMsGec(nowSec = Date.now() / 1000) {
  let ticks = nowSec + clockSkewSec + WIN_EPOCH;
  ticks -= ticks % 300;
  ticks *= 10000000;
  const str = `${ticks.toFixed(0)}${EDGE_TOKEN}`;
  return crypto.createHash("sha256").update(str, "ascii").digest("hex").toUpperCase();
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Javascript-style date string, matching edge-tts date_to_string(). */
export function edgeDateString(d = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${DAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${p(d.getUTCDate())} ${d.getUTCFullYear()} ` +
    `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT+0000 (Coordinated Universal Time)`
  );
}

export function edgeWsTarget() {
  const connectionId = crypto.randomUUID().replace(/-/g, "");
  const path =
    `${EDGE_PATH}?TrustedClientToken=${EDGE_TOKEN}` +
    `&ConnectionId=${connectionId}` +
    `&Sec-MS-GEC=${generateSecMsGec()}` +
    `&Sec-MS-GEC-Version=${EDGE_GEC_VERSION}`;
  const headers = {
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
    Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
    "Accept-Encoding": "gzip, deflate, br, zstd",
    "Accept-Language": "en-US,en;q=0.9",
    "User-Agent": EDGE_UA,
    Cookie: `muid=${crypto.randomBytes(16).toString("hex").toUpperCase()};`,
  };
  return { host: EDGE_HOST, path, headers };
}

function encodeTextFrame(str) {
  const payload = Buffer.from(str, "utf8");
  const mask = crypto.randomBytes(4);
  let header;
  if (payload.length < 126) {
    header = Buffer.from([0x81, 0x80 | payload.length]);
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(payload.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payload.length), 2);
  }
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
  return Buffer.concat([header, mask, masked]);
}

function parseRfc2616Date(date) {
  const ms = Date.parse(date);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

/** Opens the Edge speech socket. Resolves { sendText, onMessage, close }. */
function edgeSocket(timeoutMs, skewRetries = 1) {
  return new Promise((resolve, reject) => {
    const finish = (fn, value) => {
      clearTimeout(timer);
      fn(value);
    };
    const fail = (message, headers) => {
      // Clock-skew retry, mirroring edge-tts handle_client_response_error.
      const serverDate = headers?.date ? parseRfc2616Date(headers.date) : null;
      if (serverDate !== null && skewRetries > 0) {
        clockSkewSec += serverDate - Date.now() / 1000;
        clearTimeout(timer);
        resolve(edgeSocket(timeoutMs, skewRetries - 1));
        return;
      }
      finish(reject, new Error(message));
    };

    const { host, path, headers } = edgeWsTarget();
    const key = crypto.randomBytes(16).toString("base64");
    const head = [
      `GET ${path} HTTP/1.1`,
      `Host: ${host}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
      ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
      "",
      "",
    ].join("\r\n");

    const sock = tls.connect({ host, port: 443, servername: host }, () => sock.write(head));
    const timer = setTimeout(() => {
      sock.destroy();
      finish(reject, new Error("Edge TTS handshake timed out"));
    }, Math.max(5000, timeoutMs));

    let open = false;
    let buf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragParts = [];
    const api = { sendText: null, onMessage: null, close: () => sock.destroy() };

    const emit = (opcode, payload) => {
      if (opcode === 0x8) {
        sock.destroy();
        api.onMessage?.({ type: "close" });
        return;
      }
      if (opcode === 0x9) {
        const pong = Buffer.from([0x8a, payload.length > 125 ? 126 : payload.length]);
        sock.write(pong);
        return;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        api.onMessage?.({ type: opcode === 0x1 ? "text" : "binary", data: payload });
      }
    };

    const pump = () => {
      while (true) {
        if (buf.length < 2) return;
        const b0 = buf[0];
        const b1 = buf[1];
        const fin = b0 & 0x80;
        const opcode = b0 & 0x0f;
        let len = b1 & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        const masked = b1 & 0x80 ? 4 : 0;
        if (buf.length < off + masked + len) return;
        let payload = buf.subarray(off + masked, off + masked + len);
        if (masked) {
          const mask = buf.subarray(off, off + 4);
          const out = Buffer.from(payload);
          for (let i = 0; i < out.length; i++) out[i] ^= mask[i % 4];
          payload = out;
        }
        buf = buf.subarray(off + masked + len);

        if (opcode === 0x0) {
          fragParts.push(payload);
          if (fin) {
            emit(fragOpcode, Buffer.concat(fragParts));
            fragParts = [];
          }
          continue;
        }
        if (!fin && (opcode === 0x1 || opcode === 0x2)) {
          fragOpcode = opcode;
          fragParts = [payload];
          continue;
        }
        emit(opcode, payload);
      }
    };

    let head_text = "";
    sock.on("data", (chunk) => {
      if (!open) {
        head_text += chunk.toString("latin1");
        const end = head_text.indexOf("\r\n\r\n");
        if (end === -1) return;
        const [statusLine, ...headerLines] = head_text.slice(0, end).split("\r\n");
        const status = Number((statusLine.match(/^HTTP\/\S+\s+(\d+)/) || [])[1]);
        const responseHeaders = {};
        for (const line of headerLines) {
          const i = line.indexOf(":");
          if (i > 0) responseHeaders[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
        }
        const rest = Buffer.from(head_text.slice(end + 4), "latin1");
        if (status !== 101) {
          sock.destroy();
          const detail =
            status === 403 && skewRetries > 0 ? " (retrying with clock-skew correction)" : "";
          fail(`Edge TTS handshake failed: HTTP ${status || "?"}${detail}`, responseHeaders);
          return;
        }
        const expected = crypto
          .createHash("sha1")
          .update(key + WS_GUID, "ascii")
          .digest("base64");
        if (responseHeaders["sec-websocket-accept"] !== expected) {
          sock.destroy();
          finish(reject, new Error("Edge TTS handshake failed: bad accept key"));
          return;
        }
        open = true;
        api.sendText = (text) => sock.write(encodeTextFrame(text));
        buf = rest;
        finish(resolve, api);
        if (buf.length) pump();
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      pump();
    });
    sock.on("error", (err) => {
      if (!open) finish(reject, new Error(`Edge TTS connection failed: ${err.message}`));
    });
    sock.on("close", () => {
      if (!open) finish(reject, new Error("Edge TTS connection closed before handshake"));
      else api.onMessage?.({ type: "close" });
    });
  });
}

export function synthesizeEdge({ voice, rate = "+0%", text, timeoutMs = 60000 }) {
  return new Promise((resolve, reject) => {
    const clean = stripForSpeech(text);
    if (!clean) {
      reject(new Error("nothing speakable in that text"));
      return;
    }
    let settled = false;
    const chunks = [];
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          api?.close();
        } catch {}
        reject(new Error("Edge TTS timed out"));
      }
    }, Math.max(8000, timeoutMs));
    const done = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        api?.close();
      } catch {}
      fn(value);
    };

    let api = null;
    const requestId = crypto.randomUUID().replace(/-/g, "");
    edgeSocket(timeoutMs)
      .then((socket) => {
        api = socket;
        socket.onMessage = (msg) => {
          if (msg.type === "text") {
            if (msg.data.toString("utf8").includes("Path:turn.end")) {
              done(resolve, Buffer.concat(chunks));
            }
            return;
          }
          if (msg.type === "binary") {
            const buf = msg.data;
            if (buf.length < 2) return;
            const headerLen = buf.readUInt16BE(0);
            const header = buf.subarray(2, 2 + headerLen).toString("utf8");
            const audio = buf.subarray(2 + headerLen);
            if (header.includes("Path:audio") && audio.length) chunks.push(audio);
            return;
          }
          if (msg.type === "close" && !chunks.length) {
            done(reject, new Error("Edge TTS closed before any audio (empty text?)"));
          }
        };
        socket.sendText(
          `X-Timestamp:${edgeDateString()}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
            `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},` +
            `"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n`
        );
        socket.sendText(
          `X-RequestId:${requestId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${edgeDateString()}Z\r\nPath:ssml\r\n\r\n` +
            buildSsml({ voice, rate, text: clean })
        );
      })
      .catch((err) => done(reject, err));
  });
}

export async function listEdgeVoices() {
  const res = await fetch(EDGE_VOICES_URL, {
    headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" },
  });
  if (!res.ok) throw new Error(`voice list ${res.status}`);
  return res.json();
}

/* ------------------------------------------------------------------ */
/* Groq TTS (Orpheus — fast, natural, same key as STT)                 */
/* ------------------------------------------------------------------ */

/** Split text into sentence chunks of at most maxChars (Orpheus caps input). */
export function chunkSentences(text, maxChars = 190) {
  const sentences = String(text ?? "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const chunks = [];
  let current = "";
  const push = () => {
    if (current) chunks.push(current);
    current = "";
  };
  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      push();
      const words = sentence.split(/\s+/);
      let part = "";
      for (const word of words) {
        if ((part + " " + word).trim().length > maxChars && part) {
          chunks.push(part);
          part = word;
        } else {
          part = (part + " " + word).trim();
        }
      }
      if (part) chunks.push(part);
      continue;
    }
    if ((current + " " + sentence).trim().length > maxChars) push();
    current = (current + " " + sentence).trim();
  }
  push();
  return chunks.length ? chunks : [String(text ?? "").slice(0, maxChars)];
}

function parseWav(buf) {
  if (buf.length < 44 || buf.subarray(0, 4).toString() !== "RIFF" || buf.subarray(8, 12).toString() !== "WAVE") {
    throw new Error("not a WAV file");
  }
  let off = 12;
  let fmt = null;
  let pcm = null;
  while (off + 8 <= buf.length) {
    const id = buf.subarray(off, off + 4).toString();
    const size = buf.readUInt32LE(off + 4);
    const data = buf.subarray(off + 8, off + 8 + size);
    if (id === "fmt ") fmt = Buffer.from(data);
    else if (id === "data" && pcm === null) pcm = Buffer.from(data);
    off += 8 + size + (size % 2);
  }
  if (!fmt || !pcm) throw new Error("WAV is missing fmt/data chunks");
  return { fmt, pcm };
}

function buildWav(fmt, pcm) {
  const head = Buffer.alloc(12 + 8 + fmt.length + 8);
  head.write("RIFF", 0);
  head.writeUInt32LE(4 + 8 + fmt.length + 8 + pcm.length, 4);
  head.write("WAVE", 8);
  let off = 12;
  head.write("fmt ", off);
  head.writeUInt32LE(fmt.length, off + 4);
  fmt.copy(head, off + 8);
  off += 8 + fmt.length;
  head.write("data", off);
  head.writeUInt32LE(pcm.length, off + 4);
  return Buffer.concat([head, pcm]);
}

/** Join per-sentence WAVs into one. Falls back to the first chunk. */
export function concatWav(buffers) {
  if (!buffers.length) throw new Error("nothing to join");
  if (buffers.length === 1) return buffers[0];
  try {
    const parts = buffers.map(parseWav);
    const fmt = parts[0].fmt;
    for (const part of parts.slice(1)) {
      if (!part.fmt.equals(fmt)) throw new Error("mismatched WAV formats");
    }
    return buildWav(fmt, Buffer.concat(parts.map((p) => p.pcm)));
  } catch {
    return buffers[0];
  }
}

export async function synthesizeGroq({ apiKey, model = DEFAULT_TTS_MODEL, voice = DEFAULT_GROQ_VOICE, text, timeoutMs = 60000 }) {
  if (!apiKey) throw new Error("set GROQ_API_KEY in .env (free key at console.groq.com)");
  const clean = stripForSpeech(text);
  if (!clean) throw new Error("nothing speakable in that text");
  const parts = chunkSentences(clean);
  const wavs = [];
  for (const part of parts) {
    let res;
    try {
      res = await fetch(GROQ_SPEECH_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: part, voice, response_format: "wav" }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err.name === "TimeoutError" || err.name === "AbortError") {
        throw new Error(`Groq TTS timeout after ${timeoutMs}ms`);
      }
      throw err;
    }
    if (!res.ok) {
      const body = await res.text();
      if (/terms acceptance/i.test(body)) {
        throw new Error(
          `Groq TTS model "${model}" needs its terms accepted first - open ` +
            `https://console.groq.com/playground?model=${encodeURIComponent(model)} and accept them, ` +
            `or set TTS_PROVIDER=edge (no key needed).`
        );
      }
      throw new Error(`Groq TTS ${res.status}: ${body.slice(0, 200)}`);
    }
    wavs.push(Buffer.from(await res.arrayBuffer()));
  }
  return concatWav(wavs);
}

/* ------------------------------------------------------------------ */
/* Sarvam AI — STT (Saaras) and TTS (Bulbul)                           */
/*                                                                     */
/* Chosen for Hinglish: Saaras auto-detects code-switched speech far   */
/* better than an English-first Whisper model, and Bulbul speaks Indian */
/* languages with an Indian accent. Both are plain REST calls, so no   */
/* SDK is vendored.                                                    */
/* ------------------------------------------------------------------ */

/** Turn the two actionable Sarvam errors into instructions; pass the rest through. */
function sarvamError(kind, status, body) {
  const detail = String(body ?? "").replace(/\s+/g, " ").slice(0, 220);
  if (status === 401 || status === 403) {
    return new Error(
      `Sarvam ${kind} ${status}: key rejected. Set SARVAM_API_KEY in .env (dashboard.sarvam.ai), ` +
        `or switch back with STT_PROVIDER=groq / TTS_PROVIDER=edge. ${detail}`
    );
  }
  if (status === 429) {
    return new Error(`Sarvam ${kind} 429: rate limit (60 req/min on pay-as-you-go). Retry in a moment. ${detail}`);
  }
  return new Error(`Sarvam ${kind} ${status}: ${detail}`);
}

/** One fetch helper: timeout, one retry on 429/5xx, clear errors. */
async function sarvamFetch(url, init, { kind, timeoutMs, signal, unsupportedStatuses }) {
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      signal?.throwIfAborted();
      res = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      if (signal?.aborted) throw signal.reason;
      if (err.name === "TimeoutError" || err.name === "AbortError") {
        throw new Error(`Sarvam ${kind} timeout after ${timeoutMs}ms`);
      }
      throw err;
    }
    if (res.ok) return res;
    const body = await res.text();
    if (unsupportedStatuses?.has(res.status)) throw Object.assign(sarvamError(kind, res.status, body), { code: VOICE_STREAM_UNSUPPORTED });
    const retryable = SARVAM_RETRY_STATUSES.includes(res.status);
    if (!retryable || attempt > 0) throw sarvamError(kind, res.status, body);
    await new Promise((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal?.removeEventListener('abort', abort); resolve(); }, SARVAM_RETRY_DELAY_MS);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
    });
  }
}

/**
 * Transcribe one recorded clip. Returns the transcript plus the detected
 * language so the caller can pick a matching TTS speaker. The WAV the mic
 * recorder already writes (16 kHz mono PCM) needs no conversion.
 */
export async function transcribeSarvam({
  apiKey,
  model = DEFAULT_SARVAM_STT_MODEL,
  wavPath,
  languageCode = "unknown",
  mode = DEFAULT_SARVAM_STT_MODE,
  keyterms = [],
  timeoutMs = 60000,
} = {}) {
  if (!apiKey) throw new Error(SARVAM_KEY_REQUIRED);
  const buf = await fs.promises.readFile(wavPath);
  const form = new FormData();
  form.append("file", new Blob([buf], { type: "audio/wav" }), "mic.wav");
  form.append("model", model);
  form.append("language_code", languageCode || "unknown");
  if (mode) form.append("mode", mode);
  const terms = parseKeyterms(keyterms);
  // Keyterms bias recognition of names and tool vocabulary; they never force a
  // wrong word, so the list stays a hint.
  if (terms.length) form.append("keyterms", JSON.stringify(terms));
  form.append("with_timestamps", "false");

  const res = await sarvamFetch(
    SARVAM_STT_URL,
    { method: "POST", headers: { [SARVAM_AUTH_HEADER]: apiKey }, body: form },
    { kind: "STT", timeoutMs }
  );
  const data = await res.json();
  return {
    text: String(data.transcript || "").trim(),
    languageCode: String(data.language_code || languageCode || ""),
    confidence: typeof data.language_probability === "number" ? data.language_probability : null,
  };
}

/** Provider-agnostic transcription so callers never branch on the vendor. */
export async function transcribeAudio({ config, wavPath }) {
  const provider = resolveSttProvider(config);
  if (provider === "sarvam") {
    const out = await transcribeSarvam({
      apiKey: config.sarvamApiKey,
      model: config.sarvamSttModel,
      wavPath,
      mode: config.sarvamSttMode,
      keyterms: config.sarvamKeyterms,
    });
    return { ...out, provider };
  }
  const text = await transcribeGroq({ apiKey: config.groqApiKey, model: config.sttModel, wavPath });
  return { text, languageCode: "", confidence: null, provider };
}

/**
 * Synthesize speech with Bulbul. MP3 frames concatenate cleanly, so a chunked
 * reply still plays as one clip through the existing ffplay path.
 */
export async function synthesizeSarvam({
  apiKey,
  model = DEFAULT_SARVAM_TTS_MODEL,
  speaker,
  languageCode = "hi-IN",
  text,
  sampleRate,
  timeoutMs = SPEECH_REQUEST_TIMEOUT_MS,
  signal,
} = {}) {
  if (!apiKey) throw new Error(SARVAM_KEY_REQUIRED);
  // Keep the markdown stripper's char limit above the per-request cap so a long
  // reply is chunked (playable) rather than truncated (lost).
  const clean = stripForSpeech(text, SARVAM_TTS_MAX_CHARS * 4);
  if (!clean) throw new Error(EMPTY_SPEECH_TEXT);

  const chunks = chunkSentences(clean, SARVAM_TTS_MAX_CHARS);
  const audio = [];
  for (const chunk of chunks) {
    const payload = {
      text: chunk,
      model,
      language_code: languageCode || "hi-IN",
      output_audio_codec: "mp3",
    };
    if (speaker) payload.speaker = speaker;
    if (sampleRate) payload.speech_sample_rate = sampleRate;
    const res = await sarvamFetch(
      SARVAM_TTS_URL,
      {
        method: "POST",
        headers: { [SARVAM_AUTH_HEADER]: apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      },
      { kind: "TTS", timeoutMs, signal }
    );
    const data = await res.json();
    const b64 = Array.isArray(data.audios) ? data.audios[0] : "";
    if (!b64) throw new Error(`Sarvam TTS: empty audio (request ${data.request_id || "unknown"})`);
    audio.push(Buffer.from(b64, "base64"));
  }
  return Buffer.concat(audio);
}

/** Yield actual provider bytes; no JSON/base64 buffering or synthetic partials. */
export async function* synthesizeSarvamStream({ apiKey, model = DEFAULT_SARVAM_TTS_MODEL, speaker,
  languageCode = DEFAULT_SARVAM_TTS_LANGUAGE, text, sampleRate, timeoutMs = SPEECH_REQUEST_TIMEOUT_MS, signal } = {}) {
  if (!apiKey) throw new Error(SARVAM_KEY_REQUIRED);
  const clean = stripForSpeech(text, SARVAM_TTS_MAX_CHARS * 4);
  if (!clean) throw new Error(EMPTY_SPEECH_TEXT);
  for (const chunk of chunkSentences(clean, SARVAM_TTS_MAX_CHARS)) {
    signal?.throwIfAborted();
    const payload = { text: chunk, model, language_code: languageCode, output_audio_codec: 'mp3' };
    if (speaker) payload.speaker = speaker;
    if (sampleRate) payload.speech_sample_rate = sampleRate;
    const response = await sarvamFetch(SARVAM_TTS_STREAM_URL, { method: 'POST',
      headers: { [SARVAM_AUTH_HEADER]: apiKey, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) },
    { kind: 'TTS', timeoutMs, signal, unsupportedStatuses: SARVAM_STREAM_UNSUPPORTED_STATUSES });
    if (!response.body || !STREAM_AUDIO_CONTENT_TYPE.test(response.headers.get('content-type') || '')) {
      await response.body?.cancel();
      throw Object.assign(new Error('Sarvam did not return a supported audio stream.'), { code: VOICE_STREAM_UNSUPPORTED });
    }
    let received = false;
    for await (const bytes of response.body) {
      signal?.throwIfAborted();
      if (bytes.length) { received = true; yield Buffer.from(bytes); }
    }
    if (!received) throw new Error('Sarvam TTS returned an empty audio stream.');
  }
}

/* ------------------------------------------------------------------ */
/* playback                                                            */
/* ------------------------------------------------------------------ */

let currentPlayer = null;
let playbackGeneration = 0;

export function stopPlayback() {
  playbackGeneration++;
  try {
    currentPlayer?.kill("SIGKILL");
  } catch {}
  currentPlayer = null;
}

export const VOICE_PLAYBACK_ERROR = 'Could not play speech. Check your output device and try voice again.'; // Actionable message; native player details stay out of spoken captions.

/** ffplay reads stdin while the provider is still producing MP3 frames. */
export async function playMp3Stream(source, { signal, rejectOnFailure = false, spawnImpl = spawn } = {}) {
  stopPlayback();
  const generation = playbackGeneration;
  if (signal?.aborted) return;
  const owner = new AbortController();
  const combined = signal ? AbortSignal.any([signal, owner.signal]) : owner.signal;
  let child;
  try {
    child = spawnImpl('ffplay', ['-nodisp', '-autoexit', '-loglevel', 'quiet', '-f', 'mp3', '-i', 'pipe:0'], {
      windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
    });
    currentPlayer = child;
    const cancelled = () => { try { child.kill('SIGKILL'); } catch {} };
    combined.addEventListener('abort', cancelled, { once: true });
    const closed = new Promise((resolve, reject) => {
      child.once('error', error => { reject(error); owner.abort(); });
      child.once('close', code => {
        // A player that exits before its source finishes must release that request too.
        if (code !== 0 || !child.stdin.writableFinished) { reject(new Error(VOICE_PLAYBACK_ERROR)); owner.abort(); }
        else resolve();
      });
    });
    const input = typeof source === 'function' ? source({ signal: combined }) : source;
    const writing = pipeline(Readable.from(input), child.stdin, { signal: combined });
    void writing.catch(() => owner.abort());
    try {
      const results = await Promise.allSettled([writing, closed]);
      const failed = results.find(result => result.status === 'rejected');
      if (failed && !signal?.aborted && generation === playbackGeneration && rejectOnFailure) throw failed.reason;
    } finally { combined.removeEventListener('abort', cancelled); }
  } catch (error) {
    owner.abort();
    if (!signal?.aborted && generation === playbackGeneration && rejectOnFailure) throw new Error(VOICE_PLAYBACK_ERROR, { cause: error });
  } finally {
    owner.abort();
    if (currentPlayer === child) currentPlayer = null;
  }
}

export async function playMp3(mp3, { signal, rejectOnFailure = false, spawnImpl = spawn } = {}) {
  stopPlayback();
  const generation = playbackGeneration;
  if (signal?.aborted) return;
  const file = tmpVoiceFile("mp3");
  try {
    await fs.promises.writeFile(file, mp3, { signal });
    // Stop or a newer playback may arrive while the audio is being written.
    if (signal?.aborted || generation !== playbackGeneration) return;
    await new Promise((resolve, reject) => {
      let child;
      try {
        child = spawnImpl("ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", file], {
          windowsHide: true,
          stdio: "ignore",
        });
      } catch (error) {
        if (rejectOnFailure && !signal?.aborted && generation === playbackGeneration) return reject(new Error(VOICE_PLAYBACK_ERROR, { cause: error }));
        return resolve();
      }
      currentPlayer = child;
      const cancel = () => {
        try {
          child.kill("SIGKILL");
        } catch {}
      };
      let settled = false;
      const done = (error) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", cancel);
        if (currentPlayer === child) currentPlayer = null;
        if (error && rejectOnFailure && !signal?.aborted && generation === playbackGeneration) reject(new Error(VOICE_PLAYBACK_ERROR, { cause: error }));
        else resolve();
      };
      child.on("error", done);
      child.on("close", code => done(code === 0 ? null : new Error(VOICE_PLAYBACK_ERROR)));
      signal?.addEventListener("abort", cancel, { once: true });
    });
  } catch (error) {
    if (!signal?.aborted) throw error;
  } finally {
    try {
      await fs.promises.unlink(file);
    } catch {}
  }
}

/* ------------------------------------------------------------------ */
/* audio conversion (ffmpeg)                                           */
/* ------------------------------------------------------------------ */

/**
 * Runs ffmpeg over an in-memory buffer, returning the converted buffer.
 * Used to turn Telegram voice notes (OGG/Opus) into the 16 kHz WAV that
 * Whisper wants, and Edge MP3 into the OGG/Opus that sendVoice wants.
 */
export async function convertAudio(input, { to = "wav", timeoutMs = 60000 } = {}) {
  const src = tmpVoiceFile("in");
  const dst = tmpVoiceFile(to);
  const args =
    to === "wav"
      ? ["-hide_banner", "-loglevel", "error", "-i", src, "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", dst]
      : ["-hide_banner", "-loglevel", "error", "-i", src, "-c:a", "libopus", "-b:a", "32k", "-ar", "48000", "-ac", "1", "-y", dst];
  try {
    await fs.promises.writeFile(src, input);
    const { code, stderr } = await new Promise((resolve) => {
      const child = spawn("ffmpeg", args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, Math.max(5000, timeoutMs));
      child.stderr?.on("data", (d) => (err += d.toString()));
      child.on("error", (e) => {
        clearTimeout(timer);
        resolve({ code: -1, stderr: e.message });
      });
      child.on("close", (c) => {
        clearTimeout(timer);
        resolve({ code: c, stderr: err });
      });
    });
    if (code !== 0) throw new Error(`ffmpeg exited ${code}: ${stderr.slice(0, 200)}`);
    return await fs.promises.readFile(dst);
  } finally {
    for (const f of [src, dst]) {
      try {
        await fs.promises.unlink(f);
      } catch {}
    }
  }
}

/* ------------------------------------------------------------------ */
/* markdown -> speakable text                                          */
/* ------------------------------------------------------------------ */

export function stripForSpeech(md, maxChars = 1800) {
  let s = String(md ?? "");
  s = s.replace(/```[\s\S]*?```/g, " ");
  s = s.replace(/`([^`]+)`/g, "$1");
  s = s.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
  s = s.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  s = s.replace(/^#{1,6}\s+/gm, "");
  s = s.replace(/(\*\*|__)(.*?)\1/g, "$2");
  s = s.replace(/(^|\W)\*([^*\n]+)\*/g, "$1$2");
  s = s.replace(/(^|\W)_([^_\n]+)_/g, "$1$2");
  s = s.replace(/~~([^~]+)~~/g, "$1");
  s = s.replace(/^\s*>\s?/gm, "");
  s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, ". ");
  s = s.replace(/\|/g, " ");
  s = s.replace(/[ \t]+/g, " ");
  s = s.replace(/\n{2,}/g, "\n").replace(/\n/g, " ");
  s = s.trim().replace(/\s+/g, " ");
  if (s.length > maxChars) {
    const cut = s.lastIndexOf(". ", maxChars);
    s = cut > maxChars * 0.4 ? s.slice(0, cut + 1) : s.slice(0, maxChars);
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* long-reply shaping for speech                                       */
/*                                                                     */
/* Reading a whole wall of text aloud is hostile, so long lists and    */
/* paragraphs are read in part and closed with a note that reports the */
/* real counts. The wording is a template ({address}, {spoken}, ...)   */
/* so nothing is hardcoded — set VOICE_SUMMARY_NOTE to change it.      */
/* ------------------------------------------------------------------ */

export const DEFAULT_SUMMARY_NOTE =
  "{address}, that's {spoken} of {total}. The rest is on your screen, {address}.";

/** Fill the summary template and tidy punctuation left by an empty address. */
export function renderSummaryNote({
  template = DEFAULT_SUMMARY_NOTE,
  address = "",
  spoken = 0,
  total = 0,
  remaining = 0,
} = {}) {
  const out = String(template)
    .replace(/\{address\}/g, address || "")
    .replace(/\{spoken\}/g, String(spoken))
    .replace(/\{total\}/g, String(total))
    .replace(/\{remaining\}/g, String(remaining))
    .replace(/\s*,\s*(?=[,.;!?])/g, "")
    .replace(/^\s*[,;:]\s*/, "")
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,!?])/g, "$1")
    .trim();
  return out;
}

/** Markdown bullet / numbered list item bodies, in order. */
export function splitListItems(markdown) {
  const items = [];
  for (const line of String(markdown ?? "").split(/\r?\n/)) {
    const m = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*\S)\s*$/);
    if (m) items.push(m[1]);
  }
  return items;
}

/** Sentence splitter for already-plain text. */
export function splitSentences(text) {
  return String(text ?? "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function clipChars(text, maxChars) {
  const s = String(text);
  if (!Number.isFinite(maxChars) || maxChars <= 0 || s.length <= maxChars) return s;
  const cut = s.lastIndexOf(". ", maxChars);
  if (cut > maxChars * 0.5) return s.slice(0, cut + 1);
  return s.slice(0, maxChars).trimEnd() + "…";
}

/** Ensure a spoken chunk ends with terminal punctuation before a note follows. */
function endSentence(text) {
  const s = String(text).trim();
  return /[.!?…]$/.test(s) ? s : `${s}.`;
}

/**
 * Decide what to actually say for a reply. Reads the first `maxItems` list
 * items or `maxSentences` sentences, then appends a dynamic "the rest is on
 * screen" note when anything was held back. `fullRead` ignores the caps.
 */
export function summarizeForSpeech(markdown, opts = {}) {
  const {
    address = "",
    maxItems = 8,
    maxSentences = 6,
    maxChars = 1200,
    fullRead = false,
    noteTemplate = DEFAULT_SUMMARY_NOTE,
  } = opts;

  const raw = String(markdown ?? "");
  if (!raw.trim()) return "";

  const items = splitListItems(raw);
  if (items.length) {
    const total = items.length;
    const count = fullRead ? total : Math.min(total, Math.max(1, maxItems));
    const spoken = items
      .slice(0, count)
      .map((i) => stripForSpeech(i, Infinity))
      .filter(Boolean)
      .join(". ");
    const note =
      count < total
        ? renderSummaryNote({ template: noteTemplate, address, spoken: count, total, remaining: total - count })
        : "";
    return clipChars(note ? `${endSentence(spoken)} ${note}` : spoken, maxChars);
  }

  const clean = stripForSpeech(raw, Infinity);
  const sentences = splitSentences(clean);
  if (!fullRead && sentences.length > maxSentences) {
    const count = Math.max(1, maxSentences);
    const spoken = sentences.slice(0, count).join(" ");
    const note = renderSummaryNote({
      template: noteTemplate,
      address,
      spoken: count,
      total: sentences.length,
      remaining: sentences.length - count,
    });
    return clipChars(`${endSentence(spoken)} ${note}`, maxChars);
  }
  return clipChars(clean, maxChars);
}
