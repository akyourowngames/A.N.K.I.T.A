# Personal memory behavior

Personal memory keeps its existing stale and forget window settings. It now applies those windows consistently and reports a little more context without changing saved fact text or confidence.

## Pins and conflicts

- A pinned fact is exempt from both staleness and the forget window, including when it has never been recalled.
- A pinned fact with a live conflict is marked in the system prompt. The model is told to ask which version is current. The 12-pin limit and 160-character fact-text cap are unchanged; the warning is outside the text cap.

## Recall age and confidence

- `lastConfirmedAt` is the age clock: the last user-facing save or update. Recall is not re-affirmation, so `lastRecalledAt` (usage) no longer keeps a fact fresh. Older records without the field fall back to `updatedAt`, then `createdAt`.
- `remember` writes from a user request confirm the fact; consolidation extraction carries an evidence quote and does **not** confirm it. Pinning only toggles `always`; it never fakes a recent confirmation.
- `at` on a personal recall row is the confirmation time. This affects the recency tie-break as well as the forget window, so a fact used every week but never restated still ages out; one restated recently keeps its authority.
- Stored `confidence` is never rewritten by recall. `effectiveConfidence` stays at the stored value through the configured stale window, then smoothly approaches a 35% floor; the reducible part halves for each additional stale-window period. Pins, disabled windows, and facts without a usable date are not discounted.
- Effective confidence breaks ties after lexical or semantic match strength. Recall output and automatic memory context include both confidence values.
- Query matching ignores common filler words so a generic word such as “and” cannot match an unrelated summary and suppress the fallback that returns useful personal candidates.

## Read-only use

Read-only recall records its count and last-use time in a profile-adjacent `.usage.json` sidecar. It does not rewrite the profile, `recallCount`, or `lastRecalledAt`. The counts appear in recall results, automatic context, and `remember list`; they do not affect ranking or ageing. Forgetting a fact also removes its sidecar entry when available.

## Forgetting and consolidation

New forget actions retain a SHA-256 fingerprint of the trimmed, lowercased text and the time it was forgotten. Exact matches from older transcripts stay forgotten; unrelated facts in the same transcript can still be learned. A paraphrase can be learned again, and a newer transcript can restate the fact. The newest 100 distinct fingerprints are kept.

Fingerprints do not reveal the original text directly, but someone who can guess a fact can test whether it was forgotten. Existing `forgottenBefore` values remain as a coarse compatibility guard for pre-upgrade deletions; new forget actions do not move that watermark. This protects older forgotten facts whose text was already discarded, while those legacy cutoffs can still skip unrelated old transcript items.

## Verification

Focused checks passed 76/76 across `personal.test.mjs`, `memory-similarity.test.mjs`, `consolidation.test.mjs`, `memory-context.test.mjs`, and `embeddings.test.mjs`. The live `verify-personal-memory.mjs --live` check passed with the configured GPT-4o provider: explicit saves, fresh-session pins, model consolidation, project decisions and todos, recall/replay, and two personalized memory-context requests all passed with one model request each. The live check uses synthetic facts in a temporary config directory; it does not change the user's saved profile.

The live check enables a bounded 1,600-byte automatic recall context explicitly so a local `MEMORY_RECALL_CHARS=0` setting cannot silently skip the path being tested. The configured stale and forget window lengths were not changed. The memory fingerprint's guessability, paraphrase re-learning, the 100-entry cap, and legacy watermark collateral behavior remain intentional limits.
