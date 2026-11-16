import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  {
    name: "typing !hype in chat increases the overlay counter by one",
    async run(test) {
      test.assertEqual(test.state().count, 0, "the counter starts at zero");

      await test.say("!hype", "viewer_one");

      test.assertEqual(test.state().count, 1, "one !hype message should add one to the counter");
    },
  },
  {
    name: "each !hype message adds exactly one to the counter",
    async run(test) {
      await test.say("!hype", "viewer_one");
      await test.say("!hype", "viewer_two");

      test.assertEqual(test.state().count, 2, "two !hype messages should make the counter two");
    },
  },
  {
    name: "chat that is not the !hype command does not affect the counter",
    async run(test) {
      await test.say("hello there", "viewer_one");
      await test.say("!hype", "viewer_one");

      test.assertEqual(test.state().count, 1, "only the exact !hype command should increment");
    },
  },
  {
    name: "the reset button sets the counter back to zero",
    async run(test) {
      await test.say("!hype", "viewer_one");
      await test.say("!hype", "viewer_two");
      test.assertEqual(test.state().count, 2, "sanity check: two messages in, counter is two");

      const handled = await test.press("reset");

      test.assert(handled, "the reset button must be wired to something");
      test.assertEqual(test.state().count, 0, "pressing reset returns the counter to zero");
    },
  },
];

export default tests;