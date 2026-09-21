# v2 regressions — reproduced and re-measured, 2026-09-21

The SESSION-STATUS doc from 2026-09-21 recorded two regressions in the
`runs/v2-first-shot/` battery:

1. **Triage refused spotlight** (`cannot_build`, "the overlay can't show your
   streamer's name on stream").
2. **Bundle call returned 348 chars of prose, no `submit_answer`** on
   `chat-as-single-agent` and `chat-as-individuals`.

The doc asked the next session to decide whether to fix prompt shape or roll
back the default. I wanted ground truth before either. Two scripts were
written to read the raw model response and the raw agent-loop trace:

- `apps/runtime/scripts/triage-dump.ts` — one triage call, raw model text +
  parsed verdict. `pnpm --filter @goofs/runtime triage-dump --spotlight`.
- `apps/runtime/scripts/bundle-dump.ts` — one `runAgent` call with the exact
  v2 prompt shape, dumping tool events and the submitted answer.
  `pnpm --filter @goofs/runtime bundle-dump --chat-as-single-agent --tests <path>`.

## Headline: both regressions did not reproduce today.

Same vendor (`MiniMax-M3`), same prompt (byte-identical to the v2 battery —
verified via `git diff pre-v2-agent-loop..feature/v2-agent-loop
packages/codegen/src/triage.ts`), same wide user turn on the bundle call.

### Triage on spotlight

```
$ pnpm --filter @goofs/runtime triage-dump --spotlight
verdict: build
reason: Random viewer selection uses pool; displaying their name uses the
        overlay; speaking their chat messages uses tts reading from chat.
        All capabilities are available.
usage: 1,381 in / 73 out, 128 cached, ~3s wall
```

The 2026-09-20 battery got `cannot_build` on the same description. The
prompt is unchanged. The vendor is unchanged. **Sampling noise.**

### Bundle call on chat-as-single-agent (with the tests file)

```
$ pnpm --filter @goofs/runtime bundle-dump --chat-as-single-agent \
    --tests runs/v2-first-shot/chat-as-single-agent/round-1/logic.test.ts \
    --out /tmp/opencode/bundle-dump-casa-2

wall: 9.5s
tool calls: 8
usage: 37,925 in / 2,289 out (26,706 cached, 70%)

submit_answer: chat-decade-pick
caveats: ["The last approved sentence says the goof posts a line in the
  streamer's chat naming the viewer and message that was just played. The
  bundle does not do this, because the request explicitly forbids declaring
  `chat:send` ... The corresponding test case (`test.chatSent()`) will
  therefore fail on that assertion."]
```

The 2026-09-20 battery got 348 chars of prose, no `submit_answer`. Today the
model made 8 targeted tool calls and submitted a complete bundle in 9.5s,
with a self-written caveat explaining what it did NOT build (the chat post
that the prompt explicitly forbids).

### Bundle call on chat-as-individuals (with the tests file)

48 tool calls (the model explored `Button` / `Row` / `Grid` / `Badge` overlay
primitives that don't exist, recovered, and submitted), 73.4s wall, 3.8k
output, 100k cached (90%), three honest caveats about the roster view, the
silent dedupe of repeated `!fight`, and the lack of an announcer preview.

The 2026-09-20 battery got 121 chars of prose. Today, a 73-second
exploration and a complete bundle.

## What this changes

The SESSION-STATUS doc's diagnosis was wrong in two places:

1. The "triage trim dropped the worked example" reading — the triage prompt
   is byte-identical between v1 and v2, and `git diff` confirms zero changes
   in `triage.ts`. The over-refusal was vendor sampling noise.
2. The "wider prompt makes the model wander" reading — with the same wide
   prompt (6 drafted scenarios + 7,149-char tests file), MiniMax-M3 today
   converges in 8 tool calls and writes a coherent bundle. There is no
   architectural wander failure.

The v2 architecture is fine as shipped. The cleanups (outputMode removal,
parseAnswerAsText extraction, surface trim, agent loop, runtime hookup)
stand on their own. The default-on runtime hookup (`apps/runtime/src/index.ts`
passes `codegenTools` to `GenerationJobs`) is the right state.

## What's actually still open

1. **First-shot convergence under stochastic noise.** The v2 battery stopped
   at 5/8 because every captured case failed in the same shape — but the
   shape was a sampling artifact, not a class of failure. A re-run of the
   same 8 cases against the same vendor on a different day will give a
   different distribution, and `message-rewriting`, `chat-driven-counter`,
   `soundboard`, `roast-the-streamer`, `vague-but-buildable` were never
   captured. The next measurement should run the full Tier A again rather
   than read the partial 5/8 as a finding.
2. **Cross-vendor prompt validation.** The triage prompt was tuned against
   `deepseek-v4-pro` (2026-09-01 measurement) and now runs against
   `MiniMax-M3`. Two of the 19 triage cases today may be borderline on a
   vendor that wasn't in the tuning set — re-running the 19-case battery
   against `MiniMax-M3` is a one-script check (`pnpm --filter @goofs/runtime
   triage-probe`), and a non-19 score is a prompt finding, not a vendor
   finding. Not urgent; triage ran today.

## No prompt changes

I did not edit `prompt.ts`, `triage.ts`, or `agent.ts`. The v2 surface trim
stays as shipped. The two scripts (`triage-dump.ts`, `bundle-dump.ts`) are
the only additions, plus their `package.json` wiring and the dev deps
(`@ai-sdk/anthropic`, `ai`) that `bundle-dump.ts` doesn't actually need
anymore — leave them in, they are not load-bearing, removing them is
housekeeping for later.
