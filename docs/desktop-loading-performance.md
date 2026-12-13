# Desktop loading, caching and startup performance — 2026-12-13

Status: implemented on `ankita` (loading skeletons, renderer cache, main-process
caches, staged initialize, bundle split, IPC guards). Verification below; gaps
listed at the end.

## What changed

1. **Skeletons everywhere.** `Skeleton.tsx` + `skeleton.css` provide blocks and
   surface presets built on the real layout classes. Today, Plugins (all five
   sections), Sidebar boot, Projects, thread loading and settings rows render
   shaped placeholders instead of bare text. Tri-state rule: `null` = loading,
   `[]` = empty, error keeps its branch. Memory section is inside the loading
   gate, so "No personal memories saved yet" can no longer appear while loading.
2. **Renderer cache.** `lib/resource-cache.ts` (plain TS): TTL + in-flight
   dedupe + generation counters; a response that started before an invalidation
   never commits. `useCachedResource` paints the cached value, always
   revalidates on mount, and refreshes on engine-event invalidation
   (`cache-keys.ts` maps 20 event names). Today uses the hook; Plugins seeds
   from cache with a parallel catalog fetch; bootstrap paints the sidebar from
   `localStorage['ankita.bootstrap']` (contract-checked, 7-day cap).
3. **Main-process caches.** `file-cache.mjs` (mtime:size signatures, negative
   TTL 2 s, counters). Teammates, project views, saved threads, routine
   receipts, task list and package.json are cached; the scheduler has one
   receipt index instead of a rescan per job; Composio overview/catalog have
   TTL + single-flight (15 s / 5 min) with `pluginsRefresh` forcing a refetch.
4. **Staged initialize.** `engine.initLocal()` does local disk work only; the
   `initialize` IPC returns from it, then the provider handshake continues in
   `initProvider()` and announces `settings-updated`/`status`. Last good
   provider/model list persists in `provider-cache.json` beside desktop
   settings. `engine.init()` still waits for the provider, so actions and
   tests keep their contract.
5. **Bundle split.** `chunk-groups.ts` (react / markdown / vendor manual
   chunks) + lazy SettingsDialog, PluginsPage, ProjectsPage, VoicePanel and the
   markdown renderer. Today and chat stay eager.
6. **Security.** Legacy `AUTO_APPROVE` env/config path retired; the session
   grant routes through `effectiveMode()`. IPC sender guard
   (`ipc-guard.mjs`) on all six channels. Findings record:
   `docs/security-findings.md`.

## Evidence

Bench `scripts/bench/bench-desktop-paths.mjs` (156 tasks, 63 receipts,
1.48 MB jobs file, stub fetch; median of 7):

| Path | Legacy | Cached | Speedup |
|---|---|---|---|
| assistantToday | 848 ms | 17 ms | 48.6x |
| loadThread x10 | 164 ms | 46 ms | 3.5x |
| pendingDeliveries | 164 ms | 0.16 ms | 1029x |
| listTeammates | 1.6 ms | 0.09 ms | 18x |
| pluginsOverview (stub fetch) | 6.0 ms | 1.4 ms | 4.3x |

Renderer build: eager JS went from ~840 KB (main 351 + react-dom vendor 294 +
markdown 160, all preloaded) to ~414 KB (main 187 + react 223 + vendor 3);
markdown (154 KB), SettingsDialog (101 KB), PluginsPage (57 KB),
ProjectsPage (17 KB) and VoicePanel (13 KB) are now lazy chunks.

Tests added: skeleton-ui (Playwright, deferred invoke, 320/390/1280
screenshots), resource-cache, cache-keys, chunk-groups, ipc-guard,
file-cache, thread-cache, pending-deliveries-index, plugins-cache,
desktop-provider-staging, auto-approve-retired. Existing assistant-ui,
desktop-startup and the permission suites pass.

## Uncovered / pre-existing

- Pre-existing failures on this machine (verified on a clean HEAD worktree):
  `desktop-projects` 1/3 ("assign real workspace paths..."),
  `desktop.test` 3/9 (projectless workspace folder, streamed turn,
  trimmed checklist), `computer-use` 2 (shutdown discovery, native computer
  authorization), `personality` 1 ("never displaces a discovered tool"),
  and the known phone-pairing 409 class. Not caused by this work; see project
  memory.
- Test-harness migrations made during verification: the skill-workflow bench
  and `assistant-browser-tasks` used the retired `config.autoApprove` shortcut
  for approvals; they now use the session grants the app actually records
  (`ctx.autoApprove` and `engine.browserAutomaticThreads`). The receipt index
  test still passes unchanged; the job-templates retry test caught that the
  first receipt index only watched the directory timestamp — it now watches
  each receipt file's `mtimeMs:size`.
- Flaky under parallel load on this machine: alerts cooldown, proactive
  same-tick state bookkeeping, `chatgpt-browser` EPERM renames / slow bridge
  polling. All pass standalone.
- Real desktop app was not launched interactively in this session; renderer
  evidence is the Playwright harness, screenshots at 320/390/1280, and the
  shipped-dist CSP startup test.
- The full `npm test` (browser tier) is not run here; targeted suites plus a
  serial unit sweep cover the change.
