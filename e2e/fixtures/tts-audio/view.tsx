import { Stack, Text } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{state.spoken ? "spoken" : state.error || "waiting"}</Text>
    </Stack>
  );
}
