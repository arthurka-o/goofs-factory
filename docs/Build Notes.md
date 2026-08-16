> **Historical — describes the first MVP build, which has been deleted.** For the current tree,
> read [Build Notes (Rebuild)](Build%20Notes%20(Rebuild).md) instead. That build encoded one
> goof into the shared packages, so a second goof would have required editing our source; see
> [Implementation Plan](Implementation%20Plan.md) for the diagnosis and the replacement contract.
> Kept because its findings on module resolution, esbuild behaviour, Twurple call shapes, and what
> was actually verified vs. merely written are real and would cost a session to re-derive. Read the
> *findings*, not the architecture.

Written after building the MVP in one sitting (auto mode, no check-ins), for whoever (human or
Claude) picks this up next. Covers what got built, why specific calls were made, what's
actually been verified vs. just written, and what's next. Read alongside
[Implementation Plan](Implementation%20Plan.md) — that doc is the pre-build plan; this one is
what actually happened and why it sometimes differs.

## Status against the build sequence

M0-M5 done and verified live (see "What's been run for real" below). M6 (codegen pipeline) is
code-complete and its failure path is verified live, but the success path — actually generating
a working goof from a description — has never run, because no LLM API key was available this
session. M7 (debugging UX) is partially there: errors surface in the control panel as plain
text, but the "user restates the problem -> next repair round" loop isn't wired as a distinct
flow, just the same generate form. M8 (dogfood) hasn't happened — that's a you-with-real-Twitch-
creds step.

## Why the repo is structured this way

Turborepo + pnpm workspaces, matching Implementation Plan's stack table exactly: `apps/web`
(Next.js, browser-facing), `apps/runtime` (persistent Node process, server-only), and five
packages (`types`, `db`, `primitives`, `llm`, `codegen`). No deviation from the plan here — it
was already well-reasoned (see Implementation Plan's own "Why" column) and there was no reason
to second-guess it.

One thing not explicit in the plan: `primitives/src/goof-api.ts` is a separate, curated barrel
from `primitives/src/index.ts`. `index.ts` is the internal surface the runtime uses (includes
`session.ts`'s `bindSession`/`getSession`/`dispatchControlPanelAction`). `goof-api.ts` is
*only* the four primitives a goof script is allowed to see (`onChatMessage`, `createViewerPool`,
`generateTts`, `publishOverlayState`, etc.) — this is literally what gets fed into the LLM
codegen prompt as "your only building blocks," so it has to be a hard boundary, not just a
convention. Keeping session internals out of it also means a generated script can't reach in
and manipulate another streamer's session state even pre-sandbox.

## The one real architectural bug, and why the fix looks the way it does

`primitives/src/session.ts` holds a module-level singleton: a `Map<streamerId, GoofSessionContext>`.
The runtime calls `bindSession()` on it before running a goof; the goof's own `onChatMessage`/
`publishOverlayState` calls read from it via `getSession()`. This only works if the runtime
process and the goof script are looking at the *same loaded copy* of `session.ts`.

`runGoofScript()` (in `apps/runtime/src/goofRunner/`) uses esbuild to turn generated TS into a
runnable module. My first pass had `bundle: true` with no exclusions, which inlines
`@goofs/primitives` (including `session.ts`) into the generated file — a second, disconnected
copy of the singleton. The runtime binds a session into *its* copy; the bundled goof script
looks for a session in *its own* copy and finds nothing. This surfaced immediately on the first
real run: `No goof session bound for streamer dev-streamer`, thrown from inside the bundled
`.mjs`, one line into the hand-written reference goof.

Fix: `external: ["@goofs/primitives", "@goofs/primitives/*"]` in the esbuild call. The generated
file keeps a bare `import ... from "@goofs/primitives/goof-api"`, resolved at actual import time
against the one copy already loaded in the runtime process. This is *why* `runGoofScript` only
transpiles rather than fully bundles — worth remembering if someone "cleans this up" later by
bundling everything, since that reintroduces the exact bug above. Left a comment in the source
pointing at this.

## Module resolution: why Bundler everywhere, not NodeNext

`apps/runtime` originally used `moduleResolution: "NodeNext"` (matches how a real Node ESM
process resolves modules, which felt more "correct" for a long-running server process). This
broke as soon as the workspace packages it depends on used extensionless relative imports
(`./schema` instead of `./schema.js`) — NodeNext requires the extension, Bundler mode doesn't
care either way.

The other direction has the same problem: Next.js's Turbopack bundler, when transpiling the
workspace packages directly (via `transpilePackages`), does its own module resolution and
doesn't apply TypeScript's NodeNext-specific ".js resolves to .ts" convention — it just looks
for a literal file named `schema.js` and fails.

Rather than pick one convention and special-case the other consumer, every package's own
internal imports (schema.ts, client.ts, primitives' files, codegen's files) now use
extensionless specifiers, and every tsconfig in the repo resolves to `module: "ESNext"` /
`moduleResolution: "Bundler"` (the `tsconfig.base.json` default — nothing overrides it anymore).
This matches what actually executes: `tsx` (runtime, dev and "prod" per the Dockerfile) and
Turbopack (web) are both lenient bundler-style resolvers, and `tsc --noEmit` is only ever used
for typechecking, not as the thing producing what runs. Picking the resolution mode that matches
the real runtime rather than the most "spec-correct" one avoided a second class of mismatch.

## Why `apps/runtime` has no real build step

`apps/runtime/Dockerfile` runs `tsx src/index.ts` directly, in what's nominally the "production"
container — no `tsc` compile to `dist/`. This was a deliberate call, not a shortcut I forgot to
finish: the runtime imports workspace packages (`@goofs/primitives`, `@goofs/db`, ...) that ship
TS source with no build step of their own (see `main`/`exports` in their `package.json`s all
pointing at `.ts` files). `tsx`'s loader hook transpiles those transparently, same in dev and
"prod" — one code path instead of two (a tsc-compiled dist/ that imports raw TS from
node_modules wouldn't work without also giving every package its own build step). Given the
explicit MVP scope — single-streamer, self-hosted, no real deploy this session — "simplest thing
that works" beat "properly optimized image." Revisit if/when this needs to actually ship as a
lean image.

## ChatSourceRouter: why mode-switching doesn't restart the goof

A goof script calls `onChatMessage()` exactly once, at startup, and expects to keep receiving
messages indefinitely. But dry/live mode needs to be toggleable mid-session from the control
panel, without restarting the goof or asking it to re-subscribe. `apps/runtime/src/chatSource/
router.ts` is the answer: it's the actual `ChatSource` bound into the session, and it forwards
to whichever concrete source (`SimulatedChatSource` or `TwitchChatSource`) is currently active.
Swapping mode just calls `router.setActive(newSource)` — the goof's original handler
registrations, made against the router itself, never need to move.

## What's been run for real vs. only typechecked

Actually executed and observed this session (not just "should work"):
- Runtime boots, seeds `dev-streamer` + the hand-written reference goof into SQLite, serves
  HTTP (:4001) and WS on the same process.
- Full dry-mode loop: `injectPoolEntry` -> `reroll` -> viewer selected -> `injectChatMessage`
  from that viewer -> `generateTts` fires (silent placeholder WAV, no ElevenLabs key) ->
  `publishOverlayState` -> WS push observed live via a raw `ws` client -> REST snapshot matches.
- Control panel (`/control/dev-streamer`) and token-gated overlay (`/overlay/:id/:token`, wrong
  token -> 404) both render via the real Next dev server.
- Codegen's failure path (`POST /goof/generate` with no `ANTHROPIC_API_KEY` set) returns a clean
  `{ok:false, error}` — this is also where I found and fixed the httpServer route not catching
  the thrown `LlmNotConfiguredError`, which was leaking a full stack trace as a raw HTML 500.
- `pnpm typecheck` and `pnpm --filter @goofs/web build` both clean across all 7 packages.

Never run, because the credentials didn't exist this session:
- `TwitchChatSource` (`apps/runtime/src/chatSource/twitch.ts`) against a real Twitch dev app —
  the Twurple API shapes used (`RefreshingAuthProvider`, `EventSubWsListener.onChannelChatMessage`,
  `apiClient.chat.sendChatMessage`) are my best-effort match to Twurple's documented API from
  training knowledge, not verified against a live call. Treat this file as the first thing to
  debug when real Twitch creds are available, not as trustworthy as the rest.
- The codegen success path (an actual LLM turning a description into a working goof) — only the
  failure path was exercisable.
- `docker compose build` / anything in `docker-compose.yml` or the two Dockerfiles — written to
  be plausible and consistent with how the app actually runs, but genuinely untested. The
  Dockerfiles intentionally copy the whole repo into the build context rather than cherry-picking
  `package.json` files per stage (a more typical Docker-layer-caching pattern) because pnpm's
  lockfile spans the whole workspace — a partial copy breaks `--frozen-lockfile`. Right tradeoff
  for a monorepo this size, costs build cache efficiency not correctness.

## Known simplifications (not oversights — see README's "What's real vs. simplified")

Single-tenant (one seeded streamer via `STREAMER_ID` env var, no signup/session auth layer),
no sandboxing of generated code, no billing. All three are explicitly out of scope per
[MVP](MVP.md); flagging here only so a future session doesn't mistake "not built" for
"forgotten."

## Suggested next steps

1. Get real Twitch dev app credentials and an ElevenLabs key into `.env`, then actually exercise
   `TwitchChatSource` — it's the least-trustworthy file in the codebase precisely because it's
   never run.
2. Get an `ANTHROPIC_API_KEY` (or `OPENAI_API_KEY`) in and run the codegen success path for
   real — the self-repair loop's prompt quality (`packages/codegen/src/prompt.ts`) has never
   been tuned against actual model output, only reasoned about.
3. Tests. Deliberately skipped this session (explicit call, not an oversight) — see this repo's
   git history / conversation log for the reasoning. Priority order suggested: unit tests on
   `packages/primitives` (pool selection, overlay state merging) and `packages/codegen`
   (validate/repair loop with a mocked LLM), then an integration test that replays the dry-mode
   flow in "What's been run for real" above against a real runtime instance — that's the flow
   that actually caught both bugs described here, so it's the highest-value one to automate.
4. `docker compose build` at least once, before assuming the deploy path works.
