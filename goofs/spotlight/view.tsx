import { Anchor, SpeakingAvatar, Stack, Stage, Subtitle, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * No audio wiring here. The platform plays the speech and drives the animation; this view
 * names the speaker and the matching component moves to that channel's voice.
 */
export default function View({ state }: GoofViewProps<State>) {
  if (!state.selected) return null;

  return (
    <Stage>
      <Anchor at="bottom-center">
        <Stack gap={tokens.space[4]}>
          <SpeakingAvatar
            speaker="spotlight"
            name={state.selected.displayName}
            imageUrl={state.imageUrl}
          />
          <Subtitle text={state.lastSpoken} />
        </Stack>
      </Anchor>
    </Stage>
  );
}
