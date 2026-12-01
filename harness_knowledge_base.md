# The platform knowledge base

* **Author:** Arthur G.
* **Status:** Being written together
* **Date:** 2026-11-17

---

What the model is told about what we can do.

This splits into two things that answer different questions and are built differently:
**capabilities** — what exists and how to call it — and **policies** — how we are allowed
to use it.

---

## Capabilities — what exists and how to call it

**Pulled from the code.** The integrations will keep being added, so the list is read off
the actual packages rather than maintained by hand.

*Why not a hand-written list:* a hand-written copy of the platform's reach is wrong the
week after a capability lands. The old code had this exact problem and it cost real
correctness — triage missed buildable mechanics on 5 of 16 cases until the prompt
boundaries were tightened. A hand-written copy is a liability with a maintenance
schedule nobody keeps.

### What it contains

* **The contract surface** — the SDK's types, the context object's methods, the control
  kinds a goof may publish.
* **Overlay primitives** — the components a view composes, and the design tokens it
  references.
* **Platform reach beyond chat** — viewer count, follows, subs, raids, channel points.
  These are per-platform, not a neutral abstraction.
* **The integrations** — what each one can and cannot do.
* **The fake API** — how a test drives the recorded vendors: what the world does, and
  what the test can assert about what was asked of it.

**One surface, two callers.** The contract surface the model is shown is the same one the
generated tests call and the same one the generated bundle calls. The tests are not
written against a parallel API, so a test that passes is a test of the thing that ships.

### How it is derived

*Open.* One option worth considering: compile the SDK's types with their doc comments
intact, so the comments ship to the model verbatim. They are already written for the
model, and the cost of being wrong is a wrong answer rather than a crash.

### The list is filtered per goof, not sent whole

The design document already says which integrations the goof needs — *"What it needs:
Twitch chat, AI, text to speech with more than one voice."* That is the set.

So the capability list is **narrowed to the relevant integrations** before it goes in the
prompt, rather than the whole list going in every time. The integrations will keep being
added, so sending all of them is not an option that survives; filtering is.

Two reasons this is better than a tool that pulls integrations on demand: the prompt gets
smaller at every step, and the model gets a list that is about *this* goof instead of a
catalogue.

**This holds for the build, and only for the build.** A revision cannot be filtered the
same way — *"add YouTube chat"* names an integration the existing design document does not
mention — so the revision carries the wider list, or pulls capabilities on demand. That is
the one phase where the list is not narrowable.

**The full catalogue goes in exactly one step: the brainstorm.** That is where the decision
"can we do this at all?" is made, so that is where the model has to see everything we can
do. Everywhere else the list is filtered.

So as the integrations grow, exactly one prompt grows — the one where the streamer is in
the room and the decision is being made. Every other step stays narrow.

*Open: does the capability list go in the prompt whole, or is there a tool to pull one
piece on demand?* — settled for now: filtered, not pulled on demand, except in revisions.
Revisit if the filtered list is still too big, or if the integration count starts to hurt
the revision prompt.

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
