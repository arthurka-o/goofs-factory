import { defineGoof } from "@goofs/goof-sdk";
import type { JsonValue } from "@goofs/goof-sdk";
import type { State } from "./state";
import { hydrate } from "./state";

export default defineGoof<State>({
  name: "outward-denied",
  initialState: {
    mode: "idle",
    denied: false,
    error: "",
    observed: "",
    result: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type !== "custom") continue;
      const state = hydrate(ctx.state);
      if (event.name.startsWith("obs.")) {
        state.observed = event.name;
        await ctx.setState({ ...state });
        continue;
      }
      if (event.name === "twitch-op") {
        const payload = (event.payload ?? {}) as { op?: string; args?: JsonValue };
        const op = String(payload.op ?? "");
        const args = payload.args ?? {};
        try {
          let result: unknown;
          if (op === "chat.read") {
            result = await ctx.twitch.chat.read(args as never);
          } else if (op === "poll.manage") {
            result = await ctx.twitch.poll.manage(args as never);
          } else if (op === "prediction.manage") {
            result = await ctx.twitch.prediction.manage(args as never);
          } else if (op === "points.manage") {
            result = await ctx.twitch.points.manage(args as never);
          } else {
            continue;
          }
          state.mode = "twitch:" + op;
          state.result = JSON.stringify(result).slice(0, 2000);
          state.denied = false;
          state.error = "";
        } catch (caught) {
          const message = caught instanceof Error ? caught.message : String(caught);
          state.mode = "twitch:" + op;
          state.denied = true;
          state.error = message.slice(0, 200);
        }
        await ctx.setState({ ...state });
        continue;
      }
      state.mode = event.name;
      try {
        if (event.name === "obs") {
          await ctx.obs.scene.switch({ scene: "Break" });
        } else if (event.name === "tts") {
          await ctx.tts.speak({ text: "hello" });
        } else if (event.name === "llm") {
          await ctx.llm.complete({ prompt: "hello" });
        } else {
          continue;
        }
        state.denied = false;
        state.error = "";
      } catch (caught) {
        const message = caught instanceof Error ? caught.message : String(caught);
        state.denied = true;
        state.error = message.slice(0, 200);
      }
      await ctx.setState({ ...state });
    }
  },
});
