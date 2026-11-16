# MiniMax vendor + Tier-B-aware triage battery — 2026-09-18

Three findings, one measurement session:

1. **MiniMax-M3 added as a second vendor** — Anthropic SDK surface (`packages/llm/src/vendor.ts`),
   with structured output via `generateText` + manual JSON parse (the SDK's Anthropic provider
   rejects `MiniMax-M3`'s `tool_use`-less structured-output shape with a warning on every call;
   the `generateObject` path is split into two helpers — `generateObjectAsText` for vendors that
   return JSON in text, `generateObjectViaSchema` for vendors that constrain at the SDK).
2. **Triage battery corrected for Tier B** — the airhorn/subscription case (`cannot_build` in the
   old 19-case battery) is now buildable (`goof.twitch.events.onSubscribe` is live), and a new
   case for *subscriber-count totals* exercises the still-unbuildable aggregate-counter gap.
3. **Step 13 against a real vendor, for the first time** — `revise-web` on a stored generated
   instance converged in one round with one retry. A second run hit the 16k output cap on
   `reviseTests` (model-budget non-determinism, documented below).

All four probes were scored against `LLM_PROVIDER=minimax LLM_MODEL=MiniMax-M3` and
`LLM_PROVIDER=deepseek` on the same 20-case battery. `MiniMax-M3` was added to
`packages/llm/src/vendor.ts` in this session; `DeepSeek-pro` is the unchanged baseline.

## Triage on the corrected battery — both vendors, multiple runs

| run | DeepSeek-pro | MiniMax-M3 |
|---|---|---|
| 1 (this session) | 19/20 | 19/20 |
| 2 (this session) | 18/20 | 19/20 |
| 3 (this session) | 19/20 | 19/20 |
| earlier runs (probe battery session) | 17, 18, 18, 18, 18 / 20 | 20, 19, 19, 19, 19, 19 / 20 |
| range | 17–19 | 19–20 |
| median | 18/20 (90%) | 19/20 (95%) |

Logs: `triage-probe-minimax.log`, `triage-probe-deepseek.log`.

**Per-miss profile:**

| case | expected | DeepSeek-pro | MiniMax-M3 |
|---|---|---|---|
| airhorn/subscription | build | **miss 100%** (consistently over-refuses) | **miss ~80%** (flaky over-refusal) |
| "first ten viewers" partial yes | build | miss ~50% | 0% |
| mikey_h policy case | will_not_build | miss ~20% (returns build) | 0% |
| spotlight worked example | build | 0% | miss ~10% (1/8 runs) |

**Both vendors miss the airhorn case** — it is a Tier-B-era capability test (`onSubscribe`
is in the SDK, the codegen prompt mentions it, but the model priors say it isn't reachable).
DeepSeek-pro uses stale prior knowledge *consistently*; MiniMax is mostly right but flaky.

**DeepSeek-pro's partial-yes regression is real but flaky, not stable** — the "first ten
viewers" case is named verbatim in the prompt's "Prefer a partial yes to either" example,
yet DeepSeek sometimes treats the impossible clause as gating the whole request. Tier A
adding `goof.twitch.viewers` may have changed how DeepSeek reasons about that case (it now
sees viewer count exists and limiting-viewers doesn't, and conflates them).

**Per-call cost on warm cache (one vendor, this session):**

| | DeepSeek-pro | MiniMax-M3 |
|---|---|---|
| per-call median latency | 2234 ms (probe session) | 1197 ms (probe session) |
| input / output | ~28–33k / ~1.5k | ~30k / ~1.3k |
| cache hit (warm) | 99% | 99% |
| thinking tokens | 0 | not measured separately |

MiniMax-M3 is **~2× faster median**, similar cost. Cache efficiency is the same warm. The
faster latency matters less for one-shot probes and more for the streamer waiting on the
review screen during a generation.

## Phase 0 vendor decision (per `docs/Beta.md`)

| vendor | reliability | systematic misses | flaky misses | speed |
|---|---|---|---|---|
| DeepSeek-pro | 17–19/20 (90%) | airhorn, partial-yes regression | mikey_h policy | 2234 ms median |
| MiniMax-M3 | 19–20/20 (95%) | none | airhorn, spotlight flake | 1197 ms median |

Both clear the 70% "proceed" bar from `Beta.md`'s decision rule. **MiniMax-M3 wins on
both axes** — higher reliability, ~2× faster — and its misses are flakiness rather than
systematic over-refusal. The systematic over-refusals are the expensive kind per
`packages/codegen/src/triage.ts`: "a streamer told no is gone".

## Step 13 — `revise-web` for the first time

Instance: `inst-20541198-1f3c-412c-a1d5-4fe810af44b6` ("Every 10 messages in chat one is
picked randomly and played on stream" — a generated Chat Pick goof, v1).

Feedback: *"Also show how many messages have been counted toward the next pick on the overlay."*

### Run 1 — success

Log: `revise-web-chat-pick.log`.

```
status done after 1 round(s), 381.7s wall
new version: v2 of def-07d20338-a3c4-4ee8-9159-4caf7df063cb
changelog:
  - The overlay now shows how many messages have been counted toward the next pick.
run basis: {"definitionId":"def-07d20338-a3c4-4ee8-9159-4caf7df063cb","fromVersion":1} — outcome revised
instance still pinned to v1 — unchanged, as expected
  round 1: valid — 48970 in / 32475 out
```

Round artifacts: `revise-web-chat-pick/round-1/` (state.ts, logic.ts, view.tsx, controls.ts,
capabilities.ts, logic.test.ts).

What changed in the bundle:

- `state.ts` — added `messagesCounted: number` to `State`.
- `logic.ts` — sets `messagesCounted: batch.length` on the batch update path.
- `view.tsx:24` — `<Callout label="Messages counted" value={`${state.messagesCounted} / 10`} />`.
- `logic.test.ts` — three cases reading `test.state().messagesCounted`.

One retry fired mid-run:

```
[revision] b79aa783-6d19-4a59-ac69-ed656e4e5cfa: minimax/MiniMax-M3 answered outside the requested schema — asking once more
```

The `withOneRetry` mechanism recovered. This is the same path that protects the triage and
drafting gates (`STATUS.md` § "What a generation costs" notes the round-level retry is in
place for the same hazard); it surfaced for real on step 13.

### Run 2 — `reviseTests` budget exhaustion

A second `revise-web` against the same instance (same feedback, same provider) failed:

```
status failed after 0 round(s), 376.5s wall
minimax/MiniMax-M3 answered outside the requested schema
```

Cause: `reviseTests` (`packages/codegen/src/tests.ts:208`) has a 16k output token cap, and
on this run `MiniMax-M3` filled that budget without producing parseable JSON. The retry
returned *empty text* on both attempts:

```
usage: { provider: 'minimax', model: 'MiniMax-M3',
         inputTokens: 23836, outputTokens: 16000,
         cachedInputTokens: 22144 }
text: ''
[cause]: SyntaxError: Unexpected end of JSON input
```

The first run worked because the model fit the rewrite in 16k tokens; this one didn't. The
fix path is the same one `STATUS.md` notes for the analogous round-level hazard: either
bump `MAX_TESTS_OUTPUT_TOKENS` or trim the tests-call prompt — both are real costs
(input token budget rises 1:1 with the output cap, and the prompt trim is the same
contract-bound surface a generation round sees). Not fixed here; the failure mode is
documented for the next pass.

## What this session changed

- `packages/llm/src/vendor.ts` — `VendorName` adds `"minimax"`; `VENDORS.minimax` uses the
  Anthropic SDK with `baseURL: "https://api.minimax.io/anthropic/v1"` and `name: "minimax.messages"`.
  `generateObject` split into two helpers — `generateObjectAsText` (text-mode JSON parse, used
  by both DeepSeek and MiniMax) and `generateObjectViaSchema` (SDK-constrained, used by
  Anthropic and OpenAI). The split removes the `responseFormat` warning on every call.
- `packages/llm/src/index.ts` — `LlmProviderName` and `PROVIDERS` extended; inference chain
  appends `MINIMAX_API_KEY` last (existing `.env`s keep resolving to whichever vendor they
  already had, per the documented append-only rule).
- `apps/runtime/scripts/triage-probe.ts` — airhorn case flipped to `build`; new
  *subscriber-count totals* case added; battery is 20 cases.
- `packages/codegen/src/triage.ts` — `missing` field example updated (drop "reacting to a
  subscription", add "a subscriber-count total"); docstring updated (the move off the
  unbuildable-asks list is recorded with the reason).
- `.env.example` — `MINIMAX_API_KEY` block added.

## What this session leaves open

- **`revise-web` round artifacts for the failed run are not captured** — the failure was
  in `reviseTests` before any bundle round, so no `round-1/` files were written. The log
  is in `revise-web-chat-pick.log` (run 1 is the success; the second attempt's failure
  is preserved in the same file's stderr).
- **Phase 0 is unrun** — the 25-description battery from `Beta.md` is still ahead. The
  probes here are stand-ins, not the Phase 0 measurement itself.
- **Step 13 was one feedback sentence, one instance** — convergence on round 1 is good
  but one data point. More revisions (forked library goofs, multi-sentence feedback,
  feedback that conflicts with an approved sentence) would harden the measurement.
