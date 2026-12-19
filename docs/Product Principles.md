# Helping a streamer make a goof

Selected passages from the joint drafts credited to Arthur G., 2026-11-17.
Originals: `8300f57:docs/harness/use-cases.md` and `8300f57:docs/harness/knowledge-base.md`.
See [Creation Flow Plan](Creation%20Flow%20Plan.md) for desktop approval order and [Goof Catalog](Goof%20Catalog.md) for real examples.

## Developing an idea

The streamer comes up with some general idea of a goof. Our project's job is to help them
get that idea into something more full.

Streamers want to describe every detail of their goof — but what they actually want is to
throw away an idea and brainstorm and experiment. So this step is **helping**, not
specifying.

**The first thing settled is whether we can do it at all.** The model has the capability
list, so it can say "we can do that" or "we cannot do that, but here is what is close".

The streamer can never edit the document. They read it, they approve it or they don't, and
if something is wrong they say so in the chat and the model rewrites it.

## Reviewing a change

The tests are frozen so the implementation cannot grade itself. But the *goal* can move,
so the freeze needs a controlled way out.

**What the user is shown is a behaviour description, not a code diff.** A code diff is
something the streamer cannot read and cannot meaningfully approve.

**The compaction is the artifacts — not a summary.** "What the user decided" is the
detailed design document. "What the goof must do" is the test list. "What was done" is the
bundle. A cold revision starts with those three and the new request.

## What the model needs to know

This splits into two things that answer different questions and are built differently:
**capabilities** — what exists and how to call it — and **policies** — how we are allowed
to use it.

**One surface, two callers.** The contract surface the model is shown is the same one the
generated tests call and the same one the generated bundle calls. The tests are not
written against a parallel API, so a test that passes is a test of the thing that ships.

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

## OBS: browser source by default

> If we can do something with just the browser source, we should do it only with the
> browser source. If it is just displaying text or displaying images, and we are not
> modifying anything OBS-related, we should not touch OBS at all.
