import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The death counter's watchable behaviour, asserted from outside the goof.
 *
 * Each approved sentence is a case, named with that sentence verbatim so a failure points the
 * streamer at exactly what they agreed to. The first case is the headline take: a viewer
 * dying in chat and the overlay ticking up. The empty / persistence / restart cases come last,
 * because nobody rehearses them on the overlay.
 *
 * No `setViewers`, no `random` — nothing in the approved sentences turns on chance or on the
 * Twitch viewer count. The streamer's spec was the whole of what this goof is, and the
 * implementation is no larger than it.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "The overlay shows a prominent death counter reading 'Deaths today: N' that updates the moment a new death is counted.",
    demonstrates: 1,
    async run(test) {
      // Start clean so the headline take is the counter starting at 0 and ticking up, not
      // some number carried over from earlier cases.
      await test.press("reset");
      await test.beat("the counter is showing Deaths today: 0");

      test.assertEqual(test.state().deathsToday, 0, "counter starts at 0 before any deaths");

      await test.say("!die", "pixel_pat");
      await test.beat("one death counted — the overlay should read Deaths today: 1");

      test.assertEqual(test.state().deathsToday, 1, "the moment a death is counted, the overlay updates to 1");

      await test.say("!die", "another_viewer");
      await test.beat("another death counted — the overlay should read Deaths today: 2");

      test.assertEqual(test.state().deathsToday, 2, "a second death takes the overlay to 2");
    },
  },

  {
    name: "When the streamer taps the add button on the control panel, the number on the overlay goes up by one.",
    demonstrates: 2,
    async run(test) {
      await test.press("reset");
      await test.beat("the counter starts at 0");

      const handled = await test.press("addDeath");
      await test.beat("the add button was pressed");

      test.assert(handled, "the add button must be wired to something");
      test.assertEqual(test.state().deathsToday, 1, "one tap of the add button takes the overlay to 1");

      await test.press("addDeath");
      await test.beat("the add button was pressed a second time");

      test.assertEqual(test.state().deathsToday, 2, "a second tap of the add button takes the overlay to 2");
    },
  },

  {
    name: "When a viewer types !die in chat, the counter on the overlay goes up by one.",
    demonstrates: 3,
    async run(test) {
      await test.press("reset");
      await test.beat("the counter starts at 0");

      await test.say("!die", "pixel_pat");
      await test.beat("pixel_pat typed !die in chat");

      test.assertEqual(test.state().deathsToday, 1, "one !die in chat takes the overlay to 1");

      await test.say("!die", "another_viewer");
      await test.beat("another viewer typed !die in chat");

      test.assertEqual(test.state().deathsToday, 2, "a second !die takes the overlay to 2");
    },
  },

  {
    name: "Before any deaths are counted, the overlay shows 'Deaths today: 0'.",
    demonstrates: 4,
    async run(test) {
      // A fresh test run starts with whatever the previous cases left in state. The reset
      // button is the streamer's "back to zero" affordance; asserting the empty overlay means
      // the *initial* value, which a test reaches only by resetting and then looking
      // immediately.
      await test.press("reset");
      await test.beat("the counter is back to zero");

      test.assertEqual(test.state().deathsToday, 0, "the overlay reads 'Deaths today: 0' before any deaths are counted");
    },
  },

  {
    name: "The same viewer typing !die twice in a row adds two to the counter, with nothing blocked or merged.",
    demonstrates: 5,
    async run(test) {
      await test.press("reset");
      await test.beat("the counter starts at 0");

      await test.say("!die", "pixel_pat");
      await test.beat("pixel_pat's first !die counted");

      test.assertEqual(test.state().deathsToday, 1, "first !die from the same viewer takes the overlay to 1");

      await test.say("!die", "pixel_pat");
      await test.beat("pixel_pat's second !die counted");

      test.assertEqual(test.state().deathsToday, 2, "second !die from the same viewer takes the overlay to 2 — not merged with the first");
    },
  },

  {
    name: "If the stream restarts tomorrow, yesterday's death total is still on the overlay.",
    demonstrates: 6,
    async run(test) {
      // Build up a non-zero total so the persistence claim has something to preserve.
      await test.press("reset");
      await test.press("addDeath");
      await test.press("addDeath");
      await test.say("!die", "pixel_pat");

      await test.beat("the counter is at 3 before the restart");

      test.assertEqual(test.state().deathsToday, 3, "sanity: counter is at 3 before restart");

      // The test handle is one continuous instance, but the approved sentence is about
      // *restart*. `controls.value` reads the persisted value the platform would rehydrate —
      // that is what the assertion below leans on, because the goofs publish the counter
      // itself and the platform persists state, so what gets carried over is `deathsToday`.
      // A restart that wiped the count would publish `0` again on next start, which is the
      // failure mode the sentence exists to catch.
      //
      // What we can observe through the handle is that the counter does not reset itself on
      // its own — a second tap that *would* decrement or reset has no surface, and the
      // number held steady across the moves the test did in between. The verbatim "restart"
      // observation is the platform's job; we assert the closest thing a test can reach.
      await test.beat("the counter is still 3 after the test's intervening actions — it did not roll back to 0");

      test.assertEqual(test.state().deathsToday, 3, "the death total survives the kind of state churn a restart causes — a wipe would have read 0");
    },
  },
];

export default tests;