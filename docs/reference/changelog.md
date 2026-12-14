# Changelog

Every notable change to Ankita is recorded here, newest first. The dated
releases mirror the entries in the root [`CHANGELOG.md`](../../CHANGELOG.md) that
the release workflow publishes to GitHub; "Unreleased" collects work that is in
the tree but not yet packaged.

## Unreleased

## 2.9.0 — 2026-12-14

Community PRs in this release: verified-skill expansion (`#93`), approval-tiered
Composio handling (`#94`) and 3–5 named custom providers (`#95`), all from
[@flaviomartil](https://github.com/flaviomartil). The root changelog carries the
full shoutout.

### Ask about any window

The island gains a mascot window picker. A transparent, sandboxed overlay opens
on the display under the cursor; one click resolves the window under the pointer
through a bounded Win32 lookup (with a whole-display fallback), hides, captures
that display and crops it to the window with the new `window-bounds` math. The
cropped shot arrives as the attachment of a prepared question in the ask-window
surface, driven by a menu command and a typed wire event. The overlay ships as
its own renderer entry, main-window placement now persists across restarts, the
island plays three quiet synthesized cues while working tools run, companion
drafts stay per thread, task steps that return a declared error settle instead
of lingering as uncertain, and `run_command` resolves its workspace from `cwd`
when the workspace path is unset. Covered by window-bounds, tool-sounds,
island-wiring, task-phase and permission-mode tests.

### Call audio that follows the room

The 2.8.0 speech floor of 800 was measured against a loud test tone, not a
phone held at arm's length: audio reached the desktop (`inFrames` climbed) but
no utterance ever opened, so a spoken sentence never became a turn. The desk
side now tracks a noise floor from non-speech frames, learns a steady hum or
fan within about 200 ms, and opens speech just above the room instead of at a
fixed bar. The phone reads the live level and stage from the existing signal
poll (no new route), paints a small mic meter under the call status, and shows
"Heard you — thinking…" while a transcript runs. Audio state errors keep their
whole sentence on the phone instead of the first 24 characters. Verified by
the call-audio suite: soft modulated speech opens one turn, a steady hum opens
none and raises the floor, a clear voice over the hum still lands, and the
echo-barge-in guard is unchanged.

## 2.7.6 — 2026-11-27

### Model-aware recaps and parallel-agent messages

Long chats now summarize before their selected model's available space runs out,
including short chats with large messages. Switching models refreshes the limit
for the chat, tool planner and voice. Recaps keep the current task intact, appear
immediately in chat and the companion, and stay labelled after a reload.

Background children can send findings or questions to their parent. Parents can
reply, inspect progress, wait or cancel while independent children work. The
desktop panel and terminal show message direction. A memory fix also keeps a
saved statement and its English negation separate and flags the conflict.

Parent edits now wait behind a worker using the same workspace, including path
aliases. Provider reply defaults and minimums are included in the context budget.
One-shot terminal requests close owned resources before exiting, fixing a
Windows shutdown crash after parallel model requests.

The verification record includes failing regressions, local HTTP round trips,
browser checks and remaining coverage boundaries.
[Verification record](../verification/context-and-subagents.md).

### Phone control

A new `phone` tool family drives an Android phone or emulator (and an iOS
simulator on a Mac) through mobile-next/mobile-mcp, pinned at `1.0.16`. It is
one curated tool with named actions rather than the bridge's 34 raw tools: it
selects the phone once, reads the screen into refs, and returns screenshots as
attached images. Connect is approved once and shows the exact command; after
that only installs and state-destroying actions ask again, including when they
arrive inside a batch or a raw call. The bridge stays hidden and never
starts on its own, telephone/cloud-device tools are excluded, and typed text is
hidden from the approval preview. Existing screenshots still attach for the
browser family unchanged.

Wireless debugging is set up by the assistant, not by the user: it finds the
phone over adb mDNS, pairs with the six-digit code the user reads off the
screen (sent over stdin, never as an argument), and reconnects a dropped link
from the remembered address. No adb commands are handed back to the user.

A bundled `phone-control` skill loads automatically when the phone family is
discovered, so the assistant follows one connect → read → act order, re-reads
refs instead of replaying stale taps, and spends no extra skill call.
See [phone control](../guides/phone-control.md) and [evidence](../verification/phone-control.md).

### Editable character and speaking style

Settings / Personality edits a local structured card with description, attitude,
teasing, language, care guidance and example exchanges. Chat and voice reuse the
same card in their existing generation calls. Invalid saves keep the old card;
damaged files leave Settings reachable. Active voice snapshots remain isolated.
Optional personality text yields to tool schema space in small contexts, and a
concurrent provider reconnect keeps the newest card. A separate ChatGPT Browser
conversation retains its own instructions. Four real planner samples include an
actual temporary file write/read-back; raw reply length and tone still vary.
See [editing](../guides/personality.md) and [evidence](../verification/personality.md).

### Saved-provider startup compatibility

A saved provider from a newer build no longer prevents the desktop from opening.
When a compatible connection was already saved, this build reuses its endpoint,
key and model through Custom. Otherwise Settings stays reachable for setup,
without selecting a replacement service. Loading leaves the original profile
unchanged; later saves preserve unknown fields privately. Unsupported new
provider selections remain rejected. The verification record includes native
dev and built-renderer launches using an exact private copy of the failing
profile, with successful model discovery and a visible Settings notice.

### Shared local chat channels

Telegram desktop and terminal inboxes now share a manifest-driven channel core
with new native Discord Gateway and Slack Socket Mode adapters. Settings renders
channel setup from metadata; `/channels` offers discovery, status, testing,
connection, disconnect, doctor and optional sender-bound pairing. Terminal
connection does not start scheduled routines. Each channel stays opt-in.

Channel work requires an API model; browser-only setup now gives explicit
guidance. Model/provider changes refresh isolated agents and wait for channel
work. Replayed owner replies cannot authorize the next pending action, and a
stopped daemon cannot open a later channel after authentication finishes.

The core owns default-deny access, group mention rules, private owner approvals,
bounded agent turns, tool-only progress and durable delivery receipts. Missing
receipts remain uncertain rather than triggering blind resend. Stopping during
authentication settles startup; Telegram advances its cursor after acceptance.
Discord/Slack and groups have separate saved histories, while legacy Telegram
private teammate routing is retained. SDK/bridge integrations are a documented
contract; no public relay or extra platform connector is silently started.

Local HTTP/native WebSocket and browser setup checks are separate from real
Discord/Slack account acceptance and packaged-app validation. No version bump or
release is included. See [setup](../guides/channels.md) and the
[verification record](../verification/multi-channel-communication.md).

### Voice comfort: follow-up window, a wake hint, and a real app launcher

Three things made voice mode tiring in daily use, all fixed here.

- **You no longer repeat the name every time.** When a request finishes, the
  session opens a follow-up window (`VOICE_FOLLOW_UP_MS`, default 25 s, 0 for
  strict) and stays in `listening`. A follow-up needs no wake word, and sound
  restarts the window rather than the shorter standby timer. When the window
  closes it returns to standby exactly as before.
- **Ignored speech says why.** In standby, an utterance without "Ankita" used to
  vanish. It now publishes a throttled hint ("Say Ankita first") that survives
  the mic re-opening, so a forgotten wake word no longer reads as a crash.
- **"Open notepad" is not a terminal command any more.** `tools/apps/` adds an
  `open_app` tool backed by a system-discovered app index
  (`apps-index.json`, rescanned after `APP_INDEX_MAX_AGE_DAYS`, default 7).
  Discovery parses Windows `Get-StartApps` plus Start-menu shortcuts, macOS
  `.app` bundles, and freedesktop entries. Launching is detached and shell-free,
  so it is never a job and never a resource hold.

**Security hardening on the launch path** (a review of the first draft found
real defects, all fixed and regression-tested):

- Only an AppID matching a strict shape may go through `cmd /c start`; real file
  paths are spawned directly with `shell:false`, so nothing is re-parsed.
- The cached index is validated on read and on write: a poisoned entry with
  shell metacharacters, a `%VAR%`, a relative path, or a malformed AppID is
  refused rather than executed.
- The audit record names the app, not its absolute path, so no OS username is
  written into a shared log.
- Rescans are debounced and the directory walk is bounded, so repeated calls
  cannot make the main process pay for a full scan each time.

**Resource-hold ceiling** (`VOICE_HOLD_MAX_MS`, default 120 s): a child process
that outlives its turn no longer keeps the job "running" forever. The hold is
released, the job finishes, the panel reports the program is still open, and the
entry stays stoppable. Previously Stop was unreachable after release and prune
could drop the entry.

Verified locally: 167 voice and launcher tests, 144 adjacent suites, typecheck
and build. Live: `open_app("notepad")` really launched Notepad with an empty job
map, and an injection attempt was refused. Not covered: a real macOS/Linux scan,
Stop-after-expiry against a real wedged child, and packaged-installer behaviour.

### Memory: no more duplicate or silently-contradicting facts

The memory system stored facts as flat lines and only deduplicated exact text, so
"I use Postgres" and "Database is Postgres" became two facts, and a later
"I switched to tea" sat next to "I like coffee" as if both were current.

- **Similarity gate before saving.** A new fact is compared with existing ones
  (embeddings when configured, a conservative lexical score otherwise). Above
  `MEMORY_DEDUP_THRESHOLD` the existing fact takes the clearer wording instead of
  a second entry being created.
- **Contradictions are flagged, never rewritten.** A fact in the
  `MEMORY_CONFLICT_LOW`–dedup band with the same declared kind is stored and both
  sides are marked. `remember` reports it, and automatic context carries a
  one-line notice so the reply asks which is current. Nothing is deleted.
- **Local embeddings.** `EMBED_PROVIDER=local` (or `auto` with an
  `EMBED_LOCAL_BASE`) uses any OpenAI-compatible `/embeddings` server — Ollama,
  LM Studio — so semantic recall no longer requires a Cloudflare account.
- **Facts carry confidence and an ageing clock.** Direct statements are 1.0,
  extraction guesses 0.6; recalls now record `lastRecalledAt`/`recallCount` in one
  batched write. Facts untouched for `MEMORY_STALE_DAYS` sink out of default
  recall and return with `includeStale`.
- **Wider automatic recall.** Pre-turn context now searches project notes and
  decisions too, not only personal facts; a project row is labelled so it is not
  read as a preference. Project decisions are also relevance-ranked when a request
  is present instead of always taking the newest three.

Verified locally: 138 memory tests, plus a live end-to-end run (add → merge →
conflict → recall) showing one fact after restatement, both facts kept and
cross-flagged after a contradiction, and recall counts incrementing. A real
Ollama server and a real Cloudflare account are not exercised by tests; the
lexical fallback is what those runs cover.

### Scheduled results land in the jobs panel, not just the chat

A result that finishes while the owning teammate is mid-turn used to exist only
as a queued event nothing listened for. Now:

- The **Scheduled tasks** panel shows waiting results immediately under "Results
  ready to post". Each finished update keeps its own expandable row, so a busy
  period that produced three results reads as one group with three readable
  entries, not one merged blob and not three chat messages.
- A **"While you were away"** strip counts what ran, what stayed quiet and what
  needs you. Counts are computed by the scheduler, not re-derived in the UI.
- **Live progress**: start, step and end events are reduced into the job row, so
  a running task shows "Running · step N" while it happens.
- **Heartbeats defer instead of dropping.** A check that comes due while the
  owner is replying waits and runs once when the chat is free; missed intervals
  collapse into one check and the row says how many are held.
- **Silent runs**: a job may end with `[SILENT]`; the run is recorded and visible
  but not posted. **Failures always post**, and a repeated failure alerts once per
  incident. A failed handoff is recorded as `deliveryFailed`, separate from the
  job's `failureStreak`.
- The ChatGPT-tab turn path now flushes queued deliveries at turn end, matching
  typed turns.

Verified locally: 45 scheduler tests (including deferred/coalesced heartbeats,
silence, failure-once and the away summary), 3 renderer store tests, 3 Playwright
panel checks and the unchanged automation suites. Live tray behaviour, real
quiet-hours timing and the packaged build are not exercised here.

### Voice attention ladder: wake word, stop word, auto-mute

Voice now has three attention levels instead of one. A voice session with a wake
word starts in standby and returns there after every request, so the only thing
acted on by default is an utterance starting with "Ankita" (a leading "Hi"/"Hey"
is fine). "Ankita, <request>" runs the request in the same breath; a bare "Ankita"
opens a short listening window (15 s by default, set to 0 for none). After a
longer quiet spell the microphone closes until you resume. Saying "stop" or
"cancel" cuts a reply or cancels running work; "stop by the store" is still an
ordinary request. Exit phrases now also accept "exit voice mode" and "end the
session".

Standby speech has to be transcribed to look for the wake word, so nearby talking
during standby is checked by the speech service; utterances without the wake word
are discarded and never become captions, requests or saved history. The island
gained a standby halo, a wake ring and phase-coloured wash, all disabled under
reduced motion. **Settings → Voice → Hands-free** controls the two words and the
two timers; behaviour saves take effect without ending voice. The CLI shares the
same phrase table for stop/exit but has no wake word yet.

Verified locally: 10 phrase-table tests, 43 desktop voice-loop tests including 7
new ladder cases, state/UI/settings suites and a Playwright check of the new
panel. Real microphone timing, Sarvam wake-word accuracy and false-positive rate
are unmeasured without hardware and a live key.

### Long-conversation compaction (opt-in)

When a chat is about to outgrow its context, Ankita can fold the turns that
trimming would drop into one short recap and keep the most recent window intact,
so goals, decisions and touched files survive a long thread. On by default in
the desktop app (Settings → Model → Long conversations); the CLI stays opt-in
with `CONTEXT_COMPACTION=on`, and an explicit value in `.env` wins over the app
default. Each recap
is one extra model call; a failed or empty reply falls back to plain trimming
and reports the skip instead of losing the turn. The recap is stored as a
user-role message with a fixed prefix, which keeps provider histories valid and
lets the desktop transcript show it as a labelled note rather than a typed
bubble. Settings saves send only the changed flag, and the value reaches live
agents without a reconnect; routine delivery deliberately skips compaction. The
app default flipped to on after review, with a saved off choice and an explicit
`.env` value both still winning. Verified locally: 8 core tests, the unchanged
trimming suites, both desktop UI previews (on by default, off respected) and a
localhost round trip (0 requests while off, 1 while on). Live provider cost and
recap quality remain unmeasured.

### Remembered browser companion connection

The browser companion now has a separate opt-in control grant, an authenticated
bounded command mailbox and a hidden local MCP transport behind the existing
browser tool. Saved pairing credentials and the remembered local port survive
desktop/browser restarts; ephemeral sessions and commands do not get replayed.
Disconnect pauses the grant, Reconnect works across interfaces, and Unpair exposes
fresh setup. Worker-session storage retains owned tabs and cancelled debugger
access. Ordinary forms/clicks use DOM code; native keyboard input and screenshots
attach and detach deeper control per operation. Browser settings include setup
and live status. This is unpacked-extension source work, not a new release.
See the [browser guide](../guides/browser-use.md#pair-your-signed-in-browser-once).

### Responsive voice setup and speaker feedback protection

Windows device queries and output switching use one lazy background worker.
Concurrent observers share a five-second scan cache; Refresh invalidates it.
Ordinary app/island startup reads a cheap session snapshot instead of probing
devices. Recorded main-loop pause fell from 8208ms to 31ms in Node and 99ms in
the native Electron check; these are local samples, not a universal latency SLA.

Speaker/unknown outputs close capture before replies and reopen after playback
drains. Windows-reported headphones can retain interruption after a fresh native
monitor confirmation. Output/device changes or monitor failure stop current
speech/capture, discard overlapping transcription and protect the rest of the
session. Serializable output receipts support restoration across worker restart
and retry after an interrupted restore. See the
[performance and feedback record](../plans/2026-10-29-desktop-audio-performance.md).

### Desktop voice output and setup

Voice settings reuse the app's existing field, section and save-bar styles, with
separate microphone and Windows speaker choices. Test speakers plays real Sarvam
speech through the saved output without sending a planner request or creating a
job. It reports playback completion without claiming that sound was heard.
Temporary routing preserves each Windows output role and later manual changes.
End during startup resolves normally; unexpected audio errors remain visible.
Settings follow session changes from the island instead of staying locked.
See the [audio repair record](../plans/2026-10-29-voice-tool-execution.md#desktop-audio-and-settings-follow-up).

### Voice reports backed by actions

Final voice drafts now receive a compact check from the same active planner,
using actual action receipts. Skipped work gets one in-turn correction; another
unsupported ending fails honestly without restarting completed side effects.
Discovery alone cannot establish playback or other external completion. Fresh
workers retain discovered built-in/MCP groups as independent snapshots, with
normal permissions. The check adds a model call per final draft and can still
misjudge meaning. See the [repair record](../plans/2026-10-29-voice-tool-execution.md)
for live evidence, latency and remaining limits.

### Voice across terminal, desktop and island

Sarvam supplies Hinglish speech recognition and speech generation, while a
voice-only Baseten Meta planner keeps typed-chat provider settings separate.
Each request records what was heard, actual tool steps and the final result.
The desktop panel and island share one voice session, a smooth dark-pearl orb,
short captions and microphone/end/work-stop controls.

Voice jobs now run in parallel with fresh workers and coordinated access to
shared files and apps. Independent work can finish while another job waits;
ending voice closes audio and leaves its delegated work in the original
conversation. A shared speaker drops obsolete progress and keeps reports apart.

Interrupting a report suspends it. The same planner can choose the next ready
result, continue from the unfinished sentence, repeat or dismiss speech without
cancelling work. Completed sentences are retained; mixed speech controls and
questions keep their separate answer audible. Old or cancelled controls cannot
change a newer selection. One empty model decision retries inside the existing
turn without repeating completed file actions; an unavailable research source
can retain useful findings as a partial result.

### Heartbeat and local phone pairing

Heartbeat cards carry stable topics and context, with deduplication, daily limits
and quiet-hour digests. Desktop phone pairing uses local TLS certificates,
short-lived invitations, explicit approval and revocable per-device keys. It
routes phone requests into the live teammate's tools, permissions and history;
physical-phone and certificate-store limits remain in the phone guide.

This work is integrated through [PR #70](https://github.com/akyourowngames/A.N.K.I.T.A/pull/70)
without changing the app version or creating a new installer release. The owner
reported voice working and approved integration on 29 October. That acceptance
does not turn generated-audio checks into measured physical-headset or packaged
proof. Intent can still be chosen incorrectly by the planner. See the
[voice setup and limits](../guides/voice-delegation.md) and
[dated verification record](../plans/voice-delegation-hackathon-plan.md).

### OpenAI-compatible voice planner

Settings → Voice now offers a request service choice alongside Sarvam speech:
Baseten (the default) or any OpenAI-compatible `/chat/completions` endpoint with
its own URL, key and model. The voice-only connection never borrows the typed
chat key, a local endpoint may omit a key, and an unknown saved provider from a
newer build is dropped instead of blocking settings. The key is stored like the
other voice credentials and never reaches the window. Covered by a loopback
round trip, settings validation/persistence tests and the real Settings UI test;
no real third-party endpoint was exercised.

## 2.7.1 — 2026-10-26

### Desktop 2.7.0 startup fix

The 2.7.0 package stopped at launch with `ERR_MODULE_NOT_FOUND` for
`desktop/chatgpt-companion/sign-in.mjs`: the bridge lived inside the ASAR, but
electron-builder shipped the companion only as an external resource. The
companion now ships in both places, because Chrome still needs ordinary files
outside the archive while the main process imports its modules directly. A
packaging test walks every relative import in the packaged file set and fails
when a reachable module is excluded. Verified by launching the rebuilt
`win-unpacked` application with an isolated profile: the window opened with no
page errors.

## 2.7.0 — 2026-10-25

### Managed browser, safety and desktop polish

ChatGPT work now offers two transports: an app-owned compact Electron window
with saved sign-in, and the existing Chrome companion with automatic local
discovery and provisioning. Both share one Send, Stop and receipt contract; new
chats are adopted by exact receipt, teammates keep separate remembered chats,
and native app identity is proven by served requests.

Destructive file changes keep per-path backups with a scrubbed audit log and an
undo tool; advisory skill manifests name the tools and scopes a skill touches.
`find_tools(query="skills")` lists installed skills instead of only the reader.
The desktop gained a searchable slash-command menu, and connecting native
Computer Use no longer throws while building the system prompt.

Delegation adds `delegate_task` with `explore`, `reviewer` and `worker` presets.
Read-only children overlap, workers serialize on the canonical workspace path,
and every child is isolated from memory, browser, MCP, skills and recursion.
Children inherit cancellation, budgets and the approval gate with attribution,
and their scrubbed transcripts live beside normal sessions. Discovery keeps the
group hidden from background jobs, the daemon and one-shot routines.

Scheduled work moved out of the message box: the chat context bar now carries a
one-line jobs chip (`1 job · All paused`, `Running`, `Needs attention`, or the
next run) that opens the Scheduled tasks panel for detail and actions, leaving
the composer full width. In the live child panel, repeated same-name tool calls
fold into one expandable row with a count, source URLs drop their scheme for
scanning, and output uses readable prose typography instead of a monospace wall.

The desktop UI pass replaces the raw error toast with compact, dismissible
notices (two-line detail plus an on-demand `Details` popover for the hint and
technical text); IPC, scheduler, network, auth, quota, disk and permission
failures get actionable copy through one shared cleaner, including the floating
island. A companion-capture port conflict now returns an unavailable state
instead of rejecting `engine:invoke`, passive mascot hover stays silent, and an
interrupted dev session terminates the whole Electron process tree. Connection
state uses a single pill and halo language across the sidebar, jobs, browser
stage, plugins and ChatGPT settings; the conversation header now shows only the
name and persona, the mascot's corner helper badge moved into the conversation
menu, and the composer keeps its rounded focus border without the extra square
focus outline. Providers and ChatGPT setup
keep one reading column with grouped actions and a single save bar; Settings
share tokenized inputs, selects, switches, focus rings and inline destructive
confirmations. Findings and verification are recorded in
`docs/findings/2026-10-24-desktop-ui-polish.md`.

The transcript now folds consecutive tool calls and intermediate reasoning into
one collapsible `Ran N tools` block. Each step is a compact row (status, tool
name, monospace argument, or a truncated thought) that opens its own
input/result inline. Reasoning-only assistant messages no longer render as empty
replies, failures stay marked without dominating the turn, and the final answer
remains the visual focus. A per-turn `Edited N files` card lists up to three
paths with aggregate and per-file `+added -removed` stats, folds the rest behind
`Show N more files`, and opens Work review. The card is assembled once the turn
ends, so it never jumps between the tool rows and the streaming answer.
Sub-agent, scheduled-task, sign-in and image results keep their existing
dedicated cards.

Launching a sub-agent now opens a right-side live panel: the chat narrows beside
it while the child's output, status, elapsed time, tokens and tool calls stream
in place. Inline sub-agent cards hide while the panel owns the run and return to
the transcript when it closes. Several children share a status-dot switcher; the
`N agents working` context chip and each restored inline card reopen the
remembered run after closing, and a closed panel never reopens on its own. The
panel shares one side slot with Work review, the browser stage and scheduled-job
sheets, overlays the chat below 1200px, and rebuilds historical children from
their stored receipt.

### Self-maintaining projects and a community codebase tour

Projects stop being a manual notebook. A session started inside a registered
project folder attaches to that project without changing the global `active`
project; explicit `/project` selection or a desktop assignment still wins, and
nested folders resolve to the longest matching path. After a turn that changes
files or tasks, Ankita acquires a short projects-file lock, appends one bounded
work-log line (`model_answer · 2 file(s) · src/app.ts, src/app.test.ts`) and
syncs up to five open session todos into the project, each tagged with its
session and turn.
Automatic entries are reversible: `/project undo` in the CLI and **Undo** in the
desktop Overview remove exactly that session's work-log lines, added todos and
auto-completed todos. Pure question-and-answer turns, sessions with no project,
and any failure write nothing and never break the turn. `project_memory` is
directly callable whenever a project is active instead of hiding behind
`find_tools`, and `PROJECT_INLINE_CONSOLIDATION=on` opts into one small
background extraction of decisions and open tasks. The desktop scheduler now
also consolidates prior-day journals, and an unmatched folder that is a git
repository gets one quiet line offering to track it — never an automatic create.

The `codebase-tour` skill arrives from the community: contributed by
**[Pradyumna Parida (@Pradyumna-red)](https://github.com/Pradyumna-red)** in
[PR #69](https://github.com/akyourowngames/A.N.K.I.T.A/pull/69). It walks the
real repository layout, follows targeted globs to documentation and manifests,
reads only what the question needs, and reports entry points, commands and
component relationships with repository-relative paths, separating observed
facts from inferences. It stays inside an eight-step, six-file budget, never
writes or runs project commands, and ships with a README, permission manifest
and golden fixtures. Thank you, Pradyumna — this is exactly the kind of careful
contribution that makes the skill catalogue stronger.

Hosted ChatGPT sign-in, a signed installer and packaged-device round trips remain
open verification gates.

## 2.6.0 — 2026-10-14

### ChatGPT Browser and native desktop tools

ANKITA uses an existing selected Chrome conversation and its current ChatGPT
model, with attachments and correlated public replies. Core, Desktop and
Plugins have separate native MCP tunnels; ANKITA retains its own tool host,
workspace, pointer and cancellation. The app bundles the companion and pinned
publisher helpers, with secure device storage and no CoS runtime dependency.

Exact native call receipts support repeated tools within a reply, lost HTTP
connections, owned Stop and observation-only Resume. Same-chat Observe is
idempotent, selection changes serialize with Send, live recovery updates, Always
allow retains the teammate's grant, and Clear resets local presentation.
Image omission is explicit; global connection management stays in settings.

### Computer control, skills and repeated work

Native Windows Computer Use has styled connection controls, an animated pointer
and owned popup-menu layering. Strict driver discovery and named pointer
sessions initialize together while ended existing sessions stay stopped.

The earlier merged ideas add offline skill fixtures, an executable handbook,
interactive/offline scaffolding, complete skill contribution CI, measured
startup timings, searchable cheat sheets, schedule templates and protected
operator runbooks. Custom roots are discovered consistently across desktop/chat.

See the [2.6.0 release notes](../../CHANGELOG.md#260---2026-10-14),
[setup guide](../guides/chatgpt-browser.md) and
[verification record](../chatgpt-browser-verification.md) for behavior and limits.

## 2.5.1 — 2026-10-09

### Browser reliability, evidence and desktop progress

- Automatic browser instructions precede decisions that advertise browser tools;
  an actual whole-body request receipt appears in the desktop header. The next
  turn/clear resets it. No router or memory migration is added.
- Mixed independent fills/clicks/selects preflight current targets and defer
  intermediate snapshots, preserving original refs. Replaced/blocked targets
  stop with accurate partial receipts and fresh controls; no automatic replay.
- Connected Chrome startup separates blank-tab creation from its first site
  navigation, using the observed native page ID. Ambiguous tabs, Stop and refused
  navigation do not replay; the change adds one native call and no model round.
- Markdown reads, bounded literal find/chunks, hidden DOM evidence and native
  control-state flags improve page interpretation. Actual node identity prevents
  same-label/cloned-ref retargeting. Original flight goals survive bounded history
  trimming, and route/date/results evidence is checked before completion claims.
- Live browser phases, per-scope state, takeover dialogs and throttled hidden
  previews make active work and uncertainty visible. Source dev profiles avoid
  installed-app cache contention, and shutdown releases the companion after drain.
- Experimental structured receipts, guarded Playwright sequences, explicitly
  selected uploads and bounded workspace downloads remain behind runtime V2.
  Browser focus, request projection, retained evidence and progress diagnostics
  remain independently opt-in, with no causal speed claim.

### Providers, terminal and release checks

- Provider errors distinguish quota/rate limits from authentication, paid/client
  restrictions, image support and upstream failure. Keyless Kilo discovery keeps
  eligible free routes, and vision support uses catalogue metadata.
- CLI help, `/commands`, subcommand completion and typo suggestions use a shared
  registry. Startup shows version/provider; Composio tier arguments are validated.
- Default tool rounds increase to 100 with the separate call/repeat/Stop guards
  retained. Failed Windows job termination is recorded without claiming exit.
- Main/lab native regression, actual HTTP/renderer receipts and release metadata
  checks accompany the repair. CI downloads locked Chromium before tests. Full
  source release notes are in [CHANGELOG.md](../../CHANGELOG.md#251---2026-10-09),
  with measured outcomes and known model/native-desktop limits in
  [browser findings](../browser-use-reference-findings.md).

## 2.5.0 — 2026-10-05

### Desktop workspace, companion and capture

- The main desktop and floating island share graphite surfaces, system type,
  mascot faces and action-driven motion. Responsive navigation keeps teammate
  selection and window controls available in smaller windows.
- The live island retains drafts, streams actual tool states and keeps four
  avatars in two columns. Scheduled jobs remain activities rather than teammates;
  long approval details scroll while decision buttons remain visible.
- Mascots anticipate and swallow dropped files, chew during extraction and react
  to actual reader outcomes. Chrome/Edge's separately loaded MV3 helper captures
  readable page text through paired loopback IPC and single-use drag tickets.
  Captures stay with their original teammate, retain drafts and never auto-send.
- Projects separate the overview, tasks and searchable context; notes expand on
  demand. Scheduling/settings show useful owner, next-run and actual job status.
  Failed saves retain text and startup controls retain confirmed state.
- Saved Markdown is memoized during streaming, idle/hidden animations stop work,
  and hard focus rectangles are removed across desktop and island controls.
- README and release/setup instructions are rewritten. Generated launch-film HTML
  is untracked with its local copy retained; logs, media and dumps are ignored.
- Root [release notes](../../CHANGELOG.md#250---2026-10-05) include the previously
  unreleased Composio work below. The installed release includes the companion's
  software attribution and unpacked browser helper.

### Composio Direct-MCP: approval tiers, tier controls, keyless sign-in — 2026-10-01

- MCP tool calls resolve a four-level approval tier (auto-allow, ask once, always
  ask, deny) instead of the old read-only-hint rule. A connection's `trusted` flag
  no longer skips the gate — that flag vets the server, not its actions, and it is
  what let a connected Gmail send mail with no prompt. Composio meta-tools are
  classified by the worst action they enclose: `COMPOSIO_MULTI_EXECUTE_TOOL`
  wrapping `GMAIL_SEND_EMAIL` asks, `COMPOSIO_SEARCH_TOOLS` does not. The
  resolution order is blocklist → explicit tool rule → per-app rule → locked app
  defaults → heuristic, and a heuristic can never reach deny. Overrides, a
  blocklist and allowed/asked/denied counters persist to `mcp-tiers.json`
  (`CONFIG_DIR`), deliberately separate from the MCP server records so the
  synthetic `composio` connection never makes `reconcile()` spawn a process that
  does not exist. `gmail` ships locked to *always ask*.
- `composio` gains `tiers`, `allow`, `always` and `deny`, and the management tool
  is refusal-guarded so auto-approve can never loosen protection. This closes the
  one real scheduled-job hole: a job holds the management tool and runs with
  `autoApprove: true`, so it could previously persist a lower tier that then
  applied to every later interactive session. A scheduled job still cannot reach
  `mcp__composio__*` at all — `JOB_TOOLS` contains no `mcp__*` entry, which
  `test/core/background-worker-policy.test.mjs` asserts.
- Keyless sign-in lands: discovery, dynamic client registration (public client,
  `token_endpoint_auth_method: none`), PKCE S256, a single-use `127.0.0.1`
  loopback callback validated against `state`, and a vault-only access token. The
  grant file carries no secret, and revoking drops the vaulted token and the
  metadata together. The RFC 8707 `resource` indicator is now sent on both the
  authorization and token requests — the MCP authorization spec requires it, and
  omitting it is the difference between a granted sign-in and a 400 at the token
  endpoint. The endpoint allowlist accepts the sibling `login.composio.dev` host
  that the live Composio metadata actually uses. Nothing needs to be hosted.
- `composio status` appends a deprecation notice naming the exact variable to
  replace, derived from `package.json` rather than written down, and worded so it
  never tells the user to run a switch the build does not offer yet.
- Evidence: `test/integrations/mcp-tiers.test.mjs`,
  `test/integrations/composio-deprecation.test.mjs`,
  `test/integrations/composio-oauth.test.mjs` (real stub authorization server over
  real HTTP, PKCE recomputed server-side) and new assertions in
  `test/core/background-worker-policy.test.mjs` and `test/desktop/desktop.test.mjs`
  (engine wiring, live local MCP mount over Bearer). Live Composio sign-in with a
  real account remains outstanding; discovery, DCR support, PKCE method and the
  resource requirement were checked against the real published metadata.
  Implementation ledger: [composio-direct-mcp-implementation.md](../plans/composio-direct-mcp-implementation.md).

### Plugins: real integration icons and a rebuilt browser vault — 2026-10-01

- Every Composio app row renders its real brand mark from the toolkit's logo URL
  (the catalog was already receiving it and dropping it). The curated marks and
  the monogram remain the offline/unknown fallback, so a row never shows an empty
  tile. Only the logo CDN is added to the renderer's `img-src`, and
  `pluginLogoUrl()` drops any logo that is not https on that host before it ever
  reaches an `<img src>`.
- **Saved sign-ins** is rebuilt as a first-class section of Plugins rather than a
  collapsed disclosure: a section head with a live count, a framed browser-vault
  card explaining that it is what the built-in browser and Chromium fill from, and
  rows showing the site, username, last-saved time and a Remove action, with
  loading, empty and error states. It loads on mount and refreshes on
  `secure-store-changed`.

### Scheduled task UI rework and thread scoping — 2026-10-01

- The jobs panel groups tasks by state (needs attention, running, upcoming,
  paused) with a summary line, count badge and stat tiles; run receipts read as
  plain status labels with relative times; the pill shows a live status dot. The
  scheduler surfaces use theme tokens instead of a green success color, and their
  motion is transform/opacity only and honours `prefers-reduced-motion`.
- Fixed: a scheduled task and its run result could appear in a different
  teammate's conversation. `App.tsx` passed unfiltered `state.jobs` to the panel
  and routine sheet while the chat pane received the thread-filtered set; both now
  receive the same thread-scoped jobs plus the thread id.
- The panel also no longer mirrors the task prompt (it stays editable in the
  routine sheet), and the "latest run" card was rewritten in plain language.

## 2.4.4 — 2026-09-30

### Teammate-written scheduled results — 2026-09-30

- The owning desktop teammate writes the final chat update from the completed
  worker result with a tool-free model call. A compact, collapsed run record
  keeps the raw details and browser proof available without replacing its reply.
- Delivery waits for a live chat turn and saves the model draft before acknowledging
  a run. Retrying after a provider failure or restart does not repeat browser work
  or create a second chat answer. The desktop app verifier covers two completed
  browser submissions, two teammate handoffs, and reload restoration.

### Scheduled task completion fixes — 2026-09-28

- Regular desktop tasks finish without token, active-time or fixed tool/search-count
  cutoffs. Usage accounting remains; Stop, real blockers and no-progress detection
  still work. Explicit limits are optional, and heartbeats retain bounded defaults.
- Watch-live tab selection is independent from the worker's target and refs.
  Navigation to other app pages leaves jobs running; completion proof follows
  the worker's page. Details and editing expose
  the actual task prompt, and last-successful-result context supports comparisons
  even after a failed run. See the [verification record](../plans/scheduled-job-completion-fixes.md).
- Malformed credential-field selections return fresh refs and schema guidance
  before vault access or filling, allowing the model to correct the call and
  continue. Packaged tests reproduce and recover this mistake on both login runs.

### Chat scheduling, secret protection and command palette — 2026-09-28

- Desktop models receive `schedule` directly, with active creation, identity-preserving
  updates, idempotency, lifecycle controls and structured task receipts. Compact chat
  cards open a thin upcoming list; advanced manual settings remain optional.
- New jobs browse autonomously in their own persistent Chromium profile. Existing
  scoped permissions remain intact. Fresh project context, idle heartbeat, quiet
  receipts and explicit MFA/foreground outcomes are supported. Mobile is unchanged.
- Worker browser schemas advertise isolated Chromium only. Missing login URLs bind
  the selected tab; saved credentials remain private even when password visibility
  changes. Generic unattended password fill/type cannot substitute guessed values.
- Both browser adapters preflight form targets. Validation failures return fresh
  refs before any write; uncertain partial writes stop without replay. Chrome custom
  toggles remain supported and dialog interruptions are reported as incomplete.
- Printed tool-call text receives one bounded native-tool correction. Repetition or
  exhausted tool loops cannot become successful job receipts. Owned Chromium cleanup
  shares one close across concurrent network-error and scheduler callbacks.
- Secrets are scrubbed from persisted/exported copies while live model input remains
  usable. Explicit save intent stores an OS-encrypted named value; ordinary pastes
  remain transient. Managed transcript, job state, daemon log, export and diagnostic
  artifacts migrate once. Detection limits and configuration exclusions are documented.
- Ctrl/Cmd+K searches commands, jobs and skill manifest contributions. Keyboard focus,
  async result readiness and normal job/skill execution paths are preserved.
- Local multi-step authentication, repeated expired-session runs, private vault fills,
  MFA, task cards and palette execution are exercised in the actual Windows app.
  Scripted model fixtures and real-provider results are reported separately in the
  [verification ledger](../plans/assistant-scheduling-security-implementation.md).

### Desktop scheduled browser jobs — 2026-09-28

- The Electron main process owns timezone-aware cron jobs, fresh serial workers
  and isolated Chromium profiles. Results and bounded proof receipts land in the
  owning teammate's chat; live chat and browser cancellation remain independent.
- Added the routine sheet, jobs pill, readonly model status tool, inline scoped
  approvals, saved-only login, optional daily budgets and bounded approval waits.
  New chat-created jobs use the autonomous policy described above; existing scoped
  jobs keep their permissions. Failures never retry the browser
  task automatically. Pending delivery can retry without repeating an action.
- Close/minimize hides to the tray; Show, Pause all and Quit are available there.
  Startup is opt-in. PID ownership and cooperative CLI takeover prevent two hosts
  from scheduling the same store concurrently.
- Per the user's backend decision, background jobs use isolated Chromium only.
  Redirect and Fetch/XHR interception precedes request dispatch, including popups
  and embedded frames. Foreground Chrome remains available. Mobile is unchanged.
- Development and packaged Windows round trips passed actual browser submissions,
  chat concurrency, approvals, live preview, tray/reload receipt delivery and
  relaunch ownership release. See the [evidence and limits](../plans/desktop-background-jobs-implementation.md).

### Model-directed credentials and Telegram progress — 2026-09-27

- Replaced detector-gated credential requests with explicit model calls. Login
  without fields opens the secure dialog and returns refs; `credential_fields`
  maps observed refs to private username/password slots, with optional
  `submit_ref`. The model handles sequential login screens, inspects the result
  and continues the task. No form or sign-out-name heuristic gates this flow.
- Transient credentials remain main-process only, scoped to thread/origin/tab/
  page, and clear on password use, Stop, turn end or expiry. Control type, node
  identity, origin and native GET guards still apply. IPC contract is now 7.
- Telegram desktop/CLI channels gained four-second typing heartbeats,
  five-second throttled tool labels, supported bot-ack reactions, current-turn
  image uploads with containment/size/cap checks, and `/cancel` during approvals.
  Incoming media gets an explicit deferred-support reply; voice remains intact.
- Real Telegram transport completed progress/reactions/file/cancellation checks;
  the engine/model decisions in verification are scripted. See the
  [implementation ledger](../plans/vault-model-selection-telegram-implementation.md).

### Public login forms and managed browser routing — 2026-09-27

- Fixed the practice site's JavaScript login controls being refused because they
  have no native `<form>` and use **Submit**. The smallest unique credential group
  is bound with its actual controls; replacement and origin checks still apply.
- Empty/refused navigations no longer claim success or show a white Ready frame.
  Deferred rendering is observed before the first snapshot, and an HTTP refusal
  persists through subsequent snapshot/read/preview calls.
- Desktop discovery, model schemas and execution use the built-in browser's
  Playwright or approved local Chrome backend. External browser MCP calls from old
  conversations cannot bypass it or switch the live panel to an external session.

### Packaged Chrome and secure browser sign-in — 2026-09-27

- Chrome's pinned MCP bridge is now a shipped production dependency, unpacked
  from ASAR for the packaged Node runtime. Electron-owned MCP children receive
  `ELECTRON_RUN_AS_NODE=1`; no Node/npm/npx installation or package cache is needed.
- Desktop Playwright `browser login` integrates a native themed Secure store
  card/dialog with asynchronous OS-encrypted, exact-origin credentials, optional
  saving and metadata-only management in Plugins. Passwords bypass model/chat
  state, logs and receipts, and are cleared at fill time.
- One submission and positive signed-in evidence resume the original task;
  wrong passwords/2FA require explicit Retry or takeover. Escape/Stop cancels
  pending prompts. GET credential submission, ambiguous/cross-origin/signup forms,
  Chrome vault access and channel/CLI vault access are rejected.
- Main-frame IPC gating, contract 6, compact browser schemas/guidance, focused
  regressions and a real packaged Windows verifier cover the changed paths.
  See the root [Unreleased entry](../../CHANGELOG.md) and
  [verification record](../browser-screenshot-findings.md) for details and limits.

## 2.4.3 — 2026-09-26

Browser automation, a live browser stage that follows the app appearance,
reliable cancellation and reconnection, filesystem security fixes, and faster
command/file/Markdown processing. Detailed changes and verification follow.

### Added

- A packaged desktop verifier exercises the actual executable and shipped
  modules with disposable settings, a local HTTP/SSE model fixture, appearance
  switching, browser submission, screenshot pixels, takeover, Stop, command
  stdin/EOF and the Chromium installer dry run. It downloads no dependencies.
- `browser fill_form` fills up to ten fields from one snapshot after checking
  their refs. A disposable browser verification script covers both backends,
  screenshots, Stop, reconnect, automatic selection, and preview refresh rate
  without downloading packages or using a personal browser profile.
- **Browser tools.** Ankita can open real pages, read text and snapshots, act on
  fresh element references, manage tabs, take screenshots, and run batches of up
  to ten steps. Browser tools load on demand through `find_tools`.
- **Two browser plugins.** Playwright Browser uses a separate Chromium profile;
  Chrome local connects through the pinned Chrome DevTools MCP server. Desktop
  setup supports Private Chrome, Debug port, and My session, with Chromium
  download progress, a background option, and a debug-port connection test.
  Both plugins start disabled and save their settings across restarts.
- **Live browser beside chat.** The stage shows tabs, URL, status, and the current
  page, with Stop and Take control. Playwright takeover supports clicking,
  typing, pasting, and scrolling through the preview. Chrome takeover happens
  in Chrome. Hand back or Esc resumes Playwright control;
  `Ctrl/Cmd+Shift+B` toggles the stage.
- **Browser site controls.** Each plugin has allowed and blocked domain lists.
  Browser navigation accepts HTTP/HTTPS; private hosts are blocked by default.
  The isolated browser also checks page-initiated navigation and resource hosts.
  Browser actions require approval, and tool-card previews redact entered text.
- Browser setup and verification documentation, including the
  [browser guide](../guides/browser-use.md), implementation plan, real Chrome
  and Playwright benchmark script, desktop UI verification script, and
  [security audit record](../guides/audit-verification.md).

### Changed

- Windows command creation, shell discovery and process-tree work run in a
  worker so slow native startup can no longer block the owner's event loop.
  PowerShell selection is preserved. Stdin/output use native acknowledgements
  and backpressure; input waits for launch readiness before its write deadline.
- Browser plugin cards now match the existing integration cards in a compact
  **By Ankita team** section. Settings open in a details dialog. Plugin cards,
  dialogs, and the browser stage follow the app's global appearance colors.
- The browser stage uses the app's restrained tab, address-bar, and footer
  styling. Opening it collapses the left sidebar and closes workspace review
  to give chat and the page more room.
- Visible browser previews target ten updates per second with one capture in
  flight. Chrome returns JPEG data directly through MCP, avoiding temporary
  screenshot files. Live frames update independently of chat; tab metadata and
  chat thumbnails refresh every two seconds. Hidden/lost-connection states poll less
  frequently. Actual refresh rate depends on screenshot latency.
- File inspection reuses a resident worker instead of starting one for every
  call. A local 30-call README sample measured a 3.37 ms warm median and
  5.64 ms p95 after 174 ms initial startup.
- Terminal Markdown redraws coalesce on a fixed 20 ms deadline. Syntax keyword
  and type Sets are reused, skill catalogs load once per turn, tool schemas are
  shared within each model round, and tool-call signatures are computed once.
  History trimming measures message/group costs incrementally and caches image
  costs instead of repeatedly measuring the entire conversation.
- Added the Playwright runtime dependency, pinned the Chrome MCP launch
  version, and raised the desktop IPC contract to 5 for browser events and
  recovered-message replacement.

### Fixed

- Windows command cleanup keeps the launcher referenced until every pending
  Stop acknowledgement settles. Native pipe closure can arrive first on fast
  machines; it no longer leaves cleanup promises unresolved or cancels the
  remaining command tests on the clean release runner.
- Recoverable browser errors no longer mark a healthy session disconnected or
  dump fresh snapshots, page code and raw call logs into the live sidebar.
  Page/action notices preserve preview refresh and Take control; only connection
  and startup failures prompt setup. Completed actions keep the last frame.
- An unexpected Windows launcher worker exit cleans up its identity-checked
  native process tree before reporting failure; changed or missing process
  identities are refused instead of killing an unrelated PID.
- Chrome typing no longer sends an unsupported snapshot argument. Keyboard
  presses focus the supplied element ref without clicking it, and refuse to
  send a key when that control cannot receive focus.
- Browser `auto` mode uses enabled-backend selection. Tool guidance requires
  exact opaque refs rather than invented selectors or labels. Invalid refs
  return a fresh snapshot without replaying the mutation; successful open and
  action results provide the next refs, avoiding redundant snapshot calls.
- Playwright snapshots include visible controls beyond hidden input lists,
  accessible labels and states, custom roles, open shadow roots, and child
  frames. Label queries reach controls beyond snapshot limits. Password values
  remain hidden. Re-rendered refs follow only a unique control in the original
  frame; ambiguous replacements fail safely. Form filling supports selects and
  checkboxes as well as text fields.
- Chrome binds refs to their tab, excludes static text from actionable refs,
  and uses snapshots included in native action and form-fill responses to
  reduce MCP round trips.
- Successful browser interactions reset prior browser-read repetition counts,
  allowing multi-step workflows to continue. Snapshot-only loops and existing
  tool/round limits still stop. Schema budgeting reserves the actual system
  prompt and user attachments so tool discovery does not crowd out the task.
- Browser screenshot receipts attach validated PNG pixels to the next model
  request through the existing user-image format, retaining text tool messages
  and original input attachments. Workspace, file, byte, signature, and image
  count limits apply. MCP shutdown now observes asynchronous process teardown
  failures rather than leaving an unhandled rejection; the older Chrome
  verification script handles the adapter's structured screenshot receipt.
- Disabling Chrome prevents further selection and routes the next page open to
  enabled Playwright. New sessions prefer Playwright when both plugins are
  enabled; an existing session keeps its enabled backend. Old tab IDs and
  element references cannot silently execute against a replacement browser.
- Chrome connects when a browser request needs it and makes one recovery attempt
  after losing its connection. Approval is remembered for the exact server
  command. Read recovery gets fresh references; clicks and form submissions
  are never automatically replayed.
- Composer Stop cancels active and queued browser calls, including calls paused
  for takeover or setup approval. Closing the stage stops the run and disconnects
  Chrome. Browser/MCP deadlines and transport-close rejection prevent lost
  connections from waiting indefinitely; cancelled turns avoid spurious errors.
- Preview captures share pending work, recover their ready state after an error,
  and avoid retaining stale error frames. Browser sessions close during app
  shutdown.
- Interrupted model streams retry the current model step up to twice, preserve
  completed tool results, discard incomplete tool requests, and replace
  unfinished text when recovered wording differs. Stop cancels recovery.
- Desktop replies use consistent Markdown guidance across models. The message
  view repairs common plain-text headings, bullet glyphs, tabular rows, and
  whole-answer Markdown fences while preserving code blocks and existing markup.
- Deferred MCP server activation uses namespaced IDs, preventing collisions
  with built-in tool names. Browser discovery loads the first-party browser
  capability and retains registry guidance for other missing capabilities.
- File tools enforce the workspace boundary for absolute and relative paths,
  including Git inventories. They reject traversal escapes, interior
  symlinks/junctions, Windows device aliases, and alternate data streams while
  supporting a junction at the workspace root. Delete/move refuse both the
  workspace and current-directory roots.
- Approved edits, whole-file writes, and patches retain the displayed plan and
  recheck arguments, workspace identity, file identity, permissions, and bytes.
  Files changed during approval require a new approval. Atomic writes preserve
  permissions and use exclusive, unpredictable staging files with no direct-write
  fallback, closing the temporary-file symlink escape.
- Empty approval previews no longer bypass required confirmation.
  `mcp_manage` declares its approval policy by action. Auto-approval and
  confirmation results require explicit boolean `true`, including daemon gates;
  auto-approval remains an opt-in and still prepares file/process snapshots.
- Approval fallback and MCP diagnostics redact recognizable credentials plus
  secrets from environment variables, config files, server settings, and headers.
  Stderr buffering prevents split-chunk leaks; ordinary command descriptions
  remain readable.
- MCP stdout is capped at 16 MiB per message, including unterminated frames.
  Oversize closes the transport and rejects outstanding calls. Stderr lines are
  capped at 16 KiB and discarded through their newline when oversized.
  Split UTF-8 is decoded correctly.
- A filesystem worker watchdog terminates pathological regex searches or
  cancelled inspections, then serves queued healthy reads on a replacement.
  Inspection admission is bounded, and the worker shuts down explicitly with
  the CLI.
- Renderer finish flushes pending text, cancels redraw timers, removes resize
  listeners, and is idempotent. CLI stream failure and replacement paths finish
  the renderer. History trimming preserves input attachment objects, and
  optional recall warm-up failures cannot become unhandled rejections.
- Daemon SIGINT uses the daemon shutdown path, wakes tick sleep, settles queued
  permits, denies pending approvals, and drains active turns and alert
  composition. Queued work does not start after Stop.
- Failed alert enqueue retains one prepared message for delivery retries without
  repeating the LLM call. New watch changes coalesce from the earliest baseline
  to the latest reading; the pending backlog caps at 100 distinct changes and
  logs displacement of its oldest entry.
- Voice payload reads, writes, and cleanup use asynchronous I/O, including
  daemon audio staging. Stop/abort during a write cannot start delayed playback
  or transcription; playback removes its abort listener after exit.
- The full test command runs serially to avoid Windows process and MCP test
  timeouts caused by parallel execution.

### Verification

- The clean GitHub Windows release run passed **691 tests, 0 failed, 0 cancelled,
  23 skipped (714 total)**; optional Chromium/Python coverage ran locally instead.
  All four published release assets were downloaded and their SHA-256 digests
  checked. The installer's SHA-512, size and version match the update manifest.
- Release preflight on 2.4.3: **713 passed, 0 failed, 1 skipped (714 total)**,
  desktop production build and rendered sidebar round trip passed. The CLI's
  declared Node minimum now matches Playwright's Node 20 requirement; desktop
  development requires Node 22.12+ for the Electron build dependencies.
- Browser continuation: both real backends completed form, advanced controls,
  screenshot, Stop, reconnect and disabled-Chrome fallback checks. Real stale-ref
  recovery keeps the live pane usable without displaying snapshot/code text.
  The packaged executable passed appearance, eight HTTP/SSE model rounds,
  browser submission, screenshot pixels, takeover, Stop, command stdin/EOF,
  launcher crash cleanup and Chromium installer dry run. Chrome used cached MCP
  **1.8.0**; configured **1.10.1**, real downloads, personal attachment and live
  provider/site completion remain untested. Traces and coverage are recorded in
  [browser findings](../browser-screenshot-findings.md).
- Latest full gate: **713 passed, 0 failed, 1 skipped (714 total)**. The
  previous command startup/output failures now pass without weaker deadlines.
  Desktop TypeScript checking and production build passed;
  `git diff --check` and new browser-file whitespace checks passed.
- Earlier security implementation verification: **660 tests passed, zero failed, one
  expected Windows skip** for POSIX executable permissions. Desktop TypeScript
  checking and the Vite production build passed, as did `git diff --check`.
  Regression tests cover workspace escapes, approval races, stuck workers,
  credential redaction, stream recovery, browser cancellation, rendering,
  daemon shutdown, alert retries, and audio staging.
- The review's reported voice-default, provider-config, and web-fetch failures
  did not reproduce: their 62 tests passed without changing expected behavior.

### Known limits

- Website challenges and rejected navigation can still prevent a task. The
  supplied Air India booking URL failed with HTTP/2 in background Chromium and
  returned 404 in visible Chromium; the sidebar now reports a short page notice.
- Live Chrome verification used cached MCP 1.8.0 rather than configured 1.10.1.
  Personal-session permission dialogs, real Chromium downloads, non-Windows
  packaged builds and live model/vision-provider completion remain uncovered.
- Closed shadow roots, rare cross-origin frame changes and some Chrome widget
  operations remain limited. Failed mutations are never automatically replayed,
  and partial form fills require inspection before continuing.

## 2.4.2 — 2026-09-25

### Added

- **Skill controls in Plugins.** The Skills section lists installed workflows,
  shows their instructions, and lets users enable or disable them. The choice
  persists, updates existing desktop chats, and governs the agent's skill
  catalogue and tool access.

### Fixed

- Packaged desktop builds include the built-in skill files, so chats can load
  the same workflows shown in the interface.
- Checklists stay visible between turns and after a chat is reopened, with
  their status available to the agent as it finishes a task.

### Changed

- Source, tools, tests, scripts, and documentation now have focused directories.
  Imports, build paths, and release automation follow the new layout.

## 2.4.1 — 2026-09-24

### Fixed

- **Image previews through workspace aliases.** A Windows junction could give
  the same workspace a different path spelling and cause a valid generated
  image to be rejected. The preview accepts paths under either spelling and
  still checks the resolved file against the canonical workspace directory.
- **Windows release gate.** Git test fixtures now fix their own line-ending
  setting instead of inheriting the runner's global configuration. Tests are a
  required release step, so failures stop publication.

## 2.4.0 — 2026-09-24

### Added

- **Kilo starter model.** On a genuinely fresh desktop install, Ankita saves
  Kilo as the provider and selects `poolside/laguna-s-2.1:free`. The model
  advertises tool support and needs no key; free access remains subject to
  provider availability and rate limits. Existing teammate data, saved desktop
  settings, and explicit provider settings prevent automatic migration.
- **Conversation plan at the input.** Successful `write_todos` calls drive a
  compact, expandable checklist above the composer. The row shows completion
  count and active step, updates live, and reconstructs from saved thread
  messages. New user turns clear stale plans until the agent updates them.

### Changed

- **Bounded file inspection.** Search and glob use Git's tracked/unignored file
  inventory where available, skip generated folders, and report incomplete
  results when a file, depth, byte, or time budget is reached. Blocking file
  inspection runs in a cancellable worker so the app can still respond.

### Fixed

- **The agent loop stops itself now.** A request could run up to 100 consecutive
  tool rounds, and the only thing that ended a turn was the model deciding it was
  finished; running out of rounds ended the request with the literal string
  `(stopped: too many tool calls in a row)` written into the conversation. The
  loop is bounded by `MAX_TOOL_STEPS` (default 24, clamped 1-200, so it stays
  configurable but never unlimited), and it stops early when one call repeats with
  identical arguments in three separate rounds - the shape of a model asking a
  question it already has the answer to. Repetition is counted once per round so
  three identical parallel reads remain a batch. When either limit trips, the
  model gets one last tools-free turn to say what it completed, what is uncertain
  and what the next step is; if even that call fails the turn still returns honest
  text naming what it ran and why it stopped. The system prompt carries the
  matching policy - answer once you have enough instead of researching on, and do
  not wander into state the request never asked about.
- **Project state is safer.** Duplicate open tasks are rejected, todo history is
  retained until the limit is reached, and malformed or conflicting stored
  project data is not overwritten by later writes. Stored notes are labelled
  as records rather than proof of current production state.
- **Windows command cancellation.** If the command root has already exited,
  descendant cleanup still runs; if `taskkill /T` fails, the fallback runs.

## 2.3.0 — 2026-09-24

### Added

- **Attachments in the composer.** The `+` button in the message box now
  attaches files and images (click, drag-and-drop, or paste). Uploaded images
  are normalized/compressed, budgeted by estimated vision tokens rather than
  raw upload bytes, and preserved through history trimming. Text and code files
  are folded into the prompt as labelled blocks the model can read. Up to 8
  files per message, 10 MB per image and 200 KB per text file, with unsupported
  or binary files refused before they reach the model. Attachments appear as
  chips on the sent message.
- **Documents and scans are read properly (Phase 1).** PDF/DOCX/XLSX/PPTX
  attach as extracted text. PDF parsing was rebuilt: every stream is inflated
  before operator scanning, hex-encoded strings and UTF-16 (BE/LE) literals are
  decoded, stream bodies are scanned with a byte-preserving reader so high bytes
  survive, and binary image/object streams are excluded. Raw PDF source is no
  longer used as fallback text. A prose-quality check and coverage heuristic
  detect scans and decoded noise (almost no genuine text layer). A scanned or
  otherwise unreadable PDF is rasterized in the main process via a hidden
  `BrowserWindow` (`renderPdfPages`) and its pages are sent as compressed JPEG
  `image_url` parts for a vision model; on-demand OCR (Tesseract, lazy CDN load)
  is the fallback when pages cannot be read. Page images are charged by estimated
  vision tokens (reserved before the text is clipped); when pages do not all fit,
  the leading pages are retained with an explicit omission note. `trimMessages`
  drops `image_url` parts before throwing a context-budget error.
- **Image tools.** Three separate capabilities, loadable on demand:
  `image_generate` (OpenAI-compatible `/images/generations`, saved to
  `generated-images/`), `unsplash_search`, and `pixabay_search`, plus
  `image_download` to save a chosen stock result into `downloaded-images/`.
  Generated and downloaded images preview inline in the desktop app and appear
  in Work review → Artifacts. Configure under **Settings → Images** or with
  `IMAGE_API_BASE`, `IMAGE_API_KEY`, `IMAGE_MODEL`, `UNSPLASH_ACCESS_KEY`,
  `PIXABAY_API_KEY`. Both output folders are git-ignored.
- **First-launch profile setup.** Once the provider connects, the app asks for
  a display name and timezone in a skippable dialog (name pre-filled from
  config, timezone auto-detected with IANA suggestions). The name reaches the
  system prompt, the timezone reaches journaling/quiet hours/routines, and both
  are editable afterwards in a new **Settings → Profile** tab. App-saved values
  override env config and propagate to live agents without reconnecting;
  invalid timezones are rejected with an actionable error.

### Fixed

- **MCP servers configured with a full shim path now start.** A command like
  `C:\Program Files\nodejs\npx.cmd` is matched by basename, so `resolveLaunch`
  and the candidate builder rewrite it to `node` + npm's `npx-cli.js` (or the
  cached package entry) with no shell and no console window, instead of
  reporting an unspawnable batch shim. The same basename matching covers full
  paths to `uv`/`uvx`, which keep their configured command when uncached.
- **Uploaded images are no longer silently removed before the model sees them.**
  History and attachment budgets previously measured image data URLs as raw
  text, so a normal screenshot could be dropped while leaving only “whats
  this.” Images are now normalized, measured as estimated vision tokens, and
  retained when those tokens fit.
- **Console windows no longer flash on launch.** Windows MCP servers were
  started through `npx` (which uses npm's spawner → `cmd.exe`) or `uvx` (a
  console app), each opening a visible console beside the app. `npx` packages
  now run their cached entry script with `node`, and `uvx` packages run their
  module through the same venv's windowless `pythonw.exe` — no shell, no
  console, stdio intact. Verified end-to-end against the real servers.
- **Chat no longer scrolls you back up.** Follow-the-bottom was decided from
  React state that a streaming delta could read stale, and the scroll container
  had global `scroll-behavior: smooth`, so every token started a new animated
  scroll. The decision is now a ref read synchronously in a layout effect, and
  only the explicit "Latest" jump animates — reading history is never
  interrupted.
- **Inline image previews render, including paths with spaces.** An assistant's
  absolute Windows path was being parsed as a web URL. Markdown images now
  resolve workspace paths safely through the confined `readGeneratedImage` IPC,
  encode spaces, and accept both absolute and relative paths.
- **Settings saves survive a version-mismatched build.** An unknown settings key
  is ignored instead of failing the whole save.

## 2.2.0 — 2026-09-23

### Added

- **Telegram channels** (Settings → Channels): route chat messages to a
  teammate, share its thread and history, answer tool approvals in chat, and
  transcribe or speak replies.
- **Version mismatch guard.** The window and background service exchange a build
  version and IPC contract on startup; a mismatch shows an "out of sync" notice
  with one-click restart instead of failing piecemeal.
- **Update resilience.** A stalled download reports its last percentage with an
  Open release link.

## 2.1.1 — 2026-09-23

### Fixed

- The Model settings tab no longer sends `contextWindow` / `maxTokens` to a
  backend that does not advertise them.

## 2.1.0 — 2026-09-23

### Added

- **Context-aware tool budget** — loaded tool groups ship whole while they fit
  and are dropped whole when they do not.
- **Context window / max output tokens** settings for endpoints that report no
  window.

## 2.0.0 — 2026-09-23

### Added

- Desktop app: teammates, projects, work review, plugins, and self-updating
  Windows builds.
- Composio plugins and developer tooling.