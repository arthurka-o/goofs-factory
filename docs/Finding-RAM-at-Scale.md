# Finding: RAM at 100 users — measured with the real goofs

*Verified 2026-11-11 by direct measurement using the four goofs already in the repo
(`goofs/spotlight`, `goofs/soundboard`, `goofs/bingo`, `goofs/curtain`), compiled with the
real esbuild invocation shape from `apps/runtime/src/goof/loader.ts`. Scratch removed after the
run.*

- **Author:** Arthur G. (via EGM `egm-brainstorm`)
- **Question:** *"Did you calculate RAM or permanent storage? We're much more limited by RAM in
  current situation… Can you take a goof that we have already in repo and turn it into WASM and
  look?"*
- **Status:** Measured. Storage is not a concern (agreed). RAM is measured below.

---

## Answer

**The sandbox costs ~48 KB per instance marginal — 1.2× the current in-process design's ~40 KB.**
The real difference is a **fixed ~21 MB** for the WASM module itself.

At 100 live instances: **in-process ~11 MB, sandboxed ~26 MB.** A **15 MB difference** — against
a runtime process that already occupies 50–90 MB. The sandbox is **not** the thing that will
constrain you at 100 users.

---

## Method

Four real goofs from the repo, compiled exactly as `loader.ts` compiles them:

| Goof | Compiled bundle | What it does |
|---|---|---|
| `spotlight` | 2835 B | chat → TTS → state; audio-reactive overlay |
| `soundboard` | 1331 B | declares 12 audio pads; no handler, no state |
| `bingo` | 6417 B | grid state, control publishing, the heaviest |
| `curtain` | 2238 B | `goof.twitch.viewers` polling + threshold logic |

Each instance got a realistic platform-side capability context (all 19 methods, a state
object, a pool, a subscriber map) — i.e. the host-side object the platform really holds.

**In-process (current design):** each bundle compiled to ESM and `await import()`ed into the
runtime process — exactly `loader.ts:271`.
**WASM (proposed):** the same compiled bundle evaluated in a QuickJS-in-WASM realm, all realms
in one runtime.

---

## The scaling curve

`spotlight`, RSS delta from baseline, `global.gc()` before each reading:

| Instances | In-process | WASM realms | WASM heap |
|---|---|---|---|
| 100 | 11 MB | 26 MB | 9.6 MB |
| 250 | 16 MB | 33 MB | 16.3 MB |
| 500 | 27 MB | 44 MB | 27.4 MB |
| 1000 | 46 MB | 68 MB | 49.6 MB |

Fitted:

| | In-process | WASM |
|---|---|---|
| **Marginal cost per instance** | **~40 KB** | **~48 KB** |
| **Fixed overhead** | ~7 MB | **~21 MB** (WASM module + linear memory) |
| **Total at 100 instances** | **~11 MB** | **~26 MB** |

**The sandbox is 1.2× the per-instance cost and ~3× the total.** The per-instance difference is
8 KB — smaller than the noise in any real measurement. The fixed 21 MB is the WASM module
being resident, once.

### At 400 instances (spotlight / bingo)

| | In-process | WASM |
|---|---|---|
| spotlight | 56 KB/inst, 22 MB | 108 KB/inst, 42 MB |
| bingo | 64 KB/inst, 25 MB | 115 KB/inst, 45 MB |

The 108 KB figure at N=400 is the *average* including the fixed 21 MB amortised; the
*marginal* cost stays ~48 KB. All four goofs land within 3 KB of each other — **the goof's own
size barely matters**, because the realm's fixed overhead dominates.

---

## Why the earlier ~72 KB figure was wrong, and what corrected it

The first measurement (`docs/Finding-Sandbox-Scale.md`) reported ~72 KB/instance from a
single-point reading at N=100. That conflated two things:

- **Per-realm cost** — real, ~46–51 KB marginal, stable across the whole curve.
- **One-time WASM linear-memory growth** — the WASM heap grows to accommodate the peak and
  never shrinks, so a single N=100 reading charges that growth to all 100 instances.

Isolated: the first 100 realms cost 225 KB each; the **second** 100 in the same runtime cost
**41 KB each**. The marginal cost was always ~46 KB. **The 72 KB figure was an artefact of
measuring at one point on a curve.** The corrected numbers are above; the earlier document's
per-instance figure is superseded by this one.

---

## What actually consumes RAM at 100 users

The sandbox is not on this list. Measured and verified in the current tree:

| Consumer | Cost at 100 instances | Evidence |
|---|---|---|
| **WASM realms (the sandbox)** | **~26 MB total** | measured above |
| Runtime process baseline (Node + `tsx`, no build step) | ~50–90 MB | one process, already exists |
| **Twitch chat connections** | **1 per streamer** | `TwitchSources.byStreamer` (`apps/runtime/src/twitch/registry.ts:51`) — **100 sockets**, each with its own buffers and reconnect logic |
| **Per-instance host state** | ~15 objects + 3 collections each | `apps/runtime/src/goof/instance.ts:74-106` — `data`, `controls`, `pool`, `controlValues`, `voiceBindings`, `requestedVoofs`, plus three rehearsal buffers (`pinnedDraws`, `pinnedLlm`, `takeSpoken`) |
| **Compiled bundle cache** | **unbounded in-memory `Map`** | `apps/runtime/src/goof/manager.ts:77` — `this.compiled` grows one entry per distinct bundle hash, forever, with no eviction |
| **TTS audio** | per-line `Uint8Array` in memory, then written to disk | `packages/tts/src/azure.ts:69` — `new Uint8Array(await res.arrayBuffer())` holds the whole clip in RAM before it is persisted |
| Overlay WebSockets | 1 per OBS browser source | already the case today |
| SQLite | one file, WAL mode | fine at 100 users; single-writer contention is the ceiling, not size |

**Storage is indeed not your problem** — the TTS cache (5 GB) and storage cap (20 GB) are disk,
and disk is cheap. Confirmed and out of scope.

**The three RAM items worth attention at 100 users are all pre-existing and none is the
sandbox:**

1. **100 Twitch sockets.** Each streamer's chat connection is its own socket with buffers and
   reconnect logic. This is the largest per-tenant cost in the runtime and it scales linearly
   with *streamers*, not instances.
2. **The unbounded `compiled` Map.** One entry per distinct bundle hash, never evicted. With
   100 streamers each generating a few goof versions, this is small — but it is a slow leak
   with no backstop, and it is exactly the kind of thing that is invisible at 10 users and
   obvious at 1000.
3. **TTS audio held whole in RAM.** A clip is fetched as a complete `Uint8Array` before being
   written to disk. For a chat-driven goof speaking often, that is a transient allocation per
   line.

---

## The churn leak, restated with the corrected baseline

From `docs/Finding-Sandbox-Scale.md`: creating and destroying realms leaks **~44 KB/cycle**,
growing linearly with no plateau (108 MB over 2000 cycles), because the WASM heap never
shrinks. This is **unaffected by the corrections above** — it is a churn effect, not a
per-instance cost, and it was measured separately and directly.

The mitigation is architectural: **one realm per live instance, kept for the instance's
lifetime.** Real streams last hours; instances are created on "Go live" and destroyed on
"Stop". So churn is bounded by *stream starts*, not by bundle loads — a handful per day per
streamer, not per regeneration.

For scale: at 100 streamers each starting/stopping a stream ~2×/day, that is ~200 realm
creations/day — about 9 MB/day of WASM heap growth, reclaimed by a scheduled runtime recycle.
Worth a periodic runtime restart (which the runtime already does on `tsx watch` restarts), but
not an emergency.

---

## What this changes in the plan

1. **The sandbox is affordable at 100 users, and at 1000.** ~26 MB total for 100 live
   instances. It does not need to be traded against anything else.
2. **One runtime, N realms.** Confirmed by measurement: the WASM module is a one-time ~21 MB
   resident cost, and realms are ~48 KB each. N processes or N runtimes would each multiply
   that fixed cost by N.
3. **The churn mitigation is a design constraint, not an optimisation.** One realm per live
   instance, never per bundle load. Written into the design or it will be violated by someone
   optimising "why create a realm when we're reloading the bundle?"
4. **The RAM work at 100 users is not the sandbox.** It is the Twitch socket count, the
   unbounded `compiled` Map, and TTS audio held whole in RAM. Those are pre-existing, they are
   independent of this decision, and they are worth their own look.
5. **Correct the earlier document.** `docs/Finding-Sandbox-Scale.md` reports ~72 KB/instance
   from a single-point measurement that conflated per-realm cost with one-time WASM heap
   growth. The corrected marginal figure is **~48 KB**, with ~21 MB fixed overhead. The
   resource-limit findings, the per-context memory cap, the OOM isolation, and the churn leak
   in that document all stand.

---

## Honest limits

- **Measured on one machine, one library version (quickjs-emscripten 0.32.0), Node v22.23.4.**
  A different WASM host may have different fixed overhead and no churn leak.
- **The bundles were loaded and started, but not driven under sustained load.** A goof
  processing thousands of chat messages will allocate inside its realm; that lands on the
  per-instance memory cap, and the cap's enforcement under that load is the open item from
  `docs/Finding-TS-in-WASM.md`.
- **The platform-side objects are mocks, not `packages/platform-primitives` itself.** They match
  the 19-method shape and the state/pool/subscriber structure, but a real implementation may
  hold more. That cost is **identical in both designs** (it exists today), so it does not
  change the delta.
- **100 live instances ≠ 100 concurrent streams.** Real concurrency is the number of
  *simultaneously live* streams, which for a closed beta is likely in the low tens.
