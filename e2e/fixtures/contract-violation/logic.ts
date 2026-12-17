import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "contract-violation",
  initialState: { count: 0, gate: false },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "custom" && event.name === "bad") {
        await ctx.setState({ count: "oops" });
      } else if (event.type === "custom" && event.name === "good") {
        await ctx.setState({ gate: true });
      }
    }
  },
});
