# WORKMAP

> **TEMPORARY — delete this file when the rework is finished.**
>
> This is the one deliberate exception to rule 1 in `AGENTS.md`. It exists so the next agent does
> not re-derive what has already been examined. It is a map, not a plan and not a contract.
> Update it when you finish a pass; delete it when the rework is done.

## What this is

Where agents have already looked in this repository, what they changed, and what nobody has
examined yet. The work lives on `agent/cleanup-lint` (88 commits over `agent/layout-cleanup`,
nothing pushed). Per-unit detail — the contract, every brief, the handover, and the list of
claims that turned out to be false — is in `.fleet/ses_db79ad564ffeC6G9Mj5FTrzeRG/` and
`.fleet/ses_db74ce3f3ffewj6borje3ylIgN/`. That is scratch space and may be cleaned, so do not
depend on it.

## Verified state — re-run before you trust it

- `pn typecheck` — 13/13 packages
- `pn test` — 442 pass, 0 fail (runtime 151, harness 95, web 90, platform-primitives 75, tts 19,
  llm 8, twitch 4)
- `pn lint` — 13/13 packages
- `pn --filter @goofs/db generate` — "No schema changes, nothing to migrate" (17 migrations)
- `pn --filter @goofs/web build` — passes **on the second attempt**

Known papercuts, all pre-existing:

- A fresh clone's **first** `next build` fails: `createDb` races itself migrating a database
  that does not exist yet. The second build passes.
- One build warning: `apps/web/src/lib/env.ts:33` (`fromRepoRoot`) makes Turbopack trace the
  whole project into the server output.
- `pn test:browser` has never run here — there is no Chromium in the sandbox.

## Looked at

| Area | What changed | What was left, and why |
|---|---|---|
| `apps/runtime/src/goof/` | Split into `goof/` (runs a goof) and `generation/` (the LLM pipeline). The take concern moved to `take-session.ts`; `manager.ts` split into `rehearsal.ts` / `snapshot.ts` / `routers.ts`. Dead code removed. | `usage.ts` still holds both `recordUsage`/`usageTotals` (runtime) and `recordPreInstallUsage` (generation): splitting it needs a third home for the shared row writer. `snapshot()` still re-reads its rows because `setInstancePanelMode` mutates one without rebuilding the runtime. `generation/` still imports seven things from `goof/`. |
| `apps/runtime/src/chat/`, `platform/twitch.ts` | Renamed from `chatSource/` and `twitch/registry.ts`. Dead `poolCommands()` and `cast()` removed. | `TwitchChatSource` still lives in the app rather than `packages/twitch` (decision 6). The two Twitch connect paths are still separate implementations (decision 7). |
| `apps/runtime/scripts/` | Dead `harness tts` / `harness twitch` subcommands deleted. The shared Twitch preflight moved to `scripts/lib/twitch.ts`. `scripts/` is now typechecked. | `platform-probe` is undocumented in `.env.example` (decision 11). `harness llm` and `llm-probe` still probe different consumers, which is deliberate. |
| `apps/web` | 662 lines of dead CSS; dead props, imports and no-op path resolves; shared route guards and a test pinning one error shape across handlers; one TTS-directory rule; the per-streamer reset countdown; the legacy `/api/uploads` pair deleted. | `instances/[id]/{control,platform,snapshot}` routes have no tests, and most components have none. `globals.css` was audited only for dead selectors, never as a design system. Two camelCase files remain (`controlListeners.ts`, `overlayAudio.ts`). The two `no-img-element` directives are now plain comments (decision 3). |
| `packages/*` | Barrels narrowed to what is actually called; dead exports removed; one billed-token sum shared by both apps (`packages/db/src/usageSql.ts`); shared settle and driver helpers. | `Usage` and `LlmUsage` are still two identical types (decision 5). `platform-primitives` is still about 30% test driver (decision 8). The `.d.ts` text `deriveSurface` ships to the model is untouched (decision 9). Two camelCase files remain (`usageSql.ts`, `readToken.ts`). |
| `packages/db` | Schema and 17 migrations verified in sync. Legacy columns dropped: `0015` drops `anchor` plus ten `generation_events` columns, `0016` drops `goof_state_snapshots.updated_at`. | A freshly migrated database and a long-lived one differ in physical column order on five tables (decision 4). |

## Not examined yet

1. **`goofs/`** — the four shipped goofs (bingo, curtain, soundboard, spotlight). Never audited;
   only typechecked and contract-tested. Two files changed incidentally.
2. **The overlay client** — `apps/web/src/app/overlay/**` (`overlayAudio.ts`, `OverlayClient.tsx`).
   Read once and judged "not simplification material"; never actually audited.
3. **`apps/runtime/src/http-server.ts`** — read, but no unit owned it. The `instanceRow` + 404
   shape repeats in about seven routes, and `streamerId` is extracted twice.
4. **`ws-server.ts`, `limits.ts`, `env.ts`, `tts-prune.ts`** — read in passing only.
5. **Test-suite structure** — `apps/runtime/test` is 35 files and 5,386 lines. Nobody looked for
   duplication or dead tests beyond what a deletion forced.
6. **`docs/`** — links fixed after the moves; the prose was never re-checked for accuracy.
7. **The migrations** — checked for schema sync, never for behaviour against an existing database.
8. **`e2e/`** — typechecked, and its import path updated. The suite itself has never run here.

## Open decisions — do not act without Arthur

1. Where the shared usage-row writer lives. This is the last piece of the `usage.ts` split.
2. camelCase → kebab outside `apps/runtime`: needs `package.json` exports, or a React exception.
3. Add `@next/eslint-plugin-next` and enable `no-img-element`?
4. Physical column order on five tables. Cosmetic; SQLite resolves columns by name.
5. Merge `Usage` and `LlmUsage`, or keep both with a compile-time equality check.
6. Move `TwitchChatSource` into `packages/twitch`.
7. Unify the two Twitch connect paths.
8. Split `packages/platform-primitives`.
9. Remove anything from the `.d.ts` text `deriveSurface` ships to the model.
10. Fix the `createDb` race, so a fresh clone's first build passes.
11. Document `platform-probe`.
12. **Takes (rehearsal)** — revisit whether to keep, fix or remove them. A take passes where CI
    fails, so the panel's promise is false in one direction. Tracked as a task.
13. **Panel failure text** — whether a failed take shows CI's actual-versus-expected text.
    Tracked as a task.
