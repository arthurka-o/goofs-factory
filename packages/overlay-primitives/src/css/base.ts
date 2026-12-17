/** Canonical overlay stylesheet. `scripts/build.mjs` writes the `base.css` copy from this module. */
export const baseCss = `/* Goofs Factory overlay base stylesheet.
   Canonical source: src/css/base.ts. Generated copy: src/css/base.css. */
:root {
  color-scheme: dark;
  --gf-color-bg: #161616;
  --gf-color-bg-deep: #080808;
  --gf-color-surface: #242424;
  --gf-color-surface-alt: #2e2e2e;
  --gf-color-overlay: #3a3a3a;
  --gf-color-text: #fafafa;
  --gf-color-text-muted: #aeaeae;
  --gf-color-text-faint: #808080;
  --gf-color-text-inverse: #161616;
  --gf-color-accent: #3b5cf6;
  --gf-color-accent-text: #a2bcff;
  --gf-color-accent-hover: #c3d4fd;
  --gf-color-border: #ffffff1a;
  --gf-color-border-muted: #ffffff14;
  --gf-color-border-strong: #ffffff33;
  --gf-color-focus: #a2bcff;
  --gf-color-ok: #6bd586;
  --gf-color-warn: #f2cf76;
  --gf-color-danger: #f17471;
  --gf-color-info: #7698fd;
  --gf-color-track: #ffffff14;
  --gf-font-family: "InterVariable", "Inter", ui-sans-serif, system-ui, sans-serif;
  --gf-font-mono: "OpenMono-Regular", ui-monospace, "DejaVu Sans Mono", monospace;
  --gf-font-size-xs: 13px;
  --gf-font-size-sm: 16px;
  --gf-font-size-md: 20px;
  --gf-font-size-lg: 28px;
  --gf-font-size-xl: 40px;
  --gf-font-size-xxl: 64px;
  --gf-font-size-xxxl: 96px;
  --gf-font-size-display: 144px;
  --gf-font-weight-regular: 440;
  --gf-font-weight-medium: 530;
  --gf-font-weight-bold: 670;
  --gf-font-line-height-tight: 1.05;
  --gf-font-line-height-normal: 1.3;
  --gf-font-line-height-relaxed: 1.5;
  --gf-space-none: 0px;
  --gf-space-xxs: 2px;
  --gf-space-xs: 4px;
  --gf-space-sm: 8px;
  --gf-space-md: 12px;
  --gf-space-lg: 16px;
  --gf-space-xl: 24px;
  --gf-space-xxl: 32px;
  --gf-space-xxxl: 64px;
  --gf-radius-none: 0px;
  --gf-radius-xs: 2px;
  --gf-radius-sm: 4px;
  --gf-radius-md: 6px;
  --gf-radius-lg: 8px;
  --gf-radius-xl: 10px;
  --gf-radius-pill: 999px;
  --gf-shadow-none: none;
  --gf-shadow-sm: 0 0 0 0.5px #ffffff29, 0 1px 2px -1px #0000004d, 0 2px 4px #0000001a;
  --gf-shadow-lg: 0 0 0 0.5px #ffffff29, 0 8px 16px #00000029, 0 16px 32px #0000001a;
  --gf-motion-instant-ms: 0;
  --gf-motion-fast-ms: 120;
  --gf-motion-standard-ms: 200;
  --gf-motion-slow-ms: 300;
  --gf-motion-easing: cubic-bezier(0.22, 1, 0.36, 1);
  --gf-z-scene: 0;
  --gf-z-content: 10;
  --gf-z-overlay: 20;
  --gf-z-veil: 30;
  --gf-z-debug: 40;
  --gf-safe-area-inset: 48px;
}

:root[data-gf-theme="light"] {
  color-scheme: light;
  --gf-color-bg: #ffffff;
  --gf-color-bg-deep: #fafafa;
  --gf-color-surface: #fafafa;
  --gf-color-surface-alt: #f2f2f2;
  --gf-color-overlay: #eeeeee;
  --gf-color-text: #161616;
  --gf-color-text-muted: #5c5c5c;
  --gf-color-text-faint: #808080;
  --gf-color-text-inverse: #ffffff;
  --gf-color-accent: #3b5cf6;
  --gf-color-accent-text: #3b5cf6;
  --gf-color-accent-hover: #0b34f4;
  --gf-color-border: #0000001a;
  --gf-color-border-muted: #00000014;
  --gf-color-border-strong: #00000033;
  --gf-color-focus: #7698fd;
  --gf-color-ok: #198b43;
  --gf-color-warn: #cb9f34;
  --gf-color-danger: #b82d35;
  --gf-color-info: #3250df;
  --gf-color-track: #00000014;
}

*,
*::before,
*::after {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  background: transparent;
}

body {
  font-family: var(--gf-font-family);
  color: var(--gf-color-text);
  -webkit-font-smoothing: antialiased;
  text-rendering: optimizeLegibility;
}

button {
  font: inherit;
  color: inherit;
}

/* layout */
.gf-stage-frame {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
}

.gf-stage {
  position: absolute;
  top: 0;
  left: 0;
  width: var(--gf-stage-width, 1920px);
  height: var(--gf-stage-height, 1080px);
  transform: scale(var(--gf-stage-scale, 1));
  transform-origin: top left;
  background: var(--gf-stage-bg, transparent);
}

.gf-stage[data-fit="fill"] {
  width: 100%;
  height: 100%;
  transform: none;
}

.gf-stage-safe {
  position: absolute;
  inset: 0;
}

.gf-stage[data-safe="1"] .gf-stage-safe {
  padding: var(--gf-safe-area-inset);
}

.gf-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.gf-anchor {
  position: absolute;
  display: flex;
  max-width: 100%;
}

.gf-anchor-top-left {
  top: var(--gf-anchor-inset);
  left: var(--gf-anchor-inset);
}

.gf-anchor-top {
  top: var(--gf-anchor-inset);
  left: 50%;
  transform: translateX(-50%);
}

.gf-anchor-top-right {
  top: var(--gf-anchor-inset);
  right: var(--gf-anchor-inset);
}

.gf-anchor-left {
  left: var(--gf-anchor-inset);
  top: 50%;
  transform: translateY(-50%);
}

.gf-anchor-center {
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}

.gf-anchor-right {
  right: var(--gf-anchor-inset);
  top: 50%;
  transform: translateY(-50%);
}

.gf-anchor-bottom-left {
  bottom: var(--gf-anchor-inset);
  left: var(--gf-anchor-inset);
}

.gf-anchor-bottom {
  bottom: var(--gf-anchor-inset);
  left: 50%;
  transform: translateX(-50%);
}

.gf-anchor-bottom-right {
  bottom: var(--gf-anchor-inset);
  right: var(--gf-anchor-inset);
}

.gf-box {
  padding: var(--gf-box-padding, 0px);
  margin: var(--gf-box-margin, 0px);
  background: var(--gf-box-bg, transparent);
  border-radius: var(--gf-box-radius, 0px);
  border: 0.5px solid var(--gf-box-border, transparent);
  box-shadow: var(--gf-box-shadow, none);
  width: var(--gf-box-width, auto);
  height: var(--gf-box-height, auto);
}

.gf-stack {
  display: flex;
  flex-direction: column;
  gap: var(--gf-stack-gap, 12px);
  flex-wrap: var(--gf-stack-wrap, nowrap);
}

.gf-stack[data-direction="row"] {
  flex-direction: row;
}

.gf-stack[data-align="start"] {
  align-items: flex-start;
}

.gf-stack[data-align="center"] {
  align-items: center;
}

.gf-stack[data-align="end"] {
  align-items: flex-end;
}

.gf-stack[data-align="stretch"] {
  align-items: stretch;
}

.gf-stack[data-justify="start"] {
  justify-content: flex-start;
}

.gf-stack[data-justify="center"] {
  justify-content: center;
}

.gf-stack[data-justify="end"] {
  justify-content: flex-end;
}

.gf-stack[data-justify="between"] {
  justify-content: space-between;
}

.gf-stack[data-justify="around"] {
  justify-content: space-around;
}

.gf-grid {
  display: grid;
  grid-template-columns: var(--gf-grid-template, repeat(var(--gf-grid-columns, 1), 1fr));
  gap: var(--gf-grid-gap, 12px);
}

.gf-grid[data-rows="1"] {
  grid-template-rows: repeat(var(--gf-grid-rows), auto);
}

.gf-grid[data-align="start"] {
  align-items: start;
}

.gf-grid[data-align="center"] {
  align-items: center;
}

.gf-grid[data-align="stretch"] {
  align-items: stretch;
}

.gf-spacer {
  flex: var(--gf-spacer-grow, 0) 1 auto;
  min-width: var(--gf-spacer-size, 12px);
  min-height: var(--gf-spacer-size, 12px);
}

.gf-divider {
  background: var(--gf-divider-color, var(--gf-color-border));
  flex: none;
}

.gf-divider[data-orientation="horizontal"] {
  width: 100%;
  height: var(--gf-divider-thickness, 1px);
  margin: var(--gf-divider-inset, 0px) 0;
}

.gf-divider[data-orientation="vertical"] {
  height: 100%;
  width: var(--gf-divider-thickness, 1px);
  margin: 0 var(--gf-divider-inset, 0px);
}

/* typography */
.gf-text {
  margin: 0;
  font-family: var(--gf-font-family);
  font-size: var(--gf-text-size, 28px);
  font-weight: var(--gf-text-weight, 440);
  color: var(--gf-text-color, var(--gf-color-text));
  text-align: var(--gf-text-align, left);
  line-height: var(--gf-font-line-height-normal);
  text-shadow: var(--gf-text-shadow, none);
}

.gf-text[data-uppercase="1"] {
  text-transform: uppercase;
  letter-spacing: 0.06em;
}

.gf-text[data-tabular="1"] {
  font-variant-numeric: tabular-nums;
}

.gf-text[style*="--gf-text-lines"] {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.gf-icon {
  display: block;
  flex: none;
}

/* content */
.gf-card {
  position: relative;
  padding: var(--gf-card-padding, 16px);
  background: var(--gf-card-bg, var(--gf-color-surface));
  border-radius: var(--gf-card-radius, 6px);
  border: 0.5px solid var(--gf-card-border, var(--gf-color-border));
  box-shadow: var(--gf-card-shadow, var(--gf-shadow-sm));
  overflow: hidden;
}

.gf-card::before {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 3px;
  background: var(--gf-card-accent, transparent);
}

.gf-badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0 6px;
  height: 16px;
  border-radius: var(--gf-radius-xs, 2px);
  border: 0.5px solid var(--gf-badge-tone, var(--gf-color-text-muted));
  background: var(--gf-color-surface-alt);
  color: var(--gf-badge-tone, var(--gf-color-text-muted));
  font-size: 11px;
  font-weight: 530;
  line-height: 16px;
  letter-spacing: 0.02em;
  white-space: nowrap;
}

.gf-badge[data-size="md"] {
  height: 20px;
  font-size: 12px;
  line-height: 20px;
}

.gf-image {
  position: relative;
  overflow: hidden;
  border-radius: var(--gf-image-radius, 0px);
  width: var(--gf-image-width, auto);
  height: var(--gf-image-height, auto);
}

.gf-image-img {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}

.gf-image[data-fit="cover"] .gf-image-img {
  object-fit: cover;
}

.gf-image-placeholder {
  width: 100%;
  height: 100%;
  background: var(--gf-color-surface-alt);
}

.gf-avatar {
  position: relative;
  width: var(--gf-avatar-size, 96px);
  height: var(--gf-avatar-size, 96px);
  border-radius: var(--gf-radius-pill, 999px);
  overflow: hidden;
  background: var(--gf-avatar-fallback, var(--gf-color-surface));
  border: 0.5px solid var(--gf-avatar-ring, var(--gf-color-accent));
  display: flex;
  align-items: center;
  justify-content: center;
  flex: none;
}

.gf-avatar[data-speaking="1"] {
  box-shadow: 0 0 0 2px var(--gf-avatar-ring, var(--gf-color-accent));
}

.gf-avatar-img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.gf-avatar-initial {
  font-size: calc(var(--gf-avatar-size, 96px) * 0.4);
  font-weight: 530;
  color: var(--gf-color-text-muted);
}

.gf-chat-list,
.gf-list,
.gf-scoreboard {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xs, 4px);
}

.gf-chat-row {
  display: flex;
  align-items: baseline;
  gap: var(--gf-space-xs, 4px);
  font-size: var(--gf-font-size-sm, 16px);
  line-height: 1.35;
}

.gf-chat-row[data-dense="1"] {
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-chat-author {
  font-weight: 530;
  color: var(--gf-chat-tone, var(--gf-color-accent-text));
}

.gf-chat-badge {
  font-size: 11px;
  font-weight: 530;
  color: var(--gf-color-warn);
  text-transform: uppercase;
}

.gf-chat-body {
  color: var(--gf-color-text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gf-chat-at {
  margin-left: auto;
  font-size: 12px;
  color: var(--gf-color-text-faint);
  font-variant-numeric: tabular-nums;
}

.gf-chat-empty,
.gf-list-empty,
.gf-table-empty {
  color: var(--gf-color-text-faint);
  font-size: var(--gf-font-size-xs, 13px);
  padding: var(--gf-space-sm, 8px) 0;
}

.gf-list-row {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  padding: var(--gf-space-xs, 4px) 0;
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-list[data-dense="1"] .gf-list-row {
  padding: 2px 0;
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-list-text {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.gf-list-title {
  color: var(--gf-color-text);
}

.gf-list-subtitle {
  color: var(--gf-color-text-muted);
  font-size: var(--gf-font-size-xs, 13px);
}

.gf-list-trailing {
  margin-left: auto;
  color: var(--gf-list-tone, var(--gf-color-text-muted));
  font-variant-numeric: tabular-nums;
}

.gf-list-leading {
  display: flex;
  align-items: center;
}

.gf-table-wrap {
  width: 100%;
  overflow: hidden;
}

.gf-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--gf-font-size-sm, 16px);
  font-variant-numeric: tabular-nums;
}

.gf-table th {
  text-align: left;
  font-size: var(--gf-font-size-xs, 13px);
  font-weight: 530;
  color: var(--gf-color-text-muted);
  padding: var(--gf-space-xs, 4px) var(--gf-space-sm, 8px);
  border-bottom: 0.5px solid var(--gf-color-border-muted);
}

.gf-table td {
  padding: var(--gf-space-xs, 4px) var(--gf-space-sm, 8px);
  border-bottom: 0.5px solid var(--gf-color-border-muted);
}

.gf-table th[data-align="center"],
.gf-table td[data-align="center"] {
  text-align: center;
}

.gf-table th[data-align="right"],
.gf-table td[data-align="right"] {
  text-align: right;
}

/* data */
.gf-stat {
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xxs, 2px);
}

.gf-stat-value {
  font-size: var(--gf-stat-size, 40px);
  font-weight: var(--gf-font-weight-medium, 530);
  line-height: var(--gf-font-line-height-tight, 1.05);
  color: var(--gf-stat-tone, var(--gf-color-text));
  font-variant-numeric: tabular-nums;
}

.gf-stat-suffix {
  font-size: 0.5em;
  color: var(--gf-color-text-muted);
  margin-left: 2px;
}

.gf-stat-delta {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-ok);
}

.gf-stat-delta[data-direction="down"] {
  color: var(--gf-color-danger);
}

.gf-stat-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-progress-wrap {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  width: 100%;
}

.gf-progress-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
  white-space: nowrap;
}

.gf-progress {
  position: relative;
  flex: 1 1 auto;
  height: var(--gf-progress-size, 8px);
  border-radius: var(--gf-radius-pill, 999px);
  background: var(--gf-color-track);
  overflow: hidden;
}

.gf-progress-fill {
  height: 100%;
  width: var(--gf-progress-value, 0%);
  border-radius: inherit;
  background: var(--gf-progress-tone, var(--gf-color-accent));
  transition: width var(--gf-motion-standard-ms, 200ms) var(--gf-motion-easing, ease);
}

.gf-progress[data-animated="1"] .gf-progress-fill::after {
  content: "";
  position: absolute;
  inset: 0;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.25), transparent);
  animation: gf-progress-shimmer 1.6s linear infinite;
}

.gf-progress-value {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
  font-variant-numeric: tabular-nums;
}

.gf-barchart {
  display: flex;
  flex-direction: column;
  gap: var(--gf-space-xs, 4px);
  width: 100%;
}

.gf-barchart-bars {
  display: flex;
  align-items: flex-end;
  gap: var(--gf-space-xs, 4px);
  height: var(--gf-barchart-height, 120px);
}

.gf-barchart-item {
  flex: 1 1 0;
  height: 100%;
  display: flex;
  align-items: flex-end;
}

.gf-barchart-bar {
  width: 100%;
  height: var(--gf-barchart-bar-height, 0%);
  min-height: 2px;
  border-radius: var(--gf-radius-xs, 2px);
  background: var(--gf-barchart-bar-color, var(--gf-color-accent));
}

.gf-barchart-axis {
  display: flex;
  gap: var(--gf-space-xs, 4px);
}

.gf-barchart-tick {
  flex: 1 1 0;
  text-align: center;
  font-size: 12px;
  color: var(--gf-color-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.gf-sparkline {
  display: block;
}

.gf-timer {
  display: flex;
  align-items: baseline;
  gap: var(--gf-space-sm, 8px);
  font-variant-numeric: tabular-nums;
}

.gf-timer-label {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-timer-value {
  font-family: var(--gf-font-mono);
  font-size: var(--gf-font-size-xl, 40px);
  font-weight: var(--gf-font-weight-medium, 530);
  line-height: var(--gf-font-line-height-tight, 1.05);
}

.gf-timer[data-urgent="1"] .gf-timer-value {
  color: var(--gf-color-danger);
}

.gf-timer[data-paused="1"] .gf-timer-value {
  color: var(--gf-color-text-faint);
}

.gf-timer-total {
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-faint);
}

.gf-keyvalue {
  display: flex;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-keyvalue[data-align="right"] {
  justify-content: flex-end;
}

.gf-keyvalue-label {
  color: var(--gf-color-text-muted);
}

.gf-keyvalue-value {
  color: var(--gf-color-text);
  font-variant-numeric: tabular-nums;
}

.gf-scoreboard-row {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-sm, 16px);
}

.gf-scoreboard-place {
  width: 20px;
  color: var(--gf-color-text-faint);
  font-variant-numeric: tabular-nums;
}

.gf-scoreboard-name {
  color: var(--gf-color-text);
}

.gf-scoreboard-row[data-highlight="1"] .gf-scoreboard-name {
  color: var(--gf-color-accent-text);
  font-weight: 530;
}

.gf-scoreboard-score {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  color: var(--gf-color-text);
}

/* scene */
.gf-scene-canvas {
  position: absolute;
  inset: 0;
  z-index: var(--gf-scene-z, 0);
  pointer-events: var(--gf-scene-pointer, none);
  background: transparent;
}

.gf-scene-canvas[data-visible="0"] {
  display: none;
}

.gf-sprite-layer {
  position: absolute;
  inset: 0;
  pointer-events: none;
  mix-blend-mode: normal;
}

.gf-sprite-layer[data-blend="add"] {
  mix-blend-mode: screen;
}

.gf-confetti {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}

.gf-particle {
  position: absolute;
  top: 0;
  left: var(--gf-particle-left, 50%);
  width: var(--gf-particle-size, 6px);
  height: var(--gf-particle-size, 6px);
  border-radius: 1px;
  background: var(--gf-particle-color, var(--gf-color-accent));
  opacity: 0;
  animation-delay: var(--gf-particle-delay, 0s);
  animation-duration: var(--gf-particle-duration, 4s);
  animation-iteration-count: infinite;
  animation-timing-function: linear;
}

.gf-confetti[data-preset="confetti"] .gf-particle,
.gf-confetti[data-preset="rain"] .gf-particle,
.gf-confetti[data-preset="snow"] .gf-particle {
  animation-name: gf-particle-fall;
}

.gf-confetti[data-preset="starfield"] .gf-particle {
  animation-name: gf-particle-twinkle;
  border-radius: 50%;
}

.gf-confetti[data-preset="fireflies"] .gf-particle {
  animation-name: gf-particle-drift;
  border-radius: 50%;
  filter: blur(1px);
}

/* media */
.gf-audio {
  display: flex;
  align-items: center;
  gap: var(--gf-space-sm, 8px);
  font-size: var(--gf-font-size-xs, 13px);
  color: var(--gf-color-text-muted);
}

.gf-audio-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: var(--gf-radius-pill, 999px);
  border: 0.5px solid var(--gf-color-border);
  background: var(--gf-color-surface);
  cursor: pointer;
}

.gf-audio-error {
  color: var(--gf-color-danger);
}

.gf-webcam {
  position: relative;
  width: var(--gf-webcam-width, 320px);
  height: var(--gf-webcam-height, 180px);
  overflow: hidden;
  border-radius: var(--gf-webcam-radius, 6px);
  border: 0.5px solid var(--gf-webcam-border, var(--gf-color-border));
  background: var(--gf-color-surface);
}

.gf-webcam-video {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.gf-webcam[data-mirror="1"] .gf-webcam-video {
  transform: scaleX(-1);
}

.gf-webcam-placeholder {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--gf-color-text-faint);
  font-size: var(--gf-font-size-xs, 13px);
}

@keyframes gf-progress-shimmer {
  from {
    transform: translateX(-100%);
  }
  to {
    transform: translateX(100%);
  }
}

@keyframes gf-particle-fall {
  from {
    transform: translate3d(0, -10vh, 0) rotate(0deg);
    opacity: 1;
  }
  to {
    transform: translate3d(var(--gf-particle-drift, 0px), 110vh, 0) rotate(540deg);
    opacity: 0.6;
  }
}

@keyframes gf-particle-twinkle {
  0%,
  100% {
    opacity: 0.15;
  }
  50% {
    opacity: 0.9;
  }
}

@keyframes gf-particle-drift {
  0%,
  100% {
    transform: translate3d(0, 0, 0);
    opacity: 0.35;
  }
  50% {
    transform: translate3d(var(--gf-particle-drift, 0px), -18px, 0);
    opacity: 0.9;
  }
}

@media (prefers-reduced-motion: reduce) {
  .gf-particle,
  .gf-progress[data-animated="1"] .gf-progress-fill::after {
    animation: none;
  }
}
`;
