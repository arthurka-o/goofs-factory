import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";
import { hydrate } from "./state";

const SECRET_CODE = "obs-stop-secret";
const DELAYED_SECRET_CODE = "obs-stop-delayed";
const STOP_TIMER_ID = "obs-stop";
const STOP_DELAY_MS = 5000;

export default defineGoof<State>({
  name: "obs-stream-stop",
  initialState: {
    chats: 0,
    matched: 0,
    attempts: 0,
    ok: false,
    result: "",
    error: "",
    delayed: 0,
    delayedFired: 0,
    delayedAttempts: 0,
    delayedOk: false,
    delayedResult: "",
    delayedError: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "timer") {
        if (event.id !== STOP_TIMER_ID) continue;
        const state = hydrate(ctx.state);
        state.delayedFired += 1;
        state.delayedAttempts += 1;
        try {
          const result = await ctx.obs.stopStream();
          state.delayedOk = Boolean(result?.ok);
          state.delayedResult = JSON.stringify(result).slice(0, 200);
          state.delayedError = "";
        } catch (caught) {
          const message = caught instanceof Error ? caught.message : String(caught);
          state.delayedOk = false;
          state.delayedResult = "";
          state.delayedError = message.slice(0, 200);
        }
        await ctx.setState({ ...state });
        continue;
      }
      if (event.type !== "chat") continue;
      const state = hydrate(ctx.state);
      state.chats += 1;
      if (event.message.body === DELAYED_SECRET_CODE) {
        state.delayed += 1;
        ctx.clock.schedule(STOP_TIMER_ID, STOP_DELAY_MS);
        await ctx.setState({ ...state });
        continue;
      }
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
