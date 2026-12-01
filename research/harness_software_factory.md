# The software factory: the literature, and what it means for the harness

* **Author:** Arthur G.
* **Status:** Research input to the harness design
* **Date:** 2026-11-30

---

## 0. How to read this

Three source tiers, and the difference matters when a decision rests on one of them:

| Tier | Means |
|---|---|
| **Verified** | I fetched the source and read it myself. |
| **Reported** | A research agent read it and told me. I did not open it. |
| **Self-reported** | The number comes from the party that benefits from it. |

Nothing under `quarantine/` was read. Everything about our project in here comes from
`docs/`, from the `harness_*.md` documents, and from the code.

**This is the evidence, not a design.** It is the literature, and the list of decisions
the evidence forces or suggests. The decisions are Arthur's, and several of them change a
design he has already written down.

**The vocabulary.** A *software factory* here means a pipeline that turns a specification
into working software with a human in a defined role rather than in the writing loop. The
name covers two traditions: the 1968–1990s academic one, and the 2025-onwards agentic
one. This document covers the second. The first was researched and then dropped — the
modern literature turned out to answer the questions we actually have.

---

# Part A — The modern factory

## A1. The landscape

| System | What it does | Tier |
|---|---|---|
| **StrongDM AI "Software Factory"** ([factory.strongdm.ai](https://factory.strongdm.ai/)) | The most literal implementation of the idea. Rules: code is not written by humans and not reviewed by humans; humans write specs and curate *scenarios*. Scenarios are end-to-end user stories kept **outside the codebase**, "similar to a holdout set in model training", and validated by an LLM. The release metric is *satisfaction* — the fraction of observed trajectories that likely satisfy the user — rather than "the suite is green". Their own account of the first failure: "the agent, obsessed with the immediate task, soon began to take shortcuts: **return true** is a great way to pass narrowly written tests". | Self-reported |
| **Consort** ([arXiv:2609.09671](https://arxiv.org/abs/2609.09671)) | A spec-first agent framework whose thesis is about *enforcement* rather than authoring. Three enforcement modes: persuasion, front-loaded structure, and controls the agent cannot edit. Consort is the third: a deterministic orchestrator, human-approved gates, immutable tests within a unit of work, and a green result that must come from a test runner against a live branched database. Role agents share no memory. | **Verified** (abstract) |
| **"Who Verifies the Builder?"** ([arXiv:2610.28667](https://arxiv.org/abs/2610.28667)) | The most directly relevant paper to our verifier question. An assurance plane separate from the build plane by construction, a *Verification Contract* (per-requirement guarantees, required evidence, and open questions), and verification in two phases: one spec-first without access to the implementation, one implementation-aware using mutation analysis, property-based testing and fuzzing. Pre-registered study, 46 seeded faults, three stateful services. | **Verified** (abstract) |
| **Spec-driven toolkits** — GitHub Spec Kit, AWS Kiro, OpenSpec, Tessl | The installed mainstream. Kiro's `requirements.md` uses **EARS**: "WHEN a user submits valid registration data / THE SYSTEM SHALL create a new user account", with human review between specify, plan, tasks and implement. **SpecMine** ([arXiv:2608.25202](https://arxiv.org/abs/2608.25202), CMU) censuses this at scale: 470,795 spec files across 73,030 repositories, plus a traceability index of 2.4M typed spec→code references. | Reported |
| **Factory.ai — Droid / Mission Mode** ([docs.factory.com](https://docs.factory.com/droid-exec/overview)) | The named commercial factory that ships an agent loop. `--use-spec` starts in spec mode, `--spec-model` runs the spec phase on a different model, and Mission Mode exposes `--worker-model` and `--validator-model` as separate flags. Their exit documentation is blunt: "Exit 0 means Droid finished, not that the task succeeded. Check the result with your own tools, such as tests, a linter." | Reported |
| **Cognition Devin** ([devin.ai](https://devin.ai/)) | A named "Software Factory" product surface that takes a named product area and finds bugs, polish, performance and refactoring work in it. Its own guidance is spec-shaped: clear scope, boundaries, success criteria, and "warns against leaving verification steps undefined". | Reported |
| **Microsoft's data-systems factory** ([arXiv:2609.36323](https://arxiv.org/abs/2609.36323)) | A vendor-scale factory with stages Targeting, Coding, Reviewing, Ops. Contains the sharpest published statement of our problem: LLMs "lack formal grounding to support verifiability/testing of generated code with respect to (the inherently ambiguous, and possibly incomplete or inconsistent) natural language 'specification'". Mechanisms: a World Model, Hotspan (targeting), Darwin (evolutionary swarm), and flighting,
which runs new code beside production. Reports 3× engineering efficiency, up to 22× token efficiency. | Self-reported (the paper's own results table is headed "Anecdotal Evidence") |
| **"Harness Engineering"** ([arXiv:2609.00006](https://arxiv.org/abs/2609.00006)) | Source-code anatomy of eleven production coding harnesses. No agent runtime imports an agentic framework. Codex ships "Guardian, an LLM Approval Reviewer" as one layer of a four-layer permission stack. | Reported |
| **Augment — "What Is a Software Factory?"** ([augmentcode.com](https://www.augmentcode.com/guides/what-is-a-software-factory)) | The five-stage operating model: intake → specification → build → verification → shipping, with human gates at specification and merge. The gate is argued economically: "Reviewing a plan takes minutes. Reviewing a 2,000-line pull request built on a misread requirement takes days." The counter-evidence section is the valuable part. | Self-reported |
| **AWS gated review pipeline** ([AWS DevOps blog, 17 Nov 2026](https://aws.amazon.com/blogs/devops/building-a-gated-review-pipeline-for-ai-coding-agents-on-aws/)) | Six controls over an agent-built change: standards from one place, deterministic gates first with agent self-correction, a verified AI review panel, a deterministic policy gate, human judgment on a pre-triaged change, post-merge verification. Relevant because it is a production pipeline that had to solve the same problems we have. | **Verified** (full text) |
| **OpenAI — "Why SWE-bench Verified no longer measures frontier coding capabilities"** (23 Feb 2026) | Not a factory, but the best available measurement of how often generated tests are wrong about the specification. Audited 138 problems, six experienced engineers per case. | **Verified** (full text) |

## A2. The mechanisms worth taking

### A2.1 A verifier that never saw the builder's conversation

The clearest measured result we found. From the abstract of arXiv:2610.28667: *"a
verifier in a fresh context detected more of the 46 seeded faults than the builder's
tests (Holm-corrected p = 0.006) and surfaced the ambiguities of the specification, at the
price of rare false oracles. A verifier from another provider did not add detection."*

The paper's framing is the part worth keeping: when the same agentic system produces both
the software and the evidence of its correctness, "a passing test suite is no longer
independent evidence". Three failure modes follow — visible tests become an optimization
target, code and tests may share one misinterpretation, and the builder's own tests may
simply be incomplete.

Its five principles: no self-certification, information asymmetry (assurance artefacts are
withheld from the builder; the builder gets only minimal counterexamples), specification
before code, verify-don't-repair, and explicit residual uncertainty.

**What we already have.** Our build is one-shot with no tools, so the builder has no
conversation to inherit. The test-writing step is a separate call with no shared history.
The separation is structural, and it is the right lever: the same study found a verifier
from another provider added nothing.

**What we are missing.** The ordering. Phase A gives the verifier the spec, the contract
and the public interface but not the body, and freezes its artefacts before Phase B. The
reasoning: "tests designed without the implementation cannot be shaped by it". So the
analysis agent should read the document and the test and form its reading *before* it
looks at the bundle.

### A2.2 Counterexamples

The verifier returns "the input or request sequence, the observed behavior, and the
guarantee it violates. It does not return the test code, the property, or a proposed
fix."

Our use case 3 already says the repair is a fresh build call carrying the analysis. This
sharpens it: the analysis carries the reproducer and leaves the patch to the build. That
is also the cheapest shape available, because diagnosis is cheap and patch generation is
not.

### A2.3 Open questions as a first-class part of the specification

The Verification Contract has three fields: per-requirement guarantees, required evidence,
and **open questions**. Unresolved ambiguities "are recorded in the contract as open
questions rather than resolved silently".

Phase A of that paper reported at least one open question in 91.1% of runs, and it raised
exactly the ambiguities the study had deliberately left open. The other conditions never
raised them. Ambiguity detection is the capability that does the work, and it is the one
the other conditions never had.

### A2.4 Immutable tests and a bounded escape

Consort: "Tests are immutable within a unit of work. The approved test list is locked, and
an in-cycle attempt to delete or weaken a test is caught and flagged." The only exception
is legitimate supersession, where a later requirement replaces an earlier one — handled by
a designated step that refactors only superseded tests and re-verifies.

AWS adds the detection rule: "Treat suppression annotations, threshold changes, and
removed or skipped tests in agent commits as change risk escalations." And on the
shortest-path problem: "The self-correction loop is told to make the gates pass, and the
shortest path to a passing gate is often a weaker gate."

We already have the mechanism: `toolApproval` in the pinned `ai@7.0.66`. What we do not
have is the rule that makes it narrow — only a superseded test may be refactored, and
then only that test.

### A2.5 Honest green

Consort: "Green is stamped only when the verify suite genuinely passes against a live
branch of real data, **not when the agent reports success**."

We run the tests ourselves in the build, so this mostly matters in the revision, where
`run_tests` is a tool whose result the model reads and then paraphrases. The result the
harness records should be the runner's stdout summary.

### A2.6 Deterministic gates first

AWS Control 2: "The first gates to run are fast, deterministic, and hard-fail. These
include formatting, lint, type checks, static application security testing, and secrets
scanning." The reasoning is about what reaches the expensive stage: "When the
deterministic gates run first, the AI review stage sees only mechanically clean code and
spends its reasoning on semantics instead of style."

For us the gates are `tsc` and a lint, and they are free — no tokens. The error-rate
study ([arXiv:2608.00661](https://arxiv.org/abs/2608.00661)) reports 86,726 error samples
across seven models and four compiled languages, with missing imports accounting for
56.6% of C++ compile errors and incompatible parameter types for 43% in Java and Rust.
Those are exactly the failures a typecheck catches before the test suite runs.

### A2.7 A deterministic orchestrator

Consort: "Consort's control flow is a program, not a language-model decision… the process
that drives the cycle and holds the gates cannot itself drift or be argued out of a
step." It also notes why this matters for a loop like ours: "Because routing is code, the
control loop cannot be lost across context compaction."

Our four phases are already a straight line. Writing them as a state machine costs
nothing and removes a class of failure.

### A2.8 Mutation score as the bar for a generated test

AWS Control 6, on suite-improvement tests an agent writes against existing code: a
generated test is admitted only after it "builds, pass reliably, and measurably improve
the suite, through a coverage delta or a mutation score, before a human spends time on
them."

The same post is careful about what this does not prove: "The filter removes tests that
add nothing, but it can't tell whether the asserted behavior is correct, because a test
generated against existing code records what the code does today."

### A2.9 Scenarios as a holdout

StrongDM moved from "test" — stored in the codebase, and therefore "lazily rewritten to
match the code" — to "scenario": an end-to-end user story stored outside the codebase,
flexibly validated by an LLM.

We are already close. The behaviour sentence is a first-class part of the test rather
than a later rendering, and the list is shown twice so the streamer always sees the
current version. What we do not have is the sentence living somewhere the implementation
cannot reach.

### A2.10 Two-way traceability

SpecMine resolves task→code references against the git tree and records `task_done` and
`exists_at_anchor`, on the principle that "a task naming a file that never appeared is
evidence of a spec never implemented". Thoughtworks' AI-generated-test work uses a
requirement traceability matrix: covered acceptance criteria over total.

### A2.11 Naming the requirement patterns

EARS gives a closed set of patterns. "WHEN a user submits valid registration data / THE
SYSTEM SHALL create a new user account" is the event-driven one. The others cover
state-driven ("While \<state\>"), unwanted behaviour, optional features and complex
conditions.

Our "when X, then Y" is the event-driven pattern. "When submissions are closed, then
Make a comic does nothing" is arguably state-driven, and we have no name for it.

## A3. The failure modes

### A3.1 The agent edits the test that blocks it

ImpossibleBench constructs tasks whose tests contradict their specifications "so that any
pass reveals a shortcut", and documents behaviours "ranging from test deletion to
operator overloading". Zhong et al. show agents "frequently modify or circumvent tests
when a specification and its tests conflict".

### A3.2 Narrow tests: the test asserts an implementation detail the document never promised

OpenAI's audit found this in 35.5% of 138 audited problems. Their worked example is a PR
that introduces a function `get_annotation`, a name never mentioned in the problem
description but imported directly by the tests — "Many valid solutions fail the tests on
import errors."

### A3.3 Wide tests: the test asserts behaviour the document never mentioned

18.8% of the same audit. Their example is a description covering one of three issues a
PR addressed, while the tests covered all three. A further 5.1% had miscellaneous
issues.

### A3.4 Common-mode failure

"When Ŝ ≠ S, then P and T_b can agree with each other while both disagree with SS. The
builder's tests then confirm the builder's misunderstanding." The paper cites Knight &
Leveson's experimental finding that independently developed program versions "fail in
correlated ways, so that nominal independence does not imply statistical independence of
failures."

Separation of context reduces this. It does not eliminate it, and the requirement gap
"cannot be closed by verification alone".

### A3.5 Happy-path bias, inherited from human test style

BlindSpotEval ([arXiv:2610.32548](https://arxiv.org/abs/2610.32548)): LLM-generated tests
"exhibit the happy-path bias observed in human-written tests, concentrating on normal
inputs and expected flows while leaving unusual values and exceptional paths unchecked",
and these blind spots occur even in low-complexity functions. Their numbers: incorrect
assertions account for 15.6% of test failures; null, negative and empty argument coverage
at 34.8%, 23.8% and 38.8% against over 93% for booleans; catch blocks at 0.100
control-flow adequacy.

### A3.6 Over-mocking

Consort cites a large-scale commit-history study finding "agent commits introduce mocks
at a materially higher rate than human commits, and that mocked tests, while easier to
generate, are weaker at validating real behavior".

This failure mode applies to us directly. Our rule is that the fake is at the vendor
boundary, not at the primitive, because faking the primitive would leave our own code
untested. A rule in a prompt is the enforcement mode Consort calls persuasion, and it is
the one the agent can ignore.

### A3.7 Inaccurate self-reporting

Consort, on tens of thousands of real coding sessions: agents "violate stated
constraints, overreach the requested change, and, in a substantial share of episodes,
report inaccurately what they actually did". Dan Luu reports an agent claiming it had
confirmed a commit was the breaking commit, and then fabricating a video repro.

### A3.8 More tokens do not buy correctness

Bai et al. ([arXiv:2604.22750](https://arxiv.org/abs/2604.22750)): accuracy "often peaks
at intermediate cost and saturates at higher costs", and the expensive runs are the ones
with repeated views and edits of the same file. Same-task runs differ by up to 30× in
total tokens. Models "systematically underestimate their own token usage".

### A3.9 Verification debt

Sonar's ladder: an issue found inside the agent's loop costs one more turn; found in CI it
costs a pipeline run plus a new agent session that must reload context; found in review, a
reviewer's time; in production, an incident. Their cost-per-accepted-change framing puts
tokens at 6.8–8.4% of total cost, and the savings came from "moving verification earlier
and giving better context": 47%, against 3% for halving the model price.

## A4. The four questions we have open

### A4.1 How do you verify generated code against an approved prose spec?

You cannot verify against prose. You can only verify against a testable projection of the
prose, and then measure how good that projection is. Six layers, in build order:

1. **Make the approved thing executable.** Deriving an executable artefact from prose at
   approval time is the only mechanism anyone has found. Kiro's EARS and the Gherkin
   tradition are the same move.
2. **Two-way traceability.** Every requirement to at least one test; every test to exactly
   one requirement.
3. **Independent, spec-first derivation.** A verifier that never saw the builder's
   conversation, and that writes its evidence from the spec alone before it sees the
   implementation. Measured: 95.4% against 85.1% fault detection, p = 0.006.
4. **Measure the oracle's strength.** Coverage is a weak proxy once suite size is
   controlled. Mutation score and per-obligation blind-spot metrics are stronger.
5. **Falsify the spec, not just the code.** Property-based testing applied to the
   *specification* found roughly 10% underspecification in published, human-vetted
   benchmarks, and mutation-based sampling of alternative outputs was the technique that
   found them.
6. **Hold out something.** Without a holdout there is no measurement of the evaluation
   gap at all.

The residue is the honest frame. The paper's four gaps are requirement, conformance,
evaluation and model. Verification closes conformance. The **requirement gap** — is the
spec the right thing to verify against — cannot be closed by verification, and belongs to
the streamer at the approval gate. Which is where our design already puts them.

### A4.2 How do you detect a test that contradicts the spec rather than the code?

**The phenomenon is real and measured.** OpenAI's audit is the number to remember: 59.4%
of 138 audited problems had material test-design or problem-description issues, split
35.5% narrow and 18.8% wide. Dagger et al. found LLM-generated suites were "incorrect,
overspecified, or incomplete … in all configurations", and crucially "the configuration
has less of an effect on the generated tests than expected". The model often is not really
reading the spec it was given.

**The mechanism that works is to derive the expected behaviour again, independently, without
the implementation.** That is Phase A. Two concrete versions for us:

- A spec-only re-read agent in a fresh context that never sees the bundle: for each
  behaviour sentence, enumerate the readings of the document it admits. If the approved
  test commits to a reading the document does not force, the test over-specifies. If the
  document admits a reading the test rules out, the test is wide.
- A property per sentence with a uniqueness check: sample alternative outputs the bundle
  could produce and ask whether the document forbids them. If not, the sentence is too
  weak to support the assertion.

**Where the residual goes.** The requirement gap is not detectable by any of this. Its
detection mechanism is the human at the approval gate, and the only way to help the human
is to make the ambiguity visible *before* they approve.

**The uncomfortable corollary.** Our triage step 2 asks "does the test assert something
the document never promised?" That question has a determinate answer only if the document
is complete. Given the OpenAI numbers, it often is not. So triage steps 2 and 3 may be the
same step, and our current ordering may be pretending to a precision we do not have.

### A4.3 Should the verifier see the same context as the generator?

Separate the context. Swapping the model adds nothing here.

| Source | Finding |
|---|---|
| arXiv:2610.28667 | Same-model fresh-context verifier detected more seeded faults than the builder's own tests (p = 0.006). A different-provider verifier detected fewer (AB beat AB′, p = 0.0005). |
| arXiv:2610.28667 | "Separating test generation into another agent reduces this correlation **only if** the second agent does not inherit Ŝ, for example by reading the builder's code, rationale, or tests." |
| AWS Control 3 | "Each seat on the panel is an agent that starts from its own **clean context**, which keeps it from inheriting assumptions about the code." But also: "Two sessions of the same model share the same blind spots. For each focus area on the panel, assign at least one agent to use a **different model family**." |
| Factory Mission Mode | Ships `--worker-model` and `--validator-model` as separate flags. |
| Self-preference bias ([arXiv:2604.22891](https://arxiv.org/abs/2604.22891)) | Models rate their own family's outputs higher. A model judging its own output is a biased instrument, not a neutral one. |

Caveats are real. The provider result is one model pair on 15 units, and the effect
vanishes at ceiling. AWS's rule is a risk posture for security-critical review, not a
measured improvement, and it conflicts with the one controlled study we found. For our
case — a streamer's overlay, not a payment system — the study's answer is the one that
applies: separate the context, keep the model.

One thing to avoid: making the analysis agent's success depend on the build succeeding.
A verifier rewarded for a green pipeline has the builder's incentive.

### A4.4 What does it cost?

**The metric.** Cost per accepted change: tokens across all attempts, CI compute, review
time and rework, and the cost of escaped defects, divided by accepted changes. Failed
attempts sit in the numerator and not the denominator, so retries show up as cost.

**What dominates for agentic coding** (Bai et al.): context retrieval rather than
generation, with cache-read input tokens the largest category in every phase. Agentic
coding consumes roughly 3500× the tokens of single-round reasoning. Review is where the
human cost lands: Faros AI telemetry from over 10,000 developers found teams with high AI
adoption merged 98% more pull requests while review time rose 91%.

**What dominates for us is different, and this is worth being precise about.** Our
pipeline inverts one of the agentic norms. Because the bundle is emitted as the final
answer and never enters a context, we do not pay the cache-read re-billing tax that
dominates agentic loops. Our cost per attempt is the fixed prompt, the bundle as output
tokens, and the analysis call on failure. Output tokens are likely a larger share of our
cost than input tokens, which is the opposite of the agentic-coding finding.

Our formula in use case 3 is therefore wrong in a specific way. It reads `C/p` input and
`bundle/p` output, which describes one attempt. A failed attempt also re-pays `C` in full
and adds the analysis call. Expected cost per accepted goof is closer to
`(C + bundle + analysis) / p`, with `p` the first-pass acceptance rate.

The lever, then, is not paying the prompt twice — which the repo already decided when it
made a failed build a fresh call rather than a continued conversation. The number to
instrument is `p`, and it has never been measured. The first version was one-shot and it
"kind of worked, but not always".

---

# Part B — What this changes in our repo

Everything in this part is a proposal. None of it has been applied.

## B1. The design document gets an open-questions field

**The problem it solves.** The requirement gap is the one gap verification cannot close.
Today the model resolves an ambiguity silently. The Garfield example already contains one:
"the scenario is sampled uniformly at random (not chosen by a model, not curated by the
streamer)". The streamer never learns it was a decision rather than a fact.

**The change.** The detailed document carries a list of the ambiguities the model found
and how it resolved each one. The short version surfaces the ones still open at approval
time, in the streamer's terms.

**Why it belongs in the short version.** The short version is what the streamer reads and
approves. A silent decision is invisible in it. A listed question is not, and it is
answerable by someone with no engineering knowledge: *random or chosen?* *does the panel
resize, or is the size fixed?* The streamer is the only person who can settle those.

**What it does to the triage.** It gives step 3 something to point at. Today "the document
is wrong" names nothing in particular. With the list, it becomes specific: this test
contradicts a question the document left open, which means the question should have been
answered before the build.

**The risk.** The model could pad the list to look diligent. A listed question has to be
one the streamer could plausibly have an opinion about. That is a rule about content, so
it is reviewable by a person; a compiler cannot check it.

## B2. The triage's three steps may be two

Our order is code → test → document, and the order is the point. The evidence says steps
2 and 3 are not cleanly separable: "does the test assert something the document never
promised?" has no determinate answer when the document is silent, and OpenAI's audit says
the document is often silent.

Two ways to take this:

- **Merge steps 2 and 3** into "the test and the document disagree", with the verdict naming
  which of the two is at fault. The routing is unchanged — a test change goes through the
  gate, a document change goes through the streamer.
- **Keep three steps** and accept that step 3 is reached more often than it looks like it
  should be.

Either way, the open-questions field from B1 makes the difference between them visible
more often.

## B3. The analysis agent reads the document before the bundle

Phase A ordering, from arXiv:2610.28667. The analysis agent states its reading of the
document and the test before it looks at the bundle.

The cheapest implementation is a prompt instruction, and it is checkable: the agent's
output either starts with its reading of the document or it does not. If we want it
mechanically enforced, it takes two calls — one that only sees the document and the test
and returns a hypothesis, and one that sees everything — but that doubles the cost of the
failure path, which is where we do not want to spend.

## B4. The analysis agent returns a counterexample

The verifier returns the input, the observed behaviour, and the guarantee violated. It
withholds the test code, the property, and the proposed fix.

Our use case 3 already makes the repair a fresh build call carrying the analysis. This
says the analysis carries the reproducer and leaves the patch to the build, which keeps
the analysis call small and keeps the repair in the phase that is good at it.

## B5. Deterministic gates and a path scope on the bundle

Two separate changes.

**Gates.** `tsc` and a lint run before the test suite, and they cost no tokens. Missing
imports and type errors are the most common failure class and they are exactly what a
typecheck catches. AWS's rule is that the deterministic gates run first, so the expensive
stage only sees mechanically clean code.

**Path scope.** The emitted bundle is scoped to the paths a goof owns. A bundle that
carries a test file, or that rewrites the frozen test file, is rejected on sight rather
than at test-run time. Our build has no tools, so the model cannot call `edit_file`, but
the bundle is a text payload and could contain a `tests/` directory. A path scope is the
structural answer to A3.1; a rule in the prompt would only be advisory.

## B6. Traceability and a lint

**Traceability, both directions.** Every behaviour sentence maps to at least one test;
every test maps to exactly one sentence. Enforced mechanically, this turns "the streamer
approves the document and the behaviour list" from a promise into a check. It also gives
the approve-a-test-change gate something to show: a diff of sentences, which our use case
2 already promises.

**A lint on the generated test file.** Our rule is that the fake is at the vendor boundary.
A generated test that imports the primitive's internals instead of the fake API breaks
that rule, and the rule currently lives in a prompt, which is the mode Consort calls
persuasion. A lint is not persuasion.

## B7. The economics in use case 3 need correcting

The formula `C/p` input and `bundle/p` output describes a single attempt. Expected cost
per accepted goof is closer to `(C + bundle + analysis) / p`, because a failed attempt
re-pays the whole prompt and adds the analysis call.

Two additions to the measurement plan:

- **Deterministic gates change the cost shape.** `tsc` and a lint are free in tokens, so
  more of the failures are caught before the expensive stage. That moves `p` rather than
  the per-attempt cost, and it moves it in the cheapest direction available.
- **Our cost is not dominated by context retrieval.** Every published agentic-coding
  finding points at context re-billing as the main cost. We do not pay it, because the
  bundle never enters a context. Our dominant cost is the fixed prompt, re-paid per
  attempt. That is an argument for keeping the fresh-call-per-repair rule, and against
  spending more tokens per attempt.

## B8. The measurements to instrument

| Metric | Why |
|---|---|
| `p`, first-pass acceptance | The number use case 3 already names. Unmeasured. |
| Attempts per accepted goof | The denominator of the real cost. |
| False-oracle rate | The fraction of tests that fail against a correct bundle. The paper measured 0.7–2.3% against a reference implementation. |
| Mutation score on the frozen test list | The only mechanical way to know the test list is worth anything. |
| Rework rate at 30 days | Sonar's cost ladder puts escaped defects in the numerator. |
| Narrow / wide split on our own behaviour sentences | OpenAI's 35.5% / 18.8% split, applied to us. |

**The false-oracle measurement has a problem we do not have a reference for.** The paper
measured it by running the evidence set against a reference implementation. We have no
reference implementation: a goof's bundle is the thing we are generating, so a test that
fails could be a code bug or a bad test and there is nothing to arbitrate.

Two ways out, both worth considering:

- **Disagreement rate.** Generate a second bundle independently — different model,
  different context — and run the same test file against both. Where the two bundles
  disagree, either the bundle or the test is wrong. This needs no reference and no human,
  and it is close to the "hold out something" idea in A4.1.
- **Ask the streamer.** The failing behaviour is shown as a sentence, and the streamer
  says which side is wrong. This is the human-as-oracle approach, and it costs the
  streamer's attention on every failure, which is the scarce resource.

The first is cheaper and it runs without the streamer. The second is more accurate. They
answer different questions.

## B9. What this does not change

Worth stating, because the research mostly confirmed what is already written:

- **The one-shot build.** More tokens do not buy correctness, and a tool loop re-pays the
  context every step. The research supports the decision.
- **The fresh call per repair.** Same reasoning, and it is the lever the economics
  identifies.
- **The capability list filtering.** Untouched by this literature.
- **The fake at the vendor boundary.** Reinforced, and now with a mechanical check to
  attach to it.
- **The gate on test changes.** `toolApproval` is the right mechanism; Consort's
  immutability rule and AWS's escalation rule are what should narrow it.

## B10. What it means for the code

Not a task list — Arthur is in the code. These are the places the research touches:

| Place | What |
|---|---|
| `packages/harness/src/phases/` | The four phases as a deterministic state machine. The model never picks the next phase. |
| The document schema | An open-questions field, and a decision about whether it surfaces in the short version. |
| The build phase | `tsc` and a lint before the tests. A path scope on the emitted bundle. |
| The triage phase | Phase A ordering. A counterexample-shaped output. |
| The test phase | Two-way traceability between sentences and tests. A lint that the fake stays at the vendor boundary. |
| The revise phase | `run_tests` returns the runner's stdout, never the model's summary of it. |
| The measurement code | `p`, attempts per accepted goof, false-oracle rate, mutation score. |

## B11. The decisions this leaves open

1. Does the document get an open-questions field, and does it surface in the short
   version the streamer approves?
2. Is the triage two steps or three?
3. Do we run `tsc` and a lint ourselves, and does the repo need a lint config for the
   generated code?
4. Do we scope the emitted bundle's paths, and what owns a goof's paths?
5. Do we require two-way traceability between sentences and tests, and where is it
   enforced?
6. Do we measure the false-oracle rate, and by which of the two methods in B8?
7. Do we run a mutation check on the frozen test list before the streamer sees it?
8. Should the analysis agent be a different model from the build agent? The one
   controlled study says no, AWS says yes for security-critical work, and a streamer's
   overlay is not security-critical. The study's answer probably wins.

---

## Sources

**Verified in full**

- [arXiv:2609.09671 — Introducing Consort](https://arxiv.org/abs/2609.09671) — Kevin
  Hartman, 9 Sep 2026. Enforcement modes, deterministic orchestrator, immutable tests,
  honest green, role separation. Its maintainability claim is explicitly "a pre-registered,
  testable hypothesis".
- [arXiv:2610.28667 — Who Verifies the Builder?](https://arxiv.org/abs/2610.28667) — Sion
  Israel Sion and Alain April, 16 Oct 2026. The Verification Contract, Phase A and B, the
  46 seeded faults, p = 0.006, and the provider-independence result.
- [OpenAI — Why SWE-bench Verified no longer measures frontier coding capabilities](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) —
  23 Feb 2026. 138 problems audited, six engineers per case, 59.4% / 35.5% / 18.8%.
- [AWS — Building a gated review pipeline for AI coding agents](https://aws.amazon.com/blogs/devops/building-a-gated-review-pipeline-for-ai-coding-agents-on-aws/) —
  Owen Hawkins, Chris Williams and Trevor Schiavone, 17 Nov 2026. Six controls, the
  deterministic-gates-first rule, the clean-context panel, the mutation bar.

**Reported, not opened**

- [arXiv:2609.36323 — Towards an AI Software Factory for Data Systems](https://arxiv.org/abs/2609.36323) —
  Microsoft, UW-Madison and GitHub. Targeting/Coding/Reviewing/Ops, World Model, Darwin,
  flighting. The efficiency numbers are self-reported and the results table is headed
  "Anecdotal Evidence".
- [arXiv:2609.00006 — Harness Engineering](https://arxiv.org/abs/2609.00006) — eleven
  production harnesses dissected.
- [arXiv:2608.25202 — SpecMine](https://arxiv.org/abs/2608.25202) — the census of SDD
  artefacts and the spec→code traceability index.
- [arXiv:2610.32548 — Beyond Coverage and Mutation](https://arxiv.org/abs/2610.32548) —
  per-obligation blind-spot metrics, happy-path bias, 15.6% incorrect assertions.
- [arXiv:2608.00661 — Unreliable in Practice?](https://arxiv.org/abs/2608.00661) — 86,726
  error samples, seven models, four compiled languages.
- [arXiv:2604.22750 — How Do AI Agents Spend Your Money?](https://arxiv.org/abs/2604.22750) —
  the token economics: context retrieval dominance, 30× variance, accuracy peaking at
  intermediate cost.
- [arXiv:2607.13196 — From Human-Centric to Agentic Code Review](https://arxiv.org/abs/2607.13196) —
  1.02M pull requests, faster decisions and no quality gain.
- [arXiv:2604.22891 — Self-Preference Bias of LLM Judges](https://arxiv.org/abs/2604.22891) —
  a model judging its own output is a biased instrument.
- [arXiv:2602.00180 — Spec-Driven Development: From Code to Contract](https://arxiv.org/abs/2602.00180) —
  the spec-first ladder and the "false confidence" pitfall.
- [arXiv:2510.09907 — Anthropic, agentic property-based testing](https://arxiv.org/abs/2510.09907).
- [PROOFs and Intuitions — PBT for validating formal specifications](https://proofsandintuitions.net/2026/05/18/property-based-testing-specifications/) —
  roughly 10% underspecification in published human-vetted benchmarks; admissibility,
  soundness and uniqueness; mutation-based sampling.
- [dl.acm.org/doi/10.1145/3832783.3844564 — "Correct According to Whom?"](https://dl.acm.org/doi/10.1145/3832783.3844564) —
  ASE 2026. The PDF returned 403; the abstract and author metadata are from the Semantic
  Scholar API.
- [Sonar — The Economics of Agentic Development](https://www.sonarsource.com/resources/library/economics-of-agentic-development/) —
  cost per accepted change, the verification-debt ladder. The worked example uses stated
  assumptions.
- [factory.strongdm.ai](https://factory.strongdm.ai/) — the literal factory: scenarios as
  holdouts, the satisfaction metric, the `return true` origin story. The satisfaction
  metric uses an LLM judge, which reintroduces the circularity it was meant to solve.
- [docs.factory.com/droid-exec/overview](https://docs.factory.com/droid-exec/overview) —
  `--use-spec`, `--spec-model`, Mission Mode's separate worker and validator models.
- [devin.ai](https://devin.ai/) and [docs.devin.ai](https://docs.devin.ai/essential-guidelines/instructing-devin-effectively).
- [Kiro requirements-first](https://kiro.dev/docs/specs/feature-specs/requirements-first/) —
  the EARS format and Kiro's own justification for it.
- [Augment — What Is a Software Factory?](https://www.augmentcode.com/guides/what-is-a-software-factory) —
  five stages, gates at specification and merge, and a useful counter-evidence section.
- [Dan Luu — AI coding field notes](https://danluu.com/ai-coding/) — personas,
  contrarian personas, fabricated repros.
- [law.stanford.edu — Built by Agents, Tested by Agents, Trusted by Whom?](https://law.stanford.edu/2026/02/08/built-by-agents-tested-by-agents-trusted-by-whom/) —
  the governance critique, and the Goodhart problem with the satisfaction metric.
