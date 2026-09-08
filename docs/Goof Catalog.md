A catalog of goofs **DougDoug has actually run**, each pinned to the specific video. Per [Vision](Vision.md), his goofs are our reference set; the point of writing them down concretely is to see which primitives we're missing. Genericized "here's a plausible goof" entries are useless for that — if an entry has no video behind it, it doesn't belong here.

Every goof has three components ([Architecture](Architecture.md)): **overlay** (OBS browser source), **backend** (the script driving the logic), **control panel** (the streamer-facing controls on our site). Each entry lists what it actually was on stream, then how it would be built on *our* platform — not how Doug built it. His stack is single-tenant Python driving his own machine; ours is generated, sandboxed, and multi-tenant, so his implementation is evidence of the goof's behaviour, not a template for ours.

One thing to hold while reading: **a lot of these goofs are hand-driven on purpose.** Doug picks the funniest chat suggestion himself rather than asking a model to, and that is the better design, not a missing feature — see [The streamer is part of the loop](#what-the-catalog-says-about-our-primitives) at the end. Entries note where this applies.

Entries are grouped by archetype, because the archetype is what determines the primitive. Links are verified against the YouTube oEmbed endpoint (`author_name` must be a DougDoug channel) — he uploads across `DougDoug` (main), `DougDougDoug`, `DougDougDougDoug` (VODs), `DougDoug: Lost Levels`, and `DougDoug Clips`, and a lot of what search engines attribute to him is actually reaction-channel reuploads. Non-main-channel uploads are marked.

---

## 1. Chat as a single agent

An LLM collapses thousands of simultaneous chat messages into *one* decision. This is the most reusable archetype Doug has, and the strongest early primitive candidate.

### Can Twitch Chat defeat the literal smartest Ai in Geoguessr?

- **Video**: [Can Twitch Chat defeat the literal smartest Ai in Geoguessr?](https://www.youtube.com/watch?v=JmoFvtBBDJw)
- **What it actually was**: chat plays GeoGuessr against a rival AI (Neuro-sama). Chat can't click the map, so a personified LLM reads the chat stream during a listening window and picks the "top answer" to commit as chat's guess. The comedy is entirely in that persona being socially manipulable rather than accurate — it accepted "Kyoto" from chatters claiming to have PhDs, and switched answers for someone who claimed to have *invented* PhDs and therefore held all of them. Chat's answer converged on Kyoto more or less regardless of the actual location.
- **Needs**: Twitch Chat, LLM (personified)
- **Overlay**: chat's currently committed guess, and the listening-window state. The game itself is captured separately in OBS — the overlay never renders GeoGuessr.
- **Backend**: buffers chat messages while the window is open, closes the window, sends the buffer to the LLM with a "pick the best answer" prompt, writes the result to instance state.
- **Control panel**: start/stop listening, commit answer, clear buffer.
- **Note**: the reusable template — swap the game, tweak the prompt. Worth being the first thing we prove out.

### I made 1 guy fight ALL of Twitch Chat in TABS

- **Video**: [I made 1 guy fight ALL of Twitch Chat in TABS](https://www.youtube.com/watch?v=_uuyc8OLWpY)
- **What it actually was**: chat collectively designs armies in Totally Accurate Battle Simulator against one randomly chosen individual. An LLM persona — the "AI General", a stern white-haired military man with an angry Twitch emote on his uniform — summarises chat's messages into actual orders. The persona matters: it's not a neutral aggregator, it's a character who editorialises about chat's suggestions.
- **Needs**: Twitch Chat, LLM (with a persona), TTS
- **Overlay**: the General's portrait, his current order as text, and the name of the lone opposing chatter.
- **Backend**: same buffer→LLM→decision loop as GeoGuessr, but the output is a structured order rather than free text, and the persona's line is spoken.
- **Control panel**: reroll the lone chatter, start/stop listening, adjust the General's prompt.
- **Note**: mechanically the same aggregation loop as GeoGuessr — both wrap it in a persona, the General is just louder about it and gets a voice. **Persona is not a separate primitive**: the LLM primitive takes an initial prompt, and that prompt is what makes it a persona. Any goof can have one for free, and the streamer can edit it live, which is why "adjust the prompt" shows up as a control on nearly every entry here. The only real axis between these two goofs is whether the persona's output is spoken.

### AI Invasion (Zoo / USA / house robbery)

- **Videos**: [Twitch Chat and I Invaded a Zoo with Artificial Intelligence](https://www.youtube.com/watch?v=3vDX8LhQalA) · [Twitch Chat and I invaded USA with Artificial Intelligence](https://www.youtube.com/watch?v=u2aiUs5giDc) · [Twitch Chat and I robbed some guy's house with Ai](https://www.youtube.com/watch?v=RgnfPvbkmQg)
- **What it actually was**: a recurring series — a Risk/Diplomacy-style territory war board where **the dice are replaced by an LLM**. Doug and chat each hold territory and take turns; each turn a player declares what they want to do, and the LLM adjudicates the outcome rather than a random roll. Chat's turn is decided by Doug collecting suggestions, compiling a shortlist, and putting it to a poll. Most of the entertainment comes from arguing with the AI's rulings — what counts as a "resource", territory conquered on a technicality. Settings included the "San Duggiego Zoo" (Dougama Herd vs. Cult of Chotters), the USA, and one guy's house.
- **Needs**: Twitch Chat, LLM (as adjudicator), Twitch polls, durable multi-session state
- **Overlay**: the map with territory ownership, current turn, the AI's ruling text, score.
- **Backend**: turn state machine; collects chat suggestions into a live feed, runs a poll on the shortlist, feeds the winner to the LLM as an adjudication prompt, applies the structured verdict to board state.
- **Control panel**: advance turn, **hand-pick the shortlist from the incoming suggestion feed**, open/close poll, override a ruling (essential — the bit *is* arguing with the AI), edit territory ownership, adjust score.
- **Gap this exposes**: **polls are a missing primitive.** ~~They should be a provider abstraction from day one.~~ Revised 2026-09-07 ([Platforms.md](Platforms.md)): polls go *per-platform* under `goof.twitch` — Tier C, token reserved, namespace designed when a goof forces it. Also the first goof needing state that survives across separate streams, and an explicit streamer-override control on LLM output.
- **How the shortlist actually gets made**: Doug reads chat and picks the funniest suggestions himself. That's not a stopgap for missing automation — it's faster and funnier than an LLM filter, and it's the norm across his goofs. See the note on manual curation below.

## 2. Multi-agent AI casts

Several LLM personas, each with its own voice, talking to each other and to chat. Doug returns to this shape constantly — it's the strongest argument for making multi-actor TTS a first-class platform concern.

### We built 3 deranged Ai and had them play D&D

- **Videos**: [We built 3 deranged Ai and had them play D&D](https://www.youtube.com/watch?v=TpYVyJBmH0g) · [I built 3 MORE deranged Ai and forced them to play D&D](https://www.youtube.com/watch?v=6WRohvk8cmg) · [3 Ai Play Dungeons & Dragons and CHAOS ensues](https://www.youtube.com/watch?v=-82Ttuy2BtM) *(Lost Levels)*
- **What it actually was**: three LLM characters with fixed personas (Creamy the Snowman, Fernando the Flamingo, Noodle the Otter in one run) play a D&D roguelike, with Doug as DM. Each has a distinct TTS voice, a portrait, and stats; they take turns declaring actions and arguing with each other, and the campaign has real fail states.
- **Needs**: LLM (persona-driven turn loop), TTS (a distinct voice per persona), durable state
- **Overlay**: character portraits, health/stat bars, current speaker's line as a subtitle, active-speaker highlight.
- **Backend**: runs the turn loop — picks the acting persona, calls the LLM with that persona's history, updates stats from the structured result, asks the platform to speak the line *as* that persona's voice alias.
- **Control panel**: advance/skip turn, edit a persona's prompt or stats mid-game, adjust stats manually, reroll a response.

### I locked Ai into an endless debate

- **Video**: [I locked Ai into an endless debate](https://www.youtube.com/watch?v=rPh-wiS8sjI) *(DougDougDoug)*
- **What it actually was**: predefined AI personalities are given a topic and left to talk among themselves indefinitely — Doug literally starts it and walks away. In one run they debated the greatest video game of all time against a bingo board of games he'd prepared in advance, and chat bet on whether the AIs would hit a bingo line. Recurring personas include "Tony King of New York", a boisterous Italian-American who smack-talks the other bots' opinions.
- **Needs**: LLM (multi-agent conversation), TTS (voice per persona), Twitch channel points/predictions
- **Overlay**: the speaking persona, current line, and — in that run — the bingo board alongside.
- **Backend**: an autonomous conversation loop with no human turn — picks the next speaker, generates, speaks, repeats.
- **Control panel**: start/stop the loop, inject a topic or nudge, pause after current line, adjust speaking pace, mark a bingo square.
- **Gap this exposes**: a goof that runs **unattended and indefinitely**, which stresses cost controls and run limits.
- **What we should *not* build**: automatic transcript-watching to cross off squares. Doug marks them himself as he listens, and that's fine — it's one click, it's reliable, and an LLM watching for fuzzy term matches would be slower and wrong often enough to break the bit. The genuinely reusable half is the *other* direction: filling the board's cells in the first place, which is the chat-as-single-agent primitive from §1.

### I built an Ai Comedy Bot, but he kept getting depressed (Jokebot)

- **Video**: [I built an Ai Comedy Bot, but he kept getting depressed](https://www.youtube.com/watch?v=V_fcD2ewqk4) *(DougDougDoug)*
- **What it actually was**: chat submits jokes via TTS, and Jokebot — a persona with a heavy backstory (failed touring stand-up, existential crisis about being artificial, messy breakups with Siri and Alexa) — judges whether each is funny. He scores against ten named metrics: Originality, Timing, Punchline, Relatability, Structure, Wordplay, Cleverness, Emotional Impact, Cultural Sensitivity, Audience Reaction. The goof is that he constantly derails from the rubric into recounting sad stories about his life.
- **Needs**: Twitch Chat, LLM (persona + structured scoring), TTS
- **Overlay**: Jokebot's portrait, the submission under judgement, the ten-metric scorecard animating in.
- **Backend**: queues chat submissions, calls the LLM for a persona response *plus* a structured score object, renders both, speaks the response.
- **Control panel**: skip/approve a submission, clear queue, adjust rubric, adjust persona prompt.
- **Gap this exposes**: an LLM call that must return **prose and structured data at once**, where the prose is free to wander but the numbers must stay well-formed. Our LLM primitive should make that split explicit rather than hoping generated code parses it out.

### I let my chat make their own Garfield comics

- **Video**: [I let my chat make their own Garfield comics](https://www.youtube.com/watch?v=rRvSa5fy_IQ) *(DougDoug Clips — clip channel; the main-channel upload wasn't confirmed)*
- **What it actually was**: chat submits short scenarios for a 3-panel Garfield comic. Doug presses a button, the script picks one submission **at random**, and everything from there is automatic — an LLM turns the scenario into a structured comic script of speaker/line pairs, and each role is dubbed by a different TTS voice. No curation step and no LLM judging which scenario is best; the randomness is the point, and one button press produces a finished comic.
- **Needs**: Twitch Chat, LLM (validate scenario, emit structured script), TTS (multi-actor dubbing)
- **Overlay**: the panel, the current line, and the character art switching by speaker.
- **Backend**: collects scenarios into a pool; on trigger, samples one uniformly at random, calls the LLM for a validated script of `{speaker, line}` pairs, then walks the script — for each entry, render the panel state and ask the platform to speak the line as that speaker's voice alias, advancing when playback completes.
- **Control panel**: open/close submissions, **"Make a comic" — one button that runs the whole pipeline**, reroll, bind each role to a voice, replay a panel, skip line.
- **Gap this exposes**: the generalisation question — this shouldn't be a Garfield goof, it should be **any multi-actor scripted TTS scene**. The primitive that falls out is a *cast*: a set of named roles, each bound by the streamer to a concrete voice on their instance, plus a *script player* that walks `{speaker, line}` pairs and advances on playback completion. Garfield/Jon/Odie then becomes config (three roles, three art assets), not code. Per [Architecture](Architecture.md) this sits right: the goof names roles and lines, never a vendor voice, and never touches an audio URL. It also settles the ordering question the goof implies — a scripted scene is sequential by nature, so the script player needs to serialise onto the channel pool rather than firing all lines at once.

## 3. Chat as many individual players

Every viewer is a distinct entity with its own identity and state — the opposite of archetype 1. Cheap on LLM, expensive on state and identity.

### Chess, but every piece is controlled by a viewer

- **Video**: [Chess, but every piece is controlled by a viewer](https://www.youtube.com/watch?v=x0clwyeECs8) · [VOD](https://www.youtube.com/watch?v=IIPsWPraqb0)
- **What it actually was**: each chess piece is assigned to a named viewer, who decides what that piece does. It collapses into social drama rather than chess — kings and queens ordering pieces to sacrifice themselves against their will, pawns and bishops attempting peace and dying first, and a romance between Yolp (black rook) and Daamericangamer (white pawn). Ended in stalemate.
- **Needs**: Twitch Chat, TTS (the assigned viewer's message is voiced on their move), durable per-viewer state
- **Overlay**: the board, each piece labelled with its viewer's name, the current speaker's message.
- **Backend**: board state and move validation, viewer↔piece assignment, per-piece message routing, TTS on the acting viewer's line.
- **Control panel**: reroll assignments, start new game, volume, force a move, remove a piece.
- **Gap this exposes**: **stable viewer identity** as a primitive — a persistent mapping from chat user to an in-goof entity, surviving reloads and restarts. Nothing in the platform models that today.

### I turned Rock Paper Scissors into a Battle Royale

- **Video**: [I turned Rock Paper Scissors into a Battle Royale](https://www.youtube.com/watch?v=MIFzsZgTS30) · [VOD](https://www.youtube.com/watch?v=FsPFGvCzh1c)
- **What it actually was**: viewers join by typing a class and spawn coordinates (`Rock 50 50`). Each unit sprints for the nearest valid target on a grid; Rock beats Scissors, Scissors beats Paper, Paper beats Rock, and you can only be killed by the class that beats you. Rounds eliminate everyone but the winning team, and there are boss entities not controlled by chat that kill any class on contact.
- **Needs**: Twitch Chat (command parsing), high-frequency simulation, durable per-viewer state
- **Overlay**: the grid with every unit rendered and labelled, live counts per class, round state.
- **Backend**: parses join commands into `{user, class, x, y}`, runs the movement/collision tick, resolves eliminations, manages rounds and bosses.
- **Control panel**: open/close joining, start round, spawn boss, reset, tick rate.
- **Gap this exposes**: hundreds to thousands of entities updating per tick. Our realtime fan-out is built for control-sized state deltas — this is the goof that will break it, and it's worth knowing that before someone generates it. Also needs **structured command parsing** (`!join <class> <x> <y>`) as a primitive, not ad-hoc regex in generated code.

### I remade The Password Game into a Battle Royale

- **Video**: [I remade The Password Game into a Battle Royale](https://www.youtube.com/watch?v=6T47WoZURa8) *(DougDougDoug)* · [VOD](https://www.youtube.com/watch?v=peWndmg-Kso)
- **What it actually was**: The Password Game turned into a mass-participation elimination event, played by chat rather than by Doug. Runs as a web app viewers actually connect to ([password.dougdoug.com](https://password.dougdoug.com/)) rather than purely through chat messages.
- **Needs**: Twitch Chat, durable per-viewer state, a viewer-facing web surface
- **Overlay**: leaderboard, survivor count, current rule set, eliminations as they happen.
- **Backend**: rule evaluation per submitted password, elimination tracking, round progression.
- **Control panel**: open/close entry, advance rule tier, reset, eliminate/revive a player.
- **Gap this exposes**: a **fourth surface we don't have**. Our architecture assumes overlay + control panel + backend; this goof needs a page *viewers* open. Worth an explicit decision on whether that's in scope, because it changes the auth and abuse story significantly.

## 4. Stream-state and meta goofs

The goof's input is the stream itself, not chat content.

### Only 8,000 people can watch this stream / This stream ends unless 10,000 are watching

- **Videos**: [Only 8,000 people can watch this stream.](https://www.youtube.com/watch?v=CIdGoXvvwO4) · [This stream ends unless 10,000 people are watching.](https://www.youtube.com/watch?v=Vzc2vpelAEg)
- **What it actually was**: two inversions of the same mechanic. In the first, Doug attempted a Cooking Simulator challenge that only functioned while the stream was **under** 8,000 viewers — chat's presence sabotaged him, and the attempt failed. He then flipped it: the stream would end the moment viewership dropped **below** 10,000, and he spent the stream actively trying to get people to leave so he could stop. Chat refused and "held the line" for the duration, which spawned a commemorative channel (DougDougLine).
- **Needs**: Twitch Stats (live viewer count)
- **Overlay**: the curtain/blocker graphic, live count against the threshold, and how close it is.
- **Backend**: reads the polled viewer count, compares it against a threshold with a configurable direction (above/below), toggles the curtain.
- **Control panel**: set the threshold, flip the direction, force open/closed.
- **Gap this exposes**: **direction is the whole goof** — the same primitive with the comparison flipped produces two entirely different bits. The platform exposes the raw count (`goof.twitch.viewers`) and nothing more: an early `gate` helper that bundled threshold + direction + hysteresis was tried and removed (2026-09-08) — it was one goof's logic in a shared package, and the "at least 1 viewer" hysteresis floor broke a real request for a threshold of 5. The comparison, and any flap-guard, are the goof's own few lines.

### I let Twitch Chat fill a Bingo Board - now we race to beat it

- **Videos**: [I let Twitch Chat fill a Bingo Board - now we race to beat it.](https://www.youtube.com/watch?v=JeljHhQShuE) · [Lockout Bingo, but Twitch Chat decides all the goals](https://www.youtube.com/watch?v=iHpGHVVvNdo) *(VOD)* · [Doug Plays RANDOM VOD BINGO](https://www.youtube.com/watch?v=s3kGaQwuqpA) *(Lost Levels)*
- **What it actually was**: **chat fills the squares** — the board's contents are crowdsourced goals, not preset by Doug — and then he races to complete them. The Lockout variant has chat deciding all the goals competitively. The VOD Bingo variant pairs a board with a randomiser that jumps to a random VOD at a random timestamp.
- **Needs**: Twitch Chat (submissions), LLM (optional — condense a submission to square-length text)
- **Overlay**: the grid, marked squares highlighted, completed-line highlighting.
- **Backend**: collects submissions into a live feed, accepts the streamer's picks into cells, tracks marks and win lines.
- **Control panel**: open/close submissions, **the incoming suggestion feed with click-to-place into a cell**, auto-fill remaining cells, reroll a single square, edit a cell's text, click a square to mark, reset.
- **How it's really driven**: Doug picks the funniest submissions out of chat by hand. Auto-fill is the fallback for a board he doesn't want to curate, not the primary path.
- **Note**: this entry previously read "Needs: nothing (static goof)". That was wrong and is exactly the cost of genericizing — the actual goof's entire premise is chat authorship, which makes it a chat+LLM goof, not a static one.

### I let Twitch Chat control literally everything on stream

- **Videos**: [I let Twitch Chat control literally everything on stream](https://www.youtube.com/watch?v=3qclWxalxrs) *(DougDoug Clips)* · [Elden Ring, but Twitch Chat controls literally everything on screen](https://www.youtube.com/watch?v=FuneQgAg3CY) *(VOD)*
- **What it actually was**: chat commands drive not just the game but the stream furniture itself — scene layout, sources, overlays, Doug's own setup.
- **Needs**: Twitch Chat, OBS scene control
- **Overlay**: whatever chat is currently doing to it.
- **Backend**: maps chat commands to scene/source mutations, with rate limiting and a revert path.
- **Control panel**: enable/disable command groups, reset scene, cooldowns, panic button.
- **Gap this exposes**: **out of scope as-is, and that's a real boundary.** Doug does this by driving his own OBS from a local script. We serve a browser source; we do not control the streamer's OBS. We can do the subset that lives inside our own overlay — chat moving, resizing, restyling our elements — but not scene switching. Worth stating explicitly so nobody generates a goof that silently can't work.

## 5. Chat-corpus and message-transformation goofs

The goof operates on chat messages as *material*.

### I used Ai to rewrite Twitch Chat's annoying messages

- **Video**: [I used Ai to rewrite Twitch Chat's annoying messages](https://www.youtube.com/watch?v=7VXIHrrcGe8) *(DougDougDoug)*
- **What it actually was**: an LLM sits between chat and the display, rewriting messages — Doug's framing was refining chat "into a diamond worthy of my gaze."
- **Needs**: Twitch Chat, LLM (per-message transform)
- **Overlay**: a chat display rendering transformed messages rather than raw ones.
- **Backend**: intercepts each message, transforms it via the LLM, emits the rewritten version.
- **Control panel**: edit the transform prompt, toggle on/off, show original alongside.
- **Gap this exposes**: a **per-message** LLM call at chat rate, unlike every other entry here which batches. That's a very different cost and latency profile, and needs batching/sampling/rate-limit support in the LLM primitive or it will be ruinous on a large channel. Also the sharpest case for the escape-by-default rule in [Architecture](Architecture.md) — attacker-controlled text going through an LLM and back onto the overlay.

### I trained an Ai on 380,000 Twitch Chat messages, but it was "too hateful"

- **Videos**: [I trained an Ai on 380,000 Twitch Chat messages, but it was "too hateful"](https://www.youtube.com/watch?v=UzyTl7Uu8GQ) · [VOD](https://www.youtube.com/watch?v=Q2wpD47uDTo)
- **What it actually was**: Doug tried to fine-tune a model on 380,000 of his own chat's messages to produce an AI that talks exactly like Twitch chat. OpenAI's moderation rejected the corpus as too toxic to train on, and that rejection became the video.
- **Needs**: chat history export, fine-tuning, LLM
- **Overlay**: the synthetic chatter's messages in a chat-styled display.
- **Backend**: n/a as a live goof — this is a build-time exercise, not a runtime loop.
- **Control panel**: n/a.
- **Gap this exposes**: **probably out of scope, deliberately.** Fine-tuning on a channel's history is a different product with a different cost, latency, and moderation profile. The transferable half is *persistent chat history* as a queryable resource — which several other goofs would benefit from and which we currently don't retain at all.

### I trained an Ai on 300 DougDoug videos and let it run my stream

- **Video**: [I trained an Ai on 300 DougDoug videos and let it run my stream](https://www.youtube.com/watch?v=dauTvMTDwrU)
- **What it actually was**: an AI modelled on Doug's own back catalogue is given authority over the stream's direction — it decides what happens rather than advising.
- **Needs**: LLM, OBS/stream control, durable state
- **Overlay**: the AI's current directive and its reasoning.
- **Backend**: a decision loop that periodically issues a directive and applies whatever part of it the platform can action.
- **Control panel**: veto/approve a directive, pause, adjust scope of authority.
- **Gap this exposes**: same OBS-control ceiling as §4. The generalisable piece is an **approval-gated LLM action loop** — the LLM proposes, the streamer approves or vetoes from the control panel before it applies. That pattern recurs (AI Invasion's override, Jokebot's skip) and is probably worth being a platform-level control affordance rather than something each goof reinvents.

---

## What the catalog says about our primitives

Reading across the entries, the recurring demands are:

**The streamer is part of the loop, not a fallback for it**

The single biggest correction to make against these videos: Doug does a great deal of this *by hand*, on purpose. He reads chat and picks the funniest suggestion; he crosses his own bingo squares; he overrules the AI when its ruling is boring. That's not him working around missing automation — hand-picking is faster than a round-trip through an LLM and reliably funnier, because "funniest" is exactly the judgement a model is worst at and a streamer makes instantly.

So **manual curation is a first-class control affordance**, not a degraded mode. Concretely, the platform should offer a *submission feed* control — a live, filterable list of incoming chat messages that the streamer can pick from with one click, wired to whatever the goof does with the pick (fill a cell, shortlist for a poll, choose a scenario, commit an answer). Automatic LLM selection is the *option*, for when the streamer would rather not drive. Getting this backwards would make every goof here worse than the thing it's imitating.

**Selection has three modes, and the goof picks one**

Collecting submissions from chat is universal here; choosing among them is not, and the three modes are not interchangeable:

- **Streamer picks** — Bingo, AI Invasion's shortlist. Used when "funniest" is the criterion.
- **Random** — Garfield. Used when the pool is uniformly usable and the *arbitrariness itself* is entertaining. Cheapest of the three, no LLM involved, and it was the right call there.
- **LLM picks** — GeoGuessr, TABS. Used when the goof needs one *coherent* answer synthesised out of thousands, which is a different job from choosing a favourite.

So the submission-pool primitive should expose all three and let the goof (or the streamer) choose, rather than baking one in. Note the trigger shape differs too: Garfield is one button that runs an entire pipeline end to end, while GeoGuessr is an open/close listening window.

**Confirmed by many goofs (build these first)**
- *Chat submission pool* — collect into a live pool, then select by streamer pick / random / LLM, per above. Recurs in Bingo, AI Invasion, Garfield, and any goof taking suggestions.
- *Chat aggregation window* — buffer chat over an open/close window, hand the whole buffer to an LLM, commit one synthesised decision. GeoGuessr and TABS. Distinct from selecting an existing submission.
- *Cast + script player* — named roles bound to voices by the streamer, and a sequential walker over `{speaker, line}` pairs. Garfield, D&D, Endless Debate, Jokebot.
**Not a primitive — a property of one we already have**
- *Threshold on a stream stat*. Tried as `goof.twitch.viewers.gate({ control, direction, hysteresis? })`; removed 2026-09-08. It is `count >= threshold` against a control's value — goof logic, ~6 lines, and the flap-guard (if any) is a per-goof choice, not one the platform should pick. The platform's job is the raw number.
- *Persona*. The LLM primitive takes an initial prompt; that prompt is the persona. It needs to be streamer-editable at runtime (live prompt tweaking is half the entertainment in the GeoGuessr and TABS goofs) and it should carry the optional presentation bits a persona implies — a display name, a portrait, a voice alias. But there is no separate "persona primitive" to build.

**Missing entirely from the current model**
- *Polls* — **per-platform** under `goof.twitch` (revised 2026-09-07, [Platforms.md](Platforms.md); not the neutral abstraction first proposed here). Tier C: capability token reserved, namespace deferred until a goof forces its shape. AI Invasion depends on this; today we only model chat messages.
- *Channel points / predictions* — Endless Debate's betting layer. Likely the same shape of abstraction as polls.
- *Stable viewer identity* — a durable chat-user↔entity mapping. Chess and both battle royales need it.
- *Structured command parsing* — `!join rock 50 50`. Currently would be ad-hoc regex in generated code.
- *Persistent chat history* — retained and queryable across sessions.
- *Approval-gated LLM actions* — propose → streamer approves → apply. Same family as the submission feed: both are the streamer standing between a model and the stream.

**Known ceilings worth stating out loud**
- *OBS scene control* is not ours. We serve a browser source; we can let chat manipulate our own overlay, not switch the streamer's scenes. Two entries here are partly unbuildable because of it.
- *Viewer-facing surfaces* (Password BR) are a fourth component our architecture doesn't have.
- *High-frequency mass simulation* (RPS BR, thousands of entities per tick) will not survive our current realtime fan-out.
- *Per-message LLM calls* (message rewriting) have a cost/latency profile nothing else here shares.

---

## Not yet catalogued

Doug's back catalogue is far larger than this. Known gaps worth adding, once someone can describe them accurately from the actual video rather than from the title: the TwitchPlays-style direct-control goofs, the N64 shuffler/randomiser streams, "I coded the chat that Twitch is too scared to make" ([link](https://www.youtube.com/watch?v=JbM2tCGG2WA), DougDougDoug), "I made an Ai using nothing but microwave sounds" ([link](https://www.youtube.com/watch?v=VcJuQW7Y0eM), DougDougDoug), and the various sponsored/collab one-offs.

Rule for adding: verify the link resolves to a DougDoug channel before committing it, and describe what the goof *actually did on stream* — search results and video titles are not enough, and reaction-channel reuploads are easy to mistake for the real thing.

---

## Sources

Nobody has watched these videos. The descriptions above are assembled from the sources below, so treat mechanics as well-corroborated but not first-hand — if an entry is about to drive a real primitive decision, watch the video first.

**Link verification.** Every YouTube link in this document was checked against `https://www.youtube.com/oembed?url=<video-url>&format=json`, confirming the video resolves and that `author_name` is one of Doug's channels. This matters: search engines confidently attribute reaction-channel reuploads to him. Two candidates were dropped this way — "Release the Twitch Chat Ai" (channel: Airier) and "Doug's Gambling AI takes all of Chat's money" (channel: AI Napoleon) are not his uploads.

**The Doug-hole Wiki** (Fandom) — the richest source for what each goof mechanically was. Returns HTTP 402 to direct fetching, so these were read via search-engine extracts rather than the pages themselves:
- [Geoguessr ai](https://dougdoug.fandom.com/wiki/Geoguessr_ai), [Twitch Chat AI](https://dougdoug.fandom.com/wiki/Twitch_Chat_AI), [Twitch Chat](https://dougdoug.fandom.com/wiki/Twitch_Chat), [DougDougAI](https://dougdoug.fandom.com/wiki/DougDougAI)
- [TABS General](https://dougdoug.fandom.com/wiki/TABS_General), [Jokebot](https://dougdoug.fandom.com/wiki/Jokebot), [D&D Campaign](https://dougdoug.fandom.com/wiki/D%26D_Campaign)
- [AI Invasion](https://dougdoug.fandom.com/wiki/AI_Invasion), [United States AI Invasion](https://dougdoug.fandom.com/wiki/United_States_AI_Invasion), [San Duggiego Zoo](https://dougdoug.fandom.com/wiki/San_Duggiego_Zoo), [Minor Characters In The AI Zoo Invasion](https://dougdoug.fandom.com/wiki/Minor_Characters_In_The_AI_Zoo_Invasion)
- [Rock Paper Scissors](https://dougdoug.fandom.com/wiki/Rock_Paper_Scissors), [DougDougLine](https://dougdoug.fandom.com/wiki/DougDougLine), [Essential episode guide](https://dougdoug.fandom.com/wiki/Essential_episode_guide)

**TV Tropes** — recaps and per-goof detail:
- [WebVideo/DougDoug](https://tvtropes.org/pmwiki/pmwiki.php/WebVideo/DougDoug), [WebVideo/DougDougAIInvasion](https://tvtropes.org/pmwiki/pmwiki.php/WebVideo/DougDougAIInvasion)
- [Recap: Chess, but every piece is controlled by a viewer](https://tvtropes.org/pmwiki/pmwiki.php/Recap/DougDougChessButEveryPieceIsControlledByAViewer), [Recap: I forced Twitch Chat to play my unethical D&D campaign](https://tvtropes.org/pmwiki/pmwiki.php/Recap/DougDougIForcedTwitchChatToPlayMyUnethicalDNDCampaign)
- [Characters/DougDoug](https://tvtropes.org/pmwiki/pmwiki.php/Characters/DougDoug), [Funny/DougDoug](https://tvtropes.org/pmwiki/pmwiki.php/Funny/DougDoug)

**Doug's own material** — used *only* as evidence of what a goof did, never as an implementation template (see the preamble):
- [github.com/DougDougGithub](https://github.com/DougDougGithub) — in particular `Multi-Agent-GPT-Characters` (three LLM characters + per-character TTS, closest analogue to the D&D and debate goofs), `Babagaboosh`, `TwitchPlays`, `Chess-Chaos-Roguelike`, `Password-Battle-Royale`, `ChatGodApp`
- [password.dougdoug.com](https://password.dougdoug.com/) — the live Password Battle Royale, evidence for the viewer-facing-surface gap
- [dougdoug.com](https://www.dougdoug.com/)

**Also consulted**: [Wikipedia: DougDoug](https://en.wikipedia.org/wiki/DougDoug) for channel structure and general framing.

**Dead end**: `dougdougw.com` ("DougDoug à la carte"), which indexes his TwitchPlays code and chat commands, is not reachable. Noted so nobody spends time on it again.

**Not used**: upload dates. Search extracts offered them, but nothing verified them, and this document's value depends on not containing unchecked facts.
