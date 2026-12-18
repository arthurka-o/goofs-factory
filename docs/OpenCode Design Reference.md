# OpenCode Design Reference

Exact visual system extracted from the latest OpenCode checkout at
`/home/arthur/dev/anomalyco/opencode` (HEAD `refs/heads/write-diff-draft`,
commit `56f0891f1bc2df614a9966c4e615b1f0b12e9acc`). Machine-readable values:
[OpenCode Design Tokens.json](./OpenCode%20Design%20Tokens.json).

Every value below names the file it came from, so a check is a lookup:

```sh
rg -n -- "--v2-background-bg-base" packages/ui/src/styles/tokens/theme.css
rg -n "SIDEBAR_W|SIDEBAR_MIN|SIDEBAR_MAX" packages/desktop/apps/desktop/src/shell/view/sidebar.rs
```

## 1. Colour

Two token systems ship together. The **v2 system** is what the desktop app paints
(`packages/ui/src/styles/tokens/{colors,theme}.css` and
`packages/desktop/apps/desktop/assets/theme.json`); the **v1 system**
(`packages/ui/src/styles/theme.css`) is a legacy fallback that still names a few
surfaces. Default theme is `oc-2` "OpenCode"; `assets/themes.json` carries 47 bundled
themes that overlay their own light/dark maps on top of the default.

Semantic v2 roles, default theme, light then dark:

| Role | Token | Light | Dark |
|---|---|---|---|
| Canvas / window | `background-bg-base` | `#ffffff` | `#161616` |
| Chrome / deepest surface | `background-bg-deep` | `#fafafa` | `#080808` |
| Panel surface (layer 1) | `background-bg-layer-01` | `#fafafa` | `#242424` |
| Raised surface (layer 2) | `background-bg-layer-02` | `#f2f2f2` | `#2e2e2e` |
| Subtle fill (layer 3) | `background-bg-layer-03` | `#eeeeee` | `#3a3a3a` |
| Strong fill (layer 4) | `background-bg-layer-04` | `#dbdbdb` | `#5c5c5c` |
| Contrast fill | `background-bg-contrast` | `#242424` | `#5c5c5c` |
| Inverted fill | `background-bg-inverse` | `#161616` | `#ffffff` |
| Neutral button fill | `background-bg-button-neutral` | `#ffffff` | `#ffffff0f` |
| Accent fill | `background-bg-accent` | `#3b5cf6` | `#3b5cf6` |
| Primary text | `text-text-base` | `#161616` | `#fafafa` |
| Secondary text | `text-text-muted` | `#5c5c5c` | `#aeaeae` |
| Tertiary text | `text-text-faint` | `#808080` | `#808080` |
| Accent text | `text-text-accent` | `#3b5cf6` | `#a2bcff` |
| Accent text hover | `text-text-accent-hover` | `#0b34f4` | `#c3d4fd` |
| Inverse text | `text-text-inverse` | `#ffffff` | `#161616` |
| On-contrast text | `text-text-contrast` | `#ffffff` | `#ffffff` |
| Base icon | `icon-icon-base` | `#3a3a3a` | `#dbdbdb` |
| Muted icon | `icon-icon-muted` | `#808080` | `#808080` |
| Faint icon | `icon-icon-faint` | `#aeaeae` | `#5c5c5c` |
| Border (subtle) | `border-border-muted` | `#00000014` | `#ffffff14` |
| Border (base) | `border-border-base` | `#0000001a` | `#ffffff1a` |
| Border (strong) | `border-border-strong` | `#00000033` | `#ffffff33` |
| Focus | `border-border-focus` | `#7698fd` | `#a2bcff` |
| Hover wash | `overlay-simple-overlay-hover` | `#0000000a` | `#ffffff0f` |
| Pressed wash | `overlay-simple-overlay-pressed` | `#00000014` | `#ffffff1a` |
| Scrim | `overlay-simple-overlay-scrim` | `#00000066` | `#00000099` |
| Success bg / fg / border | `state-*` | `#e7f9ea` / `#198b43` / `#b8e9c1` | `#14361d` / `#6bd586` / `#1d783c` |
| Warning bg / fg / border | `state-*` | `#fefaec` / `#cb9f34` / `#f7e5b5` | `#4b4025` / `#f2cf76` / `#ac8833` |
| Danger bg / fg / border | `state-*` | `#fceceb` / `#b82d35` / `#f2bbb7` | `#461516` / `#f17471` / `#97252b` |
| Info bg / fg / border | `state-*` | `#ecf1fe` / `#3250df` / `#c3d4fd` | `#021945` / `#7698fd` / `#2c47c8` |
| Selection (timeline) | `palette.rs` | `blue-1100` @ 10% | `blue-400` @ 25% |

Full ramps (grey 50→1200, blue, green, yellow, red, cyan, orange, purple, pink, and the
alpha-dark / alpha-light ladders) are in the JSON; the source of truth is
`packages/ui/src/styles/tokens/colors.css`.

Agent colours, `--v2-agent-*-solid`: plan `pink-800`/`pink-400`
(`#c83d8b`/`#f799c6`), build `blue-800`/`blue-300` (`#3250df`/`#c3d4fd`),
explore `yellow-900`/`yellow-300` (`#ac8833`/`#f3da9b`),
review `green-800`/`green-300` (`#198b43`/`#b8e9c1`),
writer `purple-700`/`purple-400` (`#623be2`/`#9e99f7`).

Avatars are theme-independent: nine fixed fill/border pairs with a white foreground
(`--v2-avatar-*` in `tokens/theme.css`).

## 2. Typography

**Families** (`packages/ui/src/styles/theme.css`):

- Sans: `"Inter", ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`
- Mono: `"OpenMono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace`

**Bundled files**

| File | Path |
|---|---|
| Inter variable | `packages/desktop/apps/desktop/assets/fonts/InterVariable.ttf` (+ `Inter-LICENSE.txt`) |
| OpenMono | `packages/desktop/apps/desktop/assets/fonts/OpenMono-{Regular,Bold,Italic,Icons}.ttf` (+ `OpenMono-OFL.txt`) |
| Commit Mono (bundled alternative) | `packages/desktop/apps/desktop/assets/fonts/CommitMono-{400,700}-{Regular,Italic}.otf` |
| Web (woff2) | `packages/desktop/apps/web/fonts/{InterVariable,OpenMono-Regular,OpenMono-Bold,OpenMono-Italic,OpenMono-Icons}.woff2` |

OpenMono Regular answers weights 100–599 and Bold 600–900
(`packages/desktop/apps/desktop/src/shell/appearance/mod.rs`, `FACE_WEIGHTS`).

**CSS scale tokens** (`packages/ui/src/styles/theme.css`)

```css
--font-size-small: 13px;  --font-size-base: 14px;
--font-size-large: 16px;  --font-size-x-large: 20px;
--font-weight-regular: 440; --font-weight-medium: 530; --font-weight-bold: 670;
--line-height-normal: 130%; --line-height-large: 150%;
--line-height-x-large: 180%; --line-height-2x-large: 200%;
--letter-spacing-normal: 0; --letter-spacing-tight: -0.16px;
--letter-spacing-tightest: -0.32px;
--line-height-tight: 12px; --line-height-compact: 16px; --line-height-base: 20px;
```

CJK locales snap the weights to 400 / 500 (`:lang(zh), :lang(ja), :lang(ko)`).

**App roles** (`packages/desktop/crates/opencode-ui/src/style.rs`)

| Role | Spec | Use |
|---|---|---|
| `UI` | 13 / 16 · 440 · tracking −0.04 | controls, tabs, menu rows, sidebar rows |
| `UI_MED` | 13 / 16 · 530 · −0.04 | labels, row titles, button text |
| `UI_SMALL` | 12 / 16 · 440 | section labels, compact meta |
| `MD` | 14 / 22.4 · 440 | assistant prose |
| `BUBBLE` | 14 / 21 · 440 | user prompt bubble (max 570.5 px) |
| `H1/H2/H3` | 17/24, 15/24, 13/20 · 600 | headings |
| `MD_H` | 17/25.5, 15/22.5, 14/21·670, 14/21·530 | Markdown headings |
| `CODE` / `TOOL_CODE` | 13 / 20 · mono 440 (−0.04) | code and tool output |
| Dialog title | 15 / 20 · 530 · −0.13 (`dialog.rs`) | dialog header |
| Popover group header | 12 / 18 · 440 (faint) | list group titles |
| Shortcut / badge | 11 / 11 · 530 | keycaps, badges |
| Palette section | 12 / 18 · 440 · +0.05 | palette group labels |
| Palette timestamp | 11 / 16 · 440 · +0.05 · tnum | palette meta |
| Readable prose | 14.5 / 23.5 · 430 · +0.07 · `'cv05' 1` | high-readability mode |

Numeric labels use tabular figures (`font-variant-numeric: tabular-nums`).

## 3. Space, radii, borders, elevation

**Spacing.** Base unit 4 px (`--spacing: 0.25rem`). App spacing is explicit in points, not
a scale: shell inset 8, panel gap 8, sidebar start inset 11 / end inset 3, sidebar row
horizontal 8, card padding 12 (settings card 20), dialog padding 16, composer inset 12,
session sides 48 (32 in a narrow window), home row horizontal 12, palette row 6/8.

**Radii.** 2 (tag, keycap, switch thumb, badge) · 4 (small icon button, menu item, tooltip,
switch track) · 6 (button, input, select, menu, list row, card) · 8 (toast, settings list,
accordion) · 10 (main panel, composer) · 12 (dialog, palette) · 999 (pill, dot, scrollbar).
CSS names: `--radius-xs` 2 px … `--radius-xl` 10 px (`styles/theme.css`).
The marketing site keeps square corners: 0, 50%, 999 px, 22.5% only.

**Borders.** The 0.5 px hairline is the signature — it is drawn as an outside or inside
box-shadow ring (`--v2-elevation-*`), a badge border, or a table separator, so it snaps to
one device pixel. Explicit borders are 1 px `border-border-base`. The focus ring is
`2px solid border-border-focus` with `outline-offset: 2px`, drawn inside (`-2px`) on
controls flush with an edge that would clip it (`packages/desktop/crates/opencode-ui/src/focus.rs`).
Disabled controls sit at 0.5 opacity (0.4 for the contrast button) with `cursor: not-allowed`.

**Elevation** (exact, `packages/ui/src/styles/tokens/theme.css`)

```css
/* light */
--v2-elevation-raised:   0 0 0 0 #00000000, 0 0 0 .5px #0000001f, 0 1px 2px -1px #00000014, 0 2px 4px 0 #0000000a;
--v2-elevation-floating: 0 0 0 0 #00000000, 0 0 0 .5px #0000001f, 0 4px 8px 0 #00000014, 0 8px 16px 0 #0000000a;
--v2-elevation-overlay:  0 0 0 0 #00000000, 0 0 0 .5px #0000001f, 0 8px 16px 0 #00000014, 0 16px 32px 0 #0000000a;
--v2-elevation-input:        0 0 0 0 #00000000, 0 0 0 .5px #00000024, 0 1px 1.5px 0 #0000001a;
--v2-elevation-button-neutral: 0 0 0 0 #00000000, 0 0 0 .5px #00000024, 0 1px 1.5px 0 #0000001a;

/* dark */
--v2-elevation-raised:   0 -.5px 0 0 #ffffff0f, 0 0 0 .5px #ffffff29, 0 1px 2px 0 #0000004d, 0 2px 4px 0 #0000004d;
--v2-elevation-floating: 0 -.5px 0 0 #ffffff0f, 0 0 0 .5px #ffffff29, 0 4px 8px 0 #0000004d, 0 8px 16px 0 #0000004d;
--v2-elevation-overlay:  0 -.5px 0 0 #ffffff0f, 0 0 0 .5px #ffffff29, 0 8px 16px 0 #0000004d, 0 16px 32px 0 #0000004d;
--v2-elevation-input:        0 -.5px 0 0 #ffffff0f, 0 0 0 .5px #ffffff29, 0 1px 2px 0 #00000000;
--v2-elevation-button-neutral: 0 -.5px 0 0 #ffffff1a, 0 0 0 .5px #ffffff33, 0 1px 2px 0 #00000066;
```

Dark replaces the black hairline with a white one and adds a 0.5 px lit top edge.

## 4. Icons

16 px on a 16 px viewBox, `currentColor`, 1 px stroke, filled glyphs for disclosure
triangles and status marks (`packages/ui/src/icons/`). Sizes in use: 12 draft · 14
titlebar item and small chevrons · 16 default, menu indicator, toast glyph · 20 empty
state, status slot · 22 activity tile · 14 activity spinner
(`style.rs::activity_ring`) · status dot 7 px (6 px over an avatar). The toast close
button is 20×20 with a 16 px glyph.

## 5. Layout

All numbers from the Rust shell (`packages/desktop/apps/desktop/src/shell/view/`,
`packages/desktop/features/`, `packages/desktop/crates/opencode-ui/src/`).

**Shell.** Sidebar `SIDEBAR_W` 240, `SIDEBAR_MIN` 136, `SIDEBAR_MAX` 640
(`shell/view/sidebar.rs`; the plugin pane uses 240 / 200 / 480 in
`plugin_host/native/sidebar.rs`). Sidebar rows are 28 high, two-line rows 45
(`shell/view/sidebar/rows.rs`). Titlebar `TITLEBAR_H` 48 on macOS, 44 on Windows and
Linux; the horizontal tab row is 36 with 8 of padding (`shell/view/chrome.rs`).
Main panel: `bg-base`, radius 10, raised elevation, 8 px inset.

**Panes.** Session pane `SESSION_DEFAULT_W` 600, `SESSION_MIN_W` 400, side pane
`SIDE_PANE_MIN_W` 320, fit floors 450 (session) and 480 (review, 800 split)
(`features/panels/src/width.rs`). Panel bar 48 with 28 rows
(`opencode-ui/src/panel_chrome.rs`). Tab strip 48, 52 in the review and bottom panels;
tab 28 high, strip fade 24, min tab 72 (`features/panels/src/view/strip*`).

**Session / chat.** Session header `HEADER_H` 48 (`style.rs`). Column width 696 with
24 px sides (`--container-session` 744); user-selectable widths Focused 488,
Comfortable 696, Wide 1000, each minus 48 (`style.rs::Width`). The dock — composer and
its stacks — is 12 wider on each side than the text column, so 720 at Comfortable.
Composer radius 10, max height 180. User bubble max 570.5 px (520 in readable mode).
Prose 14 / 22.4. Timeline row gap 4, nested gap 8.

**Home / library.** Grid max 1056, projects rail 256, grid gap 32, sessions column max 720;
breakpoints 1024 and 768 (`shell/view/home.rs`). Home text 13 / 24.

**Settings.** Back link and a search row at the top, a client / integration rail, a page
column, and a catalogue of cards. Card is layer-01, radius 8, 20 px horizontal padding;
the body copy is 13 / 18.

**Command palette.** A Large dialog (680 × 600) with the compact search-list chrome:
head 43 (6 + 28 + 6 + 1 + 2), search row 28 high with 6/6 padding and a 6 gap
(8/6/8 in the wide variant), a hairline under it, rows 32 high 2 apart with 6 px side
padding, section heading 30 (10 + 18 + 2), empty state 120
(`opencode-ui/src/dialog.rs`, `features/switcher/src/view.rs`).

**Dialogs.** Normal 480 × 368 · Tall 480 × 600 · Large 680 × 600 · XLarge 880 × 680 ·
Fullscreen window − 32. Width clamps to window − 32, height to window − 96. Radius 12.
Header and footer padding 16, footer gap 8, close button 20 × 20 radius 4. Form dialogs
paint layer-01, list dialogs and the palette paint `bg-base`
(`packages/ui/src/overlays/dialog/dialog.css`).

**Menus and popovers.** Menu surface: layer-01, radius 6, 2 px padding, min width 160,
floating elevation; rows 28 high, radius 4, 12 px before the label and 6 after the
check, 8 between slots; group title 12 / 18 faint; separator 1 px. List surface (model
dialogs): radius 12, 6 px inset, rows 32 high 2 apart, radius 6, 8 before the check
(`opencode-ui/src/popover/mod.rs`). Composer suggestion popover: 28 rows, 320 max height,
8 above the composer.

**Toasts.** 320 wide, radius 8, 12 padding, layer-01 with floating elevation, grid
16 / 1fr / 20, title 13 / 20 · 530, description 13 / 20 · 440 muted, stack offset 9.5 px
with a 5% scale per toast behind (`packages/ui/src/feedback/toast/toast.css`).

**Badges, buttons, inputs.** Tag: 16 high, radius 2, 11 / 1 · 530 · +0.05, 0.5 px border;
the standard appearance is 18 high with radius 2 and 13 px text. Button: 24 / 28 / 32
high, padding 9 / 11 / 15, radius 6 (4 when small), 13 / 20 · 530 · −0.04, tabular
figures, gap 6. Icon button: 20 / 24 / 28, radius 4 / 6. Text input: 24 / 28 / 32 high,
280 wide, radius 6, 8 px inner padding, focus outline in `border-border-focus`.

**Empty and loading.** List empty state 32 / 48 padding, centred, 14 px weak text; palette
and picker empty states 120 high; connect steps empty 120. The loader is a 900 ms linear
ring; the activity spinner is a 14 px Soft Radar glyph.

## 6. Copy and tone

Every user-visible string is an i18n key (`packages/ui/AGENTS.md`); English is the
designer-written source copy and translations land separately.

- Sentence case, short labels: "Zoom in", "Expand all", "Collapse all", "Render anyway",
  "Create Git repository" (`packages/ui/src/i18n/en.ts`).
- Progress uses an ellipsis, not a sentence: "Loading…", "Creating Git repository…".
- Counts use `plural(baseKey, count, params)`; never hand-built plurals.
- Errors name what happened, the cause when known, and the next action.
- Settings copy explains the consequence in one or two sentences, with inline accent links.

Goofs Factory wording, from `docs/Desktop Plan.md`: **goofs**, **library**, **customize**,
**integrations**, **control panel**.

## 7. Motion

Transform and opacity only; never layout. Instant where the app says so: hover-revealed
controls use `Anim::INSTANT` (`opencode-ui/src/style.rs`).

| Motion | Value | Source |
|---|---|---|
| Input background / shadow | 85 ms ease-out | `forms/text-input/text-input.css` |
| Tab colour | 120 ms ease | `navigation/tabs/tabs.css` |
| Tab label colour | 150 ms `cubic-bezier(.2,.8,.2,1)` | `navigation/tabs/tabs.css` |
| Toast transform | 280 ms `cubic-bezier(.2,0,0,1)` | `feedback/toast/toast.css` |
| Toast opacity / shadow | 160 ms ease-out | `feedback/toast/toast.css` |
| Loader ring | 900 ms linear | `feedback/loader/loader.css` |
| Pulse | 2 s ease-in-out infinite | `styles/animations.css` |
| Popover open / close | 0.12 s, close 80% of it | `opencode-ui/src/popover/motion.rs` |
| Dialog in / out | scale 0.96, spring 0.2 s / 0.15 s, bounce 0 | `opencode-ui/src/dialog.rs` |
| Titlebar pill | open 0.3 s bounce 0.12, close 0.22 s | `plugin_host/ui/titlebar_pill.rs` |
| Dock morph | spring 0.4 s | `session-view/src/dock/knobs.rs` |
| Row growth / actions tail | spring 0.32 s / 0.34 s | `session-view/src/knobs.rs` |
| Image flight | spring 0.20 s | `session-view/src/knobs.rs` |
| Question feedback | 0.12 s ease | `session-view/src/dock/question/classic.rs` |
| Working fade | exit 0.06 s, enter 0.12 s | `session-view/src/working/fade.rs` |
| UI springs | `omega` 26, `zeta` 0.86; `fromDuration(0, {duration: .42, bounce: .18})` | `packages/ui/src/motion/README.md` |

Reduced motion is honoured: `:root[data-motion="reduce"]` kills toast transitions, and
the Spring and WAAPI helpers settle instead of travelling.

## 8. Screen sketches for Goofs Factory

Built on the OpenCode grammar: 240 sidebar + radius-10 main panel, 28 rows, 13 / 16 UI
text, 12/6 corner radius, 0.5 px rings, 696 session column, 720 dock, 320+ side pane.

### 8.1 Dashboard / Library

```text
┌ titlebar 48 (mac) / 44 (win, linux) ──────────────────────────────────────────────┐
│ ⌘ app menu · ⌕ Search · … · tabs · ⚙                                                    │
├ sidebar 240 (bg-deep, rows 28) ────┬ main panel radius 10 (bg-base, raised) ─────────┤
│ Goofs Factory                      │ ⌕ Search library…                    ⌘K        │
│ ── LIBRARY ──                      ├─────────────────────────────────────────────────┤
│ ★ Featured                         │ ┌ projects rail 256 ┬ sessions column 720 ───┐ │
│ ▸ Curated                           │ │ All goofs          │ Today                   │ │
│ ▸ My goofs                          │ │ Installed          │ [avatar] Goof name      │ │
│ ── WORKSPACE ──                     │ │ Curated            │ one-line description    │ │
│ + New goof                  ⌘N     │ │ Drafts             │ ● live · 12:04           │ │
│ ▸ Customize AI              ⌘/     │ │                    │                         │ │
│ ⚙ Settings                 ⌘,     │ │                    │ [preview cards 8r]      │ │
│ ── ──                              │ │                    │                         │ │
│ ● Twitch connected                  │ │                    │                         │ │
│                                    │ └────────────────────┴─────────────────────────┘ │
│                                    │ footer: Settings · Help                         │
└────────────────────────────────────┴──────────────────────────────────────────────────┘
```

### 8.2 Goof Studio + Preview

```text
┌ titlebar: tabs (Goof · Preview · Files · Logs) ────────────────────────────────────┐
├ sidebar 240 ─────────┬ main panel radius 10 ──────────────────────────────────────────┤
│ ▸ My goofs           │ header 48: project › Goof name        ● live   ⋯   [Preview]  │
│ • goof name          ├──────────────┬──────────────────────────────────────────────────┤
│ + New goof           │ chat column  │ preview pane (min 320, grows)                    │
│                      │              │ ┌────────────────────────────────────────────┐ │
│                      │ timeline     │ │ 16:9 overlay preview, radius 10              │ │
│                      │ prose 14/22.4│ │                                            │ │
│                      │              │ └────────────────────────────────────────────┘ │
│                      │ cards 8r     │ [Refresh] [Open in browser]                       │
│                      │ rows 28      │ ┌ events strip (layer-01, 8r) ───────────────┐ │
│                      │              │ │ 13/20 rows · 28 high                      │ │
│                      │              │ └────────────────────────────────────────────┘ │
│                      │              │ tabs 52: Preview · Events · Tests · Snapshots       │
│                      ├──────────────┴──────────────────────────────────────────────────┤
│                      │ composer dock 720 (12 inset), radius 10, max 180               │
│                      │ Ask anything…   + Attach  Build ▾  [↑ 28]                      │
└──────────────────────┴────────────────────────────────────────────────────────────────┘
```

### 8.3 Customize AI Session

```text
┌ titlebar: app menu · ⌕ · Goofs · tabs [Customize] ──────────────────────────────────┐
├ sidebar 240 ─────────┬ main panel radius 10 ──────────────────────────────────────────┤
│ + New session        │ header 48: workspace / Customize              [Files changed 4]  │
│ ▸ Goofs              ├──────────────────────────────────┬───────────────────────────────┤
│ ▸ Themes             │ column 696, sides 24             │ side pane (min 320)           │
│ ▸ Agents             │                                  │ Files changed / Preview        │
│                      │ user bubble 14/21, right,        │ tabs 52 · rows 28              │
│                      │ max 570.5                       │                               │
│                      │                                  │                               │
│                      │ assistant prose 14/22.4         │                               │
│                      │ tool card layer-01, radius 8     │                               │
│                      │ diff + / − wash                 │                               │
│                      │                                  │                               │
│                      ├──────────────────────────────────┤                               │
│                      │ composer dock 720 (12 inset)    │                               │
│                      │ / commands · @ context           │                               │
│                      │ + Customize ▾  Model ▾  Mic ↑    │                               │
└──────────────────────┴──────────────────────────────────┴───────────────────────────────┘
```

### 8.4 Settings / Integrations

```text
┌ titlebar / back ──────────────────────────────────────────────────────────────────────┐
│ main panel radius 10 (bg-base)                                                         │
│ ┌ centred max 1056, px 24 ───────────────────────────────────────────────────────────┐ │
│ │ rail 240–256                 │ page column                                        │ │
│ │ ‹ Back to app                │ Integrations                                       │ │
│ │ ⌕ Search settings            │ Connect Twitch, OBS, TTS and the model gateway       │ │
│ │ CLIENT                       │ ┌ card layer-01, radius 8, px 20 ──────────────────┐ │ │
│ │ General                      │ │ Twitch        ● Connected      [Manage]         │ │ │
│ │ Appearance                   │ │ OBS           [Connect]                        │ │ │
│ │ Notifications                │ │ TTS           ● Ready                           │ │ │
│ │ Shortcuts                    │ │ LLM           [Manage]                          │ │ │
│ │ INTEGRATIONS                 │ └─────────────────────────────────────────────────┘ │ │
│ │ ▸ Integrations               │ [keychain note, 13/18 muted]                       │ │
│ │ ▸ Models                     │ ┌ danger card ────────────────────────────────────┐ │ │
│ │ ▸ Projects                   │ │ Remove integration                              │ │ │
│ │                              │ └─────────────────────────────────────────────────┘ │ │
│ └──────────────────────────────┴──────────────────────────────────────────────────────┘ │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

## 9. Goofs Factory chrome accent

Goofs Factory uses OpenCode blue `#3b5cf6` as its single chrome accent in both themes, matching
the v2 tokens and `packages/overlay-primitives/src/tokens.ts`. The old brand green is not part of
the desktop chrome. Contrast (WCAG 2.x): primary button text `#ffffff` on accent `#3b5cf6` is
5.19:1; accent text on canvas / layer 1 is 5.19 / 4.97:1 in light (`#3b5cf6`) and 9.63 / 8.26:1
in dark (`#a2bcff`).

## 10. Source map

| Area | Files |
|---|---|
| v2 tokens | `packages/ui/src/styles/tokens/colors.css`, `packages/ui/src/styles/tokens/theme.css` |
| v1 tokens, type scale, radii | `packages/ui/src/styles/theme.css` |
| Base reset, focus ring | `packages/ui/src/styles/base.css` |
| Default theme | `packages/desktop/apps/desktop/assets/theme.json`, `assets/themes.json` |
| Theme resolution (TS) | `packages/ui/src/theme/v2/mapping.ts`, `packages/ui/src/theme/types.ts` |
| Palette (Rust) | `packages/desktop/crates/opencode-ui/src/palette.rs` |
| Type, layout metrics (Rust) | `packages/desktop/crates/opencode-ui/src/style.rs` |
| Focus ring (Rust) | `packages/desktop/crates/opencode-ui/src/focus.rs` |
| Dialogs and palette metrics | `packages/desktop/crates/opencode-ui/src/dialog.rs` |
| Menus and popovers | `packages/desktop/crates/opencode-ui/src/popover/mod.rs`, `popup/mod.rs` |
| Component CSS | `packages/ui/src/{actions,forms,navigation,overlays,feedback,data-display,components}/**/*.css` |
| Shell layout | `packages/desktop/apps/desktop/src/shell/view/{chrome,sidebar,home,titlebar}.rs` |
| Panels | `packages/desktop/features/panels/src/{width.rs,view/strip.rs}` |
| Palette feature | `packages/desktop/features/switcher/src/view.rs` |
| Motion | `packages/ui/src/motion/README.md`, `packages/desktop/crates/opencode-ui/src/popover/motion.rs` |
| Copy | `packages/ui/src/i18n/en.ts`, `packages/ui/AGENTS.md` |
