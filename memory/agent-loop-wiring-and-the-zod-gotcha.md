# A codegen run does not record which pipeline produced it

From the first v2 production run, 2026-09-29. Two silent failures, both of which cost
real money to find because nothing in the output says so.

## The measurement path was running v1

`GenerationDeps.tools` defaults to empty, and empty *is* the v1 one-shot path. The runtime's
`bootstrap()` passed `codegenTools`; `generate-web` and `revise-web` — which
`measurements/2026-09-20-pre-v2-benchmark/run.sh` shells out to — did not. So the Tier A
battery would have measured v1 while every artifact it wrote was filed under a
`v2-first-shot` tag.

The runtime passing it is exactly what made this look wired. A v1 run and a v2 run both
produce bundles, and a bundle does not record whether a tool was consulted.

Fixed by making it one function: `agentLoopTools()` in
`apps/runtime/src/goof/generation.ts` owns the `GOOF_AGENT_LOOP` switch for all three entry
points. `apps/runtime/test/agent-loop-wiring.test.ts` holds the three construction sites to it
**by reading their source** — a site the suite never executes is the only kind that can catch
a site that forgot a field. `generate-web` prints `pipeline=v2-agent-loop` in its header so
every `run.log` under `measurements/` records which path produced it.

## A zod tool schema is not real until it converts to JSON Schema

`edit_file` declared `newString: z.describe("…")` — zod's namespace call with no type, a
description attached to nothing. The AI SDK converts every `inputSchema` to JSON Schema
before a request leaves the process, and zod throws
`Undefined cannot be represented in JSON Schema` from inside `prepareTools`. That is before
the first step, so: **zero tool events, and a `status: failed` indistinguishable from a model
that gave up.** Two production runs hit it before it was found.

**Why 189 green tests missed it:** `execute` re-parses its own arguments against a
*separately written* schema that does have `z.string()` in it. Every test in `tools.test.ts`
and `editFile.test.ts` calls a tool, which reads the execute schema and never the declared
one. The two had drifted and only one of them is what a vendor ever sees.

`tools.test.ts` now converts every tool's schema (`z.toJSONSchema(..., {io: "input"})`) and
fails if one cannot be expressed; `editFile.test.ts` additionally asserts `newString` is a
`string` in the JSON Schema, because `z.describe()` is the one spelling that looks right and
is not.

**How to apply:** when a measurement is about which code path ran, print the path into the
artifact *before* spending money on the run. When a zod schema is handed to the AI SDK, test
the conversion, not the parse.
