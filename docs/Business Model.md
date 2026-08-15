## Free tier

- 3 static goofs per month, picked from the library (the curated/tested permanent roster, per [Architecture](Architecture.md)) — these only cost us server compute, no LLM/TTS spend, since they're pre-built and just run.
- Also includes continued access to any static goofs the streamer generated themselves while they were on a paid plan — downgrading doesn't take those away, since a static goof just runs deterministically once it exists.

## Paid plan

- A subscription (draft placeholder: ~$15) that includes some amount of goof tokens.
- Usage is metered: goof tokens are spent proportionally to the actual LLM/TTS/external API usage a goof burns, not a flat per-goof price.
- Streamers can buy extra goof tokens on top of their subscription if they run out.

## Pricing

We take roughly a 30% margin on top of all external API costs (LLM, TTS, etc.) passed through as goof tokens. Exact conversion rates from tokens to specific services (e.g. how many tokens per LLM call, per TTS character) aren't figured out yet.

Whatever the rates end up being, users should be able to see what they're actually spending on — transparency here is a requirement, not a nice-to-have.

## Open questions

- Token-to-service conversion rates (LLM, TTS, others) — TBD.
- Does the free tier's "3 static goofs/month" only cover picking from the pre-built library, or does it also allow generating a brand-new custom static goof (which costs LLM tokens once, then runs for free)?
- Subscription base price and included token amount — $15 is just a placeholder for now.
