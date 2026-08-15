## Components

Every goof is made of three parts:

- **OBS overlay** — a web page we host, shown in OBS as a browser source. Gated to a per-streamer URL, not publicly accessible.
- **Backend script** — the LLM-generated code (combining our primitives) that drives the goof's logic.
- **Control panel** — a page on our website where the streamer configures/controls the goof while live (e.g. reroll, start/stop listening to chat).

## Generation vs runtime

Not every goof needs an LLM running live:

- **Static goofs**: the LLM generates the goof's code once, at creation time. From then on it just runs deterministically during the stream — no LLM involved live.
- **LLM-enabled goofs**: the LLM is part of the live runtime itself (e.g. AI personas reacting to chat in real time).

Future: analyze what goofs users generate, and promote the most common ones into a permanent, tested roster — reviewed manually and optimized, rather than staying as one-off LLM output per user.

## Data sources & dry-mode

Dry-mode isn't a separate sandboxed environment — it's the same live goof runtime, but the Twitch chat / Twitch stats data source is swapped for a simulated one. A goof shouldn't need to know or care whether its chat/stats input is real or simulated; that's an abstraction the runtime provides, not something the goof's code branches on.

## Primitives & hosting

Primitives are the ready-to-go TS scripts/types we build and maintain (Twitch, ElevenLabs, others). LLMs combine them to produce a goof; they're the only way a goof's code touches the outside world.

## Security model

Backend scripts are LLM-generated, running multi-tenant on our infra — that needs real isolation, independent of who can view any given page:

1. **Sandbox the execution** — each goof's backend script runs isolated per tenant: no filesystem access, no raw network, resource/time limits.
2. **Capability-restricted API surface** — generated code can only call our primitives; it never gets raw network egress (e.g. `fetch`) of its own. Primitives are the only thing with real API access.
3. **Sanitize anything chat-derived** before it's rendered — Twitch chat is attacker-controlled input by nature, independent of who can open the overlay page.

Gating overlay/control-panel URLs to the streamer is still good hygiene (stops someone stealing a streamer's private page), but it isn't the security boundary — the sandbox and the primitive-only API surface are.
