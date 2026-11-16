import { Anchor, SpeakingAvatar, Stage } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  if (!state.selected) return null;

  return (
    <Stage>
      <Anchor at="top-center">
        <SpeakingAvatar speaker="spotlight" name={state.selected.displayName} />
      </Anchor>
    </Stage>
  );
}