import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "audio-cue",
  initialState: { count: 0 },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "custom" && event.name === "bump") {
        await ctx.setState({ count: (ctx.state.count ?? 0) + 1 });
      }
    }
  },
});
