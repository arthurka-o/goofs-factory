# `MiniMax-M3` thinking modes

`minimax` in `packages/llm/src/vendor.ts:161-164` routes every non-`none`
reasoning effort to `thinking: { type: "adaptive" }`. Reading
`@ai-sdk/anthropic/dist/index.js:3911`, the SDK only forwards
`budget_tokens` to the wire when thinking is `enabled`. Adaptive thinking
means the model decides, uncapped — on the long, schema-bound tests call
(`packages/codegen/src/tests.ts`, ~23k input), MiniMax-M3 burns the whole
output budget on reasoning tokens (`reasoning_tokens: 23999` of 24000) and
returns empty `text`. `JSON.parse` then throws and the run fails.

Other vendors are fine at `high`. The MiniMax vendor on this call must be
forced to `"none"` (or `"disabled"` thinking at the wire). Probe data with
`reasoning: "none"` on the same `tests-probe` battery: 4/4 files, 5 cases
each, 8–16 assertions, 3-beat headlines, 0 mechanical problems, ~10s each.

Do not propose "lower to `low`" again — that hits the same adaptive path
on `minimax`. Diagnose upstream when the error message is
`answered outside the requested schema` from `minimax/MiniMax-M3`: the SDK
is fine, the model is overthinking.

## Rounds are the same problem

The same bug also affects `BUNDLE_REASONING` for codegen rounds (which
also default to `high`). Symptoms differ slightly:

- **Tests call failure:** empty text, `SyntaxError: Unexpected end of JSON`
- **Round failure:** the model often produces a long English preamble
  before the JSON ("Looking at this request, I need to build a 'Flame'
  goof that..."), then a ` ```json ``` ` fence. `JSON.parse` chokes on the
  prose; the bundle it *would* have produced is otherwise valid.

Fix: pin `BUNDLE_REASONING` (or the round-call equivalent) to `"none"`
on `minimax` with the same per-vendor override the tests call now has.

