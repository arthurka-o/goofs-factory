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

Use the SDK event types and context methods from the host contracts. Await state changes
before reading the updated state. Match control IDs to the panel's actions. Prefer explicit
streamer choices for curation and overrides; send only intended material to external services.

Use `ctx.clock.schedule(id, delayMs)` for a one-shot wakeup. Use 1–64 ASCII letters, digits,
`.`, `_` or `-` for the id and integer delays of 1–86400000 ms. Reusing an id replaces the pending
timer. Handle `type: "timer"` by id in the event loop; reschedule there for repeated work.
Use `ctx.clock.cancel(id)` to cancel a pending wakeup.

Banned in logic: `eval`, `new Function`, dynamic `import()`, regular expressions, `node:`
imports, `fetch` and every other network API, `process`/`global`/`globalThis`, `Buffer`,
timers (`setTimeout`, `setInterval`), `Map`, `Set`, `Date`, `Intl`, and `Math.random`. Time
comes from the runner, randomness from the seeded host, and every outward call goes through a
binding the streamer consented to. Store lists and per-user records as arrays of fixed-key objects
in the state contract.

Import only `@goofs/goof-sdk` and files inside the goof directory.
