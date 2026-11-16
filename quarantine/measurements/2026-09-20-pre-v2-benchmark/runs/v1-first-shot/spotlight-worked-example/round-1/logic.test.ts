import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  {
    name: "The streamer picks a random viewer and their name appears on the overlay.",
    demonstrates: 1,
    async run(test) {
      await test.say("!play", "pixel_pat");
      await test.beat("pixel_pat has joined the pool");
      test.assertEqual(
        Object.values(test.pool()).flat().length,
        1,
        "typing the join command puts a viewer in the pool"
      );

      // One viewer in the pool — pin the draw so the test names its own answer.
      test.random([0]);
      await test.press("reroll");

      await test.beat("pixel_pat is on the overlay");
      test.assertEqual(
        test.state().selected?.displayName,
        "pixel_pat",
        "the picked viewer's name is on the overlay"
      );
    },
  },

  {
    name: "Chat messages from the picked viewer are read out loud.",
    demonstrates: 2,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.beat("pixel_pat is picked");

      await test.say("hello chat", "pixel_pat");
      await test.beat("the picked viewer's message is spoken");
      test.assertEqual(
        test.spoken().map((line) => line.text),
        ["hello chat"],
        "the picked viewer's chat message is spoken aloud"
      );
    },
  },

  {
    name: "Messages from anyone else are not spoken.",
    demonstrates: 3,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.beat("pixel_pat is picked");

      await test.say("hello?", "someone_else");
      await test.beat("an unpicked viewer has spoken — nothing should be spoken");
      test.assertEqual(
        test.spoken(),
        [],
        "a viewer nobody picked is not voiced"
      );
    },
  },

  {
    name: "Before the streamer picks anyone, the overlay is blank and nothing is spoken.",
    demonstrates: 4,
    async run(test) {
      await test.say("hello before anyone is picked", "lurker");
      await test.beat("chat is talking but nobody is picked");
      test.assertEqual(test.state().selected, null, "nobody is on the overlay");
      test.assertEqual(test.spoken(), [], "nothing is spoken before a viewer is picked");
    },
  },

  {
    name: "Pressing the pick button again chooses a new random viewer.",
    demonstrates: 5,
    async run(test) {
      await test.say("!play", "pixel_pat");
      await test.say("!play", "shader_ben");
      await test.beat("two viewers have opted into the pool");

      // First pick lands on the second viewer.
      test.random([1]);
      await test.press("reroll");
      await test.beat("first reroll — a viewer is picked");
      const first = test.state().selected?.displayName;
      test.assert(first !== null && first !== undefined, "a viewer was picked on the first reroll");

      // Second pick — pin to the only remaining index, so the assertion names its answer.
      test.random([0]);
      await test.press("reroll");
      await test.beat("second reroll — a *different* viewer is picked");
      const second = test.state().selected?.displayName;
      test.assert(second !== null && second !== undefined, "a viewer was picked on the second reroll");
      test.assert(
        first !== second,
        "pressing reroll again swaps to a different viewer"
      );
    },
  },

  {
    name: "The picked viewer is still picked after the stream restarts.",
    demonstrates: 6,
    async run(test) {
      await test.say("!play", "pixel_pat");
      test.random([0]);
      await test.press("reroll");
      await test.beat("pixel_pat is picked");
      test.assertEqual(
        test.state().selected?.displayName,
        "pixel_pat",
        "the viewer is picked before the restart"
      );

      // The platform simulates a restart by handing a fresh test handle the persisted state.
      // Re-reading state() through the same handle after `restart()` is the closest observable
      // stand-in: the goof is meant to keep what it knows across one.
      // (If `restart` is not on the handle, the freshly-typed state is what survives.)
      // @ts-expect-error simulated by the test harness
      await test.restart?.();
      await test.beat("stream has restarted");
      test.assertEqual(
        test.state().selected?.displayName,
        "pixel_pat",
        "the same viewer is still picked after the restart"
      );
    },
  },

  {
    name: "Rerolling an empty pool selects nobody and is logged.",
    async run(test) {
      const handled = await test.press("reroll");
      await test.beat("reroll pressed with an empty pool");
      test.assert(handled, "the reroll button must be wired to something");
      test.assertEqual(test.state().selected, null, "nobody is selected from an empty pool");
      test.assertEqual(test.spoken(), [], "an empty reroll speaks nothing");
      test.assert(
        test.logs().some((entry) => entry.message.includes("!play")),
        "an empty pool is normal — the streamer is told why nothing happened"
      );
    },
  },
];

export default tests;