# Harness use cases

* **Author:** Arthur G.
* **Status:** Being written together — one use case at a time
* **Date:** 2026-11-17

---

Use cases only. Rules and preferences live in `AGENTS.md`. The model's knowledge of the
platform lives in `knowledge-base.md`.

### How the streamer experiences it

The same flow as Claude Code. The streamer can watch, but a lot of what happens is hidden
and runs in the background: they can leave, browse the website, do whatever they want, and
the goof keeps building. And they can see the exact steps — what is happening right now.

**The artifact column keeps showing the approved document and the behaviour list** — the
things the streamer actually cares about. The build appears as a status line: *writing the
bundle*, *running the tests*, *2 of 7 pass*, *retrying*. Since the build is one shot, a
step timeline would be thin; the status is in the streamer's language and tells them
whether to wait or to worry.

### Working rules for this document

- **Users are not engineers.** "Problems", "Goals", "Critical User Journeys" mean nothing
  to a streamer. Dumb it down.
- **Never give a model a slot for uncertainty.** It fills the slot with confabulation.
- **The section list is data, not a schema.** Sections can be added and removed.
- **Every tool result is re-paid for the rest of the run.** It sits in the context and is
  re-sent on every later step, so a tool that returns 5k tokens on step 1 of a 9-step loop
  costs 45k. Tool results must be minimal: failures, not full logs; "changed", not file
  contents.
- **A tool call's arguments are in the context too.** They are part of the assistant
  message, and the message is re-sent on every later step. So writing a file through a tool
  call puts that file in the context permanently — which is why the build is one-shot and
  why revisions patch rather than rewrite.

---

## Use case 1 — Helping the streamer develop the idea

*Arthur, 2026-11-17*

### The idea

The streamer comes up with some general idea of a goof. Our project's job is to help them
get that idea into something more full.

Streamers want to describe every detail of their goof — but what they actually want is to
throw away an idea and brainstorm and experiment. So this step is **helping**, not
specifying.

### What happens

The streamer and the model talk in a chat window, with an artifacts column beside it. The
model writes the design document when it has a materially better version of it, and the
panel shows the current one.

**The first thing settled is whether we can do it at all.** The model has the capability
list, so it can say "we can do that" or "we cannot do that, but here is what is close".
That happens in the conversation, before any document is written, and it costs nothing —
it is a conversation, not a model call.

The streamer can never edit the document. They read it, they approve it or they don't, and
if something is wrong they say so in the chat and the model rewrites it.

The approval itself comes **after** the tests are written, because the test list is part of
the document being approved. See the ordering under "What it produces".

The model needs to know what we are able to do — every connection and every integration we
can do. That is
**[`knowledge-base.md`](knowledge-base.md)**.

### What it produces

The design document of the goof, in two versions of the same document:

| Version | For | Shape |
|---|---|---|
| **Detailed** | a later model, to dissect into the test spec | more detail |
| **Short** | the streamer, to verify and approve | easier to read, shorter — streamers have ADHD attention spans |

**The short version is a preview.** The streamer can press a button and open the full
document, and can request changes to it — because the model assumes a lot of detail in the
long version and will not carry all of it into the short one. The short version is what is
on screen by default, not the only thing they may read.

**The tests come from the detailed document**, never from the short one.

The short version has four sections, plus the list of human-readable tests:

| Section | Answers |
|---|---|
| **What it does** | one or two sentences, in the streamer's words |
| **What it needs** | which connections and integrations it uses |
| **What people see** | what is on stream |
| **What you can do** | the controls |
| **The tests** | the behaviours, as *when X, then Y* lines — what the goof will actually be checked against |

**One approval covers the whole thing.** The streamer describes something, the model
works, and what comes back is the short document *and* the list of human-readable tests,
to approve together. Not two gates for one thing — one document, one approval.

**That moves the gate.** The list is empty until the tests are written, so the order is:

1. Brainstorm — the document evolves in the artifacts column, the streamer reads it and
   corrects it through the chat.
2. The model writes the tests from the detailed version, which fills in the list.
3. **The streamer approves the short document and the test list together.**
4. The bundle is built against the approved tests.

Approving them together is worth more than approving the document alone, because the test
lines show the model's *interpretation* of the document. A streamer reading "when the
streamer presses Make a comic, a scenario is picked at random" can see whether that's the
thing they meant, in a way they could not by reading the prose alone.

#### Worked example — the short version, Garfield comics

*(Illustrative. The content follows the catalog entry; the wording is invented; the shape
is the point.)*

> # Garfield Comics
>
> **What it does**
> Chat sends in short scenarios. You press one button, the goof picks one at random, turns
> it into a comic script, and reads it out loud — Garfield, Jon and Odie each with their
> own voice.
>
> **What it needs**
> Twitch chat. AI, to write the script. Text to speech with more than one voice.
>
> **What people see**
> The comic panel on stream, the line being spoken, and the character art changing to
> whoever is talking.
>
> **What you can do**
> - Open and close the submissions feed
> - "Make a comic" — one button, the whole thing runs
> - Reroll
> - Pick which voice each character speaks with
> - Replay a panel, or skip to the next line
>
> **The tests**
> - **When** the streamer presses "Make a comic", **then** a scenario is picked at random
>   from the feed and turned into a comic script.
> - **When** the script has three lines, **then** each line is spoken by its character's
>   voice, and the next one starts when the previous one finishes.
> - **When** the streamer picks a different voice for Garfield, **then** Garfield's lines
>   are spoken in that voice from then on.
> - **When** submissions are closed, **then** "Make a comic" does nothing.

The detailed version is the same document with the specifics filled in: that the scenario
is sampled **uniformly at random** (not chosen by a model, not curated by the streamer),
that the script is a list of `{speaker, line}` pairs, that each role is bound to a voice
alias the streamer picks, that playback is sequential and advances when a line *finishes*
rather than when it starts, and that the roles are Garfield, Jon and Odie — which is
configuration, not code, because the same thing should work as a cast of any named roles.

That last paragraph is the part a streamer would never need to read, and it is exactly
what the next model needs.

### Open

- Is the design document a fixed set of sections the model fills in, or free prose?
- What is it called in our vocabulary?
- Does the short version come from the same call that writes the long one, or from a second
  call over the long one?

---

## Use case 2 — Writing the tests from the design document

*Arthur, 2026-11-17*

### The idea

The model takes the detailed design document and produces the tests. **One step** — there
is no separate prose spec in between.

### The environment the tests run in

The model cannot actually call any APIs or integrations. So the tests run with the
**vendor calls replaced** and nothing else: the real chat, TTS and LLM code runs, and the
call it would make to the vendor is answered by a recorded response.

**The fake is at the vendor, not at the primitive.** A test therefore exercises the
primitive's own logic — parsing the vendor's answer, mapping its errors, choosing the
voice, filtering the chat — which is the code that actually breaks. Faking the primitive
instead would test only the generated bundle's logic and leave ours untested.

**The shape cannot drift.** The fakes are written in TypeScript against the real
interfaces, so `tsc` fails the build when the real API moves. Behaviour can still drift —
a fake that returns `""` where the vendor returns `null` or throws — and that one is a
rule and a review, not a compiler.

**The fakes are recorded, not invented.** Each one replays a real vendor response, kept
in the repo as a fixture. So a test never touches the network and never needs a
credential, and the fake shows the primitive a payload shaped like the real one.

**The fake is controllable, and it records.** A test tells the fake what the world does
(*the viewer says hello*), and then asserts on what the goof asked the world to do
(*it asked the TTS to speak "Hello!"*). That is the observable surface of a test: the
calls that crossed the boundary, not the pixels.

**The platform owns the fakes, not the harness.** They are test infrastructure for our own
primitive packages. The harness only needs the model to know how to drive them.

Logic that touches nothing external is tested the same way — there is no second kind of
test.

### What it produces

An executable file of test cases. This is what the implementation is graded against, so it
is fixed before any code exists — the code cannot change the tests it is graded against.

### Open

- **How much context does the test-writing model need?** The design document, the contract
  surface, the fake API and the testing surface are four different things with four
  different sizes. Deferred — this is a prompt-optimisation question, not a use-case
  question.

### Tests can be changed — through a gate, not a ban

The tests are frozen so the implementation cannot grade itself. But the *goal* can move,
so the freeze needs a controlled way out.

The shape is Claude Code's: the tool is **not forbidden, it is gated**. The model calls
it, the user is asked, and the model gets the answer either way.

**What the user is shown is a behaviour description, not a code diff.** A code diff is
something the streamer cannot read and cannot meaningfully approve.

### The human form of a test

A test, in human terms, is setup and then expectation:

> **When** a viewer says "hello" in chat
> **Then** the goof greets them with "Hello!"

One line, plain English, no jargon. This is the same shape as a test, described the way a
person would describe it — not the same words as the code.

**It is a first-class part of the test, not a rendering produced later.** If each test
carries its own sentence:

- the list shown when the goof is ready is the sentences, collected — free
- a proposed change is approved as **a diff of sentences**
- a failing test is readable, because the sentence sits next to the assertion

**The list appears twice.** Once when a change is proposed, and once when the goof is
ready. So the streamer always sees the current list.

This also closes a gap: the streamer approves the design document *and* the behaviour
list — not the document and whatever the model made of it.

**The risk.** The sentence is model-authored, so it can drift from what the code asserts.
"The goof greets them" might be asserted as "the greeting field is non-empty" — passing,
but not what was promised. That cannot be caught mechanically. Showing the list twice is
what catches it.

### The mechanism

The AI SDK has it: **`toolApproval`**, in the pinned `ai@7.0.66`. A tool with an approval
policy does not run until the callback says so; if the callback says no, the model gets
the rejection and carries on.

### Open

- Where does the human form come from? See below.

---

## Use case 3 — Building the bundle

*Arthur, 2026-11-17*

### The idea

The model has the detailed design document and the test file to satisfy, and it writes the
bundle.

### Shape: one shot

The build is **one shot**. There is nothing to discover: the tests and the description are
the whole specification, and the model has everything it needs in the prompt.

**Why one shot and not a tool loop — the structural reason.** A tool call's arguments are
part of the assistant message, and that message is in the history and is re-sent on every
later step. So writing the bundle through a tool call puts the whole bundle — the biggest
thing in the conversation — into the context, permanently, and pays for it again on every
step after. One-shot emits the bundle as the final answer and it never enters any context,
because there is no step after it.

**The retry after a failed build must be a fresh call.** If the harness feeds the test
failures back into the same conversation, the failed bundle stays in the context and is
paid for again on every attempt. A fresh call carries the failure report and nothing else.

**Tools: none.** The harness runs the tests itself.

### When the build fails

The harness runs the tests itself. If they fail, it does not retry blindly — it launches
an **analysis agent** and asks it one question: which of the three things is wrong?

**It carries everything** — the code, the tests, the document, and the failures — and the
prompt says how to go from one step to the next. The steps are in this order:

1. **The code.** Does the bundle fail to do what the test says? Then the code is wrong,
   and the repair is a fresh build call carrying the analysis.
2. **The test.** Does the code actually do what the test says and the test still fails? Or
   does the test assert something the document never promised? Then the test is wrong, and
   the change goes through the gate — the streamer sees a behaviour diff.
3. **The document.** Do the tests match the code and both contradict the document? Then the
   document is wrong, and that is the streamer's to change, not ours.

The order is the point. Each step is conditional on the previous one not explaining the
failure, and the first one that does is the answer. The document is last because it is the
thing the streamer approved — changing it is a conversation, not a repair.

**This is in V1.** The analysis agent is part of the first version, not a later addition.

### Economics

One-shot expected cost is `C/p` input and `bundle/p` output, where `p` is the success
rate. A failed attempt costs one extra context send and one extra bundle emission — and
the test run itself costs no tokens at all, because it is mechanical.

**The number to measure is `p`.** The first version was one-shot and it "kind of worked,
but not always."

### Open

- Does the bundle step need the whole detailed document in context, or only the sections
  about behaviour and controls? The tests may already carry "what it does".
- If the implementation is only checked against the tests, a model that misread the
  document when writing the tests produces a bundle that passes its own misreading. The
  streamer approves the test list alongside the document, so the gap is narrower — but the
  sentence is model-authored, and it can still drift from what the code asserts. **The
  analysis agent is what catches it**: it checks the code, then the tests, then the
  document, so a test that contradicts the document is found in the third step rather than
  passing quietly.

---

## Use case 4 — Revising a goof that already exists

*Arthur, 2026-11-17*

### The idea

The streamer wants to change a goof that already exists. The working copy is the starting
point, and the model has never seen it.

### Shape: a tool loop

| | Build | Revise |
|---|---|---|
| Shape | one shot | tool loop |
| Why | nothing to discover | the model has never seen the existing bundle |
| Bundle in context? | no | yes, unavoidably |
| Tools | none | `read_file`, `edit_file`, `run_tests` |

`read_file` is essential here and redundant in the build: the model did not write these
files, so they have to be read.

`edit_file` patches rather than rewrites, because the patch's `newString` is the only part
of the file that enters the context. A full-file rewrite puts the whole file there.

### A revision is the same conversation, continued

The revision happens in the same chat, with a tool that lets the model submit a new version
of the goof. One chat and one artifact for the goof's whole life.

**But the conversation is only worth continuing while the cache is warm.** A prefix cache
is time-sensitive: a conversation continued within the same timeframe is served from
cache, and the same conversation continued a day later is not. The vendor clears entries
within a few hours to a few days of last use, and most generations start cold.

So there are two modes:

| | When | Context |
|---|---|---|
| **Hot revision** | soon after the last activity | the conversation continues, as-is |
| **Cold revision** | after the cache window | a fresh session, seeded with the artifacts |

**The compaction is the artifacts — not a summary.** "What the user decided" is the
detailed design document. "What the goof must do" is the test list. "What was done" is the
bundle. A cold revision starts with those three and the new request.

That is free, and higher fidelity than a summarization call, because the detailed document
is where the decisions were supposed to land. The only thing lost is the reasoning and the
rejected alternatives — which is what the detailed version is for.

**Continuing a cold conversation is strictly worse than starting a compacted one.** A cold
continuation re-sends the whole conversation at full price with no cache hit, while a
compacted session carries only the artifacts. The switch is arithmetic, not preference.

**This gives the design document a second job**: it is the durable state of the session.
Without it, a cold revision would have to summarise the conversation; with it, nothing
needs summarising.

### The revision ends in a new version

A revision does not mutate the goof. It submits a new version, and instances stay pinned
to the one they are running.

### The wrinkle: a revision cannot widen the picked set

The build filters what the model is told down to the drivers the goof picked. A revision
cannot — *"add YouTube chat"* names a driver the existing definition does not pick, and
the picked set is fixed for the life of the definition.

So the revision's prompt carries the same reach and the same surface as the build: the
neutral core plus the drivers the goof picked. Widening that is not the model's to do.
The alternative — a revision prompt carrying every driver's declarations — is the
catalogue the filtering removed, back again in exactly one phase.

That is where a tool to pull one driver on demand would earn its place: the model asks
for the driver it needs instead of carrying the catalogue. Only worth building once the
driver count actually hurts. The same question is open in `knowledge-base.md`, under
"Reach — what exists and how to call it".

### Open

- What is the revision conversation? Does the streamer talk to the model, or does the
  request go straight through?
- Does a revision that changes the requirements change the tests too? The tests are frozen
  so the implementation cannot grade itself — but a changed *goal* is not the implementation
  grading itself.
- The revision may need reach the build did not: a driver the goof did not pick, a new
  overlay component, a new control kind. How much of the knowledge base does the
  revision prompt carry?
