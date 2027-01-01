# A replaceable recording

Write one short placeholder in the root sounds.json array, for example:
`[{"id":"clip","layers":[{"kind":"whoosh","durationMs":180,"gain":0.5}]}]`

In controls.ts reserve a separate recording slot:
`{ id:"clip_sound", label:"Recording", group:"ready.audio", kind:"select", options:["clip"], default:"clip" }`.
In goof.json declare `"integrations":["audio"]` and `"permissions":[{"action":"audio.play","resource":"audio/clip","effect":"allow"}]`. Use the same cue in all three files. Preserve the existing slot and cue on revision so the streamer can keep their recording.

On each approved press or exact `event.message.body` match call `await ctx.audio.play({cue:String(ctx.controls.clip_sound ?? "clip"),volume:0.7})` once. Use only the approved trigger. For chat keep the panel status-only; for a button bind its exact label to the tested action. Handle a denied request without retrying. Explain how to attach the recording in Configure.
