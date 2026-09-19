Decided 2026-08-31: **do not build** the static/LLM check that would validate each drafted
scenario sentence against `implementedCapabilities()` before a build. It was STATUS "Next"
item 1.

The trigger was one probe observation — drafting invented *"if the chosen viewer leaves
chat, a different viewer is picked"* for spotlight (no leave event / presence in the SDK).

**Why:** it was a single instance, on `deepseek-v4-pro` (the stronger model, not flash), with
no recurrence in later probe runs. A cheap static check can't match free-text sentences to a
capability list; the reliable version is a model call on every build. Arthur's call: models
get smarter and this failure class shrinks, so building a gate from one sample is not worth
it — same reasoning the M6 section uses against per-failure prompt rules.

**How to apply:** leave it deferred. The request-log reader now exists (`/dev/requests`,
landed 2026-08-31) with a "parked capabilities" section that surfaces exactly this signal.
Revisit this check only once that section shows capability-invention recurring across real
generations. Don't re-propose it as "the next thing" without that data.

**Update 2026-09-01:** the first real web run (`/dev/requests` run `da2cebfe`) surfaced a
*different* failure — the "split my streaming screen into sliding-puzzle pieces" description.
Triage waved it through (mechanic buildable, premise needs live video the overlay can't
touch), then drafting *laundered* the premise — rewrote it as an abstract 3×3 of numbered
cells, video gone. Caught only at triage-review after the streamer re-added "the content of
the grid is my Twitch stream". So drafting doesn't only invent capabilities, it also silently
drops unbuildable requirements. Being pursued as a **triage** fix first (see
[triage-premise-level-blind-spot](triage-premise-level-blind-spot.md)): `apps/runtime/scripts/triage-probe.ts` battery extended
with 5 premise-level cases, baseline 11/16 in `measurements/2026-09-01-triage-premise-level/`.
If premise-level misses turn out common and the triage-prompt fix doesn't hold, the fallback
is triage-review over the *drafted* scenarios (not just streamer edits) — which is this
deferred check in a stronger form.
