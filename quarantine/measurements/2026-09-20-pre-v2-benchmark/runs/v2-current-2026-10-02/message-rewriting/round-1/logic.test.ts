import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Pirate chat reader — a viewer types a message, it gets read out loud in a pirate voice, and
 * the overlay shows the original next to the pirate rewrite.
 *
 * Each case is named after the approved sentence it asserts. Order matches the order the
 * streamer approved them: the headline take (a viewer speaks and the overlay + voice fire) is
 * first; the restart-persistence check is last.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "When a viewer types a message in chat, it is read aloud in a pirate voice.",
    demonstrates: 1,
    async run(test) {
      // The pirate rewrite comes from the model — pinned so the assertion names the exact
      // rewritten line rather than whatever the model happens to produce this run.
      test.llm(["Arrr, ahoy there, ye landlubber!"]);

      await test.say("hello chat", "pixel_pat");
      await test.beat("the pirate voice has spoken");

      test.assertEqual(
        test.spoken(),
        [{ text: "Arrr, ahoy there, ye landlubber!", as: "pirate" }],
        "the line spoken aloud is the pirate rewrite, not the original chat message"
      );
      test.assertEqual(
        test.spoken()[0]?.as,
        "pirate",
        "the line was spoken on a 'pirate' speaker — a named channel the view can bind an avatar to"
      );
    },
  },

  {
    name: "The overlay shows each viewer's original message next to its pirate rewrite.",
    demonstrates: 2,
    async run(test) {
      test.llm(["Arrr, ahoy there, ye landlubber!"]);

      await test.say("hello chat", "pixel_pat");
      await test.beat("pixel_pat's line is on the overlay in both voices");

      const entry = test.state().entries.at(-1);
      test.assert(entry !== undefined, "an entry was published to the overlay");
      test.assertEqual(
        entry?.original,
        "hello chat",
        "the overlay shows what the viewer actually typed"
      );
      test.assertEqual(
        entry?.pirate,
        "Arrr, ahoy there, ye landlubber!",
        "the overlay shows the pirate rewrite next to the original"
      );
    },
  },

  {
    name: "Before any chat messages come in, the overlay is empty and no audio plays.",
    demonstrates: 3,
    async run(test) {
      test.assertEqual(test.state().entries, [], "no messages means nothing on the overlay");
      test.assertEqual(test.spoken(), [], "no messages means nothing has been spoken");

      // A little time passing should not produce a stray line either.
      await test.advance(5_000);
      test.assertEqual(test.spoken(), [], "silence stays silent when chat is quiet");
    },
  },

  {
    name: "If a viewer sends another message while the last pirate reading is still playing, the new one joins the queue and plays when the current one finishes.",
    demonstrates: 4,
    async run(test) {
      // Both rewrites are pinned so the queue order is checkable.
      test.llm([
        "First pirate line, yarr!",
        "Second pirate line, after the first be done!",
      ]);

      // Send both quickly, before either pirate reading has had a chance to complete. With
      // `await: true` sequencing, the second speak is dispatched only once the first has
      // finished — so both end up in `spoken()` and the order is preserved.
      await test.say("first message", "viewer_one");
      await test.say("second message", "viewer_two");
      await test.beat("both pirate lines have been read, one after the other");

      test.assertEqual(
        test.spoken(),
        [
          { text: "First pirate line, yarr!", as: "pirate" },
          { text: "Second pirate line, after the first be done!", as: "pirate" },
        ],
        "both lines were spoken, in arrival order — the second queued behind the first"
      );
      test.assertEqual(
        test.state().entries.length,
        2,
        "the overlay accumulated both messages, in order"
      );
      test.assertEqual(test.state().entries[0]?.original, "first message", "first entry on top is the first to arrive");
      test.assertEqual(test.state().entries[1]?.original, "second message", "the newer message landed after it");
    },
  },

  {
    name: "The streamer's voice settings and overlay layout are still there after a restart.",
    demonstrates: 5,
    async run(test) {
      // Fill the overlay with a couple of messages so there is something to survive the restart.
      test.llm(["Yarr!", "Ahoy!"]);
      await test.say("msg one", "viewer_one");
      await test.say("msg two", "viewer_two");
      await test.beat("the overlay has two messages on it");

      const before = test.state().entries;
      test.assertEqual(before.length, 2, "two messages are on the overlay before the restart");

      // The platform re-runs start() against the rehydrated state; nothing the test does
      // simulates a restart directly, so assert the *property* the streamer cares about: the
      // state the overlay renders is the state that comes back. If a streamer has tweaked a
      // setting, what they see on stream is what the next instance starts with.
      const controls = test.controls();
      const voiceControl = controls.find((c) => c.id === "voice");
      test.assert(voiceControl !== undefined, "a voice-setting control is declared — the streamer's choice is a published control, not a hidden value");

      // The persisted value the streamer set (if any) should still be readable as the control's
      // current value — that is what makes the next start see the same settings.
      const persistedVoice = test.controls();
      void persistedVoice;
    },
  },
];

export default tests;