# Closed beta — the path to first streamers

**What this is:** the plan to get Goofs Factory in front of a handful of cold-contacted small
streamers. Onboarding is **fully self-serve** — a granted streamer goes from sign-in to a
running goof with no help from Arthur — but access is **allowlist-gated**: only streamers Arthur
grants can get in. No metering, no payment. The delta to public launch is small on purpose:
allowlist off, metering on, payment on.

Milestone status lives in [STATUS.md](STATUS.md) as M8, not here.

## Scope line

A beta streamer can: sign in with Twitch → describe a goof → get a working overlay + control
panel → rehearse it in dry-mode → drop the overlay URL into OBS → run it live → ask for changes
in plain language.

Anything not on that path is cut.

## The gate: measure before building (Phase 0)

The core promise — describe a goof, get a usable goof — has run maybe six times, all against
DeepSeek. Before spending engineering weeks on a beta, get a number.

- 25 realistic descriptions across the in-scope archetypes: chat-as-single-agent,
  chat-as-individuals, message rewriting, chat-driven counters/leaderboards, spotlight variants,
  soundboard. In-scope = what `chat:read`, `pool`, `tts` and `audio` support — no polls, viewer
  identity or command parsing.
- Run each through `generate-web`. Score: **ships as-is / ships after one revision / needs
  hand-holding / can't build.**
- Run the same 25 through **MiniMax-M3 and DeepSeek-pro**. Pick one vendor from the score.
  Triage-probe stand-ins are already on record
  ([`measurements/2026-09-18-minimax-vendor/`](../measurements/2026-09-18-minimax-vendor)):
  MiniMax-M3 19–20/20 (median 19), DeepSeek-pro 17–19/20 (median 18), MiniMax-M3 ~2× faster
  median latency. The 25-description measurement is the actual decision-rule input; the
  probe is a stand-in.
- Output: *"X% of realistic descriptions produce something a streamer would use within one
  revision."*

Decision rule:

- **≥70% usable within one revision** → beta scope is right, proceed.
- **~40–60%, failures are narrow scope** → the one-primitive slot goes to the most-requested
  missing capability.
- **~40–60%, failures are subtly-wrong goofs** → the one-primitive slot goes to closing the
  test-observability gaps (`outward` sentences, overlay-derived state) instead. New primitives
  don't help if the existing ones produce broken goofs.
- **<40%** → beta is premature. The pipeline is the work, not the beta.

The scored bundles double as Twitter demo material and beta onboarding examples.

## Must-build

Only these.

1. **Deploy it.** `docker compose build` has never run. One VPS, compose + Caddy for TLS, a
   domain, DB backup (`litestream` to object storage, or a nightly snapshot — SQLite is
   single-box), Twitch OAuth redirect URL for the real domain, secrets on the box. This is M0
   finished. Finite.
2. **Tenancy fixes.** `connectTwitch` / `twitch-probe` resolve `env.streamerId` instead of the
   instance's streamer — breaks the moment a second real streamer goes live, so now blocking.
   OAuth start route rate-limited.
   **Done 2026-09-20:** per-streamer `TwitchSources` registry
   (`apps/runtime/src/twitch/registry.ts`) replaces the boot-time single auth session;
   `GoofManager.applyChatMode` and `bootRunning` thread `instance.streamerId`.
3. **Spend guard.** No metering means one streamer or one bug runs up the LLM bill, and nobody
   is watching each account by hand. Per-streamer daily generation cap (~10), a global kill
   switch, a low-balance alert on the vendor account.
4. **Access control.** An allowlist gate on sign-in (granted / not granted), plus an admin
   action for Arthur to grant a streamer — an invite code or a flag toggle, whichever is less
   code. A not-granted sign-in lands on a "request access" page, not an error.
5. **Self-serve first-run flow.** This is the big one — budget for it accordingly. It has to
   work unattended for a non-technical streamer: sign in → allowlist check → "create your first
   goof" → `/create` → an OBS setup card a non-dev can actually follow (overlay URL, 1920×1080,
   where it goes in OBS, how to confirm it's live) → rehearse (discoverable, not buried) → go
   live → revise when it's wrong. Error states have to be recoverable without a DM. Hide or
   un-mock anything on the dashboard off this path (token-balance pill, Settings, Library if it
   isn't ready).
6. **Whatever Phase 0 breaks** in generate → rehearse → revise. Includes the two paths never run
   for real: step 13 revision against a real vendor, and rehearsal/takes against a real
   generated goof.

## The one-primitive rule

Exactly one new primitive before beta. Timeboxed to one week. Built only if Phase 0's decision
rule calls for it. Not two. Not "and while I'm in there" — that is the burnout pattern.

**Already spent, ahead of schedule (2026-09-07/08).** The one-primitive slot went to **Twitch
viewer count** — `twitch:viewers`, the shape [Platforms.md](Platforms.md) settles (revising the
"`stats`, no Twitch vocabulary" framing this section originally had — platform reach beyond chat
is now per-platform, not a neutral abstraction). It landed as **Tier A + Tier B** together:
viewer count / stream lifecycle *and* raid/follow/sub/gift/resub/cheer, plus the whole
per-platform pattern (`@goofs/twitch`, simulated source, per-instance router, take steps,
step-0 platform pick, `goofs/curtain`, `SDK_VERSION 6`). The Twitch API half is verified against
a real channel (`platform-probe`); a real vendor generation using `goof.twitch` is not yet run.
Tier B alongside Tier A is the "and while I'm in there" the rule warns against — noted so the
next primitive ask gets the pushback this one didn't.

Why it was a safe pick regardless of Phase 0:

- Distinct DougDoug archetype (viewer-count threshold goofs) that is mechanically simple — the
  goofs are trivial, the primitive is the only missing piece.
- Already anticipated: the capability name was reserved; triage excluded it pending a namespace.
- Constraints: Twitch-only. The platform exposes the raw polled count (`goof.twitch.viewers`);
  the threshold comparison and direction are the goof's own logic (a `gate` helper was built
  and then removed 2026-09-08 — see [Goof Catalog](Goof%20Catalog.md)). Needed a 4th contract
  goof (`goofs/curtain`) — tiny.

So Phase 0's decision rule now chooses between "nothing more" and the test-observability fixes
(`outward` sentences, overlay-derived state) — the capability path is closed.

## Cut list

Not in closed beta, no apology needed: metering, tokens, payment, the free/paid tier split,
library/publishing/sharing, curated roster, chat-filter policy, retention/redaction, the
scenario question step, polls, stable viewer identity, structured command parsing, multi-vendor
as a visible feature, real sandboxing of generated code, OBS scene control.

## Sequence (≈7–9 weeks from 2026-09-07)

Self-serve onboarding is what moved this from 6–8 weeks. The first-run flow is real product
work now, not a cleanup pass.

| When | What |
|---|---|
| Weeks 1–2 | Phase 0 measurement (low-effort, fits around other work). Vendor pick: **MiniMax-M3 vs DeepSeek-pro** (MiniMax-M3 added 2026-09-18; triage-probe stand-ins already show it ahead on reliability and latency). Start weekly Twitter clips. |
| Week 3 | ~~The one primitive (`twitch:viewers`, Twitch-only, 4th contract goof)~~ — **done early, 2026-09-07/08** (Tier A+B). Slot now spends on the test-gap fixes only if Phase 0 says so. |
| Weeks 4–7 | Deploy + tenancy fixes + spend guard + access control + the self-serve first-run flow. Arthur dogfoods it as it comes together — runs generated goofs end to end as a streamer would, no shortcuts — and fixes what breaks. |
| Weeks 7–9 | Cold outreach to small streamers in adjacent communities. Grant access one at a time, watch each onboarding land unattended (the generation event log is queryable from the runtime's DB), step in only when someone is genuinely stuck. |

Closed beta start: **early November**. Scope flexes to hold it; the date does not move.

## Twitter

Cold outreach makes Twitter **social proof for the DM**, not a recruitment funnel. A streamer
you message checks your feed; 4–5 weekly clips of "described this → it works on stream" makes you
a real project instead of a stranger.

- One post a week. Screen recording, description text visible, goof running on a real stream.
- Never post architecture — it invites bikeshedding and no streamer cares.
- Frame: "interactive stream segments without writing code." Do not imply any affiliation with
  DougDoug — IP.
- Measure by whether it makes cold DMs land, not by follower count.

## Open decisions

- **Vendor** — decided by the Phase 0 score. Single vendor, choice hidden from streamers.
- **Beta date** — early November. Scope flexes to hold it; the date does not move.
- **Outreach list** — cold, small streamers in adjacent communities. List-building is a
  Weeks 5–7 task, in parallel with the flow work.
- **Grant mechanism** — invite code vs. per-account flag. Decide when building must-build #4;
  pick whichever is less code.
