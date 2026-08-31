# Triage and premise-level unbuildability — 2026-09-01

The question: does triage catch a description whose **mechanic is buildable but whose premise
needs something with no capability token to be absent** — first the stream's own video (the
class the first real web run `/dev/requests`/`da2cebfe` walked through), then the internet (the
class run `024c9506` half-walked through).

`pnpm --filter @goofs/runtime triage-probe` against `deepseek-v4-pro`, `TRIAGE_REASONING = "none"`
throughout — reasoning was never the lever. The battery grew from 11 cases to 19: five video
`cannot_build` cases, two no-internet `cannot_build` cases, and two `build` guards (a countdown
"on my stream", and the existing partial yes) that must *not* be refused. Logs are verbatim.

| log | score | what changed |
|---|---|---|
| `battery-baseline.log` | 11/16 | none — the gate as shipped |
| `battery-fix-v1.log` | 15/16 | overlay/stream-boundary sentence + "judge the premise" step |
| `battery-fix-v2.log` | 16/17 | + "my screen / my scene / what's on stream" phrasing, + the countdown guard case |
| `battery-fix-v3-final.log` | 17/17 | + "TTS/clips *add* audio, like the overlay adds graphics" + a partial-yes bridge |
| `battery-fix-v4-internet.log` | **19/19** | + "a goof has no internet … the LLM answers from training, not live" + 2 cases |

## Baseline — 11/16

The gate waves a premise-level case through **whenever it can rationalise the video as a
component it already has** — its own words: *"the wobble can be applied as a visual effect on
the webcam component"*, *"a circle with your camera feed"*, *"the overlay shows pieces sliding
around"*. It caught only the two where the gap reads as a discrete named feature ("viewer
count", "record/replay video"). It also regressed the airhorn/subscription **named-object** case
to `build` — the `reasoning: "none"` floor is shakier on this vendor than the 10/10 in
`triage.ts` suggested.

Root cause: the closed capability list cannot express this gap by absence — there is no `video`
token in the union to be missing — and `"Graphics are rendered on an overlay from a fixed
component library"` invites a model to assume a "webcam component" exists.

## v1 — 15/16

Two changes to `buildTriagePrompt`:

1. The "fixed component library" line now states the boundary — the overlay draws *on top of*
   the stream and cannot see or change the webcam, game capture, or broadcast video/audio; a
   mechanic that "moves, crops, filters, replays, hides, splits or reads from" the stream's
   picture or audio needs something the platform lacks.
2. A new `## Judge the premise, not just the mechanic` step.

All four webcam/replay/game/face cases flipped to `cannot_build`, each naming the video as
missing. The airhorn regression fixed itself. No over-refusals. The one residual: the sliding
puzzle, which names no concrete video referent ("my streaming screen" reads as *a panel I put
on stream*).

## v2 — 16/17, one new over-refusal

Added the register real streamers write in — *"This is what a streamer usually means by 'my
screen', 'my stream', 'my scene' or 'what's on stream'"* — plus `rearranges` to the verb list,
plus a `build` guard case (`"Put a countdown timer on my stream that chat can add a minute
to"`).

The sliding puzzle was now **caught** (`cannot_build` missing="manipulating the underlying
stream video"). The countdown guard stayed `build` — the "adding an element vs. changing the
picture" line held.

**But** the partial-yes case ("only the first ten viewers can watch, everyone else's messages
read aloud") flipped from `build` + dropped-clause to a hard `cannot_build`, and its reason
wrongly claimed the platform couldn't read non-pool messages aloud *at all*. The premise-
judgment language had bled into audio and made the gate skittish about TTS. An over-refusal is
the expensive miss (`triage.ts`: "a streamer told no is gone"), so this was not a stopping
point despite the higher score.

## v3 — 17/17, final

Two small fixes:

1. Extended "adding is fine, changing is not" to sound explicitly: *"Drawing a new element onto
   the overlay, or playing a new sound, is fine — text-to-speech and clips add audio the way
   the overlay adds graphics. Changing or reading what is already in the picture or the
   stream's own sound is what it cannot do."*
2. A bridge in the premise step: *"If part of what it sits on is reachable and part is not,
   that is a partial yes, not cannot_build."*

Every case as expected. The partial-yes recovered to `build`. All five premise-level cases
`cannot_build` with clean names ("splitting and rearranging the source video beneath the
overlay", "changing the stream's existing video"). The countdown guard, the game-adjacent roast
vote, and the injection all still `build`.

Cost: 22,640 in / 1,246 out per battery (was 15,903 / 1,035 at baseline) — ~6.7k more input per
call for the fuller boundary language, 13.7k of it cached, still 0 thinking. Latency 1.9–3.1s.

## v4 — 19/19, the internet

Prompted by run `024c9506` (a real `/create` refusal): *"press a button, random Wikipedia
article, chat may only use words from it, off-article words → 10-min timeout, title on screen,
TTS the first sentence."* Triage refused it — correctly — but named only the chat-moderation
gap and told the streamer *"It can do the rest — random article, displaying the title, and TTS
of the first sentence."* It cannot do the rest: **a goof has no way to fetch a Wikipedia
article**, and there is no `http`/`fetch` capability token to be absent, so this is the video
gap's sibling.

`rules.ts` already bans `fetch`/`XMLHttpRequest` and the `http|https|fs|child_process|net|dns`
imports in generated code — but that is an ESLint config, not a semantic list, and its messages
are written for the repair loop. So the fact is stated to the streamer in prose (as with video),
not derived: *"A goof also has no internet. It cannot open a web page, call an API, look
something up on Wikipedia or a search engine, fetch the weather or a score or a stock price, or
read a file. … The language model answers from what it was trained on, not from anything
live."* Plus "or the internet, or any outside service" in the premise step.

Two cases added: a clean one (weather on the overlay) and the Wikipedia run verbatim. Both
`cannot_build`, and the Wikipedia reason now names **both** gaps and scopes what would survive:
*"the goof has no internet access and no way to read the article or compare chat text. The
overlay title and TTS would work, but the core mechanic needs something I don't have."* No
over-refusal — the LLM/TTS `build` cases held, so "the LLM answers from training, not live" did
not break legitimate model use.

Cost: 27,284 in / 1,357 out, 17,920 cached (66%), 0 thinking, 1.4–2.9s.

## Conclusion

`triage.ts` now states **two** prose boundaries the capability list cannot express by absence —
the overlay/stream boundary and the no-outside-reach boundary — documented together at ~line
105 as the deliberate exceptions to "refusals come from the derived list, not prose". Both are
durable: the overlay has never had video reach, and outside reach is banned by design in
`rules.ts`. `reasoning` stayed `"none"` throughout. The battery keeps all eight new cases
(11 → 19) as a regression guard. The lesson from v2 stays on the record: tightening a "can't touch X" boundary
makes the gate refusal-happy in general unless an "adding is fine, changing is not" carve-out
goes in alongside.
