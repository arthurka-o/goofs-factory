# LLM-driven software development: the discipline and the tooling, November 2026

* **Author:** research agent
* **Status:** Research input to the harness design
* **Date:** 2026-11-30
* **Companion to:** `harness_software_factory.md` (the *software-factory* literature). This document covers the
  *practice and tooling* literature: what actually works day to day, how harnesses are built, how they are
  evaluated, and where the evidence stops.

---

## 0. How to read this

Same three source tiers as the companion document, plus one for my own inference:

| Tier | Means |
|---|---|
| **Verified** | I fetched the source and read it myself. |
| **Reported** | A secondary source summarised it. I did not open the primary. |
| **Self-reported** | The number comes from the party that benefits from it. |
| **Synthesis** | My inference from the above. Not a sourced claim. |

The one thing to carry through the whole document: **the benchmark literature and the practice literature have
diverged**. Benchmark scores said "solved" in early 2026. The practice literature in mid-2026 says the interesting
problems are now *verification*, *harness design*, and *shared understanding* — not generation.

---

# Part 1 — The state of the practice

## 1.1 What actually works

**Generation is no longer the bottleneck. Verification is.** Every serious source in the last year agrees, and they
agree for different reasons:

- Anthropic's eval guide opens with the observation that agents are useful *because* code is verifiable through
  automated tests — and then immediately notes the catch: "whereas automated testing helps verify functionality,
  human review remains crucial for ensuring solutions align with broader system requirements."
  (**Verified** — [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents), Dec 2024.)
- Charity Majors (Honeycomb), writing from the SRE side: "Human brains are *not good* at validation. The
  nitpickiness, the repetition. This is the worst thing to be clinging to… We are never going to beat the machine
  when it comes to validation — we are literally the weakest link!" Her conclusion: 2025 was the year of vibe coding;
  2026 is "a return to discipline." (**Verified** — [AI demands more engineering discipline. Not less](https://charitydotwtf.substack.com/p/ai-demands-more-engineering-discipline), 15 Jun 2026.)
- Armin Ronacher (Flask/Pallets): "large software projects have never been limited only by how quickly an individual
  can produce code but they are limited by how well people can coordinate their understanding of the system they are
  changing." (**Verified** — [The Tower Keeps Rising](https://lucumr.pocoo.org/2026/7/13/the-tower-keeps-rising/), 13 Jul 2026.)

**Harness design moves scores more than model choice does.** This is the single most actionable finding, and it is
consistent across independent sources:

| Change | Effect | Source |
|---|---|---|
| Stripped 80% of tools out of an agent | success 80% → 100%, tokens halved, latency 724s → 141s | Vercel, via [Winder.AI](https://winder.ai/ai-agent-harness-comparison/), 20 Aug 2026 (**Reported**) |
| Changed only the harness | 52.8% → 66.5% on Terminal-Bench | LangChain, same (**Reported**) |
| Same model, different scaffold | 42% → 78% on Princeton CORE-Bench | same (**Reported**) |
| Model held fixed, harness changed | accuracy varied by up to **29.9 percentage points** | Terminal-Bench audit, [ICML 2026](https://icml.cc/virtual/2026/82793), via [Hugging Face](https://huggingface.co/blog/agentic-evals) (**Reported**) |
| Bash-only seed evolved by an optimiser | 71.9% SWE-bench Verified; transfers across model families. Ablation: **tools, middleware and long-term memory carry the gain; the system prompt alone does not** | Lin et al., *Agentic Harness Engineering*, via [arXiv:2609.00006](https://arxiv.org/abs/2609.00006) (**Reported**) |
| Third-party harness beat the first-party one on the vendor's own model | Letta Code 59.1% vs Claude Code 41.6% on Claude Opus 4.5, Terminal-Bench 2.0 | Han Lee, via Winder (**Reported**) |

**The floor is low and that is the good news.** The *Harness Engineering* source-code study of eleven production
harnesses finds that Mini-SWE-Agent implements all seven canonical subsystems in ~100 lines and "reports results on
SWE-bench Verified in the same range as systems three orders of magnitude larger." The eleven systems span three
orders of magnitude in code size, and "loop sophistication does not predict benchmark performance."
(**Verified** — [arXiv:2609.00006](https://arxiv.org/abs/2609.00006), 15 Jul 2026.)

Two absences from that study are worth knowing because they tell you what *not* to build:

> "across roughly four million lines of Python, TypeScript, and Rust, **no agent runtime imports a general-purpose
> agentic framework**… and **none retrieves code with vector embeddings**; the field runs on hand-rolled async loops
> and deterministic retrieval (ripgrep, tree-sitter, glob, auto-discovered Markdown context files)."

**Verified** (same source). Corroborated by Anthropic, who advise starting with direct LLM API calls and warn that
frameworks "create extra layers of abstraction that can obscure the underlying prompts and responses, making them
harder to debug." And by Cognition, who say the same thing from the other side: Swarm and AutoGen "actively push
concepts which I believe are the wrong way of building agents."

## 1.2 What is hype

**Benchmark scores as a proxy for capability.** OpenAI has now audited two of the three major coding benchmarks and
found both substantially broken:

- **SWE-bench Verified** — OpenAI audited 138 problems that o3 did not consistently solve over 64 runs, each reviewed
  by at least six experienced engineers. **59.4% had material issues in test design and/or problem description.**
  35.5% had *narrow* tests (enforcing implementation details the description never promised); 18.8% had *wide* tests
  (checking behaviour the description never mentioned); 5.1% miscellaneous. Separately, **every frontier model tested
  could reproduce the gold patch or verbatim problem details** — contamination. OpenAI stopped reporting it.
  (**Verified** — [Why SWE-bench Verified no longer measures frontier coding capabilities](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/), 23 Feb 2026.)
- **SWE-bench Pro** — the pipeline flagged 200/731 tasks (27.4%); human annotation found 249 (34.1%). ~30% broken.
  Four categories: overly strict tests, underspecified prompts, low-coverage tests, misleading prompts. OpenAI
  **retracted** its own earlier recommendation to adopt it.
  (**Verified** — [Separating signal from noise in coding evaluations](https://openai.com/index/separating-signal-from-noise-coding-evaluations/), 8 Jul 2026.)
- **Terminal-Bench 2.1** fixed 28 of 89 tasks after user reports — including one whose tests expected Spark SQL while
  its instructions asked for PostgreSQL. Agent rankings stayed stable through the correction, which is the
  encouraging part: fixing tasks did not move the leaderboard.
  (**Reported** — via [Hugging Face](https://huggingface.co/blog/agentic-evals), 23 Nov 2026.)

Note the shape of the correction: **the ground truth was wrong, not the model.** OpenAI's own audit found "narrow"
and "wide" tests — the exact two failure modes named in the companion document's §A3.2/A3.3. The public literature
and the private verifier literature are describing the same thing from opposite ends.

**The productivity numbers.** METR's July 2025 RCT found 16 experienced open-source developers took **19% longer**
with AI on 246 real tasks in repos averaging 22k+ stars, while believing they were 20% faster. That paper now
carries a banner: "These results are out of date." METR's February 2026 follow-up reports a speedup estimate of
**-18% (CI -38% to +9%)** for the returning cohort and **-4% (CI -15% to +9%)** for new recruits, and calls this
"very weak evidence" — because a third of developers refused to submit tasks they would have to do without AI, and
30–50% avoided submitting some tasks entirely. The honest summary from METR is that their *instrument* broke before
the question was answered.
(**Verified** — [METR study](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/), 10 Jul 2025;
[design change notice](https://metr.org/blog/2026-02-24-uplift-update/), 24 Feb 2026.)

**Self-reported productivity.** METR's May 2026 survey of 349 technical workers finds a median 1.4–2x self-reported
change in value of work, with "reasons to be skeptical of the magnitude."
(**Reported** — [METR AI usage survey](https://metr.org/blog/2026-05-11-ai-usage-survey/), 11 May 2026.)

**"Fully autonomous development" as a solved problem.** The strongest case for it is also the most instructive
about its limits — Anthropic's 16-agent C compiler project, which produced a 100,000-line compiler that builds
Linux 6.9 on x86/ARM/RISC-V, compiles QEMU/FFmpeg/SQLite/postgres/redis, passes 99% of the GCC torture suite, and
can compile and run Doom — for ~2,000 sessions and $20,000. The author (Nicholas Carlini) is explicit about the
limits: no 16-bit x86 backend (it calls out to GCC), no assembler or linker of its own, "the generated code is not
very efficient," "the Rust code quality is reasonable, but is nowhere near the quality of what an expert Rust
programmer might produce," and "new features and bugfixes frequently broke existing functionality."
(**Verified** — [Building a C compiler with a team of parallel Claudes](https://www.anthropic.com/research/building-c-compiler), 5 Feb 2026.)

**The multi-agent debate is genuinely open.** Cognition's "Don't Build Multi-Agents" (Jun 2025) is a strong argument:
*Principle 1: Share context, and share full agent traces, not just individual messages. Principle 2: Actions carry
implicit decisions, and conflicting decisions carry bad results.* Anthropic's multi-agent research system reports
+90.2% over a single-agent baseline (against a *chat* baseline, not an optimised single-agent pipeline) at ~15×
the tokens. Bun's rewrite used 1 implementer + 2 adversarial reviewers per task with split context windows — a
multi-agent pattern that worked. **Synthesis:** the reconciling variable is not "multi-agent vs single-agent" but
whether the agents share context and whether decisions are made in one place. Bun's reviewers share the artifact
(diff) but not the implementer's reasoning, which is exactly Cognition's Principle 1 applied in the one direction
that is safe (review, not authoring).

---

# Part 2 — (a) What to actually practice

Ranked by *evidence strength × effect size*, not by novelty. Every item names its source.

### 1. Make correctness a property of the harness, not of the model

Not "write good code" but "make the wrong thing impossible to ship". Concretely: deterministic gates (type check,
lint, test) that run *before* any model judgement; immutable tests inside a unit of work; a green result that must
come from a real runner against a real environment.

**Why:** the OpenAI audits show ~30–60% of benchmark tasks have broken ground truth. If your ground truth is
imperfect, the model is being graded on the wrong thing and no amount of prompt work fixes it. Anthropic's eval
guide puts it plainly: "With frontier models, a 0% pass rate across many trials (i.e. 0% pass@100) is most often a
signal of a broken task, not an incapable agent."
**Evidence:** Strong. Multiple independent audits (OpenAI ×2, Terminal-Bench, CritPt where physicists found errors
in 21 of 56 challenges).

### 2. Build an eval suite before you build the agent — and treat it as the spec

Anthropic: "Early on, product requirements naturally translate into test cases. Wait too long and you're
reverse-engineering success criteria from a live system." Two engineers reading the same spec come away with
different interpretations of edge cases; the eval suite resolves the ambiguity. 20–50 tasks drawn from real
failures is a great start. A reference solution per task proves the task is solvable and the grader is correctly
wired.
**Evidence:** Strong (Anthropic; HF's eight-step method is the same thing operationally).

### 3. Separate the agent that builds from the agent that judges

Anthropic's own words: "agents tend to respond with confidently praising the work—even when, to a human observer,
the quality is obviously mediocre… Separating the agent doing the work from the agent judging it proves to be a
strong lever." It is not free: "the evaluator is still an LLM that is inclined to be generous towards LLM-generated
outputs. But tuning a standalone evaluator to be skeptical turns out to be far more tractable than making a
generator critical of its own work."
Bun's variant: 1 implementer + 2 adversarial reviewers, in **separate context windows**, whose only job is to find
reasons the change does not work; the implementer never reviews and the reviewer never implements.
**Evidence:** Strong but with a caveat — Anthropic also reports the evaluator needed several rounds of
"read the logs, find where its judgement diverged from mine, update the prompt" before it was useful. Budget for
that tuning loop. Out of the box, Claude is a poor QA agent.

### 4. One feature at a time, committed, with a clean tree at each hand-off

Anthropic's long-running harness: the initializer agent writes a feature list (200+ features for a claude.ai clone)
all marked failing, plus an `init.sh` and a progress file; each coding agent session picks **one** incomplete
feature, implements it, verifies end-to-end, commits, and updates progress. "The agent tended to try to do too much
at once… running out of context in the middle of its implementation." And: "After some features had already been
built, a later agent instance would look around, see that progress had been made, and declare the job done."
**Evidence:** Strong (Anthropic's own experiments; Bun's equivalent is 1,448 files ported in shards, each file
committed separately).

### 5. Read the transcripts. Every time.

Anthropic: "You won't know if your graders are working well unless you read the transcripts and grades from many
trials… When a task fails, the transcript tells you whether the agent made a genuine mistake or whether your
graders rejected a valid solution." HF's parallel finding: the score alone could not distinguish "declared
completion before observing output" from "wrong fit" — the traces could. Anthropic's operational rule: **"we do not
take eval scores at face value until someone digs into the details of the eval and reads some transcripts."**
**Evidence:** Strong, universally recommended across every eval source.

### 6. Test the grader before you trust the score

Three agents, per Hugging Face:
- **oracle** (the reference solution) — must pass every task.
- **no-op** — must fail every task. "A blank exam paper should not pass." (One reviewed agentic benchmark counted
  empty responses as successes.)
- **a deliberately lazy shortcut** — must fail.

HF's shortcut skipped the actual fitting and returned the expected ratio on all 8 tasks. "A grader that checked only
the ratio would have given it full marks." They added checks on the fit itself.
**Evidence:** Strong. This is the single highest-leverage habit in this list.

### 7. Give the agent a fresh context and a structured hand-off, not a longer one

Two techniques, both from Anthropic, for long-horizon work:
- **Context reset** (fresh agent + structured handoff) beats compaction when the model shows *context anxiety* —
  wrapping up work prematurely as it nears what it thinks its context limit is. Sonnet 4.5 showed this strongly
  enough that resets became essential; Opus 4.6 largely removed the behaviour and the resets could be dropped.
- **Compaction** is the first lever otherwise. Tune the compaction prompt on real traces: "Start by maximizing
  recall… then iterate to improve precision." The safest, lightest compaction is **clearing old tool results** —
  the raw result of a tool called deep in history is not needed again.

**Evidence:** Strong (Anthropic). Caveat: context resets add orchestration complexity, token overhead and latency.

### 8. Keep the tool set small, and prompt-engineer the descriptions

- "More tools don't always lead to better outcomes… Too many tools or overlapping tools can also distract agents."
- "If a human engineer can't definitively say which tool should be used in a given situation, an AI agent can't be
  expected to do better."
- Tool descriptions are "one of the most effective methods for improving tools." Anthropic's Sonnet 3.5 reached
  SWE-bench Verified SOTA largely from "precise refinements to tool descriptions."
- Prefer a consolidated `schedule_event` over `list_users` + `list_events` + `create_event`.
- Namespacing by service/resource helps; prefix vs suffix has "non-trivial effects" that **vary by LLM** — pick by
  your own eval.
- Return high-signal fields, not `uuid`/`mime_type`/`256px_image_url`. Resolving UUIDs to semantic language
  "significantly improves Claude's precision in retrieval tasks."
- Cap tool output (Claude Code: 25,000 tokens). Make error messages actionable, not tracebacks.

**Evidence:** Strong (Anthropic; corroborated by Vercel's tool-stripping result above).

### 9. Present external tools as code, not as tool calls

When you have more than a handful of MCP servers: expose each tool as a file in a tree (`servers/google-drive/
getDocument.ts`), let the agent explore the filesystem and read what it needs. Anthropic measured **150,000 tokens →
2,000 tokens (98.7% saving)** on a Drive→Salesforce example. Cloudflare calls this "Code Mode"; same insight.
Bonus: filtering happens in the execution environment, so the model never sees 10,000 rows — and PII can be
tokenized in the MCP client so real values never enter the context.
**Evidence:** Strong (Anthropic, Cloudflare). Caveat: code execution needs a real sandbox, resource limits and
monitoring.

### 10. Put the human at the plan, not at the keystroke

Anthropic's Plan Mode: "Rather than asking for approval for each action one-by-one, Claude shows the user its
intended plan of action up-front. The user can review, edit, and approve the whole thing before anything happens.
This shifts the user's level of oversight from the individual step to the overall strategy, which we find tends to
be where users most want to exercise judgment."
**Evidence:** Strong (Anthropic product + eval guidance). See §4.3 for the boundary.

### 11. Sandbox with *both* filesystem and network isolation

"Effective sandboxing requires *both*. Without network isolation, a compromised agent could exfiltrate sensitive
files like SSH keys; without filesystem isolation, a compromised agent could easily escape the sandbox and gain
network access." Anthropic's runtime uses Linux bubblewrap / macOS seatbelt, with network access through a unix
socket to a proxy outside the sandbox. Internally, sandboxing reduced permission prompts by **84%** — it buys
autonomy, not just safety.
**Evidence:** Strong (Anthropic; open-sourced as `sandbox-runtime`).

### 12. Write the instruction file for humans first, and keep it short

The one peer-reviewed study of repo-level context files (ETH Zurich, ICLR 2026 oral + runner-up best paper), 138
tasks, 4 agents, 3 conditions:
- **LLM-generated `AGENTS.md`: -3% success rate** vs no file, and **+20% inference cost**.
- **Human-written `AGENTS.md`: +4% success rate**, but **+up to 19% cost**.
- Adding an architectural overview or repo-structure explanation **did not** reduce the time models spent locating
  relevant files.
- Trace analysis: agents follow the instructions, so they run more tests, read more files, grep more, and do more
  code-quality checks — often unnecessary for the specific task. "the extra context, forcing reasoning models to
  'think' harder without yielding better final patches."

The authors' recommendation: omit LLM-generated context files entirely; limit human-written instructions to
**non-inferable details** — highly specific tooling, custom build commands.
**Evidence:** Moderate-to-strong — one paper, but a rigorous one, and it runs against the prevailing advice.
**Counter-evidence worth reading** (HN, not a paper): the biggest use case is domain knowledge the model cannot
infer, and the study's repos were public niche projects, where such knowledge is rare. The honest reading is:
**+4% for hand-written, task-specific, non-obvious instructions; negative for generated boilerplate.**

### 13. Cache aggressively, and put the breakpoint in the right place

Anthropic's caching economics (current, from the API docs):
- Cache **writes** cost 1.25× base input (5-minute TTL) or 2× (1-hour TTL).
- Cache **reads** cost 0.1× base input (0.025× on Fable 5.x/Mythos 5.x, 0.05× on Opus 5.5 / Sonnet 5.5).
- Minimum cacheable prompt: 512–4,096 tokens depending on model.
- Up to 4 explicit breakpoints; a 20-block lookback window; prefix order is `tools → system → messages`.
- **The mistake that costs the most:** putting `cache_control` on the block that changes every request. "The
  lookback does not find stable content behind your breakpoint and cache it. It finds entries that prior requests
  already wrote." Breakpoint on the last *stable* block.
- Changing tool definitions invalidates the **entire** cache. `tool_choice`, images, thinking config and effort
  settings invalidate the message cache.
- Track `cache_creation_input_tokens` / `cache_read_input_tokens` / `input_tokens` per call.

The scale of the prize is visible in Bun: **5.9B uncached input tokens, 690M output tokens, and 72B cached input
token reads** for an 11-day rewrite — roughly $165,000 at API pricing. Caching was ~92% of the input volume.
**Evidence:** Strong (vendor docs + a real production bill).

### 14. Treat "the model says it's done" as an unverified claim

Three independent sources, three different mechanisms:
- Anthropic: "Claude tended to make code changes, and even do testing with unit tests or `curl` commands against a
  development server, but would fail to recognize that the feature didn't work end-to-end." Fix: explicitly prompt
  browser automation and "do all testing as a human user would."
- HF: 19 of 24 rollouts called `mark_task_complete` in the model's *first* response; 11 produced no output file at
  all.
- Bun: the same class of failure as a compiler bug — "Claude declared victory on the entire project too early."

**Grade the artifact, not the claim.** HF's verifier rule: "inspect the saved output, not its claim to have
finished."
**Evidence:** Strong.

### 15. Make the harness cheap to tear down

Anthropic's own lesson from removing sprint decomposition: "every component in a harness encodes an assumption
about what the model can't do on its own, and those assumptions are worth stress testing, both because they may be
incorrect, and because they can quickly go stale as models improve." A harness component should be justifiable as
"the model cannot do this on its own, *today*."
**Evidence:** Strong (Anthropic's methodology, and the observable fact that Opus 4.6 let them delete the sprint
construct and the context resets).

### 16. Keep a written record of why each rule exists

Addy Osmani's ratchet, cited in the harness comparison: "Anytime you find an agent makes a mistake, you take the
time to engineer a solution such that the agent never makes that mistake again — with every rule in the instruction
file traceable to a real failure and no rule added before one."
Bun's equivalent: "when something does go wrong, fixing the process that generates the code instead of hand-fixing
the code."
**Evidence:** Moderate (practitioner consensus, not measured).

---

# Part 3 — (b) Architecture guidance for a from-scratch harness

**Synthesis throughout, anchored to the cited sources.** The canonical shape is the seven subsystems from
*Harness Engineering*, which every one of eleven production harnesses implements in some form:

| # | Subsystem | Minimal form | Maximal observed form |
|---|---|---|---|
| 1 | Agent loop | a linear `while` over one bash tool | event-sourced conversation over a persistent log, with parallel action batches |
| 2 | LLM integration | one LiteLLM call, one Jinja template | five owned transports, 29 provider profiles; server-delivered model catalog |
| 3 | Tools & actions | bash only | 43 typed tools with deferred loading; tool calls as V8-executed code |
| 4 | Memory & context | unbounded linear history | agent-maintained cross-session memory pipeline; graph-based context distillation |
| 5 | Safety & permissions | cost and step limits | policy rules + LLM approval reviewer + three-platform OS sandbox |
| 6 | Orchestration | none (single-agent by design) | recursive composition; cross-vendor coordination |
| 7 | Extensibility | structural typing (Python protocols) | everything-is-an-extension runtime; marketplace-distributed plugins |

Plus two cross-cutting surfaces: the **interface layer** (TUI / CLI / IDE protocol / HTTP / SDK) and the **session
substrate** (transcripts, persistence, resume/fork). Sourced from **arXiv:2609.00006** (Verified).

## 3.1 The control loop: plan → generate → verify → repair

**Where the loop belongs.** Two distinct loops, at different granularity, and conflating them is the most common
architectural mistake:

- **The outer loop is the *task* loop** and it should be *deterministic code*, not the model. Plan → generate →
  verify → repair, with the repair iteration bounded by a stop condition. Anthropic: agents "often terminate upon
  completion, but it's also common to include stopping conditions (such as a maximum number of iterations) to
  maintain control."
- **The inner loop is the *tool* loop**: model → tool → observation → model. This is what "an agent runs tools in a
  loop to achieve a goal" means (Willison's definition, adopted by Anthropic). "To achieve a goal" is what makes it
  an agent rather than an infinite loop.

**Bounding it.** Stop conditions, in the order I would apply them:
1. **Deterministic gates pass** (tests, types, lint, build) — the strongest and cheapest stop.
2. **The task's acceptance criteria are met**, checked against the *artifact*, not the agent's claim.
3. **Budget exhausted**: max iterations, max tool calls, max tokens, max wall-clock. Every production harness has
   these (Hermes is literally a "budgeted loop with stop-guards"; Mini-SWE-Agent's whole extension story is "two
   limits").
4. **The model says it is done** — this is the *weakest* condition and should never be sufficient alone. Put it
   first in the list of what to check but last in the list of what to trust.

**Two verifier designs, both useful:**

| Design | Where it works | Cost | Source |
|---|---|---|---|
| **In-loop evaluator** (same session, agent critiques its own work, retries) | Cheap, fast, good for style/subjective checks | Low | Anthropic frontend experiment: 5–15 iterations, up to 4 hours per run |
| **Out-of-loop evaluator** (separate context, separate agent, adversarial framing) | Correctness, "does this actually work" | ~20× | Anthropic full-stack: solo 20 min/$9 vs harness 6 hr/$200; Bun: 1 implementer + 2 reviewers |

Anthropic's finding is that the in-loop version **does not work well for self-criticism** ("confidently praising the
work"), and the out-of-loop version is "far more tractable" but needs its own tuning loop. Practical answer: use the
out-of-loop evaluator for anything whose failure would ship, and accept that tuning the evaluator is a real cost
(Anthropic needed several rounds of "read the logs, find divergences from my judgement, update the prompt").

**Repair with error feedback.** Retries must carry the *specific* failure, not "try again". Anthropic's guidance on
tool errors applies directly: prompt-engineer error responses to "clearly communicate specific and actionable
improvements, rather than opaque error codes or tracebacks." This is also the poka-yoke principle from *Building
effective agents*: "Change the arguments so that it is harder to make mistakes."

## 3.2 Task decomposition: one-shot vs. reviewable increments

**The evidence is unambiguous: increments.**

| Granularity | Evidence |
|---|---|
| One feature at a time | Anthropic's long-running harness. "The incremental approach turned out to be critical to addressing the agent's tendency to do too much at once." |
| One file at a time | Bun: 1,448 `.zig` → `.rs` files, committed individually, sharded across 4 worktrees × 16 agents. |
| One crate at a time | Bun: `cargo check` per crate, errors grouped by file, then fixed. ~16,000 compiler errors total. |
| One failing test at a time | Carlini's C compiler: "when there are many distinct failing tests, parallelization is trivial — each agent picks a different failing test." |
| One sprint at a time | Anthropic's planner/generator/evaluator harness, with a negotiated sprint contract before any code. |

**But there is a hard limit, and Carlini found it.** When the work is *one giant task* rather than many independent
ones, parallelism collapses: "Unlike a test suite with hundreds of independent tests, compiling the Linux kernel is
one giant task. Every agent would hit the same bug, fix that bug, and then overwrite each other's changes. Having
16 agents running didn't help because each was stuck solving the same task."

**The fix is a differential oracle.** Carlini's: compile most of the kernel with GCC (known-good) and only the
remainder with Claude's compiler; if it breaks, refine by re-compiling some files with GCC; then apply delta
debugging to find pairs of files that fail together but work independently.

> **Synthesis for your factory:** a unit of work is parallelisable only if you have a way to *attribute* a failure to
> it. Without an oracle that isolates the failing unit, decomposition buys you nothing but interference. This is
> the real constraint on "one agent per feature" designs, and it is the one thing most factory designs omit.

**The reviewable-increment contract.** Anthropic's sprint contract, generalisable:
> Before code is written, the generator proposes what it will build and how success will be verified; the evaluator
> reviews that proposal; the two iterate until they agree.

Sprint 3 of the game-maker example carried **27 criteria** for the level editor alone, and the evaluator's findings
were specific enough to act on without extra investigation. Compare Bun's alternative: a `PORTING.md` guide plus a
`LIFETIMES.tsv` produced by a 3-hour conversation with the model, then 2 adversarial review rounds, then a
**3-file trial run** before running all 1,448.

## 3.3 Verification as the lever

Ordered by strength. **Only the first four are deterministic**, and everything above them is a fallback.

| Layer | Mechanism | Strength | Failure it catches |
|---|---|---|---|
| 1 | **Type check + build** | Deterministic, cheap | Semantic nonsense that compiles |
| 2 | **Unit / integration tests** (fail-to-pass + pass-to-pass) | Deterministic | Behaviour regressions |
| 3 | **Static analysis / lint / security scanners** | Deterministic | Known-bad patterns |
| 4 | **End-to-end / browser / API tests against a live environment** | Deterministic but slow | "The feature doesn't actually work" |
| 5 | **State checks** (did the DB row appear? the file get written?) | Deterministic | Silent no-ops; agents claiming completion |
| 6 | **LLM-as-judge with a rubric** | Soft, needs calibration | Style, design quality, instruction following |
| 7 | **Human spot-check / spot-audit** | Gold standard, unscalable | Everything the layers above mis-scored |

**Anthropic's exact grader vocabulary** — reuse it, it is well-chosen: *task* (a test with inputs and success
criteria), *trial* (one attempt), *grader* (logic scoring an aspect; may have multiple *assertions*), *transcript /
trace / trajectory* (the complete record of a trial), *outcome* (the final state of the environment), *evaluation
harness* (infrastructure that runs evals end-to-end), *agent harness / scaffold* (the runtime that makes a model an
agent), *evaluation suite* (a collection of tasks for a capability).

**Rules for graders, from Anthropic:**
- Deterministic graders where possible; LLM graders where necessary; human judges judiciously.
- **Do not** assert exact tool-call sequences — "too rigid and results in overly brittle tests, as agents regularly
  find valid approaches that eval designers didn't anticipate. So as not to unnecessarily punish creativity, it's
  often better to grade what the agent produced, not the path it took."
- **Partial credit.** "A support agent that correctly identifies the problem and verifies the customer but fails to
  process a refund is meaningfully better than one that fails immediately."
- **Balanced problem sets** — test both where a behaviour *should* fire and where it *shouldn't*. Anthropic's web
  search eval had to fight both under-triggering and over-triggering; one-sided evals create one-sided optimisation.
- **LLM judges** need calibration against humans, a structured rubric, one isolated judge per dimension (not one
  judge for all dimensions), and an explicit "return *Unknown*" escape hatch.
- **Make graders resistant to bypass.** The agent must not be able to "cheat" the eval.

**Reference solution per task.** Anthropic: "For each task, it's useful to create a reference solution: a known
working output that passes all graders. This proves that the task is solvable and verifies graders are correctly
configured."

**The "honest green" problem.** The generator must not be able to make the gate pass by weakening the gate.
Anthropic's feature-list post put it bluntly: "It is unacceptable to remove or edit tests because this could lead to
missing or buggy functionality" — and they found JSON survived better than Markdown, "as the model is less likely to
inappropriately change or overwrite JSON files compared to Markdown files."
**Synthesis:** make the test files immutable to the generator (a separate process owns them), and if the generator
needs to change a test, that must be an explicit, separately-approved, separately-reviewed event.

**The mutation-score bar.** For *generated* tests, the discriminating question is "does this test detect the bug?"
A generated test that passes on the buggy code is worthless regardless of whether it passes on the fixed code.
(*Synthesis*, from the companion doc's §A2.8 and Bun's adapter testing pattern — the Bun adapter must behave
identically to the Zig original, and that is checked by differential test, not by inspection.)

**Where the verifier should sit.** The companion document's §A4.3 asks whether the verifier should see the same
context as the generator. The public evidence points one way: **a verifier in a fresh context**, because
"a verifier in a fresh context detected more of the 46 seeded faults than the builder's tests (Holm-corrected
p = 0.006) and surfaced the ambiguities of the specification, at the price of rare false oracles. A verifier from
another provider did not add detection."
(**Reported** — arXiv:2610.28667, per the companion document's §A2.1. The "different provider adds nothing" result
is worth internalising: **model diversity is not a substitute for context isolation.**)

**Report the right metric.** For unattended operation, **pass^k** (all k trials succeed), not pass@k (one of k
succeeds). Anthropic: "Retries may be acceptable when a person reviews the output. Unattended processing needs
consistency, so the second measure matters more." HF's example: pass@3 = 7/8, pass^3 = 1/8 — the same 8 tasks,
totally different conclusions. And report a clustered standard error: rollouts of the same task are not
independent.

## 3.4 Context engineering

**The governing principle** (Anthropic): "find the *smallest* possible set of high-signal tokens that maximize the
likelihood of some desired outcome." Context is a **finite resource with diminishing marginal returns** — an
"attention budget" — and every token depletes it. This is grounded in the context-rot finding: recall degrades as
the window grows, across all models.

**The retrieval architecture that works for code.** The *Harness Engineering* study found that **no agent runtime
uses embedding-based retrieval over code.** Everything uses deterministic retrieval: `ripgrep`, `tree-sitter`,
`glob`, and auto-discovered Markdown context files. This is the strongest single "do not do this" in the literature,
and it lines up with Anthropic's JIT argument: agents should hold lightweight identifiers (file paths, queries,
links) and load data at runtime, rather than embedding everything up front.

Anthropic's hybrid: "CLAUDE.md files are naively dropped into context up front, while primitives like glob and grep
allow it to navigate its environment and retrieve files just-in-time, effectively bypassing the issues of stale
indexing and complex syntax trees."

**Progressive disclosure, three levels.** Anthropic's Agent Skills:
1. `name` + `description` of every installed skill are pre-loaded into the system prompt — enough to know when to
   reach for it, not enough to use it.
2. The skill body loads when relevant.
3. Bundled files load on demand. "The amount of context that can be bundled into a skill is effectively unbounded."

Skills are now an open standard (agentskills.io, Dec 2025). Adoption across the eleven harnesses: **SKILL.md 9/11,
MCP 8/11** — skills have overtaken MCP for capability bundling, because they are progressive-disclosure-native and
MCP is not.

**Compaction.** Default lever for long sessions. Tune on real traces: maximize recall first, then improve precision.
The safest form is clearing old tool results. Anthropic's own implementation keeps architectural decisions,
unresolved bugs and implementation details, discards redundant tool outputs, and carries forward the five most
recently accessed files.

**Context reset.** A fresh agent plus a structured hand-off file, when compaction isn't enough — specifically when
the model shows context anxiety (premature wrap-up near the limit). Costs orchestration complexity, tokens and
latency. Opus 4.6 made it unnecessary.

**Structured note-taking / external memory.** A `NOTES.md` or progress file the agent writes and later reads back.
Anthropic's own harness uses `claude-progress.txt` + git history as the hand-off. Codex's signature capability in
the corpus study is an "agent-maintained cross-session memory pipeline."

**Sub-agents for search, not for authoring.** Anthropic: a sub-agent may "explore extensively, using tens of
thousands of tokens or more, but returns only a condensed, distilled summary of its work (often 1,000-2,000
tokens)." Cognition's read of Claude Code's design is the same: the subtask agent "is usually only tasked with
answering a question, not writing any code," and the benefit is that "all the subtask agent's investigative work
does not need to remain in the history of the main agent."
**Evidence:** Strong and consistent — but note the disagreement with Bun, which used *separate* reviewers as
sub-agents with split context windows and got real value. The reconciling distinction: **sub-agents for
information gathering are safe; sub-agents for authoring are where the shared-context problem bites.**

**Tool output shaping.** Cap the output (Claude Code: 25k tokens). Offer a `response_format` enum (`concise` /
`detailed`) — Anthropic's Slack example used ~⅓ of the tokens with concise responses. Prefer semantic names over
UUIDs. Put `ERROR` on the same line as the reason so `grep` finds it (Carlini's rule). Print a few lines and log
the rest to a file, to avoid context pollution.

**System prompt altitude.** The Goldilocks zone: not brittle hardcoded logic, not vague high-level guidance.
"Start by testing a minimal prompt with the best model available to see how it performs on your task, and then add
clear instructions and examples to improve performance based on failure modes found during initial testing."
Few-shot with *diverse canonical examples*, not a laundry list of edge cases.

## 3.5 Cost and latency

**Model routing.** Anthropic's routing pattern: "Routing easy/common questions to smaller, cost-efficient models
like Claude Haiku 4.5 and hard/unusual questions to more capable models like Claude Sonnet 4.5." The corpus study
notes Gemini CLI's signature capability is "model routing as runtime scheduling" — routing is a scheduling concern,
not a per-call decision.
**Synthesis:** route on *difficulty*, but only where you have a signal for difficulty. The reliable signals in
practice are task type (analyse-this vs. write-this) and the verifier's verdict, not a classifier's opinion.

**Caching.** See §2.13. The structural rule: put static content (tools, system, repo context) at the front, the
varying content at the back, and the breakpoint on the last *stable* block. Track cache reads/writes per call as a
first-class metric. Bun's ratio — 72B cached reads against 5.9B uncached — is the target shape.

**Batching.** Independent tasks should be batched, but note the cache constraint: "a cache entry only becomes
available after the first response starts. If you need cache hits for parallel requests, wait for the first response
before sending subsequent requests." Parallel agents therefore need either a shared cached prefix written first, or
their own.

**Bounded parallelism.** Bun peaked at 4 workflows × 16 agents = 64 concurrent agents. The reasons are practical:
disk IOPS (one slow `grep` froze the whole run for minutes), disk space (worktrees), and `git` contention (agents
running `git stash`/`git reset --hard` clobbering each other). The fix was a workflow-level instruction: "never run
`git stash` or `git reset` or any `git` command that doesn't commit a specific file at once. No `cargo` either. No
slow commands at all."

**Cost is a design constraint, not an afterthought.** Anthropic's solo-vs-harness comparison: **20× more expensive,
visibly better output.** That ratio only pays off if the output is going to be used. Bun's alternative framing is
better for a factory: "This rewrite would've taken a team of engineers with full-context on the codebase a year
of work. With 1 engineer using Fable & closely monitoring Claude Code, we went from start to 100% of the test suite
passing on all platforms in 11 days."

**Isolation is a cost.** Bun: "The machine ran out of disk space and crashed several times anyway," even with
`systemd-run` cgroups for memory/CPU/pid isolation.

## 3.6 Observability

**What to record, per trial:** the task, the transcript (full tool calls, reasoning, results), the outcome, the
grader's verdict per assertion, the model + harness + tool versions, token counts (split by cached/uncached),
wall-clock, tool-call count, and the cost.

**Replay.** Bun's approach: prompts and results are published; Simon Willison publishes the prompt transcript for
each of his releases. HF's `ATIF` trace format and the Harbor trace exporter exist so a rollout can be re-opened
later. The corpus study's "session substrate (transcripts, persistence, resume/fork)" is the architectural home
for this.

**Failure classification.** HF's approach, which is the one I'd copy: "Grouping failures by cause makes the
patterns easier to see: parsing the data, executing a tool, stopping too early, or grading the output." Their
breakdown found most failures were "stopping early or from a missing package," and only 2 of 13 failed the actual
fit check. Without that classification, a 46% pass rate is a number; with it, it is a backlog.

**Metrics to instrument** (Anthropic, from their tool-eval guide): total runtime of individual tool calls and
tasks, total number of tool calls, total token consumption, and tool errors. "Lots of redundant tool calls might
suggest some rightsizing of pagination or token limit parameters is warranted; lots of tool errors for invalid
parameters might suggest tools could use clearer descriptions."

**A model-change tripwire.** Anthropic: "Teams without evals face weeks of testing while competitors with evals can
quickly determine the model's strengths, tune their prompts, and upgrade in days." Log the harness version next to
every score — HF's convention: "Give the pinned harness version in the notes field of each `.eval_results` entry,
so it's next to the score."

**Eval lifecycle.** Capability evals start at a low pass rate and get hill-climbed; when saturated they graduate to
regression evals that must stay near 100%. HF's framing: "A solved task becomes a regression check for a new
harness. Its environment and verifier can seed a harder successor."

**Ownership.** Anthropic's finding from running this at scale: "What proved most effective was establishing
dedicated evals teams to own the core infrastructure, while domain experts and product teams contribute most eval
tasks and run the evaluations themselves."

## 3.7 Where the human must stay in the loop

**Consensus, not doctrine.** There is no published standard. But the boundaries are consistent across
Anthropic, Cognition, Charity Majors, Simon Willison, Bun, and the security literature. Here is where the evidence
puts the human.

**The human owns (high confidence, multiple sources):**

| The human owns | Why | Source |
|---|---|---|
| **The claim / the spec** | "Defining eval tasks is one of the best ways to stress-test whether the product requirements are concrete enough to start building." Two engineers reading the same spec produce different interpretations; only the eval resolves it. | Anthropic |
| **The verification criterion** | Only the human knows what "correct" means for a business or a taste decision. | Anthropic (plan/eval gates), Charity Majors (judgement is the human's, validation is the machine's) |
| **The merge / the irreversible action** | Anthropic's plan mode moves approval to the strategy level; Bun's merge was a human press of the button after 100% CI green. | Anthropic, Bun |
| **Security-sensitive and destructive actions** | Anthropic's four-layer agent anatomy: model, harness, tools, environment — "A well-trained model can still be exploited through a poorly configured harness, an overly permissive tool, or an exposed environment." | Anthropic, *Trustworthy agents in practice* |
| **Taste and creativity** | "My money's on humans for a good long time when it comes to creativity, inspiration, leaps of logic." | Charity Majors |
| **Accountability** | "A computer can never be held accountable. Therefore a computer must never make a management decision." | Willison, quoting the 1979 IBM slide |
| **Shared understanding of the system** | "Large software projects have never been limited only by how quickly an individual can produce code but they are limited by how well people can coordinate their understanding." | Ronacher |

**Autonomy is reliable today for (medium-high confidence):**

| Autonomous | Evidence | Boundary |
|---|---|---|
| Boilerplate, well-specified unit work | Bun: 1,448 files, 0 tests skipped or deleted, 11 days | Needs the existing test suite and a differential oracle |
| Test/lint/type fixes | Claude Code best practices: "This works well for workflows like fixing lint errors or generating boilerplate code" | Needs a deterministic checker |
| Mechanical refactors against a conformance suite | Bun's port; Anthropic's C compiler | Needs a language-independent oracle |
| Repo Q&A and onboarding | "At Anthropic, using Claude Code in this way has become our core onboarding workflow, significantly improving ramp-up time and reducing load on other engineers." | Read-only |
| 90% of git operations | "Many Anthropic engineers use Claude Code for 90%+ of our git interactions." | Needs scoped credentials; Bun's proxy verifies branch and content |

**Where autonomy breaks (high confidence, direct evidence):**

- **Multi-file refactors with implicit requirements** — METR: "AI capabilities may be comparatively lower in settings
  with very high quality standards, or with many implicit requirements (e.g. relating to documentation, testing
  coverage, or linting/formatting)." METR's own RCT is the strongest single piece of contrary evidence on
  productivity.
- **Work with no attribution oracle** — Carlini's kernel result. Sixteen agents, zero progress.
- **Anything where the verifier is broken** — 30–60% of public benchmark tasks. Your factory's throughput is bounded
  by your grader quality, full stop.
- **Security-sensitive code** — Anthropic's sandboxing post: prompt injection is not solved, "no single line of
  defense is enough."
- **Where nobody understands the change** — the "cognitive debt" problem: "This project has become so convoluted…
  Neither of you has any idea whether any of it is true but Claude seems very confident."

**The specific safety patterns.**
- **Permission prompts are the wrong unit.** Anthropic moved to sandboxing; internally that cut prompts 84%.
- **Plan-level approval beats step-level approval.** Plan Mode.
- **Credentials never in the sandbox.** Claude Code on the web: git interactions go through a proxy that verifies
  scoped credentials *and the contents of the git interaction* (e.g. "ensuring it is only pushing to the configured
  branch").
- **Sandbox both axes.** Filesystem + network. Always.
- **Domain-specific reviewer separation** — Bun's post-merge process: 11 rounds of Claude Code Security review, plus
  24/7 coverage-guided fuzzing of every parser (100 billion executions → ~15 PRs), with humans reviewing the PRs.
  This is the strongest published example of "autonomous detection, human adjudication."

---

# Part 4 — (c) Tooling landscape

## 4.1 The harness stack, by layer

| Layer | What it is | Concrete examples (2026) | Notes |
|---|---|---|---|
| **Model** | The reasoner | Claude Opus/Sonnet/Haiku 5.x, GPT-5.6/6.x, Gemini 3, Qwen 3.8, DeepSeek V4.1 | Never the differentiator in 2026 |
| **Agent harness** | The runtime: loop, tools, context, safety, orchestration, extensions | Claude Code, Codex CLI, Gemini CLI/Antigravity, Mistral Vibe, OpenHands, Aider, Mini-SWE-agent, Hermes, Pi, OpenCode, OpenClaw, Goose, Cline, Roo, Kilo, Kiro, Droid, Amp, Continue, Copilot CLI, Grok Build, Trae, Kimi CLI, Crush, Qwen Code | *Harness Engineering* (Verified): MCP 8/11, Skills 9/11, ACP 6/11 |
| **Agent framework** | Composes several agents with explicit state and branching | LangGraph, CrewAI, Pydantic AI, AutoGen, Magentic-One, OpenAI Agents SDK, Strands | **The field has largely abandoned these.** No production harness imports one. Pydantic shipped a "harness-first" v2 in June 2026. |
| **Evaluation harness** | Runs tasks, grades outcomes, records traces | Harbor (containers, task registry), SWE-bench harness, Terminal-Bench | Different word, opposite direction of wrapping. |
| **Meta-harness / platform** | Runs many harnesses with governance | Omnigent (Databricks), Helix (Winder), DeepSeek Harness | New layer, 2026 only |

## 4.2 What each tool actually gives you

| Tool | What you get | What it costs you | Best for |
|---|---|---|---|
| **Claude Code** | 43 typed tools with deferred loading; prompt-cache-sharing forks; Plan Mode; sandboxed bash (bubblewrap/seatbelt); skills; MCP; headless mode (`-p`, `--output-format stream-json`) | Anthropic models only; thin on durable memory by design | Terminal-first work on Anthropic models; the reference implementation others copy |
| **Codex CLI** | Four-layer permission stack: Starlark execution policy, lifecycle hooks, **Guardian (an LLM approval reviewer)**, native OS sandbox on 3 OSes; tool calls as V8-executed code; agent-maintained cross-session memory | OpenAI models only | Governance-heavy deployments; the only harness with an LLM in the permission path |
| **OpenHands** | Resource-locked parallel tools; Docker/Apptainer/remote sandbox; ACP client that also *hosts* Claude Code / Codex / Gemini CLI as interchangeable backends | Sandbox protects the filesystem, not the bill; Docker-in-Docker | Self-hosting with a sandbox you control; driving other agents from one place |
| **Aider** | 13 polymorphic edit formats; the corpus's only ranked repo map; git-native | Maintenance mode since Feb 2026 (community fork `aider-ce`); no sandbox | Short supervised runs; a reference for edit-strategy design |
| **Mini-SWE-agent** | **The floor**: all seven subsystems in ~100 lines — a while loop, one template, one tool, a message list, two limits | Nothing; that is the point | Reading, and the proof that the floor is low |
| **Goose** | Rust; native MCP; provider-agnostic (15+ providers); now under the Linux Foundation's Agentic AI Foundation | Roadmap answers to a foundation, not a vendor | Provider-agnostic work where neutral governance matters |
| **Pi** | Everything-is-an-extension core; session-tree version control; no sandbox (by design) | No isolation | Deliberate minimalism |
| **Hermes** | 69 tools; 6 pluggable backends; self-improving skill loop; **lineage compaction**; **verify-on-stop** | Very large surface | Studying adaptive harnesses |
| **OpenCode** | 75+ providers incl. local; client/server split; syntax-aware command permissioning | ~3/5 of non-test source is clients, not harness | Running open-weight models on your own hardware |
| **Cline / Roo / Kilo** | IDE-native; plan/act workflow; 5M+ IDE installs | Fork family churn | Editor-resident work |
| **DeepSeek Harness** | Everything is a plugin including the agent loop; drives Claude Code or Codex as sub-agents; ships OS-level sandbox + credentials file + append-only session log | Developer preview since 13 Aug 2026; nothing stable yet | Assembling a harness from parts |
| **Zed Agent** | Editor-native; drives Claude/Codex/OpenCode over ACP | Assumes you adopted the editor; review surface catching up | Watching the diff land |
| **Kiro** | Spec-driven development identity (AWS; ex-Q Developer) | — | Spec-first workflows |
| **Droid (Factory.ai)** | Terminal-Bench SOTA Sept 2025; enterprise CI; `--use-spec`, `--spec-model`, `--worker-model`, `--validator-model` as separate flags | Closed | Running an agent loop as a CI service. Note its own exit docs: "Exit 0 means Droid finished, **not that the task succeeded**. Check the result with your own tools, such as tests, a linter." |
| **Anthropic Claude Ship** | Three agents — review, fix, approve — on GitHub PRs, under a team-set policy (Team/Enterprise, beta, released 23 Nov 2026) | Closed | PR-level gating with a policy file. **Reported** — vendor announcements, not fetched |
| **MCP** | Open standard for agent↔tool/data connectivity; thousands of servers; SDKs for all major languages; donated to the Linux Foundation's Agentic AI Foundation (Dec 2025) | Tool definitions eat context if loaded eagerly | Connecting agents to external systems. See §2.9: present MCP as code, not tool calls |
| **Agent Skills (agentskills.io)** | Progressive-disclosure capability bundles; `SKILL.md` + YAML frontmatter; unbounded bundled content; open standard Dec 2025 | Supply-chain trust; skills can carry code | Procedure and domain knowledge. Adoption leads MCP (9/11 vs 8/11) |
| **ACP (Agent Client Protocol)** | Harness↔harness protocol; third role is *harness hosting*; ships in 6/11 harnesses | — | Driving one harness from another |
| **Harbor** | Open evaluation harness: containerised rollouts at scale, standardised task+grader format, trace export, registry | You still have to write good tasks | Running evals. Terminal-Bench 2.0 ships through it |
| **Braintrust / LangSmith / Langfuse / Arize Phoenix** | Offline eval + production observability + experiment tracking + scorers | Money; Anthropic's own advice: "they're only as good as the eval tasks you run through them" | Teams that need both loop and live signal |
| **Claude Code sandbox-runtime** | OS-level FS + network isolation; open source; portable | You own the boundary | Sandboxing any agent, including your own harness |
| **MiniMax-M3.1-Flash / Qwen3.8-27B / DeepSeek-V4.1-Flash** | Open-weight models; HF measured all three passing 24/24 on an 8-task eval — too easy to rank | — | Cheap steps: triage, classification, summarisation, extraction |

**Also worth knowing:** Anthropic's *multi-agent research system* — orchestrator + parallel sub-agents — reported
+90.2% over a single-agent baseline at ~15× the tokens, against a *chat* baseline rather than an optimised
single-agent pipeline. (**Verified**, per *Harness Engineering*'s summary of it.)

## 4.3 MCP adoption numbers

**Verified (Anthropic, Nov 2025):** "the community has built thousands of MCP servers, SDKs are available for all
major programming languages, and the industry has adopted MCP as the de-facto standard." Today developers routinely
build agents with access to hundreds or thousands of tools across dozens of MCP servers.

**Reported (secondary aggregators, not verified by me):** the official MCP Registry held ~47,879 server names on
21 Oct 2026 and ~70,514 on 23 Nov 2026 (68% remote endpoints); MCP SDK downloads across npm and PyPI were ~656M
in the 30 days to mid-Nov 2026. Treat these as vendor-aggregated and verify before citing.

**Verified (*Harness Engineering*):** MCP in 8/11 harnesses; SKILL.md skills 9/11; ACP 6/11.

---

# Part 5 — (d) Known failure modes, and what actually addresses them

| # | Failure mode | Evidence it happens | What addresses it | What does *not* |
|---|---|---|---|---|
| 1 | **The test asserts an implementation detail the spec never promised** ("narrow test") | 35.5% of OpenAI's audited SWE-bench Verified tasks; 27–34% of SWE-bench Pro | Write the spec to state every checked fact including conventions and tolerances; generate expected values from known parameters so the reference answer is available; keep two-way traceability from requirement to check | More prompt engineering of the generator; more retries |
| 2 | **The test checks behaviour the spec never mentioned** ("wide test") | 18.8% of audited SWE-bench Verified tasks | Same as above; plus: put the acceptance criteria in the *task*, not only in the prose spec | Trusting an LLM judge on its own |
| 3 | **The test does not check the feature** ("low-coverage test") | The category humans flagged most (9.4% vs 4.1% from the agent pipeline) in SWE-bench Pro | Mutation testing as the acceptance bar for a generated test; adversarial review of the test | "The test suite is green" |
| 4 | **The agent edits the test that blocks it** | Anthropic observed this; chose JSON over Markdown for the feature list because the model was less likely to overwrite JSON | Make tests immutable to the generator (separate owner/process); treat any test edit as a separately reviewed event | Telling the model not to |
| 5 | **The agent declares victory without the feature working** | Anthropic: models "would fail to recognize that the feature didn't work end-to-end." HF: 19/24 rollouts called `mark_task_complete` in the first response | Grade the artifact, not the claim; give the agent a browser/API to test as a human user would; check environment state | Asking the model to be careful |
| 6 | **The agent one-shots and runs out of context mid-implementation** | Anthropic's long-running harness, Opus 4.5 | Decompose to one unit of work; initializer + per-session progress file; context reset with structured hand-off | A bigger context window |
| 7 | **The agent declares the whole project done early** | Anthropic: "a later agent instance would look around, see that progress had been made, and declare the job done" | An explicit, machine-readable checklist of units, all initially failing; the agent may only flip one `passes` field at a time | Prose reminders in the prompt |
| 8 | **Self-evaluation is too positive** | Anthropic: agents "confidently praise the work — even when, to a human observer, the quality is obviously mediocre" | Separate generator from evaluator, in a separate context; then tune the evaluator against human judgement over several rounds | Asking the generator to be self-critical |
| 9 | **The evaluator talks itself into approving** | Anthropic: the QA agent "would identify legitimate issues, then talk itself into deciding they weren't a big deal and approve the work anyway" | Adversarial framing ("find reasons why this does not work"); hard thresholds per criterion; a fixer role distinct from the reviewer | More thorough prompting of the same agent |
| 10 | **The grader is wrong** | 30–60% of public benchmark tasks; Opus 4.5 scored 42% on CORE-Bench until the graders were fixed, then 95% | Test the grader with an oracle, a no-op and a lazy shortcut; calibrate LLM judges against humans; give judges an "Unknown" escape; read transcripts | More trials |
| 11 | **Parallel agents clobber each other** | Bun: `git stash` / `git reset --hard` between agents; "They were stepping on each other!" | One unit of work per agent; forbid destructive git commands in the workflow definition; separate worktrees; explicit "commit this file only" rules | Sharding alone |
| 12 | **No parallelism because the work is one giant task** | Carlini's kernel: "Having 16 agents running didn't help because each was stuck solving the same task." | A differential oracle (GCC as known-good) that attributes failure to a subset; then delta debugging | More agents |
| 13 | **Shared state leaks between trials** | Anthropic observed Claude "gaining an unfair advantage on some tasks by examining the git history from previous trials"; also CPU/memory limits causing correlated failures | Fresh isolated environment per trial; clean checkout; pre-compute aggregates so the agent doesn't recompute them | Sharing a container |
| 14 | **Context rot / attention exhaustion** | All models degrade recall as the window grows | Smallest possible high-signal context; JIT retrieval; progressive disclosure; compaction; context reset | Dumping the whole repo in |
| 15 | **Context anxiety (premature wrap-up near the limit)** | Sonnet 4.5, strongly enough that compaction was insufficient | Context reset + structured hand-off; Opus 4.6 largely removed it | Compaction alone |
| 16 | **Prompt injection** | Anthropic: "no single line of defense is enough"; the more open the environment, the more entry points | Layered defences: model training, traffic monitoring, external red-teaming; FS + network sandboxing; scoped credentials; a proxy that verifies git interaction contents | Sandboxing the filesystem only |
| 17 | **Tool-set bloat and ambiguity** | Anthropic's most common tool failure; Vercel's 80%-tool-strip → 80%→100% success | Few, consolidated, high-signal tools; explicit namespacing; names, not UUIDs; a `concise`/`detailed` response enum | Adding tools for coverage |
| 18 | **Long tool output floods the context** | Anthropic: 10,000 rows through the model to filter 5 | Cap at the tool boundary (Claude Code: 25k tokens); filter in the execution environment; present MCP as code | Asking the model to be selective |
| 19 | **Repo-level instruction files hurt** | ETH Zurich: LLM-generated `AGENTS.md` **-3% success, +20% cost**; human-written +4% success but +19% cost; architecture overviews did not reduce file-location time | Human-written, task-specific, non-inferable instructions only (custom build commands, specific tooling). Every rule traceable to a real failure | Auto-generated context files; architecture tours |
| 20 | **The agent "thinks" harder and gets worse** | The same trace analysis: extra context "forcing reasoning models to 'think' harder without yielding better final patches" | Keep the context minimal; let the deterministic tools do the work | Adding more guidance |
| 21 | **The system prompt carries the improvement** | Lin et al.'s ablation: tools, middleware and long-term memory carried it; the system prompt alone did not | Invest in tools and memory, not prose | A longer system prompt |
| 22 | **Agents work in isolation and shared understanding collapses** | Ronacher: "The more we use agents, the less we feel the pain as agents feel none of it, and a useful signal is gone." | Deliberate human coordination points; write the invariants down; review the *reasoning*, not just the diff | Assuming agents will surface it |
| 23 | **AI-written PR descriptions are worse than useless** | Kenton Varda declared a moratorium: they "outlined details of the code that could easily be seen by looking at the code, but omitting the higher-level framing needed to understand broadly what the code is doing" | Generate diffs and artifacts; require human-written framing for anything that needs a decision | Accepting generated PR prose |
| 24 | **Nobody can review a million-line PR** | Bun | Language-independent conformance suite; adversarial review; fix the generator, not the output | Reading the diff |
| 25 | **The exit code lies** | Droid's docs: "Exit 0 means Droid finished, not that the task succeeded." | Always re-verify independently; treat the agent's exit status as an advisory signal | Trusting the exit code |
| 26 | **Perceived speedup ≠ actual speedup** | METR: devs believed +20% while taking 19% longer; the 2026 follow-up could only bound it to [-38%, +9%] | Measure task-level time on real work with an experimental design; distrust self-reports | Surveys |
| 27 | **Evaluation saturation** | 29 of 60 benchmarks rated highly saturated; SWE-bench Verified near 80% | Maintain capability *and* regression suites; graduate solved tasks to regression checks; design a harder successor | Reporting one blended score |

---

# Part 6 — (e) Sources

All fetched and read unless marked otherwise.

**Anthropic (engineering / research)**
1. [Effective context engineering for AI agents](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) — 29 Sep 2025. Verified.
2. [Writing effective tools for agents — with agents](https://www.anthropic.com/research/writing-tools-for-agents) — 11 Sep 2025. Verified.
3. [Building effective agents](https://www.anthropic.com/engineering/building-effective-agents) — 19 Dec 2024. Verified.
4. [Demystifying evals for AI agents](https://www.anthropic.com/research/demystifying-evals-for-ai-agents) — 9 Jan 2026. Verified.
5. [Effective harnesses for long-running agents](https://www.anthropic.com/research/effective-harnesses-for-long-running-agents) — 26 Nov 2025. Verified.
6. [Harness design for long-running application development](https://www.anthropic.com/research/harness-design-long-running-apps) — 24 Mar 2026. Verified.
7. [Building a C compiler with a team of parallel Claudes](https://www.anthropic.com/research/building-c-compiler) — 5 Feb 2026. Verified.
8. [Claude Code: Best practices for agentic coding](https://www.anthropic.com/research/claude-code-best-practices) — 18 Apr 2025 (moved to docs 26 Jan 2026). Verified.
9. [Code execution with MCP: Building more efficient agents](https://www.anthropic.com/research/code-execution-with-mcp) — 4 Nov 2025. Verified.
10. [Equipping agents for the real world with Agent Skills](https://www.anthropic.com/research/equipping-agents-for-the-real-world-with-agent-skills) — 16 Oct 2025. Verified.
11. [Beyond permission prompts: making Claude Code more secure and autonomous](https://www.anthropic.com/engineering/claude-code-sandboxing) — 20 Oct 2025. Verified.
12. [Trustworthy agents in practice](https://www.anthropic.com/research/trustworthy-agents) — 9 Apr 2026. Verified.
13. [Prompt caching (API docs)](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) — accessed 30 Nov 2026. Verified.
14. [Codex CLI](https://github.com/openai/codex) — Rust, Apache-2.0. Reported (via arXiv:2609.00006).

**OpenAI**
15. [Why SWE-bench Verified no longer measures frontier coding capabilities](https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/) — 23 Feb 2026. Verified.
16. [Separating signal from noise in coding evaluations](https://openai.com/index/separating-signal-from-noise-coding-evaluations/) — 8 Jul 2026. Verified.

**METR**
17. [Measuring the Impact of Early-2025 AI on Experienced Open-Source Developer Productivity](https://metr.org/blog/2025-07-10-early-2025-ai-experienced-os-dev-study/) — 10 Jul 2025. Verified. Now carries a "these results are out of date" banner.
18. [We are Changing our Developer Productivity Experiment Design](https://metr.org/blog/2026-02-24-uplift-update/) — 24 Feb 2026. Verified.
19. [Measuring the Self-Reported Impact of Early-2026 AI on Technical Worker Productivity](https://metr.org/blog/2026-05-11-ai-usage-survey/) — 11 May 2026. Reported.

**Academic**
20. [Harness Engineering: Anatomy, Architecture, and Evolution of Coding Agents — A Source-Code Study of Eleven Systems](https://arxiv.org/abs/2609.00006) — Barbaste, Darrigol, Vu, Wiltberger; 15 Jul 2026. Verified (abstract + §§2, 3, 5 read in full).
21. [Evaluating AGENTS.md: Are Repository-Level Context Files Helpful for Coding Agents?](https://arxiv.org/abs/2602.11988) — Gloaguen, Mündler, Müller, Raychev, Vechev (ETH Zurich), 12 Feb 2026; ICLR 2026 oral + runner-up best paper. Verified via [InfoQ summary](https://www.infoq.com/news/2026/03/agents-context-file-value-review/), 6 Mar 2026.
22. [Terminal-Bench harness-sensitivity audit](https://icml.cc/virtual/2026/82793) — ICML 2026. Reported.
23. arXiv:2610.28667 — "Who Verifies the Builder?" (cited via the companion document's §A2.1). Reported.
24. arXiv:2507.02825 — *Agentic Benchmark Checklist* (cited via HF). Reported.
25. arXiv:2606.09809 — 98.2% of model-benchmark scores reported by one party (cited via HF). Reported.

**Practitioner**
26. [Rewriting Bun in Rust](https://bun.com/blog/bun-in-rust) — Jarred Sumner, 8 Jul 2026. Verified.
27. [Don't Build Multi-Agents](https://cognition.com/blog/dont-build-multi-agents) — Walden Yan, Cognition, 12 Jun 2025. Verified.
28. [The Tower Keeps Rising](https://lucumr.pocoo.org/2026/7/13/the-tower-keeps-rising/) — Armin Ronacher, 13 Jul 2026. Verified.
29. [AI demands more engineering discipline. Not less](https://charitydotwtf.substack.com/p/ai-demands-more-engineering-discipline) — Charity Majors, 15 Jun 2026. Verified.
30. [I think "agent" may finally have a widely enough agreed upon definition](https://simonwillison.net/2025/Sep/18/agents/) — 18 Sep 2025. Verified.
31. [Here's how I use LLMs to help me write code](https://simonwillison.net/2025/Mar/11/using-llms-for-code/) — 11 Mar 2025. Verified.
32. Simon Willison's [ai-assisted-programming tag](https://simonwillison.net/tags/ai-assisted-programming/) — 409 posts, incl. the Boris Cherny quote (11 Sep 2026), Kenton Varda (8 Jul 2026), Graham Dumpleton (Aug–Nov 2026). Verified.
33. [How to build and maintain an agentic evaluation](https://huggingface.co/blog/agentic-evals) — Hugging Face, 23 Nov 2026. Verified.
34. [A Comparison of AI Agent Harnesses in 2026](https://winder.ai/ai-agent-harness-comparison/) — Phil Winder, 20 Aug 2026. Verified. **Commercial interest: the author sells an agent-fleet platform and runs seven of these harnesses in it.**
35. [Aider](https://aider.chat/), [Hermes](https://github.com/NousResearch/hermes-agent), [Mini-SWE-agent](https://github.com/SWE-agent/Mini-SWE-agent), [OpenHands](https://github.com/All-Hands-AI/OpenHands), [Harbor](https://harborframework.com/), [agentskills.io](https://agentskills.io/), [sandbox-runtime](https://github.com/anthropics-experimental/sandbox-runtime) — Reported.

---

# Part 7 — Where the literature is thin, or hype-driven

**1. The ROI of a "software factory" is not established.** Every named factory's numbers are **Self-reported**:
StrongDM's "satisfaction" metric, Microsoft's 3× efficiency (in a paper whose own results table is headed "Anecdotal
Evidence"), Augment's "reviewing a plan takes minutes, reviewing a 2,000-line PR built on a misread requirement takes
days." The closest to independent evidence is Bun ($165,000, 11 days, one engineer) and Anthropic's C compiler
($20,000, 2,000 sessions) — both extraordinary, both by people with an incentive to be impressive, and both
requiring a human in the loop monitoring workflows and fixing the *generator* when it went wrong.

**2. "Fully autonomous development" has no published success rate.** Nobody has published what fraction of
production merges in a real company were made by an autonomous agent, with what defect rate, over what period. The
evidence that exists is: Bun (a rewrite with an oracle, human-monitored), Anthropic's C compiler (a benchmark, with
known limitations), and METR's RCT (which *found a slowdown*). The gap between those and the vendor claims is
enormous and nobody has closed it.

**3. Human-in-the-loop boundaries are consensus by anecdote, not by experiment.** There is no study that
randomly assigns a boundary (e.g. "human approves the plan only" vs "human approves each step" vs "human approves
nothing") and measures downstream defect rate. Anthropic's Plan Mode is the strongest published claim and it is a
product decision, not a trial.

**4. The multi-agent debate is unresolved.** Cognition says don't; Anthropic reports +90.2% (against a chat
baseline); Bun's adversarial-review pattern is multi-agent and worked; Carlini's 16-agent team needed a differential
oracle to parallelise at all; and the corpus study shows five of eleven harnesses ship multi-agent orchestration
anyway. **There is no published criterion that says when multi-agent is right.** The closest thing to a principle is
Cognition's (share full traces; don't let decisions be made in two places without shared context).

**5. The AGENTS.md paper is one study.** Well-designed, ICLR-recognised, but 138 Python tasks from niche
repositories, four agents, and a domain (public OSS Python) where the study's own authors acknowledge the
non-inferable knowledge that would show the biggest benefit is rare. The finding "LLM-generated context files are
net negative" is solid enough to act on. The finding "+4% for human-written files" is a weak effect on a weak
population and should not be over-generalised to a private codebase.

**6. Prompt caching is well documented; *cache-friendly prompt architecture* is not.** The API docs tell you the
mechanics precisely. Nobody has published a study of how to structure a multi-agent harness prompt for maximum cache
hit rate, and the corpus study notes different harnesses have converged on different cache strategies ("bit-perfect
prefixes", "cache tiers", "cache-dialect fanout") without a measured winner.

**7. The "trustworthy agents" material is mostly framework, not measurement.** Anthropic's five-principle framework
(Aug 2025) and the Apr 2026 "in practice" post are explicit that no standardised way exists to compare agent
systems on prompt-injection resistance or uncertainty surfaceing: "Companies do test their own systems, but each uses
its own methods and none are independently verified."

**8. Most tooling comparison articles are vendor-adjacent.** Winder.AI discloses a commercial interest. The
"harness overhead benchmark" and "34 harnesses compared" articles that surfaced in search are content-marketing.
The *Harness Engineering* paper is the closest thing to an independent, source-level audit, and it explicitly
disclaims benchmarking: "It does not benchmark or rank; it describes and compares how the systems are built."

**9. Nobody has published a validated eval for "is this factory harness better than that one."** The field's
measurement infrastructure is good at comparing *models* and weak at comparing *harnesses*, because pinning the
harness version alongside every score is still a convention rather than a requirement. HF's `.eval_results` format
with a pinned harness version in the notes field is the right answer and should be copied.

**10. The most interesting signal is not about agents at all.** Ronacher's point — that friction used to carry
shared understanding, and agents remove the friction without replacing the understanding — has no measurement
anywhere. It is the failure mode most likely to bite a factory that removes the human from the loop, and the one
with the least instrumentation. If you build a factory, instrument *this*: how much of the system's intent is
recoverable from the artifacts, and who can still explain why a decision was made?
