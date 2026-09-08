# Platform integrations — Twitch now, YouTube/Kick later, no pretend parity

**The question this settles:** how does platform-specific reach (viewer count, follows, subs,
raids, channel points, …) enter the contract, given that we want a lot of Twitch surface now and
*limited, non-parity* YouTube/Kick support later?

**The answer:** per-platform primitives under a `goof.twitch` namespace, not a platform-neutral
abstraction. Abstract only the handful of concepts that are genuinely identical on every
platform. Everything else is named for the platform it belongs to, and the streamer picks the
target platform before describing the goof.

This supersedes the "reserved `stats` namespace, one neutral provider" plan in
[Contract Dry-Run](Contract%20Dry-Run.md#2-there-was-no-stats--half-fixed-deliberately) and the
`stats` line in [Beta.md](Beta.md#the-one-primitive-rule).

## Why not a neutral abstraction

The instinct is a `PlatformEvents` interface shaped like `ChatSource` — clean, vendor-free, one
provider behind it. It's the wrong call here, for the reason the repo already distrusts:

- **No parity, ever.** Channel points, predictions, native polls, hype trains, bits — Twitch
  products with no YouTube or Kick equivalent. A neutral interface either shrinks to the
  intersection (loses every interesting mechanic) or fills up with `// null on YouTube` landmines.
- **`selectedViewer` again, larger.** "An interface whose only implementation is a fake is how
  the first build shipped `selectedViewer`" (Contract Dry-Run). A `PlatformEvents` interface with
  Twitch as its only implementation for 12+ months is exactly that, and the design pressure to
  keep it "neutral" would bend it away from what Twitch actually sends.
- **It doesn't break the one rule.** The "no vendor vocab" rule is really two rules; only the
  platform half is affected, and it was never doing the job people assume. See next section.

## Two bans that look like one

The "no vendor vocab" rule is really two rules with different jobs, and only one of them is
touched here.

**The TTS/LLM vendor-name ban stays, unchanged.** Its job is to keep provider-switching real.
ElevenLabs/Azure/DeepSeek/Kimi are swappable backends; a goof that knows which one it's talking
to is a goof that breaks the day the streamer switches it — its prompts will be tuned to the
wrong model's quirks. So a goof names a *role* (`voice: "narrator"`, `goof.llm.complete(...)`)
and everything vendor-specific — prompt shape, reasoning effort, retry-with-correction,
`VendorSpec.schemaLeadsTheRequest` — lives in `packages/tts` / `packages/llm`. There is nothing
for the prompt to "describe" about a vendor, because the goof has no decision that depends on
which one it is. The moment it has such a decision, it's coupled and un-switchable. Cheap,
mechanical, load-bearing.

**The platform-name ban is lifted.** Twitch/YouTube/Kick are product choices a streamer makes,
not backends we swap under them. Everyone knows the names, non-parity is permanent, and this doc
already decided not to abstract them. `packages/twitch` and `goof.twitch` name Twitch freely —
the same way `packages/tts` names ElevenLabs. The contract harness's vocab check narrows to "core
packages only; the platform package owns its platform's words."

The two bans touch in exactly one place: `ChatMessage.source.id`. See open question 5.

## The line: what stays neutral

Abstract a concept **iff it is isomorphic on every platform we would ever support** — same
fields, same meaning, no caveats.

| Concept | Neutral? | Why |
|---|---|---|
| Chat message (`{userId, text, timestamp, source}`) | **Yes** — `ChatSource` stays exactly as built | A message has a user and text everywhere. The versus goof (Twitch chat vs YouTube chat) needs the unified `source`-tagged stream. |
| Viewer pool (`goof.pool`) | **Yes** — unchanged | Derived from chat, not from a platform API. |
| `tts` / `llm` / `audio` | **Yes** — unchanged | Nothing to do with the streaming platform. |
| Viewer count | **No** → `goof.twitch` | A number everywhere, but YouTube concurrents behave differently and the only goof that wants it is Twitch-only. One impl = don't abstract yet. |
| `stream.online` / `.offline` | **No** → `goof.twitch` | "Is the broadcast live" looks neutral; same reasoning — promote it if a second platform ever needs it. |
| follow / sub / gift / resub / cheer / raid | **No** → `goof.twitch` | Tiers, amounts, currency, and which events even exist all differ. |
| channel points / predictions / polls / hype train | **No** → `goof.twitch` | Twitch-only products. |

The principle is coherent, not a compromise: neutral where the concept is truly the same,
platform-named where it isn't.

## Generation-time platform pick

A new **step 0** before triage: the streamer picks the target platform(s). It drives three
things:

1. **Prompt surface.** `contractSurface()` renders `goof.twitch` declarations only when Twitch is
   picked. A Twitch+YouTube goof sees only the neutral core. Fewer irrelevant primitives is
   strictly better generation (`tests-probe`, drafting rules).
2. **`implementedCapabilities()` for triage.** Triage reasons about the picked platform's surface,
   so "reacts to a raid" is buildable for a Twitch goof and refused (capability parked) for a
   YouTube one — honestly, because it *is* missing there.
3. **`capabilities.ts` vocabulary.** The declarable union gains per-platform tokens (below).

v1 is **one platform per goof** (a 1-of-N pick, Twitch the only option). The only cross-platform
path that ships is chat's existing multi-`source` stream. "Port this Twitch goof to Kick" =
regenerate against `goof.kick` when that exists — regeneration is already the main path
([iteration is the main path](Beta.md)).

## The context shape

`GoofContext<TState>` → `GoofContext<TState, TPlatform>`. `goof.twitch` is present on the type
only when `TPlatform` includes Twitch — the same `Pick`-over-a-type-parameter move the dry-run
anticipated for capabilities. Generated code for a Twitch goof writes `goof.twitch.onRaid(...)`;
a bundle that picked no platform never sees the namespace.

`GoofCapability` splits:

- **Neutral:** `chat:read`, `chat:send`, `pool`, `tts`, `llm`, `audio` — unchanged.
- **Twitch:** `twitch:viewers`, `twitch:events` (follow/sub/cheer/raid), and reserved-only
  `twitch:channel-points`, `twitch:predictions`, `twitch:polls`, `twitch:hype-train`.

`stats` (reserved, never shipped) is **removed** — nothing depends on it, breaking changes are
free, and `twitch:viewers` is the honest name.

`implementedCapabilities()` gets one notch finer: today it maps `capability.split(":")[0]` to a
`GoofContext` member. `twitch:*` all map to `twitch`, which is too coarse — a reserved
`twitch:polls` would read as implemented the moment `goof.twitch` exists. Either `goof.twitch`
carries sub-objects the check can see, or the derivation reads one level deeper. Implementation
detail, flagged here so it isn't a surprise.

## Rehearsal

The three-part pattern chat already has (`twitch.ts` / `simulated.ts` / `router.ts` +
per-instance routing for dry-mode swap) is **paralleled**, not reworked, once per platform:

- `SimulatedTwitchSource` — `inject`-style methods to set viewer count and fire fake
  events, exactly as `SimulatedChatSource.inject` puts a message in front of a goof.
- `TwitchSourceRouter` — per instance, swaps simulated ↔ real, reports its identity so a goof
  can't tell it's being rehearsed.
- **Take DSL steps.** `logic.test.ts` gains step kinds alongside `say()` — `setViewers(n)`,
  `raid({ from, viewers })`, etc. — and `runGoofTests` / the test context gain the matching
  seams (`test.setViewers(...)`), so a generated test for the curtain goof can drive the count
  up and down deterministically.

## The 4th contract goof

`apps/runtime/test/contract.test.ts` runs `spotlight` / `bingo` / `soundboard`. Add
**`goofs/curtain`** — view + `twitch:viewers`, no chat, no pool, no metered call. It's the
structural point none of the three cover: *external reach that is neither chat nor metered*. The
threshold goof itself is tiny; it exists to hold the primitive honest, the same way soundboard
holds the `audio` control kind honest.

## What Twitch surface to wire, and in what order

The per-platform structure makes breadth cheap: no abstraction to design, just Twitch payloads
normalized (no raw IRC tags, no `_id` fields) and passed through. Per capability the real work is
EventSub wiring + simulated support + a take step + a test seam + a triage token.

### Tier A — build first (establishes everything above)

`stream.online` / `stream.offline` (EventSub, no scope) + **viewer count** (Helix `GET /streams`,
polled ~30–60s, no scope — `/streams` has no "count changed" event, polling is the only way).

Surface (as built): `goof.twitch.viewers.current()` / `.onChange()` give the raw polled count
(deduplicated on an unchanged value, not smoothed) and **nothing else** — comparing the count
to a threshold, inverting on a direction control, and any flap-guard are the goof's own logic.
A `gate({ control, direction, hysteresis? })` helper was built first and **removed 2026-09-08**:
it was one goof's logic (`curtain`) living in `@goofs/platform-primitives`, its baked-in
hysteresis (floor of 1 viewer) broke a real "stream full at 5" request, and the right flap
policy is per-goof anyway. The threshold/direction comparison is ~6 lines in `goofs/curtain/logic.ts`.
Backs the [curtain goof](Goof%20Catalog.md#only-8000-people-can-watch-this-stream) — the one
catalog entry that needs stats, and the one that "forces the shape honestly."

### Tier B — cheap follow-ons, same pattern, do together

`channel.raid` (no scope, carries raid size) · `channel.follow` (`moderator:read:followers`) ·
`channel.subscribe` / `.subscription.gift` / `.subscription.message` (`channel:read:subscriptions`)
· `channel.cheer` (`bits:read`).

All are "event happened + normalized payload" — one `goof.twitch.on<Event>` each, a variant on
the simulated source, a take step. No new architecture. Together with Tier A this covers the
entire "stream-event-reactive goof" archetype (online/offline, viewers, raids, follows, subs,
cheers).

### Tier C — reserve the names, design later

`channel.channel_points_custom_reward_redemption.add` · `channel.prediction.*` ·
`channel.poll.*` · `channel.hype_train.*`.

These have real lifecycle (begin/progress/end), couple to streamer-side configuration, and
polls/predictions/channel-points are "one abstraction wearing two names" per the dry-run. Three
catalog goofs want them (AI Invasion, Endless Debate). Tokens go into the union now; the
namespace waits for a specific goof to force each shape — same discipline as Tier A. Building all
four at once is the "while I'm in there" pattern.

### Tier D — skip

Moderation/admin events (ban, timeout, automod, warnings, VIP/mod changes, chat settings),
charity campaigns, shoutouts, drops. Not goof inputs; no catalog demand.

## OAuth scopes

**Decision: request the full read roadmap at sign-up** (Tiers A–C), no per-goof connection
step. Re-auth to add a scope later is real friction, and broad-scope-at-signup is the
established pattern (Streamlabs, StreamElements). Concretely, on top of today's `user:read:chat`
+ `user:write:chat`:

`moderator:read:followers`, `channel:read:subscriptions`, `bits:read`, `channel:read:redemptions`,
`channel:read:predictions`, `channel:read:polls`, `channel:read:hype_train`.

**No write scopes beyond chat.** No `channel:moderate`, no `channel:manage:*`. A goof observes
the stream; it does not run it.

The scope list lives in **two** places that can't import each other (`apps/web/src/lib/twitch.ts`
and `apps/runtime/src/chatSource/twitch.ts` → generalize to the platform source);
`twitch-probe` already diffs granted-vs-expected, so keep that check and point it at the new list.

**Watch item:** the consent screen gets longer. If Phase 0 cold outreach shows streamers
bouncing at authorization, trim to Tiers A–B and take the re-auth hit for C.

## Sequencing against Beta.md

This is bigger than the M8 one-primitive slot — it's the architecture the primitive lands in.

- **Tier A + the architecture** (context type param, `packages/twitch`, simulated source, router,
  take steps, curtain contract goof, platform pick step) is the M8 "one primitive" line item,
  timeboxed as before.
- **Tier B** is a small follow-on, in scope for M8 if Tier A lands clean.
- **Tier C** is post-beta unless Phase 0's decision rule specifically calls for one of its goofs.
- The platform pick step and `GoofContext<TState, TPlatform>` are the parts to get right the
  first time — they're on every stored definition version from here on.

## Open questions

Four of the five were settled building Tier A/B (2026-09-07/08); the resolutions are in the code
and summarised here.

1. **Sub-namespace granularity.** *Resolved: sub-objects.* `goof.twitch` carries
   `viewers` / `stream` / `events` (`TwitchContext` in `packages/goof-sdk/src/twitch.ts`), so
   `implementedCapabilities(platforms)` and the reserved-token check read one level deeper and
   stay mechanical.
2. **`goof.twitch` before the streamer has finished OAuth.** *Resolved: no-op that logs once to
   the panel*, deduped like `warnOnceAboutClip` (`createTwitchDirector` in
   `packages/platform-primitives/src/twitch.ts`). `viewers.current()` returns `null`,
   `stream.status()` returns `"unknown"`, no handler fires. Consistent with the rest of the
   context.
3. **Viewer-count smoothing window.** *Resolved: none, and not the platform's problem.*
   `onChange` emits the raw poll value (deduped on an unchanged count). The `gate` helper that
   used to apply threshold hysteresis was removed (see Tier A) — flap policy is per-goof, and
   `curtain` at its default 8,000 threshold doesn't need one. If a real channel ever shows a
   goof flapping, a debounce goes *in that goof's `onChange` handler*; a platform-wide
   time-based debounce only lands here if many goofs independently need the same one.
4. **Multi-select platform pick pre-YouTube.** *Resolved: no.* Ships 1-of-N (`PlatformId =
   "twitch"`); revisit when `goof.youtube` is real.
5. **Does `ChatMessage.source.id` stay opaque?** *Resolved: yes, kept opaque* — no code change,
   the rule is stated in prose on `ChatSource`'s doc comment (`packages/goof-sdk/src/chat.ts`):
   generated code must never write `if (msg.source.id === "twitch")`. A goof that does silently
   does nothing on any other connected channel, and the versus goof (Twitch chat vs YouTube
   chat, scored against each other) needs the unified `source`-tagged stream. The per-platform
   alternative (`goof.twitch.onChat` / `goof.youtube.onChat`, versus goof merges by hand) was
   considered and rejected: it costs the one genuinely isomorphic abstraction we have.
