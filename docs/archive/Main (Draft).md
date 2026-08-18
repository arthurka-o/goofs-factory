> **Archived — superseded, kept for provenance.**
>
> This was the original brain-dump the other docs grew out of. Everything in it has since been
> absorbed and refined elsewhere, and where the two disagree, **the other docs win**:
>
> | Section here | Now lives in |
> |---|---|
> | Vision, Plumbing, LLMs and Primitives | [Vision](../Vision.md), [Architecture](../Architecture.md) |
> | Business Model | [Business Model](../Business%20Model.md) |
> | Goof Structure | [Architecture](../Architecture.md) |
> | List of goofs | [Goof Catalog](../Goof%20Catalog.md) |
> | MVP | [MVP](../MVP.md), [Implementation Plan](../Implementation%20Plan.md) |
>
> Two specifics worth knowing, since this file was the last place either survived:
>
> - The "filters for every instance where TTS powers are given to viewers" requirement had been
>   dropped from every other doc. It is now in [Architecture](../Architecture.md) in stronger
>   form — filtering applies to *all* chat input on ingestion, not just what gets spoken.
> - **The list of goofs below is wrong** and is the reason the catalog was rewritten. It calls
>   Bingo "pretty straightforward" when chat filling the board is its entire premise, and
>   describes the 8,000-viewer goof as a curtain until people leave when the real mechanic was
>   the game breaking *above* the threshold. Read the [Goof Catalog](../Goof%20Catalog.md)
>   instead; every entry there is pinned to a verified video.

# Goofs Factory

## Vision

SaaS that makes creating Doug Doug Goofs and Gafs production easy and fast with LLMs for every streamer.
All Doug Doug references ofc won't be in an actual product because of IP.

## Plumbing

Make plumbling to connect different APIs (Twitch, ElevenLabs, others).
Prepare the list of all goofs that Doug Doug did for his streams/youtube videos. Then generate generic TS scripts that LLMs can modify/combine to produce goofs that users want. Make a lot of testing of primitives to ensure they always work. But LLM-built goofs can be malfunctioning. For that we MUST have dry-mode for streamers to test before streams. And a way to test those goofs without actual people in chat. Simulate Twitch chat on our website and run them through newly built goofs. LLMs also should be aware about this goof so it can correctly generate the right Twitch chatters.

## LLMs and Primitives

I want LLM to do heavy-lifting in those. Any plugin system won't be flexible enough to make every creative goofs that people will want. So we will have to work a lot on prompting too. Our system will have a lot ready-to-go scripts and types that will be our primitives but LLM will be combining them into goofs. Examples of when LLM can add something on top of primitives: filter users by their first name, custom HTML (but without any external calls except to primitives)

For the goofs that don't have any existing building blocks for, it should depend on how hard it is to implement those. If user wants something complicated, debugging becomes hard. We should let users debug their goofs if they don't work from the start. It just has to be very user friendly, like all those harneses for LLMs. 

## Business Model

The SaaS will have a subscriptions that include some amount of LLM tokens, ElevenLabs tokens, etc. For one price (let's imagine $15 for now) you get a certain amount of "goof" tokens and you spend it on stuff in SaaS. And you can buy goof tokens on top of your subscription too. All exact numbers TBD.

## Goof Structure

The goofs are usually consist of OBS overlay, backend script, and control panel on a website.

All TTS-driven stuff should have consistent style on OBS overlay layer.
We need to have filters for every instance where TTS powers are given to viewers. Also if viewers are chosen randomly we MUST have reroll option in control panel.

## List of goofs

- Bingo Board. Pretty straightforward.
- "I build 3 deranged AI and forced them to play D&D". Writing (or generating) personality prompts for AIs, character stats like health.
- "Chess, but every piece is controlled by a viewer". It has an actual chess board (HTML page), to each piece viewer is assigned (probably randomly chosen from ones who entered with !play or smth) and TTS is played on each of their message.
- "Can Twitch Chat defeat the literal smartest Ai in Geoguessr?". This one has a Twitch chat messages fed to an LLM and getting the top answer. This can be generalized into any Twitch Chat vs Anyone in any game, just tweak prompt. Also there should be buttons that control when LLMs listens and stops to Twitch messages.
- " I made 1 guy fight ALL of Twitch Chat in TABS". This is close to a previous goof but there's also now a random Twitch chatter.
- "Only 8,000 people can watch this stream". Viewer count is capped, a curtain appears on stream until enough people leave to get under the limit.
- to be continued

## MVP

For MVP we should take one goof (randomly choosing one Twtich viewer, giving them presence on the stream with TTS) and test everything on it (plumbing and shit).

## Future features
