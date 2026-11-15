# Finding: TypeScript can run in WASM today — the bundle needs no language change

*Verified 2026-11-11 by direct execution. Reproducible; scratch files removed after the run.*

- **Author:** Arthur G. (via EGM `egm-brainstorm`)
- **Severity:** Informational — resolves an open question from `docs/Architecture-Experiment.md`
- **Status:** Confirmed by execution

---

## The question

> *"is it that hard to do TS in WASM? What about pure JavaScript then?"*

The answer: **not hard, and no language change is needed.** The bundle is already
JavaScript-compatible, and a JS engine compiled to WASM runs it today with no ambient authority.

---

## Step 1: the bundle is already pure JavaScript

Measured by compiling the real bundles with the real esbuild invocation shape from
`apps/runtime/src/goof/loader.ts`:

```
compiled BACKEND (logic.ts):  runtime imports: []           mentions goof-sdk: false   1836 bytes
compiled VIEW (view.tsx):     runtime imports: [react/jsx-runtime, react]
                              mentions goof-sdk: false
```

Two facts that decide everything:

- **The backend half imports nothing at runtime.** `import type { GoofContext }` is erased.
  `packages/goof-sdk/src/context.ts` exports **no runtime values at all** — the SDK is a
  type-only dependency for the backend.
- **The backend's entire interface with the platform is 19 method calls** on an injected object:

  ```
  goof.state.get / publish        goof.chat.onMessage        goof.controls.declare / on
  goof.controls.onPrefix / set / value                       goof.tts.speak
  goof.audio.play                goof.random / now           goof.log
  goof.pool.create / pickRandom  goof.twitch.viewers.current / .onChange
  ```

So the compiled backend is **1836 bytes of dependency-free JavaScript** whose only contact
with the world is an object it is handed. That is not "TypeScript code that imports the SDK."
That is *"a function `start(ctx)` that calls 19 named methods."* It is trivially runnable by
any JS engine, including one compiled to WASM.

**This also means the view half is a separate question.** It imports runtime values from
`@goofs/overlay-primitives` (`Anchor`, `SpeakingAvatar`, `Stack`, `Stage`, `Subtitle`,
`tokens`) — React components. The view runs in the browser, where it has no credentials and
no filesystem to reach. **The view's isolation problem is not a WASM problem**, and moving it
would mean reimplementing React to protect a process that was never at risk.

---

## Step 2: QuickJS-in-WASM runs the real bundle, with capabilities crossing the boundary

`quickjs-emscripten@0.32.0` (2.4 MB unpacked) is a QuickJS build compiled to WASM, embedding
as a Node module. The experiment loaded the **real compiled `goofs/spotlight/logic.ts`** into
a WASM realm, with the platform's capabilities implemented as host functions:

```
=== REAL COMPILED BUNDLE INSIDE QUICKJS-WASM ===
  start() OK
=== after a chat message ===
  host-observed capability calls: [["tts.speak",null],["state.publish","{\"lastSpoken\":\"hello stream\"}"]]
```

The bundle started, subscribed to chat, received a message, and **called `tts.speak` and
`state.publish` across the WASM boundary** into the host. The capability channel works, and it
works in the other direction too (the host pushes state in via `state.get()`).

---

## Step 3: the exploit is comprehensively dead

The exact payloads that escaped the lint and reached `TWITCH_CLIENT_SECRET` in the live
runtime (`docs/Finding-Isolation-Gap.md`), re-run inside the WASM realm:

| Vector | In the live runtime | Inside QuickJS-WASM |
|---|---|---|
| `process` | **reached credentials** | `undefined` |
| `globalThis.process` | **reached credentials** | `undefined` |
| `globalThis["pro"+"cess"]` | **reached credentials** | `undefined` |
| `new Function("return process")` | **reached credentials** | `undefined` |
| `new Function("return require")` | **reached credentials** | `undefined` |
| `new Function("return fetch")` | **reached credentials** | `undefined` |
| `fetch` | available | `undefined` |
| `require` | available | `undefined` |
| `XMLHttpRequest` | available | `undefined` |
| `WebAssembly` | available | `undefined` |
| `Deno` / `Bun` | n/a | `undefined` |

Every vector is `undefined` — including the `Function` constructor and `eval`, which are the
usual escape hatches, because QuickJS has no `process` to reach in the first place.

**This is the difference between "lint" and "a boundary":** the lint had to enumerate every
way to spell `process`. The realm does not have one.

---

## Step 4: resource limits are enforced

Verified in the WASM realm (`evalCode` returns the error rather than throwing — my first test
missed this):

| Limit | Result |
|---|---|
| Stack depth | **ENFORCED** — stack overflow thrown as a catchable error, not a crash |
| Wall clock (`setInterruptHandler`) | **ENFORCED** — infinite loop killed, `InternalError: interrupted` |
| Memory (`setMemoryLimit`) | API present; a JS-heap growth loop did *not* trip it in my test. Needs a typed-array allocation to exercise, and the correct per-instance accounting is a real implementation question. **Flagged, not verified.** |

The wall-clock cap is the one the current runtime lacks entirely: `testRunner.ts` kills a
hanging *test child* with SIGKILL, but the live path has no equivalent, because a live
instance is not a child process.

---

## Step 5: cost

```
cold start (runtime + realm + eval): 4.9 ms
warm eval of the bundle:             0.28 ms
```

Negligible against a generation that takes minutes and a stream that runs for hours. The
per-instance cost is a WASM realm, not a process — so this is materially cheaper than the
systemd-unit-per-instance option, which the design lens priced at ~60-90 MB RSS per instance.

---

## The comparison that matters

| | Current | QuickJS-in-WASM | Rust/Go bundle in WASM |
|---|---|---|---|
| Bundle language | TypeScript | **TypeScript (unchanged)** | Rust or Go — **new** |
| Ambient authority | full Node | **none** | none |
| Resource limits | none on live path | stack + wall clock (+ memory, TBD) | same |
| Cold start per instance | ~0 | **4.9 ms** | 4.9 ms + compile |
| Prompt surfaces | 1 (TS) | **1 (TS)** | **2 (TS platform + Rust bundle)** |
| Languages the model writes | 1 | **1** | 2 |
| Repair-loop error messages | TS | **TS** | Rust (worse for a model to act on) |
| Platform rewrite needed | — | **adapter only** | adapter + a Rust SDK + a Rust typechecker |
| The four goofs | — | **unchanged** | must be rewritten |
| `surface.ts` | — | **unchanged** | must be reimplemented for Rust |

**The bundle needs no language change.** The compiled artifact is already plain JavaScript
with zero runtime imports; the only thing that changes is the host that evaluates it.

---

## What this changes in the plan

1. **The isolation requirement is satisfied without a Rust/Go rewrite.** QuickJS-in-WASM gives
   a realm with no ambient authority, enforceable stack and wall-clock limits, and a capability
   channel across the boundary. The bundle stays TypeScript; the prompt surface stays one;
   `surface.ts` is untouched; the four goofs are untouched; the repair loop keeps TS errors.
2. **The platform side needs an adapter, not a rewrite.** `packages/platform-primitives` keeps
   implementing the 19 methods in TypeScript in the credentialed process. The sandbox gets a
   proxy whose methods are RPC frames. The exploit's path — reading `process.env` — has no
   `process` to read.
3. **Two gaps to close before this is a boundary, not a demo:**
   - **Memory accounting.** `setMemoryLimit` exists but my JS-heap test did not trip it. A
     per-instance memory ceiling must be verified with the right allocation pattern, and the
     host must account for the realm's real usage.
   - **The wall-clock cap on the live path.** Enforceable in the realm, but it must be wired to
     the runtime's lifecycle — a hung live instance must be killed and reported, not left
     spinning.
4. **The view half is a separate decision.** It stays in the browser. Its isolation requirement
   is escape-by-construction (the graphics library has no raw-HTML primitive), and — per the
   experiment — the platform should own the React root so the view is a pure function of state.
   That is a simplification, not a security boundary.
5. **The test path should converge with the live path.** If the live path runs in a WASM realm,
   the behavioural validation run should use the same realm, or generated code behaves
   differently under test than in production — the same drift class as the `ENTRY_SOURCE` /
   `contractSource` burn.

---

## Honest limits

- **A realm is weaker than WASM-as-a-security-boundary in one specific way**: this *is* WASM
  (the engine is a WASM module), so a bug in the QuickJS→WASM engine is in the TCB. That is a
  far smaller and better-audited surface than "Node's globals", but it is not zero. The
  defence-in-depth option — realm inside an OS-level boundary — remains available.
- **The memory limit is unverified** (see above).
- **This was one bundle, one message, one host function.** A full implementation needs the
  complete 19-method surface, the async protocol, the reconnect/rehydration story, and the
  live-path lifecycle wiring. The experiment proves the *shape* works; it is not a prototype of
  the runtime.
- **The repair loop's problem set changes.** A bundle that now runs in a realm gets different
  error messages (QuickJS's, not Node's). The `validate.ts` problem-shape contract
  (`{file, line, message}`) survives, but the content of those messages changes, and the
  prompt's repair guidance may need a pass.
