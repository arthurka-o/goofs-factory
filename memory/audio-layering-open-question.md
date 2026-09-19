As of 2026-08-31, goof audio is: `tts.speak` (one channel per speaker, newest supersedes) plus
the `audio` control kind — press-driven pads, and `goof.audio.play` / `goof.audio.stop` for
goof-decided playback with `gain`/`loop`. Overlap is still "one channel per control, newest
restarts it".

`docs/Implementation Plan.md` frames the next step narrowly as an `overlap: "layer"` option.
Arthur wants the direction reconsidered first: **explore what streamers actually want from audio
in their goofs before committing to a shape.** The likely real need is *parallel audio tracks
playing simultaneously* — a music bed under stingers under TTS, several reaction sounds at once —
not just a one-off "don't restart this channel" flag.

**Why:** the `overlap: "layer"` flag is a small patch on a model (per-control channels) that may
be the wrong model. A goof that mixes a bed + stings + speech wants named tracks with
independent gain/lifecycle, which is a different design than "one channel per control id".

**How to apply:** when this comes up, do a short research pass (DougDoug catalog + streamer
soundboard/OBS-audio conventions) before designing. Don't just implement the flag in the plan.
Relates to [goof-catalog-purpose](goof-catalog-purpose.md) and [iteration-is-the-main-path](iteration-is-the-main-path.md).
