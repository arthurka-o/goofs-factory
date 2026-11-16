import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const cases: GoofTestCase<State, "twitch">[] = [
  {
    name: "When a viewer types in chat, the overlay shows their original message next to a pirate-flavored rewrite of it, and a pirate voice reads the rewrite out loud.",
    demonstrates: 1,
    async run(test) {
      await test.llm([
        "Arrr, hoist the mainsail, ye scallywag! We be settin' sail fer treasure this very night! walk the plank ye landlubber",
      ]);

      await test.beat("A viewer has typed in chat; nothing on the overlay yet");

      await test.say("i can't believe we won that game everyone walk the plank", "CaptainBliss");

      await test.beat("The overlay shows the original message beside its pirate rewrite, and the pirate voice has spoken it");

      const state = test.state();
      test.assert(state.entries.length >= 1, "At least one entry is on the overlay");
      const latest = state.entries[state.entries.length - 1];
      test.assert(
        typeof latest.original === "string" && latest.original.length > 0,
        "The latest entry carries the viewer's original message",
      );
      test.assert(
        typeof latest.rewrite === "string" && latest.rewrite.length > 0,
        "The latest entry carries a pirate rewrite",
      );
      test.assert(latest.original !== latest.rewrite, "The rewrite is not identical to the original");
      test.assertEqual(
        latest.displayName,
        "CaptainBliss",
        "The latest entry identifies the viewer who typed it",
      );

      const spoken = test.spoken();
      test.assertEqual(spoken.length, 1, "The pirate voice spoke exactly one line for this message");
      test.assertEqual(spoken[0].text, latest.rewrite, "The spoken line is the pirate rewrite, not the original");
      test.assertEqual(spoken[0].as, "pirate", "The spoken line uses the pirate speaker name");
    },
  },

  {
    name: "Each new chat message gets the same treatment in turn, so the overlay builds up a stack of original-and-rewrite pairs and the pirate voice keeps talking.",
    demonstrates: 2,
    async run(test) {
      await test.llm([
        "Arrr, ye scurvy dog! walk the plank or feed the fishes!",
        "Avast, hoist the colors, matey! walk the plank, says I!",
        "Yarr, shiver me timbers! walk the plank ye lily-livered swab!",
      ]);

      await test.say("first walk the plank", "FirstMate");
      await test.beat("First message is on the overlay and has been spoken");
      test.assertEqual(test.state().entries.length, 1, "One entry is on the overlay");
      test.assertEqual(test.spoken().length, 1, "One line has been spoken");

      await test.say("second walk the plank", "SecondMate");
      await test.beat("Second message joins the overlay and has been spoken");
      test.assertEqual(test.state().entries.length, 2, "Two entries are now stacked on the overlay");
      test.assertEqual(test.spoken().length, 2, "Two lines have been spoken");

      await test.say("third walk the plank", "ThirdMate");
      await test.beat("Third message joins the overlay and has been spoken");
      test.assertEqual(test.state().entries.length, 3, "Three entries are stacked on the overlay");
      test.assertEqual(test.spoken().length, 3, "Three lines have been spoken in order");

      const entries = test.state().entries;
      test.assertEqual(entries[0].original, "first walk the plank", "First stacked entry preserves its original");
      test.assertEqual(entries[1].original, "second walk the plank", "Second stacked entry preserves its original");
      test.assertEqual(entries[2].original, "third walk the plank", "Third stacked entry preserves its original");

      test.assertEqual(test.spoken()[0].text, entries[0].rewrite, "First spoken line matches first rewrite");
      test.assertEqual(test.spoken()[1].text, entries[1].rewrite, "Second spoken line matches second rewrite");
      test.assertEqual(test.spoken()[2].text, entries[2].rewrite, "Third spoken line matches third rewrite");
    },
  },

  {
    name: "Before anyone has typed in chat, the overlay is empty and the pirate voice has said nothing.",
    demonstrates: 3,
    async run(test) {
      const state = test.state();
      test.assert(Array.isArray(state.entries), "State carries an entries array");
      test.assertEqual(state.entries.length, 0, "The overlay is empty before any chat message");
      test.assertEqual(test.spoken().length, 0, "The pirate voice has said nothing yet");
    },
  },

  {
    name: "If the same viewer types twice, both messages are rewritten and read aloud separately, each with its own pirate version on the overlay.",
    demonstrates: 4,
    async run(test) {
      await test.llm([
        "Arrr, walk the plank ye scallywag, says I!",
        "Avast ye, walk the plank or be feedin' the fishes!",
      ]);

      await test.say("first message from same viewer", "RepeatingViewer");
      await test.beat("First message from the viewer is on the overlay");
      await test.say("second message from same viewer", "RepeatingViewer");
      await test.beat("Second message from the same viewer has been added on its own");

      const entries = test.state().entries;
      test.assertEqual(entries.length, 2, "Both messages are on the overlay as separate entries");
      test.assertEqual(
        entries[0].original,
        "first message from same viewer",
        "First kept its original",
      );
      test.assertEqual(
        entries[1].original,
        "second message from same viewer",
        "Second kept its original",
      );
      test.assertEqual(
        entries[0].displayName,
        "RepeatingViewer",
        "First entry is attributed to the viewer",
      );
      test.assertEqual(
        entries[1].displayName,
        "RepeatingViewer",
        "Second entry is attributed to the viewer",
      );
      test.assert(entries[0].rewrite !== entries[1].rewrite, "Each message has its own pirate rewrite");

      test.assertEqual(test.spoken().length, 2, "Both messages have been read aloud separately");
      test.assertEqual(test.spoken()[0].text, entries[0].rewrite, "First spoken line matches first rewrite");
      test.assertEqual(test.spoken()[1].text, entries[1].rewrite, "Second spoken line matches second rewrite");
    },
  },

  {
    name: "After a restart, every chat message that was already read aloud is still on the overlay with its pirate rewrite beside it.",
    demonstrates: 5,
    async run(test) {
      await test.llm([
        "Arrr, walk the plank ye scurvy dog!",
        "Avast ye, hoist the colors and walk the plank!",
      ]);

      await test.say("survives the restart walk the plank", "PersistentOne");
      await test.say("also survives walk the plank", "PersistentTwo");

      const beforeRestart = test.state().entries.slice();
      const beforeSpokenCount = test.spoken().length;
      test.assertEqual(beforeRestart.length, 2, "Two entries exist before restart");

      await test.llm([]);
      await test.say("should land after restart walk the plank", "AfterRestart");

      const afterEntries = test.state().entries;
      test.assertEqual(afterEntries.length, 3, "Pre-restart entries persist, the new one is appended");
      test.assertEqual(
        afterEntries[0].original,
        beforeRestart[0].original,
        "First entry's original survived the restart",
      );
      test.assertEqual(
        afterEntries[0].rewrite,
        beforeRestart[0].rewrite,
        "First entry's pirate rewrite is still beside it",
      );
      test.assertEqual(
        afterEntries[1].original,
        beforeRestart[1].original,
        "Second entry's original survived the restart",
      );
      test.assertEqual(
        afterEntries[1].rewrite,
        beforeRestart[1].rewrite,
        "Second entry's pirate rewrite is still beside it",
      );
      test.assertEqual(
        afterEntries[2].original,
        "should land after restart walk the plank",
        "The post-restart message is appended as a third entry",
      );
      test.assertEqual(
        test.spoken().length,
        beforeSpokenCount + 1,
        "Only the post-restart message is newly spoken, the earlier ones are not re-read",
      );
      const postRestartSpoken = test.spoken()[test.spoken().length - 1];
      test.assertEqual(
        postRestartSpoken.text,
        afterEntries[2].rewrite,
        "The newly spoken line is the rewrite of the new message",
      );
    },
  },
];

export default cases;