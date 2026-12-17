import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{String(state.count)}</Text>
    </Stack>
  );
}
