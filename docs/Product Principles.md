# Product principles

Goofs Factory should let a Twitch streamer turn an idea into a working stream segment on
their own computer, without writing code or assembling a toolkit. Use the [Goof Catalog](Goof%20Catalog.md)
for inspiration. Help streamers create original bits with their own assets and branding.

## What the streamer approves

- Explain what viewers will see and what the goof will do in plain language. Offer the closest
  feasible alternative when a request exceeds the available capabilities.
- Let the streamer try the idea with simulated chat before going live. Keep approval of behavior,
  permission to act and arming a live action separate.
- On revision, use the approved behavior, tests and installed source as the starting point.
  Preserve unchanged behavior. Let the streamer change the goal while keeping the builder
  accountable to independent checks.
- Prefer a browser source for audience graphics. Request OBS control only for actions that
  need to change OBS itself.

## Visual direction

Use OpenCode as inspiration for desktop chrome. Keep shared foundations consistent across
[desktop](../apps/desktop/src/rune_ui/theme.rs) and [overlay](../packages/overlay-primitives/src/tokens.ts)
while letting each goof choose its own visual style.

## Ownership

Streamers should be able to inspect prompts, personalize their workspace and share or remix
goofs. Preserve local edits across app and library updates. Managed service value comes from
convenience, billing and curation. Keep Managed vendor credentials on the server.

## Future work

These are product goals, not a feature list. Prioritize reliable creation and runtime behavior
before a broad visual polish pass. Remove delivered work from this section as scenarios cover it.

### Participation and rehearsal

- When participation is unspecified, let the streamer choose the trigger before building.
  Show the proposed rule, a literal example and the expected result in behavior review.
  Carry that same guidance into [Studio](../apps/desktop/src/rune_ui/screens/studio.rs)
  with connection status and a copyable line for viewers. Keep it current across revisions.
- Give each goof a private rehearsal with its real controls and overlay, named simulated
  viewers and a one-click example. Show what happened, including why an input was ignored.
  Let the streamer reset, play or step through verified scenarios and add background chatter.
- Isolate rehearsal state, events and outputs per session. Simulate external actions and
  paid calls. Keep live overlays, permissions, arming and running instances untouched.
  Start live explicitly with fresh state.

### Creative conversation

Help the streamer find the idea before proposing behavior. A fair game, an absurd bit and a useful
stream tool are equally valid. Follow their intent: stream tiles replacing each other until the
picture is chaos can be the entire joke. Add health or scoring when the streamer wants a game.

For a rough idea, offer a couple of concrete directions and build on the reaction. For a precise
request, go straight to behavior review. Give the affordable Managed model a few relevant examples,
the streamer's choices and available capabilities.

### Audience and load

Ask two optional first-launch questions: typical concurrent viewers and how fast chat moves.
Accept rough ranges or “not sure”. Start with small-stream defaults and count every eligible
message when feasible. Use official Twitch data and opt-in local aggregates for refinement.
Let streamers inspect, override or disable the context. Keep counts rather than message bodies.

Use chat rate and bursts to suggest participation rules. Get approval for changes to the odds,
including adaptive sampling during raids. Test quiet chat, a sudden spike and recovery across
multiple running goofs. Protect the streaming PC with host-enforced CPU, memory, rendering,
queue and outbound-call budgets. Keep emergency controls responsive and report dropped work.

Treat overlapping clips as a creative choice. Explore a per-goof overlap setting with a preview
and immediate mute. Bound simultaneous playback and mixed output across all goofs, so a deliberate
cacophony stays playable without leaving a backlog after the joke ends.

### Streamer assets

Let streamers name, preview and reuse local assets. Show affected goofs before deletion.
Give each goof access to the selected assets. Test a streamer-supplied portrait split at the mouth
for speech and streamer-positioned HUD images whose visibility changes on a timer.

### Generation and measurement

Target under 60 seconds of processing per request, excluding time waiting for the streamer.
Let generation continue across navigation and window closure, with a way to reopen and an
explicit Quit. Consider a separate service later. Verify interruption recovery separately.

Measure prompt growth, tool output, cache coverage and hits, stage latency and cost before
changing context retention. Compare trimming superseded tool exchanges against keeping a stable
cached prefix. Preserve approved behavior, current artifacts and unresolved failures.

Test a token budget for revision history against the current [history selection](../apps/desktop/src/creation/service.rs).
Keep the full transcript. After a restart, resolve references to older requests within the same
goof and distinguish suggestions and failed edits from installed changes.

### Talking characters

Give each character a bounded memory and let the streamer cancel a turn. Let a goof tell when
the overlay finishes, skips or fails to play a line, so the next speaker can react to what
viewers actually heard. Test overlapping lines with separate clip IDs.

### Future model benchmark

Build reusable scenarios first. Give each model the same initial request, then separate follow-up
edits against its own result. Recheck unchanged behavior after every edit. Vary audience size,
include reversals and distinguish unsupported capabilities from model failures.

Compare frontier and open-source models with the harness held fixed, then vary the harness
separately. Track first-pass success, regressions, recovery, time, tokens and cost per successful
result. Separate estimates from recorded charges and creative judgment from executable checks.
See [Testing and Debugging Plan](Testing%20and%20Debugging%20Plan.md#offline-qa)
for the path from offline cases to opt-in model trials.
