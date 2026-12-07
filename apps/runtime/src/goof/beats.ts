import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";

const BEAT_MARKER = String.raw`\.beat\s*\(`;

/**
 * Global, for counting. `matchAll` copies the regex instead of advancing it, so this
 * pattern's `lastIndex` never moves and the count does not depend on what came before.
 */
const BEAT_MARKER_GLOBAL = new RegExp(BEAT_MARKER, "g");

/**
 * Not global, for a yes/no answer: a global `test()` carries `lastIndex` between calls and
 * would answer differently the second time it saw the same source.
 */
const BEAT_MARKER_TEST = new RegExp(BEAT_MARKER);

/** How many `test.beat(...)` markers a case has. */
export function countBeats(run: GoofTestCase<unknown, PlatformId>["run"]): number {
  return [...run.toString().matchAll(BEAT_MARKER_GLOBAL)].length;
}

/** Whether a case has any `test.beat(...)` marker — the pacing-granularity question. */
export function usesBeatPacing(run: GoofTestCase<unknown, PlatformId>["run"]): boolean {
  return BEAT_MARKER_TEST.test(run.toString());
}
