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
      if (event.type === "custom" && event.name === "bad") {
        await ctx.setState({ chatCount: -1 });
      } else if (event.type === "custom" && event.name === "fill-budget") {
        // The rejected write and the probe use the last two effects in a 64-effect turn.
        for (let i = 0; i < 62; i++) await ctx.setState({ llmStarted: true });
      } else if (event.type === "custom" && event.name === "write") {
        await ctx.setState({ chatCount: 1 });
      } else if (event.type === "custom" && event.name === "stepped") {
        await ctx.scene.emit({ sceneId: "stage", command: { op: "clear" } });
        await ctx.setState({ lastChat: "stepped" });
      } else if (event.type === "custom" && event.name === "probe") {
        await ctx.setState({ lastChatAt: ctx.clock.now(), chatCount: ctx.state.chatCount + 1 });
        ctx.clock.schedule("probe", 2000);
      } else if (event.type === "timer" && event.id === "probe") {
        await ctx.setState({ lastChat: "timer" });
      } else if (event.type === "custom" && (event.name === "slow" || event.name.startsWith("queue-"))) {
        await ctx.setState({ llmStarted: true });
        try {
          const result = await ctx.llm.complete({ prompt: event.name === "slow" ? "slow effect" : event.name });
          await ctx.setState({ llmDone: true, llmReply: result.text.slice(0, 200) });
        } catch (caught) {
          if (event.name === "queue-hold") {
            await ctx.scene.emit({ sceneId: "stage", command: { op: "clear" } });
            await ctx.setState({ lastChat: "recovered" });
          }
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
