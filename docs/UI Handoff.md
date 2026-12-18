# UI prototype handoff

Branch: `overnight/desktop-rewrite`. Current commit for this pass: `2ef7c76`. Working tree is clean; the UI is experimental, not final.

## Direction from the user

- Main screen sketch: keep the sidebar minimal; hero row with the turtle mascot on the left, "Hello! Ask me to create something for you" and a fixed-height ~3-line textarea on the right (it does not grow; text scrolls).
- Below the hero: **Your goofs** card grid (every created and forked goof, with thumbnail/preview and name), then **Goofs for you** as a matching card grid of library goofs (random/curated until personalization exists).
- Remove dashboard stat tiles, Integrations/Needs attention cards, local URL/workspace line, and manual Refresh controls; data is reactive. Needs attention belongs in a bell/notification surface; integrations live behind the bottom-left "N of M connected" button/popup.
- Goof-centric model (matches the web app on `master`): creating starts only from the Dashboard; there is no sidebar Create/New goof entry, no sessions UI, and no sidebar goofs list. A separate creation view shows the build in progress; after it completes the goof owns its own screen, and changes happen from `Ask for a change` inside Goof Studio.
- Iterate one screen at a time: change, capture a fresh screenshot, show before/after, wait for feedback before broad refactors. Use unique screenshot paths because viewers cache by path.
- Mascot starts as a static image; animation is deferred. Turtle sources live outside the repo: SVG `~/Documents/Random stuff/goofs-factory-icon/wave-21-green-and-mouth/final/icon.svg` (copied to `assets/turtle.svg`), GLB `~/Documents/Random stuff/dust-3d/out/turtle/asset.glb`, trailer refs `~/Documents/Random stuff/goofs-factory-trailer-archive-2026-12-15/turtle/`.

## Current code state

- `11409dd` fixes 16 px icons (`Icon { view: 16.0 }`); `Cargo.toml` enables Rune's `svg` feature so multi-colour SVG icons render.
- `57dcdde` adds `scripts/ui-shot.mjs` and `--` Rune tooling argument passthrough in `apps/desktop/src/cli.rs`.
- `fe020e7` reworks shell chrome: titlebar brand/search/theme only; sidebar brand removed; Refresh controls removed from titlebar, page headers and palette; bottom-left integrations count + popup mock; empty/dashboard landing.
- `08aa2ba` adds `assets/turtle.svg` and the Dashboard hero: turtle left, greeting, fixed 76 px prompt card, accent arrow submit.
- `f1b02ad` adds the Dashboard **Your goofs** grid (workspace copies with Created/Forked/Running badges) and **Goofs for you** grid (built-in/curated recommendations plus server curated rows). Covers are hashed gradient tiles with keyword icons; cards open the goof studio. `Snapshot.recommended` carries the unshadowed recommendation source.
- `990e137` removes `+ New goof`, `Customize AI` and the sidebar goofs list; compact nav keeps Dashboard, Library, Attention, Settings.
- `2ef7c76` makes the creation view a single-column build workspace (`screens/customize.rs`, internal `Screen::Customize`) with no sessions list, no rename, no model chips, conditional review pane, and an `Open goof` action once a candidate is accepted. Sessions gain an internal `goof_id` link (SQLite column added on open) so Goof Studio shows `Ask for a change` for that goof. Palette session entries and the Customize shortcut are removed; `Ctrl+N` and `new_goof` go to the Dashboard.
- Library now uses the shared Dashboard card grid (moved to `rune_ui/cards.rs`): search filters, Import opens on demand, Manage reveals run/overlay/export/fork/delete, and internal counters, lineage and editability are hidden. No New goof action on Library.
- `docs/UX Critic Review.md` holds the full critic report for the P0-P2 UX commits.

## Not done yet

- Goof cards use generated gradient covers, not real preview screenshots; the feed currently mirrors curated goofs even when their workspace copies exist.
- The creation view still uses the desktop agent's transcript/approvals/candidates plumbing; the web builder's staged scenario-draft flow is not ported yet.
- Studio and Settings screens still use their older dense layouts.
- `e2e/flows/rune-ui.mjs` still asserts the old dashboard; `node scripts/check.mjs` passes, e2e needs updating once the UI settles.
- Mascot animation is not implemented; static SVG is rendered via `rune::icon`. Rune supports springs, keyframe `Sequence`/`Beat` loops, live transforms, transitions, monochrome SMIL SVG icons, and animated GIF/WebP/APNG; there is no native GLB renderer.

## Screenshot loop

```bash
node scripts/ui-shot.mjs --out /tmp/opencode/ui-shots/<unique-step> --screens dashboard
# optional: --screens all (dashboard, library, studio, attention, settings-*)
```

- Uses a copied profile at `/tmp/opencode/ui-shots/profile`; pass `--refresh-profile` to re-copy `~/.local/share/goofs-factory`.
- The script builds with `headless,test-tooling,rune-ui,tooling`. Run `cargo build -p goofs-desktop` afterwards if the default launcher binary should be ready.
- To show a screenshot in OpenCode's browser, copy it under the ignored `.agent-tmp/ui-shots/` folder and open it with `browser.tabs.open({ path })`.
- `node scripts/check.mjs` must pass before commits.
- Runtime errors are forwarded to an OpenCode session by `apps/desktop/src/opencode_session.rs` (error toasts, generated-goof errors and panics). `node scripts/link-opencode-session.mjs` writes the target to `~/.config/goofs-factory/opencode.json`; `GOOFS_OPENCODE_SESSION` overrides it.
