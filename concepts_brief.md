# Isolate the generated code, and make the codebase legible

* **Author:** Arthur G.
* **Date:** 2026-11-12
* **Status:** Brainstorm brief. Seven Goldfish lenses ran against the anchored hypothesis; this
  is their synthesis. Not a design document — that is `/egm-draft`'s job.

---

## Overview

Goofs Factory generates TypeScript bundles that run live on platform infrastructure. Two facts,
both established by measurement rather than inspection, shape this brief.

**First, there is a real isolation gap.** Generated code executes in-process inside the runtime
process, which holds `TWITCH_CLIENT_SECRET`, `TOKEN_ENCRYPTION_KEY` and the vendor keys. The
only thing between a bundle and those credentials is an ESLint ban list evaluated once, at
validation time, on the bundle's source text. That ban list is bypassable: five of six
documented escapes reach the credentials, the full validator accepts the bypass, and the
secret lands in segment state — which the overlay renders
(`docs/Finding-Isolation-Gap.md`).

**Second, the codebase is illegible.** 119 code-bearing directories, 13 READMEs, 100% vibecoded,
never refactored. The author cannot read their own system.

This brief covers one concept: **close the isolation gap, and use the contracts that fall out of
it to make the codebase legible.** The language does not change. The prompt-surface mechanism
does not change. The four contract goofs do not change.

---

## Analysis

### The good news, measured

The sandbox is cheap, and the bundle needs no language change.

The compiled backend has **zero runtime imports** — `import type { GoofContext }` is erased, and
the SDK exports no runtime values. `goofs/spotlight/logic.ts` compiles to **2835 bytes** of
plain JavaScript whose entire interface with the platform is a set of method calls on an
injected object. It is trivially runnable by any JS engine, including one compiled to WASM.

QuickJS-in-WASM runs the real compiled bundles. The exploit is comprehensively dead inside the
realm — `process`, `fetch`, `require`, `WebAssembly`, the `Function` constructor, computed
property access: all `undefined`. All three resource limits enforce (wall clock, memory, stack),
and one realm's OOM leaves the other 99 running.

Cost, measured with the four real goofs:

| | In-process (today) | WASM realm |
|---|---|---|
| Marginal per instance | ~40 KB | ~48 KB |
| Fixed overhead | ~7 MB | ~21 MB |
| **Total at 100 live instances** | **~11 MB** | **~26 MB** |

A 15 MB difference against a runtime process that already occupies 50–90 MB. **The sandbox is
not the scaling problem** (`docs/Finding-RAM-at-Scale.md`).

### The findings that change the plan

Seven lenses ran against this hypothesis. They surfaced seven things that the hypothesis as
originally stated got wrong or missed. In rough order of consequence:

**1. The concept contradicts the repo's own beta plan.** `docs/Beta.md:116` lists, verbatim, on
the closed-beta **cut list**: *"real sandboxing of generated code."* `docs/Future Work.md:6-9`
already has it as item #1 with a written trigger, a written reason for deferring it, and a
sketch pointing at `apps/runtime/src/goof/loader.ts:267-277`. The hypothesis silently overrides
both without saying so. This is a decision to reverse a written plan, and it belongs in
`docs/Beta.md`'s must-build list with its own trigger — or the trigger should be allowed to fire
on its own schedule.

**2. The threat model is narrower than "hostile code", and the cheapest fix kills most of it.**
The quote — *"if someone gets access to the LLM endpoint they can push any code they want"* —
is real, but the **demonstrated** exploit path is `process.env`. The runtime holds credentials
there because `apps/runtime/src/env.ts:14` does `loadDotenv({ path: resolve(REPO_ROOT, ".env") })`
and `env.ts:64-65` reads them out. Deleting the secret keys from `process.env` after the load —
a handful of lines — makes `process.env.X`, `globalThis.process.env.X`, the computed-property
form, and `new Function("return process.env.X")()` all return `undefined`. That kills **five of
six** escapes with no new dependency, no contract change, and no architecture change. Two
survive: `eval("require")("fs")` can read the `.env` file on disk (`docker-compose.yml:6` puts
it in the container), and `process.exit()` is a runtime-wide DoS. Those are a secret-delivery
problem and a kill-switch problem — not a WASM-toolchain problem.

**3. The capability surface is 29 methods, not 19, and it is open by construction.** The
enumeration in `docs/Finding-TS-in-WASM.md` counted 17 and omitted `chat.send`, `audio.stop`,
`llm.complete` and `llm.generateObject`. The real surface is **18 neutral methods in
`packages/goof-sdk/src/context.ts` plus 11 in `packages/goof-sdk/src/twitch.ts`** — and
`context.ts:104-123` designs the object so it *"becomes an RPC proxy under a sandbox"*, growing a
method whenever a mechanic needs one. A hand-listed method table is therefore a maintenance
trap. **The surface must be generated and versioned, derived from the same source that produces
the prompt surface.**

**4. A boundary changes observable semantics that the type surface cannot express.** Today
`goof.state.get()` returns a **live reference** to the platform's own state object
(`packages/platform-primitives/src/state.ts:16-18`) — the same object the runtime mirrors as
durable truth. Across a boundary it returns a **copy**. The type is `TState` in both worlds;
the doc comment says nothing about aliasing. A model writes code that typechecks, passes lint,
and silently changes meaning when the boundary lands. `llm.generateObject` is worse: it takes a
schema descriptor and must return a typed object.

**5. The platform side of the boundary becomes two implementations — the exact failure class
this repo already has a scar for.** `packages/platform-primitives/src/context.ts:410-555` builds
one in-process context object. A proxy keeps that implementation on the platform side and adds
a second one on the sandbox side. `memory/codegen-contract-vs-loader-drift.md` records what
that costs: a contract synthesized twice, where the stale copy burned three paid repair rounds
per generation and was invisible to `pnpm typecheck`. The open prevention item in that file —
*"unify the two synthesized entry modules, or add a test asserting they agree"* — is still open.
Adding a third synthesized artifact without unifying the existing two repeats a known failure.

**6. The debug surface is thinner than the hypothesis assumes, and the boundary would make it
thinner.** `packages/platform-primitives/src/context.ts:389-390` keeps only `err.message` — the
`.stack` is dropped — and `apps/runtime/src/goof/instance.ts:614-630` broadcasts a message with
no file, no line, no stack. The instance log ring is **50 entries, in memory, never persisted**.
Inside the realm there is no source-map consumer, so every stack frame would name the *bundle
output* line rather than the source line — and `packages/codegen/src/validate.ts:229-231` says
outright why that is money: *"a problem the model cannot locate is a problem it rewrites the
file to avoid."* The repair prompt shows the model the original TypeScript sources and a
`file:line: message` list (`packages/codegen/src/prompt.ts:596-599`). Bundle-output coordinates
would send the model to edit the wrong line.

**7. There is no metrics infrastructure, no durable error sink, and no wedged-realm detector.**
`/health` returns `{ok: true}` unconditionally (`apps/runtime/src/httpServer.ts:60-62`). A realm
that wedges burns CPU forever while the DB row still says `running: true`. A realm that OOMs
is invisible by construction: the process is healthy, `/health` is green, 99 tenants are fine,
and the one whose goof died is silently dead. The boundary adds failure modes the platform has
never had to model — including *realm death mid-call*, where the host has committed part of the
work and must decide whether the rest lands.

### What the lenses disagreed about, and what that means

**The transport.** The isolation finding and the architecture experiment both specify "a Unix
socket carrying audited RPC frames." The measured design decision is the opposite: **one runtime,
N realms**, all inside the existing runtime process — where there is no socket, because a
QuickJS host function *is* the capability call. These are different mechanisms with different
failure modes, different debugging stories, and different 2-year costs. The brief must pick
one. **Recommendation: host functions, in-process** — one runtime, N realms, no socket, no
second protocol, and the seam stays transport-agnostic so a socket remains available later
without touching a bundle.

**The seam's shape.** The inventive-catalyst lens found the resolution: the bundle already
receives events from the platform (chat, control presses, speech-ended) and pulls state
(`state.get()`, `controls.value()`, pool entries). That **push-events-pull-state hybrid is
correct** and should be preserved — it is the only shape that lets the platform stay ignorant of
the bundle's state shape. The fix is not to change the shape but to make its *semantics* land
where the model reads them: in `packages/goof-sdk/src/*.ts` doc comments, which
`packages/codegen/src/surface.ts:148-157` already ships to the model.

**The realm's relationship to state.** Durable truth is the platform's store; the running bundle
holds a working copy. Making `state.get()` return a copy *today* makes that true in both worlds
and costs one line plus a doc comment. The four reference bundles already treat state as
immutable — `goofs/bingo/logic.ts` reads, builds `next`, publishes a patch; `goofs/spotlight`
only reads. Nothing in `goofs/` mutates the returned object in place.

### What the lenses were right about that the hypothesis was not

The hypothesis bundled three things — isolation, complexity reduction, and EGM-generated
contracts — and treated them as one. They are separable, and **two of them are cheaper and
lower-risk than the isolation work**:

- **Complexity reduction that is a deletion, not an addition.** The overlay's React root moves
  to the platform shell; the generated view becomes a pure function of state. That removes the
  synthesized `mount`/`unmount` contract (`loader.ts:101-118`), the per-chunk React copy
  (`loader.ts:87-100`), and the module-scope audio-bridge coupling (`loader.ts:87-99`). It
  ships independently, at near-zero risk, and it has a security bonus: the view's only channel
  becomes state-down.
- **The three real RAM items**, which the RAM finding names and which are all pre-existing and
  independent of this decision: 100 Twitch sockets (one per *streamer*, not per instance), the
  unbounded `compiled` Map (`manager.ts:77`), and TTS audio held whole in RAM
  (`packages/tts/src/azure.ts:69`).

And one thing the hypothesis was wrong to want: **a third synthesized contract.** The repo
already has `surface.ts` deriving the prompt surface mechanically from the packages. A
generated per-directory contract document is the same mechanism with a different filename —
useful, if it is *generated from source on every build* rather than authored once. A
checked-in generated file is a copy, and copies are what this repo has been burned by.

### A note on vocabulary

"Contract" already means at least three unrelated things here: the goof-facing capability
contract, the synthesized typecheck module literally named `__platform-contract.ts`
(`packages/codegen/src/typecheck.ts:115`), and the prompt-surface contract. The EGM tool's
"peanut"/"hay"/"blueprint" taxonomy is a bootstrap tool's internal vocabulary and should not
enter the repo. **The artifact should; the names should not.**

---

## Goals vs. Non-Goals

### In-Scope Goals

1. **Close the demonstrated credential-exfiltration path** so a generated bundle cannot reach the
   runtime's credentials, whatever its source.
2. **Give the live execution path the same isolation the test path already has** — including a
   kill switch for a hung instance, which neither path has today.
3. **Make the codebase legible**, using contracts that are generated from source rather than
   authored, so they cannot become a second source of truth.
4. **Reduce the overlay's coupling** so the generated view is a pure function of state.
5. **Fix the three real RAM items** that limit 100 users, independent of everything above.

### Out-of-Scope Non-Goals

- **Changing the language.** TypeScript stays. The bundle is already dependency-free JavaScript.
- **Changing the prompt-surface mechanism.** `surface.ts` is the best idea in the codebase and
  stays exactly as it is.
- **Rewriting the platform.** The bundle-side change is a change of host, not of platform.
- **Rewriting the four contract goofs.** They are the fixtures that hold the architecture
  honest.
- **Re-deriving the triage work.** The 19/19 battery and its four recorded iterations are not
  being revisited.
- **Touching `packages/codegen`'s prompt and triage logic.**
- **Introducing EGM tool vocabulary into the repo.** ("peanut", "hay", "blueprint")

---

## Alternatives Weighed

Rejected by the author during ideation:

- **Rewrite the platform in Rust or Go.** Rejected because the compiled bundle already has zero
  runtime imports and is 2835 bytes of plain JavaScript — the language was never the
  constraint. A rewrite would have demanded a second language in every bundle, two prompt
  surfaces, and a Rust typechecker in the repair loop, for no isolation gain that a realm does
  not already give.
- **Rewrite the project.** Rejected by the architecture experiment: two fresh-context
  architects, given the product and no code, independently reproduced the current platform-side
  architecture and diverged in exactly two places — the isolation boundary and the overlay's
  React-root ownership. The current architecture is not the problem; those two places are.
- **OS-level isolation (systemd units per instance, or a container per instance).** Rejected on
  cost: ~60–90 MB RSS per instance against a runtime already at 50–90 MB, so ~6–9 GB at 100
  instances. It buys defence against a different threat model than the one established.

Rejected by the review lenses, with reasons:

- **A checked-in, hand-authored EGM contract per directory as the rewrite spec.** Rejected:
  a generated artifact checked into the repo is a *copy*, and the repo's stated commitment is
  that the surface and prompt are never written twice. If the contracts are wanted, they must be
  **regenerated from source on every build**, mirroring `surface.ts`.
- **The `docs/Future Work.md` sketch (`isolated-vm`).** Its stated reason against
  `quickjs-emscripten` — *"no JIT — wrong fit for an always-on overlay"* — is about the
  **view**, which does not need isolating at all: it runs in the browser, has no credentials and
  no filesystem. The objection does not apply to the backend half. **The two documents are
  arguing past each other, and `docs/Future Work.md` needs correcting whichever way this goes.**
- **A child process for the live path (reusing `testRunner.ts`'s shape).** Not rejected on
  merit — it is the *fallback* if a realm turns out to be wrong, and it is the cheapest thing
  that closes the credential path without a contract change. What is rejected is doing it
  *without* moving the test path with it, which would introduce the exact drift class the repo
  already has a scar for.
- **Leaving the test path on the child process while the live path moves to a realm.**
  Rejected: generated code would then behave differently under test than in production.

---

## Key Decisions & Staging for Next Steps

### The one decision that gates everything

**Threat model → mechanism.** The brief was written under *"any user-created code is
potentially risky."* But the demonstrated exploit is `process.env`, and the condition
`testRunner.ts:67-69` names — *"if anything here is ever exposed to someone who is not the
streamer who typed the description"* — **has not arrived**: the closed beta is allowlist-gated,
one streamer at a time (`docs/Beta.md:5-7`), and M8 is not started.

That makes this a **sequencing decision, not a yes/no**, and the sequencing matters more than
the mechanism. The recommendation, in cost order:

| Stage | Work | Cost | Closes |
|---|---|---|---|
| **0** | Delete the secret keys from `process.env` after `env.ts` reads them. Stop shipping `.env` as a file into the container. | ~1 day | 5 of 6 escapes, incl. the demonstrated one |
| **1** | Fix the three RAM items: bound the `compiled` Map, stream TTS audio to disk instead of buffering it whole, count Twitch sockets per streamer | ~1 week | The actual 100-user limit |
| **2** | Move the overlay's React root to the platform shell; the view becomes a pure function of state | ~1 week | Deletion, not addition; independent of security |
| **3** | Make the seam's semantics land where the model reads them: `state.get()` returns a copy, publish-is-the-durable-channel and the error shape go into SDK doc comments | ~2 days | Makes stages 4+ safe by construction |
| **4** | Land the realm + host-function channel, the mapped-diagnostics contract, the typed problem contract, and the per-tenant metric set — **with the test path moved to the same realm in the same change** | ~3–4 weeks | The rest of the gap |
| **5** | Generate the per-directory contracts from source; use them to drive the remaining complexity work | ~1 week | The legibility half |

Stage 0 is the point of the brief: **it is cheap, it closes the demonstrated exploit, and it
does not foreclose the realm.** If stages 0–3 are done and the gap still matters, stage 4 is a
swappable implementation behind a contract that is already true and already shipped to the
model.

### Decisions made

1. **TypeScript stays.** The bundle does not change language.
2. **The prompt-surface mechanism is untouched.** `surface.ts` remains the single derivation.
3. **One runtime, N realms — in-process host functions, not a socket.** The seam stays
   transport-agnostic; a socket remains available later without touching a bundle.
4. **The realm is a cache; the store is the truth.** A killed realm is rehydrated from the
   platform's last published snapshot, not a data-loss event.
5. **The test path and the live path move together, or neither moves.** Same realm, same
   host-side context builder, only the leaf providers stubbed.
6. **One implementation, two transports.** The context object is built once against an abstract
   capability backend; the direct-call and realm backends are interchangeable adapters.
7. **The capability surface is generated and versioned**, derived from `GoofContext` — not a
   hand-listed table of 29 names.
8. **Contracts are generated from source on every build**, never authored. They are a
   readability artifact, not a new source of truth.
9. **The overlay's React root moves to the platform shell**, and the view's only channel becomes
   state-down.
10. **The lint bans stay** — as defence in depth and as generation-time guidance — but stop
    being described as the security boundary, and stay wired into the live path because they
    produce better diagnostics than a runtime error would.

### Open items `/egm-draft` must resolve

- **The socket-vs-host-function fork** — settled here as host functions, but the draft must
  state the trade-off explicitly and say why a socket stays available.
- **The exact capability protocol**: how `Unsubscribe`-returning registrations, the `Pool`
  handle, and `llm.generateObject`'s schema descriptor survive a boundary. The draft must
  specify it as a **generated, versioned** protocol.
- **The diagnostics contract**: realm stack frames mapped back to bundle-relative TS file/line
  via the esbuild sourcemap; a typed problem contract
  `{file, line, message, class, case}` with `class ∈ {static, bundle_error, host_error, sandbox_error, timeout}`.
- **The wedged-realm detector**: last-progress timestamp, heartbeat, kill-and-report path.
- **The realm-death-mid-call outcome**: whether the platform commits partial work.
- **`compilerFingerprint()` must hash the host protocol** (`loader.ts:144-152`), or a stale
  compiled bundle is handed to the realm and fails mid-stream.
- **`SDK_VERSION` mismatch must refuse, not warn** (`manager.ts:128-133` currently warns).
- **The realm cache key must be instance-scoped, not hash-scoped** — two instances of one
  definition must not share a realm and a state.
- **Whether to reverse `docs/Beta.md`'s cut list**, or let `docs/Future Work.md`'s trigger fire
  on its own schedule — and to correct `docs/Future Work.md`'s `isolated-vm` recommendation
  either way.
- **The `stuck` detector's identity comparison** (`pipeline.ts:604-612`) must survive a change
  in engine error wording, or the repair loop burns its third round on an unchanged answer.
- **The `dispose()` ordering footgun** — `context.dispose()` before `runtime.dispose()`, always
  — needs a guard, not a comment, because the wrong order aborts the Node process and takes
  every tenant with it.

---

## Reviewer Status

| Lens | Status |
|---|---|
| `egm-design` | completed — step budget exhausted before the EGM-contracts half; cost and bottleneck findings complete, RPC latency explicitly flagged as unmeasured |
| `egm-zoom-out` | completed — 11 findings; the cheapest-fix and Beta.md-cut-list blockers are its highest-value output |
| `egm-codebase-details` | completed (second pass) — 4 questions answered; the premise correction on the existing debug surface, the mapped-diagnostics requirement, and 11 named metrics |
| `egm-comprehension` | completed — step budget exhausted before the final line-cited answer; the "contract" overload and the vocabulary findings are complete |
| `egm-implementation-readiness` | completed — the corrected premise ("the bundle contract does not change; the compiled artifact does"), the fingerprint hazard, and the sequencing |
| `egm-structural` | completed — step budget exhausted before reading `testing.ts`; the 29-method correction, the two-implementations finding, and the four versioned-artifact burdens |
| `egm-inventive-catalyst` | completed — 4 contradictions with resolution patterns and an Ideal Final Result; the `state.get()` aliasing finding is its key output |

**Not measured, and flagged as such by the lenses:** RPC per-call latency and event-loop cost
under a chat burst; the per-message capability-call fan-out; whether QuickJS error strings are
byte-stable across runs (which the `stuck` detector depends on); whether any *generated* bundle
relies on in-place mutation of `state.get()`.

---

## Sources

- `docs/Finding-Isolation-Gap.md` — the exploit, demonstrated end to end
- `docs/Finding-TS-in-WASM.md` — QuickJS-in-WASM feasibility and cost
- `docs/Finding-Sandbox-Scale.md` — resource limits, per-context caps, churn leak
- `docs/Finding-RAM-at-Scale.md` — RAM at 100 users, with the corrected per-instance figure
- `docs/Architecture-Experiment.md` — two fresh-context architects, and the divergences
- `spec_from_vision.md` — the product and its forced requirements
- `docs/Beta.md`, `docs/Future\ Work.md`, `docs/STATUS.md` — the repo's own plans
- `memory/codegen-contract-vs-loader-drift.md` — the scar this plan must not repeat
