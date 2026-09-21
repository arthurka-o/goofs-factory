import { Anchor, Callout, Stack, Stage, Subtitle, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Two parts, both driven entirely by state — no derived flags, no audio wiring.
 *
 * The counter is always on screen so viewers can watch the next pick approach. The
 * picked line is shown when there is one, and the component names the speaker the
 * same way `tts.speak` does, so the platform binds the audio-reactive animation to the
 * same channel the voice is on.
 */
export default function View({ state }: GoofViewProps<State>) {
  const remaining = Math.max(0, 10 - state.count);

  return (
    <Stage>
      <Anchor at="top-right">
        <Callout label="Next pick in" value={remaining} />
      </Anchor>

      {state.lastSpoken && (
        <Anchor at="bottom-center">
          <Stack gap={tokens.space[2]}>
            <Callout label={state.lastSpoken.displayName} value="picked" />
            <Subtitle speaker={state.lastSpoken.speaker} text={state.lastSpoken.text} />
          </Stack>
        </Anchor>
      )}
    </Stage>
  );
}