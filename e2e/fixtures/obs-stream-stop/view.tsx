import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{state.matched}</Text>
      <Text>{state.ok ? "stopped" : state.error ? "refused" : "idle"}</Text>
    </Stack>
  );
}
