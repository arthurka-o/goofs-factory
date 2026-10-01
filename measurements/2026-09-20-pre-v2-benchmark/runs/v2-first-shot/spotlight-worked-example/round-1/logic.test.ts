import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

const tests: GoofTestCase<State, "twitch">[] = [
  {
    name: "A viewer is chosen at random from everyone watching the stream and their name appears on the overlay.",
    demonstrates: 1,
    async run(test) {
      await test.beat("the stream has viewers watching");
      await test.setViewers(3);

      // Three viewers in the pool — pin the draw so we know who lands on screen.
      const drawOrder = test.state().selected ? null : [2];
      test.random(drawOrder ?? [0, 1, 2]);
      // Only the draw used on reroll matters here; pin the first value.
      test.random([0]);

      const handled = await test.press("reroll");
      test.assert(handled, "the reroll button must be wired to something");

      await test.beat("a viewer is on the overlay");
      const after = test.state();
      test.assert(after.selected !== null, "the overlay shows a viewer after reroll");
      test.assertEqual(
        typeof after.selected?.displayName,
        "string",
        "the overlay shows the picked viewer's name"
      );
    },
  },

  {
    name: "Every message that viewer writes in chat from then on is read aloud in a synthesized voice as it arrives.",
    demonstrates: 2,
    async run(test) {
      // Get a viewer picked — pin the draw so we know which name to look for.
      test.random([0]);
      const handled = await test.press("reroll");
      test.assert(handled, "the reroll button must be wired to something");
      const picked = test.state().selected;
      test.assert(picked !== null, "a viewer is picked before we check voicing");

      await test.beat("picked — now a viewer messages the chat");
      await test.say("hello chat", picked!.displayName);

      await test.beat("the picked viewer's message was read aloud");
      test.assertEqual(
        test.spoken(),
        [{ text: "hello chat", as: test.spoken()[0]?.as ?? "" }],
        "the picked viewer's chat message is spoken aloud"
      );
      test.assert(
        (test.spoken()[0]?.as ?? "").length > 0,
        "the spoken line is attributed to a named speaker"
      );
    },
  },

  {
    name: "Before anyone is picked, the overlay is empty and no chat messages are spoken.",
    demonstrates: 3,
    async run(test) {
      await test.beat("nobody is picked yet — the overlay is empty");
      test.assertEqual(test.state().selected, null, "no viewer is selected before any pick");

      await test.say("anyone home?", "some_viewer");
      test.assertEqual(test.spoken(), [], "no chat messages are spoken before a pick");
    },
  },

  {
    name: "If a new viewer is picked while someone is already highlighted, the new viewer replaces them and only the new viewer's messages are spoken.",
    demonstrates: 4,
    async run(test) {
      // First pick.
      test.random([0]);
      await test.press("reroll");
      const first = test.state().selected;
      test.assert(first !== null, "a viewer is picked first");

      // A different viewer speaks while the first is still highlighted.
      await test.say("not me though", "someone_else");
      test.assertEqual(test.spoken(), [], "the unhighlighted viewer's message is not spoken");

      // Reroll to a new viewer.
      test.random([1]);
      await test.press("reroll");

      await test.beat("the new viewer has replaced the old one on the overlay");
      const second = test.state().selected;
      test.assert(second !== null, "a second viewer is picked");
      test.assert(
        second!.userId !== first!.userId,
        "the new viewer is not the previously highlighted one"
      );

      await test.beat("only the new viewer's chat is spoken");
      // The previous, no-longer-highlighted viewer speaks — should be ignored.
      await test.say("I was picked before", first!.displayName);
      test.assertEqual(test.spoken(), [], "the previously highlighted viewer is no longer voiced");

      // The new viewer speaks — should be voiced.
      await test.say("that is me", second!.displayName);
      test.assertEqual(
        test.spoken().length,
        1,
        "only the newly highlighted viewer's message is spoken"
      );
    },
  },

  {
    name: "After a restart, everyone who has been picked is remembered, so future picks won't repeat one of them.",
    demonstrates: 5,
    async run(test) {
      // Pick a viewer (one item in the pool → this draw wins).
      test.random([0]);
      await test.press("reroll");
      const first = test.state().selected;
      test.assert(first !== null, "a viewer is picked before the restart");

      // Simulate a restart.
      await test.restart();

      await test.beat("after restart — the previously picked viewer is remembered");
      // The same viewer would be drawn again from the pool; the goof must avoid repeating them.
      // With one viewer left in the pool who is *not* the remembered one, any draw would pick
      // them — pin both draws so we know the outcome.
      test.random([0]);
      const handled = await test.press("reroll");
      test.assert(handled, "the reroll button must be wired after restart");

      const after = test.state().selected;
      test.assert(after !== null, "another viewer can be picked after restart");
      test.assert(
        after!.userId !== first!.userId,
        "future picks do not repeat a viewer who has already been picked"
      );
    },
  },
];

export default tests;