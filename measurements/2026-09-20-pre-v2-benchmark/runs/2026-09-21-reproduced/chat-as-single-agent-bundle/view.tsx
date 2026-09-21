import { Anchor, SpeakingAvatar, Stack, Stage, Subtitle, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Two things on the overlay at once when a pick is being read: the viewer and their line
 * (top-center, where the eye lands first), and the live counter (bottom-right, where it
 * ticks up without competing for attention). When no pick is active, the top section is
 * absent — `currentPick` is null and the counter is the whole picture.
 *
 * The avatar is bound to the `lottery` speaker, the same channel `tts.speak` targets, so
 * the audio-reactive motion rides the actual playback rather than a separate flag.
 */
export default function View({ state }: GoofViewProps<State>) {
  return (
    <Stage>
      {state.currentPick ? (
        <Anchor at="top-center">
          <Stack gap={tokens.space[3]}>
            <SpeakingAvatar
              speaker="lottery"
              name={state.currentPick.displayName}
            />
            <Subtitle text={state.currentPick.text} />
          </Stack>
        </Anchor>
      ) : null}
      <Anchor at="bottom-right">
        <div
          style={{
            padding: `${tokens.space[3]} ${tokens.space[4]}`,
            borderRadius: tokens.radius.md,
            background: tokens.color.surface,
            border: `${tokens.border.width} solid ${tokens.color.border}`,
            color: tokens.color.text,
            fontSize: tokens.font.sm,
          }}
        >
          {state.count} / {10} messages until next shoutout
        </div>
      </Anchor>
    </Stage>
  );
}