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

## What the LLM side actually costs

The input half of this is what we pass through; the margin sits on top. Rates below are DeepSeek's published ones as of 2026-08-25, per 1M tokens. Verified against [their pricing page](https://api-docs.deepseek.com/quick_start/pricing) — re-check before anything bills a real streamer, since nothing in the repo pins them.

| `deepseek-v4-pro` | Off-peak | Peak |
|---|---|---|
| Input, cache hit | $0.022 | $0.044 |
| Input, cache miss | $0.66 | $1.32 |
| Output | $1.98 | $3.96 |

`deepseek-v4-flash` is 30x cheaper on cache-miss input and 3x cheaper on output. Peak is 01:00–04:00 and 06:00–10:00 UTC on weekdays, and off-peak is exactly half — most streaming falls outside it.

Three facts that decide where any of this is worth optimising:

- **Output is the bill.** It is never cached and prices at 3x cache-miss input and 90x a cache hit. A generation round is ~17k in / 9–30k out, and the output is upwards of three quarters of what it costs.
- **Input is nearly free, because the prompt is built to cache — but only within one call shape.** The system half is byte-identical across every round and every generation, and a real vendor served **98%** of it from cache when measured. **But warm is not the case to design for.** A streamer builds a goof now and then, DeepSeek clears entries "within a few hours to a few days" of last use, so most generations start cold and pay full price on the first call of each shape. Cold, the rule above inverts: **input cache-miss is about two thirds of the bill and output is one third.**

Which made where the schema goes worth a cent. The vendor SDK used to inject each call's JSON schema as the **first** system message, ahead of ours, giving every call shape its own leading bytes and its own prefix — so a tests call and the generation round behind it paid for the same 16.5k of contract twice. `@goofs/llm` now asks for JSON with no schema and appends the schema to the end of the prompt, putting the caller's system prompt at the front where two calls can share it. Measured cold, twice, on the same description: the round went from **0 cached to 8,064**, and the input bill from $0.0446 to $0.0343 — **23% off**. It recovers about half the shared prefix rather than all of it, for reasons nobody has established.

One thing that survives from all this: a *changed schema is a cold prefix*. Editing one costs its next call full price on input, which is worth knowing before reading a finding into a single run's numbers. So the headline "17k input per round" bills at roughly a thirtieth of face value on a warm prefix. The cache is server-managed with no TTL knob and entries are cleared "usually within a few hours to a few days" of last use, so at a goof or two a day expect hits *within* a generation and misses *between* them — worth about $0.02 either way.
- **Thinking tokens are output tokens.** V4 thinks by default at high effort and bills the chain of thought as completion. Measured at ~87% of a triage call and ~88% of a drafting call, which is why triage now runs with it off — see `TRIAGE_REASONING` and `DRAFT_REASONING` in `packages/codegen/src/triage.ts` for what that bought and what it cost.

**One generated goof, end to end**, at peak rates with the reasoning settings now in the code: **$0.05 to $0.25**, and which end it lands on is almost entirely how many rounds it took. Since tests-before-code landed there is one more call in every generation and it is round-shaped rather than gate-shaped. The same description three times, converging on round one each time: **$0.071 cold, $0.036 warm, and $0.057 cold once the schema moved out of the way of the cache.** Note the round is cheaper than a round used to be, having stopped writing a whole test file — 3.0k and 2.3k output against the 9.1k of a pre-split round — but that is one description, not a measurement of how much of the extra call is offset. A `!fight` brawl goof that converged on the first round cost about $0.05; the three-round Burning Chatter run with a 30k-token first round cost about $0.25. The two front gates are about $0.01 of either.

At two goofs a day that is $3–15/month of vendor spend before margin. Which says the thing worth engineering against is not the price per call — it is the **run that burns every round and produces no goof**, since that bills in full and delivers nothing. Every reasoning setting in `packages/codegen` was chosen against that outcome rather than against the token count: cheaper rounds turned out to be worse rounds, and a worse round is another whole round.

Both of those numbers now include the failure cases they used to miss: a round whose answer is unusable is retried once inside the call, and if the retry fails too it is recorded as a billed round rather than escaping. A discarded answer's tokens are folded into the round that had to ask twice. What still escapes pricing is a vendor that reports no usage at all on a failure, or drops a connection mid-call — that spend is invisible to us because it is invisible in the response.

## Open questions

- Token-to-service conversion rates (LLM, TTS, others) — TBD. The LLM cost side is now measured (above); what is missing is the goof-token denomination on top of it, and the TTS half.
- Does the free tier's "3 static goofs/month" only cover picking from the pre-built library, or does it also allow generating a brand-new custom static goof (which costs LLM tokens once, then runs for free)?
- Subscription base price and included token amount — $15 is just a placeholder for now.
