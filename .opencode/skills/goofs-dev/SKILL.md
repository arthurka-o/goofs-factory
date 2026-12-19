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

- `pnpm debug status [--profile DIR]` prints redacted service status: profile, port, version, instances, health and log path.
- `pnpm debug rpc <method> [--params JSON] [--profile new|copy|DIR] [--keep]` launches a test desktop and calls one method, or reads JSON request lines from stdin.
- `pnpm debug ui --script <name>` runs a scenario from `scripts/debug/scenarios/`; `--profile new|copy|DIR` and `--keep` apply.
- `pnpm debug validate --source DIR` copies a goof source into a temp profile, runs `goofs.validate`, prints failures and exits nonzero when invalid.
- `pnpm debug overlay --instance ID` opens an overlay with Playwright. Use `--live` for the running profile; otherwise pass `--goof ID` and optional `--source DIR` to launch a temp profile. `--eval EXPR`, `--screenshot PATH` and `--audio` capture diagnostics.
- `pnpm debug audio --file PATH` reports WAV format, duration, RMS, peak and silence; `--expect-silent` and `--expect-non-silent` assert.
- `pnpm debug live-smoke --instance ID [--send-chat TEXT]` attaches the overlay page and socket on the live profile, observes state and audio, decodes the WAV clip and reports health. `--scenario live-tts-chat` loads the committed live expectations; `--wav PATH` saves the clip.

## Scenarios

A scenario is JSON with `name`, optional `profile`, `timeoutMs`, `env`, `fixtures` and `actions`. `fixtures.creation` and `fixtures.agent` copy scripted model JSON into the temp profile and set `GOOFS_TEST_CREATION_SCRIPT` and `GOOFS_TEST_AGENT_SCRIPT`.

Actions are `rpc`, `click`, `key`, `setInput`, `resize`, `waitFor`, `let` and `read`. `waitFor.expect` matches object subsets; an array expectation matches when every expected entry matches some actual entry. `let` captures a snapshot value (`path`, optional `where` and `field`) and later strings substitute it as `${name}`. Add new scenarios and their fixtures to `scripts/debug/scenarios/`.

## Live safety

- The live profile is read-only: `status`, `overlay --live` and `live-smoke` read `service.json`; launch commands refuse the live profile directory. Use `--profile copy` or a separate directory instead.
- `--send-chat TEXT` is the only path that posts to Twitch; no scenario or default action posts chat.
- Never print capabilities, install keys, tokens, prompts or TTS/chat text. Run output through `scripts/debug/redact.mjs` (`redactText`, `redactValue`, `redactEnv`) when adding tools.
- Temp profiles are removed unless `--keep` is passed; do not commit kept profiles or WAV captures.
- Test tooling stays behind Cargo features; `e2e/flows/security-guardrails.mjs` asserts release builds reject test flags.

## Failures and reports

Commands print JSON. UI failures add a structured `state` on stderr with screen, focus, palette, toast, pending/confirm, creation jobs and instance state. Overlay and live reports include health, console/page errors, audio events/calls, scene summary and state changes. Include the JSON report in bug/report text after checking it is redacted.

When a failure is understood, turn it into a committed scenario or an `e2e/` assertion so the next session reuses it.

## Documentation and comments

Durable decisions go in an allowlisted file in `scripts/guardrails/docs.mjs`; an unlisted markdown file fails `pnpm check`. Source files and generated contracts are the truth for APIs, schemas and routes. Code comments are at most two lines and 200 characters and state only a reason, constraint or trap. Run `pnpm check` and the affected `pnpm e2e <flow>` before committing.
