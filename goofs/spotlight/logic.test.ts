import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * What the spotlight goof is *for*, asserted from outside: a viewer opts in and gets picked,
 * only they are voiced, a pick fires the fanfare, clearing puts it back — and rerolling an
 * empty pool does nothing.
 *
 * None of this is reachable by a static check. Every one of these assertions passes or fails
 * on behaviour that typechecks either way.
 *
 * These cases are also this goof's **takes** (`docs/Rehearsal.md`): replayed against the live
 * instance so the streamer watches each one on the overlay. `demonstrates` maps a case to the
 * situation it shows; `test.beat(...)` marks where a live replay pauses so a human can look.
 * **Order is deliberate** — the headline take (a viewer picked and spotlighted) is first,
 * because that is the one a streamer plays to decide whether to go live; the empty-pool check
 * is last, because nobody rehearses by watching nothing happen.
 */
const tests: GoofTestCase<State>[] = [
  {
    name: "a viewer who typed the join command can be spotlighted",
    demonstrates: 1,
    async run(test) {
      await test.say("!play", "pixel_pat");
      await test.beat("pixel_pat has joined the pool");
      test.assertEqual(
        Object.values(test.pool()).flat().length,
        1,
        "typing the join command puts a viewer in the pool"
      );

      // One viewer in the pool, so any draw picks them — pinned anyway, because a test that
      // only holds for a pool of one is a test that stops holding the moment it matters.
      test.random([0]);
      await test.press("reroll");

      await test.beat("pixel_pat is spotlighted on the overlay");
      test.assertEqual(test.state().selected?.displayName, "pixel_pat", "the viewer is on screen");
    },
  },

  {
    name: "only the spotlighted viewer is voiced",
    demonstrates: 2,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.beat("pixel_pat is spotlighted");

      await test.say("hello?", "someone_else");
      await test.beat("a viewer nobody picked has spoken in chat");
      test.assertEqual(test.spoken(), [], "a viewer nobody spotlighted is not voiced");

      await test.say("hi chat", "pixel_pat");
      await test.beat("the spotlighted viewer has spoken");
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
    demonstrates: 3,
    async run(test) {
      // Assigning a clip to the pad is a press carrying its URL — exactly what the panel does.
      await test.press("fanfare", "/api/assets/fanfare.mp3");

      // Nobody in the pool: the reroll is a no-op and so is the sting.
      await test.press("reroll");
      await test.beat("reroll on an empty pool — no fanfare");
      test.assertEqual(test.played(), [], "no pick, no fanfare");

      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");

      await test.beat("pixel_pat is picked — the fanfare fires");
      test.assertEqual(
        test.played(),
        [{ controlId: "fanfare" }],
        "the goof plays its own fanfare control — never an audio URL"
      );
    },
  },

  {
    name: "clearing puts the overlay back to empty",
    demonstrates: 4,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.say("hi chat", "pixel_pat");
      await test.beat("pixel_pat is spotlighted and captioned");

      await test.press("clear");

      await test.beat("cleared — the overlay is empty again");
      test.assertEqual(test.state().selected, null, "nobody is spotlighted after clearing");
      test.assertEqual(test.state().lastSpoken, null, "the caption goes with them");
    },
  },

  {
    name: "rerolling before anyone has opted in selects nobody and says why",
    demonstrates: 5,
    async run(test) {
      const handled = await test.press("reroll");

      await test.beat("reroll pressed with an empty pool — nothing on the overlay");
      test.assert(handled, "the reroll button must be wired to something");
      test.assertEqual(test.state().selected, null, "nobody can be selected from an empty pool");
      test.assert(
        test.logs().some((entry) => entry.message.includes("!play")),
        "an empty pool is normal, and the streamer should be told why nothing happened"
      );
    },
  },
];

export default tests;
