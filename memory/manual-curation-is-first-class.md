Don't assume a goof should automate selection from chat. DougDoug typically **watches chat and manually picks the funniest suggestions**, and per the user this is "faster and more funnier" than routing it through an LLM. The platform should therefore offer a *submission feed* control — live incoming chat the streamer clicks to pick from — as the primary path, with automatic LLM selection as the option.

**Why:** "funniest" is the judgement a model is worst at and a streamer makes instantly. Building the LLM path as the default would make our goofs worse than the ones they imitate.

**But don't over-apply it — selection has three modes, chosen per goof:** streamer-picks (when the criterion is "funniest"), **random** (when the pool is uniformly usable and arbitrariness is itself the joke — the Garfield comics goof works this way: one button, random scenario, fully automatic from there), and LLM-picks (when the goof needs one coherent answer synthesised out of thousands, as in the GeoGuessr and TABS goofs). Ask which mode a goof used rather than assuming.

**Related design points the user set:**
- **Persona is not a primitive.** The LLM primitive takes an initial, streamer-editable prompt; that prompt *is* the persona. Applies broadly — even the GeoGuessr chat-aggregator goof is personified.
- ~~**Polls must be a provider abstraction** over Twitch polls, YouTube polls, and future custom polls.~~ **Reversed 2026-09-07** ([`docs/Platforms.md`](../../docs/Platforms.md)): polls go per-platform under `goof.twitch`, not a neutral abstraction. Tier C — reserve the capability token, design the namespace when a specific goof forces it. Only chat stays platform-neutral.

See [goof-catalog-purpose](goof-catalog-purpose.md) and [goof-catalog-implementation-notes](goof-catalog-implementation-notes.md).
