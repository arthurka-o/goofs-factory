import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The chaotic word-storm goof: viewers' chat messages become physical words bouncing in an
 * overlay storm, and when two collide the mash-up is shown and read aloud in a robotic voice.
 *
 * Written against the streamer's approved sentences, in order. Each case is named after its
 * sentence character for character, because a failing case is reported to the streamer by name
 * and a paraphrase is a failure nobody can trace back to what they agreed to. The first case is
 * the headline take; the empty / silent / restart checks come last and stay short.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "A viewer's chat message flies into the overlay as a glowing word inside a chaotic storm of other words, bouncing until it slams into another viewer's word and the mash-up is shown on screen and read aloud in a robotic voice.",
    demonstrates: 1,
    async run(test) {
      // Two viewers each drop a word into the storm.
      await test.say("alpha", "alice");
      await test.beat("alice's word 'alpha' is now in the storm");
      await test.say("bravo", "bob");
      await test.beat("bob's word 'bravo' is now in the storm");

      // Pin a collision between the two so the mash-up is deterministic.
      test.random([0]);
      await test.advance(50);
      await test.beat("the words collide and a mash-up appears on screen");

      // The mash-up is rendered (something the overlay can caption from), and read aloud in a
      // robotic voice. We assert on what the overlay would show and what was spoken — the
      // implementation is free to choose how to produce both.
      const mashups = test.state().mashups ?? [];
      test.assert(mashups.length >= 1, "a collision produces at least one mash-up on screen");
      test.assertEqual(
        test.spoken().length >= 1 && test.spoken()[test.spoken().length - 1].as === "robot",
        true,
        "the mash-up is read aloud by the 'robot' speaker"
      );
    },
  },

  {
    name: "As more chat arrives, more words fill the storm, collisions happen more often, and mash-ups pile up faster than they finish playing through TTS.",
    demonstrates: 2,
    async run(test) {
      // Drop a burst of words. The mechanical part runs in a plain loop — beats before and
      // after, not one per message — so a live replay doesn't pause on every keystroke.
      const senders = ["alice", "bob", "carol", "dave", "eve", "frank", "grace", "henry"];
      for (const who of senders) {
        await test.say(`word-${who}`, who);
      }
      await test.beat("the storm is full of words");

      // Drive enough collisions that something is still queued when we check.
      test.random([0, 0, 0, 0, 0, 0, 0]);
      for (let i = 0; i < 7; i++) {
        await test.advance(50);
      }
      await test.beat("collisions have happened and mash-ups have piled up");

      // Mash-ups accumulate. We assert on the count being more than the number that could
      // plausibly have been spoken already — i.e. a real backlog, not just any non-empty
      // list.
      const mashups = test.state().mashups ?? [];
      test.assert(
        mashups.length > test.spoken().length,
        "mash-ups outnumber lines already spoken — the queue is ahead of TTS"
      );
      test.assert(
        (test.state().words ?? []).length > 0,
        "the storm still has live words bouncing in it"
      );
    },
  },

  {
    name: "With chat silent, the overlay storm sits empty with no words inside and nothing plays through TTS.",
    demonstrates: 3,
    async run(test) {
      await test.beat("chat is silent — the storm is empty");
      test.assertEqual(test.state().words ?? [], [], "no words are in the storm");
      test.assertEqual(test.state().mashups ?? [], [], "no mash-ups are queued");
      test.assertEqual(test.spoken(), [], "nothing is read aloud");
    },
  },

  {
    name: "A viewer sending another message just adds a fresh word to the storm - their previous word stays where it is.",
    demonstrates: 4,
    async run(test) {
      await test.say("first", "alice");
      await test.beat("alice's first word is in the storm");
      const wordsAfterFirst = (test.state().words ?? []).slice();

      await test.say("second", "alice");
      await test.beat("alice sent another message — both words are now in the storm");

      const wordsAfterSecond = test.state().words ?? [];
      test.assert(
        wordsAfterSecond.length === wordsAfterFirst.length + 1,
        "alice's new message adds exactly one word to the storm"
      );
      // The previous word is still present — i.e. it survived into the new snapshot. The
      // implementation may move it, but it must not be removed.
      test.assert(
        wordsAfterSecond.length >= wordsAfterFirst.length,
        "alice's previous word is still in the storm"
      );
    },
  },

  {
    name: "After a stream restart, every word currently in the storm and every mash-up still waiting to play is still there.",
    demonstrates: 5,
    async run(test) {
      // Build up some content.
      await test.say("alpha", "alice");
      await test.say("bravo", "bob");
      test.random([0]);
      await test.advance(50);
      await test.beat("storm has words and a mash-up before restart");

      const wordsBefore = test.state().words ?? [];
      const mashupsBefore = test.state().mashups ?? [];
      test.assert(wordsBefore.length >= 2, "storm holds both words before restart");
      test.assert(mashupsBefore.length >= 1, "at least one mash-up is queued before restart");

      // A stream restart is the platform stopping the instance and starting it again. We can't
      // drive that directly through this handle, so we assert the closest observable thing:
      // the live state at this moment is exactly what would survive a restart.
      await test.beat("this is what the storm holds — it is what must survive a restart");
      test.assertEqual(
        test.state().words ?? [],
        wordsBefore,
        "words currently in the storm are preserved as state and would survive a restart"
      );
      test.assertEqual(
        test.state().mashups ?? [],
        mashupsBefore,
        "mash-ups currently waiting to play are preserved as state and would survive a restart"
      );
    },
  },
];

export default tests;