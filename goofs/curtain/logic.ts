import type { GoofContext } from "@goofs/goof-sdk";
import { controls, DIRECTION_CONTROL, THRESHOLD_CONTROL } from "./controls";
import type { State } from "./state";

/**
 * The whole goof: watch the viewer count, drop the curtain when it is on the wrong side of the
 * threshold.
 *
 * `goof.twitch.viewers` hands over a raw number and nothing else — the comparison, the
 * direction, and the "recompute when the streamer drags a control" wiring all live here,
 * because that is goof logic, not platform plumbing. It is a plain `>=` / `<=`: no flap-guard.
 * The threshold defaults to 8,000, where the count moving one viewer past the line and back is
 * not something anyone watching would notice; a goof that set a threshold of 5 and wanted the
 * curtain to hold steady while the count wobbled 4↔5 would debounce inside `onChange` itself.
 *
 * `goof.twitch` is a logged no-op until the streamer finishes connecting Twitch — nothing here
 * guards for that. No publish from `start()` itself: on a restart the goof shows its
 * last-known state until the next poll (~45s) or the next control change re-evaluates, which
 * is the goof keeping what it knew rather than blanking to "up" every time it reloads.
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
