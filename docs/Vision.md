# Vision

> Original product brief from `8300f57:docs/Vision.md`. For delivery, read “SaaS” as the local-first app and managed services in [Desktop Plan](Desktop%20Plan.md). The [Goof Catalog](Goof%20Catalog.md) supplies the reference cases.

## Problem

Streamers run elaborate interactive segments ("goofs") — chat-driven games, TTS-powered viewer takeovers, AI personas, etc. Someone like Doug Doug can do this because he's built up his own toolkit of reusable scripts over time and can code new goofs on top of it. Most streamers don't have that: no accumulated toolkit, no engineering skill to build or maintain one, and each goof still needs an OBS overlay, a backend script, and a control panel to actually work.

## Solution

Goofs Factory is a SaaS that makes producing goofs easy and fast, for every streamer, using LLMs to do the heavy lifting instead of hand-coded one-offs.

(Doug Doug's goofs are the reference set that inspired this — his specific bits/branding won't be in the actual product, for IP reasons.)

## How

- We build and maintain a library of tested primitives: ready-to-go TS scripts/types that handle the API plumbing (Twitch, ElevenLabs, others).
- LLMs combine and lightly extend those primitives to produce the specific goof a streamer asks for. A fixed plugin system can't be flexible enough to cover every creative goof people will want — LLMs generating from primitives can.
- Because LLM-built goofs can malfunction, every goof gets a dry-mode with simulated Twitch chat, so streamers can test before going live without needing real viewers.

## Target audience

Any Twitch streamer who wants Doug Doug-style interactive stream segments without building them from scratch themselves.
