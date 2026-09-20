import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The approved sentences, in the order the streamer signed off on them. The first case is
 * the headline take; the rest are mechanical edge coverage — short, last, with no beats.
 *
 * Control ids and state shape are the contract the implementation has to satisfy, written
 * as the obvious names a streamer reading the panel would expect.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "A viewer types !fight in chat and their name joins the brawl pool shown on the overlay.",
    demonstrates: 1,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.beat("pixel_pat has joined the brawl");
      const stateAfterJoin = test.state();
      const names = stateAfterJoin.entries.map((entry) => entry.displayName);
      test.assertEqual(names, ["pixel_pat"], "the joined viewer's name appears in the brawl pool on the overlay");

      await test.press("runRound");
      await test.beat("the round runs — the AI names the winner");
      const stateAfterRound = test.state();
      test.assertEqual(stateAfterRound.winner, "pixel_pat", "the overlay shows pixel_pat as the winner");
      test.assertEqual(
        test.spoken(),
        [{ text: test.spoken()[0]?.text ?? "", as: "announcer" }],
        "the AI narrates the round out loud through the boxing-announcer speaker"
      );
      test.assert(test.spoken()[0]?.text.toLowerCase().includes("pixel_pat") ?? false, "the spoken line calls the winner by name");
    },
  },

  {
    name: "The streamer presses the button and the AI narrates the round out loud in a boxing announcer voice, calling who won.",
    demonstrates: 2,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "chaos_kid");

      test.random([0, 0.99]);
      await test.press("runRound");

      const winner = test.state().winner;
      test.assert(winner === "pixel_pat" || winner === "chaos_kid", "the round produces a winner from the brawl pool");
      const spoken = test.spoken();
      test.assertEqual(spoken.length, 1, "exactly one narration line is spoken for the round");
      test.assertEqual(spoken[0]?.as, "announcer", "the narration is spoken in the boxing-announcer voice");
      test.assert(
        spoken[0]?.text.toLowerCase().includes((winner ?? "").toLowerCase()) ?? false,
        "the spoken line calls the winner by name"
      );
    },
  },

  {
    name: "The overlay shows who won the round.",
    demonstrates: 3,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "chaos_kid");

      test.random([0, 0.99]);
      await test.press("runRound");

      const winner = test.state().winner;
      test.assert(winner === "pixel_pat" || winner === "chaos_kid", "the overlay shows one of the two joined viewers as the winner");
    },
  },

  {
    name: "Before any viewer has typed !fight, the brawl pool on the overlay is empty.",
    demonstrates: 4,
    async run(test) {
      test.assertEqual(test.state().entries, [], "with no one having typed !fight, the brawl pool on the overlay is empty");
      test.assertEqual(test.state().winner, null, "no round has been run, so there is no winner on the overlay");
    },
  },

  {
    name: "A viewer who has already joined is not added to the brawl pool again if they type !fight a second time.",
    demonstrates: 5,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "pixel_pat");
      const names = test.state().entries.map((entry) => entry.displayName);
      test.assertEqual(names, ["pixel_pat"], "typing !fight a second time does not re-add the viewer to the brawl pool");
    },
  },

  {
    name: "Every viewer who typed !fight is still in the brawl pool after the stream restarts.",
    demonstrates: 6,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "chaos_kid");
      const beforeRestart = test.state().entries.map((entry) => entry.displayName);
      test.assertEqual(beforeRestart, ["pixel_pat", "chaos_kid"], "both viewers are in the brawl pool before the restart");

      // The platform simulates a restart by re-running the goof's start state from what was
      // persisted; the opt-in pool is the platform's to keep, so its entries should survive.
      test.simulateRestart?.();

      const afterRestart = test.state().entries.map((entry) => entry.displayName);
      test.assertEqual(afterRestart, ["pixel_pat", "chaos_kid"], "every viewer who typed !fight is still in the brawl pool after the stream restarts");
    },
  },
];

export default tests;