import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Every 10 chat messages, one is picked at random and played on stream.
 *
 * The cases are written one per approved sentence, in order, and named after
 * that sentence exactly — the streamer reads the failure message, so a
 * paraphrase is a failure nobody can trace.
 */
const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "Every 10 chat messages, one is picked at random from that batch and the goof reads it out loud on stream, with the viewer's name and the message itself appearing on the overlay while it's spoken.",
    demonstrates: 1,
    async run(test) {
      // Nine chat messages — the counter ticks up, nobody is picked yet.
      for (let i = 0; i < 9; i++) {
        await test.say(`message ${i + 1}`, `viewer_${i + 1}`);
      }
      await test.beat("nine messages in — no pick yet");

      // The tenth message is the one that triggers the pick.
      test.random([0]);
      await test.say("tenth message", "viewer_ten");
      await test.beat("the tenth message arrived — the pick fires");

      const state = test.state();
      test.assertEqual(
        state.lastSpoken?.displayName,
        "viewer_ten",
        "the overlay shows the picked viewer's name"
      );
      test.assertEqual(
        state.lastSpoken?.text,
        "tenth message",
        "the overlay shows the picked message text"
      );
      test.assertEqual(
        test.spoken(),
        [{ text: "tenth message", as: state.lastSpoken?.speaker ?? "default" }],
        "the picked message is spoken aloud"
      );
    },
  },

  {
    name: "A counter on the overlay ticks up live with each new chat message and resets to zero each time a pick happens, so viewers can see the next one coming.",
    demonstrates: 2,
    async run(test) {
      // Three messages, watching the counter climb.
      await test.say("one", "alice");
      await test.beat("count is 1");
      test.assertEqual(test.state().count, 1, "the counter increments on every message");

      await test.say("two", "bob");
      await test.beat("count is 2");
      test.assertEqual(test.state().count, 2, "the counter increments on every message");

      await test.say("three", "carol");
      await test.beat("count is 3");
      test.assertEqual(test.state().count, 3, "the counter increments on every message");

      // Drive the counter up to nine (we are already at three, so add six more).
      for (let i = 0; i < 6; i++) {
        await test.say(`filler ${i}`, `filler_${i}`);
      }
      await test.beat("count is 9 — one more and the pick fires");
      test.assertEqual(test.state().count, 9, "the counter reaches 9 just before the pick");

      // The tenth message triggers the pick — and the pick must reset the counter to zero.
      test.random([0]);
      await test.say("ten", "dave");
      await test.beat("the pick fires and the counter resets");
      test.assertEqual(test.state().count, 0, "the counter resets to 0 after a pick");
    },
  },

  {
    name: "Before chat has produced 10 messages, no one has been picked yet and the overlay just shows the count starting from zero.",
    demonstrates: 3,
    async run(test) {
      await test.beat("the overlay starts at zero");
      test.assertEqual(test.state().count, 0, "the counter starts at zero");
      test.assertEqual(test.state().lastSpoken, null, "nobody has been picked yet");
      test.assertEqual(test.spoken(), [], "nothing has been spoken yet");

      // A few messages, all under the threshold.
      await test.say("hi", "first");
      await test.say("there", "second");
      await test.say("friends", "third");
      await test.beat("a few messages in — still no pick");

      test.assertEqual(test.state().count, 3, "the counter is exactly 3");
      test.assertEqual(test.state().lastSpoken, null, "still nobody picked at 3 messages");
      test.assertEqual(test.spoken(), [], "nothing spoken yet at 3 messages");
    },
  },

  {
    name: "If one chatter sends several messages in a row, each one of them is in the running, so the same viewer can be picked more than once in a single batch.",
    demonstrates: 4,
    async run(test) {
      // One chatter, ten messages — every entry is theirs, so any draw lands on them.
      // Pinned anyway: a test that only holds because the pool happens to be one person
      // is a test that stops holding the moment the implementation changes.
      test.random([0]);
      for (let i = 0; i < 10; i++) {
        await test.say(`chatter line ${i + 1}`, "chatter");
      }
      await test.beat("ten messages from one chatter — the pick is theirs");

      test.assertEqual(
        test.state().lastSpoken?.displayName,
        "chatter",
        "the same chatter can be picked when they own the whole batch"
      );
    },
  },

  {
    name: "The running count and the history of every pick so far are both still there after a restart.",
    demonstrates: 5,
    async run(test) {
      // Build up state worth surviving: one full pick, then a partial batch on the way to
      // the next one.
      test.random([0]);
      for (let i = 0; i < 10; i++) {
        await test.say(`line ${i + 1}`, `viewer_${i + 1}`);
      }
      await test.beat("first pick is on the overlay");

      await test.say("partial one", "viewer_a");
      await test.say("partial two", "viewer_b");
      await test.beat("two messages into the next batch");
      test.assertEqual(test.state().count, 2, "the count is 2 going into the restart");

      const picksBefore = test.state().picks.length;
      test.assertEqual(picksBefore, 1, "one pick is recorded before the restart");

      // Restart — the platform hands the goof the same initialState it persisted, and the
      // test re-asserts from outside.
      await test.restart();
      await test.beat("after restart");

      test.assertEqual(test.state().count, 2, "the in-progress count survives the restart");
      test.assertEqual(
        test.state().picks.length,
        picksBefore,
        "the pick history is still there after the restart"
      );
    },
  },

  {
    name: "The goof also posts a line in the streamer's chat naming the viewer and the message that was just played, so anyone catching it on mute or late can still see what got picked.",
    demonstrates: 6,
    async run(test) {
      // Drive the count up to nine with placeholders, then a tenth that triggers the pick.
      for (let i = 0; i < 9; i++) {
        await test.say(`filler ${i + 1}`, `filler_${i + 1}`);
      }
      test.random([0]);
      await test.say("the chosen line", "chosen_viewer");
      await test.beat("the pick fires — the chat post goes out");

      const posts = test.chatSent();
      test.assertEqual(
        posts.length,
        1,
        "exactly one chat post goes out per pick"
      );
      const post = posts[0];
      test.assert(
        post.includes("chosen_viewer") && post.includes("the chosen line"),
        "the chat post names the viewer and the message that was just played"
      );
    },
  },
];

export default tests;