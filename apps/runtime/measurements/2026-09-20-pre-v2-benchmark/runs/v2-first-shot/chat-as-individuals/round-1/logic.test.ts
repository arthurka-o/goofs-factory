import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "When the streamer presses the round button, the AI picks one winner from everyone who typed !fight and narrates the result in a boxing announcer voice through the stream audio, with the winner highlighted on the overlay.",
    demonstrates: 1,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "couch_carl");
      await test.say("!fight", "keyboard_kim");
      await test.beat("three viewers have joined the brawl roster");

      // Pin the draw so the winner is deterministic — two viewers means a 1/3 chance of
      // any given pick, which is worse than no assertion at all.
      test.random([1]);
      // The AI is asked to narrate the result, so pin what it says back so the spoken line
      // is assertable rather than approximately assertable.
      test.llm(["And in the corner, weighing in with the knockout punch — couch_carl takes the belt!"]);

      await test.press("round");

      await test.beat("a winner is on the overlay");
      test.assertEqual(
        test.state().winner?.displayName,
        "couch_carl",
        "the overlay highlights the viewer the AI picked as the winner"
      );

      await test.beat("the boxing announcer voice has narrated the result");
      test.assertEqual(
        test.spoken(),
        [{ text: "And in the corner, weighing in with the knockout punch — couch_carl takes the belt!", as: "announcer" }],
        "the AI narration is spoken through stream audio in the announcer voice"
      );
    },
  },

  {
    name: "Viewers who type !fight in chat appear on the brawl roster shown on the overlay.",
    demonstrates: 2,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.beat("pixel_pat has joined");
      test.assert(
        test.state().roster.some((v) => v.displayName === "pixel_pat"),
        "the overlay's brawl roster shows viewers who typed !fight"
      );

      await test.say("!fight", "couch_carl");
      await test.beat("couch_carl has joined");
      test.assert(
        test.state().roster.some((v) => v.displayName === "couch_carl"),
        "each viewer who types !fight appears on the roster"
      );
    },
  },

  {
    name: "If no one has typed !fight yet, pressing the round button does nothing visible.",
    demonstrates: 3,
    async run(test) {
      const handled = await test.press("round");
      test.assert(handled, "the round button is wired to something");
      test.assertEqual(test.state().winner, null, "no winner can be picked from an empty roster");
      test.assertEqual(test.spoken(), [], "no narration is spoken when there is nobody to fight");
      test.llm([]); // belt-and-braces — a stray LLM ask would be visible in spoken() above
    },
  },

  {
    name: "A viewer who types !fight a second time is not added to the roster again.",
    demonstrates: 4,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "pixel_pat");
      test.assertEqual(
        test.state().roster.filter((v) => v.displayName === "pixel_pat").length,
        1,
        "a viewer who typed !fight twice is on the roster exactly once"
      );
    },
  },

  {
    name: "Every viewer who typed !fight before a stream restart is still on the roster when the stream comes back.",
    demonstrates: 5,
    async run(test) {
      await test.say("!fight", "pixel_pat");
      await test.say("!fight", "couch_carl");

      // Stream goes down and comes back up — the roster is what the goof persisted and
      // must still be there afterwards. Nothing to assert until the stream is back.
      await test.streamOffline();
      await test.streamOnline();

      test.assert(
        test.state().roster.some((v) => v.displayName === "pixel_pat"),
        "pixel_pat is still on the roster after a stream restart"
      );
      test.assert(
        test.state().roster.some((v) => v.displayName === "couch_carl"),
        "couch_carl is still on the roster after a stream restart"
      );
    },
  },
];

export default tests;