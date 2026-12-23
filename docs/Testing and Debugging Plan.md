# Testing and debugging roadmap

Use [Goofs QA](../.opencode/skills/goofs-qa/SKILL.md) for reproduction and
[Goofs Dev](../.opencode/skills/goofs-dev/SKILL.md) for tooling. Verify available commands in
[the CLI](../scripts/debug.mjs) and diagnostic retention in [the writer](../apps/diagnostics.rs).
Retire each target below when an executable scenario proves it.

## Goof upgrades

Run `node e2e/run.mjs curated-refresh` for [saved runs across bundle changes](../e2e/flows/curated-refresh.mjs)
and `node e2e/run.mjs goofs-sharing` for [package and state boundaries](../e2e/flows/goofs-sharing.mjs).
Use the explicit refresh path in the first flow only with disposable copies.
Trace [source validation](../apps/desktop/src/goofs/manifest.rs), [import](../apps/desktop/src/goofs/package.rs),
[readiness](../apps/desktop/src/goofs/service.rs) and [start](../apps/desktop/src/instances.rs).

Before declaring a stable API, freeze a release-built package and a synthetic stopped run
per supported generation. Exercise them under the candidate app with the original scenarios,
settings and media. Compare observable effects, panel, overlay and resumed state. Keep those
fixtures independent of the candidate compiler. Exercise declined upgrades, interrupted
activation, permission changes and rollback against the [release policy](Product%20Principles.md#updating-the-app-and-updating-a-goof).

## Desktop languages

Start with the [shared Russian terms](../apps/desktop/src/rune_ui/locales/ru/common.json)
and [language registry](../apps/desktop/src/rune_ui/i18n.rs). Run
`node scripts/guardrails/locales.mjs` for catalog checks and
`node e2e/run.mjs rune-ui` for switching languages and searching commands.

## Offline QA

Extend the [case runner](../scripts/debug/qa/run.mjs) and [launcher](../e2e/lib/desktop.mjs).
Distinguish blocked external access from measured attempts. Instrument attempted provider and
integration calls separately from successful effects. Exercise exhausted scripts, unavailable
fakes and interrupted cleanup. Require a bounded failure and unchanged input files.
Keep replay inputs private. Redact reports and inspect images separately before sharing.

Check Live → private rehearsal separately from model recordings. Run
[Tomato Studio](../e2e/flows/tomato-studio.mjs) for reward identity, viewer roles, ignored inputs
and independent progress. Run [Rune UI](../e2e/flows/rune-ui.mjs) for a hidden trigger with
stream stop armed; verify the simulated result and the untouched Live arm.

### Configurable behavior

Use [Tomato Throw](../e2e/flows/tomato-studio.mjs) for [configuration](Product%20Principles.md#configuration-is-a-public-interface).
Check the result in state and on the overlay. Exercise two triggers for the same action, invalid
values, cooldown boundaries, private/live isolation and fresh start versus resume. Pair it with a
direct event consumer in [rehearsal](../e2e/flows/rehearsal.mjs) to catch accidental interception.

### Q2. Reconstruct a job

- Extend [revision reconstruction](../e2e/flows/qa-revision.mjs) to parameter edits, multiple
  revisions and repairs that overwrite the same file. Require evidence for each intermediate
  write. Keep [candidate validation](../scripts/debug/creation.mjs) separate from reconstruction.
- Compare running behavior beyond startup. Require explicit agreement to lower fidelity when
  [inspection](../scripts/debug/qa/inspect.mjs) finds missing evidence.

### Q3. Record and replay with consent

- Start with supervised synthetic cases. Obtain consent before capture. Bound size, turns and
  retention; support inspection, expiry and deletion. Keep recordings outside diagnostics,
  reports, packages and version control. Review privacy before recording real jobs.
- Match each turn by stage, order, request fingerprint, route, schema and arguments. Preserve
  base and edit digests, response order, tool-result digests and deterministic time/ID mappings.
  Replay model responses only; recompute tool results, verification and UI locally.
- Round-trip a creation, revision and repair. Tamper, reorder, truncate and expire recordings.
  Stop at the first discrepancy, including unused turns, with zero fallback to a provider.

### Q4. Capture what the streamer and audience actually see

- Follow the [phrase revision](../scripts/debug/qa/phrase.mjs) in one running session. Match
  each capture to the job, instance and screen. Require stable layout and a unique run marker.
  Label verifier previews separately. Mark unavailable frames explicitly.
- Capture proposal, delivery, failed build and manual review at 1280×800 and 900×700. Pair
  screenshots with semantic and accessibility evidence. Check clipping and repeated prompts.
- Attach the browser before chat. Check readiness, transparency, bounds, console errors and
  visible countdown values from idle through expiry. Distinguish simulated deadlines from
  autonomous host wakeups. Keep original alpha and retain blank frames with errors.
- Compare matching checkpoints and inspect the first difference with neighboring frames.
  Report the observed defect, user consequence and reproduction step. Reserve timing and
  taste judgments for the streamer.

### Generation measurements

Run `node e2e/run.mjs creation-flow` for interruption and recovery, then
`node e2e/run.mjs debug-tooling` for [offline comparisons](../scripts/debug/creation.mjs).
Use `processingMs` for the one-minute target. Treat incomplete worker intervals as unknown;
stage durations include waits. Check invalid, absent and measured-zero cache reports separately.

### Q5. Compare models only with explicit authorization

- Obtain approval for cases, run count, spend ceiling and expiry. Enforce pricing and remaining
  budget at the gateway before every attempt, including retries. Block on missing enforcement.
  Prove budget exhaustion and telemetry gaps with synthetic data before spending.
- Keep integrations fake, credentials server-side and speech separate. Hold base, prompts,
  environment and checks fixed. Compare [benchmark outcomes](Product%20Principles.md#future-model-benchmark)
  over all attempts, including failures and repairs. Report prompt growth by section.
- Reconcile charges by request ID. Report cache coverage separately from weighted hits over
  eligible reported input. Mark missing denominators or charges unknown. Separate estimates
  from recorded charges and offline regressions from real model quality.

## Verification targets

- **Native tool recovery:** extend [agent-codemode](../e2e/flows/agent-codemode.mjs) beyond seeded
  checkpoints. Interrupt a synthetic multi-call build before and after each persisted step.
  On restart, match results to calls by ID and stop for reconciliation when an effect is uncertain.
- **Reasoning modes:** keep DeepSeek-Flash reasoning disabled until synthetic tests prove that
  provider-required continuation data survives the gateway, checkpoints and restart while
  staying private to the conversation. Compare modes only in an authorized model trial.
- **Overlay isolation:** test untrusted views assuming the OBS browser process runs without an OS
  sandbox. Target OBS 33+ with WebGL2 in a browser source, including configurations without WebGPU.
- **Managed streaming:** verify usage settlement and cancellation on partial responses before
  enabling streamed model output.
- **Runner:** verify cancellation during CPU work and pending effects, compiler parity and useful
  source locations. Exercise slow effects alongside chat, controls and timers. Include a 24-hour
  soak with memory, queue and log pressure, deterministic replay and recovery of pending calls.
- **Deferred graphics benchmarks:** measure real OBS recording at 1080p60 across supported systems.
  Targets: 100k visual sprites on integrated graphics, 300k–500k on discrete, p95 overlay ≤8 ms
  (scene ≤5 ms), ≤150 MB per browser source, startup <300 ms after page load. Check quality fallback
  and context loss. Measure interactive logic separately by tick latency, transfer cost and recovery.

## Release readiness

- Use [quick checks](../scripts/check.mjs) on pull requests. Check the full Rust and Windows
  jobs on `master` after merging.
- Run the full suite with `pnpm e2e` or select **Run the full end-to-end suite** under
  [check → Run workflow](../.github/workflows/check.yml) before a release.
- Run [cross-os.yml](../.github/workflows/cross-os.yml) for the Windows x64 portable build.
  Check the [packaged startup smoke](../e2e/windows-package.mjs), then extract the artifact on a
  clean Windows machine and rehearse Tomato Throw. Verify OBS and Twitch separately.
- Restore Linux and macOS package checks before external testing on those platforms.
  Verify artifact digests before signing and publishing. Rehearse a staged release and rollback
  with limited publishing permissions.
- At release hardening, schedule the long runner soak in [nightly.yml](../.github/workflows/nightly.yml).

## Development iteration baseline

Compare [launcher](../scripts/launch-desktop.sh) and [native window](../apps/desktop/src/rune_ui/launch.rs)
events by `runId` in `$XDG_STATE_HOME/goofs-factory-iterations.jsonl` (default: `~/.local/state`).
Use [desktop-launcher](../e2e/flows/desktop-launcher.mjs) for stage boundaries. Compare like events
across stacks; keep reopens, failed builds and missing presentation timestamps separate.

## Deferred tooling

- Seeded fixture worlds, reusable UI stories, semantic input and before/after comparisons.
- Bounded desktop traces, browser diagnostics and sanitized network recordings with strict
  ordering and unused-interaction checks.
- Overlay audio capture and mixing tests for overlap, ducking, fades, cancellation and leaks.
- Authenticated inspection and sanitized fixture export if a separate background service lands.
- Profile staging, builds, browser startup and actions before optimizing test speed. Compare
  wall time and peak memory while preserving coverage and per-flow isolation.
