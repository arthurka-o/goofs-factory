import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Driven entirely through `test.setViewers(n)` — the Twitch take step that moves the count the
 * goof reads. The default threshold is 8,000 and the default direction is "above", so the
 * curtain falls when the room gets *bigger* than the threshold.
 *
 * The gate's hysteresis (2% of the threshold, ~160 here) is why the "lifts again" case drops
 * the count well clear rather than to 7,999.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "The curtain is up while the stream is under the threshold",
    async run(test) {
      await test.setViewers(5000);
      test.assertEqual(test.state().covered, false, "under 8,000 — nothing covers the stream");
      test.assertEqual(test.state().viewers, 5000, "the caption tracks the count");
    },
  },
  {
    name: "The curtain falls when the viewer count passes the threshold",
    demonstrates: 2,
    async run(test) {
      await test.setViewers(6000);
      test.assertEqual(test.state().covered, false, "still under");
      await test.beat("the room fills past 8,000");
      await test.setViewers(9000);
      test.assertEqual(test.state().covered, true, "over the threshold — curtain down");
    },
  },
  {
    name: "The curtain lifts again when the room clears",
    async run(test) {
      await test.setViewers(9000);
      test.assertEqual(test.state().covered, true, "curtain is down");
      await test.beat("the room empties out");
      await test.setViewers(3000);
      test.assertEqual(test.state().covered, false, "well below again — curtain back up");
    },
  },
  {
    name: "Flipping the direction control inverts which side drops the curtain",
    async run(test) {
      await test.press("direction", "below");
      await test.setViewers(3000);
      test.assertEqual(test.state().covered, true, "below the threshold now drops it");
      await test.setViewers(9000);
      test.assertEqual(test.state().covered, false, "above the threshold lifts it");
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
