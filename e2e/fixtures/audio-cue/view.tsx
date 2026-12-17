import { useEffect } from "react";
import { Stack, Text, useAudio } from "@goofs/overlay-primitives";
import type { State } from "./state";

export default function View({ state }: { state: State }) {
  const audio = useAudio();
  useEffect(() => {
    void audio.play("chime", { volume: 0.7 });
  }, [audio]);
  return (
    <Stack direction="column">
      <Text>Audio cue {state.count}</Text>
    </Stack>
  );
}
