# CoS source re-check and backend choice

The goal remains: type in ANKITA, deliver that message to ChatGPT, show its reply and real
tool activity in ANKITA, and reuse existing MCP connections. The user reports CoS Core
and its tunnel are already configured. No new connection or account setup is assumed.

## What the source actually does

Latest source recheck: `7202f511aa41aa3ed1e12e70c6f2153f65cc7ec2` (2026-11-27; original adapter pin
remains `34f4b73cc242b63acd4be5ba4e4fb74a5cdb99e5`). No upstream package or binary was run.

- Browser scripts deliver messages and record replies. Native Core/optional Desktop/Plugins
  MCP connectors execute tools; these are separate channels.
- `selectModelSettings` returns immediately when both model and effort are absent. The
  authenticated control API sends with `model:null` and `reasoningEffort:null`. A model
  catalog is optional when keeping the existing ChatGPT selection.
- CoS can use external Chrome or its optional built-in Electron browser. External Chrome
  can start minimized; the built-in browser creates hidden windows and reveals them as needed.
- The local control API has authenticated message submission, outbox/delivery receipts,
  session events and queued-input cancellation. Latest upstream also adds event streaming.
  Cancellation is narrower than stopping an already-running ChatGPT generation.

Sources: [model selection](https://github.com/totec448-spec/chat-on-steroids/blob/9b6d104e958c3b130bf25a92f7b29baa1b422a25/extension/chatgpt-dom.js#L3081),
[control actions](https://github.com/totec448-spec/chat-on-steroids/blob/9b6d104e958c3b130bf25a92f7b29baa1b422a25/src/main/control-actions.ts),
[API contract](https://github.com/totec448-spec/chat-on-steroids/blob/9b6d104e958c3b130bf25a92f7b29baa1b422a25/src/shared/control-api.ts),
[setup](https://github.com/totec448-spec/chat-on-steroids/blob/9b6d104e958c3b130bf25a92f7b29baa1b422a25/docs/setup.md).

## Observed local state

Installed CoS is **2.1.34**, configured for its **cos** built-in browser. The local control
API and its action switch are disabled, there is no control endpoint, and no CoS/tunnel
process was running during inspection. No settings, secret or browser profile was changed.
Saved Core/tunnel setup is user-reported; its current live connectivity is not yet checked.
Later user-provided setup screenshots show a connected CoS tunnel and a masked stored key,
using the OpenAI Secure MCP Tunnel setup. This supersedes the earlier no-running-process
snapshot as user-supplied context; it is not an ANKITA native tool-call proof. The screenshots
also show a pending CoS update, not evidence that the installed version was updated.

## Two valid routes

**Reuse the existing CoS backend — development alternative.** ANKITA becomes
the interface for CoS's local send/receipt/event API. CoS remains running in the background
and owns the browser, Core connection and tool execution. Bind one explicit CoS session and
approved project; discover supported routes from the installed service instead of assuming
the latest streaming feature. Keep local API credentials out of messages and logs. Verify
queued cancellation separately from actual generation Stop before advertising full Stop.
This reuses more existing code and setup, but browser-mode tools follow CoS's permissions.

**Keep ANKITA's own browser/tool backend — selected for the startup product.** Continue the approved focused companion plus
shared ANKITA ToolHost gateway. The current-model path no longer requires catalog discovery.
It retains ANKITA's tool policy and pointer ownership, but needs its own supported native
MCP connection or deliberate retargeting of an existing connector. Do not run two tunnel
clients on the same tunnel ID: CoS documents calls reaching the wrong connector that way.

The user delegated this decision and clarified that ANKITA will ship as an EXE for startup
customers. Select the standalone ANKITA route: one installer bundles reusable MIT CoS
browser delivery/receipt/MCP components, while ANKITA owns workspace policy, tool execution
and pointer sessions. Users do not need a separate CoS installation. The existing CoS Core
setup is a development reference, not a runtime dependency. Reuse complete components where
their contracts fit, preserving licenses and removing unused CoS-specific owners instead
of maintaining two competing runtimes. Native account connection permissions remain a
separate requirement. No CoS control API adapter/settings change is part of this decision.
ANKITA's design prefers the supported Secure MCP Tunnel setup shown in these screenshots.
The temporary public HTTPS proof validated ANKITA's gateway discovery but account setup
rejected its settings. The active proof now uses ANKITA's separate Secure MCP Tunnel and
installed native MCP app. Transport polling succeeds; its first actual `read_file` reached
ANKITA but exact request ownership remained unavailable. The focused fork now includes
CoS's bounded response-stream request identity reader from `extension/usage.js`, with its
source hash recorded. This reuses metadata parsing without CoS recording/quota/app owners,
new private API requests or a CoS runtime dependency. The subsequent actual hosted request
joined one stream ID with zero React IDs, executed `read_file`, and matched the unique local
proof bytes. Safe trace: `native-request-ownership exactJoin:true,elapsedMs:0`, then
`hostedNativeMcp:attributed-file-bytes-matched`. The native feasibility gate has passed;
desktop delivery, permitted actions, Stop and packaged workflow remain separate work.

## Recheck 2026-11-27: workers, streaming, and image markers

The user's correction is confirmed: CoS workers are separate ChatGPT conversations, not
ChatGPT API calls. The MCP `agents` spawn action admits worker records, then publishes worker
bootstraps; the bridge opens a fresh chat and places the task brief in its first message.
The current source is at [`7202f511`](https://github.com/totec448-spec/chat-on-steroids/tree/7202f511aa41aa3ed1e12e70c6f2153f65cc7ec2),
with the worker bootstrap in [`agents.ts`](https://github.com/totec448-spec/chat-on-steroids/blob/7202f511aa41aa3ed1e12e70c6f2153f65cc7ec2/src/main/agents.ts#L2140)
and the first-message worker brief in [`bridge.ts`](https://github.com/totec448-spec/chat-on-steroids/blob/7202f511aa41aa3ed1e12e70c6f2153f65cc7ec2/src/main/bridge.ts#L12736).

ANKITA admits one blocking ChatGPT Browser worker at a time in either its built-in window or the
paired Chrome companion. Both paths open a fresh chat, send the worker preset and complete task
brief as the first message, temporarily give that tab a distinct binding epoch under the existing
gateway lease, and restore the parent's exact binding after the worker finishes. In Chrome, the
host includes a worker-only target URL in the authenticated companion poll; the extension opens
that tab without binding it itself, reports its tab identity, and the host admits only the exact
registered opening. The bridge preserves the parent's request-owner records while the worker is
active. Each worker gets a per-binding ToolHost and the existing preset filters; worker MCP calls
must still pass exact observed request ownership, approval and tool-tier checks. The child cannot
delegate recursively. Background workers are not advertised because the parent must receive its
tool result before it can continue.

Focused verification passed 59/59 tests across the desktop browser manager and external companion
bridge. The Chrome round-trip fixture ran the manager against a real in-process bridge while a
companion poll loop opened/reported the target, admitted the worker, completed its response, and
restored the parent tab. A separate companion test confirms the extension does not call ordinary
`bind` for the worker target. `npm run desktop:build` passed TypeScript and Vite (423 modules).
This is fixture-driven coverage: a signed-in user's installed Chrome session and extension reload
were not exercised here.

The public-answer stream is already wired in this checkout: the companion projects only
`final_answer` messages, emits bounded partial progress, and the desktop forwards that text as
`assistant-delta`. The combined 93/93 focused test run includes the browser-send and desktop
browser suites. These tests verify the source path; an installed desktop build and live user
account were not exercised.

ChatGPT's `image_group` marker contains a search instruction, not image bytes or image links.
Assistant Markdown formatting replaces it with a short explanation while leaving real Markdown
image links and code examples untouched. A later pasted sports reply showed that the real format
wraps image directives, citations, and source labels in private-use markers. The renderer now
removes internal citation IDs, keeps visible source labels, and sanitizes those markers while the
answer streams. A search directive still cannot display a photo by itself; the reply must include
an actual image link or file.

That reply also showed that the `ANKITA Plugins` MCP surface filtered out all local tools, including
the ChatGPT worker launcher. The first follow-up added `delegate_task` when a ready ChatGPT Browser
owner installed the host callback. The later full-tools connection is documented below. Running
the formatter on the exact pasted reply yielded zero private-use markers, citation IDs, or
image-group directives; it kept the visible `NDTV sports coverage` source label. It also confirmed
that the pasted reply has zero Markdown image links, so it contains no photo to display. The
follow-up desktop TypeScript and Vite build passed (423 modules). A signed-in Chrome session was
not available for that follow-up.

The local Windows packaging check then ran `npm run desktop:pack`. Native tunnel resources matched their cached checksums, and TypeScript/Vite again built all 423 modules. `electron-builder` stopped with `ENOSPC: no space left on device`; Windows reported 0 GB free afterward. No installer or release was produced. A direct ANKITA Desktop window inspection also failed because its tunnel client had not been seen for over 300 seconds. Therefore the packaged app and signed-in Chrome flow still need a live check after disk space and the desktop tunnel are restored.

## Follow-up 2026-11-27: worker controls and current verification

Opening the installed ANKITA app exposed a prior Explore worker failure. Its tool receipt was `subagent_control({"action":"list"})`, which returned `sub-agent controls are unavailable in this execution context.` The ChatGPT child supports progress messages to its parent only, but it had been shown the broader list/send/wait/cancel schema. The source now narrows that child's schema to `send` with `subagent_id="parent"` and a required message; an unexpected list request gets the parent-only explanation instead of the missing-context error.

The browser-manager, Chrome-companion, tool-host, answer-rendering, native ownership, and connection-settings suites pass **100/100** after the worker fix and full-tools change. `npm run desktop:build` passes TypeScript and Vite with 423 modules. Formatting the exact pasted sports reply reports no private markers, citation IDs, or `image_group` text; it contains zero Markdown image links and keeps the visible `NDTV sports coverage` label. This correctly renders no photo because the reply contained a search directive but no image link.

The live Chrome connector remains unavailable: `ankita_desktop_browser` still reports that its tunnel client has not checked in for more than 300 seconds, including after opening the installed app. The computer inventory can see the user's Chrome profile, but it contains no ChatGPT tab, so a signed-in Chrome send/worker round trip is not verified. The built source and fixture-backed Chrome handoff are verified; the installed package still needs rebuilding after disk space and the tunnel are restored.

## Follow-up 2026-11-27: full Plugins surface

The user selected **all tools through Plugins**. On a live, owned ChatGPT Browser binding, `ANKITA Plugins` now publishes the admitted local tool catalog, desktop browser/phone controls, connected MCP tools, and `delegate_task`. It also exposes global connection management on that explicit full-tools surface. Other surfaces retain their existing boundaries when the owner flag is absent. Computer calls still pass the host's pointer preparation; workspace checks, `allowedTools`, read-only rules, tool tiers, and approval handling still apply. The parent does not receive `subagent_control` without a host callback, and a child still receives only its selected preset plus parent-only progress messaging.

The managed browser remains exposed through ANKITA's browser tool; raw browser MCP calls stay filtered to prevent a second route around the managed owner. Focused verification covers full catalog publication, local workspace reads and escape refusal, computer pointer preparation, the parent-only child schema, fresh-chat delegation, Chrome bridge handoff, and UI settings. The combined run passed **100/100**, and the desktop TypeScript/Vite build passed with 423 modules.

The source Electron end-to-end fixture also passed: `node scripts/verify-chatgpt-browser.mjs` exited 0 with `actualElectron:true`, `desktopReplyMatched:true`, `attachmentAccepted:true`, `crashResumeWithoutReplay:true`, `resumedReplyImportedOnce:true`, `nativeStopConfirmed:true`, `appErrors:[]`, and `rendererErrors:[]`. It exercises the real app against an isolated local ChatGPT DOM fixture. It is not the user's signed-in Chrome or a packaged app (`hostedChatGpt:false`, `packagedApplication:false`). The captured Plugins settings view is clean and labels that route **All tools**.
