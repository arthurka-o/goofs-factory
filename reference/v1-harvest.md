# v1 harvest

The first MVP build was deleted (see [Implementation Plan](../docs/Implementation%20Plan.md) — it
encoded one goof into the shared packages). These three fragments were the only things inside the
deleted files worth keeping: each cost real effort to get right and none of them depend on the old
contract. Everything else either survived in place or wasn't worth carrying.

Kept as markdown, not `.ts`, so no build or typecheck picks it up.

---

## 1. Audio-reactive animation math

From `apps/web/src/app/overlay/[streamerId]/[token]/OverlayClient.tsx`. Destination:
`@goofs/overlay-primitives`'s `SpeakingAvatar`, where it becomes the shared motion treatment for
every TTS-driven goof rather than one page's local detail.

Verified working against real (placeholder) audio in the first build.

```ts
// Graph: <audio> -> MediaElementAudioSourceNode -> AnalyserNode -> destination
const ctx = new AudioContext();
const source = ctx.createMediaElementSource(audioEl);
const analyser = ctx.createAnalyser();
analyser.fftSize = 256;
source.connect(analyser);
analyser.connect(ctx.destination);

// Per frame: RMS of the time-domain data, decay-smoothed, driving a CSS transform.
const data = new Uint8Array(analyser.frequencyBinCount);
analyser.getByteTimeDomainData(data);
let sumSquares = 0;
for (const v of data) {
  const centered = (v - 128) / 128;
  sumSquares += centered * centered;
}
const rms = Math.sqrt(sumSquares / data.length);

// Decay smoothing so motion doesn't jitter frame to frame.
amplitude = amplitude * 0.7 + rms * 0.3;

const scale = 1 + Math.min(amplitude * 1.5, 0.35);
const lift = Math.min(amplitude * 40, 12);
el.style.transform = `scale(${scale}) translateY(-${lift}px)`;
```

Plus: `transition: transform 60ms linear` on the element, and reset to
`scale(1) translateY(0)` on the audio's `ended` event rather than waiting for decay.

**On re-use**: the constants (`0.7`/`0.3` smoothing, `1.5`/`0.35` scale, `40`/`12` lift, `60ms`)
become motion tokens, not literals — that's the whole point of the graphics library.

OBS Browser Source quirk worth carrying over: set `background: transparent` and `overflow: hidden`
explicitly on the overlay root; don't rely on OBS's own defaults reaching child elements.

---

## 2. Banned-API lint rules

From `packages/codegen/src/validate.ts`. Destination: the new validation step, which extends this
with the view-layer rules (no `dangerouslySetInnerHTML`, no raw DOM access, no raw color/dimension
literals) and the cross-file coherence checks.

Run via `eslint`'s `Linter` in-process with `@typescript-eslint/parser` — no config file, no disk
round-trip.

```ts
rules: {
  "no-restricted-globals": ["error", "fetch", "XMLHttpRequest"],
  "no-restricted-syntax": [
    "error",
    { selector: "ImportExpression",
      message: "Dynamic import() is banned — only static imports from the goof SDK are allowed." },
    { selector: "ImportDeclaration[source.value=/^(node:)?(http|https|fs|child_process)$/]",
      message: "Direct network/filesystem/process access is banned — use the goof SDK instead." },
    { selector: "CallExpression[callee.name='require']",
      message: "require() is banned — only static imports from the goof SDK are allowed." },
  ],
}
```

Filter to `severity === 2` and format as `line N: message` — the repair loop feeds these back to
the model, so the line number matters.

---

## 3. Opt-in viewer pool logic

From `packages/primitives/src/pool.ts`. Destination: `platform-primitives`, behind
`GoofContext.pool`. The logic survives; the signature changes (no `streamerId` argument — the
context is already scoped).

```ts
const entries = new Map<string, Viewer>();   // keyed by userId, so double-!play is idempotent
const trigger = command.trim().toLowerCase();

chatSource.onMessage((msg) => {
  if (msg.text.trim().toLowerCase() !== trigger) return;
  if (entries.has(msg.userId)) return;
  entries.set(msg.userId, {
    userId: msg.userId,
    userLogin: msg.userLogin,
    displayName: msg.displayName,
  });
});
```

`pickRandom` returns `null` on an empty pool rather than throwing — a goof calling reroll before
anyone has opted in is normal, not an error.

Design note worth preserving: the pool is **opt-in via chat command**, never the raw `chatters`
API. Being TTS'd and shown on stream is high-visibility, so consent-by-opt-in is the default;
`chatters` stays a documented fallback if a pool runs dry.
