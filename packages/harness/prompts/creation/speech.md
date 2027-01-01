# Spoken lines

Use `"integrations":["tts"]` and `"permissions":[{"action":"tts.speak","resource":"tts","effect":"allow"}]` in goof.json. The streamer configures the voice in Settings. Send `await ctx.tts.speak({text: "…"})` with the exact words for the matching trigger. Count only successful requests. Catch denial without retrying.

Handle fixed chat messages directly in logic.ts: compare `event.message.body` to the exact string on a chat event. These need just the event handler. Reserve controls.ts for the approved Studio buttons and settings. For each button declare its tested ID and approved label and wire an enabled panel button to `action.<id>`. A chat-only panel shows status.

On revisions keep each unchanged trigger and retire replaced triggers. Preserve the existing state schema when possible. `expectSpeech` checks actual simulated requests; an empty list means silence.
