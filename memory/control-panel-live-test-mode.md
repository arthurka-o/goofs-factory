The control panel (`apps/web/src/app/control/[instanceId]/`) is built around a **Live/Test
mode** the streamer switches per goof.

- Two axes on `goof_instances`: `panelMode` ('live' | 'test') decides which surface the panel
  shows; `chatMode` ('dry' | 'live') decides which chat source the goof reads. Live pins
  chatMode to live; Test reveals a sub-switch (simulated / real channel).
- Chat routing is **per instance** now, not process-global — build a second goof while the
  first is on air. See [step-13-library-versioning](step-13-library-versioning.md), [auth-is-real-twitch-oauth](auth-is-real-twitch-oauth.md).
- Fresh installs open ('live','live'); seeded contract goofs are pinned ('test','dry') on
  every boot (fixtures — `seedGoofBundle` forces it).

**Rework 2026-09-02 (this session, not yet committed):**
- **Test mode = a "watching my stream" stage**: `OverlayPreview` (left, at 1920×1080 scaled,
  `fixed` + `unmuted`) beside a `TwitchChat.tsx` panel (right). Below: `desk desk-solo` = just
  the Controls card. `Rail.tsx` **deleted**.
- `TwitchChat.tsx` **is the rehearsal deck**: compose box = `injectChatMessage`; a CAST strip
  (auto-chatter toggle + rate + burst); viewer pool as header chips. Simulated-chat only —
  `.tc-note` replaces it on the real channel. Feed is still a **fixed sample** — wiring it to
  the live emulated-chat stream is the open task.
- Setup + Developer are **drawers** now (`Panes.tsx`: `SetupPane`, `DevPane`), opened from
  header buttons, one `drawer` state in `ControlPanel` (`null|revise|setup|developer`).
- **Spend → status bar**: `SpendTally` compact readout (`285 ch · N tok`); `usage` added to
  the snapshot-apply path so it refreshes on resync. Breakdown stays in the Setup drawer.
- `TwitchChatSource.connect()` got a `confirmed` fast-path so re-toggling live chat is a
  no-op; the panel shows a delayed spinner only on the genuinely slow first connect.

**Rehearsal rework — Phase 1 done (this session, uncommitted). See `docs/Rehearsal.md`.**
- Rehearsal = **takes**: a goof's own `logic.test.ts` cases replayed against the live
  instance, paced (auto) or click-stepped, assertions ticking in the panel. `TakePlayer` +
  `LiveGoofTest` (`apps/runtime/src/goof/takePlayer.ts`) — reuses `GoofTestCase`, no new data
  model. A take `resetState()`s first, then drives the real goof via `simulated.inject` /
  `dispatchControl` / an overridable clock on `GoofInstanceRuntime`.
- **Deleted**: `SimulatedChatSource` auto-chatter / burst / LLM refill / `@goofs/llm` dep;
  `createFixtureProvider()` from the sim wiring; `PlatformAction` `startAutoChatter` /
  `stopAutoChatter` / `burstChat`; `CastControls`; `rehearsal.generation`. `SimulatedChatSource`
  is now `inject` + a canned `startFiller`/`stopFiller` toggle.
- New `PlatformAction`s: `playTake` / `stopTake` / `takeStep` / `setFiller`. New `RuntimeEvent`s:
  `chat` (every message the goof sees → panel feed) and `take` (step/assert/done progress).
- `TwitchChat` feed is **real** now (`chat` push); take deck + filler toggle replace the cast
  strip. Verified end-to-end in the browser against seeded spotlight.
- **Phases 2 (pipeline writes watchable cases + `test.beat()`) and 3 (streamer records takes)
  are written down in `docs/Rehearsal.md`, not built.**

**Still not done (pre-existing):**
- Speech + Voices could still merge into one Setup section.
- Reset goof state still needs a "warning that fits the loss" (like goof delete got).
