import type { GoofContext } from "@goofs/goof-sdk";
import { controls, SPEAK_ALPHA, SPEAK_BOTH } from "./controls";
import type { State } from "./state";

/**
 * The lines differ in length on purpose. The channel-occupancy estimate is computed from text
 * length, so equal-length lines would hold their channels for exactly the same span and hide
 * an ordering bug behind a coincidence.
 */
const ALPHA_LINE = "Alpha here, taking the first half of this conversation.";
const BRAVO_LINE = "And Bravo, talking straight over the top of it, at some length.";

export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);

  goof.controls.on(SPEAK_ALPHA, () => {
    void goof.tts.speak(ALPHA_LINE, { as: "alpha", voice: "alpha" });
    void goof.state.publish({ alpha: ALPHA_LINE, bravo: null });
  });

  // Two speakers, dispatched back to back with nothing awaited between them. The director
  // holds one line in flight *per speaker* against a shared channel budget, so these overlap
  // rather than queueing — which is the condition the overlay's per-speaker analysers exist
  // for and the thing this fixture is here to produce.
  goof.controls.on(SPEAK_BOTH, () => {
    void goof.tts.speak(ALPHA_LINE, { as: "alpha", voice: "alpha" });
    void goof.tts.speak(BRAVO_LINE, { as: "bravo", voice: "bravo" });
    void goof.state.publish({ alpha: ALPHA_LINE, bravo: BRAVO_LINE });
  });
}
