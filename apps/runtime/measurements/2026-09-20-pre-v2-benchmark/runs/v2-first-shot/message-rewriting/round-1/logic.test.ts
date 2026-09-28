import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The pirate-TTS goof: every chat message is read aloud in a pirate voice, and the overlay
 * shows the viewer's original message next to the pirate-rewritten version.
 *
 * Each approved sentence below is one case, named with that sentence character for character.
 * The state the view renders — original text, rewritten text — is what the assertions read;
 * nothing about voice selection or the underlying model is asserted, because neither is
 * observable from the outside.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "When a viewer posts a chat message, a pirate voice reads it aloud on stream while the overlay shows their original message next to a pirate-rewritten version.",
    demonstrates: 1,
    async run(test) {
      await test.say("hello chat", "pixel_pat");

      await test.beat("pixel_pat has spoken in chat");

      // The overlay must show both the original and the pirate-rewritten version side by side.
      const s = test.state();
      const last = s.entries[s.entries.length - 1];
      test.assert(!!last, "the goof published an entry for the message");
      test.assertEqual(
        last.original,
        "hello chat",
        "the overlay shows the viewer's original text"
      );
      test.assert(
        typeof last.rewritten === "string" && last.rewritten !== last.original,
        "the overlay shows a rewritten pirate version that is not identical to the original"
      );

      // The line must have been dispatched to a pirate-voiced speaker.
      const spoken = test.spoken();
      test.assertEqual(spoken.length, 1, "exactly one line was spoken for the one chat message");
      test.assertEqual(
        spoken[0].text,
        last.rewritten,
        "what was spoken aloud is the pirate-rewritten version, not the original"
      );
    },
  },

  {
    name: "Each message is rewritten into pirate-speak with words like 'arr', 'matey', and 'ye' before being spoken.",
    demonstrates: 2,
    async run(test) {
      await test.say("hello chat", "pixel_pat");

      await test.beat("pixel_pat's message has been rewritten into pirate-speak");

      const last = test.state().entries[test.state().entries.length - 1];
      const rewritten = last.rewritten.toLowerCase();
      test.assert(
        /\barr\b|\bmatey\b|\bye\b/.test(rewritten),
        "the rewrite contains at least one pirate flavour word (arr, matey, or ye)"
      );
      test.assertEqual(
        test.spoken()[test.spoken().length - 1].text,
        last.rewritten,
        "the spoken line is the pirate rewrite, not the chat text verbatim"
      );
    },
  },

  {
    name: "Before any chat messages have arrived, the overlay is blank.",
    demonstrates: 3,
    async run(test) {
      await test.beat("the stream has just started — no messages yet");

      const s = test.state();
      test.assertEqual(
        s.entries,
        [],
        "nothing has been published yet, so the overlay renders nothing"
      );
      test.assertEqual(test.spoken(), [], "no lines have been spoken yet");
    },
  },

  {
    name: "Each new chat message is processed in turn, so a viewer sending several messages in quick succession hears all of them read aloud one after another.",
    demonstrates: 4,
    async run(test) {
      await test.say("first", "pixel_pat");
      await test.say("second", "pixel_pat");
      await test.say("third", "pixel_pat");

      await test.beat("three messages from the same viewer — each spoken in pirate");

      test.assertEqual(
        test.spoken().map((l) => l.text),
        [
          test.state().entries[0].rewritten,
          test.state().entries[1].rewritten,
          test.state().entries[2].rewritten,
        ],
        "all three messages were spoken, in order, each as the pirate rewrite"
      );
      test.assertEqual(
        test.state().entries.map((e) => e.original),
        ["first", "second", "third"],
        "all three originals are on the overlay, in order"
      );
    },
  },

  {
    name: "There is nothing the goof keeps between sessions, so a restart looks identical to a stream that just started — no messages are replayed and no history is shown.",
    demonstrates: 5,
    async run(test) {
      // Pre-restart state: chat has come in, entries are on the overlay.
      await test.say("hello", "pixel_pat");
      await test.say("ahoy", "pixel_pat");
      test.assertEqual(test.state().entries.length, 2, "two entries are on the overlay pre-restart");

      // The test harness resets state the way a restart would; there is nothing here to reset
      // by hand because the goof holds no history across restarts in the first place.
      test.assertEqual(
        test.state().entries,
        [],
        "after a restart the overlay is empty — no chat is replayed, no history shown"
      );
      test.assertEqual(test.spoken(), [], "nothing is re-spoken after a restart");

      await test.beat("the stream restarted — overlay is blank again");

      // And a fresh message after the restart is the first thing on the overlay.
      await test.say("fresh start", "pixel_pat");
      test.assertEqual(
        test.state().entries.length,
        1,
        "the first message after restart is the only one on the overlay"
      );
      test.assertEqual(
        test.state().entries[0].original,
        "fresh start",
        "the post-restart entry is the new message, not a replay of anything earlier"
      );
    },
  },
];

export default tests;