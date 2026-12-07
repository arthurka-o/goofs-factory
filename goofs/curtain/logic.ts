import type { GoofContext } from "@goofs/goof-sdk";
import { controls, DIRECTION_CONTROL, THRESHOLD_CONTROL } from "./controls";
import type { State } from "./state";

/**
 * goof.twitch is a logged no-op until the streamer connects Twitch: viewers.current() is null,
 * so covered is false and the curtain stays up.
 */
export default function start(goof: GoofContext<State, "twitch">) {
  goof.controls.declare(controls);

  const evaluate = () => {
    const count = goof.twitch.viewers.current();
    const threshold = Number(goof.controls.value(THRESHOLD_CONTROL));
    const below = goof.controls.value(DIRECTION_CONTROL) === "below";

    const covered =
      count === null || !Number.isFinite(threshold)
        ? false
        : below
          ? count <= threshold
          : count >= threshold;

    void goof.state.publish({ covered, viewers: count });
  };

  goof.twitch.viewers.onChange(evaluate);
  goof.controls.on(THRESHOLD_CONTROL, evaluate);
  goof.controls.on(DIRECTION_CONTROL, evaluate);
}
