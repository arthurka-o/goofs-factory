# @goofs/overlay-runtime

The trusted overlay shell, the sandbox bridge for the view iframe, the draw-only scene renderer
and the host owned audio engine. The desktop server serves the shell document; the shell boots
from the configuration the host injects.

## Layout

| File | Role |
|---|---|
| `src/shell.ts` | boots the shell: privileged canvas, iframe mount, audio bridge, socket, health |
| `src/sandbox.ts` | the sandboxed iframe: document build, nonce handshake, port traffic |
| `src/scene.ts` | the scene renderer: entity store, backends, quality tiers, summaries |
| `src/backends/pixi.ts` | the pixi webgl2 backend; it is built into its own module |
| `src/backends/raw-webgl.ts` | the raw webgl2 instanced lane |
| `src/backends/canvas2d.ts` | the canvas 2d fallback for small scenes |
| `src/protocol.ts` | the envelope types, the strict validators and the scene contract |
| `src/gfsb.ts` | the binary batch decoder |
| `src/recipe.ts` | the declarative visual recipes |
| `src/audio.ts` | the audio engine and the cue policy |
| `src/ws.ts` | the instance socket and the host event parser |
| `src/config.ts` | the boot configuration contract |
| `src/csp.ts` | the content security policies and the document templates |
| `src/preview.ts` | the preview harness: state chips, error log, scene summary |
| `scripts/build.mjs` | esbuild: `dist/shell.js`, `dist/pixi.backend.js`, `dist/assets.json` |
| `scripts/selfcheck.mjs` | the contract self check (hash vectors, batch round trip, validators) |

## Boot configuration

The host injects the configuration as the global `window.__GOOFS_OVERLAY_CONFIG__` or as the json
data block `#goofs-overlay-config` in the shell document. `src/config.ts` validates it and rejects
every unknown field.

```json
{
  "instanceId": "instance-1",
  "nonce": "0123456789abcdef0123456789abcdef",
  "viewScriptUrl": "/obs/instance-1/assets/view",
  "initialState": { "score": 0 },
  "controls": { "paused": false },
  "sceneSpec": { "version": 1, "kind": "sprites", "capacity": 1000 },
  "theme": { "color": { "bg": "#161616" } },
  "wsUrl": "ws://127.0.0.1:41234/ws/obs/instance-1",
  "audioEnabled": true,
  "assets": { "chime": { "mime": "audio/mpeg", "url": "/obs/instance-1/assets/chime" } },
  "audioCues": ["chime"],
  "backend": "auto",
  "quality": "auto"
}
```

`assets`, `audioCues`, `backend` and `quality` are optional; the rest is required. A cue that is
not in `audioCues` is denied, and a cue without an asset url cannot be fetched.

## The shell document

The desktop server serves this document at `GET /obs/<instance>`. The policies below come from
`src/csp.ts`; the server sends them as response headers.

```html
<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Goofs overlay</title>
<script type="application/json" id="goofs-overlay-config">{ ...the boot configuration... }</script>
<style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden}
#goofs-scene-canvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none}
#goofs-view-root{position:fixed;inset:0;width:100%;height:100%}
#goofs-view-frame{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent}
</style>
<script src="/obs/instance-1/assets/<hash>" defer></script>
</head>
<body>
<canvas id="goofs-scene-canvas"></canvas>
<div id="goofs-view-root"></div>
</body>
</html>
```

Shell header policy (`shellCsp(port, nonce)` adds the per-mount nonce so the srcdoc view inherits
a policy that permits its inline nonce script):

```
default-src 'none'; script-src 'self' 'nonce-<nonce>'; style-src 'self' 'unsafe-inline';
img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:<port>;
frame-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none';
```

The shell script is the only script the page loads, and the pixi backend is a second module it
imports on demand from the hashed URL in `#goofs-pixi-backend`. Both are served from
`dist/assets.json`, whose `id` is the sha256 of the file.

## The view document

`src/sandbox.ts` builds the view document and hands it to the iframe as `srcdoc`. The iframe
carries `sandbox="allow-scripts"` without `allow-same-origin`, so its origin is the string
`"null"` and it cannot reach the parent. The document inlines the compiled view bundle.

```
default-src 'none'; script-src 'nonce-<nonce>'; style-src 'unsafe-inline'; img-src data: blob:;
media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; child-src 'none';
worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none';
```

The nonce is 128 random bits in hex, one per mount. It rides in the CSP, in
`window.__GOOF_BOOT__` inside the view and in the hello message, so a message from another frame
is rejected.

The handshake: the shell creates a `MessageChannel`, posts `{ tag: "hello", protocol: 1, nonce,
theme, viewport }` to the iframe window and transfers one port. The view answers `{ tag: "ready",
protocol: 1, nonce, fingerprint, bundleHash, usedPrimitives, usedAssets, usedAudioCues }` over that
port. Every later message travels over the port only.

## The message envelopes

The tag set is the frozen one from `docs/Implementation Contracts.md`; `src/protocol.ts` holds the
types and the strict validators.

| Direction | Tags |
|---|---|
| host to view | `hello`, `state`, `controls`, `resize`, `error`, `audio`, `scene.mount`, `scene.spec`, `scene.batch`, `scene.summary` |
| view to host | `ready`, `error`, `audio`, `scene.mount`, `scene.spec`, `scene.batch`, `scene.summary`, `asset.request` |

Bounds: strings up to 4096 characters, error stacks up to 16 KiB, arrays up to 1024 entries, a
state publish up to 256 KiB, asset bytes up to 8 MiB, a request id is a uint32 that must grow per
sender, rect coordinates are finite within ±100000 and a layer z is within ±1024.

`asset.data` is the one addition: the frozen tag set has no answer to `asset.request`, so the
shell sends `{ tag: "asset.data", requestId, assetId, mime?, bytes?, error? }` over the port.
Bytes carry the payload; `error` reports a refusal without a payload.

## The binary batch frame

`src/gfsb.ts` decodes the `GFSB` frames the logic publishes. Little endian throughout.

| Offset | Size | Field |
|---:|---:|---|
| 0 | 4 | magic `0x42465347` |
| 4 | 1 | version = 1 |
| 5 | 1 | frame type = 1 |
| 6 | 2 | flags; bit 0 marks a full snapshot |
| 8 | 32 | scene id, ascii, nul padded |
| 40 | 4 | generation |
| 44 | 4 | sequence |
| 48 | 4 | logic tick |
| 52 | 1 | operation count, at most 64 |
| 53 | 1 | column mask: x, y, scale, rotation, rgba, frame, depth |
| 54 | 2 | reserved |
| 56 | 4 | payload bytes |
| 60 | 4 | reserved |

Each operation starts with an 8 byte header: the op code (1 upsert, 2 update, 3 remove, 4 clear),
the flags, the entity count and 4 reserved bytes. An upsert or an update carries the entity ids
first and then the column values of every entity, in column mask order. The columns of one entity
are x, y, scale, rotation, rgba, frame and depth; that block is padded to a four byte boundary, so
a full row is 32 bytes with the id. A frame whose length only matches the unpadded layout is
accepted as well; anything else is dropped as a bounded health event.

A full snapshot frame carries one upsert operation and replaces the scene. An update patches only
the columns of its mask and ignores unknown ids.

## The scene summary

The summary is computed from the validated spec, the records, the layer order and the tier, never
from the pixels. The spec hash is the FNV-1a-64 of the canonical json of the spec (sorted keys, no
whitespace). The entity hash is the FNV-1a-64 of the packed 32 byte records of the visible records
sorted by depth and entity id. The bounds are the float32 extremes of the visible records.

## The backends and the tiers

The renderer picks the first backend that initialises: pixi webgl2, then the raw webgl2 instanced
lane, then canvas 2d. The tier caps the instance count, the device pixel ratio and the recipe rate.

| tier | instances | dpr | recipe hz | draw scale |
|---|---:|---:|---:|---:|
| high | capacity | 2 | 60 | 1 |
| medium | 60 % | 1.5 | 30 | 0.75 |
| low | 30 % | 1 | 30 | 0.5 |
| potato | 10 % | 1 | 15 | 0.35 |

The tier controller watches the frame interval: two windows of two seconds above 8 ms lower the
tier, twenty seconds below 4 ms raise it, and a pinned tier is never changed. A lost context stops
the drawing, keeps the last full snapshot per scene and rebuilds the backend on restore; a scene
without a snapshot asks the host for a resync over the socket.

## The audio rules

The view asks the shell over the port; it never touches WebAudio. The shell checks the cue
against the manifest allowlist, allows at most 8 starts per second and 4 concurrent voices, and
plays the bytes the host provided through WebAudio when the context runs, through an audio element
otherwise. The answer carries `{ ok, code }` with the codes `played`, `blocked`, `denied`,
`not_found`, `bad_cue`, `rate_limited` and `unsupported`.

## The socket

The shell connects to `wsUrl` and reconnects with a bounded backoff. Text messages carry `state`,
`controls`, `theme`, `resize`, `scene.spec`, `scene.command`, `error`, `audio` and `pong`; scene
batches arrive as binary WebSocket messages carrying the raw `GFSB` frame. It sends `hello`,
`overlay.ready`, `overlay.failed`, `view.error`, `scene.backend`, `scene.status`,
`scene.quality`, `scene.context`, `scene.resync.request` and `audio.event`.

## Build and run

```
pnpm --filter @goofs/overlay-runtime build      # dist/shell.js, dist/pixi.backend.js, dist/assets.json
pnpm --filter @goofs/overlay-runtime typecheck
pnpm --filter @goofs/overlay-runtime selfcheck  # the contract self check
pnpm --filter @goofs/overlay-runtime dev        # the dev preview on 127.0.0.1:4319
```

The build falls back to the esbuild copy in `/tmp/opencode/pnpm-probe` when the workspace has no
install yet, and it writes a stub pixi module when pixi is missing so the shell falls back to the
raw webgl2 lane. The dev preview serves the built shell, a demo view and a host panel; it takes
`?backend=raw-webgl2` or `?backend=canvas2d` to exercise the fallbacks.
