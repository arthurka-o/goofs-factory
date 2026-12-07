import { Anchor, Callout, Stage, Veil } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/** `open` false drops an opaque panel over the whole overlay, so the curtain is down exactly when the count is on the wrong side of the threshold. */
export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Veil open={!state.covered}>
        <Anchor at="center">
          <Callout
            label="This stream is at capacity"
            value={
              state.viewers === null
                ? "Come back when it quiets down"
                : `${state.viewers.toLocaleString()} watching`
            }
          />
        </Anchor>
      </Veil>
    </Stage>
  );
}
