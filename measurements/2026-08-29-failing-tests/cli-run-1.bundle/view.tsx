import { Anchor, Stack, Stage, StatBar, tokens } from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  const max = Math.max(1, state.votes.a, state.votes.b);

  return (
    <Stage>
      <Anchor at="bottom-left">
        <Stack direction="column" gap={tokens.space[3]}>
          <StatBar
            label={`A: ${state.votes.a}`}
            value={state.votes.a}
            max={max}
            color={tokens.color.accent}
          />
          <StatBar
            label={`B: ${state.votes.b}`}
            value={state.votes.b}
            max={max}
            color={tokens.color.highlight}
          />
        </Stack>
      </Anchor>
    </Stage>
  );
}