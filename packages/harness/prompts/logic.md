# Logic

Write `logic.ts`. It is the only file that runs, and it runs in the host runner, not in Node.

    import { defineGoof } from "@goofs/goof-sdk";

    export default defineGoof({
      name: "chat-chaos-meter",
      initialState: { score: 0, label: "idle" },
      async run(ctx) {
        ctx.setState({ label: "listening" });
        const event = await ctx.nextEvent();
        if (!event) return;
        ctx.setState({ score: ctx.state.score + 1, label: "counting" });
      },
    });

The context:

- `ctx.nextEvent()` pulls the next host event; it resolves to `null` when none is pending.
- `ctx.state` is the current projection of the state contract.
- `ctx.setState(patch)` publishes a patch; the host orders and acknowledges publishes.
- `ctx.controls` holds the current control values.
- Host bindings are methods on `ctx`: `ctx.twitch.chat.read`, `ctx.tts.speak`,
  `ctx.llm.complete`, `ctx.obs.*`, `ctx.scene.draw`, `ctx.audio.play`, `ctx.emit(...)`.

Banned in logic: `eval`, `new Function`, dynamic `import()`, regular expressions, `node:`
imports, `fetch` and every other network API, `process`/`global`/`globalThis`, `Buffer`,
timers (`setTimeout`, `setInterval`), and `Math.random`. Time comes from the runner, randomness
from the seeded host, and every outward call goes through a binding the streamer consented to.

Import only `@goofs/goof-sdk` and files inside the goof directory.
