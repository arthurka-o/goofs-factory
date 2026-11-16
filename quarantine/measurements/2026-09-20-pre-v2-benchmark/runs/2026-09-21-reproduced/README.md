# 2026-09-21 re-measurement (one-shot, by hand)

The SESSION-STATUS doc at the root of this measurement folder recorded two
v2 regressions from a partial Tier-A battery:

1. `spotlight-worked-example` refused by triage (cannot_build).
2. `chat-as-single-agent` and `chat-as-individuals` bundle calls returned
   348 / 121 chars of prose, no `submit_answer`.

This folder records three one-shot calls against the same vendor
(`MiniMax-M3`) on 2026-09-21, run via two new probe scripts:

- `apps/runtime/scripts/triage-dump.ts` → `pnpm triage-dump --spotlight --out <file>`
- `apps/runtime/scripts/bundle-dump.ts` → `pnpm bundle-dump --chat-as-single-agent --tests <path> --out <dir>`

Neither regression reproduced. The full writeup is at
`measurements/2026-09-20-pre-v2-benchmark/REPRODUCED-2026-09-21.md`.

## Contents

- `spotlight-triage/raw-response.json` — the raw SDK response from
  `triageDescription` on the spotlight description. Verdict: build.
- `chat-as-single-agent-bundle/` — bundle-dump output for the case, with
  empty scenarios and empty tests. Converged in 24 tool calls / 34.6s.
  The model wrote a caveat noting it did not declare `chat:send` (because
  no drafted sentence asked for it).
- `chat-as-single-agent-bundle/with-tests/` — same case but with the
  7,149-char `logic.test.ts` from
  `runs/v2-first-shot/chat-as-single-agent/round-1/logic.test.ts` in the
  user turn. Converged in 8 tool calls / 9.5s. The model wrote a caveat
  explicitly naming the conflict between the drafted `chat:send` sentence
  and the prompt's `chat:send` ban.
- `chat-as-individuals-bundle/` — same shape, 5 scenarios + the tests
  file. Converged in 48 tool calls / 73.4s after the model explored
  several non-existent overlay primitives (`Button`, `Row`, `Grid`,
  `Badge`) and recovered.

## Re-run

```
cd apps/runtime
pnpm triage-dump --spotlight --out /tmp/triage.json
pnpm bundle-dump --chat-as-single-agent --out /tmp/bundle-no-tests
pnpm bundle-dump --chat-as-single-agent \
    --tests runs/v2-first-shot/chat-as-single-agent/round-1/logic.test.ts \
    --out /tmp/bundle-with-tests
pnpm bundle-dump --chat-as-individuals \
    --tests runs/v2-first-shot/chat-as-individuals/round-1/logic.test.ts \
    --out /tmp/bundle-individuals
```

Costs roughly $0.005–$0.30 per call depending on tool-call count.
