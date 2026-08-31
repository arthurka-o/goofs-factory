import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * What the spotlight goof is *for*, asserted from outside: nobody is spotlighted until the
 * streamer rerolls, only the spotlighted viewer is voiced, and clearing puts it back.
 *
 * None of this is reachable by a static check. Every one of these assertions passes or fails
 * on behaviour that typechecks either way.
 */
const tests: GoofTestCase<State>[] = [
  {
    name: "rerolling before anyone has opted in selects nobody and says why",
    async run(test) {
      const handled = await test.press("reroll");

      test.assert(handled, "the reroll button must be wired to something");
      test.assertEqual(test.state().selected, null, "nobody can be selected from an empty pool");
      test.assert(
        test.logs().some((entry) => entry.message.includes("!play")),
        "an empty pool is normal, and the streamer should be told why nothing happened"
      );
    },
  },

  {
    name: "a viewer who typed the join command can be spotlighted",
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.assertEqual(
        Object.values(test.pool()).flat().length,
        1,
        "typing the join command puts a viewer in the pool"
      );

      // One viewer in the pool, so any draw picks them — pinned anyway, because a test that
      // only holds for a pool of one is a test that stops holding the moment it matters.
      test.random([0]);
      await test.press("reroll");

      test.assertEqual(test.state().selected?.displayName, "pixel_pat", "the viewer is on screen");
    },
  },

  {
    name: "only the spotlighted viewer is voiced",
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");

      await test.say("hello?", "someone_else");
      test.assertEqual(test.spoken(), [], "a viewer nobody spotlighted is not voiced");

      await test.say("hi chat", "pixel_pat");
      test.assertEqual(
        test.spoken(),
        [{ text: "hi chat", as: "spotlight" }],
        "the spotlighted viewer is spoken as the goof's own speaker"
      );
      test.assertEqual(test.state().lastSpoken, "hi chat", "the overlay can caption the line");
    },
  },

  {
    name: "picking a viewer fires the fanfare, and an empty reroll does not",
    async run(test) {
      // Assigning a clip to the pad is a press carrying its URL — exactly what the panel does.
      await test.press("fanfare", "/api/assets/fanfare.mp3");

      // Nobody in the pool: the reroll is a no-op and so is the sting.
      await test.press("reroll");
      test.assertEqual(test.played(), [], "no pick, no fanfare");

      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");

      test.assertEqual(
        test.played(),
        [{ controlId: "fanfare" }],
        "the goof plays its own fanfare control — never an audio URL"
      );
    },
  },

  {
    name: "clearing puts the overlay back to empty",
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.say("hi chat", "pixel_pat");

      await test.press("clear");

      test.assertEqual(test.state().selected, null, "nobody is spotlighted after clearing");
      test.assertEqual(test.state().lastSpoken, null, "the caption goes with them");
    },
  },
];

export default tests;
