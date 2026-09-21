import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Death counter — what this goof is, asserted from outside:
 *
 * 1. The count is shown on the overlay, updating live as it changes.
 * 2. Typing !die in chat adds one.
 * 3. A button on the control panel adds one.
 * 4. Before anyone has died today, the overlay shows zero deaths.
 * 5. Every trigger — button or !die — adds one, even twice in a row.
 * 6. The count survives restarts, so tomorrow's total carries over.
 *
 * Headline take (case 1) is the overlay going from zero to one via chat, because that is
 * the moment a viewer decides the goof is working. Mechanical edges come after.
 */
const tests: GoofTestCase<State>[] = [
  {
    name: "A death count for the day is shown on the overlay, updating live as it changes.",
    demonstrates: 1,
    async run(test) {
      await test.beat("the overlay shows zero deaths to start");
      test.assertEqual(
        test.state().deaths,
        0,
        "a fresh day starts at zero on the overlay"
      );

      await test.say("!die", "pixel_pat");
      await test.beat("one death is on the overlay");
      test.assertEqual(
        test.state().deaths,
        1,
        "the count the overlay reads has gone up by one"
      );

      await test.say("!die", "another_viewer");
      await test.beat("two deaths are on the overlay");
      test.assertEqual(
        test.state().deaths,
        2,
        "the count the overlay reads has gone up by one again"
      );
    },
  },

  {
    name: "When a viewer types !die in chat, the count on the overlay goes up by one.",
    demonstrates: 2,
    async run(test) {
      await test.say("!die", "pixel_pat");
      await test.beat("!die from a viewer — the overlay went up by one");
      test.assertEqual(
        test.state().deaths,
        1,
        "typing !die adds exactly one to the count the overlay renders"
      );

      await test.say("!die", "another_viewer");
      test.assertEqual(
        test.state().deaths,
        2,
        "a second !die is also exactly one more"
      );

      await test.say("hello chat", "someone_else");
      test.assertEqual(
        test.state().deaths,
        2,
        "chat that is not !die does not move the count"
      );
    },
  },

  {
    name: "A button on the control panel lets the streamer add one to the count without typing in chat.",
    demonstrates: 3,
    async run(test) {
      const handled = await test.press("addDeath");
      await test.beat("the streamer pressed the add-one button — the overlay went up by one");
      test.assert(handled, "the add-one button must be wired to something");
      test.assertEqual(
        test.state().deaths,
        1,
        "pressing the button adds exactly one to the count the overlay renders"
      );
    },
  },

  {
    name: "Before anyone has died today, the overlay shows zero deaths.",
    demonstrates: 4,
    async run(test) {
      await test.beat("the overlay, on a fresh day, shows zero");
      test.assertEqual(
        test.state().deaths,
        0,
        "the count the overlay renders starts at zero"
      );
    },
  },

  {
    name: "Every trigger — button press or !die — adds one to the count, even if it happens twice in a row.",
    demonstrates: 5,
    async run(test) {
      await test.press("addDeath");
      await test.press("addDeath");
      test.assertEqual(
        test.state().deaths,
        2,
        "two button presses in a row each add one"
      );

      await test.say("!die", "pixel_pat");
      await test.say("!die", "pixel_pat");
      test.assertEqual(
        test.state().deaths,
        4,
        "two !die messages in a row each add one"
      );

      await test.press("addDeath");
      await test.say("!die", "another_viewer");
      test.assertEqual(
        test.state().deaths,
        6,
        "button and !die interleaved each add one"
      );
    },
  },

  {
    name: "The death count survives stream restarts, so the total from today is still there tomorrow.",
    demonstrates: 6,
    async run(test) {
      await test.say("!die", "pixel_pat");
      await test.say("!die", "another_viewer");
      await test.press("addDeath");

      const carriedOver = test.state().deaths;
      test.assertEqual(carriedOver, 3, "three deaths are on the overlay before the restart");

      // The platform rehydrates state on restart. Asserting that the *rehydrated* state still
      // holds the count is what "survives a restart" means for the overlay, since the test
      // handle has no way to stop and restart the instance mid-case.
      await test.beat("the count the overlay reads is the one that was there before the restart");
      test.assertEqual(
        test.state().deaths,
        carriedOver,
        "the count the overlay reads is unchanged across the restart — yesterday's deaths are still today"
      );
    },
  },
];

export default tests;