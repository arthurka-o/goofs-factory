`docs/Beta.md` (2026-09-07) is the plan to get Goofs Factory in front of cold-contacted small
streamers. Onboarding is **fully self-serve** (a granted streamer needs no help from Arthur),
but **allowlist-gated** — only streamers Arthur grants get in. No metering, no payment. Delta to
public launch: allowlist off, metering on, payment on.

Key decisions:
- **Phase 0 measurement gates the beta.** 25 realistic descriptions scored (ships as-is / after
  one revision / hand-holding / can't build), run through Kimi M3 and DeepSeek — vendor picked
  from the score. Decision rule in the doc keys off the % usable-within-one-revision.
- **One new primitive max before beta, timeboxed to a week.** If Phase 0 calls for a capability
  it's `stats` (Twitch-only, clean interface, 4th contract goof). If failures are subtly-wrong
  goofs instead, the slot goes to test-observability gaps.
- **Must-build:** deploy (`docker compose build` never run), tenancy fixes (`connectTwitch`
  resolves `env.streamerId` not the instance's streamer), spend guard, access control
  (allowlist + grant mechanism), self-serve first-run/OBS flow (real product work — must work
  unattended for a non-technical streamer, error recovery included).
- **Date:** first external streamer early Nov 2026 (~7–9 weeks). Scope flexes, date doesn't.
  Self-serve onboarding is what pushed it past the original 6–8.
- **Twitter:** weekly "described this → works on stream" clips, as social proof for cold DMs, not
  a funnel. No architecture posts. No DougDoug affiliation implied (IP).

**Why:** Arthur was feeling burnout from open-ended polishing. The fix is a hard date + real
users + refusing to add "just one more" primitive.

**How to apply:** when new feature/primitive work is proposed pre-beta, push back against
anything not in `docs/Beta.md`'s must-build or the single primitive slot. See
[iteration-is-the-main-path](iteration-is-the-main-path.md), [predeployment-breaking-changes-free](predeployment-breaking-changes-free.md).
