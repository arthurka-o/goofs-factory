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

## Updating the app and updating a goof

Treat these as separate decisions. Keep an installed goof and its saved runs on the
streamer's chosen source when the app or example catalog changes. Offer a goof revision
separately, with private rehearsal before switching.

The [Goof API](../packages/protocol/src/metadata.ts) is experimental during stealth.
Declare stability explicitly before promising support. Version the contract that goofs
observe, independently of app releases and individual goof revisions: events, logic and
effects, controls, rendering, state and permissions. Prefer additive changes and small
adapters within a supported generation. Keep the current host permission gate authoritative.

**Public release target:** check the library before a breaking upgrade. Rebuild derived
files locally, then prefer deterministic migrations. Retiring an API in a major release
may require AI assistance. Show cost and ask first. Verify the proposed revision against
the original scenarios, review new permissions separately and retain the working version
until acceptance. Treat saved progress as a separate decision from source repair.

See [upgrade checks](Testing%20and%20Debugging%20Plan.md#goof-upgrades) for coverage and gaps.

## Configuration is a public interface

Let each goof expose only what the streamer should be able to change. A goof can have
zero settings, zero configurable triggers and zero manual actions, even when it runs continuously.

- **Settings** supply persistent defaults such as difficulty, assets and voices.
- **Actions** name things the goof can do. Give each parameter a useful default and safe bounds.
  In [Tomato Throw](../goofs/tomato-throw/), throwing two tomatoes is a count, not a new action.
- **Triggers** decide when to invoke an action. Let different triggers supply different values
  and let the streamer try each privately before going live.
- **Internal logic** owns gameplay, conditions, timing, direct event handling and rendering.
  Keep [generated logic](../packages/goof-sdk/src/logic.ts) free to implement the idea within
  host limits, including interactions that would be awkward to describe as a list of actions.

Let the builder propose the interface and Rune present it consistently. Edit values and bindings
locally. Use “Ask for a change” for new behavior. Keep the approved behavior, runtime grants and
one-shot arming independent. Pin choices to a run; restart private rehearsal on saved changes and apply edits to fresh Live starts.

Check the [trigger editor](../apps/desktop/src/rune_ui/screens/triggers.rs) against the
[contract flow](../e2e/flows/trigger-contract.mjs) and [Tomato Throw rehearsal](../e2e/flows/tomato-studio.mjs).

Start with fixed arguments. Treat event-derived values, dynamic targets, multiple effects and
shared conditions as future extensions. A working game or tool is the goal, not a programming editor.

## Visual direction

Use OpenCode as inspiration for desktop chrome. Keep shared foundations consistent across
[desktop](../apps/desktop/src/rune_ui/theme.rs) and [overlay](../packages/overlay-primitives/src/tokens.ts)
while letting each goof choose its own visual style.

## Ownership

Streamers should be able to inspect prompts, personalize their workspace and share or remix
goofs. Preserve local edits across app and library updates. Managed service value comes from
convenience, billing and curation. Keep Managed vendor credentials on the server.

## Studio verification and remaining work

Check [Studio](../apps/desktop/src/rune_ui/screens/studio.rs) in a disposable profile. Treat open
checks as goals and use the linked flows for current coverage. Keep per-goof spending UI out of scope.

Start with [Tomato Throw](../goofs/tomato-throw/) and run `node e2e/run.mjs tomato-studio`.
Compare the [declared action](../goofs/tomato-throw/controls.ts) with its [handler](../goofs/tomato-throw/logic.ts).
Follow [the Studio flow](../e2e/flows/tomato-studio.mjs) through independent counts for chat and
Channel Points, then compare the fresh Live copy and Resume. Check reward discovery and
renamed rewards against [fake Twitch](../e2e/flows/live-integrations.mjs). Keep reward
selection read-only and use the selected Twitch ID for redemptions.

At 900×700 and 1280×800, try both sidebar positions using the [shortcut](../apps/desktop/src/rune_ui/shortcuts.rs).
Open Chat Chaos Meter directly from Dashboard and use a control before opening Workbench.
Check [fallback controls](../apps/desktop/src/rune_ui/screens/rehearsal.rs) separately from
[compiled panels](../e2e/flows/panel-composition.mjs).

- [ ] **1. Qualify the embedded preview.** Keep the Linux trial opt-in. Use the same
  [private overlay](../apps/desktop/src/overlay.rs) for the embedded view and browser pop-out.
  Compare visual parity, startup, CPU, memory and input latency at idle, under motion and
  after closing. Review measurements before adding a bundled browser or frame copy.
  Start with a disposable Censor Bar Pile-Up copy before pressing Start. From one window,
  send `hello` → one bar, pause → no new bar, clear → transparent again. End rehearsal →
  preview revoked, renderer released, zero live instances. Use [the rehearsal flow](../e2e/flows/rehearsal.mjs)
  for repeatable isolation checks. Keep the pop-out fallback available.
  **Linux:** prefer native Wayland. Offer XWayland as an opt-in alternative after verifying
  focus, scaling and teardown on a real Wayland desktop.
  **Linux trial:** build the overlay and enable Cargo's `embedded-preview` feature.
  For the [development launcher](../scripts/launch-desktop.sh), supply `target/debug/goofs-preview`.
  With WPE WebKit 2.54 development files, run [build-preview.sh](../scripts/build-preview.sh)
  with the binary directory as its argument. Pass `--embedded-preview` to the AppImage packager.
  Trace [WebKit](../apps/desktop/native/preview.c) → [Rune NativeSurface](../apps/desktop/src/rune_ui/preview.rs).
  Compare independent presentation after [Rune #11379](https://github.com/anomalyco/rune/issues/11379).
  For resize and scale regressions, use [Chat Identity](../e2e/fixtures/chat-identity) at 1× and 2×.
  Check buffer dimensions against the physical preview area and send an example after resizing.
  Before enabling by default, repeat on supported GPUs and desktop sessions, including fractional
  scaling, repeated mounts, window closure and packaged fallback without WebKit.
- [x] **2. Reuse [Configure](../apps/desktop/src/rune_ui/screens/setup.rs) for onboarding and later edits.**
  Treat Rehearse and Live as modes. Prepare private practice on entry and preserve running sessions across tabs. Show running state,
  Twitch connectivity and OBS readiness independently. Keep Stop reachable while browsing;
  start live explicitly with fresh state. Reuse saved setup, discard rehearsal state.
  Keep revisions and version history accessible through Workbench.
- [x] **3. Share the controls.** Render the same [panel](../apps/desktop/src/rune_ui/panel_host.rs)
  against either a private session or a live instance. Test target isolation with both running.
  Give builders shared action templates for primary, secondary and destructive actions, with
  compact and tile layouts. Let goofs supply intent, label, icon or image and state. Let the
  host own styling, focus, disabled and pending feedback, and shortcut hints. Keep shortcuts
  stable across tabs and suspend them during typing and dialogs.
  Bind every action to its session or instance ID. Reject stale actions after switching
  targets. Verify that pressing Clear in rehearsal leaves a running copy and its arming intact.
  Run `node e2e/run.mjs panel-composition`. On desktop, Tab between the two image pads,
  activate each with Enter and confirm the same selection with the displayed shortcut.
- [x] **4. Rebuild Rehearse.** Put the audience preview beside scrolling chat with colored names,
  badges, a composer and adjustable chatter. Use “Try a situation” for playback and stepping.
  Keep preview, input and response visible together, with the shared controls below.
  Show simulated effects in plain language; give nonvisual goofs an activity feed as their stage.
  Exercise the [participation cases](#participation-and-rehearsal) with `node e2e/run.mjs rehearsal`.
  Use the Linux trial in step 1 for the inline preview; check the pop-out and activity feed separately.
  Exercise the [shared picker](../apps/desktop/src/rune_ui/placement.rs) on the simulated scene first.
  Verify whole-scene and source placement against [fake OBS](../e2e/flows/obs-placement.mjs).
- [x] **5. Finish Configure and Live.** In Configure, assign relevant settings, assets and voice roles
  before starting. Show viewer instructions, placement and actionable readiness checks.
  Show only relevant setup: a soundboard can run without Twitch, a nonvisual tool without OBS
  placement. In Live, keep OBS setup beside the controls and use explicit one-shot OBS arming.
  Default Live to Events only; All adds ordinary chat. Check manual controls, chat and Channel Points
  together in [Tomato Throw](../e2e/flows/tomato-studio.mjs).
  Show current inputs and decisions for automations. Expose relevant actions in the palette.
  Run `node e2e/run.mjs <flow>` for `studio-setup`, `rune-ui` and `live-integrations`.
  Check [media](../apps/desktop/src/instances/media.rs) and [voice assignments](../apps/desktop/src/instances/setup.rs)
  with the native file chooser and an installed voice. Verify the WAV at the overlay, separately
  from judging speech quality. Check removal against saved runs. In [Live activity](../apps/desktop/src/rune_ui/screens/studio_evidence.rs),
  check refused stream stops, trigger privacy and a clean slate on restart.
- [ ] **6. Prove a small panel language.** Start with the [composition flow](../e2e/flows/panel-composition.mjs).
  Check that ambiguous image names fail without replacing the accepted panel. Use
  [studio-setup](../e2e/flows/studio-setup.mjs) to compare a [private rehearsal cue](../apps/desktop/src/instances/audition.rs) with its
  Live shortcut and confirm playback at the overlay. Exercise full Bingo and
  player-list layouts with the same controls. Put assignment in Configure and operation in Rehearse and Live.
- [ ] **7. Verify generated panels.** Check [builder guidance](../packages/harness/prompts/panel.md)
  against the composition cases below. Run [creation-flow](../e2e/flows/creation-flow.mjs) for
  interpretation recovery and visual revisions. Require final verification even when reusing
  frozen scenarios. Judge generated results separately in the [model trial](#future-model-benchmark).
- [ ] **8. Verify the workflow.** Capture Configure and both modes at 900×700 and 1280×800. Exercise Censor Bar
  Pile-Up and its [visual revision](Goof%20Catalog.md), Chat Chaos Meter, RPS, Spotlight,
  Soundboard, Bingo, Curtain and simulated stream stop. Check keyboard use, burst load,
  background cleanup and unchanged live state against the [QA roadmap](Testing%20and%20Debugging%20Plan.md).
- [ ] **9. Preview before installing.** Open uninstalled [Library](../apps/desktop/src/rune_ui/screens/library.rs)
  items on a store-style page with a preview, description, viewer instructions, required permissions
  and an **Install** button. Add installed items to **Your goofs**, where opening one goes to Studio.

#### Panel design decisions for steps 3, 6 and 7

Keep audience graphics expressive and operator controls consistent. Prove a missing interaction
in the [composition flow](../e2e/flows/panel-composition.mjs) before adding a primitive.
Start with the [example](../e2e/fixtures/panel-composition/panel.tsx),
[compiler](../packages/harness/src/compilePanel.ts), [prop table](../packages/protocol/src/metadata.ts),
[host validator](../apps/desktop/src/goofs/panel.rs) and [prompt source](../packages/protocol/scripts/emitMetadata.ts).
Preserve [practice controls](../apps/desktop/src/rune_ui/screens/rehearsal.rs) for packages without a panel.

| Streamer request | Composition to prove |
|---|---|
| Soundboard | Assign clips in Configure. Repeat action tiles with icons, shortcuts, missing-clip and playback feedback. |
| Viewer Spotlight | Assign portrait and fanfare in Configure. Reroll triggers both; Clear uses destructive styling. |
| Bingo | Edit size and multiline labels. Repeat buttons in a grid; bind marked state and dispatch by cell ID. |
| Elimination game | Repeat image, name, score and compact action per player. Reordering keeps each action on the right player. |
| Curtain | Configure threshold and direction. Show current count and why the curtain is up or down. |

Let generated authors package compositions as reusable components that resolve to validated
panel nodes. Treat toggle state separately from button styling. Use a choice for voice roles,
one media-filtered asset input for pictures and clips, and value formatting for meters.
Keep a volume adjustment in Live when it is part of performing. For a genuinely new interaction
such as a two-axis picker, demonstrate the missing behavior before extending the host.

### Participation and rehearsal

- When participation is unspecified, let the streamer choose the trigger before building.
  Show the proposed rule, a literal example and the expected result in behavior review.
  Carry that same guidance into [Studio](../apps/desktop/src/rune_ui/screens/studio.rs)
  with connection status and a copyable line for viewers. Keep it current across revisions.
- Give each goof a private rehearsal with its real controls and overlay, named simulated
  viewers and a one-click example. Show what happened, including why an input was ignored.
  Let the streamer reset, play or step through verified scenarios and add background chatter.
- Let the streamer [replay a recent Live input](../apps/desktop/src/rune_ui/screens/studio_evidence.rs)
  against current private rehearsal settings and progress. Treat it as a new attempt, not a rewind.
  Keep [replay inputs](../apps/desktop/src/instances/live_feed.rs) in memory only while their rows remain in Live.
- Give each simulated viewer a stable identity. Test ordinary viewers, moderators, VIPs and
  the broadcaster, with subscription status independent of role. Include non-subscribers,
  subscribers of unknown tier and tiers 1–3. Exercise a subscribed moderator, a returning
  viewer and the same message producing different results by role or tier.
- Match [chat events](https://dev.twitch.tv/docs/eventsub/reference/chat#channel-chat-message)
  to the [SDK](../packages/goof-sdk/src/logic.ts) by user ID. For tier-dependent rules, check
  the broadcaster's [Twitch grant](../apps/desktop/src/integrations/twitch.rs) and offer
  reconnection if missing. Bound and cache [tier lookups](https://dev.twitch.tv/docs/api/reference/subscriptions#get-broadcaster-subscriptions).
  Explain unknown-tier behavior before approval.
  Verify parity with fake Twitch events. Keep simulated identities local to rehearsal.
- Isolate rehearsal state, events and outputs per session. Simulate external actions and
  paid calls. Keep live overlays, permissions, arming and running instances untouched.
  Start live explicitly with fresh state.

## Future work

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

Use [Tomato Throw](../goofs/tomato-throw/sounds.json) to audition original effects. Check the
[builder guidance](../packages/harness/prompts/logic.md#original-sound-effects) against the
[renderer](../apps/desktop/src/goofs/sounds.rs) and [playback flow](../e2e/flows/audio-lifecycle.mjs).
Preserve the sound of accepted recipes when extending the toolkit.

### Streamer assets

Use [studio-setup](../e2e/flows/studio-setup.mjs) for JPEG and MP3 import, reuse, removal and
saved-run protection. Check previews before assignment. Test a streamer-supplied portrait split at the mouth
for speech and streamer-positioned HUD images whose visibility changes on a timer.

### Generation and measurement

Target under 60 seconds of processing per request, excluding time waiting for the streamer.
Let generation continue across navigation and window closure, with a way to reopen and an
explicit Quit. Consider a separate service later. Verify interruption recovery separately.

Follow [generation measurements](Testing%20and%20Debugging%20Plan.md#generation-measurements).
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
