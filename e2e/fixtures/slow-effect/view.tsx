import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{state.lastChat}</Text>
      <Text>{state.llmDone ? "done" : state.llmStarted ? "waiting" : "idle"}</Text>
    </Stack>
  );
}
