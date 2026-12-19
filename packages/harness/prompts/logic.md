# Logic

Write `logic.ts`. It is the only file that runs, and it runs in the host runner, not in Node.

    import { defineGoof } from "@goofs/goof-sdk";

    export default defineGoof({
      name: "chat-score",
      initialState: { score: 0, label: "idle" },
      async run(ctx) {
        for (;;) {
          const event = await ctx.nextEvent();
          if (!event) break;
          if (event.type === "chat") {
            await ctx.setState({ score: ctx.state.score + 1, label: "counting" });
          }
        }
      },
    });

`initialState` must be a static object literal: no function calls, spreads or computed values. Write arrays out literally or populate them inside `run` with `ctx.setState`.

`run(ctx)` starts once per instance. Wait for events in a loop and handle them one at a time.
Keep durable data in the state contract: read `ctx.state` and publish with `await ctx.setState(patch)`.
A chat event is `{ type: "chat", atMs, message: { id, author, body } }`.

The context:

- `ctx.nextEvent()` pulls the next host event; it resolves to `null` when the stream ends.
- `ctx.clock.now()` returns host time in milliseconds. Each event carries `atMs`.
- Events have type `chat`, `control`, `timer`, `tick`, `scene` or `custom`.
- `ctx.controls` holds the current control values. Control changes and panel buttons arrive as
  `{ type: "control", id, value }`; a panel button with `action="action.reset"` arrives with
  `id: "reset"` and `value: true`.
- Bindings take one request object and return a promise:
  - `await ctx.chat.send({ body })`
  - `await ctx.twitch.chat.read({ limit })`
  - `await ctx.twitch.events.read(kind)`
  - `await ctx.twitch.points.manage({ action })`
  - `await ctx.tts.speak({ text })` returns `{ spoken, clipId, durationMs }`
  - `await ctx.llm.complete({ prompt, system? })` returns `{ text, finishReason }`
  - `await ctx.obs.state.read()`, `await ctx.obs.scene.switch({ scene })`
  - `await ctx.audio.play({ cue, volume? })`
  - `ctx.emit({ name, payload })`

Banned in logic: `eval`, `new Function`, dynamic `import()`, regular expressions, `node:`
imports, `fetch` and every other network API, `process`/`global`/`globalThis`, `Buffer`,
timers (`setTimeout`, `setInterval`), `Map`, `Set`, `Date`, `Intl`, and `Math.random`. Time
comes from the runner, randomness from the seeded host, and every outward call goes through a
binding the streamer consented to. Store lists and per-user records as arrays of fixed-key objects
in the state contract.

Import only `@goofs/goof-sdk` and files inside the goof directory.
