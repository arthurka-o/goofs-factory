import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Driven through `test.setViewers(n)` — the Twitch take step that moves the count the goof
 * reads — and `test.press("threshold" | "direction", …)` for the two controls.
 *
 * The comparison is a plain `>=` / `<=` with no flap-guard, so these can sit right on the
 * threshold: 7,999 is up, 8,000 is down, 8,000 → 7,999 lifts it again. That is the whole
 * behaviour.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "The curtain is up while the stream is under the threshold",
    async run(test) {
      await test.setViewers(7999);
      test.assertEqual(test.state().covered, false, "one under 8,000 — nothing covers the stream");
      test.assertEqual(test.state().viewers, 7999, "the caption tracks the count");
    },
  },
  {
    name: "The curtain falls the moment the count reaches the threshold",
    demonstrates: 2,
    async run(test) {
      await test.setViewers(7999);
      test.assertEqual(test.state().covered, false, "still under");
      await test.beat("one more viewer joins");
      await test.setViewers(8000);
      test.assertEqual(test.state().covered, true, "at the threshold — curtain down");
    },
  },
  {
    name: "The curtain lifts again as soon as the count drops back below",
    async run(test) {
      await test.setViewers(8000);
      test.assertEqual(test.state().covered, true, "curtain is down");
      await test.beat("someone leaves");
      await test.setViewers(7999);
      test.assertEqual(test.state().covered, false, "back below — curtain up again");
    },
  },
  {
    name: "Flipping the direction control inverts which side drops the curtain",
    async run(test) {
      await test.setViewers(3000);
      test.assertEqual(test.state().covered, false, "above-mode: under the threshold, curtain up");
      await test.press("direction", "below");
      test.assertEqual(test.state().covered, true, "below-mode: under the threshold now drops it");
      await test.setViewers(9000);
      test.assertEqual(test.state().covered, false, "below-mode: above the threshold lifts it");
    },
  },
  {
    name: "Dragging the threshold re-evaluates the curtain without the count moving",
    async run(test) {
      await test.setViewers(5000);
      test.assertEqual(test.state().covered, false, "5,000 is under the default 8,000");
      await test.press("threshold", 4000);
      test.assertEqual(test.state().covered, true, "threshold dropped under the count — curtain falls");
      await test.press("threshold", 6000);
      test.assertEqual(test.state().covered, false, "threshold back above the count — curtain lifts");
    },
  },
  {
    name: "A curtain goof reads no chat, joins no pool, and never speaks",
    async run(test) {
      await test.setViewers(9000);
      await test.say("hello?");
      test.assertEqual(test.spoken(), [], "nothing here calls tts.speak");
      test.assertEqual(test.pool(), {}, "no pool");
    },
  },
];

export default tests;
