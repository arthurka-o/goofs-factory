import type { GoofContext } from "@goofs/goof-sdk";
import { controls, SPEAK_ALPHA, SPEAK_BOTH } from "./controls";
import type { State } from "./state";

/** Line lengths must differ: channel occupancy is estimated from text length, so equal-length lines hold their channels for the same span and mask ordering bugs. */
const ALPHA_LINE = "Alpha here, taking the first half of this conversation.";
const BRAVO_LINE = "And Bravo, talking straight over the top of it, at some length.";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on(SPEAK_ALPHA, () => {
    void goof.tts.speak(ALPHA_LINE, { as: "alpha", voice: "alpha" });
    void goof.state.publish({ alpha: ALPHA_LINE, bravo: null });
  });

  // Neither speak call is awaited: the director holds one line in flight per speaker against a shared channel budget, so the two overlap instead of queueing.
  goof.controls.on(SPEAK_BOTH, () => {
    void goof.tts.speak(ALPHA_LINE, { as: "alpha", voice: "alpha" });
    void goof.tts.speak(BRAVO_LINE, { as: "bravo", voice: "bravo" });
    void goof.state.publish({ alpha: ALPHA_LINE, bravo: BRAVO_LINE });
  });
}
