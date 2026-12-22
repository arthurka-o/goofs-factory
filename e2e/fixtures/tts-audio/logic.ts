import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "tts-audio",
  initialState: { spoken: false, error: "" },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "custom" && event.name === "speak") {
        try {
          const result = await ctx.tts.speak({ text: "hello tts", voice: String(ctx.controls.announcer) });
          await ctx.setState({ spoken: result.spoken === true, error: "" });
        } catch (caught) {
          const message = caught instanceof Error ? caught.message : String(caught);
          await ctx.setState({ spoken: false, error: message.slice(0, 200) });
        }
      }
    }
  },
});
