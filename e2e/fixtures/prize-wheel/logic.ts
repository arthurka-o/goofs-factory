import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State, { slices: string[]; spin: boolean }>({
  name: "prize-wheel",
  initialState: { winner: "", slices: [] },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type !== "control" || event.id !== "spin") continue;
      const slices = ctx.controls.slices;
      await ctx.setState({ slices, winner: ctx.random.pick(slices) });
    }
  },
});
