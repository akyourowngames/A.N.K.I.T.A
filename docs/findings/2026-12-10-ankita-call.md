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
