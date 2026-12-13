# Ankita Call — security rails and verification (10 Dec 2026)

Feature: the desktop rings a paired phone over the LAN bridge, shows the
laptop camera/screen on the phone during the call, accepts phone snapshots
back, and (part 2) runs duplex voice through WebRTC + Sarvam.

## Threat review

| Threat | Control |
|---|---|
| An unpaired device answers or watches | Every `/calls/*` route sits behind `#authenticate` (hashed 43-char device token, timing-safe). The answering device is bound to the call; other phones get 403 on frames/snapshots. |
| A stale tap answers a different call | A supplied call id must equal the current call (`callId()` guard → 404). Call ids are random UUIDs. |
| Frame smuggling / disk leaks | Camera frames are memory-only buffers; phone snapshots are capped (400 KB base64), JPEG-magic checked, rate-limited (1 per 1.2 s), and rejected off-call. |
| Runaway JSON bodies | Shared reader is 16 KB; only `/calls/see` and `/calls/signal` raise the cap (400 KB / 64 KB), with strict key allowlists. |
| Signaling abuse | Only `offer` and `ice` from the phone; 128-entry mailbox; active-call-only; the same paired token. |
| Camera left running | Capture starts only after accept; stops on end, decline, phone disconnect, source switch failure, or quit (registered in the single shutdown array). The desktop strip shows a LIVE indicator while frames flow. |
| Recording / retention | No audio or video is stored: the only file is the STT WAV (0600) deleted in `finally`; spill/frames are never written. |
| Audio injection over RTP | WebRTC DTLS-SRTP terminates at werift; PCMU payloads from the single negotiated peer only, decoded to bounded utterance segments. |
| Phone speaker echo | Desktop audio plays only on the phone; phone WebRTC uses AEC/NS/AGC; the desktop never opens its own speaker for calls. |
| Rate flooding | Dedicated `call` bucket 600/min per device (frames 2 fps + signaling 2.5 Hz + state + snapshots ≈ 330/min), still 10 req/s bounded. |

## Verification evidence

- `PhoneCalls` unit suite: ring → push → answer → frame → phone snapshot → end;
  single call; 45 s expiry; foreign phone rejection; source switch; unpaired
  refusal; signaling mailbox with fake audio and audio close on end.
- Real bridge route test (HTTPS, real pairing flow): auth required, ringing
  state, accept, frame JSON, snapshot, smuggled fields 400, signal offer →
  answered, signal polling, bad signal kind 400, capabilities flags, end.
- Push test: `kind: 'call'` payload, high priority, hourly cap respected.
- Live camera probe: 3 Windows devices enumerated; a real 2,083-byte JPEG
  captured through the ffmpeg worker.
- Duplex audio end-to-end: a real werift peer acted as the phone — offer,
  answer, ICE, 0.9 s tone → VAD, injected STT, engine turn, synthesized
  reply, 20 ms PCMU frames received back. µ-law/WAV primitives unit-tested.
- Mobile: client/push/signal tests 9/9, typecheck clean, Hermes bundle 2.8 MB
  with WebRTC, CI APK builds green for both call branches.
- Phones themselves (ringtone, vibration, AEC) remain a device checklist; CI
  cannot exercise speakers or microphones.

## Known limits

- Android 14 may show a heads-up instead of a full-screen intent; the in-app
  ring covers it.
- Background/locked-screen audio waits for a foreground service (later).
- Commands, browser and MCP effects remain outside call audio.

## Live video + island call card (2026-12-11)

- Capture now runs at 12 fps (camera) / 6 fps (screen) instead of 2 fps, with
  ~21 KB JPEGs per camera frame at 640 px wide.
- The phone no longer polls `/calls/frame` for video: the desktop pushes one
  JSON frame per line on `GET /calls/stream?call=<id>` (`application/x-ndjson`)
  over the same paired TLS listener, using the same device token, origin and
  current-call checks. Android reads it through the existing pinned `AnkitaTls`
  transport (`stream` + `stream` events), because a plain React Native
  WebSocket cannot trust the scanned certificate. Polling remains the fallback
  when the native stream is unavailable.
- Frames are skipped, never queued, once 1 MB is waiting on the socket; the
  stream ends with the call or when the phone disconnects.
- Island: a `home-call` card (316 px) shows phase, elapsed time, the desktop
  preview (IPC `callPreview` polled at 700 ms), the phone camera when shared,
  audio state, camera/screen swap and End/Cancel.

Evidence:

- NDJSON e2e against the real HTTPS listener: 401 without a token, 404 for a
  stale query or idle desktop, 200 + frame line + clean end when the call ends
  (`phone-pairing.test.mjs`).
- `PhoneCalls` stream suite: capture watched once for all viewers, frames to
  every viewer, end closes viewers, preview null outside a call
  (`phone-calls.test.mjs`).
- Live capture probe: 35 frames over 1.70 s (≈20 fps burst, 21 KB each) through
  the real ffmpeg worker and the physical webcam.
- Desktop typecheck clean; island/calls unit suites 22/22.

Uncovered: real-phone confirmation of the 2.4.0 APK (smoothness, speaker,
layout). The Kotlin `stream` addition compiles only in CI here (no local SDK).
- Island card rendered in Chromium at 640×316 for active, ringing and audio-error
  states: no horizontal or vertical overflow, every button inside the viewport;
  screenshots inspected for spacing and contrast (End/Cancel pill darkened so
  white text stays readable).

## Reason-card calls and proactive rules (2026-12-13)

- Ankita can start calls for rules the user allows: scheduled jobs
  (failed/finished/approval), background tasks, approvals, watched pages
  (existing URL diff) and user-scheduled accountability times.
- Restraint reuses the scheduler's own policy shape: 3 normal + 3 urgent rings
  a day, quiet hours hold normal reasons, urgent at night needs `allowedAtNight`,
  12 h dedupe fingerprints, per-rule cooldowns, snooze re-arms once, and cards
  are capped without spending the ringing budget.
- Presence routes the alert: at the laptop the phone never rings for silent or
  normal reasons; a locked screen (or ten idle minutes) sends it to the phone.
- Generic pushes yield to an owning rule (`covers()`), so an approval never
  produces both a reason card and a phone-push duplicate.
- The phone ring now shows the reason card with Approve / Snooze 15m / Text me,
  resolving through authenticated `/calls/reasons` and `/calls/act`.
- Urgent uses a dedicated alarm-stream channel, CallStyle, a gated full-screen
  intent (`canUseFullScreenIntent`), one native repeat after 2 min and a one-time
  DND-access prompt; Normal keeps the ringtone channel with no full-screen.
- Screen reasons can target a named window (`gdigrab -i title=…`) with a
  whole-screen fallback; connected reason calls leave one factual memory line.

Evidence:

- 50/50 desktop unit tests across heartbeat (frozen full-result matrix),
  call policy (13-row table, caps, quiet, night, dedupe), presence, the
  reason service (trigger, cooldown, caps, approvals, snooze, mute, proposals,
  schedule, watches, summary), calls/push payloads and capture args.
- Pairing e2e over the real HTTPS listener: `/calls/reasons` requires the device
  token, `/calls/act` rejects unknown fields/actions, stale reasons 404, approve
  resolves once.
- Mobile: 16/16 call/push tests, typecheck clean; ring reason card rendered at
  320/640, 360/800 and 390/844 with every action inside the viewport.
- Island reason card rendered in Chromium at 640×316 for silent/normal/urgent,
  no overflow, unchanged button contrast rule.
- Android CI green; release `v2.5.0` publishes `Ankita-2.5.0-android.apk` whose
  signer SHA-256 equals the permanent key (`b92f172b…1f33`) and whose published
  hash verifies.

Uncovered: real-device sound of the urgent alarm-stream channel, the DND grant
flow and FSI heads-up fallback; these are OEM/OS behaviours verified only by
compile and code paths here. Watched-inbox/calendar/file triggers remain
follow-ups; watches v1 cover https pages with an optional regex.
