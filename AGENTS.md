# AGENTS.md — Operating Rules for Coding Agents in This Repo

> Read this file before any task. These rules override default habits. If a rule
> blocks the request, say so plainly and name the blocker instead of guessing.

## 1. No Hardcoding — Ever

1. **No hardcoded values.** No magic strings, paths, ports, timeouts, versions,
   URLs, model names, or environment assumptions inline. Hoist them to named
   constants, config, or parameters with a comment stating the unit and why.
2. **No hardcoded environment.** Never assume OS, shell, username, home dir,
   workspace path, line endings, or installed software. Detect (`process.platform`,
   `CONFIG_DIR`, feature probes) or ask.
3. **No hardcoded test fixtures as production truth.** Temp dirs, stub servers,
   fake ports, and example URLs stay inside tests/scripts. Production code must
   work from config + runtime discovery.
4. **No copy-pasted literals across files.** The second occurrence becomes a shared
   constant or helper. Duplicated error strings, regexes, and timeout values are
   bugs waiting to diverge.
5. **Review gate:** before finishing, grep your own diff for literals you
   introduced. Every literal must justify why it is not a constant.

## 2. Verify Always — At the End of Every Task Implementation

1. **Nothing is done until it is executed.** After implementing, run the relevant
   suite (`node --test <file>`) plus a live round trip of the changed path. A
   passing typecheck or a confident re-read is not verification.
2. **Run only what is needed.** Never run the full suite or a whole directory by
   default. Run the specific test file(s) covering what you changed, plus a
   typecheck. Only run broader suites when the change is critical/shared
   (core, IPC contract, security, packaging) or the user asks. State what you ran
   and why it was enough.
3. **Reproduce-then-fix discipline.** For bugs: first reproduce live and capture
   the trace, then fix, then re-run the same repro and show the before/after.
4. **Cover both backends/branches you touched.** If Playwright and Chrome share a
   contract, exercise both (real run where possible, stub-driven where not) and
   state which was which.
5. **New behavior gets a new test.** Every fix ships with a regression test that
   fails without the fix. Update existing assertions instead of leaving them stale.
6. **Evidence before claims.** Quote exact outputs, counts (`32/32`), and file
   paths with line numbers. Never write "verified" without the trace that proves it.
7. **Record it.** Update the relevant doc (e.g. `docs/browser-screenshot-findings.md`
   finding status) with what changed, what verified it, and what remains uncovered.
8. **Know what the suite costs, and don't guess at speedups.** Measured on this
   repo: the full `npm test` is about 17 minutes, of which roughly 9.5 is the 37
   Playwright files and 8 is the 197 unit files. Three unit files carry over six
   minutes alone (`browser-tool-protocol` ~168 s, `browser-flight-workflow`
   ~112 s, `voice-cli` ~98 s — the latter spawns a real CLI per test).
   - Use the tiers in `scripts/test-tier.mjs` instead of waiting on the full run
     every time: `npm run test:changed` while iterating, `npm run test:unit` or
     `npm run test:browser` before pushing, `npm test` before a PR.
   - **Do not assume parallelism is free.** Raising `--test-concurrency` was
     measured: unit files roughly halved, but a healthy test failed, and parallel
     Playwright files failed 4 of 8 with `WebSocket closed without opened`. Two
     Vite servers in one process race on the shared cache and HMR socket, and
     many test files assign the global `process.env.CONFIG_DIR` at import, so
     batching them makes them fight over one directory. Browser files stay
     serial by design; a faster-looking suite that fails healthy tests is worse
     than a slow honest one.
   - **A prompt/catalogue change is a context-budget change.** Adding the `apps`
     tool family grew the system prompt by 65 bytes and pushed a borderline
     worker test past its budget, so it failed with "schema exceeds the context
     budget" instead of the protocol error it asserts. Any suite that sits a few
     hundred bytes from its limit will flip when the catalogue grows; give those
     tests explicit headroom rather than letting an unrelated change turn them red.


## 3. Confidence Out of 100 — Always

1. **End every implementation report with `Confidence: X/100`** — no exceptions,
   even for trivial changes (trivial = 95+ with one line of justification).
2. **Show the ledger.** Points added and subtracted, each tied to a concrete fact:
   `+live round trip`, `−untested Chrome-backend`, `−no packaged-desktop check`.
3. **Deductions are mandatory honesty.** List every unverified path, untested
   branch, and environmental assumption. A 100 requires: live verification of all
   touched paths, full suite green, doc updated, zero residual unknowns.
4. **Never inflate.** If the user pushes for a higher number, earn it with more
   verification (another backend, another suite, a hardening guard) — not with
   adjectives. State what would be needed for the next +5.
5. **Format:**
   `**Confidence: 82/100.**` followed by the +/- ledger, then residual risks.

## 4. Working Agreements

1. **Read before edit.** Use Read at least once per file before editing it; derive
   `oldString` from current content; keep replacements minimal.
2. **Don't break the suite.** Run affected tests before declaring done. Failing
   pre-existing tests are reported, not ignored.
3. **No scope creep.** Fix what was asked. Adjacent bugs go in the doc as findings,
   not in the diff — unless the user approves the expansion.
4. **Ask on forks.** When two valid designs exist (receipt shape, guard placement),
   state the trade-off and ask rather than silently picking.
5. **Concise reports.** Changed files, test counts, traces, confidence. No filler.

## 5. Plain Explanation — Always

1. **Know who you are talking to.** The user is 16 and is not a developer. Assume
   no coding background unless they say otherwise.
2. **Simple words, by default.** Use short everyday words. No code, no file names,
   no tool names, no test counts, no jargon in explanations.
3. **Say what and why.** List what was added and why it keeps the user safe, one
   short line per item.
4. **Say if it is a real bug.** When the work is only a tidy-up or a missing test,
   say so plainly so the user can decide whether it is worth doing.

## 6. Product Surfaces Must Look Finished — Always

1. **No raw internals in the UI.** Never render JSON payloads, internal policy
   text, stack traces, error objects, or debug markers in a user-visible card,
   notice, tooltip, or menu. Parse the data and render the fields a person needs.
2. **Use a real component, not a pre block.** Status, kind, timing, exit code,
   output and errors each get their own line, pill, or collapsible section,
   reusing the existing design tokens and components.
3. **Design every state.** Running, queued, completed, failed, cancelled and
   waiting-for-user states must each look deliberate. Empty, loading and error
   states are part of the feature, not an afterthought.
4. **See it before calling it done.** For any UI change, run the app and inspect
   the real screen (or a Playwright screenshot at 320/390/1280). Typecheck is not
   visual verification.
5. **No surprise takeover.** Automatic work announces itself with a calm card
   before it starts acting; the composer stays usable and queued input is kept,
   not discarded.

## 7. Workspace Contract — Always

1. **Resolve a workspace first.** File, command, Git and delegation tools require
   a chosen folder. Never fall back silently to an app scratch directory for an
   interactive chat.
2. **Tell the model the root.** The prompt states the workspace path and that
   outside paths are refused. The model asks the user to choose or switch a
   folder instead of probing paths.
3. **Surface the real error.** Tool failures must show their actual message (the
   model and the user both need it); never collapse every failure to "Failed".
4. **Outside access is explicit.** Only the Full access mode may read or write
   outside the workspace, and only after a confirmation with an audit trail.

## 8. Permission Modes Are First-Class

1. **Ask / Auto (workspace) / Full access** are persisted settings with a visible
   per-chat switch, not an in-memory boolean.
2. **Auto still asks** for destructive file operations, outside paths, device,
   browser and network actions. Full access is opt-in, confirmed and clearly
   marked in the header.
3. **Work that outlives the chat never silently gets Full.** Background children,
   phone sessions and channels are capped at Auto/Ask and the mode is recorded.
4. **One source of truth** for the mode matrix; do not duplicate approval logic
   per tool.

## 9. Detached Work Lifetime — Always

1. **Never inherit a turn-scoped checkpoint.** Work that can outlive its turn
   must not depend on a task record that is finished when the turn ends; its
   evidence is its transcript and streamed events.
2. **Test the lifetime boundary.** A regression test must run a detached tool
   after the parent turn and parent task have ended.
3. **Quit and deletion stop everything.** Detached children and command trees
   are cancelled on quit or teammate deletion; boot marks leftovers interrupted.

