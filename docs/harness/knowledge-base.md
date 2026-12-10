# The platform knowledge base

* **Author:** Arthur G.
* **Status:** Being written together
* **Date:** 2026-11-17

---

What the model is told about what we can do.

This splits into two things that answer different questions and are built differently:
**reach** — what exists and how to call it — and **policies** — how we are allowed
to use it.

---

## Reach — what exists and how to call it

**Pulled from the code.** The drivers will keep being added, so what the model is told is
read off the actual packages rather than maintained by hand.

*Why not a hand-written list:* a hand-written copy of the platform's reach is wrong the
week after a driver lands. The old code had this exact problem and it cost real
correctness — triage missed buildable mechanics on 5 of 16 cases until the prompt
boundaries were tightened. A hand-written copy is a liability with a maintenance
schedule nobody keeps.

**And there is no table to keep either.** A group's type is the only list of what it
offers, and each driver writes its own object against that type — so the compiler says
what a driver provides, not a table of names that says it.

### What it contains

* **The surface** — the SDK's and the overlay primitives' own declarations, doc comments
  intact: the context object's methods, the components a view composes, the tokens it
  references.
* **The reach** — one line per group a goof can reach: `- goof.chat`, `- goof.twitch`.
* **The picked line** — which drivers this goof picked, and one sentence each on what
  that driver's reach is.
* **The control kinds** — every kind the panel can render, one per line.
* **What a driver adds** — viewer count, stream lifecycle, raids, follows, subs,
  cheers. Reach that belongs to one driver, not to the neutral core.
* **The testing surface** — how a test drives the recorded vendors: what the world does,
  and what the test can assert about what was asked of it.

**One surface, two callers.** The contract surface the model is shown is the same one the
generated tests call and the same one the generated bundle calls. The tests are not
written against a parallel API, so a test that passes is a test of the thing that ships.

### How it is derived

**From the SDK's own declarations, with their doc comments intact.** The harness compiles
`@goofs/goof-sdk` and `@goofs/overlay-primitives` and takes the emitted declarations as
they are — comments and all. The comments were already written for the model, and the
cost of being wrong is a wrong answer rather than a crash, so they ship verbatim rather
than being re-written into a summary of the code.

*Settled.* The open question was whether to compile the SDK's types with their doc
comments intact; the code does it, in `packages/harness/src/surface.ts`.

### The reach is filtered per goof, not sent whole

The set that filters it is the **picked set** — the drivers the goof picked, ticked by
the streamer on the creation screen, and fixed for the life of the definition. The
design document's *"What it needs"* line says the same choice in prose: *"Twitch chat,
AI, text to speech with more than one voice."*

So the reach and the surface are **narrowed to the picked drivers** before they go in
the prompt, rather than everything going in every time. The drivers will keep being
added, so sending all of them is not an option that survives; filtering is.

Two reasons this is better than a tool that pulls drivers on demand: the prompt gets
smaller at every step, and the model gets a list that is about *this* goof instead of a
catalogue.

**A goof that picked nothing gets the neutral core.** The chat group, the viewer pool,
speech, sound and the language model are always there. A driver's declarations join the
surface only when that driver is picked, and the context's type makes a group the goof
did not pick `never` — so a call to it does not typecheck.

**This holds for the build, and only for the build.** A revision cannot be filtered the
same way — *"add YouTube chat"* names a driver the definition does not pick — so the
revision either carries a wider reach, or pulls a driver on demand. That is the one
phase where the reach is not narrowable.

**No step carries the whole catalogue.** The step that decides "can we do this at all?"
carries the same reach as every other step, so as the drivers grow no prompt grows with
them. Every prompt is about *this* goof.

*Open: in a revision, does the reach go in the prompt whole, or is there a tool to pull
one piece on demand?* — settled for now: filtered, not pulled on demand, except in
revisions. Revisit if the filtered reach is still too big, or if the driver count starts
to hurt the revision prompt.

**The bundle declares nothing.** A bundle is four files — `state.ts`, `controls.ts`,
`logic.ts` and the optional `view.tsx` — and none of them says what the goof may do.
The harness derives that from the TypeScript program it already builds to typecheck the
bundle: it resolves each call to the declaration it targets, and a call to a function
that acts in public is a problem unless an approved sentence says the goof does that.

---

## Policies — how we are allowed to use them

**A global prompt.** Not derivable from code, because a policy is a choice rather than a
fact.

A policy only has teeth if the capabilities underneath it are described in a way that
makes the preferred option look sufficient. A model told "prefer the browser source" is
being asked to prefer the thinner option — so the two sides of the capability list have
to be balanced, or the policy gets ignored.

### OBS: browser source by default

> If we can do something with just the browser source, we should do it only with the
> browser source. If it is just displaying text or displaying images, and we are not
> modifying anything OBS-related, we should not touch OBS at all.

*Where we use OBS:*

*Where we use only the browser source:*

*Open: this is a preference, not a rule, so it will be broken sometimes. Does it need to
be enforced somewhere, or do we accept it?*

### Open

- What is the full set of policies? OBS is the first one to be named.
- Do policies live in one file that becomes part of the system prompt, or are they
  attached per integration?
