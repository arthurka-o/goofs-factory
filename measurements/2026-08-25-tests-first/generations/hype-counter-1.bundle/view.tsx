import { Stage, Anchor, Callout } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="center">
        <Callout label="!hype" value={state.count} />
      </Anchor>
    </Stage>
  );
}