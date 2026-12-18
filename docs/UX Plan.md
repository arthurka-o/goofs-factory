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

## Current state

P0 is implemented and covered by `e2e/flows/rune-ui.mjs`:

- **Live-first sidebar.** The LIVE section lists instances with status dots, status badges,
  attention marks and navigation to Studio. Every goof is rendered in a scrollable list
  with running, stale, error and attention indicators.
- **Control-first Studio and live actions.** Studio renders the Control panel before
  diagnostics and exposes Start/Stop, Open overlay, Copy URL and Validate. Dashboard and
  Library instance/goof rows expose Start/Stop and Open overlay; curated Validate resolves
  the built-in source. Test mode reports the overlay URL without spawning a browser.
- **Global attention.** `Snapshot.attention` collects pending approvals, codemode waits,
  OBS confirmations, stale/failed workspace goofs and available updates across sessions.
  The sidebar links to a Needs-attention page with badge count and in-place actions.
  Dashboard OBS pending state links to it.
- **Real Settings pages.** The settings rail navigates one page at a time through General,
  Appearance, Shortcuts, Twitch, OBS, Models & Voice, Server & Updates, Extensions, Local
  service and Workspace. Dashboard shows compact integration status rows with Manage jumps.
- **One New goof flow.** Sidebar, Dashboard, Library, palette and `mod+n` all create a
  session titled "New goof" and open Customize AI. Customize has session search, rename,
  collapsible side pane, a goal composer empty state and candidate accept/reject status.
- **Supporting fixes.** `Snapshot.focus` keeps the window focused on worker-created
  sessions; OBS pending rows load globally; headless RPC exposes `ui.resize` and
  `ui.setInput`; storage session timestamps read the right columns.

P1-1 to P1-3 are implemented and covered by `e2e/flows/rune-ui.mjs`:

- The command palette is a modal scrim-backed dialog with autofocus, query reset on open
  and close, grouped fuzzy results (Commands, Goofs, Instances, Sessions, Settings,
  Integrations), arrow/Home/End/Enter/Escape selection and keycap hints.
- Commands lock against repeated clicks while pending, notices stack bottom-right with
  per-toast dismiss, optional action and expiry, destructive actions confirm first, and
  empty states offer a primary CTA.
- Library import has path validation and instructions, staged package decisions with a
  Replace confirmation, workspace goof fork/delete actions and card pending states.

P1-4 to P2-1 are implemented and covered by `e2e/flows/rune-ui.mjs`:

- Studio and Customize candidate review show preview status, per-state screenshot
  thumbnails, console and errors, an Open preview action, accept/reject and Retry (P1-4).
- Minimal line icons, keycap shortcut hints, focus rings, roles/labels and Tab order cover
  interactive controls; headless snapshots expose the a11y summary and focused element
  (P1-5).
- The chrome accent is OpenCode blue `#3b5cf6` in dark and light; brand green is not used
  (P2-1).

Still open in the work breakdown:

- Optional follow-ups: session archive and goof association, settings search, and the
  Settings rail search jump.
- Theme toggles remain in both the titlebar and Settings Appearance; refresh remains in
  the titlebar and page headers.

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
  nav rows. Each item offers its context jump and Allow/Deny, Connect or Update actions in
  place.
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

- [x] Keep one "New goof" action that opens Customize with a new session and goal
  composer; make "Customize AI" session history/search. Remove duplicate blank "New
  session" buttons from page headers.
- [x] Make `mod+n`, palette labels, shortcut labels and command behavior agree ("New
  goof"); fix the duplicate palette entries.
- [x] Add session search and rename, and make the side pane collapsible so the transcript is
  readable at 1280 px.
- [ ] Optional follow-up: session archive and goof association.
- [x] Move candidate review/status/accept close to the session, not only in Studio;
  captures stay in P1-4.
- Files: `app.rs`, `mod.rs`, `shortcuts.rs`, `screens/customize.rs`,
  `screens/dashboard.rs`, `screens/library.rs`, `bridge.rs`.
- Acceptance: only one create path exists per surface; `mod+n` label matches created
  session; session search works; transcript width grows when side pane collapses.

### P1-1 Real modal command palette

- [x] Build a full-window modal palette with scrim, autofocus and query reset on open/close,
  and focus restore on close.
- [x] Group fuzzy results for Goofs, Instances (Start/Stop/Open overlay), Sessions,
  Commands, Settings rows and Integrations; add Up/Down/Enter/Home/End/Escape selection and
  keycap hints.
- [x] Wire palette keys in `mod.rs::on_key` and stop rendering the palette inside the main
  panel column.
- Files: new `rune_ui/palette.rs` (or `app.rs`), `mod.rs`, `widgets.rs`.
- Acceptance: rune-ui e2e opens with the configured shortcut, filters, navigates with
  arrows/Enter, and closes with Escape; no stale query.

### P1-2 Action states, feedback and safety

- [x] Track in-flight commands in `Ui` and disable repeated clicks on buttons while a
  command is pending.
- [x] Turn the single toast into a fixed bottom-right stack with dismiss, optional action
  and auto-expire; give empty states a primary CTA.
- [x] Add confirmations for destructive actions: Replace import, panel/extension withdraw
  or rollback, rotate keys, sign out, update install/rollback.
- Files: `app.rs`, `mod.rs`, `bridge.rs`, `widgets.rs`, `screens/*`.
- Acceptance: e2e asserts confirmation is required before a destructive command is sent;
  a pending action cannot be double-submitted; notices stack.

### P1-3 Library and import UX

- [x] Add Run/Control/Open overlay actions and running/stale badges to goof cards; keep
  Open/Export; compact metadata.
- [x] Replace raw-path import with a clearer import surface if Rune exposes a file picker;
  otherwise keep path input with validation and drag-style instructions.
- [x] Show CTA empty states and surface delete/fork actions where backend commands exist.
- Files: `screens/library.rs`, `bridge.rs`, `app.rs`.
- Acceptance: library e2e starts a goof from its card and shows imported package decisions
  with required confirmations.

### P1-4 Candidate preview and review

- [x] Expose candidate preview captures (screenshot path/buffer, report, console errors)
  from `goofs/candidate.rs` through `Snapshot`/`bridge.rs`; add a preview display and
  open action near candidate review in Studio/Customize.
- [x] Add clear accept/reject/retry wiring with preview status and errors visible.
- Files: `model.rs`, `bridge.rs`, `screens/mod.rs`, `screens/studio.rs`,
  `screens/customize.rs`, `goofs/hooks.rs`, `goofs/preview.rs`.
- Acceptance: rune-ui flow shows preview status/capture for a candidate and links it to
  accept/reject.

### P1-5 Visual and accessibility polish

- [x] Responsive shell and overflow fix: `Layout` breakpoints (`mod.rs`) collapse the
  sidebar into a compact top navigation strip below 760 px, use a 200 px sidebar below
  1040 px, stack Customize's side pane below the conversation (and show session chips below
  760 px), hide the Settings rail below 900 px, wrap page headers/rows/cards, and cap the
  palette/toast to the window. `e2e/flows/rune-ui.mjs` checks every screen at 480, 900
  and 1024 px and the palette fits; `ui.resize` and viewport overflow metrics are in
  `headless.rs`.
- [x] Add a minimal icon helper and use it for nav, actions and status; replace raw shortcut
  text with keycap chips in rows and palette.
- [x] Apply focus rings (`theme.rs::border_focus`), roles/labels/accessible names and
  keyboard focus order to interactive rows, fields and buttons.
- [x] Ensure the sidebar list scrolls and all goofs are reachable in wide windows.
- Files: `theme.rs`, `widgets.rs`, `app.rs`, `mod.rs`, `screens/*`, `headless.rs`.
- Acceptance: keyboard traversal reaches every control with visible focus; text does not
  overflow at 1024 px; rune-ui headless accessible-name click still works.

### P2-1 Accent decision

- [x] Decide app chrome accent: keep OpenCode blue (`#3b5cf6`, current tokens) or adopt
  the old brand green (`#8fd274` dark / `#357023` light) for a product identity. Do not
  mix both. Record the decision in `docs/OpenCode Design Reference.md` or `theme.rs`.
- Files: `theme.rs`, `docs/OpenCode Design Reference.md`.
- Acceptance: one accent token set; contrast checked in dark and light.

## Non-goals

Do not copy OpenCode's multi-server/remote sessions, terminal/browser/office panes, subagent
UI, worktrees/projects, tab groups, plugin-host catalog, 47 themes, full code viewer/find,
giant model pickers or deep layout customization. Keep Goofs Factory's single-window,
small-list, local-first scope; reuse token/metrics/behaviour, not surface count.