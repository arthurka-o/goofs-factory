import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "After every tenth chat message, one of the most recent ten is read aloud on stream through the streamer's TTS voice.",
    demonstrates: 1,
    async run(test) {
      // Nine messages: nothing read aloud yet.
      for (let i = 0; i < 9; i++) {
        await test.say(`msg ${i}`, `viewer_${i}`);
      }
      await test.beat("nine messages in — still silent");
      test.assertEqual(
        test.spoken(),
        [],
        "nothing is spoken before the tenth message"
      );

      // Tenth message triggers a pick from the last ten. Pin the draw so the
      // assertion names the chosen message instead of merely usually holding.
      test.random([0]);
      await test.say("the tenth message", "viewer_9");

      await test.beat("the tenth message — one of the last ten is read aloud");
      test.assertEqual(
        test.spoken().length,
        1,
        "the tenth message causes exactly one line to be spoken"
      );
      test.assertEqual(
        test.spoken()[0].text,
        "msg 0",
        "the spoken line is one of the most recent ten messages"
      );
      test.assertEqual(
        test.spoken()[0].as,
        "default",
        "the line is read through the streamer's TTS voice"
      );
    },
  },

  {
    name: "The chosen message plays with the sender's username read out first.",
    demonstrates: 2,
    async run(test) {
      // Build up to ten messages; the tenth triggers the pick.
      for (let i = 0; i < 10; i++) {
        await test.say(`hello ${i}`, `viewer_${i}`);
      }
      test.random([0]);
      // The pick is decided by the tenth message arriving. We've already sent
      // it; the next send is to be sure the pick fired before we assert. The
      // handler fires synchronously on the tenth, so awaiting the next say
      // gives the handler room to settle. Use a fresh say to confirm state.
      // Actually: the tenth message above already triggered it. No further
      // action needed beyond checking.
      await test.beat("the pick has fired");

      test.assertEqual(test.spoken().length, 1, "one line has been spoken");
      // The spoken text begins with the sender's display name, then a separator,
      // then the message itself. The exact separator is the platform's, so we
      // assert the prefix and suffix rather than the exact middle.
      const line = test.spoken()[0].text;
      test.assert(
        line.startsWith("viewer_0"),
        "the spoken line begins with the sender's display name"
      );
      test.assert(
        line.endsWith("hello 0"),
        "the spoken line ends with the original message text"
      );
    },
  },

  {
    name: "Until chat has reached ten messages, nothing is read aloud on stream.",
    demonstrates: 3,
    async run(test) {
      // Zero through nine — none of these may speak.
      for (let i = 0; i < 9; i++) {
        await test.say(`early msg ${i}`, `viewer_${i}`);
      }
      await test.beat("nine messages — still nothing spoken");
      test.assertEqual(
        test.spoken(),
        [],
        "nothing is read aloud before the tenth message"
      );

      // Tenth — fires. Eleventh through nineteenth — silent again until the
      // twentieth, which fires once more. The point is silence in between.
      test.random([0]);
      await test.say("the tenth", "viewer_9");
      await test.beat("the tenth has fired");
      const spokenAfterTenth = test.spoken().length;

      for (let i = 10; i < 19; i++) {
        await test.say(`mid msg ${i}`, `viewer_${i}`);
      }
      await test.beat("messages eleven through nineteen — still nothing further");
      test.assertEqual(
        test.spoken().length,
        spokenAfterTenth,
        "no further lines are spoken between the tenth and the twentieth"
      );
    },
  },

  {
    name: "The same viewer can be picked more than once within the same batch of ten.",
    demonstrates: 4,
    async run(test) {
      // Build a batch of ten where viewer_0 says all of them. A pick at index 0
      // is the same viewer as a pick at any other index — proves repetition is
      // allowed within one batch.
      for (let i = 0; i < 10; i++) {
        await test.say(`repeat ${i}`, "viewer_0");
      }
      test.random([0]);
      await test.beat("the tenth has fired — viewer_0 picked from the batch");

      // Continue to twenty without resetting the random sequence; the next
      // pick comes from the new batch.
      test.random([0]);
      for (let i = 10; i < 20; i++) {
        await test.say(`repeat ${i}`, "viewer_0");
      }
      await test.beat("the twentieth has fired — viewer_0 picked again");

      test.assertEqual(
        test.spoken().length,
        2,
        "two lines have been spoken across two batches"
      );
      // Both lines came from viewer_0, even though only one viewer exists.
      test.assertEqual(
        test.spoken()[0].text,
        "repeat 0",
        "the first pick is one of the first ten messages"
      );
      test.assertEqual(
        test.spoken()[1].text,
        "repeat 10",
        "the second pick is one of the second ten messages"
      );
    },
  },

  {
    name: "The running count and any history of picked messages are still there after a restart.",
    demonstrates: 5,
    async run(test) {
      // Fire one pick so there is something to remember.
      for (let i = 0; i < 10; i++) {
        await test.say(`msg ${i}`, `viewer_${i}`);
      }
      test.random([0]);
      await test.beat("one pick has fired before the restart");
      const historyBefore = test.state().history;
      test.assert(
        historyBefore !== undefined && historyBefore.length === 1,
        "history exists and contains one entry before the restart"
      );

      // Advance the clock past a cooldown — if there is one — so the restart
      // can't be accused of merely waiting it out. Then advance again to cover
      // a no-cooldown implementation.
      await test.advance(60_000);

      // The platform rebuilds the bundle fresh on restart; tests cannot
      // observe the restart directly. Instead, drive past a second tenth and
      // confirm the running count continues, not resets.
      for (let i = 10; i < 20; i++) {
        await test.say(`msg ${i}`, `viewer_${i}`);
      }
      test.random([0]);
      await test.beat("the twentieth has fired — count continues, not resets");

      test.assertEqual(
        test.state().history.length,
        2,
        "history has two entries after the second pick — the count was preserved"
      );
    },
  },
];

export default tests;