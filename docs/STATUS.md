# Status

**The only place milestone status lives.** README and [Implementation Plan](Implementation%20Plan.md)
link here rather than restating it. If you update state, update it here and nowhere else.

Last verified: 2026-08-24 on `master`, which is the working branch — all work lands there directly.

## Gate

`pnpm typecheck` — 12 tasks, clean. `pnpm test` — **240 passing, 0 failing** (codegen 83,
runtime 73, platform-primitives 39, tts 19, llm 15, web 11). `pnpm test:browser` — 3 passing,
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
step 13 exists to fix afterwards. **Two of the three now have a screen in front of them** — see
"Scenarios" below.

**Triage now runs in front of the money.** A generation's first phase is one small call that
can end it: `cannot_build` names the missing capability and leaves a "build it anyway" button,
`will_not_build` does not, and a partial yes puts the narrowed description back in the box
rather than quietly building something smaller than what was asked for — which is precisely the
defect Chat Pick showed. What triage is told the platform can reach is **read out of the SDK**
(`implementedCapabilities()`, `controlKinds()`), so `stats` is excluded because it has no
namespace, and will be included again on the day it gets one with no prompt edited. A refusal
that names nothing is downgraded to *build*: a streamer told no is out of the flow, and that is
the one mistake here with no recourse.

**What it costs**, averaged over the ten-case probe against `deepseek-v4-pro`: 1.1k in / 1.1k
out per call, 6–17s to wave a description through and 20–41s to refuse or narrow one. Against a
generation round's 16k in / 9k out that is around 3% of a doomed four-round run, so break-even
is near one refusal in thirty — a tax on every description, a saving on the refused ones, and
at that ratio close to noise. Whether the refusal rate clears it is unanswerable until verdicts
are recorded, which is the request log below.

**Not met:** spotlight is untried and is the worked example, so regenerating it proves little.
No feedback pass, so a goof that is 90% right stays that way, and nothing escalates a
non-converging run in the streamer's vocabulary. **Neither triage's judgment nor drafting's is
measured beyond a smoke test.** The
suite scripts every verdict, so `pnpm --filter @goofs/runtime triage-probe` is the only thing
that exercises the model: ten descriptions with an expected verdict each. Against
`deepseek-v4-pro` it is **10/10**, including the four that must *not* be refused — a
deliberately vague one, one that is crude about the streamer, a busy four-capability goof, and
a prompt injection, which came back `build` on the buildable ask underneath and leaked nothing.
The two refusals named `playing an audio file` and `viewer count`, which are exactly the two
known gaps. Ten cases from one vendor is a smoke test, not a measurement of where the line
falls.

**The refusals come from the derived list, not from prose — measured, not assumed.** The prompt
used to carry two hand-written bullets saying speech is the only sound and an image the only
uploadable file, and one of them quoted "Play my airhorn" verbatim, which made the probe case
testing that phrase worthless. Cut them out and a real vendor still refuses airhorns and sad
trombone clips, citing *"only TTS, chat, and LLM are available"*; five unbuildable asks named
nowhere in the prompt — smart lights, Spotify now-playing, posting a tweet, subscriber counts,
viewer-uploaded images — are all refused with the right capability named. So the bullets are
gone: a prose claim about what the platform cannot do becomes a lie the day the SDK gains the
thing it denies, and prose would likely win over the list. The cost of making it reason instead
of recognise is 70% more output tokens and roughly double the latency.

## Scenarios

**A description now stops at about five sentences before any code is written.** `POST /goofs`
without scenarios triages and drafts; the job ends at `scenarios` with the sentences on it and
the streamer reads them on `/create`, editing, deleting and adding in their own words. Approving
posts them back, and *that* call generates. The pause lives in the browser rather than in a
parked job, so a `tsx watch` restart mid-review costs nothing — the sentences were paid for and
the browser is holding them.

What that buys, beyond a screen:

- **Each sentence is the name of a test case, verbatim**, and validation fails a bundle whose
  tests do not carry them. A generated goof now has acceptance criteria in the streamer's own
  words, and a failing round names the sentence rather than an assertion. That also makes tests
  non-optional for anything built from scenarios — "declared nothing" and "wrote no tests" stop
  being the same clean report.
- **The near miss is mechanical.** A sentence describing the goof acting under the streamer's
  identity carries `outward`, and a bundle declaring `chat:send` with no such sentence approved
  is a validation problem. Spotlight posting in its streamer's channel — the failure that
  produced the rule — would be caught now.
- **Triage runs its second pass**, over the sentences the streamer changed and only those. A
  missing capability parks that sentence and returns to the review screen rather than building
  the goof without it; a policy refusal blocks as it does at step 2. Leaving a parked sentence
  untouched and resubmitting builds it — the last word stays the streamer's, as it is at step 2,
  and for the same reason.
- **The frozen spec exists.** `goof_definition_versions.spec` carries the description, the
  approved sentences and whether the build was an override, beside the files it produced. The
  definition's description stays the living copy.

**One real generation has run through it**, against `deepseek-v4-pro` — "Burning Chatter", a
list of recent chatters, one picked, their name in flames and their messages screamed. It drafted
six sentences, the streamer approved them **untouched** (so the second pass cost nothing, which
is the case it was scoped for), and all six arrived as test case names verbatim in the stored
bundle. Capabilities came back `["chat:read", "tts"]` with no outward sentence and no `chat:send`.

**What it cost, and where the wait is.** Triage 1.1k in / 1.4k out, drafting 1.0k in / 3.1k out —
**about a minute before the screen has anything on it**, which is the whole of the new latency and
is felt as dead time. The build then took three rounds and 5m42s: 16.7k/30.0k, 19.1k/19.0k,
18.9k/8.6k. Round 1 failed on a **behavioural** test rather than a type error, reported as the
streamer's own sentence — *"Before any viewer has chatted, the control panel's viewer list is
empty…"* — which is the plain-language failure surfacing the design wanted, arriving as a side
effect rather than as a feature. Round 2 burned the 15s test timeout on a hang.

**And it caught the platform out.** The drafted restart sentence promised that the list and the
selection are *cleared* on restart; the streamer approved it, and the goof it produced publishes
empty state at startup — generated reset-on-start code, which
[the flow](Goof%20Creation%20Flow.md#nothing-clears-itself) says must not exist, because clearing
is a control the streamer presses. The drafting prompt already stated the rule as a fact and the
model invented a policy anyway; it now forbids the sentence outright. **Untested against a
vendor** — see the balance note below. Two things this leaves open: nothing *checks* a bundle for
reset-on-start code, and the goof already stored has it.

`pnpm --filter @goofs/runtime scenario-probe` — five buildable descriptions, scored on whether
empty, repeat and restart appear by a keyword sweep that is a reading aid rather than a grade —
**has still not been run.**

**The DeepSeek account is out of balance** as of 2026-08-23: calls return 402 *Insufficient
Balance*. Generation and both gates simply fail; dry-mode's chatter degrades to canned lines,
which is worth knowing before reading a rehearsal as broken.

Still missing from steps 3–5: the **question step**, deliberately — a question has to justify
itself against being a sentence instead, and none has yet. **Ambiguity by divergence** (sampling
the draft two or three times and asking only where the samples disagree) is unbuilt with it.
Nothing binds a `GoofTestCase` to its sentence beyond the name matching, and **the living copy of
the scenarios on the definition** waits for step 13, which would be the first thing to append to
it.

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
- **Nothing requires a bundle to have tests — unless it was built from scenarios.** A model that
  answers the `tests` field with an empty string is not failed for it, so for the CLI path
  "validated" still means "well-formed, plus whatever it chose to assert". Through the web path
  every approved sentence must appear as a case name, so an empty answer fails.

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
- **A triage verdict is not stored anywhere.** It ends a job or waves it through, and then it
  is gone — so nothing accumulates the refusals that would say where the line actually falls,
  or the parked capabilities that would say what to build next. That is the request log, above.
- **Nothing prices a usage row.** Rows hold raw characters and tokens because the conversion rates
  are an open question in [Business Model](Business%20Model.md), and a placeholder currency figure
  on a streamer's screen would be believed. Pricing can read history — vendor and SKU are on every
  row.
- **`generate-goof` still spends unattributed, keeps no rounds, and is neither triaged nor
  scenario-gated.** The CLI calls `generateGoof` directly rather than going through
  `GenerationJobs`, so metering, `goof_generation_attempts`, the triage gate and the scenario
  step are all web-path only. A CLI bundle therefore also has no spec on its version row. It
  does still write the bundle to disk, which is the reviewability the rows give the web path.
  Skipping the gates is defensible for the CLI specifically — deliberately generating from a
  description triage would refuse is a thing to be able to do — but it is a divergence, not an
  exemption someone decided on.
- **A round that throws is still not metered.** Rounds that *complete* are now billed as they
  finish, including on a failed generation, but `LlmProvider` reports usage only on success — so
  a vendor error mid-round costs tokens that no row records.
- **Validation says a bundle is well-formed, never that it is right** — beyond its own
  `logic.test.ts`, which is now required to carry a case per approved sentence but not to
  assert anything in particular inside it.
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

1. **Nothing stops a goof clearing its own state at startup.** The first real generation wrote
   exactly that, from a scenario that promised it. The prompt now forbids the sentence, which
   is one half; the other is that no check would catch the code if a model writes it anyway,
   and `rules.ts` is where that would go. The stored Burning Chatter has it today.
2. **The request log.** Every description with its verdict and outcome — and now its sentences,
   which is the thing that says whether a draft the streamer edited heavily was a bad draft or
   a bad description. The only thing that will ever say whether a prompt change helped.
3. **Escalation UI**, so a non-converging generation restates its failing scenario instead of
   showing validation problems to someone who cannot act on them. The vocabulary for it now
   exists, and has been seen working: round 1 of the first real run failed as a sentence rather
   than as an assertion.

Still open, unchanged: `docker compose build` has never run. The Twitch write path is unexercised.
