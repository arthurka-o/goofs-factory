import { Anchor, SpeakingAvatar, Stack, Stage, Subtitle, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/** Mount both avatars unconditionally, even when a speaker has no line; otherwise "bravo did not move" is unobservable. */
export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      <Anchor at="bottom-center">
        <Stack direction="row" gap={tokens.space[6]} align="flex-end">
          <Stack gap={tokens.space[4]}>
            <SpeakingAvatar speaker="alpha" name="Alpha" />
            <Subtitle text={state.alpha} />
          </Stack>
          <Stack gap={tokens.space[4]}>
            <SpeakingAvatar speaker="bravo" name="Bravo" />
            <Subtitle text={state.bravo} />
          </Stack>
        </Stack>
      </Anchor>
    </Stage>
  );
}
