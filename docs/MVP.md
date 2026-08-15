## Goal

Prove out the full plumbing (primitives, LLM generation, OBS overlay, control panel, dry-mode) end to end on one goof, before touching anything else.

## The goof

A randomly chosen Twitch viewer gets visual + audio presence on stream:

- **Needs**: LLM (build the goof from primitives), TTS (voice the viewer's chat messages), Twitch Chat (random viewer selection, messages to voice)
- **Overlay**: the viewer's image (set via control panel) and name, with the image animating when TTS is speaking — audio-reactive movement driven by the TTS audio, similar to what Doug Doug does with an OBS plugin that moves a source based on an audio source's waveform. We'll need to either build this or find an existing ready-to-go JS lib for it.
- **Backend**: TTS generation off the viewer's chat messages, driving the animation.
- **Control panel**: set/change the viewer's image, reroll the randomly chosen viewer.

## In scope

- The real plumbing: Twitch API/chat, TTS (ElevenLabs), OBS overlay, control panel — all built for real, not stubbed.
- **LLM generation itself is in scope, not stubbed out.** We build the primitives this goof needs, then let the LLM combine them into the actual goof — this is the main thing MVP needs to prove works, even though it's the steepest part.
- Dry-mode (simulated Twitch chat) to test the goof before going live with it.

## Out of scope

- Billing / goof tokens (Business Model still has open TBDs there).
- The rest of the Goof Catalog.
- Promoting goofs to the permanent, tested roster.
- Backend-script sandboxing.

## Success criteria

MVP is done when the streamer — Arthur, or a friend — runs this goof live on their own channel, dry-mode tested first, then for real. No external users yet; this is self-dogfooded.

## Timeline

No target date set.
