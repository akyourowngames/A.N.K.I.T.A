# Addable review items — implementation and security audit (10 Dec 2026)

Scope: the seven ADDABLE items from the dev.to review triage, implemented on
`fix/devto-addables`. Each entry states what changed, the verification, and
the security review.

## 12 — Separate first-call table

`StartupProfile.firstUse()` records the first execution of each tool per
process, apart from the boot report. `getStartupProfile()` returns both
sections. Verified by `test/core/startup-profile.test.mjs` (first-use rows do
not appear in the boot report; repeat calls are ignored).

Security: tool names only, no arguments, paths or outputs. Bounded by the
fixed tool catalogue.

## 13 — Cold versus warm starts

Each record keeps `coldMs` (first measurement in the process) beside the
latest `durationMs`; `format()` shows `cold X ms` when they differ. Stale
records are marked, never dropped. Verified in the same suite.

Security: timings only.

## 14 — Which narrator limit bites

`voice-narrator.mjs` now splits the old `invalid-length-or-repeat` diagnostic
into `timeout`, `length`, `repeat`, `empty`, `http`, `request-error`,
`aborted`, and keeps process-wide counters (`voiceNarrationStats()`). The
desktop `voiceStatus` action returns `narration`, and Settings → Voice shows
delivered/timed-out/too-long/repeat counts.

Verified by `test/core/voice-narrator.test.mjs` (one of each path).

Security: counters are numbers; no transcript, prompt or provider content is
retained or surfaced.

## 15 — Heartbeat proxy

`desktop/electron/heartbeat.mjs` accepts `proxyUrl`; `ANKITA_HEARTBEAT_URL`
enables it in the desktop process. `admin/api/heartbeats.mjs` validates the
four-field payload (64-hex hash, version charset, platform allowlist, ISO
day), rejects extra fields, methods and bodies over 4 KB, adds the service
key upstream, returns no CORS headers or echo, and logs nothing.

Verified by `test/desktop/desktop-heartbeat.test.mjs` (no credentials to the
proxy; loopback-only plain HTTP; invalid URL sends nothing) and
`test/admin/heartbeats-proxy.test.mjs` (strict fields, 405/400/413/409/502).

Security review:
- Threat: someone points the client at an attacker proxy. Mitigated by
  HTTPS-only (plus loopback), no credentials in the client request, and a
  payload that is already public-data-only.
- Threat: proxy logs recreate the IP link. The function writes no logs and
  the client sends no address; hosting-provider logs remain a stated limit.
- Threat: smuggling extra data through the proxy. Unknown fields are rejected.
- Threat: upstream key exposure. The key exists only in the server environment
  and is never returned.

## 16 — Job output spill

`JobOutput` writes the complete stream to `os.tmpdir()/ankita-jobs/<pid>-<id>.log`
(mode `0600`, directory `0700` on POSIX), capped at 64 MB with an explicit
truncation marker. `job_status`/`jobInfo` expose `output_file`,
`output_file_bytes` and `output_file_truncated`. The file closes with the
job and is removed an hour after the job starts (unref timer).

Verified by `test/tools/linux-scope.test.mjs` (full bytes on disk, owner-only
mode, cap marker, exposed path).

Security review:
- Spill content can contain secrets printed by a command. The file is
  owner-only on POSIX and removed within an hour; Windows inherits the temp
  directory ACL, which is the same boundary as other user temp data.
- Disk exhaustion is bounded per job (64 MB) and by the retention timer.
- The path is local and only returned to the same user session.

## 17 — Recall is not reaffirmation

New `lastConfirmedAt` marks user-facing confirmation (`remember` add/update,
desktop editor). Consolidation extraction (evidence quote) does not confirm.
Expiry, hard forget window, recency tie-break and effective confidence all
read the confirmation clock via `confirmationDate()`. Pins still bypass, and
toggling `always` never writes a confirmation. Legacy records fall back to
`updatedAt`, then `createdAt`.

Verified by `test/memory/memory-similarity.test.mjs`, `personal.test.mjs`
and `embeddings.test.mjs` — including the inverted case: recent use no longer
keeps a fact fresh, recent confirmation does, and mere use ages out.

Security review:
- Threat: the model could "confirm" facts on its own. Only non-evidence
  remember writes confirm, which is the user-statement path; extraction is
  excluded, and pins cannot fabricate freshness.
- Threat: silent data loss from the new rule. Legacy fallback prevents mass
  expiry, and the stale/forget windows are unchanged.

## 18 — Mandatory read-back for high-impact file effects

`src/core/readback.mjs` classifies workspace mutations (write/edit/apply/
delete/move/create_dir) and accepts only a matching successful `read_file`
(same path), `list_dir` (covering folder) or `glob/search_files` as evidence.
The agent holds pending effects per turn: an interactive final answer with
unverified effects gets one mandatory correction round; if the model answers
again, the reply is suffixed with `[UNVERIFIED: ...]`. Voice workers are
excluded because they already run the stricter semantic completion check on
receipts (which itself corrects once and withholds unsupported drafts).
Commands and remote services stay advisory because no generic read-back
exists for them.

Verified by `test/core/readback.test.mjs`; the tool loop suite remains green
(19/19).

Security review:
- Threat: a shell command could fake a read-back. Shell output is not
  accepted, only structured read tools.
- Threat: a failed read counts. Failures are rejected; only success clears
  the effect.
- Threat: infinite correction loops. Exactly one correction; the second
  answer is accepted but explicitly marked unverified.
- Limit: `run_command`, browser and MCP mutations remain advisory; the
  model can still overclaim there. This is stated in the PR, not hidden.
