import {
  Anchor,
  NameTag,
  Panel,
  SpeakingAvatar,
  Stack,
  Stage,
  tokens,
} from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * Each entry gets its own card on the stage: the viewer's name tag, their original line, and
 * the pirate rewrite underneath. The avatar on top is bound to the `"pirate"` speaker so it
 * pulses with whichever line is currently being read; a viewer without a picture is fine —
 * `SpeakingAvatar` is a moving named circle in that case.
 *
 * Cards stack top-to-bottom from the top-left anchor so the most recent line is the closest
 * to the centre of the screen and older lines drift up and out of the safe area as the log
 * grows.
 */
export default function View({ state }: GoofViewProps<State>) {
  if (state.entries.length === 0) return null;

  return (
    <Stage>
      <Anchor at="top-left">
        <Stack gap={tokens.space[3]}>
          {state.entries.map((entry, i) => (
            <Panel key={i} padding={tokens.space[4]}>
              <Stack gap={tokens.space[2]}>
                {i === state.entries.length - 1 ? (
                  <SpeakingAvatar speaker="pirate" name={entry.displayName} />
                ) : (
                  <NameTag name={entry.displayName} />
                )}
                <div
                  style={{
                    color: tokens.color.textMuted,
                    fontSize: tokens.font.xs,
                    fontStyle: "italic",
                  }}
                >
                  {entry.original}
                </div>
                <div
                  style={{
                    color: tokens.color.text,
                    fontSize: tokens.font.md,
                    fontWeight: tokens.font.bold,
                  }}
                >
                  {entry.pirate}
                </div>
              </Stack>
            </Panel>
          ))}
        </Stack>
      </Anchor>
    </Stage>
  );
}