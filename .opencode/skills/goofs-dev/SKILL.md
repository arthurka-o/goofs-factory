---
name: goofs-dev
description: Use when debugging, driving, validating, or live-smoking Goofs Factory - the pnpm debug commands, committed scenarios, and the rule for keeping reusable debug tools in scripts/debug.
---

# Goofs Factory development tools

Start here before writing a debug script. `pnpm debug` wraps `e2e/lib` and the test RPC in `scripts/debug/`; committed scenarios live in `scripts/debug/scenarios/`.

## Pick the surface

- A behaviour that must stay fixed goes in an `e2e/flows/` flow; run it with `pnpm e2e <flow>`. Repository unit tests are forbidden.
- One-off inspection, driving, validation, overlay, audio, or live smoke uses `pnpm debug`. Run `node scripts/debug.mjs --help` for the command list.
- Reusable debug logic is promoted into `scripts/debug/` or a committed scenario before the session ends. Temporary scripts under `/tmp` are not a deliverable.

## Commands

- `pnpm debug bench run scripts/debug/scenarios/bench.json --out DIR` starts an offline experiment in a new private directory on Linux. Try `bench-plan.json` for scripted planning. Keep inputs synthetic and store runs outside the checkout.
- `pnpm debug bench replay DIR --out NEW_DIR` repeats simulations with the original inputs and seeds. `bench resume DIR` runs only unstarted trials. Supply `--source DIR` each time for a local goof.
- Use `e2e/flows/bench.mjs::scriptedDelivery` to test an approved build. Review the saved turn’s `plan` before copying it into `build.approve`. Pass chat roles as `badges` so Live and the probe derive the same flags.
- Check each saved turn in a planning case. Set `input.language` to `en` or `ru` and use `{"narrow":true}` only when the streamer accepts a proposed alternative. See `e2e/flows/bench.mjs::planningChoices`.
- For runtime comparisons, add an arm with `"liveWorkers": true` for Live's default event loops or `"clockOriginMs": 1700000000000` for an epoch clock. Step times stay relative. Both use a simulated host; check Studio and viewer output separately.
- For a panel text field, click the textbox, send `ui.key` with `{"key":"text:d4"}`, then click its Set button. See `e2e/flows/panel-composition.mjs` for a check against the actual control value.
- `pnpm debug bench report DIR [--against BASELINE_DIR] [--rescore SUITE.json]` checks records offline. Compare equal suites or change only `expect` to regrade. Use `scripts/debug/bench/ledger.mjs` for custom drivers and `e2e/flows/bench.mjs` for examples.
- `pnpm debug status [--profile DIR]` prints redacted service status: profile, port, version, instances, health and log path.
- `pnpm debug rpc <method> [--params JSON] [--profile new|copy|DIR] [--keep]` launches a test desktop and calls one method, or reads JSON request lines from stdin.
- `pnpm debug ui --script <name>` runs a scenario from `scripts/debug/scenarios/`; `--profile new|copy|DIR`, `--keep` and `--timeout MS` apply. A scenario with `"network": true` also needs `--allow-network`.
- `pnpm debug shot --preset NAME[,NAME]` captures committed Rune screenshots from `scripts/debug/scenarios/shot-presets.json` (dashboard, library, studio, creation-review, settings-*). `--profile new|copy|DIR`, `--out DIR`, `--size WxH` and `--keep` apply.
- `pnpm debug validate --source DIR` copies a goof source into a temp profile, runs `goofs.validate`, prints failures and exits nonzero when invalid.
- `pnpm debug create --prompt TEXT` runs scripted creation to delivery; `--scenario creation-real --real-model` opts into a real BYOK vendor call and needs `LLM_API_KEY`; `--managed --profile copy` opts into the signed-in managed account from a copied profile.
- `pnpm debug creation list [--profile DIR] [--limit N]` lists recent creation jobs with stage, elapsed time, candidate/session ids and error.
- `pnpm debug diagnostics [JOB_ID|latest] [--profile DIR] [--server-dir DIR]` follows recent local metadata across the desktop and managed gateway. Use it with `creation show` for model, tool and checker failures. See `apps/diagnostics.rs` for retention and capture controls.
- `pnpm debug creation show [JOB_ID|latest] [--profile DIR] [--trace]` diagnoses a creation job: error, verifier rounds and failures, stage durations, model calls by stage/model with tokens and duration, tool calls, budgets, event timeline; `--trace` adds the agent model/tool step rows. Use it first when a goof failed to create. Test RPC exposes the same jobs through `creation.trace`.
- `pnpm debug creation replay [JOB_ID|latest] [--profile DIR] [--keep]` copies the profile, re-runs `goofs.validateCandidate` on the saved candidate and prints the exact compact report the builder agent sees.
- `pnpm debug tts` reports the local TTS catalog; `--model ID --speak TEXT` synthesizes and decodes WAV; `--scenario tts-download` or `--download` opts into a real model download and reports progress samples; `--wav PATH` saves the clip.
- `pnpm debug overlay --instance ID` opens an overlay with Playwright. Use `--live` for the running profile; otherwise pass `--goof ID` and optional `--source DIR` to launch a temp profile. `--eval EXPR`, `--screenshot PATH` and `--audio` capture diagnostics; the report includes boot config summary, console/page errors, request failures, asset responses, scene summaries and audio state.
- `pnpm debug audio --file PATH` reports WAV format, duration, RMS, peak, clipping, chunk list and silence; options assert silence, clipping, channels, rate and format.
- `pnpm debug live-smoke --instance ID [--send-chat TEXT]` attaches the overlay page and socket on the live profile, observes state and audio, decodes the WAV clip and reports diagnostics. `--scenario live-tts-chat`, `live-obs-event`, `live-twitch-event` and `live-scene-health` load committed expectations; `--wav PATH` saves the clip.
- `pnpm debug packaged-smoke (--bin PATH | --app PATH)` starts a release or packaged binary with a throwaway HOME, checks health, graceful SIGTERM shutdown and release test-flag rejection.

## Scenarios

A scenario is JSON with `name`, optional `profile`, `timeoutMs`, `env`, `fixtures` and `actions`. `fixtures.creation` and `fixtures.agent` copy scripted model JSON into the temp profile and set `GOOFS_TEST_CREATION_SCRIPT` and `GOOFS_TEST_AGENT_SCRIPT`.

Actions are `rpc`, `click`, `key`, `setInput`, `resize`, `waitFor`, `let` and `read`. `click` targets text/label by default, or stable selectors `role:<role>[:<name>]`, `key:<key>`, `testid:<id>` and `path:<path>`. `waitFor` accepts `expect` (subset matching; array expectations match when every entry matches some actual entry), `notExpect`, `textsInclude`, `textsExclude`, `element`/`elementsAbsent` against the structured `elements` rows, and `a11yClean`. `ui.snapshot` keeps its existing fields and adds `elements` (key, path, role, testId, name, text, rect, focus/disabled state) and `a11y`. `let` captures a snapshot value (`path`, optional `where` and `field`) and later strings substitute it as `${name}`. Add new scenarios and their fixtures to `scripts/debug/scenarios/`.

## Live safety

- The live profile is read-only: `status`, `overlay --live` and `live-smoke` read `service.json`; launch commands refuse the live profile directory. Use `--profile copy` or a separate directory instead.
- `--send-chat TEXT` is the only path that posts to Twitch; no scenario or default action posts chat.
- Never print capabilities, install keys, tokens, prompts or TTS/chat text. Run output through `scripts/debug/redact.mjs` (`redactText`, `redactValue`, `redactEnv`) when adding tools.
- Temp profiles are removed unless `--keep` is passed; do not commit kept profiles or WAV captures.
- Test tooling stays behind Cargo features; `e2e/flows/security-guardrails.mjs` asserts release builds reject test flags.

## Failures and reports

Commands print JSON. UI failures add a structured `state` on stderr with screen, focus, palette, toast, pending/confirm, creation jobs, instance state, element rows and a11y issues. Overlay and live reports include boot config summary, health, console/page errors, request failures, asset responses, audio state/events/calls, scene summaries and state changes. Include the JSON report in bug/report text after checking it is redacted.

When a failure is understood, turn it into a committed scenario or an `e2e/` assertion so the next session reuses it.

## Documentation and comments

Durable decisions go in an allowlisted file in `scripts/guardrails/docs.mjs`; an unlisted markdown file fails `pnpm check`. Source files and generated contracts are the truth for APIs, schemas and routes. Code comments are at most two lines and 200 characters and state only a reason, constraint or trap. Run `pnpm check` and the affected `pnpm e2e <flow>` before committing.
