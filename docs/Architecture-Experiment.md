# The architecture experiment

*Two fresh-context architects were given the product spec and nothing else — no code, no
existing architecture. This records what they came up with, and what it says about the current
codebase.*

- **Date:** 2026-11-11
- **Author:** Arthur G. (via EGM `egm-brainstorm`)
- **Method:** `spec_from_vision.md` (product spec, deliberately implementation-free) → two
  fresh-context lenses, forbidden from reading any repo file.
- **Status:** Result of the experiment, for comparison against the current implementation.

---

## Why this experiment

Arthur's problem statement: *"I never did any optimization/refactoring phase on this project.
I only was adding new features, 100% vibecoding it. And everytime i tried to understand what's
happening in the code, i couldn't, too sloppy."*

Two prior options were on the table: refactor, or rewrite. Both carry the objection that they
preserve whatever the current design got wrong. The experiment removes the current design from
the input entirely: an architect who has never seen the codebase designs the product from the
product. Whatever it produces is the floor — the shape a competent engineer converges on from
first principles. Whatever the current code does *differently* is either a deliberate
refinement worth keeping, or accidental complexity that was never questioned.

---

## Method

**Input:** `spec_from_vision.md` — the product, its forced requirements, its cost shape. It
states the ownership boundary, the prompt-surface commitment, the untrusted-code requirement,
provider swappability, durable state, platform-owned speech, dry mode, definition/instance
split, the overlay design system, chat filtering, and per-instance metering. It names **no**
existing implementation: no packages, no processes, no languages, no file paths.

**Lenses:** `egm-design` (architecture, scalability, infrastructure economics) and
`egm-zoom-out` (contrarian, YAGNI, minimality). Both were instructed not to read any other
repository file. They converged independently, which is what makes the convergence meaningful.

---

## Result

Both architects independently converged on the same five-concept shape:

| | Design lens | Zoom-out lens |
|---|---|---|
| Processes | 1 app + **1 sandbox process per live instance** | 1 server + **1 runner hosting 1 isolate per instance** |
| Isolation | systemd transient unit, separate UID, `PrivateNetwork`, seccomp, cgroup caps | isolate with **no** `fetch`/`fs`/`net`/`process`/`require`/`env` reachable |
| Channel out | **Unix socket**, RPC | **Unix socket**, RPC |
| Surface | one package → prompt **and** type-checker, same source | one package → prompt **and** type-checker, same source |
| State | Postgres JSONB, write-through | Postgres JSONB, write-through |
| Overlay | platform-owned shell; generated view contributes `View({state})` | platform-owned shell; view is a **pure function of state** |
| Panel | generic; enumerates **JSON types**, never segment controls | generic; fixed widget palette, never segment controls |

### The convergence that matters

Four decisions came out **identical and unprompted** across both lenses, from the spec alone:

1. **A Unix socket as the only channel between generated code and the platform.** Capabilities
   become RPC frames, not function calls.
2. **The prompt surface and the type-checker read the same source.** A method the prompt
   promises but the code lacks is a compile error, not a wasted paid round.
3. **The overlay shell is platform-owned; the generated view is a pure function of state.**
4. **State is opaque, write-through, and the platform never reads inside it.**

The current implementation satisfies (2) — `surface.ts` derives the prompt from the packages.
It **violates (1)**: capabilities are direct function calls on an in-process object. It
**violates (3)**: the generated chunk owns its own React root (`loader.ts:106`,
`OverlayClient.tsx:181`). It satisfies (4) with SQLite instead of Postgres.

---

## What the experiment says about the current code

### 1. The isolation gap is confirmed, and the fix is a capability boundary

Both lenses independently concluded the generated code must not share a process, a heap, or a
credential set with the platform — and that the channel must be a socket, not a function call.
This is not an exotic proposal; it is the obvious reading of "capabilities are passed in"
once the code is untrusted.

Current state, verified:

- `apps/runtime/src/goof/instance.ts:330` — `this.deps.compiled.start(handle.context)`, an
  in-process call, in the process that holds `TWITCH_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY`
  and the vendor keys (`apps/runtime/src/env.ts:64`).
- `spawn` appears in exactly one file, `apps/runtime/src/goof/testRunner.ts:119`. **The test
  path is isolated; the live path is not.**
- The test path's isolation is `ENV_ALLOWLIST` (`testRunner.ts:38`) — credentials excluded.
  The live path has no equivalent.
- `docs/Architecture.md` §Security model already demands it: *"runs isolated per tenant: no
  filesystem access, no raw network, resource/time limits."* The design doc requires what the
  code does not implement.

### 2. WASM: one lens rejected it, one lens reached for a smaller equivalent

The design lens rejected WASM explicitly: *"it requires an LLVM-based TypeScript→WASM toolchain,
which is the single largest piece of hidden machinery available — and it would distort the
surface (no JS stdlib, no ordinary async). The isolation gains do not pay for the toolchain."*

The zoom-out lens reached for **QuickJS** — a realm with no `fetch`, `fs`, `net`, `process`,
`require` or `env` reachable — and noted the honest limit: *"This is not a substitute for
OS-level isolation against a hostile human author — it is sufficient against the actual threat
(LLM-authored code, accidental authority, runaway loops). Escalating to process-per-instance
later is a config change, not a rewrite."*

**Reading:** both lenses agree the *current* state (in-process, credentialed) is unacceptable.
They disagree on the mechanism, and the disagreement is about **threat model**: WASM and systemd
units defend against a hostile human author; QuickJS-style isolation defends against LLM-authored
code, which is the actual threat today. The zoom-out lens also made the cheaper point that the
two threats need not share one mechanism.

**Open question this raises:** for a closed beta with real streamers, which threat is live?
A streamer describing their own segment is not hostile, but the segment is *model-authored*, and
the model authors it from a prompt that contains streamer text — which contains chat text, which
is attacker-controlled. The chat-injection path makes "the streamer is friendly" weaker than it
looks.

### 3. The overlay is the clearest divergence, and it is a simplification

Both lenses proposed: **platform owns the overlay shell and the React root; the generated view
is a pure function of state.** The design lens put it as *"the generated code contributes
exactly one export, `View({ state })`"*. The zoom-out lens made it a rule: *"the view is a pure
function of published state; no durable state in the browser. Overlay reload = re-render."*

Current implementation does the opposite, and its own comments defend it:

- `loader.ts:73` — *"The view chunk bundles its own React"* and creates its own root.
- `OverlayClient.tsx:181` — `handle = chunk.mount(container, { audio })`.
- The stated reason is real: a view rendered by a *different* React instance than the one its
  hooks call into breaks outright.

But both lenses' version avoids the problem entirely rather than working around it: if the
platform owns the root and the generated view is a pure function, there is no second React
instance to mismatch, the "audio-reactive path" lives in platform code, and *overlay reload
becomes free* — re-render from state, no lost view state, no `unmount` choreography. The
current design has to bundle React per chunk (memory), synthesize `mount`/`unmount`
(`loader.ts:106`), and keep the audio bridge in the chunk's module scope.

### 4. State: SQLite → Postgres is the one change with real migration cost

Both lenses proposed Postgres with write-through JSONB. The current code uses SQLite via
drizzle (`packages/db/src/client.ts:1`). Note that the lenses proposed this **without being
told about the DB** — it follows from multi-tenancy and write-through, not from taste.

But this is the weakest part of their proposals: SQLite is adequate for the actual load
(one row per instance, a JSONB blob, tens of writes/second per instance), and moving to
Postgres trades a working, WAL-mode, file-based store for a networked one. The zoom-out lens
did not mention the database migration cost at all. **Flagged, not accepted.**

### 5. What the lenses said to keep

Both converged on keeping the things the current code already has, which is evidence those
decisions are load-bearing rather than accidental:

- The prompt surface derived from the packages (`surface.ts`).
- The ownership boundary (§4.1) — *"nothing segment-specific in shared platform code."*
- Provider seams with vendor names confined to one package each.
- Voice aliases, not vendor voice ids.
- Published controls, never a declared control list — the zoom-out lens called this out
  explicitly as a thing it would *not* build.
- Dry mode as a different chat provider, not a mode.
- Definition/version/instance with pinned versions.
- Design tokens as data.

---

## Conclusions

**1. The rewrite-vs-refactor question was the wrong axis, and the experiment settles it.** Both
lenses, given the product and no code, produced an architecture that is *structurally similar*
to the current one on the platform side (surface derivation, capability context, provider seams,
definition/instance split, opaque state) and *structurally different* in exactly two places:
the isolation boundary and the overlay's React ownership. That is a strong signal. It means
the current architecture is not the problem — **the two places it diverges from first-principles
design are the two places to change**, and neither requires rewriting the parts that work.

**2. "Complexity" has a specific referent now.** It is not file size and it is not the frontend.
It is: one process running trusted platform code and untrusted generated code together, with
credentials in reach, and a generated chunk that owns a React root it should not own. Two
changes, both bounded, both in the runtime.

**3. The most valuable thing the experiment produced is the WASM disagreement.** The honest
version of the question is not "WASM or not" but **"which threat model are we building for"** —
and that is a product decision, not an engineering one, and it has not been made.

---

## Open items for the brief

- **Threat model.** Is the segment LLM-authored code (needs capability isolation) or
  potentially-hostile code (needs OS-level isolation)? This decides WASM vs. QuickJS vs.
  systemd units vs. child process, and it is Arthur's call.
- **Overlay ownership.** Move the React root to the platform shell and make the generated view a
  pure function of state — accepted as the target shape?
- **Database.** Stay on SQLite, or accept the Postgres move both lenses proposed? If Postgres,
  the migration is a real cost the lenses did not account for.
- **Both execution models.** If the live path moves to a new execution model, the test path
  should follow it — otherwise generated code behaves differently under test than in production,
  which is the same class of drift as the `ENTRY_SOURCE` / `contractSource` burn.
