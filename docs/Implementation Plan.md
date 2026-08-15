MVP implementation plan for the goof described in [MVP](MVP.md): a randomly chosen Twitch viewer gets TTS + audio-reactive presence on stream. Grounded in [Vision](Vision.md), [Architecture](Architecture.md), and [Goof Catalog](Goof%20Catalog.md); business model ([Business Model](Business%20Model.md)) is out of scope per MVP.md.

---

## Stack decisions

Per [Business Model](Business%20Model.md), only LLM/TTS/external-API spend is metered and marked up — server compute is a cost *we* eat, most sharply on the free tier ("these only cost us server compute, no LLM/TTS spend"). That makes raw hosting bill a first-order business constraint, not an engineering nicety, so the bias below is toward infra we already pay for handling more, over adding metered third-party platforms.

| Layer | Choice | Why |
|---|---|---|
| Web app (control panel, overlay pages, marketing, API routes) | Next.js (App Router, TS), self-hosted (`next start`, standalone output, Docker) | Same framework/DX as before, no Vercel platform markup. Runs on the same box(es) as everything else at MVP scale. |
| Goof runtime | Standalone persistent Node/TS process on a cheap VPS (Hetzner/DigitalOcean, ~$5-20/mo) | Holds the Twitch chat connection + live goof state for the duration of a stream (hours) — needs a real always-on process regardless of platform, so it may as well be flat-rate compute we control rather than metered function time. |
| Twitch integration | [Twurple](https://github.com/twurple/twurple) — EventSub WebSocket (chat) + Helix (send/actions) | TS-native, actively maintained (commits into 2026), handles OAuth token refresh and EventSub session setup. IRC/tmi.js is being phased out in favor of EventSub. |
| Realtime fan-out (runtime → overlay + control panel) | Self-hosted WebSocket server (`ws`), bolted onto the same runtime process | The runtime process is *already* a persistent, always-on Node process holding the Twitch socket — adding a WS endpoint to it is ~free marginal cost. Paying Ably/Pusher per-connection/message for this would be paying twice for the same "already own a persistent process" fact. |
| TTS | ElevenLabs, Flash v2.5 model, non-streaming endpoint for MVP | Flash v2.5 is the low-latency model; non-streaming is simpler and fine given chat messages are short — streaming buys little until message volume is high enough to matter. This spend is metered/passed-through per Business Model.md, so it's not a margin concern the way hosting is. |
| Audio-reactive animation | Hand-rolled Web Audio API (`AudioContext` + `AnalyserNode`) in the overlay page | Fully standard, no OBS plugin needed since we own the whole overlay page as a Browser Source. No library earns its keep for this narrow a use case (~30–60 lines). |
| LLM (codegen + any live LLM calls) | Provider-agnostic: an internal `packages/llm` abstraction wrapping the Vercel AI SDK's unified model interface, default provider set by env var | Nothing in primitives, codegen pipeline, or dry-mode chatter generation should import a specific vendor SDK directly — only `packages/llm`'s interface. Keeps provider a config change, not a rewrite; matters both for avoiding lock-in and for shopping cost/quality per model as goof tokens are metered pass-through spend. |
| Database | SQLite (`better-sqlite3`, WAL mode), single file on the VPS's local disk, accessed directly by both the web app and runtime process | One streamer, a handful of rows, low write concurrency — no separate DB process/container needed. Schema via Drizzle ORM (dialect-portable) so a later move to Postgres, if multi-tenant concurrent writes ever demand it, is a config change, not a rewrite. WAL mode needs true local disk (fine on Hetzner), not a network mount. |
| Backups | `litestream`, continuously streaming the SQLite file to Hetzner Object Storage | Real user data (Arthur's own Twitch tokens) even at dogfood scale shouldn't vanish if the VPS dies; near-zero overhead once configured. |
| Streamer auth (control panel login) | Twitch OAuth itself | Doubles as both "log into our site" and "authorize us to read/send your chat" — no separate auth provider needed for MVP. |
| Monorepo tooling | Turborepo + pnpm workspaces | `apps/web`, `apps/runtime`, `packages/primitives`, `packages/llm`, `packages/types`, `packages/db`. |
| Deployment | Docker Compose on the Hetzner box (web app + runtime containers, SQLite file on a mounted volume), Caddy for automatic TLS | Simplest thing that works at single-streamer scale; graduate to multiple VPS / an orchestrator only once real multi-tenant load justifies it — not before. |

## System architecture

```
Streamer's browser              OBS (Browser Source)
   │  control panel                │  overlay page
   │  (Next.js, self-hosted)       │  (Next.js, self-hosted, token-gated)
   │        │  REST snapshot       │        │  REST snapshot
   │        │  + WS subscribe      │        │  + WS subscribe
   ▼        ▼                      ▼        ▼
        Runtime's own WebSocket server: wss://.../goof/{streamerId}
                    ▲
                    │ same process, no vendor hop
        ┌───────────┴───────────┐
        │   Goof runtime process │  ← persistent Node/TS, one VPS
        │  (Twurple EventSub WS  │
        │   + WS server          │
        │   + loaded goof script)│
        └───────┬───────┬────────┘
                │       │
          Twitch API  ElevenLabs API
```

One VPS (your existing Hetzner box) hosts the Next.js app and the runtime process as separate Docker containers, sharing one SQLite file on a mounted volume, at MVP scale — no separate platform vendors in the request path. The runtime process is the only source of truth for a goof's live state and the only thing with real API egress (Twitch, ElevenLabs) — matches the "primitives are the only way a goof's code touches the outside world" principle in [Architecture](Architecture.md), even before sandboxing exists.

Control panel actions (e.g. "reroll") go: browser → Next.js API route → internal HTTP call to the runtime process (auth'd with an internal token) → runtime mutates state → runtime pushes new state over its own WebSocket server → both control panel and overlay update. Both pages also GET a REST snapshot on mount/reload before subscribing — OBS reloads its Browser Source on restart or manual refresh, so the overlay can never rely on push-only sync.

## Primitives for this MVP

Hand-written and tested by us (per [Vision](Vision.md)'s "make a lot of testing of primitives to ensure they always work"), then handed to the LLM as the only building blocks it's allowed to combine:

```ts
// packages/primitives/src/twitch.ts
onChatMessage(streamerId, handler: (msg: ChatMessage) => void): Unsubscribe
sendChatMessage(streamerId, text: string): Promise<void>

// packages/primitives/src/pool.ts
createViewerPool(streamerId, command: string): Pool   // e.g. "!play"
pickRandom(pool: Pool): Viewer

// packages/primitives/src/tts.ts
generateTts(text: string, voiceId: string): Promise<{ audioUrl: string }>

// packages/primitives/src/overlay.ts
publishOverlayState(streamerId, partialState: OverlayState): Promise<void>
onControlPanelAction(streamerId, action: string, handler: (payload) => void): Unsubscribe
```

The LLM-generated backend script for this specific goof is expected to be small: listen for the pool command, wire "reroll" to `pickRandom`, and on the selected viewer's chat messages call `generateTts` then `publishOverlayState`. Keeping the primitives high-level (not thin `fetch` wrappers) is deliberate — it narrows what the LLM has room to reinvent.

## LLM codegen pipeline

1. **Prompt**: goof description (plain language) + the primitives package's public type signatures/docs as context.
2. **Generate**: called through `packages/llm`'s abstraction (never a vendor SDK directly), which produces a single TS module calling only primitives.
3. **Validate**: `tsc --noEmit` against the primitives' types, plus an ESLint rule banning `fetch`, `http`, `child_process`, `fs`, and dynamic `import()` — defense-in-depth even pre-sandbox.
4. **Self-repair loop**: on failure, feed the compiler/lint errors back to the LLM (prescriptive, not just descriptive — "call X instead of Y", not just "type error at line 12"); cap at ~3 rounds.
5. **Store & load**: on success, persist the generated code (`GoofInstance.generatedCode`) and load it into the runtime process through a `runGoofScript(code, primitivesBinding)` interface — deliberately the same seam a future Vercel Sandbox execution would slot behind, so MVP's in-process `dynamic import()` execution isn't a dead end.
6. **Escalate**: if repair doesn't converge, surface the last error to the user in plain language via the control panel and let them restate the problem; that becomes the next generation round (see [M7](#m7--debugging-ux)).

Static vs. LLM-enabled ([Architecture](Architecture.md)) maps directly onto this: a static goof stops after step 5 and just runs; an LLM-enabled goof's generated code itself calls a primitive that invokes the LLM live (e.g. per-chat-turn), rather than the codegen pipeline running again.

## Realtime, overlay & control panel

- **Channel**: one WebSocket endpoint per streamer on the runtime process itself, `wss://runtime.internal/goof/{streamerId}` — no third-party realtime vendor. Runtime process is the only publisher; overlay connects read-only, control panel sends actions via the API-route proxy described above (not direct client writes, so state changes stay server-validated). Trades away Ably's connection-state-recovery guarantees for zero marginal cost; mitigated by the mandatory REST-snapshot-on-reconnect pattern below, which makes a dropped/resumed WS connection self-healing rather than needing vendor-grade delivery guarantees.
- **Overlay URL gating**: `/overlay/{streamerId}/{secretToken}`, long random token stored on the streamer record, regenerable from the control panel. Read-only scope (state + audio only, no write capability) — standard pattern (same shape as Streamlabs/StreamElements widget URLs), necessary because a Browser Source can't do interactive OAuth login.
- **OBS Browser Source quirks to account for**: explicit `background: transparent` + `overflow: hidden` in CSS (don't rely on OBS's own defaults reaching child elements); page can persist unrefreshed for an entire stream, but *will* reload on OBS restart or manual cache refresh — hence the mandatory REST-snapshot-then-subscribe pattern above, not push-only.

## TTS & audio-reactive animation

Runtime calls `generateTts` (ElevenLabs Flash v2.5, non-streaming) off the selected viewer's chat messages, publishes the resulting audio URL + `speaking: true` to the overlay's state. The overlay's `<audio>` element plays it; a `MediaElementAudioSourceNode` → `AnalyserNode` → `requestAnimationFrame` loop reads amplitude and drives a CSS transform (scale/translateY, with decay smoothing so it doesn't jitter) on the viewer's image. Reset to idle on the audio's `ended` event. All TTS-driven overlays should share this animation approach for visual consistency across future goofs, per [Vision](Vision.md).

Queue/throttle TTS calls per streamer — ElevenLabs' real ceiling for a live-chat-volume use case is concurrency, not per-message rate.

## Twitch integration

- **OAuth**: Authorization Code flow, initiated from a "Connect Twitch" button in the control panel. Scopes: `user:read:chat`, `user:write:chat` (+ `moderator:read:chatters` only if we ever fall back to that pool source — see below). Access + refresh tokens stored encrypted in SQLite, keyed by Twitch user ID; refresh proactively rather than waiting for a mid-stream 401.
- **Chat ingestion**: Twurple's EventSub WebSocket, `channel.chat.message` subscription, running inside the runtime process. Handle `session_reconnect` correctly — open the new session before closing the old one, per Twitch's documented (if slightly under-specified) reconnect handoff.
- **Random viewer selection**: opt-in pool via a chat command (`!play`), not the raw `chatters` API — being TTS'd and shown on stream is high-visibility, so consent-by-opt-in is the right default (matches how similar Twitch bot features are commonly built). The `chatters` API stays available as a documented fallback if the opt-in pool ever runs dry.

## Data model (minimal)

- `Streamer` — id, twitchUserId, twitchAccessToken (enc), twitchRefreshToken (enc), overlayToken.
- `GoofInstance` — id, streamerId, kind (`static` \| `llm-enabled`), generatedCode, status.
- `OverlayStateSnapshot` — latest published state per streamer, for the reload-safe REST GET.
- Viewer pool itself is runtime-process in-memory (ephemeral, scoped to a stream session) — no DB persistence needed for MVP.

## Dry-mode

A `ChatSource` interface with two implementations — `TwitchChatSource` (real EventSub) and `SimulatedChatSource` — bound into `onChatMessage` per streamer session. The goof's generated code never sees which one is active, per [Architecture](Architecture.md)'s "a goof shouldn't need to know or care." The control panel gets a dry/live toggle and a way to inject simulated messages and `!play` entries; per [Main (Draft)](Main%20(Draft).md), the LLM generating dry-mode chatter should be prompt-aware of this goof so simulated chat is plausible, not just placeholder text.

## Security posture for MVP

Real now: encrypted tokens at rest, overlay URL gating, primitives-only network egress enforced structurally (types + lint) even though nothing is sandboxed yet, `runGoofScript` seam left in place for a future sandbox swap. Explicitly not real yet, per [MVP](MVP.md): actual sandboxed/isolated execution of generated code (fine at this stage — the runtime is single-tenant and self-dogfooded, generated code isn't attacker-controlled).

## Build sequence

- **M0 — Foundations.** Turborepo scaffold, Docker + Caddy set up on the Hetzner box, Twitch dev app registered, ElevenLabs account, SQLite file + `litestream` backup target initialized, secrets wired. *Done when*: the Next.js app and the runtime process both deploy on the box and can make one HTTP call to each other.
- **M1 — Twitch auth + chat plumbing.** OAuth connect flow, encrypted token storage + refresh, EventSub WebSocket chat listener in the runtime process. *Done when*: a message typed in Arthur's own Twitch chat produces a log line in the runtime process.
- **M2 — Primitives v0 (hand-written).** Implement and test all primitives listed above. *Done when*: a manually hand-written script (not LLM-generated yet) runs the MVP goof end-to-end.
- **M3 — Realtime + overlay + control panel skeleton.** Self-hosted WS server on the runtime process, snapshot endpoint, overlay page, control panel page (image upload, reroll, connect-Twitch). *Done when*: clicking reroll visibly updates the overlay in a browser tab.
- **M4 — TTS + audio-reactive animation.** Wire `generateTts` into the hand-written script; overlay plays + animates. *Done when*: a real chat message from the selected viewer produces spoken TTS with visible motion on the overlay.
- **M5 — Dry-mode.** `ChatSource` abstraction + simulated chat injection from the control panel. *Done when*: the full M4 flow works with zero real viewers.
- **M6 — LLM codegen pipeline.** Prompting, validation, self-repair loop, storage, loader swap from hand-written to LLM-generated code behind `runGoofScript`. *Done when*: deleting the hand-written script and describing the goof in plain language to the LLM reproduces the same working end-to-end flow.
- **M7 — Debugging UX.** Plain-language error surfacing in the control panel, user-described-symptom → repair round. *Done when*: a deliberately broken/ambiguous goof description produces a visible, actionable error, and a follow-up round fixes it.
- **M8 — Dogfood.** Arthur (or a friend) runs the goof live — dry-mode tested first, then real. *Done when*: [MVP](MVP.md)'s success criteria is met.

## Explicitly deferred

Per [MVP](MVP.md)'s out-of-scope list, plus what the research surfaced as natural *next* upgrades rather than MVP dependencies:

- Billing / goof tokens (Business Model still has open TBDs).
- The rest of the Goof Catalog; promoting goofs to the permanent tested roster.
- **Backend-script sandboxing** — genuinely needed once code runs multi-tenant/untrusted, per Architecture.md's security model. When we get there, weigh self-hosted isolation (gVisor, Firecracker via a self-managed setup) against pay-per-use options like Vercel Sandbox on their own margin math at that point — not picked by default now.
- **Durable step-based orchestration** (e.g. Vercel Workflow DevKit, or a self-hosted equivalent) for the LLM/TTS call chain per chat turn — worth it once retry/orchestration complexity grows past what a plain function call handles; not needed for one goof at dogfood scale, and doesn't help with *holding the open-ended live Twitch socket itself* regardless of vendor.
- Multi-tenant scale-out of the runtime process (one VPS is fine at single-streamer dogfood scale; horizontal scaling is a real cost-modeling exercise to do once there's more than one streamer, not before).

## Open decisions to confirm

All resolved: VPS is the existing Hetzner box; monorepo (Turborepo) confirmed; self-owned devops confirmed acceptable; database is SQLite, not Postgres; LLM provider is abstracted behind `packages/llm` rather than hardcoded, so it's a config choice deferrable to build time, not a plan-review decision.

## Risks

- **EventSub reconnect races** dropping the chat connection mid-stream — mitigate with the documented dual-socket reconnect handoff and basic alerting on the runtime process.
- **ElevenLabs concurrency ceiling** under bursty chat — mitigate with a per-streamer request queue from the start, not as an afterthought.
- **Self-repair loop not converging** on M6 — the primitives set for this one goof is intentionally small, which should keep the LLM's task simple; watch closely during M6 before assuming the pattern generalizes to harder catalog goofs.
- **Self-hosting means no managed platform safety net** — we own uptime, TLS renewal, backups, and monitoring on the VPS ourselves. Acceptable trade for margin at dogfood scale; revisit if ops burden starts eating founder time that matters more than the hosting-cost savings.
- **Single VPS is a single point of failure** for the MVP — fine for a self-dogfooded stream where a restart is low-stakes, but not a shape to carry unmodified into a paying multi-tenant product without re-costing redundancy.
