import { Stack, Text } from "@goofs/overlay-primitives";

import type { State } from "./state";

export default function View({ state }: { state: State }) {
  return (
    <Stack direction="column">
      <Text>{"Chats: " + state.chats}</Text>
      <Text>{"Last: " + state.lastAuthor + " (" + state.lastRole + ")"}</Text>
      <Text>{"Tier: " + (state.lastTier > 0 ? String(state.lastTier) : "unknown")}</Text>
    </Stack>
  );
}
