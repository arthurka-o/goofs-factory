# Status

**The only place milestone status lives.** README and [Implementation Plan](Implementation%20Plan.md)
link here rather than restating it. If you update state, update it here and nowhere else.

Last verified: 2026-09-30 on `feature/v2-agent-loop` (master does not have the agent loop yet).

## Gate

`pnpm typecheck` — 13 tasks, clean. `pnpm test` — **548 passing, 0 failing** (codegen 219,
runtime 139, web 85, platform-primitives 60, llm 22, tts 19, twitch 4). `pnpm test:browser` — 5
passing, separate because it needs Playwright's Chromium on the machine, which `pnpm test`'s
"runs on a fresh checkout" promise cannot cover.

**Both are capped, and the cap is the point.** `node --test` defaults to one process per test
file across every core — `@goofs/runtime`'s 33 files took 15 of 16 cores and Arthur's stream
audio glitched (measured 2026-09-29). Every package's `test` script now carries
`--test-concurrency=2`, and `turbo run test` / `typecheck` carry `--concurrency=2`, which puts
the full suite at roughly +3 load instead of +13 for 2.3× the wall clock. A higher number
still wins if passed per-invocation. This bounds the peak; it is **not** a safety guarantee,
because the box is also under memory pressure (`memory/benchmarks-on-arthurs-pc.md`) and audio
breaks on that before video visibly stutters.

Re-measure with `--force` rather than trusting a cached Turbo run, and rather than trusting this
line. Until recently `--force` was the *only* way to measure: `goofs/` was not a dependency of
the packages whose tests read it, so editing a contract goof left the whole suite cached and
green. It is a devDependency of `@goofs/runtime` and `@goofs/codegen` now, for the build graph
rather than the import graph.

## Milestones

| | State |
|---|---|
| M0 Foundations | **Partial.** Scaffold, SQLite, secrets, both processes run. No `litestream`, nothing deployed, `docker compose build` still never run. |
| M1 Twitch auth + chat | **Done.** OAuth against a real Twitch app; a real message from a real channel arrived. The same OAuth is now site sign-in (`apps/web/src/lib/auth.ts`) — DB-backed sessions, per-tenant scoping. `sendMessage` is the one part unexercised — it posts into a live channel, so it sits behind `twitch-probe --send`. |
| M2 The contract | **Done.** All three "done when" conditions automated in `apps/runtime/test/contract.test.ts`, now against **four** structurally different goofs — `spotlight`, `bingo`, `soundboard` (no view, no state, no capability; holds the `audio` control kind honest), and `curtain` (view + `twitch:viewers`, no chat/pool/metered call; holds the per-platform reach honest). |
| M3 Overlay host + panel + graphics library | **Done.** All three verified against both goofs on real processes. |
| M4 TTS + audio-reactive animation | **Done.** Real speech via Azure; one speaker and two independent speakers both asserted by the browser harness. Every TTS and LLM call is metered per instance. |
| M5 Dry-mode | **Done, reworked.** Rehearsal is now **takes** — a goof's own `logic.test.ts` cases replayed against its live instance, one step at a time, so the streamer watches each on the real overlay (auto-paced or click-stepped, assertions ticking). The self-driving cast, the burst and the LLM chatter are deleted; `SimulatedChatSource` is `inject` plus a canned filler toggle. Chat source is **per instance** (`goof_instances.panelMode` / `chatMode`) and every message the goof sees is pushed to the panel's feed. **Phase 2 landed** — `GoofTest.beat()` paces a take beat to beat, `GoofTestCase.demonstrates` tags a case with the sentence it shows. **Phase 3 (streamer-authored takes) is deferred** (2026-09-03) — the work instead is *take quality*: the scenario prompt leads with the goof's signature moment and the tests prompt asks case one to be the headline take (signature moment start to finish, ≥2 beats), edge cases lean and last; the panel features takes with ≥2 beats (`InstanceSnapshot.rehearsal.takes[].beats`) and folds the rest into "quick checks"; `goofs/spotlight/logic.test.ts` reordered to match. `apps/runtime/test/rehearsal.test.ts`, `chatMode.test.ts`. Design: `docs/Rehearsal.md`. Not yet run against a real generated goof (only the seeded fixtures); `tests-probe` flags a beat-less case one. |
| M6 LLM codegen pipeline | **Partial.** See below. The v2 agent loop is in: one `lookup` tool (methods, types, overlay components) with a batch form, an SDK name index on cold calls, and **a repair round that edits a working copy rather than re-answering with five whole files** (`edit_file`, 2026-09-29). Three rounds, unchanged shape. **First real production run on v2, 2026-09-29** — `done` in 3 rounds, 330s, compiled, stored, installed; nine `edit_file` calls across both repair rounds, all of them `logic.ts`, which is the safety claim demonstrated rather than asserted. A repair round that made one edit cost 589 output tokens and ~10s. **The Tier A battery still has not been run against it.** |
| M7 Feedback pass (step 13) | **Partial.** Revise-in-place is built: feedback → new approved sentence → tests rewrite → `reviseBundle` (round one) → repair rounds → version N+1 in the same definition, LLM changelog, `generation_runs.basis` set. Instance is not repinned; the streamer promotes or rolls back from a Versions panel on the control panel. Library goofs are forked first. **One real-vendor run, 2026-09-18** — see "Step 13 and the library" below and [`measurements/2026-09-18-minimax-vendor/`](../measurements/2026-09-18-minimax-vendor). |
| M8 Closed beta | **Not started.** Full plan and sequence in [Beta.md](Beta.md): Phase 0 measurement (score the pipeline, pick Kimi M3 vs DeepSeek) → one primitive (Twitch viewer count, or test-gap fixes) → deploy + tenancy fixes + spend guard + access control + self-serve first-run flow → dogfood → cold outreach. Onboarding is fully self-serve, allowlist-gated; no metering, no payment. Target: first external streamer live early Nov 2026. **Platform-integration architecture + Tier A/B built** (2026-09-07, [Platforms.md](Platforms.md)): `GoofContext<TState, TPlatform>`, `goof.twitch` (viewer count, stream lifecycle, raid/follow/sub/gift/resub/cheer), `@goofs/twitch` (real EventSub + Helix, simulated source, per-instance router on the `chatMode` axis), step-0 platform pick, take steps (`test.setViewers` / `test.raid` / …), `goofs/curtain`, `SDK_VERSION 7`. Tier C (channel points / predictions / polls / hype train) is names-only in the capability union + OAuth scope list. **`goof.twitch.viewers` is `current()` + `onChange` only** — a `gate({ control, direction, hysteresis? })` helper shipped with Tier A and was removed 2026-09-08 (`SDK_VERSION 7`): it was `curtain`'s threshold logic living in `@goofs/platform-primitives`, and its "≥ 1 viewer" hysteresis floor made a real "stream full at 5" request unbuildable. The comparison is ~6 lines in `goofs/curtain/logic.ts`; flap-guarding, if a goof ever needs it, is that goof's own `onChange` handler. **The Twitch API half is now proven** — `platform-probe` (2026-09-08) against the real channel: the full scope grant is present, Helix `/streams` reads back, and all 8 EventSub subscriptions (`stream.online/offline`, `channel.raid/follow/subscribe/subscription.gift/subscription.message/cheer`) come back `enabled`. What is still unproven: a real event *decoding* end to end (needs a real follow/raid/etc. — no way to simulate one over the production socket), and a real vendor generation that picks a platform and uses `goof.twitch`. Gotcha found doing this: `EventSubSubscription.verified` is webhook-only, always `false` over WS — `onSubscriptionCreateSuccess` is the signal (`real.ts` already uses it). |
| M9 Remaining unit tests | **Not started.** platform-primitives (pool selection, state merging, coalesced writes) and codegen (validation + repair against a mocked LLM). |

## M6, precisely

Describe → generate → validate → repair → compile runs headless against a real vendor.
`generate-goof` drives that sequence (no triage, no scenarios, no storage — those are the web
path) and compiles the result through the real loader.

Given bingo's own seed description — bingo being deliberately *not* the worked example —
`deepseek-v4-pro` produced a plausibly usable bingo on the first round with no repair;
`deepseek-v4-flash` needed two rounds and produced one whose board cannot be written on. Both of
flash's defects and the one pro showed instead are **invisible to every static check that
exists**: they typecheck, they lint, they load, and the goof does the wrong thing correctly.

That is the argument for generated tests being next rather than another prompt rule. Patching per
observed failure is whack-a-mole against a surface with no edge, and each patch is a rule written
from one sample.

Every generated bundle now carries `logic.test.ts`, written by its own call before the code and
run before a round is accepted — see "Generated tests" below. That closes the hole this section
describes, and both halves have been through a real generation: a goof wrote its own tests first
and the round that followed passed them.

**A repair round finally was handed a failing test — 2026-09-04, `generate-web` on a
chat-vote-bars description — and it was not a code weakness.** Three rounds reported the
identical unresolved problem: `Lock plays the fanfare control`, `actual: []`, byte-for-byte the
same every round. The generated `logic.ts` called `goof.audio.play("fanfare")` correctly from
round one; what never happened is the test assigning "fanfare" a clip first, which
`goof.audio.play` requires to do anything (see `packages/goof-sdk/src/context.ts`'s `audio`
doc). No round could ever have passed that assertion — the defect was in `logic.test.ts`, which
no round may touch. Fixed two ways: `GoofTest.played()`'s doc comment
(`packages/goof-sdk/src/testing.ts`, shipped to the model) now states the precondition
explicitly, next to the worked example that already demonstrated it; and `runRepairLoop`
(`packages/codegen/src/pipeline.ts`) now stops the moment a round reports the exact same
`problems` its predecessor did (`GenerationResult.stuck`), rather than burning the rest of the
cap on a repeat. A stuck run is a distinct outcome, `failed-stuck`, and does **not** populate
`failingScenarios` — the streamer's sentence was fine, and telling them to reword it would send
them chasing a defect a reword can't touch (`apps/runtime/src/goof/generation.ts`,
`applyGenerationFailure`). Measurements:
[`2026-08-29-failing-tests/`](../measurements/2026-08-29-failing-tests),
[`2026-08-31-web-path-multi-feature/`](../measurements/2026-08-31-web-path-multi-feature).

A described goof now reaches a control panel: `POST /goofs` runs the pipeline as a polled job,
stores the result through the same `storeGoofBundle` the contract goofs are seeded with, creates
an instance, and lands the streamer on it. `/create` is the screen in front of that.

**One real generation has run from the screen.** "Every 10 messages in chat one is picked
randomly and played on stream" produced a working goof on the first round with no repair, for
16k in / 9k out — stored, installed, and correct on stream. It composed the overlay entirely
from `@goofs/overlay-primitives`, split `as` from `voice` correctly, and declared exactly the
capabilities its code uses.

What it got wrong is the useful part, and none of it is caught by any check that exists:

- It named a speaker with `as` and **bound no component to that name**, so the line played with
  a motionless overlay. The prompt says to bind one; what the model lacked was that
  `SpeakingAvatar` needs no image. Both doc comments now say so — see the components file.
- It declared **no controls at all** and the widget never clears, so a pick sits on screen until
  the next one replaces it. Nobody was asked; the step 3 fork was defaulted in silence.
- Its own tests cover the empty and repeat cases and **not restart**, which is the third case
  acceptance criteria are supposed to cover.

All three are what steps 2–5 exist to catch before a token is spent, and the last two are what
step 13 exists to fix afterwards. **Two of the three now have a screen in front of them** — see
"Scenarios" below.

**Triage now runs in front of the money.** A generation's first phase is one small call that
can end it: `cannot_build` names the missing capability and leaves a "build it anyway" button,
`will_not_build` does not, and a partial yes puts the narrowed description back in the box
rather than quietly building something smaller than what was asked for — which is precisely the
defect Chat Pick showed. What triage is told the platform can reach is **read out of the SDK**
(`implementedCapabilities()`, `controlKinds()`), so `stats` is excluded because it has no
namespace, and will be included again on the day it gets one with no prompt edited. A refusal
that names nothing is downgraded to *build*: a streamer told no is out of the flow, and that is
the one mistake here with no recourse.

**What it costs**, averaged over the ten-case probe against `deepseek-v4-pro`: 1.1k in / 1.1k
out per call, 6–17s to wave a description through and 20–41s to refuse or narrow one. Against a
generation round's 16k in / 9k out that is around 3% of a doomed four-round run, so break-even
is near one refusal in thirty — a tax on every description, a saving on the refused ones, and
at that ratio close to noise. Whether the refusal rate clears it is unanswerable until verdicts
are recorded, which is the request log below.

**Not met:** spotlight is untried and is the worked example, so regenerating it proves little.
Step 13 (revise a running goof in plain language) is now built and **exercised once
end-to-end** — see "Next, in dependency order" below and
[`measurements/2026-09-18-minimax-vendor/`](../measurements/2026-09-18-minimax-vendor).
**Iteration is the main path rather than the exception**, since nobody
writes a complete description in one message and anything complex needs changing after it runs.
A non-converging run now escalates in the streamer's own words — `GenerationJob.failingScenarios`
matches the failed test cases back to the sentences that named them, and `/create` shows those
rather than `logic.test.ts:0: …`, with "reword and try again" re-entering the review screen.
**Triage is now measured against a second vendor.** The battery grew to **20 cases** on
2026-09-18 when the airhorn/subscription case flipped from `cannot_build` to `build` (Tier B
landed `goof.twitch.events.onSubscribe`) and a *subscriber-count totals* case was added for
the still-unbuildable aggregate-counter gap. Against `deepseek-v4-pro` it is **17–19/20**
across 8 runs (median 18/20, 90%); against `MiniMax-M3` it is **19–20/20** across 8 runs
(median 19/20, 95%). The airhorn case is missed by both vendors — DeepSeek *consistently*
over-refuses, MiniMax *occasionally* — using stale prior knowledge of subscription events.
DeepSeek also shows a flaky partial-yes regression on the "first ten viewers can watch" case
(named verbatim in the prompt as a partial-yes example). MiniMax's misses are flaky rather
than systematic, which is the cheaper failure mode per the prompt's own framing: a streamer
told no is gone; a streamer told yes-and-rewritten stays in the flow. Triage-probe logs and
per-run scoring are in
[`measurements/2026-09-18-minimax-vendor/`](../measurements/2026-09-18-minimax-vendor).
Drafting remains measured against DeepSeek-pro only; running the corrected battery against
MiniMax is the natural next probe.

Eight of those cases were added 2026-09-01 for **premise-level** unbuildability: a buildable
mechanic — a chat command, a button — on top of something with no capability token to be
*absent*. Two classes, both first seen in real runs. The stream's own video: run `da2cebfe`
(the sliding-puzzle description) walked straight through, and a baseline probe
waved four of five such cases through, the model each time naming a "webcam component" that
does not exist. The internet: run `024c9506` (a Wikipedia-constrained chat goof) was refused,
but triage named only one of its two gaps and told the streamer the rest was fine when it was
not. Four prompt iterations took the battery from 11/16 to 19/19 with no over-refusals — the
trap in the middle was that tightening a "can't touch X" boundary over-refuses a partial yes
until an "adding is fine, changing is not" carve-out goes in alongside. See
[`measurements/2026-09-01-triage-premise-level/`](../measurements/2026-09-01-triage-premise-level).

**The refusals come from the derived list, not from prose — measured, not assumed.** The prompt
used to carry two hand-written bullets saying speech is the only sound and an image the only
uploadable file. Cut them out and a real vendor still refused what was genuinely missing,
citing the closed list; five unbuildable asks named nowhere in the prompt — smart lights,
Spotify now-playing, posting a tweet, subscriber counts, fetching a webpage — were all
refused with the right capability named. So the bullets are gone: a prose claim about what the
platform cannot do becomes a lie the day the SDK gains the thing it denies, and the `audio`
kind is that day arriving with nothing to unwrite. The cost of making it reason instead of
recognise is 70% more output tokens and roughly double the latency.

("Reacting to a subscription" used to be on the list of unbuildable asks; Tier B added
`goof.twitch.events.onSubscribe` / `onResub` / `onGift` on 2026-09-07/08, so an audio
control fired from `onSubscribe` is the whole mechanic now. The probe battery caught this
on 2026-09-18 when both vendors started missing the airhorn case the old battery called
correct. *Subscriber count* stayed on the list because the events don't expose an aggregate
counter — events fire, a total does not.)

Two prose exceptions are stated, both boundaries the capability list cannot express by *absence*
— no token to be missing, so a model reads the silence as permission. The **overlay/stream
boundary**: the overlay draws over the broadcast and cannot read or alter the webcam, game
capture or video; unstated, a model invents a "webcam component". The **no-outside-reach
boundary**: a goof has no network, no filesystem, no live lookup, and the LLM does not browse.
`rules.ts` enforces the code half of the second (`no-restricted-globals` on `fetch`, the
`http|fs|…` import ban) but as an ESLint config, not a list a prompt can read — so the fact is
said to the streamer in prose, same as the first. Neither rots: the overlay has never had video
reach and outside reach is banned by design.

## What a generation costs, and the three things that decide it

Measured 2026-08-25 against `deepseek-v4-pro`. Rates live in [Business Model](Business%20Model.md#what-the-llm-side-actually-costs), not here.

- **Input is ~free; output is the bill.** The system half of every prompt is byte-identical
  across rounds and generations, and a repeated call came back **1,024 of 1,049 input tokens
  cached** — 98%, at a thirtieth of the miss rate. Output is never cached and prices highest.
  A whole generation is ~$0.25, roughly $0.23 of it output.
- **Thinking is output.** V4 thinks by default at high effort and bills the reasoning as
  completion tokens. Triage spent 326 thinking tokens against 50 of answer; drafting 1,571
  against 223. Both ~88%.
- **`generateObject` had no output ceiling at all** — the 4096 default lived only on
  `generateText`, which is why a round could emit 30k. Now capped at 32k for a bundle and 8k
  for a gate, both deliberately generous: a truncated answer is unparseable JSON and a dead
  round, not a cheaper one.

`LlmUsage` now carries `cachedInputTokens` and `reasoningTokens`, both *subsets* of the input
and output counts rather than additions, both optional because absent means the vendor did not
say and zero means nothing was cached or thought. Columns on `goof_usage_events` and
`generation_events` too, and the four probes print them.

**Rounds went from four to three**, not the two that was proposed: of four real runs on record
three converged by round two, but Burning Chatter converged on round *three*, so a cap of two
would have failed a run that worked and billed for it. Revisit when the generation event log
has enough `round` events to show where convergence actually falls off.

**Triage runs with thinking off; drafting runs at low.** Both measured rather than chosen.

Triage off: the ten-case battery went from ~11,000 output tokens to **629 and still scored
10/10**, including the prompt injection and all four that must not be refused. It picks one of
three verdicts off a list the prompt hands it, which is recognition rather than reasoning.

Drafting was measured at all three settings, and the middle one won:

| effort | output | per draft | the two rules |
|---|---|---|---|
| `high` (vendor default) | 16,483 | 40–71s | both held |
| `low` | 10,187 | 25–36s | both held |
| `none` | 1,205 | 4–5s | **both broke** |

The rules are the two a draft can silently get wrong. At `none` a draft promised the overlay is
*empty after a restart* — the forbidden sentence, the one that produced generated reset-on-start
code — and two sentences saying the goof never posts in chat came back flagged `outward`, a
false positive on the flag that gates `chat:send` at validation. At `low` all five drafts
promised state survives, unprompted, and nothing was mis-flagged. `low` costs polish rather than
correctness: more sentences that restate the description instead of deciding something. That
trade is deliberate — a limp sentence costs one click on the review screen, a forbidden one
costs a wrong goof. See `TRIAGE_REASONING` and `DRAFT_REASONING` in `codegen/src/triage.ts`.

**Scenario drafting runs on the cheap model; nothing else does.** `LLM_MODEL_DRAFT` picks a
second model of the same vendor for that one call — a *role*, never a model id, because nothing
above `@goofs/llm` may name a vendor's product. On `deepseek-v4-flash` drafting held both rules
`scenario-probe` checks across all five drafts and halved the wait before the review screen
(25–36s to 12–17s), which is the actual argument: the money is about $0.005 a description.

Two neighbours were measured and **rejected**, which is why the role is this narrow:

- **Triage stays on the default model.** On flash the ten-case battery scored **8/10** against
  10/10 twice over on pro — and re-running both misses individually got both right, so flash is
  not wrong about them, it is *inconsistent* about them. That is worse than wrong for the one
  call that can end a generation, and it was only ever worth $0.0002 a description.
- **Drafting with thinking off** was tried on flash too: one of two attempts crashed
  unparseable, and the surviving draft invented an outward chat-posting action for a description
  that asked only for an overlay. `low` stays.

**Every gate now retries once**, which they did not before — `withOneRetry` was scoped to
generation rounds, so a vendor returning something unparseable on a triage verdict or a drafted
scenario set took the whole job down and told the streamer their goof could not be built. Both
were watched crashing during this work. The retry folds the discarded answer's tokens into the
returned usage, so a gate that quietly paid twice does not report the same number as one that
paid once.

**A generation round keeps `high`, and that is the measurement that went the other way.** One
description at each setting, `--attempts 3`, via `generate-goof --reasoning`:

| effort | rounds | output | thinking | wall | outcome |
|---|---|---|---|---|---|
| `high` | **1** | 9,128 | 6,990 (77%) | 140s | valid first time |
| `low` | 2 | 10,985 | 6,777 (62%) | 133s | valid, plus one crashed attempt |
| `none` | 3 | 6,443 | 0 | 81s | valid on the **last allowed round** |

Thinking is ~77% of a round's output and output is ~90% of a round's cost, so the saving looks
huge until rounds are counted. **Cheaper rounds are worse rounds, and a worse round is another
whole round** — `low` spent *more* total output than `high` for the same goof. `none` is ~30%
cheaper but bought it by consuming the entire round budget with no headroom, trading toward the
most expensive outcome there is: a run that burns every round and produces nothing. A gate
answers once and is scored on the answer; a round is scored on whether it converges, and only
one of those gets a second chance to be wrong.

**Costs, now that a whole run can be priced.** This `!fight` goof at `high` was one round for
about **$0.05** — 16,403 in (half of it cached) and 9,128 out. Burning Chatter's three rounds
with a 30k-token first round is the other end at roughly **$0.25**. So a generated goof is
$0.05–0.25 depending mostly on how many rounds it takes, which is one more reason the round
count is the only lever that matters.

**Two hazards this measurement surfaced, both now closed.** A vendor can complete a call, bill
for it, and return something unparseable — seen twice, both at a reduced effort, once on triage
at `low` (the whole answer as `reasoning_content`, `content` empty) and once on a generation
round at `low` (1,778 text tokens that did not parse). It is transient: both converged on the
next attempt, and DeepSeek's own JSON-mode guidance warns the API "may occasionally return empty
content". What it used to cost was a round *and* the evidence, because the throw escaped the
loop and `onAttempt` — where both the attempt row and the usage row are written — never ran.

The fix is in three parts, one per boundary:

- **`@goofs/llm` translates it.** `LlmAnswerUnusableError` carries the `LlmUsage` the vendor
  reported on the failure, so spend survives a throw. Everything else — auth, balance,
  transport — is rethrown untouched, because those produced no tokens and must not become rows.
- **`generateBundle`/`repairBundle` retry once**, inside the call, so a hiccup does not consume
  one of only three rounds. The same shape as the retry `GoofContext.llm.generateObject` has
  always given a *goof*, now applied to a call costing perhaps thirty times as much.
- **The pipeline records the second failure as a billed round** rather than leaving by
  exception, and folds a discarded answer's tokens into the round that had to ask twice — a
  round that quietly paid twice must not report the same number as one that paid once.

The retry also **asks differently**, which it did not at first: it re-sent a byte-identical
prompt, which is the same question twice. It now appends a correction saying the answer could
not be read — *appended*, because the prompt's leading bytes are what the prefix cache keys on
and putting it anywhere earlier would make the retry pay full price on input as well as output.
That is the whole of the available mitigation: the vendor documents the behaviour as open
("may occasionally return empty content", "still optimizing"), recommends only prompt-tightening
and bounded output, and offers **no strict-schema mode** — `json_object` is all it supports, so
constrained decoding cannot be used to make the failure impossible. Salvaging the answer out of
`reasoning_content` was considered and rejected: it would have fixed one of the two observed
failures and not the other, which had a non-empty `content` that simply did not parse.

At the observed rate — 2 in roughly 50 calls, both at a reduced effort, none at the settings now
in the code for triage or rounds — this costs about **$0.18/month** at two goofs a day. The
retry is worth having for the failed generation a streamer would otherwise be shown, not for the
money.

Four tests in `packages/codegen/test/pipeline.test.ts` cover it, including that a 402 is *not*
retried. **`generate-goof` and the web path both say when a retry happened**, because a run that
silently pays twice per round looks exactly like one that pays once.

There is a correctness argument under the triage half as well: with thinking on, this vendor
sometimes returns the whole answer as `reasoning_content` with an empty `content`, and the
object parser then fails as `AI_NoObjectGeneratedError` having been billed in full. Seen on
the real triage schema; DeepSeek's own JSON-mode guidance warns of empty content. **That
hazard still applies to drafting and to every generation round**, and nothing retries it.

## Scenarios

**A description now stops at about five sentences before any code is written.** `POST /goofs`
without scenarios triages and drafts; the job ends at `scenarios` with the sentences on it and
the streamer reads them on `/create`, editing, deleting and adding in their own words. Approving
posts them back, and *that* call generates. The pause lives in the browser rather than in a
parked job, so a `tsx watch` restart mid-review costs nothing — the sentences were paid for and
the browser is holding them.

What that buys, beyond a screen:

- **Each sentence is the name of a test case, verbatim**, asked for by the call that writes the
  tests and asked for again when one does not come back. A generated goof has acceptance
  criteria in the streamer's own words, and a failing round names the sentence rather than an
  assertion.
- **The near miss is mechanical.** A sentence describing the goof acting under the streamer's
  identity carries `outward`, and a bundle declaring `chat:send` with no such sentence approved
  is a validation problem. Spotlight posting in its streamer's channel — the failure that
  produced the rule — would be caught now.
- **Triage runs its second pass**, over the sentences the streamer changed and only those. A
  missing capability parks that sentence and returns to the review screen rather than building
  the goof without it; a policy refusal blocks as it does at step 2. Leaving a parked sentence
  untouched and resubmitting builds it — the last word stays the streamer's, as it is at step 2,
  and for the same reason.
- **The frozen spec exists.** `goof_definition_versions.spec` carries the description, the
  approved sentences and whether the build was an override, beside the files it produced. The
  definition's description stays the living copy.

**One real generation has run through it**, against `deepseek-v4-pro` — "Burning Chatter", a
list of recent chatters, one picked, their name in flames and their messages screamed. It drafted
six sentences, the streamer approved them **untouched** (so the second pass cost nothing, which
is the case it was scoped for), and all six arrived as test case names verbatim in the stored
bundle. Capabilities came back `["chat:read", "tts"]` with no outward sentence and no `chat:send`.

**What it cost, and where the wait is.** Triage 1.1k in / 1.4k out, drafting 1.0k in / 3.1k out —
**about a minute before the screen has anything on it**, which is the whole of the new latency and
is felt as dead time. The build then took three rounds and 5m42s: 16.7k/30.0k, 19.1k/19.0k,
18.9k/8.6k. Round 1 failed on a **behavioural** test rather than a type error, reported as the
streamer's own sentence — *"Before any viewer has chatted, the control panel's viewer list is
empty…"* — which is the plain-language failure surfacing the design wanted, arriving as a side
effect rather than as a feature. Round 2 burned the 15s test timeout on a hang.

**And it caught the platform out.** The drafted restart sentence promised that the list and the
selection are *cleared* on restart; the streamer approved it, and the goof it produced publishes
empty state at startup — generated reset-on-start code, which
[the flow](Goof%20Creation%20Flow.md#nothing-clears-itself) says must not exist, because clearing
is a control the streamer presses. The drafting prompt already stated the rule as a fact and the
model invented a policy anyway; it now forbids the sentence outright. **That rule now holds
against a real vendor** — see the probe below. **The code is checked now too:**
`goof/no-reset-on-start` in `rules.ts` rejects a `goof.state.publish` reached from `start`'s
body or a plain helper — it is legitimate only inside a callback handed to a call. What this
leaves open: the Burning Chatter goof already stored still has the reset-on-start code.

`pnpm --filter @goofs/runtime scenario-probe` — five buildable descriptions, scored on whether
empty, repeat and restart appear by a keyword sweep that is a reading aid rather than a grade —
**has now run three times**: the baseline below, then twice more to settle whether drafting
could give up thinking (it cannot — see the costs section above). Baseline, against
`deepseek-v4-pro`: 31 sentences over five drafts, 5.4k in / 16.5k out,
40–71s each. What it says:

- **Nothing was promised cleared on restart.** Four of five drafts promised the opposite in the
  streamer's own words — *"Everyone who has joined the brawl is still listed on the overlay
  after the stream restarts"* — and the fifth promised a message counter survives one. The
  prompt rule works; that is what this run was for.
- **Clearing was drafted as a control, unprompted**, in both drafts that needed one: *"A 'Clear
  votes' button on the control panel removes all votes."* The Chat Pick defect — no controls
  declared, widget never clears — is being written out a step earlier than the fix for it was.
- **Drafting invented a capability.** Spotlight's own description drew *"If the chosen viewer
  leaves chat, a different viewer is picked at random"*, and `GoofChat` is `onMessage` and
  `sendMessage` — there is no leave event, and no presence anywhere. The second pass judges
  only edited sentences (`goof/generation.ts:363`), on the reasoning that an untouched draft
  came from a model that was told what the platform can reach. This is that reasoning failing:
  approve this draft untouched and an unbuildable promise becomes a test case name.
- **One sentence no test can assert.** *"The card stays on screen for five seconds before fading
  out"* is a real timer, and `test.advance()` moves `goof.now()` only. Verbatim as a case name
  it names a test that cannot check the thing it says.
- **The sweep undercounted by three.** `\brestart\b` does not match "restarts", so three drafts
  that did cover restart were reported as missing it. Fixed — word forms only. Widening it to
  the phrasings this run happened to use would be tuning the aid to its own sample.

**This probe turned out to be the only check on the drafting prompt's rules**, and it earned
that on the thinking-mode run: the reset-on-start sentence and the inverted `outward` flag were
both caught here and nowhere else. Nothing in `pnpm test` can see either, because every
scenario test scripts the model's answer.

**The DeepSeek account** was out of balance on 2026-08-23 (402 *Insufficient Balance*: generation
and both gates fail outright, dry-mode's chatter degrades to canned lines). **Funded again as of
2026-08-24** — `llm-probe` passes on text and on structured output.

Still missing from steps 3–5: the **question step**, deliberately — a question has to justify
itself against being a sentence instead, and none has yet. **Ambiguity by divergence** (sampling
the draft two or three times and asking only where the samples disagree) is unbuilt with it.
Nothing binds a `GoofTestCase` to its sentence beyond the name matching, and **the living copy of
the scenarios on the definition** waits for step 13, which would be the first thing to append to
it.

## Generated tests, and the call that writes them first

**The tests come from their own call now, before any implementation exists** — the change that
was handed to this session as next, landed 2026-08-25. `tests` used to be a sixth field of
`bundleSchema` beside `logic`, `state`, `controls`, `capabilities` and `view`, so one answer
carried an implementation and its acceptance criteria: a misread sentence was misread
identically in both files, the suite went green, and the only dynamic gate in the pipeline was
grading its own work.

What is there instead, in `packages/codegen/src/tests.ts`:

- **A separate call writes `logic.test.ts` and nothing else**, on a system prompt byte-identical
  to a generation round — one derived description of the platform rather than two.
  `MAX_TESTS_OUTPUT_TOKENS` is 24k, between a gate's 8k and a bundle's 32k.
- **The bundle call receives them as fixed input** and answers with the five sources. A round
  **cannot** edit or return a test file, and that is structural rather than instructed: the
  answer schema has no field for it, and the pipeline puts the written file back into every
  round's bundle verbatim. A model told its test failed will otherwise weaken the test.
- **The tests fix the interface.** Every `State` field the assertions read and every control id
  they press is what the bundle then has to provide, so the tests prompt spends words on plain
  names and on not importing files that do not exist yet.
- **The sentence-to-case-name check moved out of validation** into the call that writes the
  names. As fixed input it would have failed all three rounds identically over a quotation no
  round could reach; instead a missing sentence is asked for once more, naming it, and what
  never arrives is reported on the run (`GenerationResult.tests.missing`, warned by the job and
  the CLI) rather than failing the build.
- **A run with no tests at all stops before a round is spent** — `NoTestsWrittenError`. A build
  with no acceptance criteria is what this step exists to prevent.
- Its usage is metered like any other call, through `onTests`, and folded into
  `GenerationResult.usage` — so `usage.calls` is now rounds **plus one**.

**One real generation has now run through it**, against `deepseek-v4-pro` via `generate-goof`:
*"chat types !hype and a counter on the overlay goes up by one, and a button on my control panel
resets it to zero"*. **Two calls, converged on round one**, 33.8k in / 6.8k out, 109s, and it
compiled — `chat:read`, one control, an overlay.

What it demonstrates, which is the whole reason the change exists:

- The tests call wrote **four cases** — increment, repeat, a non-matching message, and reset —
  naming `state().count` and pressing `"reset"`.
- **The bundle then matched that interface.** `State` is `{ count: number }` and `controls.ts`
  declares `id: "reset"`. The tests chose the names and the code conformed, which is the
  direction of causation the change was for.
- The round passed them on the first attempt, so **no real repair round has yet been handed a
  failing test it may not weaken.** That path is covered by two scripted tests — one scripts a
  round that tries to answer with a weakened test file and asserts it never reaches the bundle —
  but not by a vendor.

**Making a round fail turned out to be the hard part**, measured 2026-08-29 —
[`measurements/2026-08-29-failing-tests/`](../measurements/2026-08-29-failing-tests). Two
`generate-goof` runs, each a vote-tally description with a behavioural trap the first bundle was
expected to miss; both converged on round one with the tests passing. Run 1's trap ("switch your
vote moves it, doesn't add one") was written as a case verbatim and round one got it right,
reset-clears-the-per-viewer-memory and all. Run 2's trap ("highlight whichever option is ahead,
tied means neither") never entered the test file at all: the tests call kept "which is ahead" as
a view computation rather than a state field, and `logic.test.ts` runs against `logic.ts` +
`state.ts` only. **Two things this pins down.** Tests-first is very good at round-one
convergence — the tests fix the interface and a strong model conforms. And **derived-display
behaviour is outside what tests-first can catch by construction**: the tests call correctly
declines to invent a state field for a pure function of already-tested state, and once it is in
the view, `runGoofTests` cannot assert it — the same shape of gap as `outward` sentences, one
axis over. A real repair round still wants a **multi-feature** description (Burning Chatter, the
one on record that failed round one, had six sentences and failed on an empty-list case).

**The multi-feature attempt was made on 2026-08-31 and did not produce one either** —
[`measurements/2026-08-31-web-path-multi-feature/`](../measurements/2026-08-31-web-path-multi-feature).
A 7-sentence raid-boss description (`!leave` keeps dealt damage, counting freezes after defeat,
idempotent join) through the **web path** this time — `generate-web`, which drives
`GenerationJobs` as the browser does. `deepseek-v4-pro` converged round one; forcing the rounds
onto `deepseek-v4-flash` at `low` got two rounds, but round one failed at **typecheck**
(`let defeatedBy = state.defeatedBy` inferred `null` under a `=== null` guard), which gates the
test run — so the repair round saw `tsc`, not a red assertion. This is now read as structural:
the tests pin the interface tightly enough that a weak model trips a type error before a
behavioural one. Also settled here: **approved sentences come back as verbatim case names**, and
the web path runs headless end to end.

What it cost, and the prediction it broke: **the tests call is round-shaped, not gate-shaped.**
16.8k in / 3.7k out to write the tests against the round's 17.0k in / 3.0k out, and on the second
run the tests call spent *more* output than the round it fed (3.6k against 2.3k) — the same order
of magnitude as the call it precedes, where the flow doc had it as small change beside a round.
It is not purely additive either: a round no longer writes a test file, and these rounds' 3.0k
and 2.3k output are well under the 9.1k of the `!fight` round measured before the split. Two runs
of one description, so how much is offset is still unmeasured.

**The cache story took two runs and went the other way**, which is the useful part of it. Run one
reported **0 cached on both calls**, 60 seconds apart on a byte-identical system prompt, and that
looked like proof of a real defect: DeepSeek gets no constrained decoding, so the vendor SDK
injects the schema as the **first** system message, ahead of ours — a request's leading bytes are
its own schema, and a prefix cache keying on leading bytes gives **every call shape its own
entry**. Triage, drafting, tests and bundles share nothing with each other, and the 98% measured
earlier is one round against another. That mechanism is real, read out of
`@ai-sdk/deepseek`'s `convertToDeepSeekChatMessages`.

**The zeros were cold start**, both schemas having changed that morning when `tests` left
`bundleSchema`. Run the same description again half an hour later and each shape hits its own
warm entry. So the first read — "the split costs the contract twice, every generation" — was
wrong, and the second — "it costs one cache entry, ignore it" — was wrong too, because it assumed
generations close together. **A streamer builds a goof now and then**, and DeepSeek clears
entries "within a few hours to a few days", so **cold is the normal case** and both calls paying
full price is what actually happens.

Cold, that inverts the rule everything else here was reasoned about: input cache-miss is **two
thirds** of the bill and output is one third.

So the fix was taken — `VendorSpec.schemaLeadsTheRequest`, in `packages/llm/src/vendor.ts`. Ask
for JSON with *no* schema, so the SDK's injected system message is the constant `"Return JSON."`,
and append the schema to the end of the prompt instead. The caller's system prompt is then at the
front where two calls that share one can share its cache, and the shape is validated here rather
than by the SDK — which was never enforcing it on this vendor anyway.

| same description, cold each time | tests call cached | round 1 cached | input bill |
|---|---|---|---|
| run 1, schema leading | 0 of 16,775 | **0** of 16,986 | $0.0446 |
| run 3, schema at the tail | 0 of 16,783 | **8,064** of 16,951 | $0.0343 |

**23% off the input of every cold generation**, about a cent at peak rates, and the round's hit
can only have come from the tests call forty seconds earlier under a different schema. It
generalises: any two calls sharing a system prompt now share its prefix, at the cost of one flag
in the vendor table.

**Unexplained, and left that way:** it recovers about half the 16.5k system prompt rather than
all of it — the same ~8k ceiling the round showed warm in run 2, where 100% was available. The
tests call has hit 16,768 in one go, so the size is reachable. Nothing here establishes why the
round does not, and a guess written down as a cause is how the first version of this paragraph
went wrong.

**`TESTS_REASONING` stays `high`, and that is now measured — by the one experiment here whose
numbers all pointed the wrong way.** Four descriptions through the new `tests-probe` at each
setting: `low` is 45% cheaper on output, twice as fast, writes *more* cases and more assertions,
and trips no lint ban or stray import. Every mechanical column says take it.

Reading the files says otherwise. Generating the bingo description both ways, both converging on
round one, tests written at `low` produced **a control panel with 26 controls** — `cell:0`…
`cell:24` fixed as twenty-five separate text boxes — where `high` produced the one multiline
"one square per line" field the hand-written goof uses. And `low` **dropped a clause of the
description**: nothing about chat, so the bundle declared no capabilities and the goof ignores
it. Both bundles passed everything, because the code conformed to its tests exactly.

That is the argument for this call being expensive, sharper than "cheaper is worse": **it fixes
the interface every later round is held to**, so a cheaper writer does not fail, it succeeds at
building something worse. The price is the wait — 386s against 180s — which a streamer pays
watching a screen. Artifacts and the probe logs are in
[`measurements/2026-08-25-tests-first/`](../measurements/2026-08-25-tests-first).

**A leaner system prompt for the tests call is off the table, on both counts.** It would give
that call a different prefix and throw away the cross-shape cache sharing just bought. And the
money is not there anyway — the prompt is 16.5k tokens of which the *derived contract surface* is
12.5k (76%), the worked example 1.9k and the rules 2.1k, so the only trimmable thing is the
contract itself. At one cold payment per generation a 10% cut saves about a fifth of a cent,
against a risk the repo has already priced: a round costs ten times that. Measured with
`contractSurface()`, largest first — `context.d.ts` 2.5k, `tokens.d.ts` 1.4k, `testing.d.ts`
1.3k, `schema.d.ts` 1.2k.

A bundle's `logic.test.ts` default-exports `GoofTestCase[]` and drives the goof from
outside — press a control, post a message, read published state. Both hand-written goofs carry
one, and `apps/runtime/test/bundleTests.test.ts` runs them, including against a deliberately
broken bingo to prove the runner reports failures rather than passing everything.

The driver is `runGoofTests` in `@goofs/platform-primitives`; it builds the *real* context, with
chat, TTS and the LLM stubbed at the far end, so nothing a test does reaches a vendor or costs
money. `generateGoof` takes the runner as an injected `runTests`, because `@goofs/codegen`
executes nothing it generates — `apps/runtime` owns the compile step and hands the capability in.

That path was inert when it landed: the prompt asked for `logic.test.ts` and the answer schema
in `generate.ts` had no field to carry it, so every generated bundle reached `runTests` with no
tests, and a bundle with no tests is reported clean. Fixed by adding the field, and
`packages/codegen/test/pipeline.test.ts` now drives `runTests` directly — it had no coverage at
all, which is why nothing noticed. The field has since been removed again, for the opposite
reason: the file now arrives from its own earlier call, and a round having nowhere to return
one is what stops it rewriting the test that failed.

Where it runs, and the limits that remain:

- **Generated code runs in a child process, not the runtime's.** `runBundleTests` spawns
  `testWorker.ts`, hands it the bundle over IPC, and kills it after 15s. A hang is a failed round
  naming the case that was in flight; a crash or an OOM costs one round instead of the process
  holding every live instance; and the child gets an allowlisted environment, so a bundle that
  reads `process.env` finds no credentials there. `process` is banned by lint as well — the two
  are independent, and reaching it as `globalThis.process` defeats only the first.
  What this is **not** is a real sandbox: generated code still runs as this user with this
  filesystem, kept off both by static lint bans. That stays the answer only while the person who
  typed the description is the person running the box.
- **`test.advance()` fires the goof's timers** (2026-09-29). It used to move `goof.now()` and
  nothing else, which made *"the card stays on screen for five seconds"* — a sentence a streamer
  approves, and nothing about it unreasonable — into a case no round could ever pass, so the
  repair loop kept buying rounds to fix a correct goof. `packages/platform-primitives/src/timers.ts`
  swaps the four timer globals for the duration of one case, keyed to the same logical clock
  `goof.now()` reads: `advance(5000)` fires everything due inside five logical seconds, in
  deadline order, settling between batches, at no real-time cost. `Date` and `setImmediate` are
  left real — a goof is expected to read time through `goof.now()` and express a delay as a
  `setTimeout` — and a goof whose `start` blocks on a timer now hangs rather than waiting it
  out, which the worker's 15s kill reports against the case that hung.
- **Every generation writes tests, including the CLI's.** Without scenarios they come from the
  description alone, which is weaker but is not nothing — the old behaviour was that a model
  answering the `tests` field with an empty string was not failed for it, so a CLI bundle could
  be "validated" having asserted nothing at all.
- **A repair round edits a working copy** (2026-09-29, `1c10eb4`). It used to answer with all
  five files again, which is the v1 habit the agent loop was meant to replace. Two measured
  reasons: in a 73.7s generation **two thirds of the wall clock was `submit_answer`** — the
  model emitting whole files at ~100-300 output tokens/second — and a round that re-emits
  everything can rewrite a file it was not asked to touch (which is how the 2026-09-28
  fullscreen-image goof ended up with two racing CSS animations and an invisible picture).
  `edit_file` is opencode's `edit`, adapted: a `file` **enum** so `logic.test.ts` and paths
  outside the bundle are refused, an answer schema of `{caveats}` only so there is nowhere to
  *return* a rewritten file through, and a **parse check** (0.22ms) rather than a typecheck
  (277ms) after each edit — the damage a replacement does is structural, and a per-edit
  typecheck on a 4GB VPS competes with the live overlay for something validation already
  catches at round end. **Measured on the first v2 production run** (2026-09-29, below): a
  repair round that made one edit cost **589 output tokens and ~10s**, and all nine `edit_file`
  calls across two repair rounds targeted `logic.ts`.

## The first v2 production run — 2026-09-29

`POST /goofs` on a real runtime against `MiniMax-M3`: the whole path the dashboard drives,
minus the browser. **Three rounds, `done`, 330s**, compiled, stored as
`def-857bb361` v1, installed as `inst-796f0622`, started and driven from outside its control
panel. Two things about it are worth more than the outcome.

**`edit_file` had never been on a vendor, and could not have been.** Its `newString` was
declared `z.describe("…")` — zod's namespace call with no type, a description attached to
nothing. The AI SDK converts every tool's `inputSchema` to JSON Schema before a request leaves
the process, and zod refuses: `Undefined cannot be represented in JSON Schema`, thrown inside
`prepareTools` before the first step, so **zero tool events and a `status: failed` that looks
exactly like a model giving up.** 189 green tests missed it because `execute` re-parses its
own arguments against a separately-written schema, and every test calls `execute`. Fixed, and
pinned by converting every tool's schema in `tools.test.ts` plus a field-level assertion in
`editFile.test.ts`.

**The measurement path was not running v2 at all.** `generate-web` and `revise-web` built
`GenerationJobs` without `tools`, so the Tier A battery would have measured the v1 one-shot
path while filing every artifact under a `v2-first-shot` tag — nothing distinguishes the two
from outside, since both produce bundles. One helper (`agentLoopTools()`) now owns the
`GOOF_AGENT_LOOP` switch for all three entry points, `generate-web` prints which pipeline ran,
and `agent-loop-wiring.test.ts` holds the sites to it.

**The cost story has a new failure mode.** Round 2's first attempt burned **405k input / 9.9k
output across 12 steps and never called `submit_answer`** — the step budget ran out mid-repair,
the answer was discarded and the retry redid it (25 tool calls). `submit_answer` being terminal
does not prevent this; the model uses its steps and never answers. Totals for the run: ~1.72M
input (59% cached) / 38.5k output over five metered calls, one of them the discarded attempt.

**And one defect got through everything.** The generated goof promises "the picture stays for
5 seconds then fades out" and does not fade — it cuts to nothing. `view.tsx` returns `null` as
soon as `imageUrl` is null, so the `motion("exit")` branch is unmounted on the same frame the
URL goes; and `hide()` publishes `{imageUrl: null, fading: true}` then `{fading: false}` in one
tick, so the intermediate state is never observed. The 5-second timer itself is correct
(measured live: up to 5.0s, gone at 5.0s). **Typecheck, lint, all five behavioural tests and
reading the diff all pass it** — the tests assert `imageUrl: null`, which is the part that
works, and a rendered transition is not a state value. Same shape as the 2026-09-28
racing-animation bug, on the same description. This is the case for the verification step.

## Step 13, measured — 2026-09-29

The revision path was the last v1-shaped round in the pipeline, and the goof above was the
test case. Feedback written the way a streamer writes it — what they see and what they want,
no diagnosis: *"when the picture goes away it should fade out over about a second instead of
just blinking out instantly."* Two of the real bugs were in the bundle and the model found
both from that sentence.

**It converged in one round, 66.8s, 61,015 in / 1,930 out**, and the fix landed in `logic.ts`
alone — `view.tsx`, `state.ts`, `controls.ts` and `capabilities.ts` came back byte-for-byte
identical. It solved the unmount problem without touching the view: keep `imageUrl` set through
the fade and put the clear on a 1s timer, which makes `view.tsx`'s existing `motion("exit")`
branch reachable for the first time. Promoted to the instance and driven from outside, because
"valid" is what the broken version also reported:

```
0.0s – 4.7s   imageUrl: /api/assets/picture.png   fading: false
5.0s – 5.8s   imageUrl: /api/assets/picture.png   fading: true     ← up while it dims
6.1s          imageUrl: null                      fading: false
```

**Four defects stood between the v1-shaped round and that result**, and the last one was not
where I looked first:

| | |
|---|---|
| revise round, tool calls | 36 and **no answer** → **5**, answered at t=13s |
| revise round, cost | 586k in / 54.6k out → **123k in / 1.7k out** |
| `edit_file` result | one line, and no tool reads a working copy — so a long round edited text that was up to three edits stale. Now returns the file when a change touched 8+ lines |
| stale-text error | "No change to apply, do not call this tool" was the wrong diagnosis; the model had usually already made the edit. It now checks whether the text is in the file *now* |
| retry correction | the **v1** text on both shapes — "reply with the JSON object this schema describes, keep every file compact" — which an edit-shaped round cannot follow. `answerAgainFor(editShaped)` in `retry.ts` |
| **output ceiling** | the real one. Every failing round landed on *exactly* 32,000 output tokens (64,000 retried), at 1.9 chars/token — prose, not code. The ceiling is per call and a v2 call is the whole agent loop, so thinking and every `edit_file` argument share it. Edit rounds get `MAX_EDIT_OUTPUT_TOKENS` (12k) |

**Still unproven, and it is the same gap as the paragraph above it:** the tests now assert the
fade's *state machine* and the live measurement agrees, but whether the pixels dim is a
rendered transition. The timing is proven; the dimming is not.


## What a generation leaves behind

**The generation event log** — `generation_runs` and `generation_events`, which replaced
`goof_generation_attempts` outright (migration `0010`). One run per `start()` call; a whole
generation is **two runs**, the draft phase and the build phase, with the review pause between
them in the browser. A run carries the description verbatim, an open-vocabulary `outcome`
(`built`, `drafted`, `refused`, `failed-*`), and its `definition_id` where one exists. Its
events are an ordered stream — `triage`, `draft`, `decision`, `triage-review`, `write-tests`,
`round`, `compile`, `install` — each with a status, token counts where a model was called, and
a kind-specific JSON `payload` (the triage verdict, the drafted sentences, a round's problems).
`round` and `compile` events also carry the bundle, so the near-miss that never converged is
kept, files and all. **`kind` is a bare string**: adding, removing or reordering a step needs no
migration, and the streamer-facing labels live in the web layer, not the schema. Every model
event also writes the paired `goof_usage_events` row, now carrying `run_id`, so "what did this
generation cost" is one query.

**And now how long it took** — `latency_ms`, stamped by the provider on every call
(2026-09-29, `77bf360`). The column existed, was typed and was written by the insert, and every
row in the database was null, because the nine call sites that log a usage row all passed
`usage` and none passed a time. That cost us: a 73.7s run had to be reconstructed from the gaps
between event rows. What came out is the single most decision-relevant fact about this pipeline —
**two thirds of the wall clock was `submit_answer`**, the model emitting whole files as
tool-call arguments at roughly 100-300 output tokens/second. The test worker was 2.7s and
compile 0.06s. Cost and latency are different functions and optimising one can be a regression
in the other; until now we were only measuring one.

This closes three gaps at once: a refused description now leaves a `triage` event (so a refusal
rate is countable), the streamer's edit-vs-approve is a `decision` event, and the round record
survives as before. What it still does not catch: a round that **throws** — a vendor error
mid-call — reports neither usage nor an event; the `retries` column exists but the pipeline does
not yet surface a count to fill it (the retry's tokens are in `usage`).

**Read back** from `generation_runs` / `generation_events`: refusal rate over `triage`
events against the ~3% break-even, parked capabilities ranked by how often they are asked
for, and the drafted-vs-approved diff per run with the heaviest rewrites first. Each run
links to its full event stream, round bundles and all.

**Retention:** `GENERATION_RETENTION_DAYS`, **off by default (`0`)**. Pre-launch there are no
real streamers and no real text, and `rm data/goofs.db` is the reset — a redaction pass that
runs over nothing every boot is ceremony. When it is a real number, `pruneGenerationHistory`
(called at boot) redacts every finished run past the window: the description and scenario text
leave the run and its event payloads, `files` blobs go, and the envelope (verdict, outcome,
token counts, `missing` capability, timings) stays, so refusal rate remains a question about
all of history. `redacted_at` marks it, migration `0011`. Turning it on is the only change
needed. The on-demand path is `deleteGenerationHistoryForStreamer`; it is also the path the
account-deletion flow that does not exist yet would take.

**Reading one back**: the bundle is a JSON column on `goof_definition_versions.files`, and the
same sources are also on disk under `apps/runtime/.goof-cache/<prefix>/<hash>/src/`. There is no
`sqlite3` binary on this machine and the live data sits in `goofs.db-wal` rather than the `.db`
file, which looks empty and four kilobytes; query it with `better-sqlite3` from inside
`packages/db`, where the dependency resolves. A failed run leaves no version row — read
`generation_events` by `run_id` (`kind = "round"` for the bundles) instead, and `generation_runs`
for the outcome.

## Deployment: none, and what that buys

**Not deployed. One laptop, not on GitHub, no users, no streamers, no data anyone would miss.**

- **Breaking changes are free.** Contract changes, `GoofContext` additions and removals, schema
  migrations, renames across every package — take them now. There is nobody to break.
- **The database is no longer disposable, as of the first generated goof.** The condition was
  that everything in it be reproducible from seed, and `seedContractGoofs` rebuilds only the two
  contract goofs from `goofs/`. A generated definition, its version, its instance and its
  generation rounds exist in `data/goofs.db` and nothing on disk can rebuild them: **a wipe now
  destroys work.** This is the moment the condition said to notice. Wiping is still fine if you
  accept losing generated goofs — which today is the honest trade, they are experiments — but it
  is a decision now, not a free action.
- **The "point of no return" reasoning has started to bind.** The goof-facing contract is the
  expensive thing to change once bundles are generated and stored, and one now is. A contract
  change today invalidates a goof nobody would mourn, so the cost is still roughly zero — but it
  is no longer zero by construction, and it rises with every goof generated from here.

Free to break is **not** free to spend — `.env` holds real credentials and TTS/LLM calls are real
money.

**This ends on an explicit say-so.** Arthur will state when the project moves to staging or
production. Until then assume all of the above holds; after, assume none of it does.

## Known incomplete, deliberately

- **Takes have never run against a real generated goof.** `TakePlayer` replays a
  `logic.test.ts` case against the live instance; it is verified end to end against the seeded
  fixtures (`rehearsal.test.ts`), but no goof generated through the web path has been rehearsed
  this way. **Phase 2 is built** (`docs/Rehearsal.md`): `GoofTest.beat()`,
  `GoofTestCase.demonstrates`. What is unproven is a *vendor* writing a beat-paced file with
  the first case as a real headline take; the seeded spotlight fixture has the markers by hand
  and is ordered headline-first. The scenario and tests prompts now ask for the signature
  moment first and case one to carry ≥2 beats; the panel folds the sub-2-beat cases into
  "quick checks". **Phase 3** (streamer-authored takes — edit steps, "record a take", replay a
  slice of real chat) is **deferred**, not merely unbuilt: the decision is that good generated
  takes cover the need.
- **Take pacing.** A beat-paced case pauses on `test.beat(...)` only; a case with no beats paces
  every action and collapses a run of identical consecutive ones. Auto mode waits a fixed beat
  plus a rough bump when a line was spoken — idle detection is still the first cut
  (`docs/Rehearsal.md` open questions).
- **Chat filtering filters nothing.** The seam is wired into every instance
  (`FilteredChatSource`) and passes everything through. What is missing above it is config:
  policy is meant to be per-instance and streamer-configured, and there is no column, no panel
  surface, and no default policy. `resolveChatFilter` already takes the instance id, so the work
  lands in one function.
- **A triage verdict is stored and read back.** Every description is on a `generation_runs` row
  with its verdict, sentences and outcome; the rows are the source of truth for refusal rate,
  parked capabilities and draft edits. `pruneGenerationHistory` can redact the words past a
  window and keep the counts, but retention is **off by default** and stays off pre-launch
  (see "What a generation leaves behind"). Still open: the parked list is ranked demand but
  nothing acts on
  it, and — when retention is eventually on — it only runs at boot (fine: a streamer builds a
  goof now and then, not on a schedule).
- **Nothing prices a usage row.** Rows hold raw characters and tokens because the conversion rates
  are an open question in [Business Model](Business%20Model.md), and a placeholder currency figure
  on a streamer's screen would be believed. Pricing can read history — vendor and SKU are on every
  row.
- **`generate-goof` still spends unattributed, keeps no rounds, and is neither triaged nor
  scenario-gated.** The CLI calls `generateGoof` directly rather than going through
  `GenerationJobs`, so metering, the generation event log, the triage gate and the scenario
  step are all web-path only. A CLI bundle therefore also has no spec on its version row. It
  does still write the bundle to disk, which is the reviewability the log gives the web path.
  Skipping the gates is defensible for the CLI specifically — deliberately generating from a
  description triage would refuse is a thing to be able to do — but it is a divergence, not an
  exemption someone decided on. `generate-web` is the headless path that *does* go through
  `GenerationJobs` — triaged, scenario-gated, metered, logged — for measuring the web path
  without a browser. **Arthur's standing objection (2026-09-08):** a `generate-goof` run spends
  real tokens writing a bundle and then leaves nothing to open — no definition, no instance, no
  panel — so the one thing you'd want after a paid generation, poking the goof on the platform,
  is exactly what it can't give you. `generate-web` is the workaround, not a fix; the CLI path
  storing its result (behind a flag, unlisted) is still unbuilt.
- **A round that throws is metered when the vendor says what it cost.** An unusable answer now
  arrives as `LlmAnswerUnusableError` carrying its usage, is retried once, and is recorded as a
  billed round if the retry fails too — see the costs section. What is still uncovered is a
  vendor that reports *no* usage on a failure: the row is written with zeroes, which is honest
  but is not the number. And a transport error mid-call still costs whatever the vendor counted
  before it dropped, which nothing can see.
- **Validation says a bundle is well-formed, never that it is right** — beyond its own
  `logic.test.ts`, which is asked for a case per approved sentence but not for any particular
  assertion inside it. The name is still the whole of the binding between a sentence and the
  case that is supposed to check it.
- **A `GoofTest` cannot observe the goof posting in chat.** The handle exposes `state`,
  `spoken`, `pool`, `controls` and `logs` — so an `outward` sentence, the one kind the whole
  scenario flag exists for, gets a case that cannot assert the thing it names. It is the one
  gap that showed up while writing the tests-first call, and closing it is a `posted()` on
  `GoofTest` plus the same in `runGoofTests`.
- **A `GoofTest` cannot observe the overlay either**, and that one bit on 2026-08-29: a
  described "highlight whichever option is ahead" is a pure function of state that the tests
  call correctly keeps in the view, where `runGoofTests` — `logic.ts` + `state.ts` only — cannot
  reach it. So a whole class of described behaviour ("show the winner", "show percentages")
  produces a bundle no generated test constrains. Sibling of the `outward` gap above; no clean
  fix, since forcing derived values into state to make them testable is the wrong trade.
- **`llm.generateObject` has no caller in a shipped bundle** — exercised only by tests.
- **Two of three LLM vendors have never answered a real call.** DeepSeek has. Anthropic and OpenAI
  are unproven on exactly the axis the three differ on: structured output.
- **`goof_usage_events` grows without bound**, like `generation_runs` / `generation_events`.
- **Auth is real now: Twitch OAuth sign-in + DB-backed sessions** (`apps/web/src/lib/auth.ts`).
  One grant carries the chat scopes too, so there is no separate "connect chat" step. `/`,
  `/create` and `/control/*` require a session; the instance routes and `/api/goofs` check
  ownership; the runtime takes the streamer per generation request. The seeded `STREAMER_ID`
  row is claimed on the first matching sign-in, so `twitch-probe` and the contract goofs keep
  working. **Done 2026-09-20:** per-streamer `TwitchSources` registry replaces the boot-time
  single auth session, so a second real streamer goes live through their own tokens rather
  than `env.streamerId`'s. **Still open:** the OAuth start route has no rate-limit or
  `force_verify`.
- **Asset library.** `/api/assets` (+ `assets` table) is the upload path now: per-streamer,
  typed `image`/`audio`, 12MB per file, a 250MB-per-streamer quota, and the control value is a
  `/api/assets/<id><ext>` URL. The `image` and `audio` control kinds both draw from it — the
  panel shows the streamer's existing files of the matching kind plus an inline upload.
  **Management screen landed** (`apps/web/src/app/_home/AssetLibraryView.tsx`, the dashboard's
  "Assets" section): browse with an all/images/sounds filter, image thumbnails and audio
  players, drag-drop / multi-file upload, inline rename (`PATCH /api/assets/<id>`), delete, and
  a quota meter (`assetUsage`). Rename/delete do **not** propagate to control slots already
  pointing at the URL — same as before, noted in the schema. `/api/uploads/*` stays for old
  stored URLs and the traversal-guard test.
- **Audio control kind + `goofs/soundboard`.** Pressing an `audio` control plays its assigned
  clip through the overlay's audio path (`RuntimeEvent` `audio` variant; the overlay routes it
  through `OverlayAudio.play` on a `sfx:<controlId>` channel, no analyser). No capability — a
  streamer-pressed clip is not external reach. `goofs/soundboard` is the third contract goof:
  twelve pads, no view, no state, empty manifest. A goof with no `view.tsx` is handled —
  `InstanceSnapshot.hasView` tells the overlay host to mount nothing and just hold the socket
  open for `audio` events.
- **Goof-triggered playback.** `goof.audio.play(controlId, { gain?, loop? })` and
  `goof.audio.stop(controlId)` — a goof deciding *itself* to play a clip assigned to one of its
  own `audio` controls (a fanfare on a pick, a music bed under a segment). Declared as the new
  `audio` capability, because deciding to make a sound is a different act from wiring a pad the
  streamer presses — the same split as `chat:send` from `chat:read`. The goof still never sees a
  URL: the platform resolves it from the named control. `RuntimeEvent` carries `gain`/`loop` on
  the `audio` variant and a new `audioStop` variant. `goofs/spotlight` exercises it — a "Pick
  fanfare" `audio` control fired from its reroll handler, asserted in
  `apps/runtime/test/contract.test.ts`. The overlay inserts a `GainNode` on every clip (unity
  when unset), covered by the existing `test:browser` run; `loop`/`audioStop` actually looping
  and stopping in real Chromium is **not** browser-tested — that needs a served clip the
  fixture does not have. **Still deferred** (in [Implementation
  Plan](Implementation%20Plan.md) → Further out): parallel/layered audio for goofs — today one
  channel per control, newest restarts it, and whether the answer is an `overlap` flag or named
  simultaneous tracks is an open design question that wants research first; a clip that fires on
  a *stream event* (needs an event source); multi-clip / repeating asset controls; video
  assets. (The *asset*-management screen has landed — see the Asset library bullet; what stays
  deferred here is layered audio.) `tts.speak` and the `audio` kind are still the only two ways
  the platform makes sound.
- **`goof.audio.play(controlId, { await? })`.** Mirrors `SpeakOptions.await`: resolves on
  dispatch by default, or when the overlay reports the clip actually ended if a goof opts in —
  what a revision to `Chat Vote Bars` needed and could not have (fanfare-then-announcement) came
  from `audio.play` having no completion signal at all, only reordered dispatches. New
  `ClipDirector` (`packages/platform-primitives/src/audio.ts`) plays the same role
  `SpeechDirector` does for speech, minus the channel budget — nothing throttles a goof firing
  its own clip the way chat volume throttles TTS — so it is just id issuance plus an
  await-or-timeout. New wire types: `RuntimeEvent`'s `audio` variant carries an `id`, and
  `OverlayEvent` gains `audioEnded` alongside `speechEnded`. `goofs/spotlight`'s fanfare call
  updated to `void goof.audio.play(...)` since the call is now a promise; behavior unchanged.
  Unit-tested in `packages/platform-primitives/test/audio.test.ts`. **Now used**: `revise-web`
  re-run against `Chat Vote Bars` converged on round one and correctly wrote `await goof.audio
  .play('fanfare', { await: true })` before the announcement.
- **`bundleSchema.caveats`.** What the original `Chat Vote Bars` revision exposed one layer up
  from the SDK gap above: the round that wrote it *knew* the fanfare-then-TTS ask exceeded what
  `audio.play` could do at the time — its own code comment said so — but had no field to put
  that in, only a bundle that had to converge to valid-and-passing. The changelog it produced
  read as full success because `writeChangelog` (`packages/codegen/src/changelog.ts`) never
  sees code, only the scenario diff and the streamer's feedback — and the scenario is the
  streamer's own sentence, appended verbatim (`generation.ts`'s `runRevision`), never walked
  back to match what was actually delivered. Triage does not catch this class of gap either:
  it checks capability *namespaces* (`implementedCapabilities()`) against the request, and
  `audio` existing as a namespace was never the problem — this needed reasoning at the
  method-option level, which is exactly the depth triage is deliberately kept out of reaching
  (`TRIAGE_REASONING = "none"`, ~3% of a round's cost). Only the round itself, reading the full
  doc-commented SDK surface, was ever positioned to notice.
  Every bundle-writing call (`generateBundle`/`repairBundle`/`reviseBundle`) now answers with a
  required `caveats: string[]` alongside the files — empty means every approved sentence was
  fully delivered, non-empty names what fell short, in the streamer's terms. Required rather
  than `.default([])`, matching `bundleSchema`'s existing all-required convention: an optional
  key is exactly the OpenAI-compatible-vendor risk that convention exists to avoid. Carried
  through `GenerationResult.caveats` (the winning round's only) and, on a revision, into
  `writeChangelog`'s prompt — a non-empty list gets its own "Where it fell short" section
  instructing the changelog to hedge rather than restate the request as accomplished. Logged on
  the `changelog` event for traceability. Not surfaced to the streamer as its own field yet —
  folding it into the changelog text was the smallest change that fixes the overclaiming
  without a schema migration; a dedicated caveats column is future work if a changelog line
  turns out not to be visible enough.
  **Does not reduce spend on a doomed run** — a round that ends up flagging a caveat still cost
  what any round costs, since the model cannot know it's stuck until it has read the request
  against the real SDK, which is what writing the round *is*. That is a different problem,
  already handled elsewhere: triage keeps a wholly-impossible request from reaching a round at
  all, and `GenerationResult.stuck` (identical `problems` two rounds running) stops the repair
  loop from burning its full budget on a test that can never pass. Caveats is about not
  overclaiming a round that *did* converge, not about controlling spend on one that can't.
- **The logged-in home is a dashboard app shell** (`apps/web/src/app/_home/`): top bar with a
  goof-token pill and an account menu, a nav rail, one section at a time. Real: the goof list
  (with working start/stop and a live overlay thumbnail per card), the raw per-streamer usage
  counts (`streamerUsage` over `goof_usage_events`), the Twitch identity, and the **Assets**
  section (real media library — browse/upload/rename/delete, see the Asset library bullet).
  **Mocked and labelled in the UI:** the goof-token balance (`mockTokenBalance` — no billing period or rate exists,
  Business Model open questions), the whole Library section (`lib/library.ts` — `goof_definitions.visibility="library"`
  is unused), and the Settings panel. The sections are client-side view switches, not routes —
  they become real routes under a shared layout once one earns a deep link. The describe box
  carries its text to `/create?describe=` rather than generating in place.
- **No true sandboxing of generated code.** A bundle's *tests* now run in a killable child
  with a scrubbed environment, which is what makes a browser-triggered generation safe from a
  `while (true)`. A goof running for real still runs in the runtime's process, and neither case
  is confined by anything but the lint bans. Explicitly out of MVP scope; the capability-passing
  contract is what keeps it a swap rather than a rewrite.

## Next, in dependency order

> **Rewritten 2026-09-29.** The list below used to be the 2026-09-04 set, whose top item had
> already been dropped three weeks later. This is the single place a next session should read
> for "what is left" — the session docs keep their own next-step lists as a record of what was
> believed when they were written, and both point here.
>
> **Items 3 and 6 are done** (2026-09-30), and are kept in place struck rather than renumbered:
> what is left is 1, 2, 4, 5 and 7, in that order.

**1. The Tier A battery has never run on v2.** It is unblocked and it is the gate everything
else is compared against. Until 2026-09-29 it could not have: `run.sh` shells out to
`generate-web`, which built `GenerationJobs` without `tools` and therefore measured the v1
one-shot path while filing every artifact under a `v2-first-shot` tag. All three entry points
now take `agentLoopTools()` and `generate-web` prints `pipeline=` in its header.

```bash
LLM_PROVIDER=minimax ./measurements/2026-09-20-pre-v2-benchmark/run.sh \
  --tier A --attempts 1 --tag v2-first-shot
```

~$0.50–3.50, 8 cases, ~10–15 min. The v1 baseline it diffs against is
`measurements/2026-09-20-pre-v2-benchmark/runs/v1-first-shot/` (2/8 first-shot, high variance).
**Smoke first, though**: the two production runs on 2026-09-29 both converged and one of them
in a single round, so the honest prior is better than 2/8 — the measurement is for the number,
not for the expectation of a regression.

**2. Rounds 2+ of a revision are unverified against a real failing repair round.** The ceiling
fix (`MAX_EDIT_OUTPUT_TOKENS`, 12k) exists because three repair rounds burned exactly 32,000
output tokens each and never answered, and no revise round has needed a repair round since —
round 1 has kept converging first try. A revision whose round 1 *fails* is the only way to
exercise it. Cheapest route: a feedback sentence the tests call will fail on round 1, or
`--attempts 1` on a description that reliably fails.

**3. ~~A test file that does not typecheck is unrepairable.~~ Built 2026-09-30.** A run died on
`logic.test.ts: Property 'restart' does not exist on type 'GoofTest<State> &
TwitchTestSteps'` — invented by the tests call, surfaced after a round was paid for, in a file
no round may touch. `typecheckTestsFile` (`packages/codegen/src/typecheck.ts`) now runs the
compiler over `logic.test.ts` **alone**, before any bundle exists, and `writeTests` / `reviseTests`
ask once more naming whatever is wrong. What it can reach without the bundle is the SDK surface,
which is the defect class: an invented handle method, a wrong argument type, a name the SDK does
not export, a `twitch:*` step on a goof that did not pick Twitch, a default export that is not
`GoofTestCase[]`. 50–150ms and no tokens; one extra model call when it fires, against a run's
worth of rounds when it does not. **What is still not decided:** a file that is still broken
after the correction is *reported* (`WrittenTests.typeProblems`, on the `write-tests` event and
the console) rather than fatal, and the run proceeds into a repair loop that cannot converge on
it. Failing there instead would cost one streamer a generation over a defect they cannot see,
which is the trade `missingScenarioCases` has always made — but it is also two rounds of real
money per occurrence, and that is Arthur's call, not a bug to be fixed on the way past.

**4. The verification step.** Nothing in the pipeline looks at a *rendered transition*. Two
receipts now: the fullscreen-image goof's fade (its timing is now proven by a live run, its
dimming is not, and the tests can only ever see the state machine) and the 2026-09-28 racing
animation. Still the highest-value unbuilt thing in the product, and it is not codegen.

**5. Dashboard and ops, none of it blocking a measurement.** `GET /api/generations` for the
History section (which still shows three hand-coded rows, and cannot tell a paused run from a
stuck one); the polling → SSE swap; orphan recovery, so a `tsx watch` reload stops leaving rows
at `outcome: null` forever. Items 4, 6 and 7 in the session doc's open list.

**6. ~~`GET /goofs/jobs/:id` has no ownership check.~~ Built 2026-09-30.** It returned any job to
any caller — description, drafted sentences, per-round problems and the whole tool timeline — and
has since before 2026-08-28. `GenerationJobs.get` now takes the requesting streamer and reports a
mismatch as **absent**, matching `cancel`; the route requires `?streamerId=` (400 without, 404
for someone else's, never a 403 that would confirm an id exists) and the web proxy takes it from
the session rather than the browser. The streamer id is a **required argument** rather than an
optional filter, so a future `extend`/`restart` route cannot resolve a job without saying whose
it wants. `apps/runtime/test/job-ownership.test.ts` goes through HTTP rather than the method,
because the defect was the route's shape; three of its four assertions fail against the old code.

**7. Unpriced, and untestable without rates.** The platform type surface is 20.5k tokens and 64%
of a repair round's input — the one large thing left. Whether `lookup` can replace it is the
original v2 thesis and has still never been measured. It is a *price* lever (~0.4s of prefill),
not a latency one. `docs/Business Model.md` has no MiniMax rates, so nothing here can be costed.

**Historical, settled, kept because the reasoning is reusable:** a repair round handed a failing
test finally happened 2026-09-04 and it was not the code — dropped as a top item. Seven
real tests-first generations converged on round one or two; the eighth ran three rounds against
one unresolved assertion because `goof.audio.play` was called with no clip ever assigned, an
unwinnable test rather than weak code. `packages/codegen/test/pipeline.test.ts` covers "a
round may not weaken a test" and both stagnation shapes with scripted providers, and that
stays the coverage. See
[`measurements/2026-08-31-web-path-multi-feature/`](../measurements/2026-08-31-web-path-multi-feature).

**Also settled by those runs:** the web path works headless (`generate-web`, which drives
`GenerationJobs` the way the browser does), and **approved sentences come back as verbatim case
names** — the property untested since `tests` left `bundleSchema`.

**A goof clearing its own state at startup is now a rejected bundle** —
`goof/no-reset-on-start` in `rules.ts`, landed 2026-08-31. It flags a `goof.state.publish`
reached from `start`'s body or a plain helper; a publish is legitimate only inside a callback
handed to a call (`controls.on`, `chat.onMessage`, `setTimeout`). Flows through `validateBundle`
as a repair-round problem like the other bans. The SDK doc comment on `state.publish` and the
authoring prompt say it too. Known false positive: a handler hoisted to a name and passed by
reference — the generator inlines handlers, so the shape does not arise. **Still open:** the
stored Burning Chatter goof has the reset-on-start code and nothing regenerates it.

**Checking a drafted sentence against the capability list — considered and not being built
yet (decided 2026-08-31).** The scenario probe caught drafting inventing a capability that
does not exist (*"if the chosen viewer leaves chat"* — there is no leave event or presence
anywhere), and the second pass skips untouched sentences, so approving a draft as written is
the one path into a build with no gate on it. But: it was **one** instance, on
`deepseek-v4-pro` — the *stronger* model, not flash — and it has not recurred across the two
later probe runs. A cheap static check cannot reliably match free-text sentences against a
capability list (the invention names no capability); the reliable version is triaging every
sentence, a model call on every build to catch a rare miss. This is exactly the "a rule
written from one sample" the M6 section argues against. Revisit when capability-invention
starts recurring; expect it to shrink as models improve.

**The request log is built** — `generation_runs` / `generation_events`, landed 2026-08-31.
`pruneGenerationHistory` is wired but retention is off until launch. See "What a generation
leaves behind" and the "A triage verdict is stored" bullet.

**The escalation UI is built** — `GenerationJob.failingScenarios` and the "It couldn't get this
right" branch of `CreateForm`. A non-converging run now names the streamer's own sentences and
sends them back to the review screen to reword, rather than showing `logic.test.ts:0: …`. Not
yet exercised by a real vendor: seven tests-first generations have all converged (see "M6,
precisely"), so a real run reaching this screen has not happened — the path is covered by a
scripted test that fails one case on purpose.

Start here instead:

1. **Run step 13 against a real vendor.** Done — `revise-web` converged on round 1 for a
   "Chat Pick" instance with feedback *"Also show how many messages have been counted toward
   the next pick on the overlay"*. v2 stored with changelog *"The overlay now shows how many
   messages have been counted toward the next pick."* 6m22s wall, 48,970 in / 32,475 out.
   One `withOneRetry` fired mid-run for a parse failure and recovered. A second attempt on
   the same input failed when `reviseTests` filled its 16k output cap without producing
   JSON — model-budget non-determinism, not a code defect. Logs and round artifacts in
   [`measurements/2026-09-18-minimax-vendor/`](../measurements/2026-09-18-minimax-vendor).
2. **Re-run the judgment probes against a second vendor.** Done — MiniMax-M3 added as a
   second vendor on 2026-09-18, on the Anthropic SDK surface with structured output via
   `generateText` + manual JSON parse (the SDK's Anthropic provider rejects
   `MiniMax-M3`'s `tool_use`-less structured-output shape with a warning). Triage on the
   20-case battery: DeepSeek-pro 17–19/20 (median 18), MiniMax-M3 19–20/20 (median 19) —
   MiniMax is faster (~2× median latency) and its misses are flaky rather than systematic.
   Drafting remains DeepSeek-only.

Still open, unchanged: `docker compose build` has never run. The Twitch write path is unexercised.

## Step 13 and the library

**Revising a running goof is built** — feedback in, a new version out, the old one kept.

- **`POST /api/instances/:id/revise`** takes a sentence of feedback. It becomes one new approved
  scenario (appended, `edited`), triaged like any step-5 edit; then `reviseTests` rewrites
  `logic.test.ts` with the previous file as the anchor (unchanged sentences keep their cases),
  `reviseBundle` edits the running bundle as round one, and repair rounds after that are
  ordinary. On success `storeGoofVersion` writes **version N+1 into the same definition** —
  `generation_runs.basis` and `goof_definition_versions.parentVersion` record the lineage — and
  a cheap `writeChangelog` call fills `goof_definition_versions.changelog` in stream terms.
- **Why the tests are rewritten here and frozen everywhere else.** The invariant is not that
  the file never changes — it is that **the round which has to satisfy a test cannot write
  it.** Three mechanisms hold that inside a round: the answer schema has no field for a test
  file, `edit_file`'s `file` enum does not contain `logic.test.ts`, and the pipeline writes the
  fixed file back over the working copy afterwards. A revision is the one case where the
  criteria genuinely move — the streamer's new sentence is a promise, and a promise with no
  case behind it is unchecked — so `reviseTests` rewrites the file in a **separate call that
  runs before the round**, and the round still cannot touch it. Measured 2026-09-29: five
  cases kept, one added, none removed.
- **Round one is edit-shaped** (2026-09-29). It used to answer with `bundleSchema` — all five
  files, re-emitted — while `buildRevisePrompt` closed with the instruction `1c10eb4` was
  written to remove: *"Answer with the complete bundle again — every file, including the ones
  you did not touch."* That was the highest-risk round in the product and the last one still
  on the v1 habit. See "Step 13, measured" below.
- **The instance is not repinned.** The job ends with `definitionId` + `revisedVersion`, and a
  **Versions & changes** panel on the control panel lets the streamer read the changelog, then
  "Switch to this" (promote) or switch back (rollback). `GoofManager.repin` rebuilds the
  instance against the target version, prunes stale control values, and resets goof state
  **only when `state.ts` changed** — the panel warns before that.
- **Library goofs fork first.** `canReviseInPlace` is false for a `visibility: "library"`
  definition, so "ask for a change" on a library instance calls `POST /api/instances/:id/fork`
  (`forkDefinition` → a private definition, v1 a byte copy, `goof_definitions.forkedFrom` set,
  instance repinned to it), then revises the private copy.
- **The library is real** — `GET /api/library` lists `visibility: "library"` definitions (the
  three contract goofs today), "Add to my goofs" is `installFromLibrary` (a fresh instance at
  the latest version), and the `_home` "Library" section renders it. Installation is
  **one-per-definition**: `listLibrary` reports the streamer's existing instance as
  `installedInstanceId`, the card then reads "Open", and `installFromLibrary` is idempotent
  (a second add returns the existing instance, `alreadyInstalled: true`). Moving a generated goof
  into the permanent library is still a manual step (edit `goofs/`, add to `CONTRACT_GOOFS`);
  the library query is a plain `visibility` filter so a future "promote to library" flip is one
  line.
- **The living scenarios exist** — `goof_definitions.scenarios`, rewritten on every store,
  read back by `definitionScenarios` with a fallback to the latest version's frozen
  `spec.scenarios`. This is what a revision starts from.
- **Deleting an installed goof** — `DELETE /api/instances/:id` after a `GET
  .../delete-impact` the confirm dialog reads its wording from. `GoofManager.forget` stops
  and evicts the runtime; `deleteInstance` drops the row (state cascades) and, for a
  **private** definition with no instance left, the definition and every version too
  (`generation_runs.definition_id` is nulled, so spend history survives). A **library**
  definition stays and re-installs in one click. The `DeleteImpact` (`kind`, `versionCount`,
  `forkedFromLibrary`, `revised`) drives a plain confirm for a library goof and a
  type-the-name confirm for a custom one. One "Customize" button in the "Your goofs" header
  (`YourGoofs`) puts the grid into a customize state — that is where a delete badge appears on
  each card, and where future manage-not-operate actions go. Not in the everyday Start / Open
  / Copy row.

**Not done:** feedback is appended verbatim rather than drafted into a scenario (a review
screen for the amended set is the refinement); a revision that conflicts with an approved
sentence escalates through the ordinary non-convergence path but has not been seen.
`test:browser` still passes 3/3 —
`repin` reuses the existing `lifecycle` event.
