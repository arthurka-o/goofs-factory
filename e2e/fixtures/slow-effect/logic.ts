import { defineGoof } from "@goofs/goof-sdk";
import type { State } from "./state";

export default defineGoof<State>({
  name: "slow-effect",
  initialState: {
    chatCount: 0,
    lastChat: "",
    lastChatAt: 0,
    llmStarted: false,
    llmDone: false,
    llmReply: "",
    error: "",
  },
  async run(ctx) {
    for (;;) {
      const event = await ctx.nextEvent();
      if (!event) break;
      if (event.type === "custom" && event.name === "slow") {
        await ctx.setState({ llmStarted: true });
        try {
          const result = await ctx.llm.complete({ prompt: "slow effect" });
          await ctx.setState({ llmDone: true, llmReply: result.text.slice(0, 200) });
        } catch (caught) {
          const message = caught instanceof Error ? caught.message : String(caught);
          await ctx.setState({ error: message.slice(0, 200) });
        }
      } else if (event.type === "chat") {
        const next = (ctx.state.chatCount ?? 0) + 1;
        await ctx.setState({
          chatCount: next,
          lastChat: event.message.body.slice(0, 200),
          lastChatAt: typeof event.atMs === "number" ? event.atMs : 0,
        });
      }
    }
  },
});
