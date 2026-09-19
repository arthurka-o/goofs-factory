# MVP

The MVP was **spotlight** — a randomly chosen Twitch viewer gets audio-reactive presence on stream via TTS + overlay. It shipped with M5 (2026-09); current state in [STATUS.md](STATUS.md).

Scope decisions live in [Beta.md](Beta.md)'s "Scope line" and "Cut list"; the MVP goof itself is now a permanent contract test ([`goofs/spotlight`](../../goofs/spotlight/)). The "two structurally different goofs running at all times" rule is the only design point from this doc that wasn't subsumed — it is the architectural shape, not the MVP.
