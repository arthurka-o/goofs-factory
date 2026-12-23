import { useEffect, useRef } from "react";
import { Stack, Text, useAudio } from "@goofs/overlay-primitives";
import type { AudioApi } from "@goofs/overlay-primitives";
import type { State } from "./state";

async function runPhase(audio: AudioApi, phase: string) {
  if (phase.startsWith("assigned-")) {
    await audio.play(phase.slice(9));
  } else if (phase === "allow") {
    await audio.play("chime");
  } else if (phase === "deny") {
    await audio.play(["miss", "ing"].join(""));
  } else if (phase === "missing") {
    await audio.play("nofile");
  } else if (phase === "fade") {
    await audio.play("chime", { volume: 0.5, fadeMs: 60 });
  } else if (phase === "one") {
    await audio.play("long", { loop: true });
  } else if (phase === "loop") {
    for (let index = 0; index < 4; index += 1) {
      await audio.play("long", { loop: true });
    }
  } else if (phase === "overflow") {
    await audio.play("long", { loop: true });
  } else if (phase === "stop") {
    await audio.stop("long");
  } else if (phase === "stopall") {
    await audio.stop();
  }
}

export default function View({ state }: { state: State }) {
  const audio = useAudio();
  const ran = useRef(0);
  useEffect(() => {
    if (!state.seq || state.seq === ran.current) return;
    ran.current = state.seq;
    void runPhase(audio, state.phase);
  }, [audio, state.seq, state.phase]);
  return (
    <Stack direction="column">
      <Text>Audio matrix {state.phase} {state.seq}</Text>
    </Stack>
  );
}
