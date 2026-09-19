import {
  Anchor,
  Callout,
  Panel,
  Stack,
  NameTag,
  Subtitle,
  Stage,
  tokens,
} from "@goofs/overlay-primitives";
import type { GoofViewProps } from "@goofs/goof-sdk";
import type { State } from "./state";

export default function View({ state }: GoofViewProps<State>) {
  if (!state.selected) return null;

  return (
    <Stage>
      <Anchor at="bottom-center">
        <Panel>
          <Stack direction="column" gap={tokens.space[2]}>
            <NameTag name={state.selected.chatter} />
            <Subtitle text={state.selected.text} />
            <Callout label="Messages counted" value={`${state.messagesCounted} / 10`} />
          </Stack>
        </Panel>
      </Anchor>
    </Stage>
  );
}