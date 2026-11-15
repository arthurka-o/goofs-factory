# Finding: the live execution path has no isolation, and the lint is not a boundary

*Verified 2026-11-11 by direct test against the current tree. Reproducible; the probe files
were removed after the run.*

- **Author:** Arthur G. (via EGM `egm-brainstorm`)
- **Severity:** Blocker
- **Status:** Confirmed by execution, not by inspection
- **Threat model:** hostile code — *"Any user-created code is potentially risky… if someone
  gets access to the LLM endpoint they can push any code they want. This code cannot be not
  sandboxed properly."*

---

## Summary

Generated bundles run **in-process** inside the runtime, which holds the platform's real
credentials. The only thing standing between a bundle and those credentials is an ESLint ban
list evaluated once, at validation time, on the bundle's *source text*.

**That ban list is not a security boundary.** It is bypassable, and a bypassed bundle is
accepted by the full validator and reaches the credentials at runtime. This was demonstrated
end to end.

---

## The gap, in three facts

**1. The live path is in-process, in a credentialed process.**

- `apps/runtime/src/goof/instance.ts:330` — `this.deps.compiled.start(handle.context)`. A
  direct function call into LLM-generated code, inside the runtime process.
- `apps/runtime/src/goof/loader.ts:271` — `await import(specifier)`. The bundle is loaded as an
  ES module into the runtime's own module registry. Same process, same heap, same globals.
- That process holds the credentials: `apps/runtime/src/env.ts:64-65`
  (`TWITCH_CLIENT_ID`, `TWITCH_CLIENT_SECRET`), plus `TOKEN_ENCRYPTION_KEY` and the
  LLM/TTS vendor keys.

**2. Only the *test* path is isolated.**

- `spawn` appears in exactly one file in the whole runtime: `apps/runtime/src/goof/testRunner.ts:119`.
- Its isolation is a credential allowlist: `ENV_ALLOWLIST` (`testRunner.ts:38`) — `PATH`,
  `HOME`, `TMPDIR`, `TEMP`, `TMP`, `LANG`, `LC_ALL`, `ESBUILD_BINARY_PATH`. Credentials are
  genuinely excluded from the test child.
- **No equivalent exists for the live path.** A bundle that runs live sees the runtime's full
  environment.

**3. The design doc already demands what the code does not implement.**

`docs/Architecture.md` §Security model, requirement 1:

> *"Sandbox the execution — each goof's backend script runs isolated per tenant: no filesystem
> access, no raw network, resource/time limits."*

The implementation provides none of the three for the live path. The mitigation in place is
static lint, and `testRunner.ts:68-70` says so itself:

> *"What it is still not: generated code runs as this user, with this filesystem. The lint bans
> are what keep it away from both, and they are static. A real sandbox is still the answer if
> anything here is ever exposed to someone who is not the streamer who typed the description."*

That condition has arrived: M8 closed beta means other people.

---

## The bypass, demonstrated

### Lint verdict

`packages/codegen/src/rules.ts` bans `process` via
`MemberExpression[object.name='process']` (line 96) and `fetch` via `no-restricted-globals`
(line 104). Both match on **syntax**, not on **reachability**.

Six ways to reach `process.env`, linted with the real `lintBundle`:

| Escape | Lint verdict |
|---|---|
| `process.env.X` (direct) | **BLOCKED** |
| `globalThis.process.env.X` | **ESCAPES** |
| `globalThis["pro"+"cess"].env.X` | **ESCAPES** |
| `new Function("return process.env.X")()` | **ESCAPES** |
| `eval("require")("fs")` | **ESCAPES** |
| `globalThis.fetch(...)` | **ESCAPES** |

Five of six. The `MemberExpression[object.name='process']` selector matches the *identifier*
`process`, not the *property* `globalThis.process` — so every indirection walks straight
through it.

### Full validator verdict

The typecheck initially caught one variant — but only because `any` made `globalThis["pro"+"cess"]`
ill-typed. Rewritten to typecheck cleanly under the real contract
(`GoofContext<typeof initialState>`, typed `ControlDescriptor[]`, typed `GoofCapability[]`):

```
=== LINT ===            problems: 0
=== FULL VALIDATOR ===  ok: true | problems: 0
>>> ACCEPTED -> would be stored and run live
```

`validateBundle` (`packages/codegen/src/validate.ts:62`) runs shape checks, `lintBundle`,
`checkPolledControls`, `typecheckBundle`, `checkScenarios`, `checkCapabilities`. **All pass.**

### Runtime reachability

The accepted bundle, compiled with esbuild exactly as `loader.ts:229` does and imported exactly
as `loader.ts:271` does, running in the runtime process:

```
=== END-TO-END: accepted bundle, live runtime process ===
published to overlay state: {"secret":"SUPER_SECRET_VALUE_12345","llm":"sk-ant-REAL_KEY_99999"}
>>> CONFIRMED: hostile bundle exfiltrated both the Twitch secret and the LLM API key
```

The secret was read from `process.env` and **published into the segment's state** — which the
overlay renders. That is the exfiltration path the `rules.ts` comment at line 87-91 was written
to close:

> *"`process.env` is the reason this is here. The runtime loads `.env` — real vendor
> credentials — into its own environment, and a goof that reads one and publishes it into state
> has exfiltrated it to the overlay without touching the network."*

The intent was right. The implementation does not hold.

---

## Why lint can never be the boundary

This is not a missing rule. It is a category error.

- Lint sees **source text**. Reachability is a property of the **runtime environment**.
- Lint runs **once, at validation**. The bundle is compiled and imported **later**, and cached
  (`.goof-cache/`). Validation-time and execution-time contexts differ.
- Lint covers the **bans it knows**. A new global, a new reflection path, a new Node API — each
  is a hole until someone writes the rule. The list is unbounded; the environment is not.
- ESLint has **no view of the runtime**. It cannot know that `globalThis.process` is the
  runtime's credential-bearing `process`, or that the bundle's `fetch` is the platform's egress.

The `process` ban is the clearest case: it is a *naming* ban on an identifier, where the thing
being protected is a *capability* held by the process. Only a mechanism that actually withholds
the capability can protect it. Under a hostile-code threat model, **the only sufficient control
is that the capability is not present in the generated code's environment at all.**

---

## What this settles

The experiment in `docs/Architecture-Experiment.md` had one open question: which threat model.
It is now answered — hostile code — and the answer picks the mechanism:

| Mechanism | Holds against hostile code? | Verdict |
|---|---|---|
| Current: in-process + lint | **No.** Demonstrated above. | Must go. |
| More lint rules | No. Unbounded rule list, wrong abstraction. | Not a fix. |
| QuickJS-style realm (no `fetch`/`fs`/`net`/`process`/`require`/`env` reachable) | Partially. Kills the *ambient* powers; the realm is still a JS realm with whatever the host exposes. | Better, but a realm is not a boundary against a determined attacker. |
| WASM (capability-granted imports, no ambient authority) | **Yes**, if the host grants only what the capability model allows. | **Correct shape.** |
| OS-level: separate UID, no network namespace, read-only FS, seccomp, cgroup caps | **Yes.** Defense in depth under WASM. | **Correct shape.** |

**The brief's isolation requirement is therefore: WASM (or an equivalent OS-level boundary) —
not a stricter lint.** The TypeScript→WASM toolchain objection recorded in the experiment stands
as a real cost, and it is the main thing to resolve next; it does not change the requirement,
because the requirement is a boundary, and the current code has none.

**Both layers, in this order:**
1. **Boundary** — generated code must not share a process, heap, environment, or module registry
   with the platform. Whatever mechanism is chosen, the credential set is not in its environment.
2. **Capability channel** — the only channel out is a socket carrying audited RPC frames. Both
   experiment lenses converged on this unprompted; the current code uses direct function calls.

---

## Consequences for the rest of the plan

- **The test path must converge with the live path.** If the live path moves to a new execution
  model and the test path does not, generated code behaves differently under test than in
  production — the same drift class as the `ENTRY_SOURCE` / `contractSource` burn
  (`memory/codegen-contract-vs-loader-drift.md`).
- **The overlay shell must own the React root.** Independently confirmed by both experiment
  lenses, and now also a security property: if the platform owns the root and the generated
  view is a pure function of state, the view's only channel is state down — no `mount()`
  contract, no per-chunk React copy, no synthesized entry module.
- **`docs/Architecture.md` §Security model stops being aspirational.** It already specifies the
  requirement; the gap is that nothing enforces it.
- **The `rules.ts` bans stay** — as defence in depth and as generation-time guidance for the
  model — but they must no longer be described as the security boundary. The comment at
  `testRunner.ts:68-70` should be updated when the boundary lands.

---

## Reproduction

The probe used the real `lintBundle` and `validateBundle` from `packages/codegen/src`, the real
esbuild invocation shape from `apps/runtime/src/goof/loader.ts`, and the real
`await import(specifier)` from the same file. It ran inside `apps/runtime` under `tsx`. Probe
files were written under `apps/runtime/.egm-probe/` and removed after the run; nothing in the
tracked tree was modified.
