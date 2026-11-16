import {
  Anchor,
  Panel,
  Stack,
  Stage,
  StatBar,
  tokens,
} from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  const total = state.counts.a + state.counts.b;
  const max = Math.max(1, total);
  const leader =
    state.counts.a === state.counts.b
      ? null
      : state.counts.a > state.counts.b
        ? "a"
        : "b";

  const colorFor = (option: "a" | "b") =>
    leader === option ? tokens.color.accent : tokens.color.textMuted;

  return (
    <Stage>
      <Anchor at="bottom-left">
        <Panel padding={tokens.space[3]}>
          <Stack direction="column" gap={tokens.space[3]}>
            <StatBar
              label="A"
              value={state.counts.a}
              max={max}
              color={colorFor("a")}
            />
            <StatBar
              label="B"
              value={state.counts.b}
              max={max}
              color={colorFor("b")}
            />
          </Stack>
        </Panel>
      </Anchor>
    </Stage>
  );
}