# Business model — proposal

> Original draft from `8300f57:docs/Business Model.md`. Prices, margins and allowances below are proposals, not entitlements. See [Desktop Plan](Desktop%20Plan.md) for the distinction between local execution, managed usage and bring-your-own keys.

## Free tier

- 3 static goofs per month, picked from the library (the curated/tested permanent roster) — these only cost us server compute, no LLM/TTS spend, since they're pre-built and just run.
- Also includes continued access to any static goofs the streamer generated themselves while they were on a paid plan — downgrading doesn't take those away, since a static goof just runs deterministically once it exists.

## Paid plan

- A subscription (draft placeholder: ~$15) that includes some amount of goof tokens.
- Usage is metered: goof tokens are spent proportionally to the actual LLM/TTS/external API usage a goof burns, not a flat per-goof price.
- Streamers can buy extra goof tokens on top of their subscription if they run out.

## Pricing

We take roughly a 30% margin on top of all external API costs (LLM, TTS, etc.) passed through as goof tokens. Exact conversion rates from tokens to specific services (e.g. how many tokens per LLM call, per TTS character) aren't figured out yet.

Whatever the rates end up being, users should be able to see what they're actually spending on — transparency here is a requirement, not a nice-to-have.
