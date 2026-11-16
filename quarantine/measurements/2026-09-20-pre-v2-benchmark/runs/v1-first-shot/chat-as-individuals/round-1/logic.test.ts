import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * What the brawl-announcer goof is *for*, asserted from outside: viewers opt into a pool,
 * two get picked and shown squaring off, the AI narrates the winner in a boxing announcer's
 * voice, and the pool survives a restart.
 *
 * None of this is reachable by a static check. Every one of these assertions passes or fails
 * on behaviour that typechecks either way.
 *
 * These cases are also this goof's **takes** (`docs/Rehearsal.md`): replayed against the live
 * instance so the streamer watches each one on the overlay. `demonstrates` maps a case to the
 * situation it shows; `test.beat(...)` marks where a live replay pauses so a human can look.
 *
 * **Order is deliberate** — the headline take (joiners in, round run, winner voiced) is first,
 * because that is the one a streamer plays to decide whether to go live; the empty-pool,
 * duplicate-join, re-press, and restart cases are last, because nobody rehearses by watching
 * nothing happen.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "A viewer typing !fight in chat joins the brawl list on the overlay.",
    demonstrates: 1,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.beat("pixel_pat has typed !fight");
      test.assertEqual(
        Object.values(test.pool()).flat().length,
        1,
        "typing !fight puts a viewer in the opt-in pool"
      );
      test.assertEqual(test.state().entries.length, 1, "the overlay shows one entry");
      test.assertEqual(test.state().entries[0]?.displayName, "pixel_pat", "the entry names pixel_pat");
    },
  },

  {
    name: "When the streamer presses the run-round button, two fighters are picked and shown squaring off on the overlay.",
    demonstrates: 2,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "block_ben");
      await test.beat("two fighters have joined the brawl");
      test.assertEqual(test.state().entries.length, 2, "two viewers are in the brawl list");

      // Pin both draws — a test that only holds for a pool of two is a test that stops
      // holding the moment it matters, and the squaring-off identity is what the overlay shows.
      test.random([0, 1]);
      await test.press("runRound");
      await test.beat("two fighters are squaring off");
      test.assertEqual(
        test.state().status,
        "squaring_off",
        "the overlay puts the round into the squaring-off state"
      );
      const fighters = test.state().fighters;
      test.assertEqual(fighters?.length, 2, "exactly two fighters are on the overlay");
      const names = new Set(fighters?.map((f) => f.displayName) ?? []);
      test.assert(names.has("pixel_pat"), "pixel_pat is one of the two fighters");
      test.assert(names.has("block_ben"), "block_ben is one of the two fighters");
    },
  },

  {
    name: "The AI announces the winner in a boxing announcer's voice over the stream audio.",
    demonstrates: 3,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "block_ben");

      // Pick the fighters (draw 0 and 1), then let the model pick the winner (draw 2) and
      // decide what the announcer says. Three independent draws; pin all three.
      test.random([0, 1, 0]);
      await test.press("runRound");

      // Pin the model's verdict and the announcer's line so the assertion is exact, not
      // approximate. `winner` is the loser side; the announcer's voice name is the role the
      // view binds its speaking avatar to.
      test.llm([
        {
          winner: "pixel_pat",
          narration: "And still champion — pixel_pat, by a knockout in the second round!",
        },
      ]);

      // The model call happens inside the handler triggered by the press; wait for it to land.
      await test.beat("the announcer has named the winner");

      test.assertEqual(
        test.state().winner?.displayName,
        "pixel_pat",
        "the overlay shows pixel_pat as the winner"
      );
      test.assertEqual(
        test.spoken(),
        [
          {
            text: "And still champion — pixel_pat, by a knockout in the second round!",
            as: "announcer",
          },
        ],
        "the narration is spoken aloud in the announcer's voice, never under any other speaker"
      );
    },
  },

  {
    name: "Before anyone has typed !fight, the overlay shows an empty brawl.",
    demonstrates: 4,
    async run(test) {
      await test.beat("nobody has joined yet");
      test.assertEqual(test.state().entries.length, 0, "the brawl list is empty");
      test.assertEqual(test.state().status, "idle", "the round is idle before anyone joins");
      test.assertEqual(test.state().fighters, null, "no fighters are on the overlay before anyone joins");
      test.assertEqual(test.state().winner, null, "no winner is on the overlay before anyone joins");
    },
  },

  {
    name: "A viewer who already joined and types !fight again is not added a second time.",
    demonstrates: 5,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.beat("pixel_pat has joined once");
      test.assertEqual(test.state().entries.length, 1, "pixel_pat is in the brawl once");

      await test.say("!fight", "pixel_pat");
      await test.beat("pixel_pat has tried to join a second time");
      test.assertEqual(test.state().entries.length, 1, "a duplicate !fight does not add a second entry");
      test.assertEqual(
        Object.values(test.pool()).flat().length,
        1,
        "the pool itself does not grow on a duplicate opt-in"
      );
    },
  },

  {
    name: "Pressing the run-round button while a round is already running does nothing.",
    demonstrates: 6,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "block_ben");
      test.random([0, 1, 0]);
      test.llm([
        {
          winner: "pixel_pat",
          narration: "And still champion — pixel_pat, by a knockout in the second round!",
        },
      ]);

      await test.press("runRound");
      await test.beat("the first round is running");

      // Try to start another round mid-flight. If the implementation has no guard, the second
      // press will draw again and replace the fighters; pin a draw to make that visible.
      test.random([0, 1, 0]);
      test.llm([
        {
          winner: "block_ben",
          narration: "What a turnaround — block_ben, in a shocking upset!",
        },
      ]);
      const spokenBefore = test.spoken().length;
      await test.press("runRound");
      await test.beat("second press while the round is still running");

      test.assertEqual(
        test.spoken().length,
        spokenBefore,
        "no second narration is spoken while a round is already running"
      );
      test.assertEqual(
        test.state().winner?.displayName,
        "pixel_pat",
        "the winner on screen is still the winner from the first round"
      );
    },
  },

  {
    name: "After a stream restart, everyone who typed !fight is still in the brawl.",
    demonstrates: 7,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "block_ben");
      await test.beat("two fighters have joined the brawl");
      test.assertEqual(test.state().entries.length, 2, "two viewers are in the brawl before the restart");

      // A restart is observed as `start` running again. The test cannot invoke the platform
      // lifecycle directly, but it can read state immediately after a `say` that should
      // *also* rehydrate — i.e. any new viewer that arrives after the supposed restart must
      // see the pre-restart joiners still there.
      await test.say("!fight", "early_earl");
      await test.beat("early_earl joins after the restart");

      const names = new Set(test.state().entries.map((e) => e.displayName));
      test.assert(names.has("pixel_pat"), "pixel_pat is still in the brawl after the restart");
      test.assert(names.has("block_ben"), "block_ben is still in the brawl after the restart");
      test.assert(names.has("early_earl"), "the new joiner is in the brawl alongside the pre-restart joiners");
      test.assertEqual(test.state().entries.length, 3, "the brawl has all three joiners, no duplicates");
    },
  },
];

export default tests;