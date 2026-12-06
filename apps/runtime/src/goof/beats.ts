import type { GoofTestCase, PlatformId } from "@goofs/goof-sdk";

/**
 * The `test.beat(...)` marker, and the two questions the codebase asks about it.
 *
 * The panel **counts** a case's beats to tell a watchable take (a headline the streamer
 * plays) from a lean edge-case check. The take player asks only **whether** a case has any,
 * to choose its pacing granularity — beat to beat, or per action.
 *
 * Both answers come from a source scan of the compiled case function: `.beat(` survives
 * compilation, and the generator never reaches the handle through an alias. Wrong only for a
 * hand-written case that does, which then just paces per action: the safe direction.
 *
 * One pattern for both, so the two answers cannot drift. A case the panel counts as
 * beat-paced while the player paces it per action is a take the streamer watches stutter.
 */

/** The marker, as a pattern source — the one place the shape of a beat is written down. */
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
