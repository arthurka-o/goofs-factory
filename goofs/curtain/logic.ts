import type { GoofContext, Unsubscribe } from "@goofs/goof-sdk";
import { controls, DIRECTION_CONTROL, THRESHOLD_CONTROL } from "./controls";
import type { State } from "./state";

/**
 * The whole goof: watch the viewer count, drop the curtain when it crosses the threshold.
 *
 * `goof.twitch.viewers.gate` owns the hard part — debounce and hysteresis so a count wobbling
 * at the boundary does not flap the curtain — and reads the threshold from the `threshold`
 * control every time the count moves, so the streamer can drag it live. All this bundle does is
 * turn the gate's `open` into `state.covered` and keep a caption current.
 *
 * The `direction` control is not something the gate can change after it is wired, so a change to
 * it tears the gate down and re-arms it. `goof.twitch` is a logged no-op until the streamer
 * finishes connecting Twitch — nothing here guards for that; the curtain just stays up.
 */
export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  // Keep the caption honest even while the curtain is not moving.
  goof.twitch.viewers.onChange((viewers) => {
    void goof.state.publish({ viewers });
  });

  let gate: Unsubscribe | null = null;

  const armGate = () => {
    gate?.();
    const direction = goof.controls.value(DIRECTION_CONTROL) === "below" ? "below" : "above";
    gate = goof.twitch.viewers.gate({ control: THRESHOLD_CONTROL, direction }, (covered) => {
      void goof.state.publish({ covered });
    });
  };

  armGate();
  goof.controls.on(DIRECTION_CONTROL, () => armGate());

  return () => gate?.();
}
