import type { GoofTestCase } from "@goofs/goof-sdk";
import type { State } from "./state";

/** The press overlay event is emitted by the runtime instance, not the goof, so audio playback is asserted in the platform contract tests. */
const tests: GoofTestCase<State>[] = [
  {
    name: "the board is twelve audio pads and nothing else",
    async run(test) {
      const controls = test.controls();

      test.assertEqual(controls.length, 12, "a soundboard is its pads");
      test.assert(
        controls.every((control) => control.kind === "audio"),
        "every pad is an audio control — the kind the platform plays on press"
      );
      test.assertEqual(
        new Set(controls.map((control) => control.id)).size,
        12,
        "every pad has its own id so the panel can address them"
      );
    },
  },

  {
    name: "a soundboard keeps no state and never speaks",
    async run(test) {
      await test.press("pad:1", "/api/assets/clip.mp3");
      await test.press("pad:9", "/api/assets/clip.mp3");

      test.assertEqual(test.spoken(), [], "nothing here calls tts.speak");
      test.assertEqual(test.state(), {}, "the pads carry the clips; the goof carries nothing");
    },
  },
];

export default tests;
