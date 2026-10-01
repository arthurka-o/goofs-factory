import { Anchor, Callout, Stage, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The overlay shows nothing more than the counter. `Callout` is the right primitive
 * for a short attention-grabbing statement on the overlay — it already carries the
 * label-above-value layout the approved sentence describes ("Deaths today: N"),
 * and a glow that makes the count visible at a glance during a death. Anchored
 * top-center so it sits where death-counter goofs traditionally sit, away from
 * gameplay and the streamer's webcam.
 */
export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="top-center">
        <Callout
          label="Deaths today"
          value={
            <span style={{ color: tokens.color.danger, fontSize: tokens.font.xl }}>
              {state.deathsToday}
            </span>
          }
        />
      </Anchor>
    </Stage>
  );
}