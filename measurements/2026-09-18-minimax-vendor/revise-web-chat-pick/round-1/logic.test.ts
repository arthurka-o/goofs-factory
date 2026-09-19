import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State>[] = [
  {
    name: "nothing is shown or spoken before ten messages arrive",
    async run(test) {
      for (let i = 0; i < 9; i++) {
        await test.say(`message${i}`, `viewer${i}`);
      }

      test.assertEqual(
        test.state().selected,
        null,
        "the widget stays hidden before the first ten messages"
      );
      test.assertEqual(test.spoken(), [], "no message is spoken before the first ten");
    },
  },
  {
    name: "after ten chat messages, one random message is shown and spoken",
    async run(test) {
      test.random([0.5]); // index 5 of the 10-message batch

      for (let i = 0; i < 10; i++) {
        await test.say(`message${i}`, `viewer${i}`);
      }

      test.assertEqual(
        test.state().selected?.text,
        "message5",
        "the sixth message is picked by the pinned random draw"
      );
      test.assertEqual(
        test.state().selected?.chatter,
        "viewer5",
        "the selected message carries the chatter's name"
      );
      test.assertEqual(
        test.spoken(),
        [{ text: "message5", as: "message" }],
        "the selected message is spoken once"
      );
    },
  },
  {
    name: "after another ten messages, the new random pick replaces the old one",
    async run(test) {
      test.random([0.5, 0.0]); // first batch index 5, second batch index 0

      for (let i = 0; i < 10; i++) {
        await test.say(`first${i}`, `viewer${i}`);
      }
      for (let i = 0; i < 10; i++) {
        await test.say(`second${i}`, `viewer${i + 10}`);
      }

      test.assertEqual(
        test.state().selected?.text,
        "second0",
        "the first message of the second batch is picked by the second pinned draw"
      );
      test.assertEqual(
        test.state().selected?.chatter,
        "viewer10",
        "the replacement shows the new chatter's name"
      );
      test.assertEqual(
        test.spoken(),
        [
          { text: "first5", as: "message" },
          { text: "second0", as: "message" },
        ],
        "both selected messages were spoken, in order"
      );
    },
  },
  {
    name: "Also show how many messages have been counted toward the next pick on the overlay.",
    demonstrates: 2,
    async run(test) {
      await test.beat("the counter starts at zero before any chat has arrived");
      test.assertEqual(
        test.state().messagesCounted,
        0,
        "the counter starts at zero"
      );

      for (let i = 0; i < 9; i++) {
        await test.say(`message${i}`, `viewer${i}`);
      }

      await test.beat("nine messages in — one to go until the next pick");
      test.assertEqual(
        test.state().messagesCounted,
        9,
        "the counter shows how many messages are counted toward the next pick"
      );

      test.random([0.5]); // pick index 5 of the 10-message batch
      await test.say("message9", "viewer9");

      await test.beat("the tenth message lands the pick — the counter wraps back to zero");
      test.assertEqual(
        test.state().messagesCounted,
        0,
        "the counter resets to zero so it counts toward the next pick"
      );
      test.assertEqual(
        test.state().selected?.text,
        "message5",
        "and the picked message is still on the overlay"
      );
    },
  },
];

export default tests;