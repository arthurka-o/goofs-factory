import { Anchor, Callout, Stage } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="top-right">
        <Callout label="Deaths today" value={state.deaths} />
      </Anchor>
    </Stage>
  );
}