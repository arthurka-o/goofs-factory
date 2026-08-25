# Tests before code — 2026-08-25

Three questions, in the order they came up, all against `deepseek-v4-pro`.

## 1. Does the split work at all?

`generate-goof` on *"chat types !hype and a counter on the overlay goes up by one, and a button
on my control panel resets it to zero"* — `generations/hype-counter-1-cold-schema-leading.log`,
bundle in `hype-counter-1.bundle/`.

Converged on round one, compiled. The tests call wrote four cases reading `state().count` and
pressing `"reset"`; the bundle came back with `State = { count: number }` and a control declared
`id: "reset"`. **The tests chose the interface and the code conformed**, which is the whole
mechanism.

It also cost more than predicted: 16.8k in / 3.7k out for the tests against 17.0k in / 3.0k out
for the round. Round-shaped, not gate-shaped.

## 2. Where does the prompt cache go?

Same description, three runs. `hype-counter-2-warm-schema-leading.log` is the same code half an
hour later; `hype-counter-3-cold-schema-at-tail.log` is after moving the schema out of the way.

| | tests call cached | round 1 cached | input bill (peak) |
|---|---|---|---|
| 1 — cold, schema leading | 0 of 16,775 | **0** of 16,986 | $0.0446 |
| 2 — warm, schema leading | 16,768 of 16,775 | 8,448 of 16,956 | — |
| 3 — cold, schema at the tail | 0 of 16,783 | **8,064** of 16,951 | $0.0343 |

Run 1's zeros looked like a defect and were cold start — both schemas had changed that morning.
Run 2 says each call shape warms its own entry. Run 3 says that once the vendor's injected schema
is moved off the front of the request, a *cold* round rides the prefix the tests call wrote
forty seconds earlier under a different schema: **23% off the input of every cold generation**.
See `packages/llm/src/vendor.ts`.

Unexplained: it recovers about half of the 16.5k system prompt, the same ceiling seen warm.

## 3. Can the tests call think less?

`tests-probe/probe-high.log` and `probe-low.log` — four descriptions each, tests call only.

| | output | thinking | wall (worst) | mechanical problems |
|---|---|---|---|---|
| `high` | 23,546 | 21,162 (90%) | 152s | 0 |
| `low` | 13,054 | 9,895 (76%) | 75s | 0 |

**`low` is 45% cheaper, twice as fast, writes more cases and more assertions, and is the wrong
answer.** The columns cannot see why; the files can. The two disagreed most on the bingo
description, so it was generated both ways — `bingo-tests-low.*` and `bingo-tests-high.*`, both
converging on round one:

| | tests output | round output | wall | what it built |
|---|---|---|---|---|
| tests at `low` | 4,899 | 6,142 | 180s | grid + **25 separate text boxes**, `capabilities: []` |
| tests at `high` | 10,200 | 12,621 | 386s | one multiline "one square per line" field, `chat:read` |

Two defects at `low`, both invisible to everything downstream because the code conformed to the
tests perfectly and every check passed:

- It fixed `cell:0`…`cell:24` as individual text controls, so the panel needs 26 controls to
  write a board. `high` fixed one `squares` field — which is what the hand-written bingo goof
  does, and what "ship empty, declare the pen" means.
- **It dropped a clause of the description.** `high` covers *"a chat message matching a square is
  shown as the latest shout but does not mark it"*; `low` wrote nothing about chat, so the bundle
  declared no capabilities and the goof ignores chat entirely.

So `TESTS_REASONING` stays `high`, and the reason is sharper than "cheaper is worse": **this call
fixes the interface every later round is held to**, and a cheaper writer fixes a worse one. The
price is the wait — 386s against 180s — which is real and is paid by a streamer watching a screen.
