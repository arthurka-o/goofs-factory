import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";
import { hydrate } from "./state";

const SECRET_CODE = "obs-stop-secret";

export default defineGoof<State>({
  name: "obs-stream-stop",
  initialState: {
    chats: 0,
    matched: 0,
    attempts: 0,
    ok: false,
    result: "",
    error: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type !== "chat") continue;
      const state = hydrate(ctx.state);
      state.chats += 1;
      if (event.message.body !== SECRET_CODE) {
        await ctx.setState({ ...state });
        continue;
      }
      state.matched += 1;
      state.attempts += 1;
      try {
        const result = await ctx.obs.stopStream();
        state.ok = Boolean(result?.ok);
        state.result = JSON.stringify(result).slice(0, 200);
        state.error = "";
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        state.ok = false;
        state.result = "";
        state.error = message.slice(0, 200);
      }
      await ctx.setState({ ...state });
    }
  },
});
