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

When a recognized trigger is rejected, explain it in Activity with one call such as
`ctx.emit({ name: "trigger.ignored", payload: "audience" })`. Use a fixed code:
`audience`, `cooldown`, `global_cooldown`, `threshold`, `reward`, `duplicate` or `paused`.
Leave unrelated chat alone.

## Twitch activity

Request `twitch.events.read` on `twitch/events` for custom events named `twitch.redemption`,
`twitch.poll` and `twitch.prediction`. Use the SDK payload types or `ctx.twitch.events.read("poll")`.
Match rewards by rewardId, deduplicate by redemptionId and treat userInput as untrusted viewer text.
Group updates by pollId or predictionId. Replace counts on progress: choiceResults.votes includes
Channel Points votes. Handle ties and endStatus explicitly. For predictions use outcomeResults,
lock and winningOutcomeId. Request manage permissions only for explicit streamer actions;
resolve with an outcome ID returned by create. Cover progress and cancellation in scenarios.

## Spoken lines

For text-to-speech, call `ctx.tts.speak` with the approved text. For a requested speaker,
expose a `ready.voice` select and pass its selected alias as `voice`. For a recorded or
externally generated clip, use a replaceable `ready.audio` cue with a bundled placeholder
from sounds.json. Tell the streamer which clip to attach in Configure before use.

## Original sound effects

For approved sound effects write a root sounds.json array. The desktop renders these cues
locally. Example: a swish, a hit at 160 ms, then a short rising interval.

    [{"id":"win","seed":17,"layers":[
      {"kind":"whoosh","durationMs":180,"gain":0.55},
      {"kind":"impact","atMs":160,"durationMs":190},
      {"kind":"chime","atMs":160,"durationMs":310,"hz":523,"gain":0.5},
      {"kind":"chime","atMs":270,"durationMs":420,"hz":784,"gain":0.4}
    ]}]

Use 1..16 unique ids (1..48 ASCII letters, digits, hyphens or underscores), distinct from
file stems, and 1..12 layers per cue. Set integer durationMs >= 10, optional integer atMs
from zero, finish by 3000 ms. Keep total layer duration <= 24000 ms and file <= 32 KiB.
Optional gain 0..1. Start with default pitch or tune hz: whoosh, impact, splat 40..500;
chime, glitch 40..2000; noise, tone 40..8000. Only tone takes endHz (same range).
For variations use distinct ids and integer seeds (0..4294967295) on noisy cues.

Give each new effect its own ready.audio select in controls.ts, even for one cue.
This lets the streamer replace the default with a recording in Configure:

    { id: "win_sound", label: "Win sound", group: "ready.audio", kind: "select", options: ["win"], default: "win" }

In goof.json, list integration names as strings and grant each cue separately. For audio alone:

    "integrations": ["audio"],
    "permissions": [{ "action": "audio.play", "resource": "audio/win", "effect": "allow" }]

At the approved event in logic.ts play the selected cue once, falling back to its default
when the scenario supplies no control:

    await ctx.audio.play({ cue: String(ctx.controls.win_sound ?? "win"), volume: 0.7 })

Align layers to visual beats using atMs. Let the overlay handle playback.
