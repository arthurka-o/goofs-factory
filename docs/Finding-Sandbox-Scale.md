# Finding: sandbox cost at 100 users — measured

*Verified 2026-11-11 by direct measurement. Scratch files removed after the run.*

- **Author:** Arthur G. (via EGM `egm-brainstorm`)
- **Question:** *"if we will have a hundred users, and each of them will have their own custom
  goof… I need to know if this scales. I'm sure sandbox will add a lot of overhead vs what we
  have rn"*
- **Status:** Measured. One real problem found, with a bounded blast radius and a known cause.

---

## Answer in one line

**The sandbox is not the scaling problem.** A WASM realm costs **~50–80 KB** and starts in
**~0.25 ms**. 100 live instances cost **~7 MB** total. The scaling risks are elsewhere —
and one of them is a **memory leak in the sandbox library itself**, which is real and must be
handled.

---

## 1. Sandbox cost per instance (measured)

`quickjs-emscripten@0.32.0`, Node v22.23.4, `RSS` after `global.gc()`.

| Configuration | Total for 100 | Per instance |
|---|---|---|
| 100 realms, each with the full 19-method capability context + a compiled bundle loaded and started | **7 MB** | **72 KB** |
| 100 realms, idle (context created only) | 4 MB | 41 KB |
| 500 realms, fully loaded | 23 MB | 47 KB |
| 100 *separate runtimes* (one per instance, worst case) | 30 MB | 307 KB |

**Cold start for 100 instances: 24 ms total, 0.24 ms each.** A generation round takes ~330
seconds; a stream runs for hours. The sandbox's latency contribution is invisible.

### The design decision this enables

**One runtime, many realms — not one process per instance.**

| | Per-instance cost | 100 instances |
|---|---|---|
| WASM realm (one runtime, N realms) | ~50–80 KB | **~7 MB** |
| WASM runtime per instance | ~307 KB | ~30 MB |
| OS process per instance (systemd units) | ~60–90 MB (design lens estimate) | **~6–9 GB** |

The process-per-instance shape is 3 orders of magnitude more expensive and buys less: it
defends against kernel-level escape, which is a different threat model than the one
established (`docs/Finding-Isolation-Gap.md`: hostile *code*, not a hostile kernel).

**So the answer to "does each of them need their own process?" is no — and it doesn't need its
own runtime either.** One realm per live instance, all realms inside one WASM runtime, all
inside the existing runtime process. The platform's Node process stays as it is.

---

## 2. Resource limits — all three enforced

Verified in the WASM realm. Note the error surfaces on `evalCode`'s **error channel**, not as a
throw — my first test missed this and wrongly reported "not enforced."

| Limit | API | Result |
|---|---|---|
| **Wall clock** | `setInterruptHandler` | **ENFORCED** — `for(;;){}` → `InternalError: interrupted` after 101 handler calls. `shouldInterruptAfterDeadline(ms)` is provided by the library. |
| **Memory** | `setMemoryLimit` | **ENFORCED** — 64 MB typed array, 1M objects, 32 MB string, and a runaway alloc loop all refused under an 8 MB cap. |
| **Stack depth** | `setMaxStackSize` | **ENFORCED** — stack overflow thrown as a catchable error, not a crash. |

### The memory limit is per-context, not per-runtime

Tested directly: with a 16 MB cap on the runtime, context A allocated 12 MB, then context B
also allocated 12 MB — **both succeeded**, and A remained alive afterwards.

**This is the good outcome.** It means each realm can be given its own memory ceiling
independently, and one runaway instance cannot starve the other 99. A per-runtime cap would
have been a shared-pool problem: one bad tenant eats everyone's budget.

### One realm's OOM does not affect another

```
realm A OOM: yes (isolated to A)
realm B still alive: YES
```

Isolation holds under memory exhaustion, not just under normal operation.

---

## 3. The one real problem: context churn leaks

**Creating and destroying realms leaks ~44 KB per cycle, and it does not plateau.**

| Cycles | RSS delta |
|---|---|
| 200 | 23 MB |
| 400 | 32 MB |
| 800 | 50 MB |
| 1200 | 71 MB |
| 1600 | 90 MB |
| 2000 | 108 MB |

Still growing linearly at 2000 cycles (~54 KB/cycle). The growth is **inside the WASM linear
memory**, which never shrinks: `computeMemoryUsage()` reported 96.8 MB used after the 2000-cycle
run, matching the RSS delta. The WASM heap grows to accommodate churn and does not return the
pages to the OS.

**Isolation of the trigger** — measured across 400 cycles each:

| What the cycle does | Growth |
|---|---|
| Context created, nothing evaluated | 13 KB/cycle |
| Context + an empty eval | 44 KB/cycle |
| Context + an eval allocating a 1000-element array | 44 KB/cycle |
| Context + the full 19-method capability context | 46 KB/cycle |

So the leak is **per context creation + first evaluation**, not per unit of work the bundle
does. A bundle that allocates heavily and then idles is not the problem.

### Mitigations, measured

| Strategy | Result |
|---|---|
| **Never dispose** — keep realms alive for the instance's lifetime, dispose only at shutdown | 200 live realms, no dispose: **8 MB, 41 KB/realm** |
| **Recycle the runtime** every N instances | 200 cycles across 10 recycled runtimes: **10 MB** (vs 108 MB unbounded) |
| Full teardown per instance (`rt.dispose()`) | **Crashes** — see below |

### The disposal crash — a trap worth knowing

`runtime.dispose()` **aborts the whole process** with:

```
Assertion failed: list_empty(&rt->gc_obj_list), at: quickjs.c:2036, JS_FreeRuntime
```

unless every context created from that runtime has been disposed first. The correct order is
`context.dispose()` → `runtime.dispose()`, and disposing a runtime with a live context
**kills the Node process**. In a runtime process holding 100 live instances, that is a
one-line mistake away from taking down every tenant.

---

## 4. What actually dominates at 100 users (the sandbox is not on this list)

Measured the sandbox. Now the parts that are already in the design:

| Consumer | Cost at 100 users | Note |
|---|---|---|
| **WASM realms (the sandbox)** | **~7 MB** | Measured above |
| Runtime process baseline (Node + `tsx`) | ~60–90 MB | One process, already exists |
| **Twitch chat connections** | **1 per streamer, not per instance** | `TwitchSources.byStreamer` — verified at `apps/runtime/src/twitch/registry.ts:51`. **100 streamers = 100 sockets.** |
| **TTS audio cache** | **up to 5 GB** | `BETA_TTS_CACHE_BYTES` default `5 * 1024^3` (`apps/runtime/src/env.ts:99`) — **60× the entire sandbox cost** |
| **Storage total** | up to 20 GB | `BETA_STORAGE_TOTAL_BYTES` default (`apps/web/src/lib/env.ts:75`) |
| Compiled bundle cache | on disk (`.goof-cache/`), **plus an unbounded in-memory `Map`** | `manager.ts:77` — `this.compiled` grows forever; one entry per distinct bundle hash |
| SQLite | one file, all tenants | `packages/db/src/client.ts` — WAL mode. Fine at 100 users; single-writer contention is the ceiling, not size |
| Overlay WebSockets | 1 per OBS browser source | Already the case today |

**The honest ranking:** the sandbox is ~7 MB. The TTS cache allowance is 5 GB. The Twitch
socket count is 100. The two things that will actually bite at scale are **not** the sandbox.

---

## 5. What this changes in the plan

1. **One runtime, N realms — not N processes, not N runtimes.** ~7 MB for 100 instances.
   The platform process keeps its shape; only the bundle's host changes.
2. **Per-context memory caps are possible and are per-tenant.** One runaway instance cannot
   starve the other 99, and one realm's OOM leaves the others running. This is a property worth
   having explicitly — it should be a *requirement* of the design, not an accident of the library.
3. **The wall-clock cap is new capability, not just defence.** The current runtime has no
   equivalent for the live path: `testRunner.ts` kills a hanging *test child* with SIGKILL, but a
   hung *live* instance has no kill switch. The interrupt handler gives it one.
4. **The churn leak must be handled in the design.** Concretely: **do not create a realm per
   bundle-load** — create one per *live instance* and keep it for the instance's lifetime, so
   churn is bounded by "instances started", not by "bundles compiled". If a realm must be
   recycled, recycle the **whole runtime** on a schedule rather than disposing individual
   contexts.
5. **Disposal order is a process-killer footgun.** `context.dispose()` before
   `runtime.dispose()`, always. Worth a comment in the implementation, and worth a test.
6. **The real scaling work is elsewhere.** Before optimising the sandbox, the TTS cache
   allowance (5 GB), the unbounded `compiled` Map in `manager.ts`, and the per-streamer Twitch
   socket count are the things worth attention at 100 users.

---

## Honest limits

- **Measured on one machine, one library version, one bundle.** Real goofs vary in what they
  allocate. The 50–80 KB figure is the *idle/loaded* cost; a live goof's own data is on top of
  it and is the same whether sandboxed or not.
- **The churn leak is in the WASM heap, not QuickJS's JS heap.** A different WASM host
  (wasmtime, WasmEdge, or a native QuickJS build) may not have it. Not tested.
- **This says nothing about the overlay half.** The browser side is unchanged by any of this.
- **100 live instances is not 100 concurrent streams.** Most streamers are not live at the same
  time, and the design already creates sandboxes on "Go live" rather than on install — so the
  real peak is the number of *simultaneously live* streams, which for a closed beta is likely
  in the low tens.
