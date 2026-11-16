# Goofs Factory — working notes for whoever picks this up

SaaS that turns a streamer's plain-language description into an interactive stream segment (a
"goof"): an OBS overlay, backend logic, and control-panel controls, generated together as one
bundle. See [docs/Vision.md](docs/Vision.md).

## The one rule

**Nothing goof-specific may live in a shared package.** If adding a second goof requires editing
`packages/*` or `apps/*`, the contract is wrong. A goof owns its state shape, its backend logic,
its overlay view, and its declared controls; the platform owns everything else and treats goof
state as opaque.

**Structurally different goofs run at all times** (`goofs/spotlight`, `goofs/bingo`,
`goofs/soundboard`, `goofs/curtain`), because with one goof "correctly generic" and "hardcoded
to this goof" are observationally identical — which is how the first build passed every
milestone while being wrong. Spotlight is view + chat + pool + TTS + goof-triggered audio
(`goof.audio.play`); bingo is a board with no external reach; soundboard is no view, no state,
no capability — it holds the *press*-driven `audio` control kind honest; curtain is view +
`twitch:viewers` and nothing else — it holds per-platform reach (`goof.twitch`) honest. All
checked mechanically by `apps/runtime/test/contract.test.ts`.

One axis over: **no TTS or LLM vendor's name or vocabulary appears outside `packages/tts` and
`packages/llm`** — that ban keeps provider-switching real. The **platform-name ban is lifted**:
Twitch/YouTube/Kick are product choices, not swappable backends, so `packages/twitch` and
`goof.twitch` name Twitch freely, the same way `packages/tts` names its vendors. The harness's
vocab check is TTS/LLM-vendor only.

## Where the truth lives

**The code is the source of truth for design rationale, not the docs.** The core files are
deliberately comment-heavy — `packages/goof-sdk/src/context.ts` is ~64% comments — and that is
load-bearing rather than stylistic: `packages/codegen/src/surface.ts` compiles the SDK with
`removeComments: false` and pastes the resulting declarations into the generation prompt. **A doc
comment in `@goofs/goof-sdk` or `@goofs/overlay-primitives` is shipped to the model.**

Consequences:

- To change what the model knows about the platform, **edit the package, not the prompt.**
- Explaining *why* a boundary exists belongs next to the thing it constrains. Don't restate it in
  `docs/` — that copy cannot be consumed and will drift out of sync.
- `quarantine/` holds the status reports, the benchmark batteries and the old implementation
  plan. They are kept for history and are **not** to be read as current. A claim about what the
  code does has to be checked against the code.

## Repo constraints that look like bugs

Both were re-verified against the current tree. They look like things a tidy-minded person would
fix, and both fixes break the repo.

- **Module resolution is `Bundler` everywhere and relative imports are extensionless**
  (`./schema`, not `./schema.js`). Do not switch to `NodeNext`. It breaks both ways: NodeNext
  demands `.js` extensions that none of these packages use, and adding them breaks Next.js —
  Turbopack transpiles the workspace packages with its own resolver, which does not apply
  TypeScript's "`.js` resolves to `.ts`" convention and looks for a literal `schema.js`.
  `Bundler` matches what actually executes: `tsx` (runtime) and Turbopack (web) are both lenient
  bundler-style resolvers, and `tsc` only ever typechecks.
- **`apps/runtime` has no build step and runs under `tsx` in production** (`"start": "tsx
  src/index.ts"`, and the Dockerfile's `CMD` too). The runtime imports workspace packages whose
  `main`/`exports` point straight at `.ts` files; `tsx` transpiles them transparently, identically
  in dev and in the container. A `tsc`-compiled `dist/` importing raw TS out of `node_modules`
  would need a build step per package. Right tradeoff at this scale; revisit for a lean image.

## Traps that cost real time

Most gotchas are commented where they live. These have no code home:

- **`tsx watch` watches the module graph it loads, not a directory.** Editing a bundle under
  `goofs/` does not restart the runtime, so a changed goof appears to have no effect — touch a
  runtime source file. The same rule bites in both directions: it also watched files it
  `import()`ed from *anywhere*, including a temp directory, so `runBundleTests` compiling a goof
  under `/tmp` and cleaning up restarted the runtime on every generation. That import now happens
  in a child process, so the runtime no longer loads anything from there; `--ignore` in the `dev`
  script stays as insurance. It also means **editing `goof/testWorker.ts` does not restart
  `pnpm dev`** — it is spawned by path, never imported.
- **`pkill -f "index.ts"` matches the agent's own shell** and kills the session. Kill by captured
  PID. This has bitten twice.
- **`pnpm typecheck` can leave `apps/web/next-env.d.ts` dirty.** Next regenerates that tracked
  file to name whichever mode ran last, flipping its imports between `./.next/types/` and
  `./.next/dev/types/`. It is generated output, so revert it rather than committing the flip —
  it will flip back. The browser harness already captures and restores it; nothing else does.
- **Check for a stale listener before trusting a port.** A leftover process produced a boot log
  and an HTTP response from two *different* runtimes, which looked exactly like a config bug that
  did not exist.

## Commands

- `pnpm dev` — web (:3000) and runtime (:4001) via turbo
- `pnpm typecheck` — `tsc --noEmit` across the monorepo (12 tasks)
- `pnpm test` — the contract harness: no credentials, no metered spend, no network. Count lives
  in `docs/STATUS.md`, not here.
- `pnpm test:browser` — the overlay's audio-reactive path in real Chromium (~20s, needs
  Playwright's Chromium; likewise no credentials and no spend)
- `pnpm --filter @goofs/db generate` — regenerate migrations after editing `schema.ts`.
  Migrations apply on database open; there is no separate setup step before `pnpm dev`.

Probes, which exist because a degraded provider is hard to distinguish from a working one:

- `pnpm --filter @goofs/runtime llm-probe` — one prompt and one schema through the *configured*
  vendor. Exits non-zero if it fell back to the fixture.
- `pnpm --filter @goofs/runtime tts-probe -- <out-dir> [text]`
- `pnpm --filter @goofs/runtime twitch-probe -- [seconds] [--send]` — chat. Read-only unless
  `--send`, which posts into a real channel. Twitch degrades to *silence*, which looks exactly
  like an idle channel, so confirming the subscription was accepted is the probe's actual job.
- `pnpm --filter @goofs/runtime platform-probe -- [seconds] [--trigger]` — the `goof.twitch`
  side: token scopes, one real Helix `/streams` read, then subscribes to every EventSub type
  `TwitchPlatformSource.subscribeAll()` does and reports the create-success `status` per type
  (**not** `subscription.verified` — that is a webhook-only flag, always `false` over the WS
  transport). Cannot *simulate* a raid/sub against production — the Twitch CLI's `event trigger`
  only reaches its own mock server — so `--trigger` just lists the real operator actions.
  Verified green 2026-09-08: all 8 subscriptions `enabled`. Same silence-vs-broken job as
  `twitch-probe`, one axis over.
- `pnpm --filter @goofs/runtime generate-goof "<description>"` — the **codegen half only**:
  generate → validate → repair → compile, tests written from the bare description. No triage,
  no scenarios, **no DB** — it writes the bundle to `apps/runtime/generated/<slug>` and nothing
  is stored, so a `generate-goof` bundle **can't be opened on the platform** (Arthur's standing
  gripe: real tokens spent, nothing to click; `generate-web` is the answer). Use it to measure
  the rounds in isolation. `--print-prompt` dumps the prompt for free.
- `pnpm --filter @goofs/runtime generate-web "<description>"` — **the real path, end to end**:
  triage → drafted scenarios (auto-approved untouched) → build → `runBundleTests` → compile →
  store a real definition + version + instance, driving `GenerationJobs` exactly as `POST
  /goofs` does. `--attempts <n>` caps the repair rounds — `--attempts 1` is one round then
  stop, for inspecting a failure before paying for more. `--model`, `--reasoning`,
  `--tests-reasoning` are measurement dials; `--edit-all` forces the second triage pass.
- `pnpm --filter @goofs/runtime validate-bundle <dir> [--platform twitch]` — **free**, no
  vendor: `validateBundle` + `compileBundle` + `runBundleTests` against a bundle on disk (e.g.
  a `generate-web` round dir). The oracle for "is a non-converging round the platform's fault
  or the model's" — fix the contract, re-run this until the same bundle passes, then spend one
  real round to confirm.
- `pnpm --filter @goofs/runtime revise-web <instanceId> "<feedback>"` — **step 13** headless:
  `GenerationJobs.startRevision` the way `POST /api/instances/:id/revise` does. Rewrites the
  tests, edits the running bundle, stores version N+1 in the same definition, writes the
  changelog; leaves the instance pinned where it was. Same `--reasoning` / `--tests-reasoning` /
  `--attempts` dials.
- `pnpm --filter @goofs/runtime triage-probe` — ten descriptions with expected verdicts through
  the configured vendor, because nothing in `pnpm test` exercises triage's *judgment*. One
  description as an argument, or `--print-prompt` for free.
- `pnpm --filter @goofs/runtime scenario-probe` — the same gap one step later: five buildable
  descriptions drafted into scenarios, scored on whether the empty, repeat and restart cases
  appear. Same argument forms.
- `pnpm --filter @goofs/runtime tests-probe` — and one step later again: four descriptions
  written into `logic.test.ts` without paying for the rounds behind them. Lint bans, stray
  imports and assertion counts are swept; whether a case asserts its own name is a person's job.
  `--reasoning` moves the dial the file's own comment was decided by.

Runs against a real vendor cost money and minutes, so what they produced is kept:
[`measurements/`](measurements/README.md) holds the logs and bundles verbatim, one directory per
question answered.

## Money and safety

`.env` holds real credentials against real accounts. TTS and LLM calls are real money — a
rehearsal loop left running against a paid vendor costs exactly as much as a live one. Nothing is
deployed and there are no users, so **breaking changes are free** (see `docs/STATUS.md`); that is
a licence to change shapes, not to spend.

(Conventional commits and the `Co-Authored-By` trailer are in `~/.claude/CLAUDE.md` — global preferences apply here too.)
