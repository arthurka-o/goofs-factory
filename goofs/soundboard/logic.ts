import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/**
 * The entire goof.
 *
 * `declare` publishes the twelve pads so the panel can render them; from there the platform
 * does the rest. A press on an `audio` control plays its assigned clip through the overlay's
 * audio path whether or not anything here is listening — so there is no handler to write, no
 * state to keep, and no cleanup to return.
 *
 * A soundboard that wanted something on screen would add a `view.tsx` and a handler that
 * records the last pad fired. This one does not: the sound is the whole output.
 */
export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);
}
