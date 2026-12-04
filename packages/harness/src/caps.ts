/**
 * Per-stage budgets, as data.
 *
 * The numbers are starting values taken from what the current code spends, and the reasoning
 * levels are the measured ones: a gate is recognition and does not think; drafting thinks a
 * little; the calls that write code think hard, because cheaper rounds are worse rounds and a
 * worse round is another whole round. A stage is one call; only a chat turn has a tool loop to
 * bound. Re-measure with the CLI before treating any of it as settled.
 */
import type { Caps } from "./ports";

export const CAPS = {
  triage: { output: 8_000, reasoning: "none" },
  "triage-scenarios": { output: 8_000, reasoning: "none" },
  scenarios: { output: 8_000, reasoning: "low" },
  tests: { output: 24_000, reasoning: "high" },
  bundle: { output: 32_000, reasoning: "high" },
  patch: { output: 12_000, steps: 20, totalOutput: 48_000, reasoning: "high" },
  changelog: { output: 1_000, reasoning: "none" },
} as const satisfies Record<string, Caps>;

/** How many follow-up turns one `say()` may spend on problems before it gives up. */
export const MAX_FOLLOW_UPS = 3;

/**
 * How many problems a turn is shown. One mistake in `state.ts` can produce forty errors in the
 * two files that read it, and a prompt listing all forty buries the one that caused them.
 */
export const MAX_PROBLEMS_SHOWN = 25;
