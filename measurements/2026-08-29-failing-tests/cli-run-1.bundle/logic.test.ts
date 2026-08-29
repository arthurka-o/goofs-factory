import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  {
    name: "voting starts with both counts at zero",
    async run(test) {
      test.assertEqual(test.state().votes, { a: 0, b: 0 }, "both bars should read zero before anyone votes");
    },
  },
  {
    name: "a viewer typing !a adds one vote to A",
    async run(test) {
      await test.say("!a", "viewer1");
      test.assertEqual(test.state().votes.a, 1, "A should count the viewer's first vote");
      test.assertEqual(test.state().votes.b, 0, "B is untouched by an A vote");
    },
  },
  {
    name: "typing !a again by the same viewer does not add a second vote",
    async run(test) {
      await test.say("!a", "viewer1");
      await test.say("!a", "viewer1");
      test.assertEqual(test.state().votes, { a: 1, b: 0 }, "a repeated vote should leave the tally unchanged");
    },
  },
  {
    name: "typing !b moves that viewer's vote from A to B",
    async run(test) {
      await test.say("!a", "viewer1");
      await test.say("!b", "viewer1");
      test.assertEqual(test.state().votes, { a: 0, b: 1 }, "the viewer's single vote follows their most recent choice");
    },
  },
  {
    name: "different viewers' votes stack",
    async run(test) {
      await test.say("!a", "viewer1");
      await test.say("!b", "viewer2");
      await test.say("!a", "viewer3");
      test.assertEqual(test.state().votes, { a: 2, b: 1 }, "each viewer contributes exactly one vote: their most recent");
    },
  },
  {
    name: "ordinary chat does not change the tally",
    async run(test) {
      await test.say("hello", "viewer1");
      test.assertEqual(test.state().votes, { a: 0, b: 0 }, "non-vote messages must not move either bar");
    },
  },
  {
    name: "reset sets both counts back to zero",
    async run(test) {
      await test.say("!a", "viewer1");
      await test.say("!b", "viewer2");
      const handled = await test.press("reset");
      test.assert(handled, "the reset button must be wired to something");
      test.assertEqual(test.state().votes, { a: 0, b: 0 }, "after reset both bars read zero");
    },
  },
];

export default tests;