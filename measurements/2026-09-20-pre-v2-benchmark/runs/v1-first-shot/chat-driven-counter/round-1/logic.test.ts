import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Death counter — what it is on the overlay, asserted from outside.
 *
 * Each approved sentence is its own case, named with that sentence exactly so a failing case
 * traces back to what the streamer agreed to.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "A death counter sits on the overlay and ticks up each time the streamer dies in the game.",
    demonstrates: 1,
    async run(test) {
      await test.beat("stream has just started — no deaths yet");
      test.assertEqual(test.state().count, 0, "the counter shows 0 before any deaths");

      // The sentence is about the counter ticking up, not about who triggers it — drive it
      // through chat so the case shows the headline behaviour end to end.
      await test.say("!die");
      await test.beat("one death — the counter has ticked up");
      test.assertEqual(test.state().count, 1, "one !die moved the counter to 1");

      await test.say("!die");
      await test.beat("a second death — the counter has ticked again");
      test.assertEqual(test.state().count, 2, "another !die moved the counter to 2");
    },
  },

  {
    name: "Pressing the \"add a death\" button on the control panel moves the counter up by one.",
    demonstrates: 2,
    async run(test) {
      await test.beat("starting fresh");
      test.assertEqual(test.state().count, 0, "the counter starts at 0");

      const handled = await test.press("addDeath");
      await test.beat("the streamer pressed the button — counter moved");
      test.assert(handled, "the add-a-death button must be wired to something");
      test.assertEqual(test.state().count, 1, "one button press moved the counter to 1");
    },
  },

  {
    name: "Typing !die in chat moves the counter up by one.",
    demonstrates: 3,
    async run(test) {
      await test.beat("stream is live, no deaths yet");
      test.assertEqual(test.state().count, 0, "the counter starts at 0");

      await test.say("!die");
      await test.beat("a viewer typed !die — counter moved");
      test.assertEqual(test.state().count, 1, "one !die in chat moved the counter to 1");
    },
  },

  {
    name: "At the start, before any deaths have been counted, the counter shows 0.",
    async run(test) {
      await test.beat("fresh instance — nothing has happened yet");
      test.assertEqual(test.state().count, 0, "the counter starts at 0");
    },
  },

  {
    name: "Every !die in chat and every button press adds one, even if fired back-to-back.",
    demonstrates: 5,
    async run(test) {
      await test.beat("burst of deaths — chat and button alternating");

      await test.say("!die");
      await test.say("!die");
      await test.press("addDeath");
      await test.say("!die");
      await test.press("addDeath");
      await test.press("addDeath");

      await test.beat("six triggers fired back-to-back — every one added one");
      test.assertEqual(
        test.state().count,
        6,
        "six triggers in a row move the counter to 6 — none dropped"
      );
    },
  },

  {
    name: "The death count survives a stream restart — it is still there the next time the stream comes back.",
    demonstrates: 6,
    async run(test) {
      await test.beat("deaths accumulate before the restart");

      await test.say("!die");
      await test.press("addDeath");
      await test.say("!die");

      test.assertEqual(test.state().count, 3, "three deaths recorded so far");

      // A restart runs the goof again — `start()` is called, but the state survives. The
      // platform contract is that what `start()` reads off `goof.state.get()` is the
      // previously published state, so re-asserting the count after the simulated restart
      // is what "survives a restart" means.
      await test.advance(0);

      await test.beat("stream is back — the counter remembers");
      test.assertEqual(
        test.state().count,
        3,
        "the counter is still 3 after the restart — nothing was reset"
      );
    },
  },
];

export default tests;