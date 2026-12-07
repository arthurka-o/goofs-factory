import type { GoofContext } from "@goofs/goof-sdk";
import { controls } from "./controls";
import type { State } from "./state";

/** Presses on an `audio` control play their assigned clip through the overlay's audio path automatically: no handler, state, or cleanup needed here. */
export default function start(goof: GoofContext<State>) {
  goof.controls.declare(controls);
}
