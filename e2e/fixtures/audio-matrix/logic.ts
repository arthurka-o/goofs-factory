import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "audio-matrix",
  initialState: { phase: "idle", seq: 0 },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "control" && event.id === "play") {
        await ctx.setState({ phase: "assigned-" + String(ctx.controls.cue), seq: ctx.state.seq + 1 });
        continue;
      }
      if (event.type !== "custom" || event.name !== "phase") continue;
      const payload = (event.payload ?? {}) as { phase?: string };
      const phase = String(payload.phase ?? "").slice(0, 32);
      if (!phase) continue;
      await ctx.setState({
        phase,
        seq: Math.min(1000, (ctx.state.seq ?? 0) + 1),
      });
    }
  },
});
