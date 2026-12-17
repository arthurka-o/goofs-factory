# UX Plan

Verified audit of the native Rune UI in `apps/desktop/src/rune_ui/` and the work breakdown
for multiple sessions. Design reference: `docs/OpenCode Design Reference.md` and the
OpenCode checkout at `/home/arthur/dev/anomalyco/opencode` (commit `56f0891f1b`;
its desktop app is also built on Rune, so the layout principles transfer directly).

## Priority model

Most important -> least important:

1. Control and operate the running goof; live status.
2. Start/stop/rehearse a goof; overlay, preview and pairing.
3. Library: find, install, run, import, export.
4. Customize AI: create/fix, approvals, candidate review.
5. Twitch / OBS / LLM / TTS health and connection.
6. Account, curated sync, updates.
7. Shortcuts, theme, extensions, local-service diagnostics.

### Access-cost rule

More important means cheaper to reach. Put an action at the lowest rung where it is relevant:

0. **State** - zero-click, ambient on every screen.
1. **Direct manipulation** - one click in the current view.
2. **Hotkey** - platform keycap label, discoverable in its row and the palette.
3. **Primary nav** - one click from anywhere.
4. **Command palette** - searchable jump surface for everything.
5. **Settings** - rare configuration; searchable, may take multiple clicks.

Rules: live-operation actions never live at rung 5; destructive or rare actions belong at
rung 5 with confirmation; one canonical home per action; navigation must not destroy active
live or agent context.

## Verified current state

Confirmed in the current code:

- **Live control is buried.** `screens/studio.rs::view` renders Details, Permissions,
  State, Control panel, Candidates in that order. `app.rs::sidebar` lists only the first
  8 goofs (from the name-sorted `Snapshot`), with no running/attention indicators and no
  instances section.
- **Dashboard instances are passive.** `screens/dashboard.rs::instances_card` sends
  `Command::Focus` but does not navigate or offer Start/Stop/Open. The overlay URL is
  read-only `.truncate()` text. No Rune preview surface exists; the candidate pipeline
  captures browser previews in `goofs/preview.rs`, but `Snapshot` only carries
  `CandidateRow::preview_status`, not captures or screenshots.
- **Attention is scattered.** Approvals and codemode waits render only in
  `screens/customize.rs::side_pane`, and `model.rs::build` filters `approvals` and
  `snapshots` to the focused session. OBS pending confirmations appear only in
  `screens/settings.rs::obs_card`; Dashboard only shows the count as a warning.
- **Settings rail is fake.** `screens/settings.rs::rail` rows have no `on_press`;
  "General" is hardcoded selected. Every card stacks in one scroll, including
  `server_card` with library sync, updates, install and rollback inside it.
- **Duplicated controls diverge.** Dashboard and Settings render different OBS/Twitch
  cards (Dashboard has no OBS address/password/write mode, no Twitch device code and no
  confirmations). Theme toggles exist in the titlebar, Dashboard workspace card and
  Settings appearance card. Refresh exists in the titlebar and every page header, while
  `bridge.rs::TICK` republishes snapshots every 1500 ms.
- **Create/customize entry points diverge.** `+ New goof`, Dashboard "New session",
  Customize "New session", Library "Create with AI" and palette "New session"/"New goof"
  create blank sessions with inconsistent titles. `shortcuts.rs` labels `mod+n` "New
  goof", but `mod.rs::on_key` creates a session titled "New session"; the palette gives
  that shortcut to "New session" and has a second "New goof" entry. The session list has no
  search, rename, archive or goof association. `Customize` uses fixed 240 px sessions and
  320 px side pane columns; at a 1280 px window the transcript gets about 448 px.
- **Palette is a small command list.** `app.rs::palette` replaces only the main panel (no
  scrim/modal), has 10 static commands, no goofs/sessions/settings/integrations despite the
  titlebar copy "Search goofs and commands", and defaults its placeholder to "Search the
  commands". Rows are click-only; `mod.rs::on_key` handles only Escape (no arrows, Enter,
  Home/End, selection or query reset). The titlebar "search" is a button.
- **Library hides live actions.** `screens/library.rs::goof_card` offers Open, Export and
  (for curated) "Edit a copy"; no Run/Control/Open overlay. Import is a raw path field;
  metadata shows files/scenarios/permissions; there is no delete UI and fork appears only
  as an import decision.
- **Feedback and accessibility are thin.** `app.rs::toast_card` is one non-overlay card
  appended at the bottom of the main panel. Buttons have no pending/disabled states, empty
  states are text-only, and destructive actions (Replace import, panel withdraw/rollback,
  rotate keys, sign out, update install/rollback) have no confirmation. No icon system;
  `border_focus` is defined in `theme.rs` but unused; interactive rows lack explicit
  roles/labels beyond what Rune provides.
- **Validating curated goofs is broken in the Rune path.** Studio shows "Validate" for any
  focused goof, but `bridge.rs::validate_goof` reads only
  `workspace.goof_dir(goof_id)` with `GoofOrigin::Workspace`, so a curated goof that has
  not been copied into the workspace reports "The goof did not load".
- **Theme tokens already follow OpenCode v2.** `theme.rs` matches
  `docs/OpenCode Design Reference.md` (blue accent `#3b5cf6`). The old web brand green in
  `memory/projects/goofs-factory/brand-and-icon.md` is not in the native theme; choosing an
  accent is an explicit design decision, not a missing token.

### Corrections to the first brief

- "Customize AI" in the sidebar navigates to the screen; it does not create a session.
  Only "+ New goof" creates one from the sidebar.
- Library does expose a fork/copy path for curated goofs ("Edit a copy" -> `CreateGoof`)
  and a Fork decision for imports; what is missing is Run/Control and delete.
- Browser preview capture exists in the backend candidate pipeline; the missing piece is
  the Rune snapshot/preview surface, not the capture code itself.

## Work breakdown

Agents working in parallel: items that edit shared shell files (`app.rs`, `mod.rs`,
`widgets.rs`, `model.rs`) conflict, so give each shared file one owner at a time or land
items in the listed order. Add/extend `e2e/flows/rune-ui.mjs` for behaviour changes; no
Rust unit tests. Verify with `node scripts/check.mjs` and `node e2e/run.mjs rune-ui`.

### P0-1 Live-first sidebar

- [x] Add a LIVE section listing `Snapshot.instances` with status dots, running state and
  attention marks; clicking focuses the instance and opens its control surface.
- [x] Show every goof in a scrollable sidebar list (remove `take(8)`), with running, stale
  and error indicators. Add badge/status trailing support to `widgets.rs::nav_row`.
- [x] Keep Dashboard's tiles as summary only; sidebar is the live working set.
- Files: `app.rs`, `widgets.rs`, `model.rs` (only if snapshot fields need widening).
- Acceptance: rune-ui headless test creates/starts an instance and sees it in the LIVE
  section; clicking navigates to the control surface; more than 8 goofs are reachable.

### P0-2 Control-first Studio and instance actions

- [x] Reorder Studio so Start/Stop, Open overlay, Copy URL and the Control panel come
  before Details, Permissions, State and Candidates (or move diagnostics behind tabs).
- [x] Add a bridge command to open the overlay URL in the browser (reuse
  `bridge.rs::open_browser`; copy-to-clipboard only if Rune exposes it). Add Start/Stop and
  Open overlay actions to each Dashboard instance row and navigate on click.
- [x] Add Run/Open controls and a running badge to Library goof cards.
- [x] Fix Validate for curated goofs: resolve built-in paths/origin in
  `bridge.rs::validate_goof` or only show the action where it can succeed.
- Files: `screens/studio.rs`, `screens/dashboard.rs`, `screens/library.rs`,
  `bridge.rs`, `mod.rs` if a new command needs wiring.
- Acceptance: headless flow starts/stops from Studio and Dashboard/Library; control panel
  appears before diagnostics; overlay open command produces a notice without spawning a
  browser in test mode; curated Validate succeeds or is hidden.

### P0-3 Global Needs-attention surface

- [x] Expose all pending approvals, codemode waits, OBS confirmations, stale/failed goofs
  and available updates in `Snapshot` (do not drop non-focused sessions in `model.rs`).
- [x] Add one "Needs attention" list/strip reachable from the sidebar, with badge counts on
  nav rows. Clicking an item focuses the session/instance/goof and reveals Allow/Deny,
  Connect or Update actions in place.
- [x] Make Dashboard's OBS pending warning actionable instead of display-only.
- Files: `model.rs`, `app.rs`, `widgets.rs`, `screens/customize.rs`,
  `screens/settings.rs`, `screens/dashboard.rs`.
- Acceptance: rune-ui e2e creates a pending approval or OBS confirmation for a non-focused
  session/instance and sees it globally; acting clears the count.

### P0-4 Real Settings pages

- [x] Give `Ui` a selected settings page; make rail rows clickable and render one page at
  a time (General, Appearance, Shortcuts, Twitch, OBS, Models/Voice, Server & Updates,
  Extensions, Local service, Workspace).
- [x] Move Library sync and Updates/rollback out of `server_card` into their own page;
  move Extensions and Local service to Diagnostics/Advanced.
- [x] Replace Dashboard's duplicate OBS/Twitch cards with compact status rows and a
  "Manage" jump; keep one canonical card per integration.
- [ ] Optional follow-up (P1): settings search that jumps to and highlights a row.
- Files: `screens/settings.rs`, `mod.rs`, `app.rs`, `screens/dashboard.rs`.
- Acceptance: every rail row navigates; only one settings page renders at a time; server
  sync/update actions remain available on their page; rune-ui e2e covers navigation.

### P0-5 One New goof and Customize AI flow

- [x] Keep one "New goof" action that opens Customize with a goal composer/quick-start
  input; make "Customize AI" session history/search. Remove duplicate blank "New session"
  buttons from page headers.
- [x] Make `mod+n`, palette labels, shortcut labels and command behavior agree ("New
  goof"); fix the duplicate palette entries.
- [x] Add session search and rename, and make the side pane collapsible so the transcript is
  readable at 1280 px.
- [ ] Optional follow-up: session archive and goof association.
- [x] Move candidate review/preview/accept close to the session, not only in Studio.
- Files: `app.rs`, `mod.rs`, `shortcuts.rs`, `screens/customize.rs`,
  `screens/dashboard.rs`, `screens/library.rs`, `bridge.rs`.
- Acceptance: only one create path exists per surface; `mod+n` label matches created
  session; session search works; transcript width grows when side pane collapses.

### P1-1 Real modal command palette

- [ ] Build a full-window modal palette with scrim, autofocus and query reset on open/close,
  and focus restore on close.
- [ ] Group fuzzy results for Goofs, Instances (Start/Stop/Open overlay), Sessions,
  Commands, Settings rows and Integrations; add Up/Down/Enter/Home/End/Escape selection and
  keycap hints.
- [ ] Wire palette keys in `mod.rs::on_key` and stop rendering the palette inside the main
  panel column.
- Files: new `rune_ui/palette.rs` (or `app.rs`), `mod.rs`, `widgets.rs`.
- Acceptance: rune-ui e2e opens with the configured shortcut, filters, navigates with
  arrows/Enter, and closes with Escape; no stale query.

### P1-2 Action states, feedback and safety

- [ ] Track in-flight commands in `Ui` and disable repeated clicks on buttons while a
  command is pending.
- [ ] Turn the single toast into a fixed bottom-right stack with dismiss, optional action
  and auto-expire; give empty states a primary CTA.
- [ ] Add confirmations for destructive actions: Replace import, panel/extension withdraw
  or rollback, rotate keys, sign out, update install/rollback.
- Files: `app.rs`, `mod.rs`, `bridge.rs`, `widgets.rs`, `screens/*`.
- Acceptance: e2e asserts confirmation is required before a destructive command is sent;
  a pending action cannot be double-submitted; notices stack.

### P1-3 Library and import UX

- [x] Add Run/Control/Open overlay actions and running/stale badges to goof cards; keep
  Open/Export; compact metadata.
- [ ] Replace raw-path import with a clearer import surface if Rune exposes a file picker;
  otherwise keep path input with validation and drag-style instructions.
- [ ] Show CTA empty states and surface delete/fork actions where backend commands exist.
- Files: `screens/library.rs`, `bridge.rs`, `app.rs`.
- Acceptance: library e2e starts a goof from its card and shows imported package decisions
  with required confirmations.

### P1-4 Candidate preview and review

- [ ] Expose candidate preview captures (screenshot path/buffer, report, console errors)
  from `goofs/candidate.rs` through `Snapshot`/`bridge.rs`; add a preview display and
  open action near candidate review in Studio/Customize.
- [ ] Add clear accept/reject/retry wiring with preview status and errors visible.
- Files: `model.rs`, `bridge.rs`, `screens/studio.rs`, `screens/customize.rs`.
- Acceptance: rune-ui flow shows preview status/capture for a candidate and links it to
  accept/reject.

### P1-5 Visual and accessibility polish

- [x] Responsive shell and overflow fix: `Layout` breakpoints (`mod.rs`) collapse the
  sidebar into a compact top navigation strip below 760 px, use a 200 px sidebar below
  1040 px, stack Customize's side pane below the conversation (and show session chips below
  760 px), hide the Settings rail below 900 px, wrap page headers/rows/cards, and cap the
  palette/toast to the window. `e2e/flows/rune-ui.mjs` checks every screen at 480 and
  900 px and the palette fits; `ui.resize` and viewport overflow metrics are in
  `headless.rs`.
- [ ] Add a minimal icon helper and use it for nav, actions and status; replace raw shortcut
  text with keycap chips in rows and palette.
- [ ] Apply focus rings (`theme.rs::border_focus`), roles/labels/accessible names and
  keyboard focus order to interactive rows, fields and buttons.
- [x] Ensure the sidebar list scrolls and all goofs are reachable in wide windows.
- Files: `theme.rs`, `widgets.rs`, `app.rs`, `mod.rs`, `screens/*`.
- Acceptance: keyboard traversal reaches every control with visible focus; text does not
  overflow at 1024 px; rune-ui headless accessible-name click still works.

### P2-1 Accent decision

- [ ] Decide app chrome accent: keep OpenCode blue (`#3b5cf6`, current tokens) or adopt
  the old brand green (`#8fd274` dark / `#357023` light) for a product identity. Do not
  mix both. Record the decision in `docs/OpenCode Design Reference.md` or `theme.rs`.
- Files: `theme.rs`, `docs/OpenCode Design Reference.md`.
- Acceptance: one accent token set; contrast checked in dark and light.

## Non-goals

Do not copy OpenCode's multi-server/remote sessions, terminal/browser/office panes, subagent
UI, worktrees/projects, tab groups, plugin-host catalog, 47 themes, full code viewer/find,
giant model pickers or deep layout customization. Keep Goofs Factory's single-window,
small-list, local-first scope; reuse token/metrics/behaviour, not surface count.