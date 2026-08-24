# Overlay effects — research note

> **Temporary. Delete this file when the effect vocabulary lands.** It is a research result
> with a shelf life, not a design doc: once `Effect` exists in `@goofs/overlay-primitives`, its
> doc comments are the truth and this note is a stale second copy. Nothing links here.

## Why this exists

A streamer asked for a viewer's nickname "engulfed in flames". The generated view did this:

```tsx
const flameStyle = { ...motion("emphasis"), fontSize: tokens.font["2xl"] };
<div style={flameStyle}>🔥🔥🔥</div>
<SpeakingAvatar speaker="burningViewer" name={...} />
<div style={flameStyle}>🔥🔥🔥</div>
```

Not laziness — the correct move given the vocabulary. There are no flames, no particles, no
looping motion in the library, and `motion()` returns CSS *transitions*, so that markup does not
animate at all. Emoji in a bare `<div>` was the only affordance left.

## The finding: no library gives you fire

`@tsparticles/preset-fire` is the only package on npm with the word, and it is 200 ember
particles over a hardcoded opaque `radial-gradient(#4a0000, #000)` — its own README says "a faded
red to black background with particles colored like fire and ash sparks". Opaque fails the
transparent-overlay constraint outright, and embers are not flames.

Every CSS collection is an **entrance/exit/hover** library — animate.css, magic.css, CSShake,
hover.css, Animista. We need **ambient loops**. Near-zero overlap, and all five are unmaintained.

## The route that is not hand-animating

**Fire and smoke: CC0 sprite sheets.** Transparent PNG strips from OpenGameArt (*Animated Fire*,
*WGStudio Fire Animation Loop* — 64/128/256px, 25–75 frames, CC0, no attribution, no audit),
played with `animation: flame 1s steps(N) infinite` on `background-position`. One texture upload,
GPU-composited, near-free per frame. Tint via `mask-image` over a token-coloured background so it
takes `var(--goof-color-*)` rather than the asset's baked palette. Serve from
`apps/web/public/effects/` — same origin, so not an external fetch, and base64-inlining would put
every sprite in every view chunk.

**Everything else: hand-written `@keyframes`.** Glitch, neon, lightning, rain, sparkle, shake,
glow, drift — all `transform`/`opacity`/`filter`, compositor-only, ~150 lines total. Less work
than adapting any library, because none of them has these. `motion.ts` has no keyframes today
only because inline styles cannot express them; the fix is one `<style>{KEYFRAMES}</style>` in
`Stage`, which needs no `document` access and lands inside the esbuild chunk.

Estimate for the full nine-effect vocabulary: **3–4 days, about one of which is fire.** No library
on the list saves any of it.

## The shape to expose

String unions, never numbers:

```tsx
export type EffectName =
  | "flames" | "smoke" | "embers" | "sparkle" | "confetti"
  | "glitch" | "neon" | "lightning" | "rain";
export type EffectIntensity = "subtle" | "normal" | "intense";

export function Effect(props: {
  name: EffectName;
  intensity?: EffectIntensity;
  /** A theme colour *name*, never a value. */
  tint?: "accent" | "danger" | "highlight" | "success";
  children?: ReactNode;
}): ReactElement;

/** Same vocabulary, whole canvas, for effects with no subject. */
export function StageEffect(props: { name: "confetti" | "rain" | "sparkle" | "embers"; ... }): ReactElement;
```

Unions because `tsc` catches `name="fyre"` and the repair loop can act on it — **and because that
is the only check there is.** `rules.ts:185` says the raw-hex/raw-px ban is *not implemented*: the
prompt states the token rule and nothing enforces it. A numeric-knob effect API would be entirely
unguarded, and a model setting eleven particle parameters badly is invisible to everything.

Tint plumbing: `Effect` sets `--goof-effect-tint: var(--goof-color-${tint})` on its wrapper and
every layer beneath reads that var, so no layer ever sees a hex. `intensity` maps to a fixed
triple we pick (opacity, count, fps cap). Two enumerable knobs, zero freeform numbers.

Keep prop types to plain strings and unions: `surface.ts` compiles this package's `.d.ts` into
the prompt, so a prop typed `ISourceOptions` would emit `import("@tsparticles/engine").ISourceOptions`
into the declaration and that unusable name reaches the model.

Also needs an `effect-*` token group — `defaultTheme` has no flame, smoke or spark colours, and
overloading `color-danger` would be wrong.

## Licence traps, worth keeping even after this file goes

- **animate.css is not MIT.** npm metadata claims it; the repo LICENSE is Hippocratic 2.1 — not
  OSI-approved, indemnity clause, mandatory Hague arbitration that terminates rights on refusal.
  GitHub reports `NOASSERTION`. Last release 2020.
- **GSAP's free licence has a clause pointed at us.** It prohibits use in "tools that allow users
  to build visual animations without code" competing with Webflow's animation building. That is a
  fair description of this product. No VFX presets anyway.
- **Rive** runtime is MIT but every `.riv` needs a human motion designer in their editor, and the
  self-contained WASM build is 5.8MB. That is the hand-authoring we are avoiding, made worse.
- **Lottie** looks best and bakes colour into the JSON — recolouring means walking layer keyframes
  at load. 198KB runtime. Avoid `@lottiefiles/dotlottie-*` entirely (1.2MB+ WASM per variant).

## Deferred, with the condition to revisit

- **tsParticles** (4.3.2, MIT, 380k/wk, healthy, real presets, transparent by default) for
  confetti / firefly / fireworks when those need to be genuinely particulate. Blocked on bundling:
  `overlay-primitives/src/index.ts` is a barrel and `loader.ts` builds with `outfile` + `bundle`,
  which cannot code-split — so it lands ~120KB in *every* view chunk, including goofs with no
  effects. A dynamic `import()` does not help; it gets inlined. Taking it means moving the loader
  to `splitting: true` + `outdir` and changing the chunk-serving route. If confetti is the only
  particle we ever want, **canvas-confetti** (ISC, 24KB, zero deps) is the better trade.
  If we do take it: `pauseOnBlur: false` and `pauseOnOutsideViewport: false` — an OBS Browser
  Source does not reliably have focus, and the defaults would freeze the effect live on stream.
- **vfx-js** has the best glitch vocabulary anywhere and attaches cleanly only to `<img>`/`<video>`;
  arbitrary HTML needs Chrome's unflagged HTML-in-Canvas, and its sizing rules exclude
  content-sized elements — which is exactly what a `NameTag` is. Revisit when that ships.
- **Animated SVG `feTurbulence`** is the CodePen answer for realistic fire and rasterizes on the
  CPU every frame. Not on a machine that is simultaneously encoding video.

## The bigger gap this exposed

The scenario draft promised *"their nickname surrounded by animated flames"* and nothing objected.
Triage is told what the platform can **do** — `implementedCapabilities()`, `controlKinds()` — and
nothing about what it can **look like**. So a sentence can promise a visual the library cannot
draw, get approved, reach codegen, and leave the model faking it. Capabilities have a gate; the
component vocabulary does not. Feeding the component and effect names into the triage and
drafting prompts would make that sentence either honest or refused.

## First slice

Smaller than the full vocabulary, and it is what unblocks the goof that prompted this: keyframe
injection in `Stage`, the `Effect` wrapper with its tint plumbing, one flame sprite sheet, and the
two gate prompts learning the vocabulary. Roughly a day.
