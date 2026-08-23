# Status

**The only place milestone status lives.** README and [Implementation Plan](Implementation%20Plan.md)
link here rather than restating it. If you update state, update it here and nowhere else.

Last verified: 2026-08-23 on `master`, which is the working branch — all work lands there directly.

## Gate

`pnpm typecheck` — 12 tasks, clean. `pnpm test` — **191 passing, 0 failing** (runtime 63,
codegen 47, platform-primitives 39, tts 19, llm 15, web 8). `pnpm test:browser` — 3 passing,
separate because it needs Playwright's Chromium on the machine, which `pnpm test`'s "runs on a
fresh checkout" promise cannot cover.

Re-measure with `--force` rather than trusting a cached Turbo run, and rather than trusting this
line. Until recently `--force` was the *only* way to measure: `goofs/` was not a dependency of
the packages whose tests read it, so editing a contract goof left the whole suite cached and
green. It is a devDependency of `@goofs/runtime` and `@goofs/codegen` now, for the build graph
rather than the import graph.

## Milestones

| | State |
|---|---|
| M0 Foundations | **Partial.** Scaffold, SQLite, secrets, both processes run. No `litestream`, nothing deployed, `docker compose build` still never run. |
| M1 Twitch auth + chat | **Done.** OAuth against a real Twitch app; a real message from a real channel arrived. `sendMessage` is the one part unexercised — it posts into a live channel, so it sits behind `twitch-probe --send`. |
| M2 The contract | **Done.** All three "done when" conditions automated in `apps/runtime/test/contract.test.ts`. |
| M3 Overlay host + panel + graphics library | **Done.** All three verified against both goofs on real processes. |
| M4 TTS + audio-reactive animation | **Done.** Real speech via Azure; one speaker and two independent speakers both asserted by the browser harness. Every TTS and LLM call is metered per instance. |
| M5 Dry-mode | **Done.** A fabricated cast fills a goof's pool unprompted and drives the whole speech path with no real viewer and no API key. |
| M6 LLM codegen pipeline | **Partial.** See below. |
| M7–M9 | Not started. |

## M6, precisely

Describe → generate → validate → repair → compile runs headless against a real vendor.
`generate-goof` drives it end to end and compiles the result through the real loader.

Given bingo's own seed description — bingo being deliberately *not* the worked example —
`deepseek-v4-pro` produced a plausibly usable bingo on the first round with no repair;
`deepseek-v4-flash` needed two rounds and produced one whose board cannot be written on. Both of
flash's defects and the one pro showed instead are **invisible to every static check that
exists**: they typecheck, they lint, they load, and the goof does the wrong thing correctly.

That is the argument for generated tests being next rather than another prompt rule. Patching per
observed failure is whack-a-mole against a surface with no edge, and each patch is a rule written
from one sample.

A bundle may now carry `logic.test.ts`, and the pipeline runs it before accepting a round —
see "Generated tests" below. That closes the hole this section describes, and it has now been
through a real generation: the goof below wrote three of its own tests and passed them.

A described goof now reaches a control panel: `POST /goofs` runs the pipeline as a polled job,
stores the result through the same `storeGoofBundle` the contract goofs are seeded with, creates
an instance, and lands the streamer on it. `/create` is the screen in front of that.

**One real generation has run from the screen.** "Every 10 messages in chat one is picked
randomly and played on stream" produced a working goof on the first round with no repair, for
16k in / 9k out — stored, installed, and correct on stream. It composed the overlay entirely
from `@goofs/overlay-primitives`, split `as` from `voice` correctly, and declared exactly the
capabilities its code uses.

What it got wrong is the useful part, and none of it is caught by any check that exists:

- It named a speaker with `as` and **bound no component to that name**, so the line played with
  a motionless overlay. The prompt says to bind one; what the model lacked was that
  `SpeakingAvatar` needs no image. Both doc comments now say so — see the components file.
- It declared **no controls at all** and the widget never clears, so a pick sits on screen until
  the next one replaces it. Nobody was asked; the step 3 fork was defaulted in silence.
- Its own tests cover the empty and repeat cases and **not restart**, which is the third case
  acceptance criteria are supposed to cover.

All three are what steps 2–5 exist to catch before a token is spent, and the last two are what
step 13 exists to fix afterwards.

**Not met:** spotlight is untried and is the worked example, so regenerating it proves little.
No triage, no scenarios, so nothing gates a description before it is paid for; no feedback pass,
so a goof that is 90% right stays that way.

## Generated tests

A bundle's optional `logic.test.ts` default-exports `GoofTestCase[]` and drives the goof from
outside — press a control, post a message, read published state. Both hand-written goofs carry
one, and `apps/runtime/test/bundleTests.test.ts` runs them, including against a deliberately
broken bingo to prove the runner reports failures rather than passing everything.

The driver is `runGoofTests` in `@goofs/platform-primitives`; it builds the *real* context, with
chat, TTS and the LLM stubbed at the far end, so nothing a test does reaches a vendor or costs
money. `generateGoof` takes the runner as an injected `runTests`, because `@goofs/codegen`
executes nothing it generates — `apps/runtime` owns the compile step and hands the capability in.

That path was inert when it landed: the prompt asked for `logic.test.ts` and the answer schema
in `generate.ts` had no field to carry it, so every generated bundle reached `runTests` with no
tests, and a bundle with no tests is reported clean. Fixed, and `packages/codegen/test/pipeline.test.ts`
now drives `runTests` directly — it had no coverage at all, which is why nothing noticed.

Where it runs, and the two limits that remain:

- **Generated code runs in a child process, not the runtime's.** `runBundleTests` spawns
  `testWorker.ts`, hands it the bundle over IPC, and kills it after 15s. A hang is a failed round
  naming the case that was in flight; a crash or an OOM costs one round instead of the process
  holding every live instance; and the child gets an allowlisted environment, so a bundle that
  reads `process.env` finds no credentials there. `process` is banned by lint as well — the two
  are independent, and reaching it as `globalThis.process` defeats only the first.
  What this is **not** is a real sandbox: generated code still runs as this user with this
  filesystem, kept off both by static lint bans. That stays the answer only while the person who
  typed the description is the person running the box.
- **`test.advance()` moves `goof.now()` only** — a `setTimeout` the goof set does not fire early.
  A goof whose behaviour is on a real timer cannot be tested on that axis yet.
- **Nothing requires a bundle to have tests.** A model that answers the `tests` field with an
  empty string is not failed for it, so "validated" still means "well-formed, plus whatever it
  chose to assert".

## What a generation leaves behind

Every round of a web-path generation is written to `goof_generation_attempts` as it finishes —
files, formatted errors, model, token counts, grouped by a `run_id` and carrying the description
that was asked for. Rows are written for runs that **never converged**, which is the case they
exist for: the bundle that missed by one type error is the most useful artifact a generation
produces, and it used to be discarded. A run that succeeds back-fills `definition_id` across its
rounds, so "converged on round three" stays answerable after the fact.

Two things it still does not catch. A round that **throws** — a vendor error mid-call — reports
neither usage nor a row, because there is no attempt to report. And nothing prunes the table;
it grows with every generation, files and all.

**Reading one back** is less obvious than it should be, so: the bundle is a JSON column on
`goof_definition_versions.files`, and the same sources are also on disk under
`apps/runtime/.goof-cache/<prefix>/<hash>/src/`. There is no `sqlite3` binary on this machine and
the live data sits in `goofs.db-wal` rather than the `.db` file, which looks empty and four
kilobytes; query it with `better-sqlite3` from inside `packages/db`, where the dependency
resolves. A failed run leaves no version row — read `goof_generation_attempts` by `run_id`
instead.

## Deployment: none, and what that buys

**Not deployed. One laptop, not on GitHub, no users, no streamers, no data anyone would miss.**

- **Breaking changes are free.** Contract changes, `GoofContext` additions and removals, schema
  migrations, renames across every package — take them now. There is nobody to break.
- **The database is no longer disposable, as of the first generated goof.** The condition was
  that everything in it be reproducible from seed, and `seedContractGoofs` rebuilds only the two
  contract goofs from `goofs/`. A generated definition, its version, its instance and its
  generation rounds exist in `data/goofs.db` and nothing on disk can rebuild them: **a wipe now
  destroys work.** This is the moment the condition said to notice. Wiping is still fine if you
  accept losing generated goofs — which today is the honest trade, they are experiments — but it
  is a decision now, not a free action.
- **The "point of no return" reasoning has started to bind.** The goof-facing contract is the
  expensive thing to change once bundles are generated and stored, and one now is. A contract
  change today invalidates a goof nobody would mourn, so the cost is still roughly zero — but it
  is no longer zero by construction, and it rises with every goof generated from here.

Free to break is **not** free to spend — `.env` holds real credentials and TTS/LLM calls are real
money.

**This ends on an explicit say-so.** Arthur will state when the project moves to staging or
production. Until then assume all of the above holds; after, assume none of it does.

## Known incomplete, deliberately

- **Chat filtering filters nothing.** The seam is wired into every instance
  (`FilteredChatSource`) and passes everything through. What is missing above it is config:
  policy is meant to be per-instance and streamer-configured, and there is no column, no panel
  surface, and no default policy. `resolveChatFilter` already takes the instance id, so the work
  lands in one function.
- **Nothing prices a usage row.** Rows hold raw characters and tokens because the conversion rates
  are an open question in [Business Model](Business%20Model.md), and a placeholder currency figure
  on a streamer's screen would be believed. Pricing can read history — vendor and SKU are on every
  row.
- **`generate-goof` still spends unattributed, and keeps no rounds.** The CLI calls
  `generateGoof` directly rather than going through `GenerationJobs`, so metering and
  `goof_generation_attempts` are both web-path only. It does still write the bundle to disk,
  which is the reviewability the rows now give the web path.
- **A round that throws is still not metered.** Rounds that *complete* are now billed as they
  finish, including on a failed generation, but `LlmProvider` reports usage only on success — so
  a vendor error mid-round costs tokens that no row records.
- **Validation says a bundle is well-formed, never that it is right** — beyond whatever its own
  `logic.test.ts` asserts, which nothing requires it to have.
- **`llm.generateObject` has no caller in a shipped bundle** — exercised only by tests.
- **Two of three LLM vendors have never answered a real call.** DeepSeek has. Anthropic and OpenAI
  are unproven on exactly the axis the three differ on: structured output.
- **`goof_usage_events` grows without bound**, like generation attempts.
- **Auth is one seeded streamer from env config.** The control panel is reachable by anyone who
  can reach the box.
- **`/api/uploads` is an unauthenticated write-to-disk endpoint.** Content-type validated, 8MB per
  file, random filenames, 507 past 500MB. That bounds the damage; it does not close the hole.
- **No true sandboxing of generated code.** A bundle's *tests* now run in a killable child
  with a scrubbed environment, which is what makes a browser-triggered generation safe from a
  `while (true)`. A goof running for real still runs in the runtime's process, and neither case
  is confined by anything but the lint bans. Explicitly out of MVP scope; the capability-passing
  contract is what keeps it a swap rather than a rewrite.

## Next, in dependency order

1. **Triage**, in front of the describe screen. It is the only thing that makes a refusal cheap:
   without it "we can't build that" arrives as four paid rounds and a failure. Chat Pick is the
   argument — two of its three defects are decisions nobody was asked about.
2. **Scenarios** — generate about five, let the streamer approve or edit, and store them.
   The gate that catches a misread description before code exists to freeze the misreading.
3. **The request log.** Every description with its verdict and outcome. The only thing that will
   ever say whether a prompt change helped.
4. **Escalation UI**, so a non-converging generation restates its failing scenario instead of
   showing validation problems to someone who cannot act on them.

Still open, unchanged: `docker compose build` has never run. The Twitch write path is unexercised.
