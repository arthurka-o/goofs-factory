# Browser harness

The half of the product no in-process test can reach: speech delivered as bytes over HTTP,
played by a media element, read by an `AnalyserNode`, and written to a transform.

```
pnpm test:browser          # from the repo root
```

One-time setup, if Playwright's Chromium isn't already on the machine:

```
pnpm --filter @goofs/browser-tests exec playwright install chromium
```

It needs no credentials and spends nothing metered — `TTS_PROVIDER=fixture` returns checked-in
real speech for any text, which is the whole reason that provider exists. Runs in about 20
seconds against a scratch database in a temp directory, on ports the OS hands out, so it never
touches `data/` and never claims a port something else is on.

It runs fine with `pnpm dev` up, which took two attempts to get right. Next keeps a dev-server
lock inside `distDir` and refuses to start a second server against it, so the harness needs its
own — `apps/web/.next-harness`, via `NEXT_DIST_DIR`. That setting has to be a *relative* path:
Next resolves it inside the app directory, so an absolute temp path silently produces
`apps/web/tmp/...`. And Next rewrites the tracked `next-env.d.ts` to name whichever `distDir`
last ran, so the harness captures that file before starting and restores it on the way out.

## What it asserts

1. **A spoken chat message visibly animates the selected viewer's avatar.** Spotlight, end to
   end: `!play` → reroll → the viewer's next message is voiced → the avatar's transform is
   sampled every animation frame for two seconds.
2. **Each avatar moves to its own voice, and both move at once.** M4's second "done when".
3. **The overlay reports a line's end back up the instance socket.** The browser half of
   `tts.speak(text, { await: true })`, and the only place in the product where the page tells
   the runtime something. In-process tests drive the director's side of it and cannot prove a
   media element's `ended` ever reaches a socket; this asserts the frame is actually sent.

   It works by *supersession* rather than by waiting for a line to finish. The checked-in
   speech fixture is sixteen seconds long whatever the text, so playing one out would cost
   more than every other assertion here combined — but a second line for the same speaker
   stops the first where it stands, and the overlay reports that ending identically. Verified
   to fail when the send is removed.

## Why there is a third goof in here

`fixtures/duet` is a two-speaker bundle, seeded *only* by this harness. It is not a third
contract goof — the two-goof rule is about the platform not being shaped like any one goof, and
this is a fixture for one specific claim. It exists because nothing in `goofs/` voices two
speakers at once: spotlight speaks as one, bingo does not speak. The per-speaker analyser demux
was real code with no caller, which is exactly the shape of thing that is wrong without anyone
noticing.

It is seeded through the runtime's own `seedGoofBundle`, not a lookalike, so the harness cannot
pass against a seeding path the product does not use.

## Why the alpha-only press carries the two-speaker test

"Both avatars moved" is satisfied by a single global amplitude fanned out to every subscriber —
the exact design the per-speaker analysers replace. Only a speaker that stays *still* while
another one talks can tell the two apart, so the test voices alpha alone first and asserts
bravo's transform never leaves rest.

## What these tests are known to catch

Verified by breaking each one and watching the suite go red:

- **Per-speaker routing collapsed into a shared amplitude** (`OverlayAudio.emit` fanning out to
  every listener set) — caught by the two-speaker test, `bravo` peaking at 1.27 instead of 1.
- **The CORS grant removed from `/tts/*`** — caught by both tests. This is the documented trap
  where the analyser reads a cross-origin stream as pure silence, and it presents as *audible
  speech with a motionless avatar and no error anywhere*.

And one it does **not** catch deterministically: reverting the detached-media-element fix (not
appending the `<audio>` to `document.body`) leaves both tests passing, because whether Chrome
collects the element mid-`play()` is a GC race that headless Chromium did not lose here. The
tests assert the observable end state — speech reaching the analyser and moving the avatar — so
they fail whenever that bug actually fires; they are not a deterministic guard against the race
itself.

## Measurements, for comparison when something drifts

Sampled at 1280×720, two seconds per press, ~121 frames each:

| | frames | peak scale | distinct transforms |
|---|---|---|---|
| spotlight, one line | 122 | 1.251 | 118 |
| duet, alpha alone | 121 | alpha 1.250, **bravo 1.000** | — |
| duet, both at once | 121 | alpha 1.300, bravo 1.239 | 118 / 117 |
