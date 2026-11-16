import { Anchor, Callout, NameTag, Stack, Stage, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

/**
 * The roster of fighters along the bottom of the overlay, with the winner highlighted.
 * The TTS channel is named "announcer" via `tts.speak(..., { as: "announcer" })`, but
 * this view has no avatar to bind to it — no image to animate — so the spoken line
 * carries the personality and the overlay shows the outcome.
 */
export default function View({ state }: GoofViewProps<State>) {
  if (state.roster.length === 0) return null;

  return (
    <Stage>
      <Anchor at="bottom-center">
        <Stack direction="row" gap={tokens.space[3]}>
          {state.roster.map((fighter) => (
            <NameTag
              key={fighter.userId}
              name={fighter.displayName}
              emphasis={state.winner?.userId === fighter.userId}
            />
          ))}
        </Stack>
      </Anchor>
      {state.winner ? (
        <Anchor at="top-center">
          <Callout label="Winner" value={state.winner.displayName} />
        </Anchor>
      ) : null}
    </Stage>
  );
}