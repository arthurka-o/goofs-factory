import { Stack, Text } from "@goofs/overlay-primitives";

import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{"Last timer: " + state.lastTimerId}</Text>
      <Text>{"Countdown remaining: " + state.remaining}</Text>
    </Stack>
  );
}
