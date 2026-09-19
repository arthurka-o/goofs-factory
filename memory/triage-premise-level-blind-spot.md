**Found and fixed 2026-09-01.** Triage (`packages/codegen/src/triage.ts`) missed
"premise-level" unbuildability: a buildable mechanic (chat command, button) sitting on top of
something the platform can't reach **and that has no capability token to be absent**, so the
model reads the silence as permission. Two classes, both first seen in real `/dev/requests`
runs:

- **stream's own video** — run `da2cebfe` (split-my-screen sliding puzzle). Model invented a
  "webcam component".
- **the internet** — run `024c9506` (Wikipedia-constrained chat). Triage refused it but named
  only 1 of 2 gaps and said "it can do the rest" (fetch a Wikipedia article — it can't).

**Fix: prompt only, `TRIAGE_REASONING` stayed `"none"` — reasoning was never the lever.
11/16 → 19/19, no over-refusals.** Four iterations, all in
`measurements/2026-09-01-triage-premise-level/`:
1. overlay/stream-boundary sentence + "## Judge the premise, not just the mechanic" step
2. + the register streamers use ("my screen", "my scene", "what's on stream") — but **over-
   refused the partial-yes case** (bled into audio, doubted TTS)
3. + "TTS/clips *add* audio the way the overlay adds graphics; changing what's already there is
   what it can't do" + "part reachable / part not = partial yes" bridge → 17/17
4. + no-internet boundary ("no web page, no API, no Wikipedia, no weather; the LLM answers
   from training, not live") + "or the internet, or any outside service" in the premise step
   + 2 cases (weather, the Wikipedia run) → 19/19

**Lesson (from step 2):** tightening a "can't touch X" boundary makes triage refusal-happy in
general; always pair it with an explicit "adding is fine, changing/reading is not" carve-out
for *every* medium the boundary touches (graphics AND audio), or it eats partial-yes and
legit-capability cases.

**On reusing `rules.ts` for triage (asked, answered no):** `rules.ts` bans `fetch`/`http`/`fs`
in generated code, but it's an ESLint config (selectors + regexes), not a semantic list like
`implementedCapabilities()` reads off the `GoofContext` interface. Only ~3 of ~10 bans are
triage-relevant (the rest are determinism/exfil), and the messages are repair-loop-facing. The
*fact* is shared and the `triage.ts` doc comment (~line 105) cross-references `rules.ts`, but
the boundary is hand-stated in prose, like the video one. True single-source would be an SDK
constant both cite — a real refactor, payoff is one sentence staying in sync; not done.

**How to apply:** done — don't reopen unless a probe run regresses. Keep all 8 new battery
cases. Both prose boundaries documented in `triage.ts` ~line 105 and mirrored in `docs/STATUS.md`.
Fallback for any future residual: triage-review over drafted scenarios, see
[drafted-sentence-capability-check-deferred](drafted-sentence-capability-check-deferred.md).
